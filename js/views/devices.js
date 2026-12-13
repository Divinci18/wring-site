// Devices: pairing, include/exclude, and each device's battery, sync, firmware and sensors.
import { SOURCES, SOURCE_IDS, METRICS, routesOf, mixedRoutes, sourceName } from '../core/model.js';
import { deviceHealth, HEALTH } from '../core/devicehealth.js';
import { store } from '../core/store.js';
import { dayRange, isNum } from '../core/util.js';
import { esc, longDate } from '../ui/charts.js';
import { chip, dimmed, included, latestFw, mixedText, paired, probChip, probNow, recompute, render, setHeader, srcAttr, srcColor, state, toast, isDemo, techOn } from './shared.js';
import { pair } from './live.js';

// ------------------------------------------------------------------ DEVICES
export function viewDevices(root) {
  setHeader('Devices', 'Pair your devices, choose which feed the metrics, and check their health');
  const ids = paired();
  const tech = techOn();
  root.innerHTML = `${myDevicesCard()}
  ${ids.length ? '' : '<p class="muted">No devices paired yet. Pair the devices you own above.</p>'}
  <div class="grid g3">${ids.map((s) => {
    const h = deviceHealth(s, state.all[s], state.end, latestFw(s));
    const p = SOURCES[s];
    const d = h.device;
    const cov = state.all[s] ? dayRange(state.end, 30).filter((k) => Object.keys(state.all[s].days[k] || {}).length).length : 0;
    const icon = p.icon ?? '•';
    if (!h.connected) {
      return `<section class="card stack${dimmed(s) ? ' dimmed' : ''}"><div class="device-head"><div class="device-icon" style="--c:${srcColor(s)}">${icon}</div><div><h2>${esc(sourceName(s))}</h2><span class="fine">${esc(p.form)}</span></div></div><p class="muted">Paired · no data yet.</p><p class="fine">Data routes: ${esc(p.routes ?? '')}</p><div class="row"><a class="btn" href="#sources">Import data</a></div></section>`;
    }
    const battTone = h.battery.status === HEALTH.BAD ? 'critical' : h.battery.status === HEALTH.WARN ? 'warning' : 'good';
    const excl = !included(s) ? ` ${chip('none', 'Excluded from metrics')}` : '';
    const mini = [isNum(d.battery) ? `Battery ${Math.round(d.battery)}%` : null, h.sync.hours != null ? `synced ${h.sync.hours < 24 ? `${Math.max(1, Math.round(h.sync.hours))}h` : `${Math.round(h.sync.hours / 24)}d`} ago` : null].filter(Boolean).join(' · ');
    return `<details class="card dev-card${dimmed(s) ? ' dimmed' : ''}" data-dev="${s}" ${isOpen(s) ? 'open' : ''}>
      <summary class="device-head"><div class="device-icon" style="--c:${srcColor(s)}">${icon}</div><div><h2>${esc(sourceName(s))}</h2><span class="fine">${esc(p.form)} · ${esc(d.vendor || p.name)}${state.all[s].demo ? ' · demo' : ''}</span>${mini ? `<span class="fine dev-mini">${esc(mini)}</span>` : ''}</div><span style="margin-left:auto">${chip(h.overall, h.overall === HEALTH.OK ? 'Healthy' : h.overall === HEALTH.BAD ? 'Needs attention' : h.overall === HEALTH.WARN ? 'Check' : 'Unknown')}${excl}</span></summary>
      <dl class="kv">
        <dt>Battery</dt><dd><div class="battery"><div class="battery-shell t-${battTone}"><span style="width:${isNum(d.battery) ? Math.round(d.battery) : 0}%"></span></div>${chip(h.battery.status, h.battery.text)}</div>${d.batteryAt ? `<div class="fine">as of ${new Date(d.batteryAt).toLocaleString()}</div>` : ''}${isNum(d.extra?.solarIntensityToday) ? `<div class="fine">Solar intensity today ${Math.round(d.extra.solarIntensityToday)}%</div>` : ''}</dd>
        <dt>Sync</dt><dd>${chip(h.sync.status, h.sync.text)}${d.fetchedAt ? `<div class="fine">Wring last fetched ${new Date(d.fetchedAt).toLocaleString()}</div>` : ''}</dd>
        <dt>Firmware</dt><dd>${chip(h.firmware.status, h.firmware.text)}
          ${tech ? '' : `<div class="fine">${esc(p.updateHint)}</div>`}
          ${!tech ? '' : `<div class="row" style="margin-top:6px"><label class="fine" for="fw-${s}">Latest available</label><input type="text" id="fw-${s}" data-fw="${s}" value="${esc(state.settings.latestFirmware[s] ?? latestFw(s) ?? '')}" placeholder="e.g. 18.20" style="width:110px"/></div>
          <div class="fine">${esc(p.updateHint)} <a href="${p.updateUrl}" target="_blank" rel="noopener">Vendor support ↗</a></div>`}</dd>
        ${!tech ? '' : `<dt>Coverage</dt><dd>${cov}/30 days with data</dd>
        ${routesOf(state.all[s]).length ? `<dt>Data from</dt><dd>${routesOf(state.all[s]).map((r) => `${esc(r.label)} <span class="fine">(${r.days} day${r.days === 1 ? '' : 's'}, ${longDate(r.first)} → ${longDate(r.last)})</span>`).join('<br>')}${mixedRoutes(state.all[s]) ? `<div>${chip('warning', 'Mixed routes')} <span class="fine">${esc(mixedText(s))}</span></div>` : ''}</dd>` : ''}
        ${d.serial ? `<dt>Serial</dt><dd class="mono">${esc(d.serial)}</dd>` : ''}`}
      </dl>
      ${!tech ? sensorSummary(h) : `<h3 style="margin:18px 0 4px">Sensors</h3>
      <ul class="sensor-list">${h.sensors.map((x) => {
        const pr = probNow().filter((r) => r.source === s && r.mode !== 'ok' && x.metrics.includes(r.metric));
        return `<li><span>${esc(x.label)}</span>${chip(x.check.status, { ok: 'OK', warning: 'Check', critical: 'Fault', na: 'N/A', unknown: '?' }[x.check.status])}<span class="why">${esc(x.check.text)}${pr.map((r) => `<span class="sensor-prob">${probChip(r, false)} <a href="#compare" class="mlink" data-m="${r.metric}">${esc(METRICS[r.metric].label)}</a></span>`).join('')}</span></li>`;
      }).join('')}</ul>`}
    </details>`;
  }).join('')}</div>
  ${!tech ? '' : `<p class="fine">Sensor checks are inferred from each sensor's output over the last 7 days: missing data, values outside physiological ranges, and readings stuck at one value. Vendors don't publish "latest firmware" through their APIs, so enter the newest version from their release notes to get update alerts.</p>`}`;

  root.querySelectorAll('[data-fw]').forEach((el) => (el.onchange = () => {
    store.saveSettings({ latestFirmware: { ...state.settings.latestFirmware, [el.dataset.fw]: el.value.trim() || undefined } });
    recompute();
    render();
  }));
  bindMyDevices(root);
  // one tap on a card's header folds it; remembered until the app is closed
  root.querySelectorAll('details.dev-card').forEach((el) => el.addEventListener('toggle', () => { openCards[el.dataset.dev] = el.open; }));
}

