// Overview: Charge, wellbeing, today's readings across devices, insights and device status.
import { SOURCES, SOURCE_IDS, METRICS, METRIC_IDS, mixedRoutes } from '../core/model.js';
import { compareAll, agreementInsights, STATUS } from '../core/fusion.js';
import { COMPONENTS } from '../core/charge.js';
import { assessWellbeing } from '../core/wellbeing.js';
import { describe } from '../core/probation.js';
import { deviceHealth, HEALTH } from '../core/devicehealth.js';
import { dayRange, isNum, addDays, todayKey } from '../core/util.js';
import { sparkline, ring, esc, longDate } from '../ui/charts.js';
import { GLYPH, MODE_TONE, STATUS_TEXT, adjCharge, adjChargeBlock, adjCtx, adjToggle, charge, chip, ctx, dayShiftWarnings, dayStatus, dimmed, focusName, fusedCharge, included, isDemo, latestFw, mixedText, paired, probChip, probNow, range, setDemo, setHeader, showAdj, techOn, signed, srcAttr, srcChips, srcColor, state, unit, val } from './shared.js';

// ------------------------------------------------------------------ OVERVIEW
export function viewOverview(root) {
  const has = Object.keys(state.datasets).length > 0;
  setHeader('Overview', !has ? 'Connect a device to begin' : state.pinned ? `Showing ${longDate(state.end)}` : `Latest data ${longDate(state.end)}`);
  if (!techOn()) return simpleOverview(root);
  // no devices or no data in range: main.js shows the No data page instead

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

  const demoBanner = isDemo() ? `<div class="callout warn">You're viewing <b>simulated demo data</b> with a few planted problems to show what Wring detects. Your own data is kept. <button class="link" id="demo-off">Turn demo data off</button></div>` : '';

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
      <div class="mini-scores">${F ? `<div class="mini dim"><div class="l"><span class="src dim" data-focus="" role="button" tabindex="0" title="Show all devices" style="--c:var(--src-fused)">All devices</span></div><div class="v">${isNum(fc.score) ? Math.round(fc.score) : '—'}</div></div>` : ''}${paired().filter(included).map((s) => `<div class="mini${dimmed(s) ? ' dim' : s === F ? ' on' : ''}"><div class="l"><span ${srcAttr(s)}>${SOURCES[s].name} only</span></div><div class="v">${isNum(fc.bySource[s]?.score) ? Math.round(fc.bySource[s].score) : '—'}</div>${!isNum(fc.bySource[s]?.score) ? `<div class="fine">${state.datasets[s] ? 'not enough data today' : 'no data yet'}</div>` : ''}</div>`).join('')}</div>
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
    <div class="card-h"><h2>${state.end === todayKey() ? 'Today\'s readings' : `Readings on ${longDate(state.end)}`} across devices</h2><span class="sub">${longDate(state.end)} · ${F ? `${esc(focusName())}'s reading, then the other devices and their raw difference from it` : 'consensus value, then each device'} · tap a tile to compare</span>${adjToggle('tiles', 'adjusted values')}</div>
    <div class="tiles">${METRIC_IDS.map(metricTile).filter(Boolean).join('')}</div>
  </section>

  <div class="grid g2">
    <section class="card"><div class="card-h"><h2>Insights</h2><span class="sub">${state.range}-day window</span></div><div class="insights">${insightsHTML(wb)}</div></section>
    <section class="card"><div class="card-h"><h2>Device status</h2><a class="sub" href="#devices">Details →</a></div>${deviceStrip()}</section>
  </div>`;

  root.querySelector('#demo-off')?.addEventListener('click', () => setDemo(false));
  root.querySelectorAll('.tile[data-m]').forEach((el) => {
    const go = () => { state.metric = el.dataset.m; location.hash = '#compare'; };
    el.onclick = go;
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  });
}

// ------------------------------------------------------------------ simple view
// Technical details off: the scores, the day's readings and anything to act on.
// No agreement checks, probation, per-device values, confidence or formulas.
function simpleOverview(root) {
  const c = charge(state.end);
  const wb = assessWellbeing(ctx(), state.end, dayRange(state.end, 14).map(charge), state.settings);
  const demoBanner = isDemo() ? `<div class="callout warn">You're viewing <b>demo data</b>. <button class="link" id="demo-off">Turn demo data off</button></div>` : '';
  const tiles = METRIC_IDS.map(simpleTile).filter(Boolean).join('');
  const notes = simpleNotes(wb);
  root.innerHTML = `${demoBanner}
  <div class="grid g-hero">
    <section class="card">
      <div class="card-h"><h2>Charge</h2><a class="sub" href="#charge">Trend →</a></div>
      <div class="hero">
        ${ring(c.score, { tone: c.band.tone, label: 'Charge' })}
        <div>${chip(c.band.tone, c.band.label)}<div class="hero-label">${esc(chargeHeadline(c))}</div>
        ${c.insufficient ? '<p class="fine">Not enough data for this day yet.</p>' : ''}</div>
      </div>
    </section>
    <section class="card">
      <div class="card-h"><h2>Wellbeing</h2><span class="sub">last 7 days</span></div>
      <div class="row" style="gap:16px;margin-bottom:16px"><div class="big">${isNum(wb.overall) ? Math.round(wb.overall) : '—'}</div><div>${chip(wb.band.tone, wb.band.label)}</div></div>
      <div class="domains">${wb.domains.map((d) => `<details class="domain-d"><summary class="domain"><span>${esc(d.label)}</span><div class="bar t-${d.band.tone}" role="img" aria-label="${esc(d.label)} ${Math.round(d.score)} of 100"><span style="width:${Math.round(d.score)}%"></span></div><span class="num r">${Math.round(d.score)}</span></summary>${d.findings.map((f) => `<div class="finding"><p>${esc(f.text)}</p></div>`).join('')}</details>`).join('')}</div>
    </section>
  </div>
  ${tiles ? `<section class="card"><div class="card-h"><h2>${state.end === todayKey() ? 'Today' : esc(longDate(state.end))}</h2></div><div class="tiles simple-tiles">${tiles}</div></section>` : ''}
  ${notes ? `<section class="card"><div class="card-h"><h2>Worth knowing</h2></div><div class="insights">${notes}</div></section>` : ''}
  <p class="fine">General wellness information, not a medical assessment.</p>`;
  root.querySelector('#demo-off')?.addEventListener('click', () => setDemo(false));
}

