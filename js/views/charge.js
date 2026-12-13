// Charge: the score over time, the selected day's components and the formula.
import { SOURCES, SOURCE_IDS, METRICS, sourceName } from '../core/model.js';
import { COMPONENTS } from '../core/charge.js';
import { isNum } from '../core/util.js';
import { dotRow, legend, esc, longDate } from '../ui/charts.js';
import { MUTED, adjCharge, adjChargeBlock, adjToggle, charge, chartIn, chartTable, chip, dimmed, focusName, fusedCharge, range, render, seriesFor, setHeader, showAdj, techOn, srcAttr, srcChips, srcColor, state } from './shared.js';

// ------------------------------------------------------------------ CHARGE
export function viewCharge(root) {
  if (!techOn()) return simpleCharge(root);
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
    ...SOURCE_IDS.filter((s) => state.datasets[s]).map((s) => seriesFor(s, { id: s, label: `${sourceName(s)} only`, color: srcColor(s), width: s === F ? 2.5 : 1.5, values: Object.fromEntries(series.map((c) => [c.date, c.bySource[s]?.score])) })),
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
        const dots = Object.entries(fusedSel.components[id]?.bySource || comp.bySource || {}).map(([s, v]) => ({ value: v, color: dimmed(s) ? MUTED : srcColor(s), label: sourceName(s) }));
        const when = { stress: ' (yesterday)', load: ' (last 7 days)' }[id] ?? '';
        const inputs = Object.entries(comp.inputs || {}).map(([m, inp]) => `<span>${esc(METRICS[m].short)}${when}: ${srcChips(inp.used)}${inp.outlier ? ` ${chip('discrepant', `${sourceName(inp.outlier)} excluded`)}` : ''}</span>`).join('');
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
        return `<tr${dimmed(s) ? ' class="dim"' : ''}><td><span ${srcAttr(s)}>${sourceName(s)}</span></td><td class="r">${isNum(b?.score) ? Math.round(b.score) : b?.insufficient ? '<span class="fine">too little data</span>' : '—'}</td><td class="r">${b ? Math.round(b.coverage * 100) + '%' : '—'}</td><td class="muted">${vs || '—'}</td></tr>`;
      }).join('')}</tbody></table>
    </section>
  </div>`;

  chartIn('charge-chart', { dates, series: chartSeries, yMin: 0, yMax: 100, height: 260, selected: state.selected, label: 'Charge over time', band: [65, 100], onSelect: (d) => { state.selected = d; render(); } });
}

// Technical details off: the Charge line and what made up the chosen day, nothing per device.
function simpleCharge(root) {
  setHeader('Charge', 'Your body battery, from all your devices');
  const dates = range();
  const series = [{ id: 'fused', label: 'Charge', color: 'var(--src-fused)', width: 2.5, values: Object.fromEntries(dates.map((d) => [d, fusedCharge(d).score])) }];
  const sel = fusedCharge(state.selected);
  root.innerHTML = `
  <section class="card">
    <div class="card-h"><h2>Charge over time</h2><span class="sub">Tap a day to see it</span></div>
    <div class="chart" id="charge-chart"></div>
  </section>
  <section class="card">
    <div class="card-h"><h2>${longDate(state.selected)}</h2>${chip(sel.band.tone, `${isNum(sel.score) ? Math.round(sel.score) : '—'} · ${sel.band.label}`)}</div>
    <div class="domains">${Object.keys(COMPONENTS).filter((id) => sel.components[id]).map((id) => {
      const comp = sel.components[id];
      const tone = comp.score >= 65 ? 'good' : comp.score >= 50 ? 'warning' : comp.score >= 35 ? 'serious' : 'critical';
      return `<div class="domain"><span>${esc(COMPONENTS[id].label)}</span><div class="bar t-${tone}" role="img" aria-label="${esc(COMPONENTS[id].label)} ${Math.round(comp.score)} of 100"><span style="width:${Math.round(comp.score)}%"></span></div><span class="num r">${Math.round(comp.score)}</span></div>`;
    }).join('') || '<p class="muted">No data for this day.</p>'}</div>
    ${chartTable('Charge data', dates, series, 0)}
  </section>`;
  chartIn('charge-chart', { dates, series, yMin: 0, yMax: 100, height: 240, selected: state.selected, label: 'Charge over time', band: [65, 100], onSelect: (d) => { state.selected = d; render(); } });
}
