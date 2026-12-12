// Health Connect, read live inside the Wring Android app (Capacitor). The
// native side (android/…/HealthConnectPlugin.kt) asks for read permissions and
// hands back plain records; they go through the same collector as the Health
// Connect export file, so both routes give identical numbers.
//
// In a browser none of this exists: isNativeApp() is false and the Sources page
// shows the export-file route instead.

import { createCollector } from './healthconnect.js';

const plugin = () => globalThis.Capacitor?.Plugins?.HealthConnect ?? null;

export function isNativeApp() {
  try { return !!globalThis.Capacitor?.isNativePlatform?.() && !!plugin(); } catch { return false; }
}

// Names for the writing apps, in case Android doesn't tell us (package visibility).
const KNOWN_APPS = {
  'com.garmin.android.apps.connectmobile': 'Garmin Connect',
  'com.ouraring.oura': 'Oura',
  'com.whoop.android': 'WHOOP',
  'com.huami.watch.hmwatchmanager': 'Zepp',
  'com.huawei.health': 'Huawei Health',
  'com.fitbit.FitbitMobile': 'Fitbit',
  'com.ultrahuman.android': 'Ultrahuman',
  'com.sec.android.app.shealth': 'Samsung Health',
  'com.google.android.apps.fitness': 'Google Fit',
  'nodomain.freeyourgadget.gadgetbridge': 'Gadgetbridge',
};

export async function healthConnectStatus() {
  const p = plugin();
  if (!p) return 'unavailable';
  return (await p.availability()).status;
}

// Turns the native read result into a parsed export (see healthconnect.js).
export function collectNative(result) {
  const c = createCollector();
  const apps = result?.apps ?? {};
  for (const [metric, list] of Object.entries(result?.records ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const name = apps[r.app] && apps[r.app] !== r.app ? apps[r.app] : KNOWN_APPS[r.app] ?? r.app;
      c.add(metric, { ...r, appName: name });
    }
  }
  return c.result();
}

/**
 * Asks for permission (the first time), then reads the last `days` days.
 * Returns { parsed, metrics, history } or throws with a message for the person.
 */
export async function syncHealthConnect({ days = 90, since = null, silent = false } = {}) {
  const p = plugin();
  if (!p) throw new Error('Health Connect is only available in the Wring Android app.');
  const status = (await p.availability()).status;
  if (status === 'update_required') throw new Error('Health Connect needs an update. Update it from the Play Store, then try again.');
  if (status !== 'available') throw new Error('Health Connect isn\'t available on this phone. It needs Android 9 or later with Google Play services; Android 14 and later have it built in.');
  // the automatic sync never pops up a permission screen; it reads what is already allowed
  const perm = silent ? await p.granted() : await p.authorize();
  if (!perm.metrics?.length) throw new Error('Wring has no permission to read Health Connect yet. Allow it in Health Connect → App permissions → Wring.');
  let result;
  try {
    result = await p.read(since ? { days, since } : { days });
  } catch (e) {
    // older app builds stopped at the first record another app wrote with a zero or negative length
    if (/start ?time must be before end ?time/i.test(e?.message ?? '')) throw new Error('An app wrote a record to Health Connect that ends before it starts, and this version of Wring can\'t skip it. Update Wring and sync again.');
    throw e;
  }
  return { parsed: collectNative(result), metrics: perm.metrics, history: !!perm.history, skipped: skippedNote(result?.skipped) };
}

const METRIC_WORDS = { steps: 'steps', active_kcal: 'active energy', rhr: 'resting HR', hrv: 'HRV', spo2: 'SpO₂', resp: 'breathing rate', sleep: 'sleep', temp_dev: 'temperature' };

/**
 * One sentence about the stretches the native reader left out because an app
 * wrote a malformed record there, or '' if nothing was left out.
 * `list` is [{ metric, start, end, apps: [app names] }] (apps empty = every app).
 */
export function skippedNote(list) {
  if (!Array.isArray(list) || !list.length) return '';
  const hours = list.reduce((n, x) => n + Math.max(0, (Number(x.end) - Number(x.start)) / 3600000), 0);
  const metrics = [...new Set(list.map((x) => METRIC_WORDS[x.metric] ?? String(x.metric)))];
  const apps = [...new Set(list.flatMap((x) => (Array.isArray(x.apps) ? x.apps : [])).map(String))];
  const who = apps.length ? apps.slice(0, 3).join(', ') : 'an app';
  const span = hours >= 48 ? `${Math.round(hours / 24)} days` : `${Math.max(1, Math.round(hours))} hour${Math.round(hours) > 1 ? 's' : ''}`;
  return `Skipped ${span} of ${metrics.slice(0, 3).join(', ')} from ${who}: the records there end before they start, so Health Connect can't read them.`;
}

// ---- automatic sync --------------------------------------------------------
// After the first sync from Health Connect (where the person says which app is
// which device), Wring re-reads the recent days each time the app is opened or
// brought back. It starts at a local midnight a day before the last sync, so a
// day is never read half (merging replaces whole metrics per day).

export const AUTO_MIN_GAP_MS = 30 * 60 * 1000;
export const AUTO_MAX_DAYS = 30;

export function autoSyncWindow(lastMs, nowMs = Date.now()) {
  const floor = new Date(nowMs);
  floor.setHours(0, 0, 0, 0);
  floor.setDate(floor.getDate() - AUTO_MAX_DAYS);
  const start = new Date(Number.isFinite(lastMs) && lastMs > 0 ? Math.min(lastMs, nowMs) : 0);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - 1);
  const since = Math.max(start.getTime(), floor.getTime());
  return { since, days: Math.max(1, Math.ceil((nowMs - since) / 86400000)) };
}

export function autoSyncDue(auto, nowMs = Date.now()) {
  return !!auto?.on && !(Number.isFinite(auto.last) && nowMs - auto.last < AUTO_MIN_GAP_MS);
}

// ---- files shared to Wring from other apps ---------------------------------

/** Files shared into the app since the last call, as File objects. */
export async function takeSharedFiles() {
  const p = plugin();
  if (!p?.takeShared) return { files: [], failed: [] };
  const res = await p.takeShared();
  const files = [];
  const failed = [...(res?.failed ?? [])];
  for (const f of res?.files ?? []) {
    try {
      const url = globalThis.Capacitor?.convertFileSrc?.(f.path) ?? `/_capacitor_file_${f.path}`;
      const blob = await (await fetch(url)).blob();
      files.push(new File([blob], String(f.name || 'shared-file').slice(0, 200), { type: f.type || blob.type }));
    } catch {
      failed.push(f.name);
    }
  }
  return { files, failed };
}
