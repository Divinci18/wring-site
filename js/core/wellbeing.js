// Overall physiological wellbeing: six domains scored over the last 7 days
// against your own 28-day baseline, each with findings that cite their devices.
// This is an informational self-tracking (general wellness) summary. It does not
// screen for, diagnose or monitor any disease.

import { accessor } from './charge.js';
import { addDays, clamp, dayRange, isNum, mean, sd } from './util.js';

export const DOMAIN_WEIGHTS = { recovery: 0.25, sleep: 0.2, cardio: 0.2, activity: 0.15, stress: 0.1, illness: 0.1 };

export function wellbeingBand(s) {
  if (!isNum(s)) return { label: 'Not enough data', tone: 'none' };
  if (s >= 80) return { label: 'Thriving', tone: 'good' };
  if (s >= 65) return { label: 'Balanced', tone: 'good' };
  if (s >= 50) return { label: 'Strained', tone: 'warning' };
  return { label: 'Depleted', tone: 'serious' };
}

function sourcesUsed(ctx, dates, metrics) {
  const set = new Set();
  for (const d of dates) for (const m of metrics) (ctx.consensus.days[d]?.[m]?.used || []).forEach((s) => set.add(s));
  return [...set];
}

export function assessWellbeing(ctx, date, charges, settings = {}) {
  const get = accessor(ctx, 'fused');
  const last7 = dayRange(date, 7);
  const prev7 = dayRange(addDays(date, -7), 7);
  const base28 = dayRange(addDays(date, -7), 28);
  const avg = (dates, m) => mean(dates.map((d) => get(d, m)));
  const need = settings.sleepNeed ?? 480;
  const stepGoal = settings.stepGoal ?? 8000;
  const domains = [];

  // Recovery — the Charge trend
  const chargeOf = (d) => charges.find((c) => c.date === d)?.score;
  const c7 = mean(last7.map(chargeOf));
  const cPrev = mean(prev7.map(chargeOf));
  if (isNum(c7)) {
    const findings = [{ text: `Average Charge ${Math.round(c7)} this week` + (isNum(cPrev) ? ` (${c7 >= cPrev ? '+' : ''}${Math.round(c7 - cPrev)} vs last week).` : '.'), sources: sourcesUsed(ctx, last7, ['hrv', 'rhr', 'sleep_total']) }];
    domains.push({ id: 'recovery', label: 'Recovery', score: c7, findings });
  }

  // Sleep — duration and regularity
  const s7 = avg(last7, 'sleep_total');
  if (isNum(s7)) {
    const sd14 = sd(dayRange(date, 14).map((d) => get(d, 'sleep_total'))) ?? 30;
    const score = 0.7 * clamp((100 * s7) / need) + 0.3 * clamp(100 - (sd14 - 20) * 1.5);
    const srcs = sourcesUsed(ctx, last7, ['sleep_total']);
    const findings = [{ text: `Averaging ${Math.floor(s7 / 60)}h ${String(Math.round(s7 % 60)).padStart(2, '0')}m against a ${(need / 60).toFixed(1)}h need.`, sources: srcs }];
    if (sd14 > 45) findings.push({ text: `Sleep duration varies by ±${Math.round(sd14)} min night to night; a steadier schedule would help.`, sources: srcs });
    domains.push({ id: 'sleep', label: 'Sleep', score, findings });
  }

  // Heart rate & HRV — RHR and HRV vs baseline
  const r7 = avg(last7, 'rhr'), rB = avg(base28, 'rhr');
  const h7 = avg(last7, 'hrv'), hB = avg(base28, 'hrv');
  if ((isNum(r7) && isNum(rB)) || (isNum(h7) && isNum(hB))) {
    const dR = isNum(r7) && isNum(rB) ? r7 - rB : 0;
    const dH = isNum(h7) && isNum(hB) && hB > 0 ? h7 / hB - 1 : 0;
    const score = clamp(72 - 6 * dR + 100 * dH);
    const findings = [];
    if (isNum(r7) && isNum(rB)) findings.push({ text: `Resting HR ${r7.toFixed(0)} bpm, ${dR >= 0 ? '+' : ''}${dR.toFixed(1)} vs your baseline.`, sources: sourcesUsed(ctx, last7, ['rhr']) });
    if (isNum(h7) && isNum(hB)) findings.push({ text: `HRV ${h7.toFixed(0)} ms, ${dH >= 0 ? '+' : ''}${Math.round(dH * 100)}% vs your baseline.`, sources: sourcesUsed(ctx, last7, ['hrv']) });
    domains.push({ id: 'cardio', label: 'Heart rate & HRV', score, findings });
  }

  // Activity
  // a day still in progress (steps still accumulating) is left out
  const fullDays = last7.filter((d) => ctx.consensus.days[d]?.steps?.status !== 'partial');
  const st7 = avg(fullDays, 'steps');
  if (isNum(st7)) {
    const activeDays = fullDays.filter((d) => get(d, 'steps') >= 0.8 * stepGoal).length;
    const score = 0.7 * clamp((100 * st7) / stepGoal) + 0.3 * clamp((activeDays / fullDays.length) * 100);
    domains.push({ id: 'activity', label: 'Activity', score, findings: [{ text: `${Math.round(st7).toLocaleString()} steps/day; ${activeDays} of ${fullDays.length} complete days near your ${stepGoal.toLocaleString()} goal.`, sources: sourcesUsed(ctx, fullDays, ['steps']) }] });
  }

  // Stress
  const str7 = avg(last7, 'stress');
  if (isNum(str7)) {
    domains.push({ id: 'stress', label: 'Stress balance', score: clamp(100 - str7 * 1.1 + 5), findings: [{ text: `Average daytime stress ${Math.round(str7)}/100.`, sources: sourcesUsed(ctx, last7, ['stress']) }] });
  }

  // Strain watch: temp up, RHR up, HRV down. Worded as a wellness cue, never as a
  // disease alert (FDA general-wellness guidance, Jan 2026; SAHPRA — see docs/reviews).
  const flagged = [];
  for (const d of last7) {
    const t = get(d, 'temp_dev'), r = get(d, 'rhr'), h = get(d, 'hrv');
    const signs = [];
    if (isNum(t) && t >= 0.4) signs.push(`temp +${t.toFixed(2)} °C`);
    if (isNum(r) && isNum(rB) && r >= rB + 3) signs.push(`RHR +${(r - rB).toFixed(0)}`);
    if (isNum(h) && isNum(hB) && h <= hB * 0.85) signs.push(`HRV −${Math.round((1 - h / hB) * 100)}%`);
    if (signs.length >= 2) flagged.push({ date: d, signs });
  }
  if (isNum(get(date, 'temp_dev')) || isNum(r7) || isNum(h7)) {
    const findings = flagged.length
      ? flagged.map((f) => ({ text: `${f.date}: ${f.signs.join(', ')}. Several strain signals together often follow hard training, poor sleep, alcohol, travel or a cold coming on. Consider an easier day.`, sources: sourcesUsed(ctx, [f.date], ['temp_dev', 'rhr', 'hrv']), date: f.date }))
      : [{ text: 'No combined strain signals in the last 7 days.', sources: sourcesUsed(ctx, last7, ['temp_dev', 'rhr', 'hrv']) }];
    domains.push({ id: 'illness', label: 'Strain watch', score: clamp(100 - 30 * flagged.length), findings, flagged });
  }

  let s = 0, w = 0;
  for (const d of domains) {
    const wt = DOMAIN_WEIGHTS[d.id] ?? 0;
    s += d.score * wt;
    w += wt;
    d.band = wellbeingBand(d.score);
  }
  const overall = w ? s / w : null;
  return { date, overall, band: wellbeingBand(overall), domains, coverage: w };
}
