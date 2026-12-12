// Health Connect import (Android). Two ways in, one result:
//   • the export file: Health Connect settings → Data and access (or Backup and
//     restore) → Export data. It is a zip holding one SQLite database, the same
//     tables Health Connect keeps on the phone. Read here with js/sources/sqlite.js.
//   • the Wring Android app, which reads Health Connect through Google's SDK and
//     hands over the same kind of records (js/sources/hcnative.js).
//
// Each record keeps the app that wrote it (Garmin Connect, Oura, WHOOP, Zepp,
// Huawei Health, Fitbit, Ultrahuman, Gadgetbridge…), so the result has the same
// shape as a parsed Apple Health export: daily aggregates per writing app. The
// person then confirms which app is which device (the same step as Apple Health),
// and applehealth.js's buildDatasets turns it into Wring datasets.
//
// Units, from Health Connect's storage (AOSP packages/modules/HealthFitness):
//   times are epoch milliseconds, zone offsets seconds, energy calories (not
//   kcal), SpO₂ a percentage, HRV RMSSD in milliseconds, skin temperature
//   deltas °C. Sleep stage types: 1 awake, 2 sleeping, 3 out of bed, 4 light,
//   5 deep, 6 REM, 7 awake in bed (0 unknown).

import { SQLiteReader, isSQLite } from './sqlite.js';
import { listEntries, entryStream } from './zip.js';
import { isNum } from '../core/util.js';

export const HC_VIA = 'Health Connect';

const STAGE = { 1: 'awake', 2: 'asleep', 4: 'core', 5: 'deep', 6: 'rem', 7: 'awake' };
const NIGHT = new Set(['hrv', 'spo2', 'resp', 'temp_dev']);
// Health Connect device types; anything but a phone (2) is a better description of the wearable.
const PHONE = 2;

const dayOf = (wallMin) => new Date(wallMin * 60000).toISOString().slice(0, 10);
const nightOf = (wallMin) => dayOf(wallMin + 6 * 60);

