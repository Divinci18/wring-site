// Garmin watch files, read straight off the watch over USB: no Garmin Connect,
// no account, no internet. Connect the watch to a computer (or an Android phone
// with a USB-C cable) and choose its GARMIN folder, or the .fit files inside
// Monitor, Sleep, Metrics and HRVStatus.
//
// Each file is decoded with fit.js; this module turns the messages Wring uses
// into daily values for the Garmin device. Message and field numbers are from
// Garmin's FIT SDK profile:
//   0   file_id              1 manufacturer (1 = Garmin), 2 product, 3 serial
//   23  device_info          0 device_index (0 = this watch), 5 software_version (/100), 32 battery_level (%)
//   103 monitoring_info      0 local_timestamp, 253 timestamp → the watch's UTC offset
//   55  monitoring           3 cycles (steps for walking 1 / running 6), 5 activity_type,
//                            19 active_calories (kcal), 24 activity type in bits 0–4,
//                            26 timestamp_16, 29 duration_min (1440 = the day's totals)
//   211 monitoring_hr_data   1 current_day_resting_heart_rate (bpm)
//   227 stress_level         0 stress_level_value (0–100; negative = not measured), 1 stress_level_time
//   297 respiration_rate     0 breaths/min (/100)
//   269 spo2_data            0 reading_spo2 (%)
//   370 hrv_status_summary   1 last_night_average (ms RMSSD, /128)
//   371 hrv_value            0 value (ms, /128), 5-minute values overnight
//   275 sleep_level          0 level (1 awake, 2 light, 3 deep, 4 REM) from this timestamp on
//   398 skin_temp_overnight  1 average_deviation (°C)

import { decodeFit, isFit, FIT_EPOCH } from './fit.js';
import { emptyDataset, sanitizeDataset } from '../core/model.js';
import { sleepByNight } from './applehealth.js';
import { isNum, mean } from '../core/util.js';

const STEP_TYPES = new Set([1, 6]); // running, walking
const SLEEP = { 1: 'awake', 2: 'core', 3: 'deep', 4: 'rem' };

const dayOf = (wallMin) => new Date(wallMin * 60000).toISOString().slice(0, 10);
const nightOf = (wallMin) => dayOf(wallMin + 6 * 60);

export { isFit };

/**
 * files: [{ name, bytes: Uint8Array }]
 * options: { tzOffsetMin } fallback UTC offset in minutes when no file states one
 *   (defaults to this computer's, which is right when it is in the watch's time zone)
 * returns { dataset, report: { files, read, skipped, days }, warnings }
 */
