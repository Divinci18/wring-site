// Shared state and helpers for the views: the analysis results, caches, the
// device filter, probation helpers and small HTML builders. No view code here.
import { SOURCES, SOURCE_IDS, METRICS, METRIC_IDS, isIncluded, pairedIds, activeDatasets, focusOn, mixedRoutes, setDeviceNames, sourceName } from '../core/model.js';
import { buildConsensus, detectDayShift, STATUS } from '../core/fusion.js';
import { computeCharge } from '../core/charge.js';
import { runProbation, activeOn } from '../core/probation.js';
import { store } from '../core/store.js';
import { addDays, dayRange, todayKey, fmt, isNum } from '../core/util.js';
import { DEMO_LATEST_FIRMWARE, generateDemo } from '../sources/demo.js';
import { lineChart, esc, longDate } from '../ui/charts.js';

// The page renderer lives in main.js (it picks the view); views and helpers
// call render() through here, so no module has to import main.js.
let renderer = () => {};
export const setRenderer = (fn) => { renderer = fn; };
export const render = () => renderer();

// ------------------------------------------------------------------ state
export const state = {
  all: {},             // what the app shows: the demo datasets while demo data is on, otherwise `real`
  real: {},            // every stored dataset, including devices excluded from the metrics
  lastData: null,      // the latest day with data (up to today), or null
  pinned: null,        // a day picked in the calendar; null = follow the latest data. Not remembered across visits
  datasets: {},        // what the analysis uses: paired devices that are included in the metrics
  settings: store.settings(),
  consensus: { days: {}, dates: [] },
  range: 30,
  end: todayKey(),
  selected: null,
  metric: 'hrv',
  server: { online: false },
  live: {},
  cleanups: [],
  probation: { records: {}, factor: () => 1, adjusts: false },
  pendingApple: null,  // a parsed Apple Health or Health Connect export waiting for the person to confirm which app is which device
  adjusted: null,      // consensus with probation-adjusted weights (null when nothing is adjusted)
  showAdjusted: false, // the adjusted view is hidden until asked for; never remembered across visits
  focus: readFocus(),  // device filter: the device whose values the metrics show; the others are greyed out
  focusCons: null,     // consensus built from the focused device alone
};
const chargeCache = new Map();
const fusedChargeCache = new Map();
const adjChargeCache = new Map();

function readFocus() {
  try { return sessionStorage.getItem('wring:focus') || null; } catch { return null; }
}

const fusedCtx = () => ({ datasets: state.datasets, consensus: state.consensus });
// What the headline metrics use: the focused device alone, or every included device.
export const ctx = () => (state.focus ? { datasets: focusOn(state.datasets, state.focus), consensus: state.focusCons } : fusedCtx());
// Demo data is a view, switched on and off with settings.demo. It is generated
// in memory and never stored, so turning it on doesn't touch your own data.
export const isDemo = () => state.settings.demo === true;
let demoCache = null;
function demoSets() {
  if (demoCache?.day !== todayKey()) demoCache = { day: todayKey(), sets: generateDemo() };
  return demoCache.sets;
}
// Pairing as shown: the demo's own devices while demo data is on.
function devicePrefs() {
  if (!isDemo()) return state.settings.devices;
  return Object.fromEntries(SOURCE_IDS.map((s) => [s, { paired: !!state.all[s], include: true }]));
}
export const latestFw = (s) => state.settings.latestFirmware[s] ?? (state.all[s]?.demo ? DEMO_LATEST_FIRMWARE[s] : null);
export const paired = () => pairedIds(devicePrefs(), state.all);
export const included = (s) => isIncluded(s, devicePrefs());

export function recompute() {
  state.settings = store.settings();
  // demo datasets stored by older versions are dropped: demo is a view now
  state.real = Object.fromEntries(Object.entries(store.loadDatasets()).filter(([, d]) => !d.demo));
  state.all = isDemo() ? demoSets() : state.real;
  setDeviceNames(state.all);
  state.datasets = activeDatasets(state.all, devicePrefs());
  if (state.focus && !state.datasets[state.focus]) state.focus = null; // excluded, unpaired or removed
  const today = todayKey();
  const opts = { calibrate: state.settings.calibrate !== false, today };
  state.consensus = buildConsensus(state.datasets, state.settings.reliability, opts);
  buildFocus();
  fusedChargeCache.clear();
  state.probation = runProbation(state.consensus);
  state.adjusted = state.probation.adjusts ? buildConsensus(state.datasets, state.settings.reliability, { ...opts, adjust: state.probation.factor }) : null;
  adjChargeCache.clear();
  state.lastData = state.consensus.dates.filter((d) => d <= today).at(-1) ?? null;
  setEnd();
}

