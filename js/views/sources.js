// Sources & sync: phone and file imports, Apple Health mapping, Oura and Garmin sync, backup.
import { SOURCES, SOURCE_IDS, METRIC_IDS } from '../core/model.js';
import { store } from '../core/store.js';
import { todayKey, isNum } from '../core/util.js';
import { syncOura } from '../sources/oura.js';
import { readFiles } from '../sources/anyfile.js';
import { summarize as summarizeAH, buildDatasets as buildAH } from '../sources/applehealth.js';
import { isNativeApp, syncHealthConnect, autoSyncDue, autoSyncWindow, takeSharedFiles } from '../sources/hcnative.js';
import { esc } from '../ui/charts.js';
import { chip, included, isDemo, paired, recompute, render, setDemo, setHeader, srcAttr, srcColor, state, toast } from './shared.js';

// ------------------------------------------------------------------ SOURCES
export function viewSources(root) {
  setHeader('Sources & sync', 'Cloud sync, file imports and data management');
  const s = state.server;
  const info = (src) => {
    // your own connections, also while demo data is shown
    const ds = state.real[src];
    if (!ds) return chip('none', 'No data');
    const ks = Object.keys(ds.days).sort();
    return `${chip(ds.demo ? 'warning' : 'ok', ds.demo ? 'Demo data' : 'Connected')}${included(src) ? '' : ` ${chip('none', 'Excluded from metrics')}`} <span class="fine">${ks.length} days · ${ks[0] ?? ''} → ${ks.at(-1) ?? ''}</span>`;
  };
  const NEW_DEVICES = ['ultrahuman', 'whoop', 'fitbit', 'applewatch', 'huawei'];
  const ouraToken = store.secret('oura_token');

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  const native = isNativeApp();
  root.innerHTML = `
  ${state.pendingApple ? appleMappingCard() : ''}
  ${native ? `<section class="card stack" id="hc-native">
    <div class="card-h"><h2>Health Connect</h2><span class="sub">read on this phone · nothing leaves it</span></div>
    <p class="fine">Reads what Garmin Connect, Oura, WHOOP, Zepp, Fitbit, Ultrahuman, Samsung Health, Gadgetbridge and other apps have written to Health Connect: steps, active energy, resting HR, HRV (RMSSD), SpO₂, breathing rate, skin temperature and sleep. The first time, Health Connect asks which data Wring may read. Wring never writes to it.</p>
    <div class="row"><label class="fine" for="hc-days">Read the last</label><select id="hc-days">${[30, 90, 365, 730].map((d) => `<option value="${d}" ${d === 90 ? 'selected' : ''}>${d} days</option>`).join('')}</select>
    <button class="btn btn-primary" id="hc-sync">Sync from Health Connect</button></div>
    <p class="fine">Without the history permission, Health Connect only shows Wring data from the 30 days before you first allowed it.</p>
    ${hubAuto().set ? `<label class="check fine" for="hc-auto"><input type="checkbox" id="hc-auto" ${hubAuto().on ? 'checked' : ''}/> Sync automatically when I open Wring, using the devices chosen last time${hubAuto().last ? ` · last ${esc(new Date(hubAuto().last).toLocaleString())}` : ''}</label>` : '<p class="fine">After your first sync, Wring keeps itself up to date each time you open it.</p>'}
    <p class="fine">You can also <b>Share</b> a Health Connect or Apple Health zip, a Garmin <code>.fit</code> file or a CSV to Wring from Files or any other app.</p>
  </section>` : ''}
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
    <details class="howto" ${android ? 'open' : ''}><summary><b>Android: Health Connect</b> (Garmin Connect, Oura, WHOOP, Zepp, Fitbit, Ultrahuman, Samsung Health and Gadgetbridge can all write to it)</summary>
      <ol class="fine">
        <li>Once: in each vendor app, turn on Health Connect and allow it to write. Android 14 or later has Health Connect built in (Settings → Security and privacy → Privacy controls → Health Connect).</li>
        <li>Health Connect → <b>Data and access</b> (or <b>Backup and restore</b>) → <b>Export data</b> → choose a folder and how often. Android saves a zip, <code>Health Connect.zip</code>.</li>
        <li>Here, tap <b>Choose files</b> and pick that zip, or <b>Share</b> it to Wring. Then confirm which app is which device.</li>
      </ol>
      <p class="fine">Health Connect keeps HRV as RMSSD, like the vendors' own apps. Each vendor decides what it writes: Garmin sends sleep, steps and heart rate but not HRV status or Body Battery, for example. ${installed ? 'Wring is installed, so it is in the Share menu.' : 'Install Wring (browser menu → <b>Install app</b>) to put it in the Share menu.'} A Zepp export, Wring's own JSON and an Apple Health export work here too.</p>
    </details>
    <div class="row">
      <label class="btn btn-primary file">Choose files<input type="file" multiple accept=".zip,.xml,.csv,.json,.db,.fit,application/zip,application/x-zip-compressed,text/xml,application/xml,text/csv,application/json,application/vnd.sqlite3,application/x-sqlite3" data-import="any"/></label>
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
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('oura')}">${esc(SOURCES.oura.name)}</span></h2></div>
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
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('garmin')}">${esc(SOURCES.garmin.name)}</span></h2></div>
      <div>${info('garmin')}</div>
      <p class="fine">Garmin's Health API is partner-only, so Wring uses a local bridge (<code>bridges/garmin_sync.py</code>) that reads your own Garmin Connect account.</p>
      <div class="row"><button class="btn btn-primary" id="garmin-sync" ${s.online ? '' : 'disabled'}>Sync from Garmin Connect</button>
      <label class="btn file">Import bridge JSON<input type="file" accept=".json" data-import="json"/></label></div>
      ${s.online && !s.garmin?.configured ? '<p class="fine">First run, once in a terminal: <code>python3 bridges/garmin_sync.py --login</code>. It asks for your password and MFA code and saves only a login token. See README.</p>' : ''}
      <p class="fine">Unofficial and not endorsed by Garmin; it may stop working when Garmin changes its login. Use it for your own account only.</p>
      <details class="howto"><summary><b>Straight from the watch (USB)</b>: no Garmin Connect, no account, no internet</summary>
        <ol class="fine">
          <li>Plug the watch into this computer with its charging cable. It shows up as a drive or device named after the watch (on a Mac, open it with <a href="https://openmtp.ganeshrvel.com/" rel="noopener" target="_blank">OpenMTP</a>).</li>
          <li>Tap <b>Choose watch folder</b> and pick its <code>GARMIN</code> folder, or choose the <code>.fit</code> files in <code>Monitor</code>, <code>Sleep</code>, <code>Metrics</code> and <code>HRVStatus</code> (a zip of them works too).</li>
        </ol>
        <p class="fine">Wring reads steps, active energy, resting HR, stress, breathing rate, SpO₂, overnight HRV (RMSSD), skin temperature where the watch records it, sleep stages, firmware and battery. The watch keeps only a few weeks of these files. They're read on this device and nothing is uploaded.</p>
        <div class="row"><label class="btn file">Choose watch folder<input type="file" webkitdirectory multiple data-import="fit-folder"/></label>
        <label class="btn file">Choose .fit files<input type="file" multiple accept=".fit,.FIT,.zip,application/zip,application/vnd.ant.fit,application/octet-stream" data-import="fit"/></label></div>
      </details>
    </section>
    <section class="card stack">
      <div class="card-h"><h2><span class="src" style="--c:${srcColor('zepp')}">${esc(SOURCES.zepp.name)} (Zepp)</span></h2></div>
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
      <p class="fine">Everything is stored only in this browser. Export a backup in the open <code>wring/v1</code> format. Demo data is simulated and never stored: turning it on hides your own data without deleting it, and importing data turns it off.</p>
      <div class="row"><button class="btn" id="export">Export all (JSON)</button><button class="btn" id="demo" role="switch" aria-checked="${isDemo()}">${isDemo() ? 'Turn demo data off' : 'Show demo data'}</button><button class="btn btn-danger" id="clear">Delete all data</button></div>
      <div class="row">${SOURCE_IDS.filter((x) => state.real[x]).map((x) => `<button class="btn" data-remove="${x}">Remove ${SOURCES[x].name} data</button>`).join('')}</div>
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
    ingest({ ...body, route: body.route ?? 'garmin-bridge' }, `Garmin: ${Object.keys(body.days).length} days synced`);
  });
  root.querySelectorAll('input[type=file]').forEach((inp) => (inp.onchange = () => {
    const kind = inp.dataset.import;
    const csvSource = kind === 'csv' ? document.getElementById('csv-src').value : kind === 'any' ? document.getElementById('csv-src-any').value : 'zepp';
    // a whole watch folder holds apps, settings and maps too: keep only the .fit files
    const files = kind === 'fit-folder' ? [...inp.files].filter((f) => /\.fit$/i.test(f.name)) : [...inp.files];
    if (kind === 'fit-folder' && !files.length) { inp.value = ''; return toast('No .fit files in that folder. Pick the watch\'s GARMIN folder.', 6000); }
    importFlow(files, { csvSource }).finally(() => (inp.value = ''));
  }));
  bindAppleMapping(root);
  root.querySelector('#hc-sync')?.addEventListener('click', (e) => busy(e.target, async () => {
    const { parsed, history, skipped } = await syncHealthConnect({ days: Number(root.querySelector('#hc-days').value) });
    const summary = summarizeAH(parsed);
    if (!summary.length) throw new Error('Health Connect has no steps, sleep, heart, SpO₂ or temperature records that Wring may read.');
    const saved = savedHubMapping();
    for (const x of summary) if (x.name in saved) x.suggested = saved[x.name];
    state.pendingApple = { parsed, summary, skipped, file: `this phone${history ? '' : ' · history limited to 30 days'}` };
    render();
    document.getElementById('ah-map')?.scrollIntoView({ block: 'start' });
  }));
  const autoBox = root.querySelector('#hc-auto');
  if (autoBox) autoBox.onchange = () => saveHubAuto({ on: autoBox.checked });
  root.querySelector('#export').onclick = exportAll;
  root.querySelector('#demo').onclick = () => setDemo(!isDemo());
  root.querySelector('#clear').onclick = () => {
    if (!confirm('Delete all Wring data stored in this browser?')) return;
    SOURCE_IDS.forEach((x) => store.removeDataset(x));
    recompute();
    render();
  };
  root.querySelectorAll('[data-remove]').forEach((b) => (b.onclick = () => {
    const x = b.dataset.remove;
    const n = Object.keys(state.real[x]?.days || {}).length;
    if (!confirm(`Remove ${SOURCES[x].name}'s ${n} day${n === 1 ? '' : 's'} of data from this browser? This can't be undone. Export a backup first if you want to keep it.`)) return;
    // the device stays paired (unpairing is on the Devices page)
    store.setDevice(x, { paired: true });
    store.removeDataset(x);
    recompute();
    render();
    toast(`${SOURCES[x].name} data removed`);
  }));
}

async function busy(btn, fn) {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Syncing…';
  try { await fn(); } catch (e) { toast(e.message, 6000); } finally { btn.disabled = false; btn.textContent = label; }
}

function ingest(ds, msg) {
  // errors (e.g. storage full) propagate to the caller, which shows them in a toast
  const hadDemo = leaveDemo();
  store.mergeDataset(ds);
  recompute();
  render();
  toast(msg + (hadDemo ? ' · demo data off' : ''));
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
    if (res.datasets.some((d) => !d.demo) && leaveDemo()) res.notes.push('demo data off');
    for (const ds of res.datasets) {
      store.mergeDataset(ds);
      msgs.push(`${SOURCES[ds.source].name}: ${Object.keys(ds.days).length} days`);
    }
    const hub = res.apple ?? res.healthConnect;
    if (res.apple && res.healthConnect) res.notes.push('Import the Apple Health and Health Connect exports one at a time; the Health Connect one was skipped.');
    if (hub) {
      const summary = summarizeAH(hub);
      if (!summary.length) throw new Error(`No sleep, heart, activity or SpO₂ records found in this ${hub.via ?? 'Apple Health'} export.`);
      state.pendingApple = { parsed: hub, summary, file: label };
    }
    importStatus(null);
    recompute();
    if (!location.hash.startsWith('#sources')) location.hash = '#sources';
    render();
    if (hub) document.getElementById('ah-map')?.scrollIntoView({ block: 'start' });
    const note = [...msgs, ...res.notes].join(' · ');
    if (note) toast(note, 6000);
    else if (!hub) toast('Nothing recognised in those files.', 6000);
  } catch (e) {
    importStatus(null);
    toast(e.message, 8000);
  }
}

// Importing your own data turns demo data off, so you see what you imported.
// Returns whether it was on.
function leaveDemo() {
  if (!isDemo()) return false;
  store.saveSettings({ demo: false });
  return true;
}

const AH_METRIC_TEXT = { rhr: 'resting HR', hrv: 'HRV', steps: 'steps', active_kcal: 'active energy', spo2: 'SpO₂', resp: 'respiration', temp_dev: 'temperature', sleep: 'sleep' };

function appleMappingCard() {
  const { summary, file, parsed } = state.pendingApple;
  const via = parsed.via ?? 'Apple Health';
  const rmssd = parsed.hrvMethod === 'RMSSD';
  const realHrv = SOURCE_IDS.some((x) => state.real[x] && Object.values(state.real[x].days).some((d) => isNum(d.hrv)));
  const opt = (v, sel, text) => `<option value="${v}" ${sel ? 'selected' : ''}>${text}</option>`;
  return `<section class="card stack" id="ah-map">
    <div class="card-h"><h2>${esc(via)}: which app is which device?</h2><span class="sub">${esc(file)} · ${parsed.totalRecords.toLocaleString()} records${parsed.exportDate ? ` · ${rmssd ? 'latest record' : 'exported'} ${new Date(parsed.exportDate).toLocaleDateString()}` : ''}</span></div>
    ${state.pendingApple.skipped ? `<p class="fine" role="status">⚠ ${esc(state.pendingApple.skipped)}</p>` : ''}
    <p class="fine">Each app that wrote to ${esc(via)} is listed. Wring guessed the device where it could; nothing is saved until you press Import.</p>
    <div class="ah-list">${summary.map((x, i) => {
      const nm = x.device.name || x.device.model;
      const dev = nm && x.device.manufacturer && nm.toLowerCase().startsWith(x.device.manufacturer.toLowerCase()) ? nm : [x.device.manufacturer, nm].filter(Boolean).join(' ');
      return `<div class="ah-row"><div class="ah-info"><b>${esc(x.name)}</b>${dev ? ` <span class="fine">· ${esc(dev)}</span>` : ''}
        <div class="fine">${x.days} day${x.days === 1 ? '' : 's'}${x.first ? ` (${esc(x.first)} → ${esc(x.last)})` : ''} · ${x.metrics.map((m) => (m === 'hrv' ? `HRV (${rmssd ? 'RMSSD' : 'SDNN'})` : AH_METRIC_TEXT[m] ?? m)).join(', ')}</div></div>
        <div class="ah-pick"><label class="fine" for="ah-${i}">Import as</label><select id="ah-${i}" data-ah="${i}">${opt('', !x.suggested, "Don't import")}${SOURCE_IDS.map((sid) => opt(sid, x.suggested === sid, SOURCES[sid].name)).join('')}</select></div></div>`;
    }).join('')}</div>
    ${rmssd
      ? '<label class="check fine" for="ah-hrv"><input type="checkbox" id="ah-hrv" checked/> Include HRV. Health Connect keeps RMSSD, the same measure the vendors\' own apps and APIs use.</label>'
      : `<label class="check fine" for="ah-hrv"><input type="checkbox" id="ah-hrv" ${realHrv ? '' : 'checked'}/> Include HRV. Apple Health stores SDNN, which isn't comparable with the RMSSD that Oura's own API gives${realHrv ? '. Left off because you already have HRV from another route' : ''}.</label>`}
    <div class="row"><button class="btn btn-primary" id="ah-import">Import</button><button class="btn" id="ah-cancel">Cancel</button></div>
  </section>`;
}

// The person's last answer to "which app is which device" for Health Connect, so
// the next sync from the phone starts with the same choices.
const HUB_MAP_KEY = 'wring.healthConnectMapping';
function savedHubMapping() {
  try { const m = JSON.parse(localStorage.getItem(HUB_MAP_KEY) || '{}'); return m && typeof m === 'object' ? m : {}; } catch { return {}; }
}
function saveHubMapping(mapping) {
  try {
    const clean = Object.fromEntries(Object.entries(mapping).filter(([, v]) => v === null || SOURCE_IDS.includes(v)).slice(0, 50));
    localStorage.setItem(HUB_MAP_KEY, JSON.stringify({ ...savedHubMapping(), ...clean }));
  } catch { /* storage full or blocked: the choice just isn't remembered */ }
}

// Automatic Health Connect sync in the Android app: { set, on, last, includeHrv }.
const HUB_AUTO_KEY = 'wring.healthConnectAuto';
function hubAuto() {
  try { const a = JSON.parse(localStorage.getItem(HUB_AUTO_KEY) || '{}'); return a && typeof a === 'object' ? a : {}; } catch { return {}; }
}
function saveHubAuto(patch) {
  try { localStorage.setItem(HUB_AUTO_KEY, JSON.stringify({ ...hubAuto(), ...patch })); } catch { /* not remembered */ }
}

let autoSyncing = false;
export async function autoSyncHealthConnect() {
  const auto = hubAuto();
  if (autoSyncing || !isNativeApp() || !autoSyncDue(auto) || state.pendingApple) return;
  autoSyncing = true;
  try {
    const { since, days } = autoSyncWindow(auto.last);
    const { parsed, skipped } = await syncHealthConnect({ days, since, silent: true });
    const saved = savedHubMapping();
    const mapping = Object.fromEntries(parsed.sources.filter((x) => saved[x.name]).map((x) => [x.name, saved[x.name]]));
    const fresh = parsed.sources.filter((x) => !(x.name in saved) && x.records > 0).map((x) => x.name);
    const list = Object.values(buildAH(parsed, mapping, { includeHrv: auto.includeHrv !== false })).filter((d) => Object.keys(d.days).length);
    list.forEach((d) => store.mergeDataset(d));
    saveHubAuto({ last: Date.now() });
    if (list.length) { recompute(); render(); }
    if (fresh.length) toast(`Health Connect has data from ${fresh.slice(0, 3).join(', ')} too. Sync on the Sources page to choose its device.`, 7000);
    else if (list.length) toast(`Synced from Health Connect: ${list.map((d) => SOURCES[d.source].name).join(', ')}${skipped ? `. ${skipped}` : ''}`, skipped ? 8000 : undefined);
  } catch (e) {
    // permission taken away, Health Connect gone: say so once, keep the setting
    if (!auto.warned) toast(`Couldn't sync Health Connect: ${e.message}`, 7000);
    saveHubAuto({ warned: true });
    return;
  } finally {
    autoSyncing = false;
  }
  saveHubAuto({ warned: false });
}

