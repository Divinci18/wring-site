// Wring Charge — a transparent 0–100 readiness score built from all your devices.
//
// Charge = Σ wᵢ · componentᵢ / Σ wᵢ   (over the components that have data)
//
//   HRV        65 + 20·z( ln HRV  vs 28-day personal baseline )
//   RHR        65 + 20·z( −RHR    vs 28-day personal baseline )
//   Sleep      60% duration vs need · 25% (deep+REM)/total vs 42% · 15% efficiency
//   Load       80 − 60·(ACWR − 1) − 8·max(z(yesterday kcal) − 1, 0)  (acute 7d / chronic 28d)
//   Stress     100 − yesterday's average stress
//   Signals    100 − 80·max(|temp Δ| − 0.2, 0) − 15·max(z(resp) − 1, 0)   (illness early-warning)
//
// The score can be computed from any single device ("Garmin-only Charge") or from
// the fused consensus. The fused score keeps per-source component scores so every
// point can be traced to the device that produced it.

import { SOURCE_IDS } from './model.js';
import { STATUS } from './fusion.js';
import { addDays, clamp, isNum, mean, sd } from './util.js';

export const DEFAULT_WEIGHTS = { hrv: 0.28, rhr: 0.17, sleep: 0.27, load: 0.1, stress: 0.1, signals: 0.08 };
export const DEFAULT_SETTINGS = { weights: DEFAULT_WEIGHTS, sleepNeed: 480, baselineDays: 28 };

