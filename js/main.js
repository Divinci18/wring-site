import { SOURCES, SOURCE_IDS, METRICS, METRIC_IDS, DEFAULT_RELIABILITY, isIncluded, pairedIds, activeDatasets, focusOn } from './core/model.js';
import { buildConsensus, compareAll, compareMetric, agreementInsights, detectDayShift, STATUS } from './core/fusion.js';
import { computeCharge, chargeBand, COMPONENTS, DEFAULT_WEIGHTS } from './core/charge.js';
import { assessWellbeing } from './core/wellbeing.js';
import { runProbation, activeOn, describe, evidence, PROBATION, WEEKDAYS } from './core/probation.js';
import { deviceHealth, HEALTH } from './core/devicehealth.js';
import { store } from './core/store.js';
import { dayRange, todayKey, fmt, isNum, addDays } from './core/util.js';
import { generateDemo, DEMO_LATEST_FIRMWARE } from './sources/demo.js';
import { syncOura, serverStatus } from './sources/oura.js';
import { readFiles } from './sources/anyfile.js';
import { summarize as summarizeAH, buildDatasets as buildAH } from './sources/applehealth.js';
import { BleDevice, bleSupported } from './sources/ble.js';
import { lineChart, sparkline, ring, dotRow, heatmap, legend, esc, longDate } from './ui/charts.js';