// Files shared to the Android app from Files, Health Connect or another app.
export async function consumeNativeShares() {
  if (!isNativeApp()) return;
  try {
    const { files, failed } = await takeSharedFiles();
    if (failed.length) toast(`Couldn't open ${failed.slice(0, 3).join(', ')}.`, 6000);
    if (!files.length) return;
    if (!location.hash.startsWith('#sources')) location.hash = '#sources';
    await importFlow(files, { csvSource: 'zepp' });
  } catch (e) {
    toast(e.message, 6000);
  }
}

function bindAppleMapping(root) {
  if (!state.pendingApple) return;
  root.querySelector('#ah-cancel').onclick = () => { state.pendingApple = null; render(); };
  root.querySelector('#ah-import').onclick = () => {
    const { summary, parsed } = state.pendingApple;
    const mapping = {};
    root.querySelectorAll('[data-ah]').forEach((sel) => { mapping[summary[Number(sel.dataset.ah)].name] = sel.value || null; });
    try {
      const includeHrv = root.querySelector('#ah-hrv').checked;
      const out = buildAH(parsed, mapping, { includeHrv });
      const list = Object.values(out).filter((d) => Object.keys(d.days).length);
      if (!list.length) return toast('Choose a device for at least one app.');
      const hadDemo = leaveDemo();
      list.forEach((d) => store.mergeDataset(d));
      if (parsed.via === 'Health Connect') {
        saveHubMapping(mapping);
        // read on this phone (not an export file): keep it up to date from now on
        if (isNativeApp() && state.pendingApple.file?.startsWith('this phone')) saveHubAuto({ set: true, on: hubAuto().set ? hubAuto().on : true, last: Date.now(), includeHrv });
      }
      state.pendingApple = null;
      recompute();
      render();
      toast(`${parsed.via ?? 'Apple Health'}: ${list.map((d) => `${SOURCES[d.source].name} ${Object.keys(d.days).length} days`).join(' · ')}${hadDemo ? ' · demo data off' : ''}`, 6000);
    } catch (e) {
      toast(e.message, 8000);
    }
  };
}

// Files shared into the installed app (Android) are parked by the service worker.
export async function consumeShared() {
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

// Kept for callers of older versions: demo data is a switch now.
export function loadDemo() {
  setDemo(true);
  location.hash = '#overview';
}
