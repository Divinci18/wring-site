// Live pairing: heart rate straight from devices over Web Bluetooth.
import { SOURCES, SOURCE_IDS, sourceName } from '../core/model.js';
import { store } from '../core/store.js';
import { isNum } from '../core/util.js';
import { BleDevice, bleSupported } from '../sources/ble.js';
import { legend, esc } from '../ui/charts.js';
import { MUTED, chip, dimmed, included, paired, recompute, render, seriesFor, setHeader, srcAttr, srcColor, state, toast } from './shared.js';

// ------------------------------------------------------------------ LIVE (Web Bluetooth)
export function viewLive(root) {
  setHeader('Live pairing', 'Direct Bluetooth connection — no cloud involved');
  const supported = bleSupported();
  const card = (s, how) => {
    const L = state.live[s];
    const last = L?.dev.samples.at(-1);
    return `<section class="card${dimmed(s) ? ' dimmed' : ''}">
      <div class="card-h"><h2><span ${srcAttr(s)}>${esc(sourceName(s))}</span></h2>${L?.connected ? chip('ok', 'Connected') : chip('none', 'Not connected')}</div>
      <div class="live-hr num" id="hr-${s}">${last ? last.bpm : '—'}<small> bpm</small></div>
      <dl class="kv" style="margin-top:12px" id="info-${s}">${liveInfo(s)}</dl>
      <p class="fine">${how}</p>
      <div class="row">${L?.connected ? `<button class="btn" data-disc="${s}">Disconnect</button><button class="btn" data-save="${s}">Save firmware & battery to device</button>` : `<button class="btn btn-primary" data-conn="${s}" ${supported ? '' : 'disabled'}>Pair ${sourceName(s)}</button>`}</div>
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
  ${noBle.map((s) => `<div class="callout"><span ${srcAttr(s)}>${esc(sourceName(s))}</span> ${esc(SOURCES[s].noBle ?? 'can’t be paired from a browser.')}</div>`).join('')}`;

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

export async function pair(s) {
  const dev = new BleDevice(s);
  try {
    state.live[s] = { dev, connected: false };
    dev.on((ev) => {
      if (ev.type === 'connected') { state.live[s].connected = true; if (location.hash === '#live') render(); }
      if (ev.type === 'disconnected') { state.live[s].connected = false; if (location.hash === '#live') render(); toast(`${sourceName(s)} disconnected`); }
      if (ev.type === 'hr') {
        const el = document.getElementById(`hr-${s}`);
        if (el) el.innerHTML = `${ev.bpm}<small> bpm</small>`;
      }
    });
    await dev.connect();
    toast(`${sourceName(s)} paired`);
  } catch (e) {
    delete state.live[s];
    if (e.name !== 'NotFoundError') toast(e.message);
  }
}

function saveLiveInfo(s) {
  const i = state.live[s]?.dev.info || {};
  const ds = store.loadDatasets()[s];
  if (!ds) return toast(`Sync or import ${sourceName(s)} data first, then save device info.`);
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
  el.innerHTML = `${legend(active.map((s) => seriesFor(s, { label: sourceName(s), color: srcColor(s) })))}<svg width="${W}" height="${H}" role="img" aria-label="Live heart rate">${ticks}<line class="axis" x1="${ml}" x2="${W - mr}" y1="${H - mb}" y2="${H - mb}"/><text class="tick" x="${ml}" y="${H - 4}">−2 min</text><text class="tick" x="${W - mr}" y="${H - 4}" text-anchor="end">now</text>${lines}</svg>`;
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
