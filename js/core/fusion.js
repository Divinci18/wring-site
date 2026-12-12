// Cross-device fusion: builds a consensus value per metric per day, and grades
// how well the devices agree (congruent / minor / discrepant) by the typical gap
// between two devices, naming the source that is out of line whenever it can be
// identified.
//
// Two kinds of disagreement are kept apart:
//   • a steady OFFSET (e.g. Oura's "resting HR" is the night's lowest HR, so it is
//     always a few bpm under the wrist devices). Wring measures it and calibrates
//     each device onto the most-trusted device's scale before fusing, so the
//     consensus doesn't jump when one device skips a day;
//   • day-to-day SCATTER that remains after calibration — the real disagreement.
// The status shown for a day is on the raw readings (what you see in each app);
// the outlier and the consensus value use the calibrated readings.

import { METRICS, METRIC_IDS, DEFAULT_RELIABILITY, tolerance } from './model.js';
import { isNum, mean, median, pearson, sd, weightedMean, addDays } from './util.js';

export const STATUS = { CONGRUENT: 'congruent', MINOR: 'minor', DISCREPANT: 'discrepant', SINGLE: 'single', PARTIAL: 'partial' };

const MIN_CAL_DAYS = 7;

// The day's "spread" is the TYPICAL gap between two devices: the median of all
// pairwise differences. With two devices that is simply their difference. Unlike
// the highest-minus-lowest range, it doesn't grow just because more devices take
// part (review 2026-12-09: with 8 equally good devices the range-based grade fell
// to 29% agreement against 92% for 2). A single device that is far off is still
// caught, as the outlier, below.
export function typicalGap(vals) {
  const gaps = [];
  for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) gaps.push(Math.abs(vals[i] - vals[j]));
  return gaps.length ? median(gaps) : 0;
}

function grade(metric, vals) {
  const med = median(vals);
  const tol = tolerance(metric, med);
  const spread = typicalGap(vals);
  const range = Math.max(...vals) - Math.min(...vals);
  const status = spread > 2 * tol ? STATUS.DISCREPANT : spread > tol ? STATUS.MINOR : STATUS.CONGRUENT;
  return { med, tol, spread, range, status };
}

// The odd one out, on calibrated values. Three devices: the farthest one is out
// when it's beyond tolerance and the other two agree. Four or more: the farthest
// one is out when it's more than 1.5× tolerance from the others' median and at
// least three quarters of the others sit within tolerance of that median.
export function findOutlier(cal, tol) {
  const ids = Object.keys(cal);
  if (ids.length < 3) return null;
  const med = median(Object.values(cal));
  const [far] = ids.map((s) => [s, Math.abs(cal[s] - med)]).sort((a, b) => b[1] - a[1])[0];
  const rest = ids.filter((s) => s !== far).map((s) => cal[s]);
  if (ids.length === 3) {
    const restSpread = Math.max(...rest) - Math.min(...rest);
    return Math.abs(cal[far] - med) > tol && restSpread <= tol ? far : null;
  }
  const restMed = median(rest);
  const close = rest.filter((v) => Math.abs(v - restMed) <= tol).length;
  return Math.abs(cal[far] - restMed) > 1.5 * tol && close >= Math.ceil(0.75 * rest.length) ? far : null;
}

/**
 * values:     { garmin: 52, oura: 49 }  raw readings
 * calibrated: same keys, on the reference device's scale (defaults to raw)
 */
export function fuseValues(metric, values, reliability = DEFAULT_RELIABILITY, calibrated = values) {
  const entries = Object.entries(values).filter(([, v]) => isNum(v));
  if (!entries.length) return null;
  const w = (s) => reliability[s]?.[metric] ?? 0.5;
  const cal = Object.fromEntries(entries.map(([s, v]) => [s, isNum(calibrated[s]) ? calibrated[s] : v]));

  if (entries.length === 1) {
    const [[src, v]] = entries;
    return { value: cal[src], sources: { [src]: v }, calibrated: cal, used: [src], status: STATUS.SINGLE, calStatus: STATUS.SINGLE, spread: 0, tol: tolerance(metric, v), outlier: null };
  }

  const raw = grade(metric, entries.map((e) => e[1]));
  const c = grade(metric, Object.values(cal));
  const outlier = findOutlier(cal, c.tol);
  const used = entries.map((e) => e[0]).filter((s) => s !== outlier);

  const value = weightedMean(used.map((s) => cal[s]), used.map(w));
  return { value, sources: Object.fromEntries(entries), calibrated: cal, used, status: raw.status, calStatus: c.status, spread: raw.spread, calSpread: c.spread, range: raw.range, tol: raw.tol, outlier };
}

