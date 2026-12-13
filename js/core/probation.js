// Probation: when a device's reading for a metric is flagged as out of agreement,
// Wring doesn't immediately trust it less. It puts that device + metric (sensor)
// "on probation":
//
//   1. LOOK BACK over the previous 28 days for the same kind of disagreement;
//   2. WATCH the next 7 days (one of every weekday, extended to 14 days if there
//      are too few comparable days) to see whether it repeats;
//   3. DECIDE, using the look-back and the watch window together:
//        • cleared  – it was a one-off; nothing changes;
//        • pattern  – it happens on particular weekdays (e.g. weekend lie-ins
//                     counted as sleep); less reliance on just those weekdays;
//        • reduced  – it happens often on any day; less reliance every day;
//   4. REVIEW a reduced device every 7 days over a rolling 35-day window and
//      restore full reliance once it behaves (with some hysteresis).
//
// The result only changes weights in the ADJUSTED consensus. The unbiased view
// (your configured weights, unchanged) is always computed and shown first.
// Decisions are causal: a day is only adjusted by what was known before it, so
// new data never rewrites the adjusted history.
//
// "Flagged" (on calibrated values, so steady offsets never count):
//   • 3+ devices: the device is the odd one out (see fusion.findOutlier);
//   • 2 devices:  the pair disagrees by more than 2× tolerance AND one device
//                 broke from its own recent level (7-day median) by more than
//                 tolerance and by at least twice as much as the other. If that
//                 can't be decided, the day is counted for neither.

import { METRICS, METRIC_IDS, SOURCES, sourceName } from './model.js';
import { STATUS } from './fusion.js';
import { addDays, fromKey, isNum, median } from './util.js';

export const PROBATION = {
  lookbackDays: 28,
  watchDays: 7,
  maxWatchDays: 14,
  minJudged: 4,        // comparable days needed in the watch window
  reduceRate: 0.25,    // share of comparable days flagged → reduce every day
  keepRate: 0.15,      // on review, stay reduced while at least this
  dayRate: 0.5,        // a weekday is a pattern if ≥50% of its days are flagged,
  dayMin: 3,           // at least 3 of them,
  dayP: 0.001,         // too many to be chance (binomial test vs the other days),
  maxPatternDays: 3,
  minFactor: 0.2,      // never below 20% of the configured weight
  slope: 1.5,          // factor = 1 − 1.5 × flagged share
  reviewEvery: 7,
  reviewDays: 35,
};

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dow = (k) => fromKey(k).getDay();
// P(X ≥ k) for X ~ Binomial(n, p)
export function binomTail(k, n, p) {
  let tail = 0;
  for (let i = k; i <= n; i++) {
    let c = 1;
    for (let j = 0; j < i; j++) c = (c * (n - j)) / (j + 1);
    tail += c * p ** i * (1 - p) ** (n - i);
  }
  return tail;
}

const factorFor = (rate, P) => Math.max(P.minFactor, Math.round((1 - P.slope * rate) * 100) / 100);

export function sensorOf(source, metric) {
  return SOURCES[source]?.sensors?.find((s) => s.metrics.includes(metric))?.label ?? null;
}