// The range ends on the latest day with data if that day is inside the chosen
// range (7, 30 or 90 days up to today), otherwise today, so old data is never
// shown as if it were recent: the data pages say "No data" instead.
// A day picked in the calendar wins: the pages show that day and the range ends there.
export function setEnd() {
  const today = todayKey();
  if (state.pinned && state.pinned > today) state.pinned = null;
  state.end = state.pinned ?? (state.lastData && state.lastData >= addDays(today, 1 - state.range) ? state.lastData : today);
  if (!state.selected || state.selected > state.end) state.selected = state.end;
}

/** Show one day (a 'YYYY-MM-DD' key), or the latest data again with null. */
export function setDay(day) {
  const latest = !day || day >= todayKey() || day === state.lastData;
  state.pinned = latest ? null : day;
  state.selected = null;
  setEnd();
  render();
}

// Technical details (agreement between devices, probation, per-device breakdowns,
// formulas and sensor diagnostics). Off gives the simple view. On by default.
export const techOn = () => state.settings.technical !== false;
export function setTechnical(on) {
  store.saveSettings({ technical: !!on });
  if (!on) {
    // the simple view has no device filter or adjusted ratings
    state.focus = null;
    state.showAdjusted = false;
    try { sessionStorage.removeItem('wring:focus'); } catch { /* private mode */ }
  }
  recompute();
  render();
}
export function noDataInRange() {
  if (!state.lastData) return true;
  const have = new Set(state.consensus.dates);
  return !dayRange(state.end, state.range).some((d) => have.has(d));
}

export function setDemo(on) {
  store.saveSettings({ demo: !!on });
  state.focus = null;
  try { sessionStorage.removeItem('wring:focus'); } catch { /* private mode */ }
  recompute();
  render();
  toast(on ? 'Demo data on. Your own data is kept and comes back when you turn it off.' : 'Demo data off');
}

// The device filter's own consensus (that device alone). Changing the filter
// only needs this: the fused consensus, probation and the adjusted view don't
// depend on it, so a filter click skips the full recalculation.
function buildFocus() {
  const opts = { calibrate: state.settings.calibrate !== false, today: todayKey() };
  state.focusCons = state.focus ? buildConsensus(focusOn(state.datasets, state.focus), state.settings.reliability, opts) : null;
  chargeCache.clear();
}

// Charge from every included device, whatever the filter.
export function fusedCharge(date) {
  if (!fusedChargeCache.has(date)) fusedChargeCache.set(date, computeCharge(fusedCtx(), date, state.settings));
  return fusedChargeCache.get(date);
}
// Charge as filtered: the focused device's own Charge, or the fused one.
export function charge(date) {
  if (!state.focus) return fusedCharge(date);
  if (!chargeCache.has(date)) chargeCache.set(date, computeCharge(ctx(), date, state.settings));
  return chargeCache.get(date);
}

// ------------------------------------------------------------------ device filter
export const focusName = () => SOURCES[state.focus]?.name ?? '';
export const dimmed = (s) => !!state.focus && s !== state.focus;
export const MUTED = 'var(--ink-3)';
// A chart series for a device: the focused device keeps its colour, the others are greyed out.
export const seriesFor = (s, base) => (dimmed(s) ? { ...base, color: MUTED, width: 1.25, muted: true } : base);
export function setFocus(s) {
  state.focus = s && s !== state.focus && state.datasets[s] ? s : null;
  try { state.focus ? sessionStorage.setItem('wring:focus', state.focus) : sessionStorage.removeItem('wring:focus'); } catch { /* private mode */ }
  buildFocus();
  render();
}
// Mean raw difference (device − focused device) over the shared days.
export function diffVsFocus(s, m, dates) {
  const a = state.datasets[s]?.days, b = state.datasets[state.focus]?.days;
  const d = dates.map((k) => [a?.[k]?.[m], b?.[k]?.[m]]).filter(([x, y]) => isNum(x) && isNum(y)).map(([x, y]) => x - y);
  return d.length ? { value: d.reduce((p, q) => p + q, 0) / d.length, n: d.length } : null;
}
export const range = () => dayRange(state.end, state.range);

