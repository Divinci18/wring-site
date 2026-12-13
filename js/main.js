// Wring app shell: navigation, the device filter bar, theme and start-up.
// Each page lives in js/views/; shared state and helpers in js/views/shared.js.
import { SOURCES, SOURCE_IDS, sourceName } from './core/model.js';
import { store } from './core/store.js';
import { serverStatus } from './sources/oura.js';
import { esc, longDate } from './ui/charts.js';
import { initDrawer } from './ui/drawer.js';
import { bindCalendarKeys, calendarHTML, monthOf } from './ui/calendar.js';
import { addDays, todayKey } from './core/util.js';
import { charge, dimmed, focusName, included, isDemo, noDataInRange, paired, recompute, setDay, setDemo, setEnd, setFocus, setHeader, setRenderer, setTechnical, srcAttr, srcColor, state, techOn, toast } from './views/shared.js';
import { viewOverview } from './views/overview.js';
import { viewCharge } from './views/charge.js';
import { viewCompare } from './views/compare.js';
import { viewDevices } from './views/devices.js';
import { viewLive } from './views/live.js';
import { autoSyncHealthConnect, consumeNativeShares, consumeShared, viewSources } from './views/sources.js';
import { isNativeApp } from './sources/hcnative.js';
import { viewFormula } from './views/formula.js';
import { viewAbout } from './views/about.js';
import { applyLook, viewSettings } from './views/settings.js';
import { enterView, initMotion } from './ui/motion.js';
import { initAutoHide } from './ui/autohide.js';

export { INTENDED_USE } from './views/about.js';

// ------------------------------------------------------------------ shell
// Pages that show metrics; with no data in the chosen range they say so instead.
const DATA_VIEWS = { overview: 'Overview', charge: 'Charge', compare: 'Compare' };
const VIEWS = { overview: viewOverview, charge: viewCharge, compare: viewCompare, devices: viewDevices, live: viewLive, sources: viewSources, formula: viewFormula, settings: viewSettings, about: viewAbout };