// Per-metric calibration of every device onto the most-trusted device's scale.
// 'offset' metrics subtract the median difference; 'scale' metrics (steps,
// calories, HRV) divide by the median ratio. HRV is a ratio because devices
// measure it differently (SDNN through Apple Health vs RMSSD from Oura, WHOOP
// and Garmin), and those differ by a factor rather than a fixed number of ms.
// Needs ≥7 shared days, else no change.
export function calibrationFor(datasets, metric, reliability = DEFAULT_RELIABILITY) {
  const srcs = Object.keys(datasets).filter((s) => datasets[s]);
  const counts = Object.fromEntries(srcs.map((s) => [s, Object.values(datasets[s].days).filter((d) => isNum(d[metric])).length]));
  const candidates = srcs.filter((s) => counts[s] >= MIN_CAL_DAYS);
  if (candidates.length < 2) return { ref: candidates[0] ?? null, adj: {} };
  const ref = candidates.sort((a, b) => (reliability[b]?.[metric] ?? 0.5) - (reliability[a]?.[metric] ?? 0.5) || counts[b] - counts[a])[0];
  const type = METRICS[metric].calib === 'scale' ? 'scale' : 'offset';
  const adj = {};
  for (const s of candidates) {
    if (s === ref) continue;
    const diffs = [];
    for (const [d, m] of Object.entries(datasets[s].days)) {
      const a = m[metric];
      const b = datasets[ref].days[d]?.[metric];
      if (!isNum(a) || !isNum(b)) continue;
      if (type === 'scale') { if (b > 0 && a > 0) diffs.push(a / b); } else diffs.push(a - b);
    }
    if (diffs.length >= MIN_CAL_DAYS) adj[s] = { type, value: median(diffs), n: diffs.length };
  }
  return { ref, type, adj };
}

const applyCal = (v, a) => (!a ? v : a.type === 'scale' ? v / a.value : v - a.value);

// datasets: { garmin: Dataset, zepp: Dataset, oura: Dataset }
// options: { calibrate = true, today = null, adjust = null }
//   today:  cumulative metrics (steps, calories) are still accumulating and devices
//           sync at different times, so on this day they are marked PARTIAL.
//   adjust: (source, metric, date) => factor in (0, 1]; multiplies the device's
//           reliability for that day (used for the probation-ADJUSTED view only;
//           calibration always uses the unchanged weights).
export function buildConsensus(datasets, reliability = DEFAULT_RELIABILITY, options = {}) {
  const { calibrate = true, today = null, adjust = null } = options;
  const calibration = {};
  for (const m of METRIC_IDS) calibration[m] = calibrate ? calibrationFor(datasets, m, reliability) : { ref: null, adj: {} };

  const dates = new Set();
  for (const ds of Object.values(datasets)) if (ds) Object.keys(ds.days).forEach((d) => dates.add(d));
  const days = {};
  for (const date of [...dates].sort()) {
    const row = {};
    for (const m of METRIC_IDS) {
      const values = {};
      const cal = {};
      for (const [src, ds] of Object.entries(datasets)) {
        const v = ds?.days?.[date]?.[m];
        if (!isNum(v)) continue;
        values[src] = v;
        cal[src] = applyCal(v, calibration[m].adj[src]);
      }
      let rel = reliability;
      if (adjust) {
        rel = {};
        for (const src of Object.keys(values)) rel[src] = { [m]: (reliability[src]?.[m] ?? 0.5) * adjust(src, m, date) };
      }
      const fused = fuseValues(m, values, rel, cal);
      if (!fused) continue;
      if (date === today && METRICS[m].cumulative && fused.status !== STATUS.SINGLE) fused.status = fused.calStatus = STATUS.PARTIAL;
      row[m] = fused;
    }
    days[date] = row;
  }
  return { days, dates: Object.keys(days), calibration };
}