export function parseGarminFit(files, { tzOffsetMin } = {}) {
  const warnings = [];
  const decoded = [];
  let skipped = 0;
  for (const f of files) {
    try {
      const { messages, warnings: w } = decodeFit(f.bytes);
      decoded.push({ name: f.name, messages });
      for (const x of w) warnings.push(`${f.name}: ${x}`);
    } catch (e) {
      skipped++;
      warnings.push(`${f.name}: ${e.message}`);
    }
  }

  // The watch's UTC offset, from any monitoring_info message (local − UTC).
  let offsetSec = null;
  for (const { messages } of decoded) {
    for (const m of messages) {
      if (m.num === 103 && isNum(m.fields[0]) && isNum(m.fields[253])) { offsetSec = m.fields[0] - m.fields[253]; break; }
    }
    if (offsetSec != null) break;
  }
  if (offsetSec == null || Math.abs(offsetSec) > 14 * 3600) offsetSec = (tzOffsetMin ?? -new Date().getTimezoneOffset()) * 60;
  const wall = (unixSec) => unixSec / 60 + offsetSec / 60; // local wall-clock minutes
  const localDay = (unixSec) => dayOf(wall(unixSec));

  const daySummary = {}; // day → { steps: {type: n}, kcal: {type: n} } from the day's totals
  const dayMax = {};     // day → same, from the running counts (today, or a file without totals)
  const rhr = {}, stress = {}, hrvSummary = {}, hrvValues = {}, resp = {}, spo2 = {}, temp = {};
  const sleep = [];
  let firmware = null, battery = null, batteryAt = null, serial = null, garmin = false, lastTime = null;

  const push = (obj, key, v) => (obj[key] ??= []).push(v);
  const night = (unixSec) => { const w = wall(unixSec); const h = new Date(w * 60000).getUTCHours(); return h >= 20 || h < 10 ? nightOf(w) : null; };

  for (const { messages } of decoded) {
    let last = null; // last full timestamp in this file, FIT seconds
    let sleepLevels = [];
    for (const m of messages) {
      const f = m.fields;
      if (isNum(f[253]) && m.num !== 55) last = f[253];
      switch (m.num) {
        case 0:
          if (f[1] === 1) garmin = true;
          if (f[3]) serial = String(f[3]);
          break;
        case 23:
          if ((f[0] ?? 0) === 0) {
            if (isNum(f[5])) firmware = (f[5] / 100).toFixed(2);
            if (isNum(f[32]) && isNum(m.time) && (!batteryAt || m.time * 1000 > Date.parse(batteryAt))) { battery = f[32]; batteryAt = new Date(m.time * 1000).toISOString(); }
          }
          break;
        case 55: {
          let t = f[253];
          if (isNum(t)) last = t;
          else if (isNum(f[26]) && last != null) t = last + ((f[26] - (last & 0xffff)) & 0xffff);
          if (!isNum(t)) break;
          const unix = t + FIT_EPOCH;
          lastTime = Math.max(lastTime ?? 0, unix);
          const type = isNum(f[5]) ? f[5] : isNum(f[24]) ? f[24] & 0x1f : null;
          if (type == null) break;
          if (f[29] === 1440) {
            // the day's totals, stamped at the end of the day
            const row = (daySummary[localDay(unix - 1)] ??= { steps: {}, kcal: {} });
            if (STEP_TYPES.has(type) && isNum(f[3])) row.steps[type] = f[3];
            if (isNum(f[19])) row.kcal[type] = f[19];
          } else {
            const row = (dayMax[localDay(unix)] ??= { steps: {}, kcal: {} });
            if (STEP_TYPES.has(type) && isNum(f[3])) row.steps[type] = Math.max(row.steps[type] ?? 0, f[3]);
            if (isNum(f[19])) row.kcal[type] = Math.max(row.kcal[type] ?? 0, f[19]);
          }
          break;
        }
        case 211:
          if (isNum(f[1]) && isNum(m.time) && f[1] > 25 && f[1] < 130) rhr[localDay(m.time)] = f[1];
          break;
        case 227: {
          const t = isNum(f[1]) ? f[1] + FIT_EPOCH : m.time;
          if (isNum(f[0]) && f[0] >= 0 && f[0] <= 100 && isNum(t)) push(stress, localDay(t), f[0]);
          break;
        }
        case 297:
          if (isNum(f[0]) && f[0] > 0 && isNum(m.time)) { const n = night(m.time); if (n) push(resp, n, f[0] / 100); }
          break;
        case 269:
          if (isNum(f[0]) && f[0] >= 70 && f[0] <= 100 && isNum(m.time)) { const n = night(m.time); if (n) push(spo2, n, f[0]); }
          break;
        case 370:
          if (isNum(f[1]) && isNum(m.time)) hrvSummary[localDay(m.time)] = f[1] / 128;
          break;
        case 371:
          if (isNum(f[0]) && isNum(m.time)) { const n = night(m.time); if (n) push(hrvValues, n, f[0] / 128); }
          break;
        case 275:
          if (isNum(f[0]) && isNum(m.time)) sleepLevels.push([m.time, f[0]]);
          break;
        case 398:
          if (isNum(f[1]) && isNum(m.time)) temp[localDay(m.time)] = f[1];
          break;
      }
    }
    // each sleep level lasts until the next one; the last one closes a minute later
    sleepLevels.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < sleepLevels.length; i++) {
      const [t, level] = sleepLevels[i];
      const end = i + 1 < sleepLevels.length ? sleepLevels[i + 1][0] : t + 60;
      const stage = SLEEP[level];
      if (stage && end > t && end - t < 4 * 3600) sleep.push([wall(t), wall(end), stage]);
    }
  }

  const ds = emptyDataset('garmin');
  const day = (d) => (ds.days[d] ??= {});
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  for (const d of new Set([...Object.keys(daySummary), ...Object.keys(dayMax)])) {
    const src = daySummary[d] ?? dayMax[d];
    const steps = sum(src.steps), kcal = sum(src.kcal);
    if (steps > 0) day(d).steps = Math.round(steps);
    if (kcal > 0) day(d).active_kcal = Math.round(kcal);
  }
  for (const [d, v] of Object.entries(rhr)) day(d).rhr = v;
  for (const [d, vs] of Object.entries(stress)) if (vs.length >= 12) day(d).stress = Math.round(mean(vs));
  for (const [d, vs] of Object.entries(resp)) day(d).resp = Math.round(mean(vs) * 10) / 10;
  for (const [d, vs] of Object.entries(spo2)) day(d).spo2 = Math.round(mean(vs) * 10) / 10;
  for (const [d, vs] of Object.entries(hrvValues)) if (!(d in hrvSummary)) day(d).hrv = Math.round(mean(vs));
  for (const [d, v] of Object.entries(hrvSummary)) day(d).hrv = Math.round(v);
  for (const [d, v] of Object.entries(temp)) day(d).temp_dev = Math.round(v * 100) / 100;
  for (const [d, row] of Object.entries(sleepByNight(sleep))) Object.assign(day(d), row);

  if (decoded.length && !garmin) warnings.push('These FIT files don\'t say they come from a Garmin device; they were read as Garmin anyway.');
  ds.device = {
    ...ds.device,
    firmware,
    battery,
    batteryAt,
    lastSync: lastTime ? new Date(lastTime * 1000).toISOString() : null,
    fetchedAt: new Date().toISOString(),
    ...(serial ? { serial } : {}),
    extra: { via: 'Watch files (USB)', hrvMethod: 'RMSSD (Garmin)' },
  };
  const out = sanitizeDataset(ds);
  return { dataset: out, report: { files: files.length, read: decoded.length, skipped, days: Object.keys(out.days).length }, warnings };
}