// Per source, per date: { flagged: bool, how: 'outlier' | 'jump' | null }.
// Days with fewer than 2 devices, or still in progress, are not judged.
export function dailyFlags(consensus, metric, P = PROBATION) {
  const out = {};
  const dates = consensus.dates;
  for (const d of dates) {
    const f = consensus.days[d]?.[metric];
    if (!f || f.status === STATUS.SINGLE || f.status === STATUS.PARTIAL) continue;
    const srcs = Object.keys(f.sources);
    if (srcs.length < 2) continue;
    for (const s of srcs) (out[s] ??= {})[d] = { flagged: false, how: null };
    if (srcs.length >= 3) {
      if (f.outlier) out[f.outlier][d] = { flagged: true, how: 'outlier' };
      continue;
    }
    if (!isNum(f.calSpread) || f.calSpread <= 2 * f.tol) continue;
    const jump = {};
    for (const s of srcs) {
      const prior = [];
      for (let i = 1; i <= 7; i++) {
        const v = consensus.days[addDays(d, -i)]?.[metric]?.calibrated?.[s];
        if (isNum(v)) prior.push(v);
      }
      jump[s] = prior.length >= 3 ? Math.abs(f.calibrated[s] - median(prior)) : null;
    }
    const [a, b] = srcs;
    if (!isNum(jump[a]) || !isNum(jump[b])) continue;
    const [hi, lo] = jump[a] >= jump[b] ? [a, b] : [b, a];
    if (jump[hi] > f.tol && jump[hi] >= 2 * jump[lo]) out[hi][d] = { flagged: true, how: 'jump' };
  }
  return out;
}

function tally(flags, from, to) {
  const byDay = WEEKDAYS.map(() => ({ judged: 0, flagged: 0 }));
  let judged = 0, flagged = 0;
  const days = [];
  for (const [d, x] of Object.entries(flags)) {
    if (d < from || d > to) continue;
    judged++;
    byDay[dow(d)].judged++;
    if (x.flagged) { flagged++; byDay[dow(d)].flagged++; days.push(d); }
  }
  return { from, to, judged, flagged, rate: judged ? flagged / judged : 0, byDay, days: days.sort() };
}

function merge(a, b) {
  return {
    from: a.from, to: b.to,
    judged: a.judged + b.judged, flagged: a.flagged + b.flagged,
    rate: a.judged + b.judged ? (a.flagged + b.flagged) / (a.judged + b.judged) : 0,
    byDay: a.byDay.map((x, i) => ({ judged: x.judged + b.byDay[i].judged, flagged: x.flagged + b.byDay[i].flagged })),
    days: [...a.days, ...b.days],
  };
}

// Verdict from a tally. `reduceAt` is lowered on review (hysteresis).
// A weekday counts as a pattern when it is flagged on ≥50% of its days, at least
// 3 times, and more often than chance given the device's rate on the other days
// (one-sided binomial test). The other days are reduced too if they are flagged
// often enough on their own.
export function decide(t, P = PROBATION, reduceAt = P.reduceRate) {
  const rest = (days) => t.byDay.filter((_, i) => !days.includes(i)).reduce((s, x) => ({ judged: s.judged + x.judged, flagged: s.flagged + x.flagged }), { judged: 0, flagged: 0 });
  const rateOf = (x) => (x.judged ? x.flagged / x.judged : 0);
  const candidates = t.byDay.map((x, i) => [x, i]).filter(([x]) => x.flagged >= P.dayMin && rateOf(x) >= P.dayRate).map(([, i]) => i);
  const base = Math.max(0.05, rateOf(rest(candidates)));
  const patternDays = candidates.filter((i) => binomTail(t.byDay[i].flagged, t.byDay[i].judged, base) < P.dayP);
  const otherRate = rateOf(rest(patternDays));
  const otherFactor = otherRate >= reduceAt ? factorFor(otherRate, P) : 1;
  if (patternDays.length && patternDays.length <= P.maxPatternDays) {
    const byDay = Object.fromEntries(WEEKDAYS.map((_, i) => [i, patternDays.includes(i) ? factorFor(rateOf(t.byDay[i]), P) : otherFactor]));
    return { verdict: 'pattern', weekdays: patternDays, byDay, factor: otherFactor, rate: t.rate, otherRate };
  }
  if (t.rate >= reduceAt) return { verdict: 'reduced', weekdays: [], byDay: {}, factor: factorFor(t.rate, P), rate: t.rate };
  return { verdict: 'cleared', weekdays: [], byDay: {}, factor: 1, rate: t.rate };
}

const factorOn = (st, d) => (st.mode === 'reduced' ? st.factor : st.mode === 'pattern' ? st.byDay[dow(d)] ?? 1 : 1);

