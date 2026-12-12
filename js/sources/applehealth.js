// Apple Health import. On an iPhone: Health → your picture → Export All Health
// Data → Save to Files, then choose export.zip in Wring. Garmin Connect, Zepp
// and Oura can each write into Apple Health, and every record keeps the app
// and device that wrote it, so Wring can still trace each number to its source.
//
// The export is one large XML file (often hundreds of MB). It is streamed and
// scanned record by record; only the record types Wring uses are kept, as
// daily aggregates per writing app ("sourceName"). The person then confirms
// which app is which device before anything is saved.
//
// Caveats, shown in the UI:
//   • Apple Health stores HRV as SDNN, not RMSSD (what Oura's own API gives),
//     so HRV from here is not comparable with HRV from other routes.
//   • Firmware, battery and vendor scores don't pass through Apple Health.
//   • Which data types each vendor app writes is the vendor's choice (verify).

import { emptyDataset, sanitizeDataset } from '../core/model.js';
import { isNum, mean } from '../core/util.js';
import { listEntries, entryStream } from './zip.js';

export const AH_TYPES = {
  HKQuantityTypeIdentifierRestingHeartRate: 'rhr',
  HKQuantityTypeIdentifierHeartRateVariabilitySDNN: 'hrv',
  HKQuantityTypeIdentifierStepCount: 'steps',
  HKQuantityTypeIdentifierActiveEnergyBurned: 'active_kcal',
  HKQuantityTypeIdentifierOxygenSaturation: 'spo2',
  HKQuantityTypeIdentifierRespiratoryRate: 'resp',
  HKCategoryTypeIdentifierSleepAnalysis: 'sleep',
};
// Overnight metrics: samples from 20:00 to 10:00 count for the morning's date.
const NIGHT = new Set(['hrv', 'spo2', 'resp']);
const SLEEP_STAGE = {
  HKCategoryValueSleepAnalysisAsleepDeep: 'deep',
  HKCategoryValueSleepAnalysisAsleepREM: 'rem',
  HKCategoryValueSleepAnalysisAsleepCore: 'core',
  HKCategoryValueSleepAnalysisAsleepUnspecified: 'asleep',
  HKCategoryValueSleepAnalysisAsleep: 'asleep',
  HKCategoryValueSleepAnalysisInBed: 'inbed',
  HKCategoryValueSleepAnalysisAwake: 'awake',
};

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// A character code outside Unicode (e.g. &#x110000;) becomes U+FFFD instead of
// stopping the whole import.
const fromCode = (n) => (Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd');
const unescape = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => (e[0] === '#' ? fromCode(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m));

// "2026-11-30 23:10:00 +0200" → wall-clock minutes (as if UTC), the local date
// and hour as recorded, and a real instant.
export function parseAHTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/.exec(s || '');
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss, sign, oh, om] = m;
  const wall = Date.UTC(+y, +mo - 1, +d, +hh, +mi, +ss) / 60000;
  const off = (sign === '-' ? -1 : 1) * (+oh * 60 + +om);
  return { wall, day: `${y}-${mo}-${d}`, hour: +hh, iso: new Date((wall - off) * 60000).toISOString() };
}
const dayOf = (wallMin) => new Date(wallMin * 60000).toISOString().slice(0, 10);
// The night of 5→6 Dec (anything from 18:00 to 18:00) belongs to 6 Dec.
const nightOf = (wallMin) => dayOf(wallMin + 6 * 60);

