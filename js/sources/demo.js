// Synthetic demo data so the dashboard is explorable before any device is connected.
// One "true" physiology is simulated, then each device observes it with its own
// realistic bias and noise. A few faults are planted on purpose so the device
// health and discrepancy features have something to find:
//   • an illness-like episode 10–13 days ago (temp up, RHR up, HRV down)
//   • Garmin Pulse Ox flat-lines for the last 15 days
//   • Zepp hasn't synced for ~2 days and drops ~10% of days
//   • Oura battery is low
//   • for the last 6 weeks the Amazfit band counts weekend lie-ins as sleep
//     (+70 min on Saturday and Sunday mornings) — a weekday pattern for probation
// Everything produced here is flagged `demo: true` and labelled in the UI.

import { addDays, fromKey, gauss, rng, todayKey } from '../core/util.js';

export const DEMO_LATEST_FIRMWARE = { garmin: '17.05', zepp: '3.2.0.1', oura: null };

const r1 = (v) => Math.round(v);
const r2 = (v) => Math.round(v * 10) / 10;

// allDevices: also simulate the five later devices (Ultrahuman, WHOOP, Fitbit,
// Apple Watch, Huawei), for testing with eight devices. Not offered in the app.
export function generateDemo({ days = 120, end = todayKey(), seed = 7, allDevices = false } = {}) {
  const r = rng(seed);
  const n = (s) => gauss(r) * s;
  const truth = [];
  let prevKcal = 550;
  for (let i = 0; i < days; i++) {
    const date = addDays(end, -(days - 1 - i));
    const dow = fromKey(date).getDay();
    const daysAgo = days - 1 - i;
    const training = [1, 3, 6].includes(dow) && r() > 0.15;
    const ill = daysAgo >= 10 && daysAgo <= 13 ? 1 - Math.abs(daysAgo - 11.5) / 3 : 0;
    const weekend = dow === 0 || dow === 6;
    const fitnessDrift = (i / days) * 2; // slowly improving fitness
    const kcal = Math.max(120, 520 + (training ? 380 : 0) + n(140) - ill * 300);
    const loadHangover = Math.max(0, (prevKcal - 700) / 400);
    prevKcal = kcal;
    const sleep = Math.max(300, 445 + (weekend ? 30 : 0) + n(32) - ill * 20);
    truth.push({
      date,
      rhr: 54 - fitnessDrift * 0.6 + n(1.1) + loadHangover * 1.2 + ill * 6,
      hrv: Math.exp(Math.log(58 + fitnessDrift * 1.5) + n(0.1) - loadHangover * 0.06 - ill * 0.35),
      sleep_total: sleep,
      sleep_deep: sleep * (0.17 + n(0.025)),
      sleep_rem: sleep * (0.22 + n(0.03)),
      sleep_eff: Math.min(98, 88 + n(2.5) - ill * 6),
      steps: Math.max(1500, 8200 + (training ? 4200 : 0) + n(2300) - ill * 5000),
      active_kcal: kcal,
      spo2: Math.min(99.5, 96.4 + n(0.5) - ill * 1),
      resp: 14.1 + n(0.3) + ill * 1.6,
      temp_dev: n(0.1) + ill * 0.75,
      stress: Math.max(5, 27 + n(7) + ill * 18 + (weekend ? -6 : 3)),
    });
  }

  const now = Date.now();
  const make = (source, device) => ({ schema: 'wring/v1', source, demo: true, device, days: {}, vendor: {} });
  const garmin = make('garmin', { vendor: 'Garmin', model: 'Instinct 2S Solar', firmware: '17.05', battery: 81, batteryAt: new Date(now - 2 * 3.6e6).toISOString(), lastSync: new Date(now - 2 * 3.6e6).toISOString(), extra: { solarIntensityToday: 42 } });
  const zepp = make('zepp', { vendor: 'Amazfit', model: 'Amazfit Band 7', firmware: '3.1.2.4', battery: 64, batteryAt: new Date(now - 50 * 3.6e6).toISOString(), lastSync: new Date(now - 50 * 3.6e6).toISOString() });
  const oura = make('oura', { vendor: 'Oura', model: 'Oura Ring Gen3 Horizon', firmware: '2.10.4', battery: 23, batteryAt: new Date(now - 0.6 * 3.6e6).toISOString(), lastSync: new Date(now - 0.6 * 3.6e6).toISOString() });

  truth.forEach((t, i) => {
    const daysAgo = days - 1 - i;
    garmin.days[t.date] = {
      rhr: r1(t.rhr + 1.5 + n(0.9)),
      sleep_total: r1(t.sleep_total + 18 + n(14)),
      sleep_deep: r1(t.sleep_deep * 1.15 + n(9)),
      sleep_rem: r1(t.sleep_rem * 0.9 + n(9)),
      steps: r1(t.steps * (1 + n(0.035))),
      active_kcal: r1(t.active_kcal * (1.08 + n(0.05))),
      spo2: daysAgo < 15 ? 95 : r2(t.spo2 - 0.8 + n(0.7)),
      resp: r2(t.resp + 0.3 + n(0.35)),
      stress: r1(t.stress + n(4)),
    };
    garmin.vendor[t.date] = { body_battery: r1(Math.min(100, 40 + (t.hrv - 40) * 0.9 + (t.sleep_total - 380) / 5 + n(5))) };

    if (daysAgo >= 2 && r() > 0.1) {
      zepp.days[t.date] = {
        rhr: r1(t.rhr + 0.5 + n(1.8)),
        hrv: r1(t.hrv * 0.86 * (1 + n(0.09))),
        sleep_total: r1(t.sleep_total + 34 + n(24) + (daysAgo < 42 && [0, 6].includes(fromKey(t.date).getDay()) ? 70 : 0)),
        sleep_deep: r1(t.sleep_deep * 1.4 + n(14)),
        sleep_rem: r1(t.sleep_rem * 0.8 + n(12)),
        steps: r1(t.steps * (1.07 + n(0.055))),
        active_kcal: r1(t.active_kcal * (0.9 + n(0.08))),
        spo2: r2(Math.min(100, t.spo2 + n(1.1))),
        stress: r1(t.stress * 1.15 + 4 + n(7)),
      };
    }

    oura.days[t.date] = {
      rhr: r1(t.rhr - 3 + n(0.8)),
      hrv: r1(t.hrv * (1 + n(0.045))),
      sleep_total: r1(t.sleep_total + n(9)),
      sleep_deep: r1(t.sleep_deep + n(7)),
      sleep_rem: r1(t.sleep_rem + n(7)),
      sleep_eff: r1(t.sleep_eff + n(1)),
      steps: r1(t.steps * (0.88 + n(0.06))),
      active_kcal: r1(t.active_kcal * (0.85 + n(0.07))),
      spo2: r2(Math.min(100, t.spo2 + n(0.4))),
      resp: r2(t.resp + n(0.2)),
      temp_dev: Math.round((t.temp_dev + n(0.04)) * 100) / 100,
    };
    oura.vendor[t.date] = { readiness: r1(Math.max(30, Math.min(99, 78 + (t.hrv - 60) * 0.6 - (t.rhr - 52) * 2 - Math.abs(t.temp_dev) * 15 + n(4)))) };
  });

  if (!allDevices) return { garmin, zepp, oura };

  // Each later device observes the same truth with its own bias and noise.
  const extra = {
    ultrahuman: { vendor: 'Ultrahuman', model: 'Ultrahuman Ring AIR', rhr: -2.5, hrv: 0.97, sleep: 6, steps: 0.9, kcal: 0.88, eff: true, temp: true },
    whoop: { vendor: 'WHOOP', model: 'WHOOP 4.0', rhr: -1, hrv: 1.05, sleep: 12, steps: null, kcal: 1.1, eff: true, temp: true },
    fitbit: { vendor: 'Fitbit', model: 'Fitbit Charge 6', rhr: 1, hrv: 0.95, sleep: 20, steps: 1.04, kcal: 1.0 },
    applewatch: { vendor: 'Apple', model: 'Apple Watch Series 9', rhr: 2, hrv: 1.45, sleep: 15, steps: 1.02, kcal: 1.05 }, // SDNN reads higher
    huawei: { vendor: 'Huawei', model: 'Huawei Watch GT 4', rhr: 1.5, hrv: 0.9, sleep: 25, steps: 1.06, kcal: 0.95, stress: true },
  };
  const out = { garmin, zepp, oura };
  for (const [id, b] of Object.entries(extra)) {
    const ds = make(id, { vendor: b.vendor, model: b.model, firmware: '1.0.0', battery: 70, batteryAt: new Date(now - 3 * 3.6e6).toISOString(), lastSync: new Date(now - 3 * 3.6e6).toISOString() });
    for (const t of truth) {
      const row = {
        rhr: r1(t.rhr + b.rhr + n(1)),
        hrv: r1(t.hrv * b.hrv * (1 + n(0.06))),
        sleep_total: r1(t.sleep_total + b.sleep + n(15)),
        sleep_deep: r1(t.sleep_deep + n(9)),
        sleep_rem: r1(t.sleep_rem + n(9)),
        active_kcal: r1(t.active_kcal * b.kcal * (1 + n(0.06))),
        spo2: r2(Math.min(100, t.spo2 + n(0.6))),
        resp: r2(t.resp + n(0.3)),
      };
      if (b.steps) row.steps = r1(t.steps * b.steps * (1 + n(0.05)));
      if (b.eff) row.sleep_eff = r1(t.sleep_eff + n(1.5));
      if (b.temp) row.temp_dev = Math.round((t.temp_dev + n(0.06)) * 100) / 100;
      if (b.stress) row.stress = r1(t.stress * 0.9 + n(6));
      ds.days[t.date] = row;
    }
    out[id] = ds;
  }
  return out;
}