// Run probation for one device + metric over all dates (oldest first).
export function probationFor(source, metric, flags, dates, P = PROBATION) {
  const factors = {};
  const modes = {};
  const episodes = [];
  let st = { mode: 'ok' };
  let ep = null;

  for (const d of dates) {
    factors[d] = factorOn(st, d);
    modes[d] = st.mode;
    const fl = flags[d];

    if (st.mode === 'ok') {
      if (fl?.flagged) {
        ep = { start: d, trigger: fl.how, lookback: tally(flags, addDays(d, -P.lookbackDays), addDays(d, -1)), watchEnd: addDays(d, P.watchDays - 1), verdict: null };
        episodes.push(ep);
        st = { mode: 'probation' };
      }
      continue;
    }

    if (st.mode === 'probation') {
      if (d < ep.watchEnd) continue;
      ep.watch = tally(flags, ep.start, d);
      if (ep.watch.judged < P.minJudged && d < addDays(ep.start, P.maxWatchDays - 1)) { ep.watchEnd = addDays(d, 1); continue; }
      ep.decidedOn = d;
      if (ep.watch.judged < P.minJudged) { Object.assign(ep, { verdict: 'inconclusive', weekdays: [], byDay: {}, factor: 1 }); st = { mode: 'ok' }; continue; }
      Object.assign(ep, decide(merge(ep.lookback, ep.watch), P));
      st = ep.verdict === 'cleared' ? { mode: 'ok' } : { mode: ep.verdict, factor: ep.factor, byDay: ep.byDay, weekdays: ep.weekdays, nextReview: addDays(d, P.reviewEvery) };
      continue;
    }

    // reduced or pattern: periodic review on a rolling window
    if (d >= st.nextReview) {
      const t = tally(flags, addDays(d, -(P.reviewDays - 1)), d);
      const r = decide(t, P, P.keepRate);
      ep.reviews = [...(ep.reviews ?? []), { date: d, ...r, tally: t }];
      if (r.verdict === 'cleared') { ep.restoredOn = d; st = { mode: 'ok' }; }
      else st = { mode: r.verdict, factor: r.factor, byDay: r.byDay, weekdays: r.weekdays, nextReview: addDays(d, P.reviewEvery) };
    }
  }

  // State after the last day (applies to the next day onwards).
  const last = dates.at(-1);
  const current = { mode: st.mode, since: ep?.start ?? null };
  if (st.mode === 'probation' && last) {
    const seen = tally(flags, ep.start, last);
    Object.assign(current, { watchDay: Math.min(P.maxWatchDays, Math.round((fromKey(last) - fromKey(ep.start)) / 864e5) + 1), watchDays: P.watchDays, seen });
  }
  if (st.mode === 'reduced' || st.mode === 'pattern') Object.assign(current, { factor: st.factor, byDay: st.byDay, weekdays: st.weekdays });

  return { source, metric, sensor: sensorOf(source, metric), flags, factors, modes, episodes, current };
}

// All devices × metrics. Returns the records plus factor(source, metric, date).
export function runProbation(consensus, P = PROBATION) {
  const records = {};
  const dates = [...consensus.dates].sort();
  for (const m of METRIC_IDS) {
    const flags = dailyFlags(consensus, m, P);
    for (const [s, f] of Object.entries(flags)) {
      if (!Object.values(f).some((x) => x.flagged)) continue;
      records[`${s}:${m}`] = probationFor(s, m, f, dates, P);
    }
  }
  const factor = (s, m, d) => records[`${s}:${m}`]?.factors[d] ?? 1;
  const adjusts = Object.values(records).some((r) => Object.values(r.factors).some((x) => x < 1) || r.current.mode === 'reduced' || r.current.mode === 'pattern');
  return { records, factor, adjusts };
}

