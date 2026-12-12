// Device & software health: firmware currency, battery, sync freshness and a
// per-sensor self-check inferred from the data each sensor produces.

import { METRICS, SOURCES } from './model.js';
import { compareVersions, dayRange, fromKey, isNum, toKey } from './util.js';

export const HEALTH = { OK: 'ok', WARN: 'warning', BAD: 'critical', UNKNOWN: 'unknown', NA: 'na' };

export function firmwareStatus(current, latest) {
  if (!current) return { status: HEALTH.UNKNOWN, text: 'Firmware version not reported yet' };
  if (!latest) return { status: HEALTH.UNKNOWN, text: `Running ${current}. Latest version unknown — set it from the vendor's release notes.` };
  const c = compareVersions(current, latest);
  if (c === null) return { status: HEALTH.UNKNOWN, text: `Running ${current}; cannot compare with ${latest}` };
  if (c >= 0) return { status: HEALTH.OK, text: `Up to date (${current})` };
  return { status: HEALTH.WARN, text: `Update available: ${current} → ${latest}` };
}

export function batteryStatus(level, at = null, now = Date.now()) {
  if (!isNum(level)) return { status: HEALTH.UNKNOWN, text: 'Battery level not reported' };
  const ageH = at ? (now - new Date(at).getTime()) / 3.6e6 : null;
  if (ageH != null && ageH > 24) return { status: HEALTH.UNKNOWN, text: `${Math.round(level)}% when last seen ${Math.round(ageH / 24)} day(s) ago — may be lower now` };
  if (level < 15) return { status: HEALTH.BAD, text: `${Math.round(level)}% — charge now` };
  if (level < 30) return { status: HEALTH.WARN, text: `${Math.round(level)}% — charge soon` };
  return { status: HEALTH.OK, text: `${Math.round(level)}%` };
}

// Freshness: prefer the time the DEVICE last synced, if the vendor reports it;
// otherwise fall back to the newest day that has data. A device that "synced"
// recently but has sent no new days is flagged too (not worn, or a sensor issue).
export function syncStatus(lastSync, now = Date.now(), latestDay = null) {
  const today = toKey(new Date(now));
  const dataAge = latestDay ? Math.round((fromKey(today) - fromKey(latestDay)) / 864e5) : null;
  const dayText = dataAge == null ? null : dataAge <= 0 ? 'today' : dataAge === 1 ? 'yesterday' : `${dataAge} days ago`;
  if (!lastSync) {
    if (dataAge == null) return { status: HEALTH.UNKNOWN, text: 'No data yet' };
    const status = dataAge <= 1 ? HEALTH.OK : dataAge <= 3 ? HEALTH.WARN : HEALTH.BAD;
    return { status, text: `Newest data: ${dayText} (device sync time not reported)`, hours: dataAge * 24 };
  }
  const h = (now - new Date(lastSync).getTime()) / 3.6e6;
  const ago = h < 1 ? `${Math.max(1, Math.round(h * 60))} min ago` : h < 48 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`;
  if (h <= 24 && dataAge != null && dataAge > 2) return { status: HEALTH.WARN, text: `Synced ${ago}, but no new data since ${dayText}`, hours: h };
  if (h <= 24) return { status: HEALTH.OK, text: `Synced ${ago}`, hours: h };
  if (h <= 72) return { status: HEALTH.WARN, text: `Synced ${ago}`, hours: h };
  return { status: HEALTH.BAD, text: `Last synced ${ago}`, hours: h };
}

// Check one sensor through the metrics it produces over the last `window` days.
export function sensorCheck(ds, sensor, date, window = 7) {
  const dates = dayRange(date, window);
  const issues = [];
  const tag = (m) => (sensor.metrics.length > 1 ? `${METRICS[m].short}: ` : '');
  let anyData = false;
  let recent = false;
  for (const m of sensor.metrics) {
    const vals = dates.map((d) => ds.days?.[d]?.[m]);
    const present = vals.filter(isNum);
    if (!present.length) continue;
    anyData = true;
    if (dates.slice(-3).some((d) => isNum(ds.days?.[d]?.[m]))) recent = true;
    const [lo, hi] = METRICS[m].range;
    const bad = present.filter((v) => v < lo || v > hi);
    if (bad.length) issues.push({ status: HEALTH.BAD, text: `${tag(m)}${bad.length} implausible reading(s)` });
    // Stuck sensor: identical consecutive daily readings, looked for over 21 days.
    // Integer-valued metrics (SpO₂, RHR) repeat by chance, so 5 in a row is not
    // enough (≈8% false alarms per week): 10 in a row is a "check" (≈0.5%), 14 a "fault" (≈0.1%).
    const longVals = dayRange(date, 21).map((d) => ds.days?.[d]?.[m]).filter(isNum);
    let run = 1;
    for (let i = longVals.length - 1; i > 0 && longVals[i] === longVals[i - 1]; i--) run++;
    if (run >= 14) issues.push({ status: HEALTH.BAD, text: `${tag(m)}stuck at ${longVals.at(-1)} for the last ${run} readings (flat-lined)` });
    else if (run >= 10) issues.push({ status: HEALTH.WARN, text: `${tag(m)}unchanged at ${longVals.at(-1)} for ${run} readings in a row — check the sensor is enabled` });
    const missing = window - present.length;
    if (missing >= Math.ceil(window / 2) && present.length) issues.push({ status: HEALTH.WARN, text: `${tag(m)}missing on ${missing} of ${window} days` });
  }
  if (!anyData) {
    return sensor.optional
      ? { status: HEALTH.NA, text: sensor.note || 'Not reported by this device' }
      : { status: HEALTH.WARN, text: `No data in the last ${window} days` };
  }
  if (!recent) issues.push({ status: HEALTH.WARN, text: 'No readings in the last 3 days' });
  if (!issues.length) return { status: HEALTH.OK, text: 'Working as expected' };
  const worst = issues.some((i) => i.status === HEALTH.BAD) ? HEALTH.BAD : HEALTH.WARN;
  return { status: worst, text: issues.map((i) => i.text).join('; ') };
}

export function deviceHealth(source, ds, date, latestFirmware, now = Date.now()) {
  const profile = SOURCES[source];
  const dev = ds?.device || {};
  const sensors = profile.sensors.map((s) => ({ ...s, check: ds ? sensorCheck(ds, s, date) : { status: HEALTH.UNKNOWN, text: 'Not connected' } }));
  const firmware = firmwareStatus(dev.firmware, latestFirmware);
  const battery = batteryStatus(dev.battery, dev.batteryAt, now);
  const latestDay = ds ? Object.keys(ds.days).filter((k) => Object.keys(ds.days[k]).length && k <= toKey(new Date(now))).sort().at(-1) : null;
  const sync = syncStatus(dev.lastSync, now, latestDay);
  const all = [firmware.status, battery.status, sync.status, ...sensors.map((s) => s.check.status)];
  const overall = all.includes(HEALTH.BAD) ? HEALTH.BAD : all.includes(HEALTH.WARN) ? HEALTH.WARN : ds ? HEALTH.OK : HEALTH.UNKNOWN;
  return { source, profile, device: dev, firmware, battery, sync, sensors, overall, connected: !!ds };
}