function simpleTile(m) {
  let date = state.end;
  for (let i = 1; !state.consensus.days[date]?.[m] && i <= 2; i++) date = addDays(state.end, -i);
  const f = state.consensus.days[date]?.[m];
  if (!f || !isNum(f.value)) return '';
  const spark = sparkline(dayRange(state.end, Math.min(state.range, 30)).map((d) => state.consensus.days[d]?.[m]?.value), { color: 'var(--ink-2)' });
  const sofar = date === todayKey() && METRICS[m].cumulative; // steps and energy still counting
  return `<div class="tile"><div class="tile-top"><h3>${esc(METRICS[m].label)}</h3></div>
    <div class="tile-top"><div class="tile-v num">${val(m, f.value)}${unit(m, f.value)}</div>${spark}</div>
    ${sofar ? '<div class="fine">so far today</div>' : date !== state.end ? `<div class="fine">from ${longDate(date)}</div>` : ''}</div>`;
}

// Only what you can act on: strain signals, low battery, an update, a device that stopped syncing.
function simpleNotes(wb) {
  const items = [];
  for (const d of wb.domains) for (const f of d.findings) if (d.id === 'illness' && d.flagged?.length) items.push({ tone: 'serious', text: f.text });
  for (const s of SOURCE_IDS) {
    if (!state.datasets[s]) continue;
    const h = deviceHealth(s, state.datasets[s], state.end, latestFw(s));
    const name = SOURCES[s].name;
    if (h.battery.status === HEALTH.BAD || h.battery.status === HEALTH.WARN) items.push({ tone: h.battery.status, text: `${name}: battery ${h.battery.text}` });
    if (h.firmware.status === HEALTH.WARN) items.push({ tone: 'warning', text: `${name}: software update available` });
    if (h.sync.status === HEALTH.BAD) items.push({ tone: 'warning', text: `${name}: ${h.sync.text}` });
  }
  return items.map((i) => `<div class="insight"><span class="status t-${i.tone}"><i aria-hidden="true">${GLYPH[i.tone] ?? '!'}</i><span class="sr">${esc(TONE_TEXT[i.tone] ?? 'Note')}</span></span><div><p>${esc(i.text)}</p></div></div>`).join('');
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
    <div class="tile-src">${SOURCE_IDS.filter((s) => s in f.sources).map((s) => `<div class="${dimmed(s) ? 'dim' : ''}"><span ${srcAttr(s, '', false)}>${SOURCES[s].name}</span><span class="num ${f.outlier === s ? 'out' : ''}" ${f.outlier === s ? 'title="Outlier, excluded from the consensus"' : ''}>${val(m, f.sources[s])}${f.outlier === s ? ' · outlier' : ''}${s === F ? '' : diff(f.sources[s])}</span></div>`).join('')}${F && Object.keys(f.sources).length > 1 ? `<div class="dim"><span class="src dim" style="--c:var(--src-fused)">Consensus</span><span class="num">${val(m, f.value)}${diff(f.value)}</span></div>` : ''}</div>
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
    if (mixedRoutes(state.datasets[s])) items.push({ tone: 'warning', text: mixedText(s), sources: [s], prio: 2 });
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