// epoch ms + zone offset (s) → wall-clock minutes (as if UTC), the local date and hour
function wallTime(ms, offsetSec) {
  if (!isNum(ms)) return null;
  const wall = ms / 60000 + (isNum(offsetSec) ? offsetSec / 60 : 0);
  const d = new Date(wall * 60000);
  return { wall, day: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}

const deviceString = (dev) => {
  if (!dev) return null;
  const parts = [];
  const name = [dev.manufacturer, dev.model].filter(Boolean).join(' ') || null;
  if (name) parts.push(`name:${dev.model || name}`);
  if (dev.manufacturer) parts.push(`manufacturer:${dev.manufacturer}`);
  if (dev.model) parts.push(`model:${dev.model}`);
  return parts.length ? parts.join(', ') : null;
};

/**
 * Collects Health Connect records into the parsed-export shape that
 * applehealth.js's summarize() and buildDatasets() read.
 *   add(metric, { app, appName, device, start, end, offset, value, stage? })
 * metric: steps | active_kcal | rhr | hrv | spo2 | resp | temp_dev | sleep
 * For sleep: one call per session with value = [[startMs, endMs, stageType], …].
 */
export function createCollector({ via = HC_VIA } = {}) {
  const acc = new Map();
  let total = 0, latest = null;
  const source = (app, appName) => {
    const key = appName || app || 'Unknown app';
    if (!acc.has(key)) acc.set(key, { name: key, pkg: app ?? null, via, records: 0, metrics: {}, device: null, deviceRank: -1, version: null, lastWritten: null, sums: {}, lists: {}, sleep: [] });
    return acc.get(key);
  };
  return {
    add(metric, r) {
      const st = wallTime(r.start, r.offset);
      if (!st) return;
      const src = source(r.app, r.appName);
      total++;
      src.records++;
      src.metrics[metric] = (src.metrics[metric] ?? 0) + 1;
      if (r.device && (r.device.manufacturer || r.device.model)) {
        const rank = r.device.type === PHONE ? 0 : r.device.type ? 2 : 1;
        if (rank >= src.deviceRank) { src.device = deviceString(r.device); src.deviceRank = rank; }
      }
      if (isNum(r.modified)) {
        const iso = new Date(r.modified).toISOString();
        if (!src.lastWritten || iso > src.lastWritten) src.lastWritten = iso;
        if (!latest || iso > latest) latest = iso;
      }
      if (metric === 'sleep') {
        const en = wallTime(r.end, r.offset);
        if (!en || en.wall <= st.wall) return;
        const shift = (ms) => ms / 60000 + (isNum(r.offset) ? r.offset / 60 : 0);
        const stages = Array.isArray(r.value) ? r.value : [];
        let staged = false;
        for (const [s, e, type] of stages) {
          const stage = STAGE[type];
          if (!stage || !isNum(s) || !isNum(e) || e <= s) continue;
          src.sleep.push([shift(s), shift(e), stage]);
          staged = true;
        }
        // The session spans the time in bed; without stages, count it all as sleep.
        src.sleep.push([st.wall, en.wall, staged ? 'inbed' : 'asleep']);
        return;
      }
      const v = Number(r.value);
      if (!isNum(v)) return;
      if (metric === 'steps' || metric === 'active_kcal') {
        const row = (src.sums[st.day] ??= {});
        row[metric] = (row[metric] ?? 0) + v;
        return;
      }
      const night = NIGHT.has(metric) && (st.hour >= 20 || st.hour < 10);
      const key = NIGHT.has(metric) && night ? nightOf(st.wall) : st.day;
      const slot = ((src.lists[key] ??= {})[metric] ??= { night: [], day: [] });
      (night || !NIGHT.has(metric) ? slot.night : slot.day).push(v);
    },
    result() {
      const sources = [...acc.values()].map(({ deviceRank, ...s }) => s);
      return { kind: 'healthconnect', via, hrvMethod: 'RMSSD', exportDate: latest, totalRecords: total, sources };
    },
  };
}

// ---------------------------------------------------------------- the export database

const TABLES = {
  steps: { table: 'steps_record_table', value: 'count', interval: true },
  active_kcal: { table: 'active_calories_burned_record_table', value: 'energy', interval: true, scale: 1 / 1000 },
  rhr: { table: 'resting_heart_rate_record_table', value: 'beats_per_minute' },
  hrv: { table: 'heart_rate_variability_rmssd_record_table', value: 'heart_rate_variability_millis' },
  spo2: { table: 'oxygen_saturation_record_table', value: 'percentage' },
  resp: { table: 'respiratory_rate_record_table', value: 'rate' },
};

function lookup(db, table, cols) {
  const out = new Map();
  if (!db.hasTable(table)) return out;
  for (const row of db.rows(table)) out.set(row.row_id, cols(row));
  return out;
}

// Children (sleep stages, temperature deltas) grouped by their parent's row_id.
function children(db, table) {
  const out = new Map();
  const t = db.tables()[table];
  if (!t) return out;
  const key = t.columns.find((c) => /parent/i.test(c));
  if (!key) return out;
  for (const row of db.rows(table)) {
    const list = out.get(row[key]) ?? [];
    list.push(row);
    out.set(row[key], list);
  }
  return out;
}

export function looksLikeHealthConnect(db) {
  return db.hasTable('application_info_table') && (Object.values(TABLES).some((t) => db.hasTable(t.table)) || db.hasTable('sleep_session_record_table'));
}

export function parseHealthConnectDb(bytes, { onProgress } = {}) {
  const db = new SQLiteReader(bytes);
  if (!looksLikeHealthConnect(db)) throw new Error('This database is not a Health Connect export (no Health Connect record tables).');
  const apps = lookup(db, 'application_info_table', (r) => ({ app: r.package_name ?? null, appName: r.app_name ?? null }));
  const devices = lookup(db, 'device_info_table', (r) => ({ manufacturer: r.manufacturer ?? null, model: r.model ?? null, type: r.device_type ?? null }));
  const c = createCollector();
  const meta = (row) => ({ ...(apps.get(row.app_info_id) ?? {}), device: devices.get(row.device_info_id) ?? null, modified: row.last_modified_time });

  const steps = Object.entries(TABLES);
  let done = 0;
  const total = steps.length + 2;
  for (const [metric, t] of steps) {
    if (db.hasTable(t.table)) {
      for (const row of db.rows(t.table)) {
        let v = row[t.value];
        if (typeof v === 'bigint') v = Number(v);
        if (!isNum(v)) continue;
        if (t.scale) v *= t.scale;
        c.add(metric, { ...meta(row), start: t.interval ? row.start_time : row.time, end: row.end_time, offset: t.interval ? row.start_zone_offset : row.zone_offset, value: v });
      }
    }
    onProgress?.(++done / total);
  }

  if (db.hasTable('sleep_session_record_table')) {
    const stages = children(db, 'sleep_stages_table');
    for (const row of db.rows('sleep_session_record_table')) {
      const list = (stages.get(row.row_id) ?? []).map((s) => [s.stage_start_time, s.stage_end_time, s.stage_type]);
      c.add('sleep', { ...meta(row), start: row.start_time, end: row.end_time, offset: row.start_zone_offset, value: list });
    }
  }
  onProgress?.(++done / total);

  if (db.hasTable('skin_temperature_record_table')) {
    const deltas = children(db, 'skin_temperature_delta_table');
    for (const row of db.rows('skin_temperature_record_table')) {
      const vals = (deltas.get(row.row_id) ?? []).map((d) => d.delta).filter(isNum);
      if (!vals.length) continue;
      const v = vals.reduce((a, b) => a + b, 0) / vals.length;
      c.add('temp_dev', { ...meta(row), start: row.start_time, end: row.end_time, offset: row.start_zone_offset, value: v });
    }
  }
  onProgress?.(1);
  return c.result();
}

// The database inside an export zip: the largest entry that starts with SQLite's magic.
export async function findHealthConnectEntry(blob) {
  const entries = (await listEntries(blob)).filter((e) => !e.dir && !e.encrypted);
  const sorted = entries.sort((a, b) => b.size - a.size);
  for (const e of sorted.slice(0, 5)) {
    const head = await readHead(blob, e, 16);
    if (isSQLite(padTo100(head))) return e;
  }
  return null;
}

async function readHead(blob, entry, n) {
  const reader = (await entryStream(blob, entry)).getReader();
  const out = new Uint8Array(n);
  let have = 0;
  while (have < n) {
    const { value, done } = await reader.read();
    if (done) break;
    const take = Math.min(n - have, value.length);
    out.set(value.subarray(0, take), have);
    have += take;
  }
  reader.cancel().catch(() => {});
  return out.subarray(0, have);
}

// isSQLite wants 100 bytes; for a 16-byte peek, pad with zeros.
const padTo100 = (head) => { const b = new Uint8Array(100); b.set(head); return b; };

export async function isHealthConnectFile(file) {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  return isSQLite(padTo100(head));
}

// file: the export zip or the bare .db
export async function parseHealthConnectFile(file, { onProgress, entry } = {}) {
  let bytes;
  if (entry) {
    let n = 0;
    const stream = await entryStream(file, entry, { onProgress: onProgress && ((r, t) => onProgress((r / t) * 0.5)) });
    const chunks = [];
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      n += value.length;
    }
    bytes = new Uint8Array(n);
    let p = 0;
    for (const c of chunks) { bytes.set(c, p); p += c.length; }
  } else {
    bytes = new Uint8Array(await file.arrayBuffer());
  }
  return parseHealthConnectDb(bytes, { onProgress: onProgress && ((f) => onProgress(0.5 + f / 2)) });
}