// ------------------------------------------------------------------ probation: adjusted view
// Every rating shown by default uses the configured (unbiased) weights. The
// probation-ADJUSTED rating, which relies less on devices whose readings keep
// falling out of agreement, stays hidden until a "Show adjusted" button is
// pressed or the metric of concern is opened on the Compare page.
export function adjCharge(date) {
  if (!state.adjusted) return charge(date);
  if (!adjChargeCache.has(date)) adjChargeCache.set(date, computeCharge({ datasets: state.datasets, consensus: state.adjusted }, date, state.settings));
  return adjChargeCache.get(date);
}
export const adjCtx = () => ({ datasets: state.datasets, consensus: state.adjusted ?? state.consensus });
export function downWeighted(date, metrics = METRIC_IDS) {
  return Object.values(state.probation.records).filter((r) => metrics.includes(r.metric) && (r.factors[date] ?? 1) < 1).map((r) => ({ source: r.source, metric: r.metric, factor: r.factors[date] }));
}
export const MODE_TEXT = { probation: 'On probation', reduced: 'Less reliance', pattern: 'Less reliance on some days', ok: 'Cleared' };
export const MODE_TONE = { probation: 'warning', reduced: 'minor', pattern: 'minor', ok: 'congruent' };
export const probChip = (r, withName = true) => chip(MODE_TONE[r.mode], `${withName ? sourceName(r.source) + ': ' : ''}${MODE_TEXT[r.mode]}`);
export const probNow = () => activeOn(state.probation, state.end);
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// The adjusted view re-weights devices against each other, so it has no meaning for one device.
export const showAdj = () => state.showAdjusted && !!state.adjusted && !state.focus;
export function adjToggle(id, label = 'adjusted') {
  if (!state.adjusted || state.focus) return '';
  return `<button class="btn btn-sm" data-adj="${id}" aria-pressed="${state.showAdjusted}" title="Show the rating with less reliance on devices whose readings keep falling out of agreement">${state.showAdjusted ? 'Hide' : 'Show'} ${esc(label)}</button>`;
}
export function dwText(list) {
  return list.map((x) => `${sourceName(x.source)} ${METRICS[x.metric].short} ×${x.factor.toFixed(2)}`).join(' · ');
}
export function adjChargeBlock(c, a, date) {
  const dw = downWeighted(date);
  const diff = isNum(a.score) && isNum(c.score) ? Math.round(a.score) - Math.round(c.score) : null;
  return `<div class="adj-box"><div><span class="fine">Adjusted for devices on probation:</span> <b class="num">${isNum(a.score) ? Math.round(a.score) : '—'}</b>${isNum(diff) ? ` <span class="fine">(${diff ? signed(diff, 0) : 'same'} vs unbiased ${Math.round(c.score)})</span>` : ''}</div>
    <div class="fine">${dw.length ? `Less reliance on this day: ${esc(dwText(dw))}` : 'No device is relied on less on this day, so the adjusted value is the same.'}</div></div>`;
}