// Device cards start folded on a phone (so the page isn't one long scroll) and open on a wider screen.
const openCards = {};
function isOpen(id, fallback = !matchMedia('(max-width: 860px)').matches) {
  return openCards[id] ?? fallback;
}

// Simple view: one line for the sensors instead of the per-sensor checks.
function sensorSummary(h) {
  const bad = h.sensors.filter((x) => x.check.status === HEALTH.BAD).length;
  const warn = h.sensors.filter((x) => x.check.status === HEALTH.WARN).length;
  return `<p>${bad ? chip('critical', `${bad} sensor${bad > 1 ? 's' : ''} not working as expected`) : warn ? chip('warning', `${warn} sensor${warn > 1 ? 's' : ''} to check`) : chip('ok', 'Sensors working')}</p>`;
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
    const inc = isDemo() ? '<span class="muted">Demo</span>' : on
      ? `<label class="check" for="inc-${s}"><input type="checkbox" id="inc-${s}" data-inc="${s}" ${included(s) ? 'checked' : ''}/> <span class="sr">Use ${esc(p.name)} in metrics</span>${included(s) ? 'Included' : 'Excluded'}</label>`
      : '<span class="muted">—</span>';
    const act = isDemo() ? '' : on ? `<button class="btn btn-sm" data-unpair="${s}">Unpair</button>` : `<button class="btn btn-sm btn-primary" data-pair="${s}">Pair</button>`;
    return `<tr class="${on ? '' : 'muted'}"><td><span ${srcAttr(s)}>${esc(sourceName(s))}</span><div class="fine">${sourceName(s) === p.name ? '' : `${esc(p.name)} · `}${esc(p.form)}</div></td><td>${on ? esc(data) : `<span class="fine">${esc(p.routes ?? '')}</span>`}</td><td class="fine">${ble}</td><td>${inc}</td><td class="r">${act}</td></tr>`;
  }).join('');
  return `<details class="card dev-card" id="my-devices" data-dev="my" ${isOpen('my', !paired().length || !matchMedia('(max-width: 860px)').matches) ? 'open' : ''}>
    <summary class="card-h"><h2>My devices</h2><span class="sub">Pair your devices · choose which feed your metrics</span></summary>
    ${isDemo() ? '<div class="callout warn">Demo data is on, so this list shows the demo\'s devices and can\'t be changed. Turn demo data off in Settings to manage your own devices.</div>' : ''}
    <div class="table-scroll"><table><thead><tr><th>Device</th><th>Data</th><th>Bluetooth</th><th>Use in metrics</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="fine">An excluded device keeps its data and its health checks, but is left out of the consensus, Charge, wellbeing, comparisons, insights and probation. Unpairing removes the device and its data from this browser. Importing data for a device pairs it automatically. Live Bluetooth pairing is on the Live pairing page.</p>
  </details>`;
}

function bindMyDevices(root) {
  root.querySelectorAll('[data-pair]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.pair;
    store.setDevice(s, { paired: true, include: true });
    recompute();
    render();
    toast(`${sourceName(s)} paired. Import its data on Sources & sync${SOURCES[s].ble ? ', or pair it live over Bluetooth' : ''}.`, 6000);
  }));
  root.querySelectorAll('[data-unpair]').forEach((b) => (b.onclick = () => {
    const s = b.dataset.unpair;
    const n = state.all[s] ? Object.keys(state.all[s].days).length : 0;
    if (n && !confirm(`Unpair ${sourceName(s)}? This deletes its ${n} days of data from this browser.\n\nTo keep the data but leave it out of the metrics, untick “Use in metrics” instead.`)) return;
    state.live[s]?.dev.disconnect();
    store.removeDataset(s);
    store.setDevice(s, { paired: false });
    recompute();
    render();
    toast(`${sourceName(s)} unpaired`);
  }));
  root.querySelectorAll('[data-inc]').forEach((el) => (el.onchange = () => {
    const s = el.dataset.inc;
    store.setDevice(s, { include: el.checked });
    recompute();
    render();
    document.getElementById(`inc-${s}`)?.focus();
    toast(`${sourceName(s)} ${el.checked ? 'included in' : 'excluded from'} the metrics`);
  }));
}