// lags: which days each component reads, in days before the date (0 = that day).
export const COMPONENTS = {
  hrv: { label: 'HRV', metrics: ['hrv'], lags: [0] },
  rhr: { label: 'Resting HR', metrics: ['rhr'], lags: [0] },
  sleep: { label: 'Sleep', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem', 'sleep_eff'], lags: [0] },
  load: { label: 'Training load', metrics: ['active_kcal'], lags: [1, 2, 3, 4, 5, 6, 7] },
  stress: { label: 'Stress', metrics: ['stress'], lags: [1] },
  signals: { label: 'Body signals', metrics: ['temp_dev', 'resp'], lags: [0] },
};

export function chargeBand(score) {
  if (!isNum(score)) return { label: 'No data', tone: 'none' };
  if (score >= 80) return { label: 'Fully charged', tone: 'good' };
  if (score >= 65) return { label: 'Charged', tone: 'good' };
  if (score >= 50) return { label: 'Moderate', tone: 'warning' };
  if (score >= 35) return { label: 'Low', tone: 'serious' };
  return { label: 'Depleted', tone: 'critical' };
}

// A value accessor for a series: a source id or 'fused'.
export function accessor(ctx, key) {
  if (key === 'fused') return (date, m) => ctx.consensus.days[date]?.[m]?.value;
  return (date, m) => ctx.datasets[key]?.days?.[date]?.[m];
}

export function baseline(get, metric, date, days = 28, transform = (x) => x) {
  const vals = [];
  for (let i = 1; i <= days; i++) {
    const v = get(addDays(date, -i), metric);
    if (isNum(v) && (transform === Math.log ? v > 0 : true)) vals.push(transform(v));
  }
  if (vals.length < 5) return null;
  return { mean: mean(vals), sd: sd(vals), n: vals.length };
}

function weighted(parts) {
  const ok = parts.filter((p) => isNum(p[0]));
  if (!ok.length) return null;
  const w = ok.reduce((a, p) => a + p[1], 0);
  return ok.reduce((a, p) => a + p[0] * p[1], 0) / w;
}

export function components(get, date, settings = DEFAULT_SETTINGS) {
  const B = settings.baselineDays ?? 28;
  const out = {};

  // HRV
  const hrv = get(date, 'hrv');
  const bh = baseline(get, 'hrv', date, B, Math.log);
  if (isNum(hrv) && hrv > 0 && bh) {
    const z = (Math.log(hrv) - bh.mean) / Math.max(bh.sd ?? 0, 0.08);
    out.hrv = { score: clamp(65 + 20 * z), z, detail: `${Math.round(hrv)} ms vs baseline ${Math.round(Math.exp(bh.mean))} ms` };
  }

  // RHR
  const rhr = get(date, 'rhr');
  const br = baseline(get, 'rhr', date, B);
  if (isNum(rhr) && br) {
    const z = (br.mean - rhr) / Math.max(br.sd ?? 0, 1.5);
    out.rhr = { score: clamp(65 + 20 * z), z, detail: `${Math.round(rhr)} bpm vs baseline ${br.mean.toFixed(0)} bpm` };
  }

  // Sleep
  const total = get(date, 'sleep_total');
  if (isNum(total)) {
    const need = settings.sleepNeed ?? 480;
    const dur = clamp((100 * total) / need);
    const deep = get(date, 'sleep_deep');
    const rem = get(date, 'sleep_rem');
    const quality = isNum(deep) && isNum(rem) && total > 0 ? clamp((100 * ((deep + rem) / total)) / 0.42) : null;
    const eff = get(date, 'sleep_eff');
    const effScore = isNum(eff) ? clamp(((eff - 70) / 25) * 100) : null;
    const score = weighted([[dur, 0.6], [quality, 0.25], [effScore, 0.15]]);
    const h = Math.floor(total / 60), mm = Math.round(total % 60);
    out.sleep = { score, detail: `${h}h ${String(mm).padStart(2, '0')}m of ${(need / 60).toFixed(1)}h need` + (quality != null ? ` · deep+REM ${Math.round(((deep + rem) / total) * 100)}%` : '') };
  }

  // Load (acute:chronic workload ratio on active calories)
  const acute = mean([1, 2, 3, 4, 5, 6, 7].map((i) => get(addDays(date, -i), 'active_kcal')));
  const chronicB = baseline(get, 'active_kcal', date, B);
  if (isNum(acute) && chronicB && chronicB.mean > 0) {
    const acwr = acute / chronicB.mean;
    const y = get(addDays(date, -1), 'active_kcal');
    const zY = isNum(y) && chronicB.sd ? (y - chronicB.mean) / chronicB.sd : 0;
    out.load = { score: clamp(80 - 60 * (acwr - 1) - 8 * Math.max(zY - 1, 0)), detail: `acute:chronic load ${acwr.toFixed(2)}` + (zY > 1 ? ' · hard day yesterday' : '') };
  }

  // Stress (yesterday's daytime stress drains today's charge)
  const st = get(addDays(date, -1), 'stress');
  if (isNum(st)) out.stress = { score: clamp(100 - st), detail: `yesterday's average stress ${Math.round(st)}/100` };

  // Body signals (temperature + respiration deviations)
  const t = get(date, 'temp_dev');
  const resp = get(date, 'resp');
  const bResp = baseline(get, 'resp', date, B);
  if (isNum(t) || (isNum(resp) && bResp)) {
    const zr = isNum(resp) && bResp ? (resp - bResp.mean) / Math.max(bResp.sd ?? 0, 0.3) : 0;
    const pen = (isNum(t) ? 80 * Math.max(Math.abs(t) - 0.2, 0) : 0) + 15 * Math.max(zr - 1, 0);
    const bits = [];
    if (isNum(t)) bits.push(`temp ${t >= 0 ? '+' : ''}${t.toFixed(2)} °C`);
    if (isNum(resp) && bResp) bits.push(`resp ${resp.toFixed(1)} vs ${bResp.mean.toFixed(1)}`);
    out.signals = { score: clamp(100 - pen), detail: bits.join(' · ') };
  }

  return out;
}

// A Charge needs at least half of the weighted inputs AND one recovery anchor
// (HRV, RHR or sleep). Otherwise e.g. "training load" alone would be presented
// as a full readiness score.
export const MIN_COVERAGE = 0.5;
export const CORE = ['hrv', 'rhr', 'sleep'];

export function score(comps, weights = DEFAULT_WEIGHTS) {
  let s = 0, w = 0, total = 0;
  for (const [id, wt] of Object.entries(weights)) {
    total += wt;
    if (comps[id] && isNum(comps[id].score)) {
      s += comps[id].score * wt;
      w += wt;
    }
  }
  const coverage = total ? w / total : 0;
  const hasCore = CORE.some((id) => comps[id] && isNum(comps[id].score) && (weights[id] ?? 0) > 0);
  const enough = w > 0 && coverage >= MIN_COVERAGE && hasCore;
  return { score: enough ? s / w : null, coverage, insufficient: w > 0 && !enough };
}

// Confidence uses agreement AFTER calibration: a steady, known offset between
// devices doesn't make the reading less certain; day-to-day scatter does.
const AGREE = { [STATUS.CONGRUENT]: 1, [STATUS.MINOR]: 0.6, [STATUS.DISCREPANT]: 0.2, [STATUS.SINGLE]: 0.7, [STATUS.PARTIAL]: 0.7 };

// Full Charge for one date: fused + every device, with attribution.
export function computeCharge(ctx, date, settings = DEFAULT_SETTINGS) {
  const weights = settings.weights ?? DEFAULT_WEIGHTS;
  const bySource = {};
  for (const s of SOURCE_IDS) {
    if (!ctx.datasets[s]) continue;
    const comps = components(accessor(ctx, s), date, settings);
    const sc = score(comps, weights);
    if (Object.keys(comps).length) bySource[s] = { ...sc, components: comps };
  }

  const fusedComps = components(accessor(ctx, 'fused'), date, settings);
  const agreements = [];
  for (const [id, c] of Object.entries(fusedComps)) {
    c.weight = weights[id] ?? 0;
    c.bySource = Object.fromEntries(Object.entries(bySource).filter(([, b]) => b.components[id]).map(([s, b]) => [s, b.components[id].score]));
    c.inputs = {};
    // Agreement and inputs come from the days the component actually read:
    // yesterday for stress, the previous week for training load.
    for (const m of COMPONENTS[id].metrics) {
      const fs = COMPONENTS[id].lags.map((lag) => ctx.consensus.days[addDays(date, -lag)]?.[m]).filter(Boolean);
      if (!fs.length) continue;
      const f = fs[0];
      c.inputs[m] = { used: [...new Set(fs.flatMap((x) => x.used))], status: f.status, outlier: f.outlier, days: fs.length };
      agreements.push(mean(fs.map((x) => AGREE[x.calStatus ?? x.status] ?? 0.7)));
    }
  }
  const fused = score(fusedComps, weights);
  const agreement = agreements.length ? mean(agreements) : null;
  return {
    date,
    score: fused.score,
    coverage: fused.coverage,
    insufficient: fused.insufficient,
    confidence: fused.score == null ? 0 : fused.coverage * (agreement ?? 0.7),
    band: chargeBand(fused.score),
    components: fusedComps,
    bySource,
  };
}

export function chargeSeries(ctx, dates, settings = DEFAULT_SETTINGS) {
  return dates.map((d) => computeCharge(ctx, d, settings));
}