export function parseDevice(s) {
  if (!s) return {};
  const out = {};
  for (const m of unescape(s).matchAll(/(?:^|,\s*)(name|manufacturer|model|hardware|software):([^,>]*)/g)) out[m[1]] = m[2].trim();
  return out;
}

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/(\w+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

function newSource(name) {
  return { name, records: 0, metrics: {}, device: null, version: null, lastWritten: null, sums: {}, lists: {}, sleep: [] };
}

function addRecord(acc, a, metric) {
  const name = unescape(a.sourceName || 'Unknown');
  const src = acc.get(name) ?? acc.set(name, newSource(name)).get(name);
  const st = parseAHTime(a.startDate);
  const en = parseAHTime(a.endDate) ?? st;
  if (!st) return;
  src.records++;
  src.metrics[metric] = (src.metrics[metric] ?? 0) + 1;
  if (a.device) src.device = a.device;
  if (a.sourceVersion) src.version = a.sourceVersion;
  const made = parseAHTime(a.creationDate) ?? en;
  if (made && (!src.lastWritten || made.iso > src.lastWritten)) src.lastWritten = made.iso;

  if (metric === 'sleep') {
    const stage = SLEEP_STAGE[a.value];
    if (stage && en.wall > st.wall) src.sleep.push([st.wall, en.wall, stage]);
    return;
  }
  let v = Number(a.value);
  if (!isNum(v)) return;
  if (metric === 'active_kcal' && /kj/i.test(a.unit || '')) v /= 4.184;
  if (metric === 'spo2' && v <= 1) v *= 100;
  if (metric === 'steps' || metric === 'active_kcal') {
    const row = (src.sums[st.day] ??= {});
    row[metric] = (row[metric] ?? 0) + v;
    return;
  }
  const night = NIGHT.has(metric) && (st.hour >= 20 || st.hour < 10);
  const key = NIGHT.has(metric) ? (night ? nightOf(st.wall) : st.day) : st.day;
  const slot = ((src.lists[key] ??= {})[metric] ??= { night: [], day: [] });
  (night || !NIGHT.has(metric) ? slot.night : slot.day).push(v);
}

// Stream an export.xml and aggregate per writing app.
export async function parseAppleHealthStream(byteStream) {
  const reader = byteStream.pipeThrough(new TextDecoderStream()).getReader();
  const acc = new Map();
  let buf = '';
  let exportDate = null;
  let sawHealthData = false;
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    if (!sawHealthData && buf.includes('<HealthData')) sawHealthData = true;
    if (!exportDate) {
      const m = /<ExportDate value="([^"]+)"/.exec(buf);
      if (m) exportDate = parseAHTime(m[1])?.iso ?? null;
    }
    let i = 0;
    for (;;) {
      const s = buf.indexOf('<Record ', i);
      if (s < 0) {
        // keep any partial tag (attribute values never contain a raw '<')
        const lt = buf.lastIndexOf('<');
        i = lt >= i ? lt : buf.length;
        break;
      }
      const e = buf.indexOf('>', s);
      if (e < 0) { i = s; break; }
      const tag = buf.slice(s + 8, e);
      i = e + 1;
      total++;
      const t = /type="([^"]+)"/.exec(tag);
      const metric = t && AH_TYPES[t[1]];
      if (metric) addRecord(acc, attrs(tag), metric);
    }
    buf = buf.slice(i);
    if (done) break;
  }
  if (!sawHealthData) throw new Error('This does not look like an Apple Health export (no <HealthData> element).');
  return { exportDate, totalRecords: total, sources: [...acc.values()] };
}

// Pick export.xml out of the zip (the largest .xml that isn't the CDA file).
export async function findAppleHealthEntry(blob) {
  const entries = await listEntries(blob);
  const xml = entries.filter((e) => !e.dir && /\.xml$/i.test(e.name) && !/cda/i.test(e.name));
  if (!xml.length) return null;
  const preferred = xml.find((e) => /(^|\/)export\.xml$/i.test(e.name));
  return preferred ?? xml.sort((a, b) => b.size - a.size)[0];
}

export async function parseAppleHealthFile(file, { onProgress } = {}) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isZipFile = head[0] === 0x50 && head[1] === 0x4b;
  if (isZipFile) {
    const entry = await findAppleHealthEntry(file);
    if (!entry) throw new Error('No Apple Health export.xml inside this zip.');
    const stream = await entryStream(file, entry, { onProgress: onProgress && ((n, t) => onProgress(n / t)) });
    return parseAppleHealthStream(stream);
  }
  let read = 0;
  const stream = file.stream().pipeThrough(new TransformStream({ transform(c, ctl) { read += c.byteLength; onProgress?.(read / file.size); ctl.enqueue(c); } }));
  return parseAppleHealthStream(stream);
}