function render() {
  state.cleanups.forEach((f) => f());
  state.cleanups = [];
  const name = (location.hash.slice(1).split('?')[0] || 'overview');
  const view = VIEWS[name] ? name : 'overview';
  document.querySelectorAll('.nav a, .bnav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  document.querySelectorAll('#range-seg button').forEach((b) => { const on = Number(b.dataset.range) === state.range; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  document.querySelectorAll('.nav a, .bnav a').forEach((a) => (a.ariaCurrent = a.dataset.view === view ? 'page' : null));
  document.getElementById('source-dots').innerHTML = paired().map((s) => `<span ${srcAttr(s)}>${sourceName(s)} ${!state.all[s] ? '· no data' : !included(s) ? '· excluded' : state.all[s].demo ? '· demo' : ''}</span>`).join('');
  document.body.classList.toggle('simple', !techOn());
  applyLook();
  renderFocusBar(!['settings', 'sources', 'formula', 'about'].includes(view));
  renderDayNav(DATA_VIEWS[view]);
  document.getElementById('range-seg').hidden = !DATA_VIEWS[view];
  const root = document.getElementById('view');
  if (DATA_VIEWS[view] && (!Object.keys(state.datasets).length || noDataInRange())) noDataView(root, DATA_VIEWS[view]);
  else VIEWS[view](root);
  // a page that was just opened animates in; redraws of the same page don't
  if (view !== lastView) { lastView = view; enterView(root); }
  root.querySelectorAll('[data-adj]').forEach((b) => (b.onclick = () => {
    state.showAdjusted = !state.showAdjusted;
    render();
    document.querySelector(`[data-adj="${b.dataset.adj}"]`)?.focus();
  }));
  if (view !== 'compare') root.querySelectorAll('.mlink[data-m]').forEach((el) => (el.onclick = () => { state.metric = el.dataset.m; }));
}

let lastView = null;

// ------------------------------------------------------------------ day picker
// ‹ day › in the top bar on the data pages; the middle button opens a month
// calendar with each day's Charge. Picking a day shows that day everywhere.
let calMonth = null;
function renderDayNav(on) {
  const nav = document.getElementById('day-nav');
  nav.hidden = !on || !Object.keys(state.datasets).length;
  if (nav.hidden) return closeCalendar();
  const today = todayKey();
  document.getElementById('day-label').textContent = state.end === today ? 'Today' : longDate(state.end);
  document.getElementById('day-btn').title = state.pinned ? 'Showing a day you picked' : 'Showing your latest data';
  document.getElementById('day-btn').classList.toggle('pinned', !!state.pinned);
  document.getElementById('day-prev').disabled = !state.consensus.dates[0] || state.end <= state.consensus.dates[0];
  document.getElementById('day-next').disabled = state.end >= today;
  if (!document.getElementById('cal-pop').hidden) drawCalendar();
}
function drawCalendar() {
  const pop = document.getElementById('cal-pop');
  const today = todayKey();
  pop.innerHTML = calendarHTML({
    month: calMonth, selected: state.end, today, latest: !state.pinned,
    earliest: state.consensus.dates[0] ? monthOf(state.consensus.dates[0]) : null,
    info: (d) => { const c = charge(d); return { score: c.score, tone: c.band.tone, label: c.band.label }; },
  });
}
function openCalendar() {
  calMonth = monthOf(state.end);
  const pop = document.getElementById('cal-pop');
  pop.hidden = false;
  document.getElementById('day-btn').setAttribute('aria-expanded', 'true');
  drawCalendar();
  pop.querySelector('.cal-day.on, .cal-day:not([disabled])')?.focus();
}
function closeCalendar(focusBtn = false) {
  const pop = document.getElementById('cal-pop');
  if (pop.hidden) return;
  pop.hidden = true;
  document.getElementById('day-btn').setAttribute('aria-expanded', 'false');
  if (focusBtn) document.getElementById('day-btn').focus();
}
function bindDayNav() {
  const pop = document.getElementById('cal-pop');
  document.getElementById('day-btn').onclick = () => (pop.hidden ? openCalendar() : closeCalendar());
  document.getElementById('day-prev').onclick = () => setDay(addDays(state.end, -1));
  document.getElementById('day-next').onclick = () => setDay(addDays(state.end, 1));
  pop.addEventListener('click', (e) => {
    const m = e.target.closest('[data-month]');
    if (m) { calMonth = m.dataset.month; drawCalendar(); pop.querySelector(`[data-month="${m.dataset.month}"]`)?.focus(); return; }
    const d = e.target.closest('[data-day]');
    if (d) { closeCalendar(true); setDay(d.dataset.day); return; }
    if (e.target.closest('[data-latest]')) { closeCalendar(true); setDay(null); }
  });
  bindCalendarKeys(pop);
  pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeCalendar(true); } });
  // composedPath: a month button is redrawn (detached) before this runs
  document.addEventListener('click', (e) => { if (!pop.hidden && !e.composedPath().includes(document.getElementById('day-nav'))) closeCalendar(); });
}

// Shown instead of a data page when there's nothing to show: no devices, every
// device excluded, or nothing in the chosen range. Never falls back to demo data.
function noDataView(root, title) {
  const stored = Object.keys(state.all).length > 0;
  const excluded = stored && !Object.keys(state.datasets).length;
  setHeader(title, excluded ? 'Every device is excluded' : 'No data');
  root.innerHTML = excluded
    ? `<div class="card"><h2>Every device is excluded from the metrics</h2><p class="muted">Your data is still stored. Switch at least one device back to <b>Use in metrics</b> on the Devices page.</p>
      <div class="row"><a class="btn btn-primary" href="#devices">Choose devices</a></div></div>`
    : `<div class="card empty-state"><h2>No data${stored ? (state.pinned ? ` up to ${esc(longDate(state.end))}` : ` in the last ${state.range} days`) : ''}</h2>
      <p class="muted">${stored
        ? state.pinned
          ? `Nothing in the ${state.range} days up to ${esc(longDate(state.end))}. Pick another day, or go back to the latest.`
          : `The latest data from your devices is from ${esc(longDate(state.lastData))}. Sync or import newer data, or choose a longer range above.`
        : 'No device has sent any data yet. Wring fuses your wearables (Garmin, Amazfit, Oura, Ultrahuman, WHOOP, Fitbit, Apple Watch and Huawei) into one view, shows where they agree and disagree, and builds your own Charge score from all of them.'}</p>
      <div class="row"><a class="btn btn-primary" href="#sources">Sync or import data</a><a class="btn" href="#devices">Choose your devices</a><button class="btn" id="demo-on">Show demo data</button></div></div>`;
  root.querySelector('#demo-on')?.addEventListener('click', () => setDemo(true));
}

