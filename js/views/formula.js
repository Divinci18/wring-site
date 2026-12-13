// Formula: Charge weights, personal targets, calibration and device trust.
import { SOURCES, METRICS, METRIC_IDS, DEFAULT_RELIABILITY, sourceName } from '../core/model.js';
import { COMPONENTS, DEFAULT_WEIGHTS } from '../core/charge.js';
import { PROBATION } from '../core/probation.js';
import { store } from '../core/store.js';
import { ring, esc } from '../ui/charts.js';
import { paired, range, recompute, render, setHeader, srcAttr, state, toast } from './shared.js';

// ------------------------------------------------------------------ FORMULA
export function viewFormula(root) {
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
    <div class="table-scroll"><table><thead><tr><th>Metric</th>${paired().map((s) => `<th><span ${srcAttr(s)}>${sourceName(s)}</span></th>`).join('')}</tr></thead><tbody>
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