// Which Wring device an Apple Health source probably is.
export function suggestSource(src) {
  const d = parseDevice(src.device);
  const text = `${src.name} ${src.pkg ?? ''} ${d.name ?? ''} ${d.manufacturer ?? ''} ${d.model ?? ''}`.toLowerCase();
  if (/oura/.test(text)) return 'oura';
  if (/garmin|instinct|^connect\b/.test(text)) return 'garmin';
  if (/zepp|amazfit|huami|mi fit/.test(text)) return 'zepp';
  if (/ultrahuman/.test(text)) return 'ultrahuman';
  if (/whoop/.test(text)) return 'whoop';
  if (/fitbit/.test(text)) return 'fitbit';
  if (/huawei|honor/.test(text)) return 'huawei';
  if (src.via) return null; // Health Connect: no Apple Watch on Android
  // the watch's own records: device name "Apple Watch", model "Watch", hardware "Watch6,2"
  if (/apple watch/.test(text) || /^watch/i.test(d.model ?? '')) return 'applewatch';
  return null;
}

// A short description of each writing app for the confirmation step.
export function summarize(parsed) {
  return parsed.sources
    .map((s) => {
      const days = new Set([...Object.keys(s.sums), ...Object.keys(s.lists), ...s.sleep.map((x) => nightOf((x[0] + x[1]) / 2))]);
      const sorted = [...days].sort();
      return { name: s.name, records: s.records, metrics: Object.keys(s.metrics), days: sorted.length, first: sorted[0] ?? null, last: sorted.at(-1) ?? null, device: parseDevice(s.device), suggested: suggestSource(s) };
    })
    .sort((a, b) => (b.suggested ? 1 : 0) - (a.suggested ? 1 : 0) || b.records - a.records);
}

// Union length of [start, end) intervals, in minutes.
function unionMinutes(list) {
  const iv = [...list].sort((a, b) => a[0] - b[0]);
  let total = 0, cs = -Infinity, ce = -Infinity;
  for (const [s, e] of iv) {
    if (s > ce) { if (ce > cs) total += ce - cs; cs = s; ce = e; } else if (e > ce) ce = e;
  }
  if (ce > cs) total += ce - cs;
  return total;
}

// Sleep periods: segments less than an hour apart belong together.
function periods(segs) {
  const out = [];
  for (const seg of [...segs].sort((a, b) => a[0] - b[0])) {
    const cur = out.at(-1);
    if (cur && seg[0] <= cur.end + 60) { cur.segs.push(seg); cur.end = Math.max(cur.end, seg[1]); } else out.push({ start: seg[0], end: seg[1], segs: [seg] });
  }
  return out;
}
const ASLEEP = new Set(['deep', 'rem', 'core', 'asleep']);
const asleepMin = (p) => unionMinutes(p.segs.filter((x) => ASLEEP.has(x[2])));

