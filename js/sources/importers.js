// File importers. Everything is parsed locally in the browser.
//   • wring/v1 JSON — produced by bridges/garmin_sync.py, by Wring's own export, or by hand
//   • Zepp / Amazfit data export CSVs (Zepp app → Profile → Settings → Export data)
//   • Generic "wide" CSV: a `date` column plus any Wring metric ids as columns

import { emptyDataset, METRIC_IDS, sanitizeDataset, validateDataset } from '../core/model.js';
import { isNum } from '../core/util.js';

export function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

const num = (v) => (v === '' || v == null ? null : Number(v));
const dateKey = (v) => {
  const m = String(v).match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
};

export function importWringJSON(text) {
  const ds = JSON.parse(text);
  const errors = validateDataset(ds);
  if (errors.length) throw new Error(errors.join('; '));
  // a Wring export keeps its per-day routes; anything else counts as a file import
  return sanitizeDataset(ds.routes || ds.route ? ds : { ...ds, route: 'file' });
}

export function importWideCSV(text, source) {
  const rows = parseCSV(text);
  const ds = { ...emptyDataset(source), route: 'file' };
  let n = 0;
  for (const r of rows) {
    const d = dateKey(r.date ?? r.Date ?? r.day);
    if (!d) continue;
    for (const m of METRIC_IDS) {
      const v = num(r[m]);
      if (isNum(v)) { (ds.days[d] ??= {})[m] = v; n++; }
    }
  }
  if (!n) throw new Error(`No columns matched. Use a "date" column plus any of: ${METRIC_IDS.join(', ')}`);
  return ds;
}

// Recognises the CSV kinds inside a Zepp export by their header columns.
// NOTE: the column names below are from community descriptions of the Zepp
// export, not an official schema (verify against a real export).
export function detectZeppKind(rows) {
  const h = rows[0] ? Object.keys(rows[0]) : [];
  if (h.includes('deepSleepTime')) return 'sleep';
  if (h.includes('heartRate') && h.includes('time')) return 'heartrate';
  if (h.includes('steps') && h.includes('date')) return 'activity';
  if (h.includes('spo2') || h.includes('SpO2')) return 'spo2';
  if (h.includes('stress') || h.includes('avgStress')) return 'stress';
  return null;
}

export function importZeppFiles(files) {
  // files: [{ name, text }]
  const ds = { ...emptyDataset('zepp'), route: 'file' };
  const report = [];
  for (const f of files) {
    const rows = parseCSV(f.text);
    const kind = detectZeppKind(rows);
    const day = (d) => (ds.days[d] ??= {});
    if (kind === 'activity') {
      for (const r of rows) {
        const d = dateKey(r.date);
        if (!d) continue;
        if (isNum(num(r.steps)) && num(r.steps) > 0) day(d).steps = num(r.steps);
        if (isNum(num(r.calories)) && num(r.calories) > 0) day(d).active_kcal = num(r.calories);
      }
    } else if (kind === 'sleep') {
      for (const r of rows) {
        const d = dateKey(r.date);
        const deep = num(r.deepSleepTime), light = num(r.shallowSleepTime), rem = num(r.REMTime);
        if (!d || !isNum(deep) || !isNum(light) || deep + light === 0) continue;
        const m = day(d);
        m.sleep_deep = deep;
        if (isNum(rem)) m.sleep_rem = rem;
        m.sleep_total = deep + light + (isNum(rem) ? rem : 0);
      }
    } else if (kind === 'heartrate') {
      // Resting HR proxy: 5th percentile of the day's automatic readings.
      const byDay = {};
      for (const r of rows) {
        const d = dateKey(r.date), hr = num(r.heartRate);
        if (d && isNum(hr) && hr > 25 && hr < 230) (byDay[d] ??= []).push(hr);
      }
      for (const [d, hrs] of Object.entries(byDay)) {
        if (hrs.length < 20) continue;
        hrs.sort((a, b) => a - b);
        day(d).rhr = hrs[Math.floor(hrs.length * 0.05)];
      }
    } else if (kind === 'spo2') {
      const byDay = {};
      for (const r of rows) {
        const d = dateKey(r.date ?? r.time), v = num(r.spo2 ?? r.SpO2);
        if (d && isNum(v) && v > 70) (byDay[d] ??= []).push(v);
      }
      for (const [d, vs] of Object.entries(byDay)) day(d).spo2 = Math.round((vs.reduce((a, b) => a + b, 0) / vs.length) * 10) / 10;
    } else if (kind === 'stress') {
      for (const r of rows) {
        const d = dateKey(r.date ?? r.time), v = num(r.avgStress ?? r.stress);
        if (d && isNum(v)) day(d).stress = v;
      }
    } else {
      // last resort: maybe it is a wide CSV in Wring's own format
      try {
        const wide = importWideCSV(f.text, 'zepp');
        for (const [d, m] of Object.entries(wide.days)) Object.assign(day(d), m);
        report.push({ file: f.name, kind: 'wring-csv' });
        continue;
      } catch {
        report.push({ file: f.name, kind: 'skipped' });
        continue;
      }
    }
    report.push({ file: f.name, kind });
  }
  ds.device.fetchedAt = new Date().toISOString(); // import time, not a device sync
  return { dataset: ds, report };
}