// The evidence behind the latest decision (or gathered so far, while watching).
export function evidence(r) {
  const ep = r.episodes.at(-1);
  if (!ep) return null;
  const rv = ep.reviews?.at(-1);
  if (rv) return { label: `rolling ${PROBATION.reviewDays}-day review on ${rv.date}`, ...rv.tally };
  if (ep.watch) return { label: `${PROBATION.lookbackDays}-day look-back + watch week`, ...merge(ep.lookback, ep.watch) };
  if (r.current.seen) return { label: `${PROBATION.lookbackDays}-day look-back + watch so far`, ...merge(ep.lookback, r.current.seen) };
  return { label: `${PROBATION.lookbackDays}-day look-back`, ...ep.lookback };
}

// Records relevant on a date: probation or reduced reliance in force after that
// day, plus any verdict reached in the last `recentDays`.
export function activeOn(probation, date, recentDays = 14) {
  const out = [];
  for (const r of Object.values(probation.records)) {
    const mode = modeAfter(r, date);
    const episode = r.episodes.filter((e) => e.start <= date).at(-1);
    const recent = episode?.decidedOn && episode.decidedOn <= date && episode.decidedOn >= addDays(date, -recentDays);
    if (mode !== 'ok' || recent) out.push({ ...r, mode, episode });
  }
  return out.sort((a, b) => rank(b.mode) - rank(a.mode) || a.metric.localeCompare(b.metric));
}

// Mode in force on the day after `date`.
export function modeAfter(r, date) {
  const next = Object.keys(r.modes).find((d) => d > date);
  return next ? r.modes[next] : r.current.mode;
}
const rank = (m) => ({ reduced: 3, pattern: 3, probation: 2, ok: 0 })[m] ?? 0;

export function describe(r, fmtDate = (d) => d, P = PROBATION) {
  const meta = METRICS[r.metric];
  const name = sourceName(r.source);
  const ep = r.episodes.at(-1);
  const days = (ws) => ws.map((i) => WEEKDAYS[i]).join(', ');
  if (r.current.mode === 'probation') {
    const lb = ep.lookback;
    return `${name} ${meta.label.toLowerCase()}: on probation since ${fmtDate(ep.start)} (day ${r.current.watchDay} of ${P.watchDays}). ${ep.trigger === 'jump' ? 'It broke away from its own recent level while the other device held steady.' : 'It disagreed with the other two devices.'} Looking back ${P.lookbackDays} days: ${lb.flagged} similar day${lb.flagged === 1 ? '' : 's'} out of ${lb.judged}. No change to its weight until the week is up.`;
  }
  if (r.current.mode === 'pattern') {
    const wd = r.current.weekdays.map((i) => `${WEEKDAYS[i]} ×${r.current.byDay[i].toFixed(2)}`).join(', ');
    return `${name} ${meta.label.toLowerCase()}: out of agreement mainly on ${days(r.current.weekdays)}. The adjusted view relies on it less on those days (weight ${wd})${r.current.factor < 1 ? ` and somewhat less on other days (×${r.current.factor.toFixed(2)})` : ''}.`;
  }
  if (r.current.mode === 'reduced') {
    return `${name} ${meta.label.toLowerCase()}: out of agreement on ${Math.round((ep.reviews?.at(-1)?.tally.rate ?? ep.rate) * 100)}% of comparable days. The adjusted view relies on it less (weight ×${r.current.factor.toFixed(2)}).`;
  }
  if (ep?.restoredOn) return `${name} ${meta.label.toLowerCase()}: back in agreement; full reliance restored on ${fmtDate(ep.restoredOn)}.`;
  if (ep?.verdict === 'inconclusive') return `${name} ${meta.label.toLowerCase()}: probation ended without enough comparable days to judge; no change.`;
  return `${name} ${meta.label.toLowerCase()}: probation cleared on ${fmtDate(ep.decidedOn)}. It was a one-off (${ep.lookback.flagged + ep.watch.flagged} of ${ep.lookback.judged + ep.watch.judged} days); no change.`;
}