// Each night (18:00 to 18:00) keeps its night-time sleep periods (midpoint
// between 20:00 and 11:00) and leaves daytime naps out. If a night has no
// night-time period (e.g. after a night shift), its longest period counts.
export function sleepByNight(segments) {
  const byNight = {};
  for (const p of periods(segments)) (byNight[nightOf((p.start + p.end) / 2)] ??= []).push(p);
  const nights = {};
  for (const [night, ps] of Object.entries(byNight)) {
    const hour = (p) => (((p.start + p.end) / 2) % 1440) / 60;
    let keep = ps.filter((p) => hour(p) >= 20 || hour(p) < 11);
    if (!keep.length) keep = [ps.reduce((a, b) => (asleepMin(b) > asleepMin(a) ? b : a))];
    nights[night] = keep.flatMap((p) => p.segs);
  }
  const out = {};
  for (const [night, segs] of Object.entries(nights)) {
    const of = (...stages) => segs.filter((x) => stages.includes(x[2]));
    const asleep = unionMinutes(of('deep', 'rem', 'core', 'asleep'));
    if (asleep < 30) continue;
    const row = { sleep_total: Math.round(asleep) };
    const staged = of('deep', 'rem', 'core').length > 0;
    if (staged) {
      row.sleep_deep = Math.round(unionMinutes(of('deep')));
      row.sleep_rem = Math.round(unionMinutes(of('rem')));
    }
    const inBed = unionMinutes(of('inbed'));
    const awake = unionMinutes(of('awake'));
    if (inBed >= asleep) row.sleep_eff = Math.round((asleep / inBed) * 100);
    else if (awake > 0) row.sleep_eff = Math.round((asleep / (asleep + awake)) * 100);
    out[night] = row;
  }
  return out;
}

const round1 = (v) => Math.round(v * 10) / 10;

// mapping: { [sourceName]: a SOURCE_IDS id | null }
// options: { includeHrv = true }
export function buildDatasets(parsed, mapping, { includeHrv = true } = {}) {
  const out = {};
  for (const src of parsed.sources) {
    const target = mapping[src.name];
    if (!target) continue;
    const ds = (out[target] ??= { ...emptyDataset(target), route: 'apple-health' });
    const day = (d) => (ds.days[d] ??= {});
    for (const [d, row] of Object.entries(src.sums)) {
      if (isNum(row.steps) && row.steps > 0) day(d).steps = Math.round(row.steps);
      if (isNum(row.active_kcal) && row.active_kcal > 0) day(d).active_kcal = Math.round(row.active_kcal);
    }
    for (const [d, row] of Object.entries(src.lists)) {
      for (const [m, slot] of Object.entries(row)) {
        if (m === 'hrv' && !includeHrv) continue;
        const vals = (slot.night.length ? slot.night : slot.day).filter(isNum);
        if (!vals.length) continue;
        let v = mean(vals);
        if (m === 'spo2' && (v < 70 || v > 100)) continue;
        if (m === 'resp' && (v < 4 || v > 40)) continue;
        if (m === 'rhr' && (v < 25 || v > 130)) continue;
        if (m === 'hrv' && (v < 3 || v > 300)) continue;
        if (m === 'temp_dev' && (v < -5 || v > 5)) continue;
        day(d)[m] = m === 'rhr' || m === 'hrv' ? Math.round(v) : m === 'temp_dev' ? Math.round(v * 100) / 100 : round1(v);
      }
    }
    for (const [d, row] of Object.entries(sleepByNight(src.sleep))) Object.assign(day(d), row);

    const dev = parseDevice(src.device);
    // vendor devices describe themselves; for an Apple Watch the device fields are the watch's own
    const notApple = (dev.manufacturer && !/apple/i.test(dev.manufacturer)) || (target === 'applewatch' && /^watch/i.test(dev.model ?? ''));
    ds.device = {
      ...ds.device,
      vendor: notApple ? dev.manufacturer : ds.device.vendor,
      model: notApple && (dev.name || dev.model) ? dev.name || dev.model : ds.device.model,
      firmware: notApple && dev.software ? dev.software : ds.device.firmware ?? null,
      lastSync: src.lastWritten && (!ds.device.lastSync || src.lastWritten > ds.device.lastSync) ? src.lastWritten : ds.device.lastSync,
      fetchedAt: parsed.exportDate ?? new Date().toISOString(),
      extra: { via: parsed.via ?? 'Apple Health', app: src.name, ...(includeHrv && src.metrics.hrv ? { hrvMethod: parsed.hrvMethod === 'RMSSD' ? 'RMSSD (Health Connect)' : 'SDNN (Apple Health)' } : {}) },
    };
  }
  return Object.fromEntries(Object.entries(out).map(([k, ds]) => [k, sanitizeDataset(ds)]));
}