// ------------------------------------------------------------------ small render helpers
export const srcColor = (s) => `var(--src-${s})`;
// A device name label. Names of devices in the metrics work as the device filter
// (click, or Tab + Enter, to show that device's values; again for all); others
// are greyed out. Inside a clickable tile a name is plain text (no nested
// buttons); the filter bar is always there as well.
export const srcAttr = (s, cls = '', interactive = true) => `class="src${cls}${dimmed(s) ? ' dim' : ''}"${interactive && state.datasets[s] ? ` data-focus="${s}" role="button" tabindex="0" title="${state.focus === s ? 'Show all devices' : `Show metrics for ${esc(sourceName(s))}`}"` : ''} style="--c:${srcColor(s)}"`;
export const srcChip = (s) => `<span ${srcAttr(s, ' src-chip')}>${esc(sourceName(s))}</span>`;
export const srcChips = (list) => `<span class="chips">${(list || []).map(srcChip).join('')}</span>`;
export const GLYPH = { ok: '✓', good: '✓', congruent: '✓', warning: '!', minor: '!', serious: '!', critical: '✕', discrepant: '✕', unknown: '?', none: '–', na: '–', single: '1', partial: '…', offset: '≈' };
export const STATUS_TEXT = { congruent: 'Congruent', minor: 'Minor gap', discrepant: 'Discrepant', single: 'Single source', partial: 'In progress' };
export const chip = (tone, text) => `<span class="status t-${tone}"><i aria-hidden="true">${GLYPH[tone] ?? '?'}</i>${esc(text)}</span>`;
const isSleepMin = (m) => m.startsWith('sleep_') && m !== 'sleep_eff';
const hm = (v) => `${Math.floor(v / 60)}h ${String(Math.round(v % 60)).padStart(2, '0')}m`;
export const val = (m, v) => (!isNum(v) ? '—' : isSleepMin(m) && v >= 60 ? hm(v) : fmt(v, METRICS[m].dp));
export const dpFor = (meta, v) => meta.dp || (Math.abs(v ?? 0) < 10 ? 1 : 0);
export const unit = (m, v) => (METRICS[m].unit && !(isSleepMin(m) && v >= 60) ? `<small>${esc(METRICS[m].unit)}</small>` : '');
export const signed = (v, dp) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), dp) : '—');

export function toast(msg, ms = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

export function setHeader(title, sub) {
  document.getElementById('view-title').textContent = title;
  document.getElementById('view-sub').textContent = sub || '';
  const t = document.getElementById('demo-toggle');
  t.setAttribute('aria-checked', String(isDemo()));
  t.classList.toggle('on', isDemo());
}

export function chartIn(id, opts) {
  const el = document.getElementById(id);
  if (el) state.cleanups.push(lineChart(el, opts));
}


// Raw readings that differ only by a device's known steady offset are shown as
// "Steady offset" rather than as a discrepancy.
export function dayStatus(f) {
  if (f.status === STATUS.PARTIAL || f.status === STATUS.SINGLE) return f.status;
  if (f.status !== STATUS.CONGRUENT && f.calStatus === STATUS.CONGRUENT) return 'offset';
  return f.status;
}
STATUS_TEXT.offset = 'Steady offset';

// One device, more than one route (e.g. Oura via Apple Health and via the Oura API).
export function mixedText(s) {
  const x = mixedRoutes(state.all[s]);
  if (!x) return '';
  return `${sourceName(s)}'s ${x.metrics.map((m) => METRICS[m].short).join(' and ')} come from ${x.routes.map((r) => r.label).join(' and ')}. The routes measure these differently, so trends can jump where one hands over to the other. For a clean history, remove this device's data and import it by one route.`;
}

// Sleep is the metric most often filed under different days by different vendors.
export function dayShiftWarnings() {
  const ref = state.consensus.calibration?.sleep_total?.ref;
  if (!ref) return [];
  return detectDayShift(state.datasets, 'sleep_total', ref).map((x) => ({
    ...x,
    text: `${sourceName(x.source)}'s sleep lines up better with ${sourceName(ref)} when moved ${x.lag > 0 ? 'one day later' : 'one day earlier'} (correlation ${x.rBest.toFixed(2)} vs ${x.r0.toFixed(2)}). The two apps probably file a night under different dates, so day-by-day comparisons of sleep may be off by one.`,
  }));
}

// Accessible table view of a chart's series (also handy for copying numbers).
export function chartTable(title, dates, series, dp) {
  const rows = [...dates].reverse().filter((d) => series.some((s) => isNum(s.values[d])));
  if (!rows.length) return '';
  return `<details class="data-table"><summary>Show ${esc(title.toLowerCase())} as a table</summary><div class="table-scroll"><table><thead><tr><th>Date</th>${series.map((s) => `<th class="r">${esc(s.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((d) => `<tr><td>${longDate(d)}</td>${series.map((s) => `<td class="r">${isNum(s.values[d]) ? fmt(s.values[d], dp) : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}