// ------------------------------------------------------------------ state
const state = {
  all: {},             // every stored dataset, including devices excluded from the metrics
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
  pendingApple: null,  // a parsed Apple Health export waiting for the person to confirm which app is which device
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
const ctx = () => (state.focus ? { datasets: focusOn(state.datasets, state.focus), consensus: state.focusCons } : fusedCtx());
const isDemo = () => Object.values(state.all).some((d) => d?.demo);
const latestFw = (s) => state.settings.latestFirmware[s] ?? (state.all[s]?.demo ? DEMO_LATEST_FIRMWARE[s] : null);
const paired = () => pairedIds(state.settings.devices, state.all);
const included = (s) => isIncluded(s, state.settings.devices);

function recompute() {
  state.settings = store.settings();
  state.all = store.loadDatasets();
  state.datasets = activeDatasets(state.all, state.settings.devices);
  if (state.focus && !state.datasets[state.focus]) state.focus = null; // excluded, unpaired or removed
  const today = todayKey();
  const opts = { calibrate: state.settings.calibrate !== false, today };
  state.consensus = buildConsensus(state.datasets, state.settings.reliability, opts);
  state.focusCons = state.focus ? buildConsensus(focusOn(state.datasets, state.focus), state.settings.reliability, opts) : null;
  fusedChargeCache.clear();
  state.probation = runProbation(state.consensus);
  state.adjusted = state.probation.adjusts ? buildConsensus(state.datasets, state.settings.reliability, { ...opts, adjust: state.probation.factor }) : null;
  adjChargeCache.clear();
  const dates = state.consensus.dates.filter((d) => d <= today);
  state.end = dates.at(-1) || today;
  if (!state.selected || state.selected > state.end) state.selected = state.end;
  chargeCache.clear();
}

// Charge from every included device, whatever the filter.
function fusedCharge(date) {
  if (!fusedChargeCache.has(date)) fusedChargeCache.set(date, computeCharge(fusedCtx(), date, state.settings));
  return fusedChargeCache.get(date);
}
// Charge as filtered: the focused device's own Charge, or the fused one.
function charge(date) {
  if (!state.focus) return fusedCharge(date);
  if (!chargeCache.has(date)) chargeCache.set(date, computeCharge(ctx(), date, state.settings));
  return chargeCache.get(date);
}

// ------------------------------------------------------------------ device filter
const focusName = () => SOURCES[state.focus]?.name ?? '';
const dimmed = (s) => !!state.focus && s !== state.focus;
const MUTED = 'var(--ink-3)';
// A chart series for a device: the focused device keeps its colour, the others are greyed out.
const seriesFor = (s, base) => (dimmed(s) ? { ...base, color: MUTED, width: 1.25, muted: true } : base);
function setFocus(s) {
  state.focus = s && s !== state.focus && state.datasets[s] ? s : null;
  try { state.focus ? sessionStorage.setItem('wring:focus', state.focus) : sessionStorage.removeItem('wring:focus'); } catch { /* private mode */ }
  recompute();
  render();
}
// Mean raw difference (device − focused device) over the shared days.
function diffVsFocus(s, m, dates) {
  const a = state.datasets[s]?.days, b = state.datasets[state.focus]?.days;
  const d = dates.map((k) => [a?.[k]?.[m], b?.[k]?.[m]]).filter(([x, y]) => isNum(x) && isNum(y)).map(([x, y]) => x - y);
  return d.length ? { value: d.reduce((p, q) => p + q, 0) / d.length, n: d.length } : null;
}
const range = () => dayRange(state.end, state.range);

// ------------------------------------------------------------------ probation: adjusted view
// Every rating shown by default uses the configured (unbiased) weights. The
// probation-ADJUSTED rating, which relies less on devices whose readings keep
// falling out of agreement, stays hidden until a "Show adjusted" button is
// pressed or the metric of concern is opened on the Compare page.
function adjCharge(date) {
  if (!state.adjusted) return charge(date);
  if (!adjChargeCache.has(date)) adjChargeCache.set(date, computeCharge({ datasets: state.datasets, consensus: state.adjusted }, date, state.settings));
  return adjChargeCache.get(date);
}
const adjCtx = () => ({ datasets: state.datasets, consensus: state.adjusted ?? state.consensus });
function downWeighted(date, metrics = METRIC_IDS) {
  return Object.values(state.probation.records).filter((r) => metrics.includes(r.metric) && (r.factors[date] ?? 1) < 1).map((r) => ({ source: r.source, metric: r.metric, factor: r.factors[date] }));
}
const MODE_TEXT = { probation: 'On probation', reduced: 'Less reliance', pattern: 'Less reliance on some days', ok: 'Cleared' };
const MODE_TONE = { probation: 'warning', reduced: 'minor', pattern: 'minor', ok: 'congruent' };
const probChip = (r, withName = true) => chip(MODE_TONE[r.mode], `${withName ? SOURCES[r.source].name + ': ' : ''}${MODE_TEXT[r.mode]}`);
const probNow = () => activeOn(state.probation, state.end);
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// The adjusted view re-weights devices against each other, so it has no meaning for one device.
const showAdj = () => state.showAdjusted && !!state.adjusted && !state.focus;
function adjToggle(id, label = 'adjusted') {
  if (!state.adjusted || state.focus) return '';
  return `<button class="btn btn-sm" data-adj="${id}" aria-pressed="${state.showAdjusted}" title="Show the rating with less reliance on devices whose readings keep falling out of agreement">${state.showAdjusted ? 'Hide' : 'Show'} ${esc(label)}</button>`;
}
function dwText(list) {
  return list.map((x) => `${SOURCES[x.source].name} ${METRICS[x.metric].short} ×${x.factor.toFixed(2)}`).join(' · ');
}
function adjChargeBlock(c, a, date) {
  const dw = downWeighted(date);
  const diff = isNum(a.score) && isNum(c.score) ? Math.round(a.score) - Math.round(c.score) : null;
  return `<div class="adj-box"><div><span class="fine">Adjusted for devices on probation:</span> <b class="num">${isNum(a.score) ? Math.round(a.score) : '—'}</b>${isNum(diff) ? ` <span class="fine">(${diff ? signed(diff, 0) : 'same'} vs unbiased ${Math.round(c.score)})</span>` : ''}</div>
    <div class="fine">${dw.length ? `Less reliance on this day: ${esc(dwText(dw))}` : 'No device is relied on less on this day, so the adjusted value is the same.'}</div></div>`;
}

// ------------------------------------------------------------------ small render helpers
const srcColor = (s) => `var(--src-${s})`;
// A device name label. Names of devices in the metrics work as the device filter
// (click to show that device's values, click again for all); others are greyed out.
const srcAttr = (s, cls = '') => `class="src${cls}${dimmed(s) ? ' dim' : ''}"${state.datasets[s] ? ` data-focus="${s}" title="${state.focus === s ? 'Show all devices' : `Show metrics for ${esc(SOURCES[s].name)}`}"` : ''} style="--c:${srcColor(s)}"`;
const srcChip = (s) => `<span ${srcAttr(s, ' src-chip')}>${esc(SOURCES[s]?.name ?? s)}</span>`;
const srcChips = (list) => `<span class="chips">${(list || []).map(srcChip).join('')}</span>`;
const GLYPH = { ok: '✓', good: '✓', congruent: '✓', warning: '!', minor: '!', serious: '!', critical: '✕', discrepant: '✕', unknown: '?', none: '–', na: '–', single: '1', partial: '…', offset: '≈' };
const STATUS_TEXT = { congruent: 'Congruent', minor: 'Minor gap', discrepant: 'Discrepant', single: 'Single source', partial: 'In progress' };
const chip = (tone, text) => `<span class="status t-${tone}"><i aria-hidden="true">${GLYPH[tone] ?? '?'}</i>${esc(text)}</span>`;
const isSleepMin = (m) => m.startsWith('sleep_') && m !== 'sleep_eff';
const hm = (v) => `${Math.floor(v / 60)}h ${String(Math.round(v % 60)).padStart(2, '0')}m`;
const val = (m, v) => (!isNum(v) ? '—' : isSleepMin(m) && v >= 60 ? hm(v) : fmt(v, METRICS[m].dp));
const dpFor = (meta, v) => meta.dp || (Math.abs(v ?? 0) < 10 ? 1 : 0);
const unit = (m, v) => (METRICS[m].unit && !(isSleepMin(m) && v >= 60) ? `<small>${esc(METRICS[m].unit)}</small>` : '');
const signed = (v, dp) => (isNum(v) ? (v > 0 ? '+' : v < 0 ? '−' : '') + fmt(Math.abs(v), dp) : '—');

function toast(msg, ms = 3500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

function setHeader(title, sub) {
  document.getElementById('view-title').textContent = title;
  document.getElementById('view-sub').textContent = sub || '';
  document.getElementById('demo-badge').hidden = !isDemo();
}

function chartIn(id, opts) {
  const el = document.getElementById(id);
  if (el) state.cleanups.push(lineChart(el, opts));
}

// ------------------------------------------------------------------ OVERVIEW
function viewOverview(root) {
  const has = Object.keys(state.datasets).length > 0;
  setHeader('Overview', has ? `Latest data ${longDate(state.end)}` : 'Connect a device to begin');
  if (!has && Object.keys(state.all).length) {
    root.innerHTML = `<div class="card"><h2>Every device is excluded from the metrics</h2><p class="muted">Your data is still stored. Switch at least one device back to <b>Use in metrics</b> on the Devices page.</p>
      <div class="row"><a class="btn btn-primary" href="#devices">Choose devices</a></div></div>`;
    return;
  }
  if (!has) {
    root.innerHTML = `<div class="card"><h2>Welcome to Wring</h2><p class="muted">Wring fuses your wearables (Garmin, Amazfit, Oura, Ultrahuman, WHOOP, Fitbit, Apple Watch and Huawei) into one view, highlights where they agree and disagree, and builds your own Charge score from all of them.</p>
      <div class="row"><button class="btn btn-primary" id="load-demo">Explore with demo data</button><a class="btn" href="#devices">Choose your devices</a><a class="btn" href="#sources">Import data</a></div></div>`;
    root.querySelector('#load-demo').onclick = loadDemo;
    return;
  }

  const F = state.focus;
  const c = charge(state.end);
  const fc = fusedCharge(state.end);
  const charges = dayRange(state.end, 14).map(charge);
  const wb = assessWellbeing(ctx(), state.end, charges, state.settings);
  const wbAdj = showAdj() ? assessWellbeing(adjCtx(), state.end, dayRange(state.end, 14).map(adjCharge), state.settings) : null;
  const vendorRef = [];
  const oR = state.datasets.oura?.vendor?.[state.end]?.readiness;
  const gB = state.datasets.garmin?.vendor?.[state.end]?.body_battery;
  if (isNum(oR) && !dimmed('oura')) vendorRef.push(`Oura readiness <b>${oR}</b>`);
  if (isNum(gB) && !dimmed('garmin')) vendorRef.push(`Garmin Body Battery <b>${gB}</b>`);

  const demoBanner = isDemo() ? `<div class="callout warn">You're viewing <b>simulated demo data</b> with a few planted problems to show what Wring detects. <a href="#sources">Connect your devices</a> to replace it.</div>` : '';

  root.innerHTML = `${demoBanner}
  <div class="grid g-hero">
    <section class="card">
      <div class="card-h"><h2>${F ? `${esc(focusName())} Charge` : 'Wring Charge'}</h2><span class="row">${adjToggle('hero')}<a class="sub" href="#charge">How it's built →</a></span></div>
      <div class="hero">
        ${ring(c.score, { tone: c.band.tone, label: F ? `${focusName()} Charge` : 'Charge' })}
        <div>
          ${chip(c.band.tone, c.band.label)}
          <div class="hero-label">${esc(chargeHeadline(c))}</div>
          ${c.insufficient ? '<p class="fine">Charge needs HRV, resting HR or sleep plus at least half of the inputs. Personal baselines need about 5 days of data per device.</p>' : ''}
          <dl class="kv">
            <dt>Confidence</dt><dd>${Math.round(c.confidence * 100)}%<div class="conf"><span style="width:${Math.round(c.confidence * 100)}%"></span></div></dd>
            <dt>Built from</dt><dd>${srcChips(Object.keys(c.bySource))}</dd>
            ${vendorRef.length ? `<dt>Vendor scores</dt><dd class="fine">${vendorRef.join(' · ')}</dd>` : ''}
          </dl>
          ${showAdj() ? adjChargeBlock(c, adjCharge(state.end), state.end) : ''}
        </div>
      </div>
      <div class="mini-scores">${F ? `<div class="mini dim"><div class="l"><span class="src dim" data-focus="" title="Show all devices" style="--c:var(--src-fused)">All devices</span></div><div class="v">${isNum(fc.score) ? Math.round(fc.score) : '—'}</div></div>` : ''}${paired().filter(included).map((s) => `<div class="mini${dimmed(s) ? ' dim' : s === F ? ' on' : ''}"><div class="l"><span ${srcAttr(s)}>${SOURCES[s].name} only</span></div><div class="v">${isNum(fc.bySource[s]?.score) ? Math.round(fc.bySource[s].score) : '—'}</div>${!isNum(fc.bySource[s]?.score) ? `<div class="fine">${state.datasets[s] ? 'not enough data today' : 'no data yet'}</div>` : ''}</div>`).join('')}</div>
    </section>
    <section class="card">
      <div class="card-h"><h2>Physiological wellbeing</h2><span class="row">${adjToggle('wb')}<span class="sub">last 7 days vs your baseline</span></span></div>
      <div class="row" style="gap:16px;margin-bottom:16px"><div class="big">${isNum(wb.overall) ? Math.round(wb.overall) : '—'}</div><div>${chip(wb.band.tone, wb.band.label)}<div class="fine">${F ? `Six domains, from ${esc(focusName())} alone` : 'Six domains, each traced to its devices'}</div></div></div>
      ${wbAdj ? `<div class="adj-box"><span class="fine">Adjusted for devices on probation:</span> <b class="num">${isNum(wbAdj.overall) ? Math.round(wbAdj.overall) : '—'}</b> <span class="fine">(${wbAdj.domains.map((d) => `${esc(d.label)} ${Math.round(d.score)}`).join(' · ')})</span></div>` : ''}
      <div class="domains">${wb.domains.map((d) => `<details class="domain-d"><summary class="domain"><span>${esc(d.label)}</span><div class="bar t-${d.band.tone}" role="img" aria-label="${esc(d.label)} ${Math.round(d.score)} of 100"><span style="width:${Math.round(d.score)}%"></span></div><span class="num r">${Math.round(d.score)}</span></summary>${d.findings.map((f) => `<div class="finding"><p>${esc(f.text)}</p>${srcChips(f.sources)}</div>`).join('')}</details>`).join('')}</div>
      <p class="fine">General wellness information, not a medical assessment. Tap a domain to see what it's based on and which devices it came from.</p>
    </section>
  </div>

  <section class="card">
    <div class="card-h"><h2>Today's readings across devices</h2><span class="sub">${longDate(state.end)} · ${F ? `${esc(focusName())}'s reading, then the other devices and their raw difference from it` : 'consensus value, then each device'} · tap a tile to compare</span>${adjToggle('tiles', 'adjusted values')}</div>
    <div class="tiles">${METRIC_IDS.map(metricTile).filter(Boolean).join('')}</div>
  </section>

  <div class="grid g2">
    <section class="card"><div class="card-h"><h2>Insights</h2><span class="sub">${state.range}-day window</span></div><div class="insights">${insightsHTML(wb)}</div></section>
    <section class="card"><div class="card-h"><h2>Device status</h2><a class="sub" href="#devices">Details →</a></div>${deviceStrip()}</section>
  </div>`;

  root.querySelectorAll('.tile[data-m]').forEach((el) => {
    const go = () => { state.metric = el.dataset.m; location.hash = '#compare'; };
    el.onclick = go;
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  });
}

function chargeHeadline(c) {
  if (!isNum(c.score)) return 'Not enough data yet';
  // 'Body signals' sits at 100 on any normal day and load is not a recovery
  // measure, so neither should headline a good day.
  const comps = Object.entries(c.components).filter(([id, v]) => isNum(v.score) && (v.score < 50 || !['signals', 'load'].includes(id)));
  if (!comps.length) return '';
  const lo = comps.sort((a, b) => a[1].score - b[1].score)[0];
  const hi = comps.at(-1);
  if (lo[1].score < 50) return `${COMPONENTS[lo[0]].label} is holding you back`;
  if (hi[1].score >= 80) return `Strong ${COMPONENTS[hi[0]].label.toLowerCase()} today`;
  return 'Steady day';
}

// Raw readings that differ only by a device's known steady offset are shown as
// "Steady offset" rather than as a discrepancy.
function dayStatus(f) {
  if (f.status === STATUS.PARTIAL || f.status === STATUS.SINGLE) return f.status;
  if (f.status !== STATUS.CONGRUENT && f.calStatus === STATUS.CONGRUENT) return 'offset';
  return f.status;
}
STATUS_TEXT.offset = 'Steady offset';

function metricTile(m) {
  const F = state.focus;
  const has = (d) => { const x = state.consensus.days[d]?.[m]; return x && (!F || isNum(x.sources[F])); };
  let date = state.end;
  for (let i = 1; !has(date) && i <= 2; i++) date = addDays(state.end, -i);
  if (!has(date)) return '';
  const f = state.consensus.days[date][m];
  // with a device in focus, the tile shows that device's own reading
  const v = F ? f.sources[F] : f.value;
  const st = F && f.outlier === F ? 'discrepant' : dayStatus(f);
  const stText = F && f.outlier === F ? 'Off from the others' : STATUS_TEXT[st];
  const ref = state.consensus.calibration?.[m]?.ref;
  const spark = sparkline(dayRange(state.end, Math.min(state.range, 30)).map((d) => (F ? state.datasets[F].days[d]?.[m] : state.consensus.days[d]?.[m]?.value)), { color: F ? srcColor(F) : 'var(--ink-2)' });
  const probs = probNow().filter((r) => r.metric === m && r.mode !== 'ok' && !dimmed(r.source));
  const diff = (x) => (F && isNum(x) && isNum(v) ? ` <span class="fine">(${signed(x - v, METRICS[m].dp)})</span>` : '');
  const a = showAdj() ? state.adjusted.days[date]?.[m] : null;
  const adj = a && isNum(a.value) && Math.abs(a.value - f.value) >= 10 ** -(METRICS[m].dp || 0) / 2 ? a : null;
  return `<div class="tile" data-m="${m}" role="button" tabindex="0" aria-label="${esc(METRICS[m].label)}${F ? ` from ${esc(focusName())}` : ''}: ${esc(val(m, v))} ${esc(METRICS[m].unit)}, ${esc(stText)}. Open comparison.">
    <div class="tile-top"><h3>${esc(METRICS[m].label)}</h3>${chip(st, stText)}</div>
    <div class="tile-top"><div class="tile-v num">${val(m, v)}${unit(m, v)}</div>${spark}</div>
    <div class="tile-src">${SOURCE_IDS.filter((s) => s in f.sources).map((s) => `<div class="${dimmed(s) ? 'dim' : ''}"><span ${srcAttr(s)}>${SOURCES[s].name}</span><span class="num ${f.outlier === s ? 'out' : ''}" ${f.outlier === s ? 'title="Outlier, excluded from the consensus"' : ''}>${val(m, f.sources[s])}${f.outlier === s ? ' · outlier' : ''}${s === F ? '' : diff(f.sources[s])}</span></div>`).join('')}${F && Object.keys(f.sources).length > 1 ? `<div class="dim"><span class="src dim" style="--c:var(--src-fused)">Consensus</span><span class="num">${val(m, f.value)}${diff(f.value)}</span></div>` : ''}</div>
    ${st === STATUS.PARTIAL ? '<div class="fine">So far today. Devices sync at different times, so this isn\'t graded until tomorrow.</div>' : ''}
    ${!F && ref && Object.keys(f.sources).length > 1 && st !== STATUS.PARTIAL ? `<div class="fine">Consensus on ${esc(SOURCES[ref].name)}'s scale</div>` : ''}
    ${date !== state.end ? `<div class="fine">from ${longDate(date)}</div>` : ''}
    ${probs.length ? `<div class="tile-prob">${probs.map((r) => probChip(r)).join('')}</div>` : ''}
    ${adj ? `<div class="fine adj-v">Adjusted: <b>${val(m, adj.value)}</b>${unit(m, adj.value)}</div>` : ''}
  </div>`;
}

function insightsHTML(wb) {
  const items = [];
  for (const s of SOURCE_IDS) {
    if (!state.datasets[s]) continue;
    const h = deviceHealth(s, state.datasets[s], state.end, latestFw(s));
    const probs = [
      h.firmware.status === HEALTH.WARN && { tone: 'warning', text: h.firmware.text },
      h.battery.status !== HEALTH.OK && h.battery.status !== HEALTH.UNKNOWN && { tone: h.battery.status, text: `Battery ${h.battery.text}` },
      h.sync.status !== HEALTH.OK && { tone: h.sync.status === HEALTH.UNKNOWN ? 'unknown' : h.sync.status, text: h.sync.text },
      ...h.sensors.filter((x) => x.check.status === HEALTH.BAD || x.check.status === HEALTH.WARN).map((x) => ({ tone: x.check.status, text: `${x.label}: ${x.check.text}` })),
    ].filter(Boolean);
    probs.forEach((p) => items.push({ ...p, sources: [s], prio: p.tone === 'critical' ? 0 : 2 }));
  }
  for (const d of wb.domains) for (const f of d.findings) if (d.id === 'illness' && d.flagged?.length) items.push({ tone: 'serious', text: f.text, sources: f.sources, prio: 1 });
  for (const w of dayShiftWarnings()) items.push({ tone: 'warning', text: w.text, sources: [w.source, w.ref], prio: 1 });
  for (const r of probNow()) items.push({ tone: MODE_TONE[r.mode], text: describe(r, longDate), sources: [r.source], prio: r.mode === 'ok' ? 4 : 1, note: r.mode !== 'ok' && r.mode !== 'probation' ? 'Your ratings still use the unchanged weights. Use "Show adjusted" to see the adjusted ones.' : null });
  const ins = agreementInsights(compareAll(state.consensus, range()));
  const lowAgreement = new Set(ins.filter((i) => i.kind === 'discrepant').map((i) => i.metric));
  const offsetMetrics = new Set(ins.filter((i) => i.kind === 'offset').map((i) => i.metric));
  for (const i of ins) {
    if (i.kind === 'outlier' && lowAgreement.has(i.metric)) continue;
    // a steady offset already explains the per-device biases for that metric
    if (i.kind === 'bias' && offsetMetrics.has(i.metric)) continue;
    const tone = { congruent: 'congruent', discrepant: 'discrepant', outlier: 'discrepant', offset: 'offset' }[i.kind] ?? 'minor';
    items.push({ tone, text: i.text, note: i.note, sources: i.sources, prio: { congruent: 5 }[i.kind] ?? 3 });
  }
  items.sort((a, b) => a.prio - b.prio);
  const shown = state.focus ? items.filter((i) => (i.sources || []).includes(state.focus)) : items;

  if (!shown.length) return `<p class="muted">Nothing notable${state.focus ? ` for ${esc(focusName())}` : ''}.</p>`;
  return shown.slice(0, 8).map((i) => `<div class="insight"><span class="status t-${i.tone}"><i aria-hidden="true">${GLYPH[i.tone] ?? '?'}</i><span class="sr">${esc(TONE_TEXT[i.tone] ?? '')}</span></span><div><p>${esc(i.text)}</p>${i.note ? `<p class="note">${esc(i.note)}</p>` : ''}${srcChips(i.sources)}</div></div>`).join('');
}

const TONE_TEXT = { congruent: 'Agrees', discrepant: 'Disagrees', offset: 'Steady offset', minor: 'Note', warning: 'Warning', critical: 'Problem', serious: 'Attention', unknown: 'Unknown' };

// Sleep is the metric most often filed under different days by different vendors.
function dayShiftWarnings() {
  const ref = state.consensus.calibration?.sleep_total?.ref;
  if (!ref) return [];
  return detectDayShift(state.datasets, 'sleep_total', ref).map((x) => ({
    ...x,
    text: `${SOURCES[x.source].name}'s sleep lines up better with ${SOURCES[ref].name} when moved ${x.lag > 0 ? 'one day later' : 'one day earlier'} (correlation ${x.rBest.toFixed(2)} vs ${x.r0.toFixed(2)}). The two apps probably file a night under different dates, so day-by-day comparisons of sleep may be off by one.`,
  }));
}