// The device filter row under the page title, on every page. Hidden until two
// devices feed the metrics. The same filter is set by clicking any device name.
function renderFocusBar(relevant = true) {
  const bar = document.getElementById('focus-bar');
  const ids = SOURCE_IDS.filter((s) => state.datasets[s]);
  // the simple view has no device filter; pages without device data don't need it
  bar.hidden = ids.length < 2 || !techOn() || !relevant;
  if (bar.hidden) return;
  const btn = (s, label) => {
    const on = (state.focus ?? '') === s;
    return `<button data-focus-btn="${s}" class="${on ? 'on' : ''}" aria-pressed="${on}">${s ? `<span class="src${dimmed(s) ? ' dim' : ''}" style="--c:${srcColor(s)}">${esc(label)}</span>` : esc(label)}</button>`;
  };
  bar.innerHTML = `<span class="fine" id="focus-label">Show metrics for</span><div class="seg" role="group" aria-labelledby="focus-label">${btn('', 'All devices')}${ids.map((s) => btn(s, sourceName(s))).join('')}</div>${state.focus ? `<span class="fine">${esc(focusName())}'s own values · other devices greyed out</span>` : ''}`;
  bar.querySelectorAll('[data-focus-btn]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.focusBtn;
    setFocus(s || null);
    document.querySelector(`[data-focus-btn="${state.focus ?? ''}"]`)?.focus();
  }));
}

// Follows the operating system until the person picks a theme in Settings.
function applyTheme() {
  const saved = store.rawTheme();
  const theme = saved || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f4f4f2' : '#0b0b0b');
  return theme;
}

async function init() {
  setRenderer(render);
  // Not inside the Android app: it ships its own copy of the files, and Health Connect replaces the share target.
  if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !isNativeApp()) navigator.serviceWorker.register('./sw.js').catch(() => {});
  recompute();
  if (!localStorage.getItem('wring:v1:seen')) {
    localStorage.setItem('wring:v1:seen', '1');
    // first visit with nothing stored: start with demo data on, to explore; it's one tap to turn off
    if (!Object.keys(state.real).length) { store.saveSettings({ demo: true }); recompute(); }
  } else if (store.settings().demo === undefined && Object.values(store.loadDatasets()).some((d) => d.demo)) {
    // older versions stored demo data in place of real data: keep showing it, as a view
    store.saveSettings({ demo: true });
    recompute();
  }
  // demo datasets stored by older versions are no longer used
  Object.values(store.loadDatasets()).forEach((d) => { if (d.demo) store.removeDataset(d.source); });
  applyTheme();
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => { if (!store.rawTheme()) { applyTheme(); render(); } });
  document.querySelectorAll('#range-seg button').forEach((b) => (b.onclick = () => { state.range = Number(b.dataset.range); setEnd(); render(); }));
  // Any device name works as the device filter. Capture phase, so a name inside a
  // clickable tile filters instead of opening the tile.
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('[data-focus]');
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    setFocus(el.dataset.focus || null);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest?.('[data-focus]');
    if (!el) return;
    e.preventDefault();
    const s = el.dataset.focus || null;
    setFocus(s);
    // keep the keyboard on a name for the same device after the page redraws
    document.querySelector(`[data-focus="${state.focus ?? ''}"], [data-focus-btn="${state.focus ?? ''}"]`)?.focus();
  });
  initDrawer({ sidebar: document.getElementById('sidebar'), button: document.getElementById('menu-btn'), tab: document.getElementById('menu-tab'), scrim: document.getElementById('scrim'), main: document.querySelector('.main') });
  bindDayNav();
  document.getElementById('demo-toggle').onclick = () => setDemo(!isDemo());
  document.addEventListener('wring:theme', applyTheme);
  initAutoHide(document.getElementById('topbar'));
  initMotion({ haptics: isNativeApp() });
  window.addEventListener('hashchange', () => { render(); if (/shared=\d/.test(location.hash)) consumeShared(); });
  // Android app: the native side fires these when the app comes back and when files are shared to it
  window.addEventListener('wringresume', () => autoSyncHealthConnect());
  window.addEventListener('wringshared', () => consumeNativeShares());
  render();
  state.server = await serverStatus();
  if (location.hash.includes('oura=connected')) toast('Oura connected — press “Sync last 90 days”.');
  if (location.hash.startsWith('#sources')) render();
  await consumeShared();
  await consumeNativeShares();
  await autoSyncHealthConnect();
}

init();
