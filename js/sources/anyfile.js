// One entry point for every file a person can hand Wring, on a phone or a
// computer: picked with the file chooser, or shared into the installed app
// (Android). Recognises, by content rather than by file name where it can:
//   • Apple Health export (export.zip or export.xml), which needs a confirmation step
//   • a zip of CSVs / JSON (e.g. a Zepp export that has been unzipped and re-zipped,
//     or one that isn't password-protected)
//   • Zepp CSVs, Wring's own JSON, and a generic wide CSV

import { importWringJSON, importZeppFiles, importWideCSV, detectZeppKind, parseCSV } from './importers.js';
import { isZip, listEntries, entryText } from './zip.js';
import { parseAppleHealthFile, findAppleHealthEntry } from './applehealth.js';

function wringFromJSON(text, name) {
  const parsed = JSON.parse(text);
  const list = parsed.schema === 'wring/v1' ? [parsed] : Array.isArray(parsed.datasets) ? parsed.datasets : [];
  if (!list.length) throw new Error(`${name}: not a Wring (wring/v1) file`);
  return list.map((d) => importWringJSON(JSON.stringify(d)));
}

async function looksLikeAppleXML(file) {
  const head = await file.slice(0, 4096).text();
  return /<HealthData[\s>]/.test(head) || (/<\?xml/.test(head) && /HealthKit|HKQuantity|<ExportDate/.test(head));
}

/**
 * files: File[] (or Blob with .name)
 * options: { csvSource: 'garmin'|'zepp'|'oura', onProgress(fraction) }
 * returns { apple: parsed export | null, datasets: Dataset[], notes: string[] }
 */
export async function readFiles(files, { csvSource = 'zepp', onProgress } = {}) {
  const datasets = [];
  const notes = [];
  const csv = [];
  let apple = null;

  for (const file of files) {
    const name = file.name || 'file';
    if (await isZip(file)) {
      const ah = await findAppleHealthEntry(file);
      if (ah) {
        if (apple) { notes.push(`${name}: only one Apple Health export at a time; skipped.`); continue; }
        apple = await parseAppleHealthFile(file, { onProgress });
        continue;
      }
      const entries = (await listEntries(file)).filter((e) => !e.dir && !/(^|\/)(__MACOSX|\.)/.test(e.name));
      const locked = entries.filter((e) => e.encrypted && /\.(csv|json)$/i.test(e.name));
      if (locked.length) throw new Error(`${name} is password-protected. Unzip it with its password first (for example in the Files app), then choose the CSV files inside.`);
      let used = 0;
      for (const e of entries) {
        if (/\.csv$/i.test(e.name)) { csv.push({ name: e.name.split('/').pop(), text: await entryText(file, e) }); used++; }
        else if (/\.json$/i.test(e.name)) { datasets.push(...wringFromJSON(await entryText(file, e), e.name)); used++; }
      }
      if (!used) notes.push(`${name}: no CSV or JSON files inside.`);
      continue;
    }
    if (/\.xml$/i.test(name) || (await looksLikeAppleXML(file))) {
      if (apple) { notes.push(`${name}: only one Apple Health export at a time; skipped.`); continue; }
      apple = await parseAppleHealthFile(file, { onProgress });
      continue;
    }
    const text = await file.text();
    const t = text.trimStart();
    if (/\.json$/i.test(name) || t.startsWith('{')) datasets.push(...wringFromJSON(text, name));
    else csv.push({ name, text });
  }

  if (csv.length) {
    const zepp = csv.filter((f) => detectZeppKind(parseCSV(f.text)));
    if (zepp.length) {
      const { dataset, report } = importZeppFiles(zepp);
      if (Object.keys(dataset.days).length) datasets.push(dataset);
      notes.push(`Zepp: read ${report.filter((r) => r.kind !== 'skipped').length} of ${zepp.length} CSV file(s).`);
    }
    for (const f of csv.filter((x) => !zepp.includes(x))) {
      try { datasets.push(importWideCSV(f.text, csvSource)); } catch (e) { notes.push(`${f.name}: ${e.message}`); }
    }
  }
  return { apple, datasets, notes };
}