function deviceStrip() {
  return `<div class="table-scroll"><table><thead><tr><th>Device</th><th>Battery</th><th>Sync</th><th>Firmware</th><th>Sensors</th></tr></thead><tbody>${paired().map((s) => {
    const h = deviceHealth(s, state.all[s], state.end, latestFw(s));
    const dim = dimmed(s) ? ' class="dim"' : '';
    if (!h.connected) return `<tr><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td><td colspan="4" class="muted">No data yet · <a href="#sources">import</a></td></tr>`;
    if (!included(s)) return `<tr class="dim"><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td><td colspan="4">${chip('none', 'Excluded from metrics')} <a class="fine" href="#devices">change</a></td></tr>`;
    const bad = h.sensors.filter((x) => [HEALTH.BAD, HEALTH.WARN].includes(x.check.status)).length;
    return `<tr${dim}><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td>
      <td>${chip(h.battery.status, isNum(h.device.battery) ? `${Math.round(h.device.battery)}%` : '—')}</td>
      <td>${chip(h.sync.status, h.sync.hours != null ? (h.sync.hours < 24 ? `${Math.max(1, Math.round(h.sync.hours))}h` : `${Math.round(h.sync.hours / 24)}d`) : '—')}</td>
      <td>${chip(h.firmware.status, h.firmware.status === HEALTH.WARN ? 'Update' : h.firmware.status === HEALTH.OK ? 'Latest' : 'Unknown')}</td>
      <td>${chip(bad ? (h.sensors.some((x) => x.check.status === HEALTH.BAD) ? 'critical' : 'warning') : 'ok', bad ? `${bad} issue${bad > 1 ? 's' : ''}` : 'All OK')}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

// ------------------------------------------------------------------ CHARGE
function viewCharge(root) {
  const F = state.focus;
  setHeader('Charge', F ? `${focusName()}'s own Charge, with the other devices greyed out for reference` : 'Your own body-battery, fused from every device');
  const dates = range();
  const series = dates.map(fusedCharge);
  const sel = charge(state.selected);
  const fusedSel = fusedCharge(state.selected);
  const fusedVals = Object.fromEntries(series.map((c) => [c.date, c.score]));
  const chartSeries = [
    F
      ? { id: 'fused', label: 'Wring Charge (all devices)', color: MUTED, dash: true, muted: true, values: fusedVals, width: 1.5 }
      : { id: 'fused', label: 'Wring Charge', color: 'var(--src-fused)', values: fusedVals, width: 2.5 },
    ...SOURCE_IDS.filter((s) => state.datasets[s]).map((s) => seriesFor(s, { id: s, label: `${SOURCES[s].name} only`, color: srcColor(s), width: s === F ? 2.5 : 1.5, values: Object.fromEntries(series.map((c) => [c.date, c.bySource[s]?.score])) })),
  ];
  if (F) chartSeries.unshift(chartSeries.splice(chartSeries.findIndex((x) => x.id === F), 1)[0]);
  if (showAdj()) chartSeries.splice(1, 0, { id: 'adj', label: 'Adjusted Charge', color: 'var(--src-fused)', dash: true, width: 2, values: Object.fromEntries(dates.map((d) => [d, adjCharge(d).score])) });
  const w = state.settings.weights;

  root.innerHTML = `
  <section class="card">
    <div class="card-h"><h2>Charge over time</h2><span class="row">${adjToggle('charge', 'adjusted Charge')}<span class="sub">Click a day to inspect it</span></span></div>
    ${legend(chartSeries)}
    <div class="chart" id="charge-chart"></div>
  </section>
  <div class="grid g2">
    <section class="card">
      <div class="card-h"><h2>${longDate(state.selected)}</h2>${chip(sel.band.tone, `${isNum(sel.score) ? Math.round(sel.score) : '—'} · ${sel.band.label}`)}</div>
      ${showAdj() ? adjChargeBlock(sel, adjCharge(state.selected), state.selected) : ''}
      <p class="fine">${F ? `Bar = ${esc(focusName())}'s component score; dots = the same component from each device alone (others greyed).` : 'Bar = fused component score; dots = the same component computed from each device alone.'}</p>
      ${Object.keys(COMPONENTS).map((id) => {
        const comp = sel.components[id];
        if (!comp) return `<div class="comp"><span>${COMPONENTS[id].label}</span><span class="muted fine">no data</span><span></span></div>`;
        const dots = Object.entries(fusedSel.components[id]?.bySource || comp.bySource || {}).map(([s, v]) => ({ value: v, color: dimmed(s) ? MUTED : srcColor(s), label: SOURCES[s].name }));
        const inputs = Object.entries(comp.inputs || {}).map(([m, inp]) => `<span>${esc(METRICS[m].short)}: ${srcChips(inp.used)}${inp.outlier ? ` ${chip('discrepant', `${SOURCES[inp.outlier].name} excluded`)}` : ''}</span>`).join('');
        return `<div class="comp"><span>${COMPONENTS[id].label} <span class="fine">×${(w[id] ?? 0).toFixed(2)}</span></span>${dotRow(comp.score, dots)}<b class="num r">${Math.round(comp.score)}</b><div class="detail"><span>${esc(comp.detail || '')}</span>${inputs}</div></div>`;
      }).join('')}
      <p class="fine">Confidence ${Math.round(sel.confidence * 100)}% = data coverage ${Math.round(sel.coverage * 100)}% × device agreement after calibration.</p>
      ${chartTable('Charge data', dates, chartSeries, 0)}
    </section>
    <section class="card">
      <div class="card-h"><h2>The formula</h2><a class="sub" href="#formula">Tune weights →</a></div>
      <div class="formula">Charge = Σ wᵢ·componentᵢ ÷ Σ wᵢ   (components with data)

HRV      ${w.hrv.toFixed(2)}  65 + 20·z(ln HRV vs ${state.settings.baselineDays}-day baseline)
RHR      ${w.rhr.toFixed(2)}  65 + 20·z(−RHR vs baseline)
Sleep    ${w.sleep.toFixed(2)}  60% duration/need · 25% deep+REM · 15% efficiency
Load     ${w.load.toFixed(2)}  80 − 60·(acute:chronic − 1) − hard-day penalty
Stress   ${w.stress.toFixed(2)}  100 − yesterday's avg stress
Signals  ${w.signals.toFixed(2)}  100 − temp & respiration deviation penalties</div>
      <p class="fine">Each metric is first fused across devices. Each device is calibrated onto the most-trusted device's scale (removing steady offsets), values are weighted by how reliable each device is for that metric, and a device that still disagrees with the other two is excluded for that day. A Charge is only shown when HRV, resting HR or sleep is available and at least half the weighted inputs are present. Vendor scores (Oura readiness, Garmin Body Battery) are shown for reference only and are never inputs.</p>
      <table><thead><tr><th>Device</th><th class="r">Charge</th><th class="r">Coverage</th><th>Vendor score</th></tr></thead><tbody>
      ${SOURCE_IDS.filter((s) => state.datasets[s]).map((s) => {
        const b = fusedSel.bySource[s];
        const v = state.datasets[s].vendor?.[state.selected] || {};
        const vs = [isNum(v.readiness) && `Readiness ${v.readiness}`, isNum(v.body_battery) && `Body Battery ${v.body_battery}`].filter(Boolean).join(' · ');
        return `<tr${dimmed(s) ? ' class="dim"' : ''}><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td><td class="r">${isNum(b?.score) ? Math.round(b.score) : b?.insufficient ? '<span class="fine">too little data</span>' : '—'}</td><td class="r">${b ? Math.round(b.coverage * 100) + '%' : '—'}</td><td class="muted">${vs || '—'}</td></tr>`;
      }).join('')}</tbody></table>
    </section>
  </div>`;

  chartIn('charge-chart', { dates, series: chartSeries, yMin: 0, yMax: 100, height: 260, selected: state.selected, label: 'Charge over time', band: [65, 100], onSelect: (d) => { state.selected = d; render(); } });
}

// ------------------------------------------------------------------ COMPARE
function calibrationLine(cmp) {
  const c = cmp.calibration;
  if (!c?.ref || !Object.keys(c.adj || {}).length) return '';
  const meta = METRICS[cmp.metric];
  const parts = Object.entries(c.adj).map(([s, a]) => `${SOURCES[s].name} ${a.type === 'scale' ? `×${a.value.toFixed(2)}` : `${signed(a.value, dpFor(meta, a.value))} ${esc(meta.unit)}`} (${a.n} days)`);
  return `<p class="fine">Calibration: ${esc(SOURCES[c.ref].name)} is the reference for this metric. Steady differences found: ${parts.join(' · ')}. The consensus line uses the calibrated values; the device lines show the raw readings. Turn this off on the Formula page.</p>`;
}

function shiftNote(m) {
  if (m !== 'sleep_total' && !m.startsWith('sleep_')) return '';
  return dayShiftWarnings().map((w) => `<div class="callout warn">${chip('warning', 'Possible date mismatch')} ${esc(w.text)}</div>`).join('');
}

// Accessible table view of a chart's series (also handy for copying numbers).
function chartTable(title, dates, series, dp) {
  const rows = [...dates].reverse().filter((d) => series.some((s) => isNum(s.values[d])));
  if (!rows.length) return '';
  return `<details class="data-table"><summary>Show ${esc(title.toLowerCase())} as a table</summary><div class="table-scroll"><table><thead><tr><th>Date</th>${series.map((s) => `<th class="r">${esc(s.label)}</th>`).join('')}</tr></thead><tbody>${rows.map((d) => `<tr><td>${longDate(d)}</td>${series.map((s) => `<td class="r">${isNum(s.values[d]) ? fmt(s.values[d], dp) : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}

function viewCompare(root) {
  const F = state.focus;
  setHeader('Compare devices', F ? `Every device measured against ${focusName()}` : 'Where your devices agree, where they don’t, and who is off');
  const dates = range();
  const all = compareAll(state.consensus, dates);
  if (!all.length) {
    root.innerHTML = '<div class="card empty">Connect at least two devices to compare them.</div>';
    return;
  }
  const available = METRIC_IDS.filter((m) => dates.some((d) => state.consensus.days[d]?.[m]));
  if (!available.includes(state.metric)) state.metric = available[0];
  const m = state.metric;
  const meta = METRICS[m];
  const cmp = compareMetric(state.consensus, m, dates);
  const series = [
    ...SOURCE_IDS.filter((s) => dates.some((d) => isNum(state.datasets[s]?.days?.[d]?.[m]))).map((s) => seriesFor(s, { id: s, label: SOURCES[s].name, color: srcColor(s), width: s === F ? 2.5 : 2, values: Object.fromEntries(dates.map((d) => [d, state.datasets[s].days[d]?.[m]])) })),
    { id: 'fused', label: 'Consensus', color: F ? MUTED : 'var(--src-fused)', dash: true, muted: !!F, values: Object.fromEntries(dates.map((d) => [d, state.consensus.days[d]?.[m]?.value])) },
  ];
  if (showAdj()) series.push({ id: 'adj', label: 'Adjusted consensus', color: 'var(--ink-3)', dash: true, width: 2, values: Object.fromEntries(dates.map((d) => [d, state.adjusted.days[d]?.[m]?.value])) });
  const onProb = new Set(probNow().filter((r) => r.mode !== 'ok').map((r) => r.metric));

  root.innerHTML = `
  <section class="card">
    <div class="chips" id="metric-chips">${available.map((id) => `<button class="chip ${id === m ? 'on' : ''}" data-m="${id}">${esc(METRICS[id].label)}${onProb.has(id) ? '<span class="pdot" aria-hidden="true">●</span><span class="sr"> (a device is on probation or relied on less)</span>' : ''}</button>`).join('')}</div>
  </section>
  <section class="card">
    <div class="card-h"><h2>${esc(meta.label)}${meta.unit ? ` <span class="sub">(${esc(meta.unit)})</span>` : ''}</h2>
      <span class="row">${chip('congruent', `${cmp.congruent} congruent`)}${chip('minor', `${cmp.minor} minor`)}${chip('discrepant', `${cmp.discrepant} discrepant`)}<span class="fine">· ${Math.round((cmp.calAgreement ?? 0) * 100)}% agree after calibration</span>${adjToggle('cmp', 'adjusted consensus')}</span></div>
    ${legend(series)}
    <div class="chart" id="cmp-chart"></div>
    ${calibrationLine(cmp)}
    ${shiftNote(m)}
    ${meta.method ? `<p class="fine">Why they may differ: ${esc(meta.method)}</p>` : ''}
    ${chartTable(`${meta.label} data`, dates, series, meta.dp)}
  </section>
  ${probationCard(m, dates)}
  <div class="grid g2">
    <section class="card">
      <div class="card-h"><h2>Per-device accuracy vs the others</h2><span class="sub">${cmp.n} shared days · tolerance ±${fmt(cmp.discrepancies[0]?.tol ?? 0, meta.dp)} ${esc(meta.unit)}</span></div>
      <div class="table-scroll"><table><thead><tr><th>Device</th><th class="r">Days</th><th class="r">${F ? `Bias vs ${esc(focusName())}` : 'Bias'}</th><th class="r">95% limits of agreement</th><th class="r">Trend corr.</th><th class="r">Odd one out*</th></tr></thead><tbody>
      ${Object.entries(cmp.sources).map(([s, st]) => `<tr${dimmed(s) ? ' class="dim"' : ''}><td><span ${srcAttr(s)}>${SOURCES[s].name}</span></td><td class="r">${st.n}</td><td class="r">${!F ? signed(st.bias, dpFor(meta, st.bias)) : s === F ? '<span class="fine">reference</span>' : ((x) => (x ? signed(x.value, dpFor(meta, x.value)) : '—'))(diffVsFocus(s, m, dates))}</td><td class="r">${st.loa ? `${signed(st.loa[0], dpFor(meta, st.loa[0]))} to ${signed(st.loa[1], dpFor(meta, st.loa[1]))}` : '—'}</td><td class="r">${isNum(st.r) ? st.r.toFixed(2) : '—'}</td><td class="r">${st.outlierDays} d</td></tr>`).join('')}
      </tbody></table></div>
      <p class="fine">${F ? `Bias vs ${esc(focusName())} = average raw difference from ${esc(focusName())} on the days both measured (${esc(meta.unit || 'units')}).` : `Bias = average difference from the mean of the other devices (${esc(meta.unit || 'units')}).`} Limits of agreement (Bland–Altman) = the range that 95% of daily differences fall in; narrow limits mean a steady offset you can calibrate out, wide limits mean genuine scatter. Trend correlation near 1 means a device tracks your ups and downs even if it reads offset. *After calibration.</p>
    </section>
    <section class="card">
      <div class="card-h"><h2>Biggest disagreements</h2><span class="sub">${esc(meta.label)} · after calibration</span></div>
      ${cmp.discrepancies.length ? `<div class="table-scroll"><table><thead><tr><th>Date</th>${SOURCE_IDS.filter((s) => cmp.sources[s]).map((s) => `<th class="r"><span ${srcAttr(s)}>${SOURCES[s].name}</span></th>`).join('')}<th>Verdict</th></tr></thead><tbody>${cmp.discrepancies.slice(0, 8).map((d) => `<tr><td>${longDate(d.date)}</td>${SOURCE_IDS.filter((s) => cmp.sources[s]).map((s) => `<td class="r ${d.outlier === s ? 'out' : ''}">${val(m, d.sources[s])}</td>`).join('')}<td>${d.outlier ? chip('discrepant', `${SOURCES[d.outlier].name} off`) : chip(dayStatus(state.consensus.days[d.date][m]), STATUS_TEXT[dayStatus(state.consensus.days[d.date][m])])}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Once steady offsets are calibrated out, the devices agreed on every shared day in this range.</p>'}
    </section>
  </div>
  ${probationRegister(dates)}
  <section class="card">
    <div class="card-h"><h2>Agreement map</h2><span class="sub">Every metric, every day, after calibrating out steady offsets · darker = larger disagreement relative to tolerance · click a row</span></div>
    <div id="heat"></div>
    <div class="heat-legend"><span>agree</span><span class="ramp"></span><span>≥3× tolerance</span><span style="margin-left:12px" class="hc hc-none"></span><span>single / no data</span></div>
  </section>
  <section class="card">
    <div class="card-h"><h2>Agreement summary</h2><span class="sub">${state.range}-day window</span></div>
    <div class="table-scroll"><table><thead><tr><th>Metric</th><th class="r">Shared days</th><th class="r">Agreement</th><th class="r">After calibration</th><th>Most biased device</th><th>Most often the outlier</th></tr></thead><tbody>
    ${all.map((c) => {
      const worst = Object.entries(c.sources).filter(([, s]) => isNum(s.bias)).sort((a, b) => Math.abs(b[1].bias) - Math.abs(a[1].bias))[0];
      const odd = Object.entries(c.sources).sort((a, b) => b[1].outlierDays - a[1].outlierDays)[0];
      const pct = Math.round((c.agreement ?? 0) * 100);
      return `<tr><td><a href="#compare" data-m="${c.metric}" class="mlink">${esc(c.label)}</a></td><td class="r">${c.n}</td><td class="r">${chip(pct >= 80 ? 'congruent' : pct >= 50 ? 'minor' : 'discrepant', pct + '%')}</td><td class="r">${Math.round((c.calAgreement ?? 0) * 100)}%</td><td>${worst ? `${srcChip(worst[0])} <span class="fine">${worst[1].bias > 0 ? '+' : ''}${fmt(worst[1].bias, dpFor(METRICS[c.metric], worst[1].bias))}</span>` : '—'}</td><td>${odd && odd[1].outlierDays ? `${srcChip(odd[0])} <span class="fine">${odd[1].outlierDays} d</span>` : '—'}</td></tr>`;
    }).join('')}</tbody></table></div>
  </section>`;

  root.querySelectorAll('#metric-chips .chip, .mlink').forEach((el) => (el.onclick = (e) => { e.preventDefault(); state.metric = el.dataset.m; render(); }));
  chartIn('cmp-chart', {
    dates, series, height: 260, dp: meta.dp, unit: meta.unit, label: meta.label,
    tooltipExtra: (d) => {
      const f = state.consensus.days[d]?.[m];
      if (!f || f.status === STATUS.SINGLE) return '';
      return `<div class="tt-note">${STATUS_TEXT[f.status]}${f.outlier ? ` · ${SOURCES[f.outlier].name} is the outlier` : ''}</div>`;
    },
  });
  heatmap(document.getElementById('heat'), {
    rows: available.map((id) => ({ id, label: METRICS[id].label })),
    dates,
    cell: (id, d) => {
      const f = state.consensus.days[d]?.[id];
      if (!f || f.status === STATUS.SINGLE || f.status === STATUS.PARTIAL) return null;
      const vals = Object.entries(f.sources).map(([s, v]) => `${SOURCES[s].name} ${val(id, v)}`).join(', ');
      const st = dayStatus(f);
      return { severity: (f.calSpread ?? f.spread) / f.tol, title: `${longDate(d)} · ${METRICS[id].label}: ${vals} (raw), ${STATUS_TEXT[st]}${f.outlier ? `, ${SOURCES[f.outlier].name} off` : ''}` };
    },
    onSelect: (id) => { state.metric = id; render(); },
  });
}

// ------------------------------------------------------------------ PROBATION panels
function weightText(r) {
  const c = r.current;
  if (c.mode === 'reduced') return `×${c.factor.toFixed(2)} every day`;
  if (c.mode === 'pattern') return `${c.weekdays.map((i) => `${WEEKDAYS[i]} ×${c.byDay[i].toFixed(2)}`).join(', ')}${c.factor < 1 ? `; other days ×${c.factor.toFixed(2)}` : ''}`;
  return '×1.00 (unchanged)';
}

function weekStrip(ev) {
  if (!ev) return '';
  return `<div class="wk" role="table" aria-label="Days out of agreement by weekday, ${esc(ev.label)}"><div role="row">${WEEK_ORDER.map((i) => {
    const x = ev.byDay[i];
    const rate = x.judged ? x.flagged / x.judged : 0;
    return `<span role="cell" class="wk-c" style="--sev:${rate.toFixed(2)}" title="${WEEKDAYS[i]}: ${x.flagged} of ${x.judged} comparable days out of agreement"><b>${WEEKDAYS[i]}</b><span>${x.flagged}/${x.judged}</span></span>`;
  }).join('')}</div></div><p class="fine">Out-of-agreement days by weekday (${esc(ev.label)}: ${ev.flagged} of ${ev.judged} comparable days).</p>`;
}

function timeline(r, dates) {
  return `<div class="tl" aria-hidden="true">${dates.map((d) => {
    const mode = r.modes[d] ?? 'ok';
    const fl = r.flags[d];
    const cls = !fl ? 'tl-na' : fl.flagged ? 'tl-x' : 'tl-ok';
    return `<span class="tl-c tl-${mode} ${cls}" title="${longDate(d)} · ${MODE_TEXT[mode] === 'Cleared' ? 'normal weight' : MODE_TEXT[mode]}${fl ? (fl.flagged ? ' · out of agreement' : ' · agreed') : ' · not comparable'}${r.factors[d] < 1 ? ` · weight ×${r.factors[d].toFixed(2)} in the adjusted view` : ''}"></span>`;
  }).join('')}</div><div class="tl-legend fine"><span><i class="tl-c tl-x"></i>out of agreement</span><span><i class="tl-c tl-ok"></i>agreed</span><span><i class="tl-c tl-probation"></i>probation</span><span><i class="tl-c tl-reduced"></i>less reliance</span></div>`;
}

// Shown when the metric of concern is opened: unbiased and adjusted side by side.
function probationCard(m, dates) {
  const recs = Object.values(state.probation.records).filter((r) => r.metric === m && r.episodes.some((e) => e.start >= dates[0] || r.current.mode !== 'ok'));
  if (!recs.length) return '';
  const meta = METRICS[m];
  let d = state.end;
  for (let i = 0; i < 3 && !state.consensus.days[d]?.[m]; i++) d = addDays(d, -1);
  const u = state.consensus.days[d]?.[m];
  const a = state.adjusted?.days[d]?.[m];
  const dw = downWeighted(d, [m]);
  // the most recent day in range where the adjusted consensus actually differs
  const half = 10 ** -(meta.dp || 0) / 2;
  const diffDay = [...dates].reverse().find((k) => {
    const x = state.consensus.days[k]?.[m]?.value, y = state.adjusted?.days[k]?.[m]?.value;
    return isNum(x) && isNum(y) && Math.abs(x - y) >= half;
  });
  const du = diffDay && state.consensus.days[diffDay][m].value;
  const da = diffDay && state.adjusted.days[diffDay][m].value;
  return `<section class="card" id="probation-card">
    <div class="card-h"><h2>Probation · ${esc(meta.label)}</h2><span class="sub">${PROBATION.lookbackDays}-day look-back, ${PROBATION.watchDays}-day watch, then a decision</span></div>
    ${u ? `<div class="adj-box"><div><span class="fine">${longDate(d)} consensus, unbiased (your weights):</span> <b class="num">${val(m, u.value)}</b>${unit(m, u.value)} &nbsp; <span class="fine">adjusted:</span> <b class="num">${val(m, a?.value ?? u.value)}</b>${unit(m, a?.value ?? u.value)}</div><div class="fine">${dw.length ? `Less reliance on this day: ${esc(dwText(dw))}` : 'No device is relied on less for this metric on this day.'}</div></div>` : ''}
    ${diffDay && diffDay !== d ? `<p class="fine">Last day the adjustment made a difference: <b>${longDate(diffDay)}</b>, unbiased ${val(m, du)} vs adjusted ${val(m, da)} (${esc(dwText(downWeighted(diffDay, [m])))}).</p>` : ''}
    ${recs.map((r) => {
      const mode = r.current.mode;
      const rr = { ...r, mode };
      const eps = r.episodes.filter((e) => e.start >= addDays(state.end, -120));
      return `<div class="prob-rec">
        <div class="row">${srcChip(r.source)}<span class="fine">${esc(r.sensor ?? '')}</span><span style="margin-left:auto">${probChip(rr, false)}</span></div>
        <p>${esc(describe(r, longDate))}</p>
        ${weekStrip(evidence(r))}
        ${timeline(r, dates)}
        <p class="fine">Weight in the adjusted view: ${esc(weightText(r))}.</p>
        <details class="data-table"><summary>Probation history (${eps.length})</summary><div class="table-scroll"><table><thead><tr><th>Started</th><th>Why</th><th>Look-back</th><th>Watch</th><th>Decision</th></tr></thead><tbody>${[...eps].reverse().map((e) => `<tr><td>${longDate(e.start)}</td><td>${e.trigger === 'jump' ? 'broke from its own level' : 'odd one out'}</td><td>${e.lookback.flagged}/${e.lookback.judged}</td><td>${e.watch ? `${e.watch.flagged}/${e.watch.judged}` : 'in progress'}</td><td>${e.verdict ? `${esc(e.verdict === 'pattern' ? `pattern (${e.weekdays.map((i) => WEEKDAYS[i]).join(', ')})` : e.verdict)}${e.decidedOn ? ` · ${longDate(e.decidedOn)}` : ''}${e.restoredOn ? ` · restored ${longDate(e.restoredOn)}` : ''}` : '—'}</td></tr>`).join('')}</tbody></table></div></details>
      </div>`;
    }).join('')}
    <p class="fine">A device + metric goes on probation the first time it's out of agreement (the odd one out of three, or, with two devices, the one that broke from its own recent level). Wring looks back ${PROBATION.lookbackDays} days and watches the next ${PROBATION.watchDays} (one of each weekday) before deciding. Only the adjusted view changes; the ratings you see by default always use your unchanged weights.</p>
  </section>`;
}

function probationRegister(dates) {
  const recs = Object.values(state.probation.records).filter((r) => r.current.mode !== 'ok' || r.episodes.some((e) => e.decidedOn && e.decidedOn >= dates[0]));
  if (!recs.length) return '';
  const order = { reduced: 0, pattern: 0, probation: 1, ok: 2 };
  recs.sort((a, b) => order[a.current.mode] - order[b.current.mode] || a.metric.localeCompare(b.metric));
  const row = (r) => {
    const ev = evidence(r);
    const ep = r.episodes.at(-1);
    return `<tr><td>${srcChip(r.source)}</td><td><a href="#compare" class="mlink" data-m="${r.metric}">${esc(METRICS[r.metric].label)}</a><div class="fine">${esc(r.sensor ?? '')}</div></td><td>${probChip({ ...r, mode: r.current.mode }, false)}</td><td>${ep ? longDate(r.current.mode === 'ok' ? ep.decidedOn ?? ep.start : ep.start) : '—'}</td><td class="r">${ev ? `${ev.flagged}/${ev.judged} days` : '—'}</td><td class="fine">${esc(weightText(r))}</td></tr>`;
  };
  const head = '<thead><tr><th>Device</th><th>Measurement</th><th>Status</th><th>Since</th><th class="r">Evidence</th><th>Adjusted-view weight</th></tr></thead>';
  const open = recs.filter((r) => r.current.mode !== 'ok');
  const cleared = recs.filter((r) => r.current.mode === 'ok');
  return `<section class="card">
    <div class="card-h"><h2>Probation register</h2><span class="sub">${state.range}-day window · every device + metric that fell out of agreement</span></div>
    ${open.length ? `<div class="table-scroll"><table>${head}<tbody>${open.map(row).join('')}</tbody></table></div>` : '<p class="muted">No device is on probation or relied on less right now.</p>'}
    ${cleared.length ? `<details class="data-table"><summary>${cleared.length} cleared in this window (one-offs, nothing changed)</summary><div class="table-scroll"><table>${head}<tbody>${cleared.map(row).join('')}</tbody></table></div></details>` : ''}
    <p class="fine">Cleared = it was a one-off and nothing changed. Click a measurement for its history and the unbiased vs adjusted values.</p>
  </section>`;
}

// ------------------------------------------------------------------ DEVICES
function viewDevices(root) {
  setHeader('Devices', 'Pair your devices, choose which feed the metrics, and check their health');
  const ids = paired();
  root.innerHTML = `${myDevicesCard()}
  ${ids.length ? '' : '<p class="muted">No devices paired yet. Pair the devices you own above.</p>'}
  <div class="grid g3">${ids.map((s) => {
    const h = deviceHealth(s, state.all[s], state.end, latestFw(s));
    const p = SOURCES[s];
    const d = h.device;
    const cov = state.all[s] ? dayRange(state.end, 30).filter((k) => Object.keys(state.all[s].days[k] || {}).length).length : 0;
    const icon = p.icon ?? '•';
    if (!h.connected) {
      return `<section class="card stack${dimmed(s) ? ' dimmed' : ''}"><div class="device-head"><div class="device-icon" style="--c:${srcColor(s)}">${icon}</div><div><h2>${esc(p.model)}</h2><span class="fine">${esc(p.form)}</span></div></div><p class="muted">Paired · no data yet.</p><p class="fine">Data routes: ${esc(p.routes ?? '')}</p><div class="row"><a class="btn" href="#sources">Import data</a></div></section>`;
    }
    const battTone = h.battery.status === HEALTH.BAD ? 'critical' : h.battery.status === HEALTH.WARN ? 'warning' : 'good';
    const excl = !included(s) ? ` ${chip('none', 'Excluded from metrics')}` : '';
    return `<section class="card${dimmed(s) ? ' dimmed' : ''}">
      <div class="device-head"><div class="device-icon" style="--c:${srcColor(s)}">${icon}</div><div><h2>${esc(d.model || p.model)}</h2><span class="fine">${esc(p.form)} · ${esc(d.vendor || p.name)}${state.all[s].demo ? ' · demo' : ''}</span></div><span style="margin-left:auto">${chip(h.overall, h.overall === HEALTH.OK ? 'Healthy' : h.overall === HEALTH.BAD ? 'Needs attention' : h.overall === HEALTH.WARN ? 'Check' : 'Unknown')}${excl}</span></div>
      <dl class="kv">
        <dt>Battery</dt><dd><div class="battery"><div class="battery-shell t-${battTone}"><span style="width:${isNum(d.battery) ? Math.round(d.battery) : 0}%"></span></div>${chip(h.battery.status, h.battery.text)}</div>${d.batteryAt ? `<div class="fine">as of ${new Date(d.batteryAt).toLocaleString()}</div>` : ''}${isNum(d.extra?.solarIntensityToday) ? `<div class="fine">Solar intensity today ${Math.round(d.extra.solarIntensityToday)}%</div>` : ''}</dd>
        <dt>Sync</dt><dd>${chip(h.sync.status, h.sync.text)}${d.fetchedAt ? `<div class="fine">Wring last fetched ${new Date(d.fetchedAt).toLocaleString()}</div>` : ''}</dd>
        <dt>Firmware</dt><dd>${chip(h.firmware.status, h.firmware.text)}
          <div class="row" style="margin-top:6px"><label class="fine" for="fw-${s}">Latest available</label><input type="text" id="fw-${s}" data-fw="${s}" value="${esc(state.settings.latestFirmware[s] ?? latestFw(s) ?? '')}" placeholder="e.g. 18.20" style="width:110px"/></div>
          <div class="fine">${esc(p.updateHint)} <a href="${p.updateUrl}" target="_blank" rel="noopener">Vendor support ↗</a></div></dd>
        <dt>Coverage</dt><dd>${cov}/30 days with data</dd>
        ${d.serial ? `<dt>Serial</dt><dd class="mono">${esc(d.serial)}</dd>` : ''}
      </dl>
      <h3 style="margin:18px 0 4px">Sensors</h3>
      <ul class="sensor-list">${h.sensors.map((x) => {
        const pr = probNow().filter((r) => r.source === s && r.mode !== 'ok' && x.metrics.includes(r.metric));
        return `<li><span>${esc(x.label)}</span>${chip(x.check.status, { ok: 'OK', warning: 'Check', critical: 'Fault', na: 'N/A', unknown: '?' }[x.check.status])}<span class="why">${esc(x.check.text)}${pr.map((r) => `<span class="sensor-prob">${probChip(r, false)} <a href="#compare" class="mlink" data-m="${r.metric}">${esc(METRICS[r.metric].label)}</a></span>`).join('')}</span></li>`;
      }).join('')}</ul>
    </section>`;
  }).join('')}</div>
  <p class="fine">Sensor checks are inferred from each sensor's output over the last 7 days: missing data, values outside physiological ranges, and readings stuck at one value. Vendors don't publish "latest firmware" through their APIs, so enter the newest version from their release notes to get update alerts.</p>`;

  root.querySelectorAll('[data-fw]').forEach((el) => (el.onchange = () => {
    store.saveSettings({ latestFirmware: { ...state.settings.latestFirmware, [el.dataset.fw]: el.value.trim() || undefined } });
    recompute();
    render();
  }));
  bindMyDevices(root);
}

// "My devices": pair the devices you own, and choose which ones feed the metrics.
function myDevicesCard() {
  const ids = [...SOURCE_IDS].sort((a, b) => Number(paired().includes(b)) - Number(paired().includes(a)));
  const rows = ids.map((s) => {
    const p = SOURCES[s];
    const on = paired().includes(s);
    const n = state.all[s] ? Object.keys(state.all[s].days).length : 0;
    const data = n ? `${n} day${n === 1 ? '' : 's'}${state.all[s].demo ? ' (demo)' : ''}` : 'No data yet';
    const ble = p.ble ? 'Live heart rate' : 'Not available';
    const inc = on
      ? `<label class="check" for="inc-${s}"><input type="checkbox" id="inc-${s}" data-inc="${s}" ${included(s) ? 'checked' : ''}/> <span class="sr">Use ${esc(p.name)} in metrics</span>${included(s) ? 'Included' : 'Excluded'}</label>`
      : '<span class="muted">—</span>';
    const act = on ? `<button class="btn btn-sm" data-unpair="${s}">Unpair</button>` : `<button class="btn btn-sm btn-primary" data-pair="${s}">Pair</button>`;
    return `<tr class="${on ? '' : 'muted'}"><td><span ${srcAttr(s)}>${esc(p.name)}</span><div class="fine">${esc(p.model)} · ${esc(p.form)}</div></td><td>${on ? esc(data) : `<span class="fine">${esc(p.routes ?? '')}</span>`}</td><td class="fine">${ble}</td><td>${inc}</td><td class="r">${act}</td></tr>`;
  }).join('');
  return `<section class="card" id="my-devices">
    <div class="card-h"><h2>My devices</h2><span class="sub">Pair the devices you own · choose which ones feed your metrics</span></div>
    <div class="table-scroll"><table><thead><tr><th>Device</th><th>Data</th><th>Bluetooth</th><th>Use in metrics</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine">An excluded device keeps its data and its health checks, but is left out of the consensus, Charge, wellbeing, comparisons, insights and probation. Unpairing removes the device and its data from this browser. Importing data for a device pairs it automatically. Live Bluetooth pairing is on the Live pairing page.</p>
  </section>`;
}

function bindMyDevices(root) {
  root.querySelectorAll('[data-pair]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.pair;
    store.setDevice(s, { paired: true, include: true });
    recompute();
    render();
    toast(`${SOURCES[s].name} paired. Import its data on Sources & sync${SOURCES[s].ble ? ', or pair it live over Bluetooth' : ''}.`, 6000);
  }));
  root.querySelectorAll('[data-unpair]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.unpair;
    const n = state.all[s] ? Object.keys(state.all[s].days).length : 0;
    if (n && !confirm(`Unpair ${SOURCES[s].name}? This deletes its ${n} days of data from this browser.\n\nTo keep the data but leave it out of the metrics, untick “Use in metrics” instead.`)) return;
    state.live[s]?.dev.disconnect();
    store.removeDataset(s);
    store.setDevice(s, { paired: false });
    recompute();
    render();
    toast(`${SOURCES[s].name} unpaired`);
  }));
  root.querySelectorAll('[data-inc]').forEach((el) => (el.onchange = () => {
    const s = el.dataset.inc;
    store.setDevice(s, { include: el.checked });
    recompute();
    render();
    document.getElementById(`inc-${s}`)?.focus();
    toast(`${SOURCES[s].name} ${el.checked ? 'included in' : 'excluded from'} the metrics`);
  }));
}

// ------------------------------------------------------------------ LIVE (Web Bluetooth)
function viewLive(root) {
  setHeader('Live pairing', 'Direct Bluetooth connection — no cloud involved');
  const supported = bleSupported();
  const card = (s, how) => {
    const L = state.live[s];
    const last = L?.dev.samples.at(-1);
    return `<section class="card${dimmed(s) ? ' dimmed' : ''}">
      <div class="card-h"><h2><span ${srcAttr(s)}>${SOURCES[s].model}</span></h2>${L?.connected ? chip('ok', 'Connected') : chip('none', 'Not connected')}</div>
      <div class="live-hr num" id="hr-${s}">${last ? last.bpm : '—'}<small> bpm</small></div>
      <dl class="kv" style="margin-top:12px" id="info-${s}">${liveInfo(s)}</dl>
      <p class="fine">${how}</p>
      <div class="row">${L?.connected ? `<button class="btn" data-disc="${s}">Disconnect</button><button class="btn" data-save="${s}">Save firmware & battery to device</button>` : `<button class="btn btn-primary" data-conn="${s}" ${supported ? '' : 'disabled'}>Pair ${SOURCES[s].name}</button>`}</div>
    </section>`;
  };
  const ids = paired();
  const bleIds = ids.filter((s) => SOURCES[s].ble);
  const noBle = ids.filter((s) => !SOURCES[s].ble);
  root.innerHTML = `
  ${supported ? '' : '<div class="callout warn">Web Bluetooth isn’t available in this browser. Use Chrome or Edge on desktop or Android, on https:// or localhost.</div>'}
  ${bleIds.length ? `<div class="grid g2">${bleIds.map((s) => card(s, SOURCES[s].ble.how)).join('')}</div>` : '<div class="callout">None of your paired devices can broadcast heart rate. <a href="#devices">Pair a device</a> that can (Garmin, Amazfit, WHOOP, Fitbit, Apple Watch or Huawei).</div>'}
  <section class="card">
    <div class="card-h"><h2>Live agreement</h2><span class="sub" id="live-delta">Pair two devices to compare in real time</span></div>
    <div class="chart" id="live-chart"></div>
    <p class="fine">Compares the devices that are included in your metrics. Devices you've excluded on the Devices page are drawn but left out of the agreement check.</p>
  </section>
  ${noBle.map((s) => `<div class="callout"><span ${srcAttr(s)}>${esc(SOURCES[s].model)}</span> ${esc(SOURCES[s].noBle ?? 'can’t be paired from a browser.')}</div>`).join('')}`;

  root.querySelectorAll('[data-conn]').forEach((b) => (b.onclick = () => pair(b.dataset.conn)));
  root.querySelectorAll('[data-disc]').forEach((b) => (b.onclick = () => { state.live[b.dataset.disc].dev.disconnect(); }));
  root.querySelectorAll('[data-save]').forEach((b) => (b.onclick = () => saveLiveInfo(b.dataset.save)));
  drawLive();
  const t = setInterval(drawLive, 1000);
  state.cleanups.push(() => clearInterval(t));
}

function liveInfo(s) {
  const i = state.live[s]?.dev.info;
  if (!i) return '<dt>Device</dt><dd class="muted">—</dd>';
  const rm = state.live[s].dev.rmssd();
  return [['Name', i.name], ['Model', i.model], ['Firmware', i.firmware || i.software], ['Hardware', i.hardware], ['Battery', isNum(i.battery) ? `${i.battery}%` : null], ['Live RMSSD', isNum(rm) ? `${rm.toFixed(0)} ms (2-min)` : null]]
    .filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('') || '<dt>Device</dt><dd class="muted">No device info published</dd>';
}

async function pair(s) {
  const dev = new BleDevice(s);
  try {
    state.live[s] = { dev, connected: false };
    dev.on((ev) => {
      if (ev.type === 'connected') { state.live[s].connected = true; if (location.hash === '#live') render(); }
      if (ev.type === 'disconnected') { state.live[s].connected = false; if (location.hash === '#live') render(); toast(`${SOURCES[s].name} disconnected`); }
      if (ev.type === 'hr') {
        const el = document.getElementById(`hr-${s}`);
        if (el) el.innerHTML = `${ev.bpm}<small> bpm</small>`;
      }
    });
    await dev.connect();
    toast(`${SOURCES[s].name} paired`);
  } catch (e) {
    delete state.live[s];
    if (e.name !== 'NotFoundError') toast(e.message);
  }
}

function saveLiveInfo(s) {
  const i = state.live[s]?.dev.info || {};
  const ds = store.loadDatasets()[s];
  if (!ds) return toast(`Sync or import ${SOURCES[s].name} data first, then save device info.`);
  store.mergeDataset({ ...ds, device: { ...ds.device, firmware: i.firmware || i.software || ds.device.firmware, battery: isNum(i.battery) ? i.battery : ds.device.battery, batteryAt: isNum(i.battery) ? new Date().toISOString() : ds.device.batteryAt } });
  recompute();
  toast('Saved to device profile');
}

function drawLive() {
  const el = document.getElementById('live-chart');
  if (!el) return;
  const live = SOURCE_IDS.filter((s) => state.live[s]);
  live.forEach((s) => { const i = document.getElementById(`info-${s}`); if (i) i.innerHTML = liveInfo(s); });
  const now = Date.now();
  const W = Math.max(300, el.clientWidth), H = 180, ml = 36, mr = 10, mt = 10, mb = 22;
  const active = live.filter((s) => state.live[s].dev.samples.length);
  if (!active.length) { el.innerHTML = '<div class="empty">Waiting for heart-rate data…</div>'; return; }
  const pts = active.flatMap((s) => state.live[s].dev.samples.filter((x) => x.t > now - 120000).map((x) => x.bpm));
  const lo = Math.min(...pts) - 5, hi = Math.max(...pts) + 5;
  const X = (t) => ml + (1 - (now - t) / 120000) * (W - ml - mr);
  const Y = (v) => mt + (1 - (v - lo) / (hi - lo || 1)) * (H - mt - mb);
  const lines = [...active.filter(dimmed), ...active.filter((s) => !dimmed(s))].map((s) => {
    const d = state.live[s].dev.samples.filter((x) => x.t > now - 120000).map((x, i) => `${i ? 'L' : 'M'}${X(x.t).toFixed(1)},${Y(x.bpm).toFixed(1)}`).join('');
    return `<path d="${d}" fill="none" stroke="${dimmed(s) ? MUTED : srcColor(s)}" stroke-width="${dimmed(s) ? 1.25 : 2}" stroke-linejoin="round"/>`;
  }).join('');
  const ticks = [lo + 5, (lo + hi) / 2, hi - 5].map((v) => `<line class="gl" x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${ml - 6}" y="${Y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`).join('');
  el.innerHTML = `${legend(active.map((s) => seriesFor(s, { label: SOURCES[s].name, color: srcColor(s) })))}<svg width="${W}" height="${H}" role="img" aria-label="Live heart rate">${ticks}<line class="axis" x1="${ml}" x2="${W - mr}" y1="${H - mb}" y2="${H - mb}"/><text class="tick" x="${ml}" y="${H - 4}">−2 min</text><text class="tick" x="${W - mr}" y="${H - 4}" text-anchor="end">now</text>${lines}</svg>`;
  // agreement across the included devices with a reading in the last 5 s
  const delta = document.getElementById('live-delta');
  const fresh = active.filter((s) => included(s)).map((s) => [s, state.live[s].dev.samples.at(-1)]).filter(([, x]) => now - x.t < 5000);
  if (delta && fresh.length >= 2) {
    const hi = fresh.reduce((a, b) => (b[1].bpm > a[1].bpm ? b : a));
    const lo = fresh.reduce((a, b) => (b[1].bpm < a[1].bpm ? b : a));
    const d = hi[1].bpm - lo[1].bpm;
    delta.innerHTML = chip(d <= 5 ? 'congruent' : d <= 10 ? 'minor' : 'discrepant', fresh.length === 2
      ? `Δ ${d} bpm (${SOURCES[hi[0]].name} − ${SOURCES[lo[0]].name})`
      : `Spread ${d} bpm across ${fresh.length} devices (highest ${SOURCES[hi[0]].name}, lowest ${SOURCES[lo[0]].name})`);
  } else if (delta) delta.textContent = 'Pair two included devices to compare in real time';
}

// ------------------------------------------------------------------ SOURCES
function viewSources(root) {
  setHeader('Sources & sync', 'Cloud sync, file imports and data management');
  const s = state.server;
  const info = (src) => {
    const ds = state.all[src];
    if (!ds) return chip('none', 'No data');
    const ks = Object.keys(ds.days).sort();
    return `${chip(ds.demo ? 'warning' : 'ok', ds.demo ? 'Demo data' : 'Connected')}${included(src) ? '' : ` ${chip('none', 'Excluded from metrics')}`} <span class="fine">${ks.length} days · ${ks[0] ?? ''} → ${ks.at(-1) ?? ''}</span>`;
  };
  const NEW_DEVICES = ['ultrahuman', 'whoop', 'fitbit', 'applewatch', 'huawei'];
  const ouraToken = store.secret('oura_token');

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  root.innerHTML = `
  ${state.pendingApple ? appleMappingCard() : ''}
  <section class="card stack" id="phone-import">
    <div class="card-h"><h2>Import from your phone</h2><span class="sub">or any export file · read on this device, never uploaded</span></div>
    <details class="howto" ${ios || (!android && !ios) ? 'open' : ''}><summary><b>iPhone: Apple Health</b> (Apple Watch, and the Garmin Connect, Zepp, Oura, Ultrahuman, WHOOP and Huawei Health apps can all write to it)</summary>
      <ol class="fine">
        <li>Once: in the Health app, open <i>Sharing → Apps</i> (or each vendor app's settings) and let each of your devices' apps write to Health. Apple Watch writes automatically.</li>
        <li>Health → tap your picture (top right) → <b>Export All Health Data</b> → Export → <b>Save to Files</b>. A large history takes a few minutes.</li>
        <li>Here, tap <b>Choose files</b> and pick <code>export.zip</code>. Then confirm which app is which device.</li>
      </ol>
      <p class="fine">Apple Health stores HRV as SDNN, not RMSSD, and doesn't pass on firmware, battery or vendor scores. Each vendor decides which data types it writes (check yours).</p>
    </details>
    <details class="howto" ${android ? 'open' : ''}><summary><b>Android</b></summary>
      <ol class="fine">
        <li>${installed ? 'Wring is installed.' : 'Install Wring: browser menu → <b>Install app</b> or <b>Add to Home screen</b>.'} Then <b>Share</b> an export to Wring from Files or your email app, or tap <b>Choose files</b> here.</li>
        <li>Works with a Zepp export (the CSVs, or a zip that isn't password-protected), Wring's own JSON, and an Apple Health export.</li>
      </ol>
      <p class="fine">Health Connect, where Garmin Connect, Zepp and Oura write on Android, can only be read by an installed native app, not a web page. Until Wring has one, sync Garmin and Oura from a computer (below).</p>
    </details>
    <div class="row">
      <label class="btn btn-primary file">Choose files<input type="file" multiple accept=".zip,.xml,.csv,.json,application/zip,application/x-zip-compressed,text/xml,application/xml,text/csv,application/json" data-import="any"/></label>
      <label class="fine" for="csv-src-any">A plain CSV is for</label>
      <select id="csv-src-any">${SOURCE_IDS.map((x) => `<option value="${x}" ${x === 'zepp' ? 'selected' : ''}>${SOURCES[x].name}</option>`).join('')}</select>
    </div>
    <div id="imp-status" class="imp-status" role="status" aria-live="polite" hidden><progress id="imp-progress" max="1"></progress><span id="imp-text"></span></div>
  </section>
  <div class="callout ${s.online ? '' : 'warn'}">${s.online
    ? `${chip('ok', 'Wring server running')} — cloud sync is available. Data and tokens stay on this machine.`
    : `${chip('warning', 'Static mode')} Cloud sync needs the local server because vendor APIs block direct browser calls. Run <code>npm start</code> and open <code>http://localhost:5173</code>. File import and Bluetooth work without it.`}</div>
  <div class="grid g3">
    <section class="card stack">
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('oura')}">Oura Ring Gen3</span></h2></div>
      <div>${info('oura')}</div>
      <p class="fine">Oura API v2: sleep, HRV, lowest HR, temperature, SpO₂, activity, readiness and ring firmware. Oura retired personal access tokens in December 2025, so connecting needs a free Oura developer app (OAuth; see README). Gen3 rings also need an active Oura Membership for API access.</p>
      ${s.oura?.oauthConfigured ? `<div class="row"><a class="btn" href="/auth/oura/start">${s.oura.connected ? 'Reconnect' : 'Connect'} with Oura</a>${s.oura.connected ? chip('ok', 'Authorised') : ''}</div>` : s.online ? '<p class="fine">To enable “Connect with Oura”, start the server with <code>OURA_CLIENT_ID</code> and <code>OURA_CLIENT_SECRET</code>.</p>' : ''}
      <details><summary class="fine">Advanced: paste an OAuth access token</summary>
        <label class="fine" for="oura-token">Kept for this browser tab only, never saved to disk.</label>
        <input type="password" id="oura-token" placeholder="OAuth access token" value="${ouraToken ? '••••••••' : ''}" autocomplete="off"/>
      </details>
      <div class="row"><button class="btn btn-primary" id="oura-sync" ${s.online ? '' : 'disabled'}>Sync last 90 days</button>${ouraToken ? '<button class="btn" id="oura-forget">Forget token</button>' : ''}</div>
    </section>
    <section class="card stack">
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('garmin')}">Garmin Instinct 2 Solar</span></h2></div>
      <div>${info('garmin')}</div>
      <p class="fine">Garmin's Health API is partner-only, so Wring uses a local bridge (<code>bridges/garmin_sync.py</code>) that reads your own Garmin Connect account.</p>
      <div class="row"><button class="btn btn-primary" id="garmin-sync" ${s.online ? '' : 'disabled'}>Sync from Garmin Connect</button>
      <label class="btn file">Import bridge JSON<input type="file" accept=".json" data-import="json"/></label></div>
      ${s.online && !s.garmin?.configured ? '<p class="fine">First run, once in a terminal: <code>python3 bridges/garmin_sync.py --login</code>. It asks for your password and MFA code and saves only a login token. See README.</p>' : ''}
      <p class="fine">Unofficial and not endorsed by Garmin; it may stop working when Garmin changes its login. Use it for your own account only.</p>
    </section>
    <section class="card stack">
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('zepp')}">Amazfit band (Zepp)</span></h2></div>
      <div>${info('zepp')}</div>
      <p class="fine">Zepp has no public personal API. Export your data (Zepp app → Profile → Settings → Account → Export data) and select the CSV files, or the zip if it isn't password-protected. ACTIVITY, SLEEP and HEARTRATE_AUTO files are recognised. On an iPhone, Zepp can also write to Apple Health (above).</p>
      <p class="fine">Since 2026 Zepp links directly to some training services (e.g. Intervals.icu, Runalyze). A direct route into Wring is on the roadmap.</p>
      <div class="row"><label class="btn btn-primary file">Import Zepp files<input type="file" accept=".csv,.zip,text/csv,application/zip" multiple data-import="zepp"/></label>
      <label class="btn file">Import JSON<input type="file" accept=".json" data-import="json"/></label></div>
    </section>
  </div>
  <section class="card stack">
    <div class="card-h"><h2>Ultrahuman, WHOOP, Fitbit, Apple Watch and Huawei</h2><span class="sub">import by file · no cloud sync yet</span></div>
    <div class="table-scroll"><table><thead><tr><th>Device</th><th>Data</th><th>How to get data in</th></tr></thead><tbody>
      ${NEW_DEVICES.map((x) => `<tr><td><span ${srcAttr(x)}>${esc(SOURCES[x].name)}</span>${paired().includes(x) ? '' : ' <span class="fine">· not paired</span>'}</td><td>${info(x)}</td><td class="fine">${esc(SOURCES[x].routes)}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="fine">Use <b>Choose files</b> above for an Apple Health export (Wring suggests which app is which device), or <b>Import any CSV</b> below with the device picked. Importing data pairs the device. Choose which devices feed your metrics on the <a href="#devices">Devices</a> page.</p>
  </section>
  <div class="grid g2">
    <section class="card stack">
      <h2>Import any CSV</h2>
      <p class="fine">One row per day: a <code>date</code> column plus any of <code>${METRIC_IDS.join(', ')}</code>. Sleep in minutes, temperature as deviation in °C.</p>
      <div class="row"><select id="csv-src">${SOURCE_IDS.map((x) => `<option value="${x}">${SOURCES[x].model}</option>`).join('')}</select><label class="btn file">Choose CSV<input type="file" accept=".csv" data-import="csv"/></label></div>
    </section>
    <section class="card stack">
      <h2>Your data</h2>
      <p class="fine">Everything is stored only in this browser. Export a backup in the open <code>wring/v1</code> format.</p>
      <div class="row"><button class="btn" id="export">Export all (JSON)</button><button class="btn" id="demo">Load demo data</button><button class="btn btn-danger" id="clear">Delete all data</button></div>
      <div class="row">${SOURCE_IDS.filter((x) => state.all[x]).map((x) => `<button class="btn" data-remove="${x}">Remove ${SOURCES[x].name} data</button>`).join('')}</div>
    </section>
  </div>`;

  root.querySelector('#oura-sync').onclick = async (e) => {
    const input = root.querySelector('#oura-token').value.trim();
    if (input && !input.startsWith('•')) store.setSecret('oura_token', input);
    const token = store.secret('oura_token');
    if (!token && !s.oura?.connected) return toast('Connect with Oura first (see README → Oura).');
    await busy(e.target, async () => {
      const ds = await syncOura({ token, days: 90 });
      ingest(ds, `Oura: ${Object.keys(ds.days).length} days synced`);
    });
  };
  root.querySelector('#oura-forget')?.addEventListener('click', () => { store.setSecret('oura_token', null); render(); });
  root.querySelector('#garmin-sync').onclick = (e) => busy(e.target, async () => {
    const res = await fetch('/api/garmin/sync?days=90', { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(`Garmin bridge: ${body.error}`);
    ingest(body, `Garmin: ${Object.keys(body.days).length} days synced`);
  });
  root.querySelectorAll('input[type=file]').forEach((inp) => (inp.onchange = () => {
    const kind = inp.dataset.import;
    const csvSource = kind === 'csv' ? document.getElementById('csv-src').value : kind === 'any' ? document.getElementById('csv-src-any').value : 'zepp';
    importFlow([...inp.files], { csvSource }).finally(() => (inp.value = ''));
  }));
  bindAppleMapping(root);
  root.querySelector('#export').onclick = exportAll;
  root.querySelector('#demo').onclick = loadDemo;
  root.querySelector('#clear').onclick = () => {
    if (!confirm('Delete all Wring data stored in this browser?')) return;
    SOURCE_IDS.forEach((x) => store.removeDataset(x));
    recompute();
    render();
  };
  root.querySelectorAll('[data-remove]').forEach((b) => (b.onclick = () => { store.removeDataset(b.dataset.remove); recompute(); render(); }));
}

async function busy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Syncing…';
  try { await fn(); } catch (e) { toast(e.message, 6000); } finally { btn.disabled = false; btn.textContent = label; }
}

function ingest(ds, msg) {
  // errors (e.g. storage full) propagate to the caller, which shows them in a toast
  const hadDemo = isDemo() && !ds.demo;
  if (hadDemo) SOURCE_IDS.forEach((x) => { if (store.loadDatasets()[x]?.demo) store.removeDataset(x); });
  store.mergeDataset(ds);
  recompute();
  render();
  toast(msg + (hadDemo ? ' · demo data cleared' : ''));
}

// ------------------------------------------------------------------ file import (phone or computer)
function importStatus(text, fraction) {
  const box = document.getElementById('imp-status');
  if (!box) return;
  box.hidden = text == null;
  document.getElementById('imp-text').textContent = text ?? '';
  const bar = document.getElementById('imp-progress');
  if (fraction == null) bar.removeAttribute('value'); else bar.value = fraction;
}

async function importFlow(files, { csvSource = 'zepp' } = {}) {
  if (!files.length) return;
  const label = files.length === 1 ? files[0].name : `${files.length} files`;
  importStatus(`Reading ${label}…`, null);
  try {
    let last = 0;
    const res = await readFiles(files, {
      csvSource,
      onProgress: (f) => { if (f - last >= 0.01 || f === 1) { last = f; importStatus(`Reading ${label}… ${Math.round(f * 100)}%`, f); } },
    });
    const msgs = [];
    if (res.datasets.some((d) => !d.demo)) dropDemo();
    for (const ds of res.datasets) {
      store.mergeDataset(ds);
      msgs.push(`${SOURCES[ds.source].name}: ${Object.keys(ds.days).length} days`);
    }
    if (res.apple) {
      const summary = summarizeAH(res.apple);
      if (!summary.length) throw new Error('No sleep, heart, activity or SpO₂ records found in this Apple Health export.');
      state.pendingApple = { parsed: res.apple, summary, file: label };
    }
    importStatus(null);
    recompute();
    if (!location.hash.startsWith('#sources')) location.hash = '#sources';
    render();
    if (res.apple) document.getElementById('ah-map')?.scrollIntoView({ block: 'start' });
    const note = [...msgs, ...res.notes].join(' · ');
    if (note) toast(note, 6000);
    else if (!res.apple) toast('Nothing recognised in those files.', 6000);
  } catch (e) {
    importStatus(null);
    toast(e.message, 8000);
  }
}

// Real data replaces the demo (it would otherwise be merged into it).
function dropDemo() {
  const all = store.loadDatasets();
  SOURCE_IDS.forEach((x) => { if (all[x]?.demo) store.removeDataset(x); });
}

const AH_METRIC_TEXT = { rhr: 'resting HR', hrv: 'HRV (SDNN)', steps: 'steps', active_kcal: 'active energy', spo2: 'SpO₂', resp: 'respiration', sleep: 'sleep' };

function appleMappingCard() {
  const { summary, file, parsed } = state.pendingApple;
  const realHrv = SOURCE_IDS.some((x) => state.all[x] && !state.all[x].demo && Object.values(state.all[x].days).some((d) => isNum(d.hrv)));
  const opt = (v, sel, text) => `<option value="${v}" ${sel ? 'selected' : ''}>${text}</option>`;
  return `<section class="card stack" id="ah-map">
    <div class="card-h"><h2>Apple Health export: which app is which device?</h2><span class="sub">${esc(file)} · ${parsed.totalRecords.toLocaleString()} records${parsed.exportDate ? ` · exported ${new Date(parsed.exportDate).toLocaleDateString()}` : ''}</span></div>
    <p class="fine">Each app that wrote to Apple Health is listed. Wring guessed the device where it could; nothing is saved until you press Import.</p>
    <div class="ah-list">${summary.map((x, i) => {
      const dev = [x.device.manufacturer, x.device.name || x.device.model].filter(Boolean).join(' ');
      return `<div class="ah-row"><div class="ah-info"><b>${esc(x.name)}</b>${dev ? ` <span class="fine">· ${esc(dev)}</span>` : ''}
        <div class="fine">${x.days} day${x.days === 1 ? '' : 's'}${x.first ? ` (${esc(x.first)} → ${esc(x.last)})` : ''} · ${x.metrics.map((m) => AH_METRIC_TEXT[m] ?? m).join(', ')}</div></div>
        <div class="ah-pick"><label class="fine" for="ah-${i}">Import as</label><select id="ah-${i}" data-ah="${i}">${opt('', !x.suggested, "Don't import")}${SOURCE_IDS.map((sid) => opt(sid, x.suggested === sid, SOURCES[sid].name)).join('')}</select></div></div>`;
    }).join('')}</div>
    <label class="check fine" for="ah-hrv"><input type="checkbox" id="ah-hrv" ${realHrv ? '' : 'checked'}/> Include HRV. Apple Health stores SDNN, which isn't comparable with the RMSSD that Oura's own API gives${realHrv ? '. Left off because you already have HRV from another route' : ''}.</label>
    <div class="row"><button class="btn btn-primary" id="ah-import">Import</button><button class="btn" id="ah-cancel">Cancel</button></div>
  </section>`;
}

function bindAppleMapping(root) {
  if (!state.pendingApple) return;
  root.querySelector('#ah-cancel').onclick = () => { state.pendingApple = null; render(); };
  root.querySelector('#ah-import').onclick = () => {
    const { summary, parsed } = state.pendingApple;
    const mapping = {};
    root.querySelectorAll('[data-ah]').forEach((sel) => { mapping[summary[Number(sel.dataset.ah)].name] = sel.value || null; });
    try {
      const out = buildAH(parsed, mapping, { includeHrv: root.querySelector('#ah-hrv').checked });
      const list = Object.values(out).filter((d) => Object.keys(d.days).length);
      if (!list.length) return toast('Choose a device for at least one app.');
      dropDemo();
      list.forEach((d) => store.mergeDataset(d));
      state.pendingApple = null;
      recompute();
      render();
      toast(`Apple Health: ${list.map((d) => `${SOURCES[d.source].name} ${Object.keys(d.days).length} days`).join(' · ')}`, 6000);
    } catch (e) {
      toast(e.message, 8000);
    }
  };
}

// Files shared into the installed app (Android) are parked by the service worker.
async function consumeShared() {
  const m = /shared=(\d+)/.exec(location.hash);
  if (!m) return;
  history.replaceState(null, '', '#sources');
  if (m[1] === '0' || !('caches' in window)) return toast('Choose the file here. Sharing into Wring works once the app has been opened at least once.', 7000);
  const cache = await caches.open('wring-share');
  const files = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    const blob = await res.blob();
    files.push(new File([blob], decodeURIComponent(res.headers.get('x-file-name') || 'shared-file'), { type: blob.type }));
    await cache.delete(req);
  }
  await importFlow(files, { csvSource: 'zepp' });
}

function exportAll() {
  const blob = new Blob([JSON.stringify({ exported: new Date().toISOString(), datasets: Object.values(store.loadDatasets()) }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `wring-export-${todayKey()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function loadDemo() {
  if (Object.values(state.all).some((d) => !d.demo) && !confirm('Replace your data with demo data? Export first if you want to keep it.')) return;
  const demo = generateDemo();
  SOURCE_IDS.forEach((s) => store.removeDataset(s));
  // the demo simulates Garmin, Amazfit and Oura; make sure they are paired and included
  Object.keys(demo).forEach((s) => { store.saveDataset(demo[s]); store.setDevice(s, { paired: true, include: true }); });
  recompute();
  location.hash = '#overview';
  render();
  toast('Demo data loaded');
}

// ------------------------------------------------------------------ FORMULA
function viewFormula(root) {
  setHeader('Formula', 'Tune how Charge is computed and how much each device is trusted');
  const st = state.settings;
  root.innerHTML = `
  <div class="grid g2">
    <section class="card stack">
      <h2>Charge component weights</h2>
      ${Object.keys(COMPONENTS).map((id) => `<div class="stack" style="gap:2px"><div class="row" style="justify-content:space-between"><label for="w-${id}">${COMPONENTS[id].label}</label><span class="num" id="wv-${id}">${st.weights[id].toFixed(2)}</span></div><input type="range" min="0" max="0.5" step="0.01" id="w-${id}" data-w="${id}" value="${st.weights[id]}"/></div>`).join('')}
      <p class="fine">Weights are normalised over whichever components have data, so they don't need to add up to 1.</p>
    </section>
    <section class="card stack">
      <h2>Personal targets</h2>
      <div class="row"><label for="sleepNeed" style="width:180px">Sleep need (minutes)</label><input type="number" id="sleepNeed" min="300" max="660" step="5" value="${st.sleepNeed}"/></div>
      <div class="row"><label for="stepGoal" style="width:180px">Daily step goal</label><input type="number" id="stepGoal" min="1000" max="40000" step="500" value="${st.stepGoal}" style="width:100px"/></div>
      <div class="row"><label for="baselineDays" style="width:180px">Baseline window (days)</label><input type="number" id="baselineDays" min="7" max="90" value="${st.baselineDays}"/></div>
      <label class="row" for="calibrate"><input type="checkbox" id="calibrate" ${st.calibrate !== false ? 'checked' : ''}/> Calibrate devices onto the most-trusted device's scale before fusing</label>
      <p class="fine">Removes steady offsets (e.g. Oura's lowest-HR vs a wrist device's resting HR) so the consensus doesn't jump when a device misses a day. Needs 7 shared days.</p>
      <h3 style="margin:16px 0 4px">Probation</h3>
      <p class="fine">When a device's reading for a metric falls out of agreement, that device + metric goes on probation: Wring looks back ${PROBATION.lookbackDays} days, watches the next ${PROBATION.watchDays} (extended up to ${PROBATION.maxWatchDays} if there are fewer than ${PROBATION.minJudged} comparable days), then decides. <b>Cleared</b>: a one-off, nothing changes. <b>Pattern</b>: out of agreement on particular weekdays (at least ${PROBATION.dayMin} times, on ≥${PROBATION.dayRate * 100}% of them, and more than chance allows given the other days), so less reliance on those weekdays. <b>Less reliance</b>: out of agreement on ≥${PROBATION.reduceRate * 100}% of comparable days. Weight ×(1 − ${PROBATION.slope} × share out of agreement), never below ×${PROBATION.minFactor}. Reviewed every ${PROBATION.reviewEvery} days over ${PROBATION.reviewDays} days; full reliance returns below ${PROBATION.keepRate * 100}%. Each day is only adjusted using what was known before it. These adjustments only feed the <b>adjusted</b> ratings, which stay hidden until you ask for them; every rating shown by default uses the weights on this page.</p>
      <div class="row" style="margin-top:auto"><button class="btn" id="reset">Reset all to defaults</button></div>
    </section>
  </div>
  <section class="card">
    <div class="card-h"><h2>Device trust per metric</h2><span class="sub">0 = ignore · 1 = full weight in the consensus</span></div>
    <div class="table-scroll"><table><thead><tr><th>Metric</th>${paired().map((s) => `<th><span ${srcAttr(s)}>${SOURCES[s].name}</span></th>`).join('')}</tr></thead><tbody>
    ${METRIC_IDS.map((m) => `<tr><td>${esc(METRICS[m].label)}</td>${paired().map((s) => `<td><input type="number" min="0" max="1" step="0.05" data-rel="${s}:${m}" value="${st.reliability[s][m]}"/></td>`).join('')}</tr>`).join('')}
    </tbody></table></div>
    <p class="fine">Defaults reflect sensor placement: a finger ring gets a cleaner optical signal at night (HRV, RHR, temperature), wrist devices see arm motion (steps) and daytime stress. Only paired devices are listed; to leave a device out entirely, exclude it on the Devices page.</p>
  </section>`;

  root.querySelectorAll('[data-w]').forEach((el) => {
    el.oninput = () => (document.getElementById(`wv-${el.dataset.w}`).textContent = Number(el.value).toFixed(2));
    el.onchange = () => { store.saveSettings({ weights: { ...store.settings().weights, [el.dataset.w]: Number(el.value) } }); recompute(); toast('Weights saved'); };
  });
  ['sleepNeed', 'stepGoal', 'baselineDays'].forEach((k) => (root.querySelector(`#${k}`).onchange = (e) => { store.saveSettings({ [k]: Number(e.target.value) }); recompute(); toast('Saved'); }));
  root.querySelectorAll('[data-rel]').forEach((el) => (el.onchange = () => {
    const [s, m] = el.dataset.rel.split(':');
    const rel = store.settings().reliability;
    rel[s][m] = Math.max(0, Math.min(1, Number(el.value)));
    store.saveSettings({ reliability: rel });
    recompute();
    toast('Trust updated');
  }));
  root.querySelector('#calibrate').onchange = (e) => { store.saveSettings({ calibrate: e.target.checked }); recompute(); toast(e.target.checked ? 'Calibration on' : 'Calibration off'); };
  root.querySelector('#reset').onclick = () => {
    store.saveSettings({ weights: DEFAULT_WEIGHTS, reliability: DEFAULT_RELIABILITY, sleepNeed: 480, stepGoal: 8000, baselineDays: 28, calibrate: true });
    recompute();
    render();
  };
}

// ------------------------------------------------------------------ ABOUT
function viewAbout(root) {
  setHeader('About Wring', 'Intended use, privacy and limits');
  root.innerHTML = `
  <section class="card stack">
    <h2>Intended use</h2>
    <p>${esc(INTENDED_USE)}</p>
    <p class="fine">Wring does not screen for, diagnose, treat or monitor any disease, and it is not a medical device. If you feel unwell or a reading worries you, speak to a healthcare professional. In an emergency in South Africa call 10177 (ambulance) or 112 from a cellphone.</p>
  </section>
  <div class="grid g2">
    <section class="card stack">
      <h2>Privacy</h2>
      <ul class="fine">
        <li>Your data is stored only in this browser (localStorage). Wring has no account, analytics or telemetry.</li>
        <li>The optional local server runs on your computer, binds to 127.0.0.1 and talks only to the vendors' APIs (api.ouraring.com, Garmin Connect).</li>
        <li>Oura OAuth tokens are kept in <code>.wring/tokens.json</code> on your computer. A pasted token is kept for the browser tab only. Garmin login tokens live in <code>~/.garminconnect</code>.</li>
        <li>Export a backup any time from Sources &amp; sync. "Delete all data" removes everything Wring stored in this browser.</li>
      </ul>
    </section>
    <section class="card stack">
      <h2>Limits you should know</h2>
      <ul class="fine">
        <li>Consumer wearables estimate HRV, SpO₂, sleep stages and calories. They disagree with each other and with clinical equipment, which is why Wring shows each device's reading.</li>
        <li>The Charge formula, tolerances and device-trust defaults are reasoned estimates, not validated clinical models. Tune them on the Formula page.</li>
        <li>Garmin data uses an unofficial library; Zepp data comes from exported files. Either route can change without notice.</li>
      </ul>
      <h2>Trademarks</h2>
      <p class="fine">Garmin and Instinct are trademarks of Garmin Ltd. Oura is a trademark of Oura Health Oy. Amazfit and Zepp are trademarks of Zepp Health. Ultrahuman, WHOOP, Fitbit (Google LLC), Apple Watch (Apple Inc.) and Huawei are trademarks of their respective owners. Wring is an independent project, not affiliated with or endorsed by any of them; names are used only to identify compatible devices.</p>
    </section>
  </div>`;
}

export const INTENDED_USE = 'Wring is a personal general-wellness tool. It brings together data from your own consumer wearables so you can see how they compare and follow trends in sleep, activity, recovery and stress.';

// ------------------------------------------------------------------ shell
const VIEWS = { overview: viewOverview, charge: viewCharge, compare: viewCompare, devices: viewDevices, live: viewLive, sources: viewSources, formula: viewFormula, about: viewAbout };

function render() {
  state.cleanups.forEach((f) => f());
  state.cleanups = [];
  const name = (location.hash.slice(1).split('?')[0] || 'overview');
  const view = VIEWS[name] ? name : 'overview';
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  document.querySelectorAll('#range-seg button').forEach((b) => { const on = Number(b.dataset.range) === state.range; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  document.querySelectorAll('.nav a').forEach((a) => (a.ariaCurrent = a.dataset.view === view ? 'page' : null));
  document.getElementById('source-dots').innerHTML = paired().map((s) => `<span ${srcAttr(s)}>${SOURCES[s].name} ${!state.all[s] ? '· no data' : !included(s) ? '· excluded' : state.all[s].demo ? '· demo' : ''}</span>`).join('');
  renderFocusBar();
  const root = document.getElementById('view');
  VIEWS[view](root);
  root.querySelectorAll('[data-adj]').forEach((b) => (b.onclick = () => {
    state.showAdjusted = !state.showAdjusted;
    render();
    document.querySelector(`[data-adj="${b.dataset.adj}"]`)?.focus();
  }));
  if (view !== 'compare') root.querySelectorAll('.mlink[data-m]').forEach((el) => (el.onclick = () => { state.metric = el.dataset.m; }));
}

// The device filter row under the page title, on every page. Hidden until two
// devices feed the metrics. The same filter is set by clicking any device name.
function renderFocusBar() {
  const bar = document.getElementById('focus-bar');
  const ids = SOURCE_IDS.filter((s) => state.datasets[s]);
  bar.hidden = ids.length < 2;
  if (bar.hidden) return;
  const btn = (s, label) => {
    const on = (state.focus ?? '') === s;
    return `<button data-focus-btn="${s}" class="${on ? 'on' : ''}" aria-pressed="${on}">${s ? `<span class="src${dimmed(s) ? ' dim' : ''}" style="--c:${srcColor(s)}">${esc(label)}</span>` : esc(label)}</button>`;
  };
  bar.innerHTML = `<span class="fine" id="focus-label">Show metrics for</span><div class="seg" role="group" aria-labelledby="focus-label">${btn('', 'All devices')}${ids.map((s) => btn(s, SOURCES[s].name)).join('')}</div>${state.focus ? `<span class="fine">${esc(focusName())}'s own values · other devices greyed out</span>` : ''}`;
  bar.querySelectorAll('[data-focus-btn]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.focusBtn;
    setFocus(s || null);
    document.querySelector(`[data-focus-btn="${state.focus ?? ''}"]`)?.focus();
  }));
}

// Follows the operating system until the person picks a theme with the button.
function applyTheme() {
  const saved = store.rawTheme();
  const theme = saved || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.dataset.theme = theme;
  document.getElementById('theme-btn').textContent = theme === 'light' ? '☾' : '☀';
  return theme;
}

async function init() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(() => {});
  recompute();
  if (!Object.keys(state.all).length && !localStorage.getItem('wring:v1:seen')) {
    localStorage.setItem('wring:v1:seen', '1');
    const demo = generateDemo();
    Object.keys(demo).forEach((s) => store.saveDataset(demo[s]));
    recompute();
  } else if (isDemo() && state.end < todayKey()) {
    // demo data is generated up to "today"; refresh it so the demo never looks stale
    const demo = generateDemo();
    Object.keys(demo).forEach((s) => { if (state.all[s]?.demo) store.saveDataset(demo[s]); });
    recompute();
  }
  applyTheme();
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (!store.rawTheme()) { applyTheme(); render(); } });
  document.querySelectorAll('#range-seg button').forEach((b) => (b.onclick = () => { state.range = Number(b.dataset.range); render(); }));
  // Any device name works as the device filter. Capture phase, so a name inside a
  // clickable tile filters instead of opening the tile.
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-focus]');
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    setFocus(el.dataset.focus || null);
  }, true);
  document.getElementById('theme-btn').onclick = () => {
    store.saveSettings({ theme: document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' });
    state.settings = store.settings();
    applyTheme();
    render();
  };
  window.addEventListener('hashchange', () => { render(); if (/shared=\d/.test(location.hash)) consumeShared(); });
  render();
  state.server = await serverStatus();
  if (location.hash.includes('oura=connected')) toast('Oura connected — press “Sync last 90 days”.');
  if (location.hash.startsWith('#sources')) render();
  await consumeShared();
}

init();