// Summarise agreement for one metric over a list of dates.
export function compareMetric(consensus, metric, dates) {
  const perSource = {};
  const discrepancies = [];
  let n = 0, congruent = 0, minor = 0, discrepant = 0, calCongruent = 0;
  const series = {};
  const others = {};
  const values = [];

  for (const date of dates) {
    const f = consensus.days[date]?.[metric];
    if (!f || f.status === STATUS.PARTIAL) continue;
    values.push(f.value);
    const srcs = Object.keys(f.sources);
    for (const s of srcs) { series[s] ??= []; others[s] ??= []; }
    if (srcs.length < 2) {
      for (const s of Object.keys(series)) { series[s].push(f.sources[s] ?? null); others[s].push(null); }
      continue;
    }
    n++;
    if (f.status === STATUS.CONGRUENT) congruent++;
    else if (f.status === STATUS.MINOR) minor++;
    else discrepant++;
    if (f.calStatus === STATUS.CONGRUENT) calCongruent++;

    for (const s of Object.keys(series)) {
      const v = f.sources[s];
      const ref = mean(srcs.filter((x) => x !== s).map((x) => f.sources[x]));
      series[s].push(isNum(v) ? v : null);
      others[s].push(isNum(v) ? ref : null);
      if (!isNum(v)) continue;
      perSource[s] ??= { n: 0, diffs: [] };
      perSource[s].n++;
      perSource[s].diffs.push(v - ref);
    }

    // Real disagreements only: what is left after calibrating out steady offsets.
    if (f.calStatus !== STATUS.CONGRUENT || f.outlier) {
      discrepancies.push({ date, metric, sources: f.sources, spread: f.spread, tol: f.tol, status: f.status, calStatus: f.calStatus, outlier: f.outlier, severity: (f.calSpread ?? f.spread) / f.tol });
    }
  }

  const sources = {};
  for (const [s, p] of Object.entries(perSource)) {
    const bias = mean(p.diffs);
    const sdd = sd(p.diffs);
    sources[s] = {
      n: p.n,
      bias,
      mae: mean(p.diffs.map(Math.abs)),
      // Bland–Altman 95% limits of agreement against the mean of the other devices
      loa: isNum(sdd) && p.n >= 5 ? [bias - 1.96 * sdd, bias + 1.96 * sdd] : null,
      r: pearson(series[s], others[s]),
      outlierDays: discrepancies.filter((d) => d.outlier === s).length,
    };
  }

  return {
    metric,
    label: METRICS[metric].label,
    n,
    congruent,
    minor,
    discrepant,
    agreement: n ? congruent / n : null,
    calAgreement: n ? calCongruent / n : null,
    typical: mean(values),
    calibration: consensus.calibration?.[metric] ?? null,
    sources,
    discrepancies: discrepancies.sort((a, b) => b.severity - a.severity),
  };
}

export function compareAll(consensus, dates) {
  return METRIC_IDS.map((m) => compareMetric(consensus, m, dates)).filter((c) => c.n > 0);
}

// Day-convention check: if a device's series lines up better with the reference
// device when shifted by a day, its dates are probably off by one (e.g. sleep
// filed under the night it started instead of the morning it ended).
export function detectDayShift(datasets, metric, ref, minDays = 14) {
  const out = [];
  const refDays = datasets[ref]?.days;
  if (!refDays) return out;
  for (const [s, ds] of Object.entries(datasets)) {
    if (!ds || s === ref) continue;
    const r = {};
    for (const lag of [-1, 0, 1]) {
      const a = [], b = [];
      for (const [d, m] of Object.entries(ds.days)) {
        const v = m[metric];
        const w = refDays[addDays(d, lag)]?.[metric];
        if (isNum(v) && isNum(w)) { a.push(v); b.push(w); }
      }
      r[lag] = a.length >= minDays ? pearson(a, b) : null;
    }
    if (!isNum(r[0])) continue;
    const best = [-1, 1].filter((l) => isNum(r[l])).sort((x, y) => r[y] - r[x])[0];
    if (best != null && r[best] - r[0] > 0.2 && r[best] > 0.4) out.push({ source: s, ref, metric, lag: best, r0: r[0], rBest: r[best] });
  }
  return out;
}

// Turn the comparison into plain-language insights, each tagged with its sources.
export function agreementInsights(comparisons) {
  const out = [];
  for (const c of comparisons) {
    const meta = METRICS[c.metric];
    const pct = Math.round((c.agreement ?? 0) * 100);
    const calPct = Math.round((c.calAgreement ?? 0) * 100);
    const unit = meta.unit ? ' ' + meta.unit : '';
    if (c.agreement >= 0.8) {
      out.push({ kind: 'congruent', metric: c.metric, sources: Object.keys(c.sources), text: `${meta.label}: devices agree on ${pct}% of ${c.n} shared days.` });
    } else if (c.agreement < 0.5 && c.calAgreement >= 0.7 && c.calAgreement - c.agreement >= 0.3) {
      out.push({ kind: 'offset', metric: c.metric, sources: Object.keys(c.sources), text: `${meta.label}: the raw readings differ by a steady offset (agreeing on ${pct}% of days), but they rise and fall together: after calibration they agree on ${calPct}%.`, note: meta.method });
    } else if (c.agreement < 0.5) {
      out.push({ kind: 'discrepant', metric: c.metric, sources: Object.keys(c.sources), text: `${meta.label}: devices agree on only ${pct}% of ${c.n} shared days (${calPct}% after calibrating out steady offsets).`, note: meta.method });
    }
    const tol = tolerance(c.metric, c.typical) || 1;
    for (const [s, st] of Object.entries(c.sources)) {
      if (!isNum(st.bias) || st.n < 5) continue;
      if (Math.abs(st.bias) > tol) {
        out.push({
          kind: 'bias', metric: c.metric, sources: [s],
          text: `${meta.label}: this device reads a consistent ${Math.abs(st.bias).toFixed(meta.dp)}${unit} ${st.bias > 0 ? 'higher' : 'lower'} than the others.`,
          note: meta.method,
        });
      }
      if (st.outlierDays >= 3) {
        out.push({ kind: 'outlier', metric: c.metric, sources: [s], text: `${meta.label}: even after calibration, this device was the odd one out on ${st.outlierDays} days.` });
      }
    }
  }
  return out;
}
