// The normalized data model. Every number in Wring is a daily metric that belongs
// to exactly one source (device), so every insight can be traced back to it.
//
// Dataset shape (also the `wring/v1` import/export format):
// {
//   schema: 'wring/v1',
//   source: one of SOURCE_IDS ('garmin', 'zepp', 'oura', 'ultrahuman', 'whoop', 'fitbit', 'applewatch', 'huawei'),
//   device: { vendor, model, firmware, battery, batteryAt, lastSync, serial?, extra? },
//   days: { 'YYYY-MM-DD': { rhr: 52, hrv: 61, sleep_total: 431, ... } },
//   vendor: { 'YYYY-MM-DD': { readiness?: 80, body_battery?: 72 } }   // vendor-native scores, reference only
// }

export const SOURCES = {
  garmin: {
    id: 'garmin',
    name: 'Garmin',
    model: 'Garmin watch',
    form: 'Wrist watch',
    icon: '⌚',
    color: 'var(--src-garmin)',
    ble: { how: 'On the Instinct 2: hold MENU → Sensors & Accessories… or open the controls menu → <b>Broadcast Heart Rate</b>. Firmware and battery are read if the watch publishes them.' },
    routes: 'Garmin Connect bridge (Sources & sync), the watch’s own .fit files over USB, Apple Health, Health Connect, CSV or Wring JSON.',
    updateHint: 'Firmware is delivered through Garmin Connect (phone) or Garmin Express (desktop).',
    updateUrl: 'https://support.garmin.com/',
    sensors: [
      { id: 'ohr', label: 'Optical heart rate (Elevate)', metrics: ['rhr', 'stress'] },
      { id: 'hrv', label: 'Overnight HRV', metrics: ['hrv'], optional: true, note: 'Instinct 2 firmware may not report overnight HRV Status; Wring falls back to the other devices.' },
      { id: 'pulseox', label: 'Pulse Ox (SpO₂)', metrics: ['spo2'] },
      { id: 'resp', label: 'Respiration (derived from HR)', metrics: ['resp'] },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep tracking', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem'] },
    ],
  },
  zepp: {
    id: 'zepp',
    name: 'Amazfit',
    model: 'Amazfit band',
    form: 'Wrist band',
    icon: '▭',
    color: 'var(--src-zepp)',
    ble: { how: 'In the Zepp app: Profile → your band → <b>Heart rate sharing</b> (called “Discoverable/HR broadcast” on some models), then pair here.' },
    routes: 'Zepp data export (CSV), Apple Health, Health Connect, or Wring JSON.',
    updateHint: 'Firmware is delivered through the Zepp app (Profile → device → Check for updates).',
    updateUrl: 'https://www.amazfit.com/',
    sensors: [
      { id: 'ppg', label: 'BioTracker PPG heart rate', metrics: ['rhr', 'stress'] },
      { id: 'hrv', label: 'HRV', metrics: ['hrv'] },
      { id: 'spo2', label: 'SpO₂', metrics: ['spo2'] },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep tracking', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem'] },
    ],
  },
  oura: {
    id: 'oura',
    name: 'Oura',
    model: 'Oura Ring',
    form: 'Smart ring',
    icon: '◯',
    color: 'var(--src-oura)',
    ble: null,
    noBle: 'uses an encrypted, proprietary Bluetooth protocol that only the Oura app can talk to. Its data reaches Wring through the Oura cloud API (Sources & sync).',
    routes: 'Oura cloud API (Sources & sync), Apple Health, Health Connect, CSV or Wring JSON.',
    updateHint: 'Firmware updates install automatically through the Oura app while the ring syncs.',
    updateUrl: 'https://support.ouraring.com/',
    sensors: [
      { id: 'ppg', label: 'Infrared PPG (heart rate)', metrics: ['rhr'] },
      { id: 'hrv', label: 'Overnight HRV', metrics: ['hrv'] },
      { id: 'temp', label: 'NTC skin temperature', metrics: ['temp_dev'] },
      { id: 'spo2', label: 'Red/IR SpO₂', metrics: ['spo2'] },
      { id: 'resp', label: 'Respiratory rate', metrics: ['resp'] },
      { id: 'accel', label: '3-D accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep staging', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem', 'sleep_eff'] },
    ],
  },
  // ---- added 2026-12-06. None of these has a cloud sync in Wring yet: data
  // arrives through an Apple Health export, a CSV or a Wring JSON file.
  ultrahuman: {
    id: 'ultrahuman',
    name: 'Ultrahuman',
    model: 'Ultrahuman Ring',
    form: 'Smart ring',
    icon: '◯',
    color: 'var(--src-ultrahuman)',
    updateHint: 'Firmware updates install through the Ultrahuman app while the ring syncs.',
    updateUrl: 'https://www.ultrahuman.com/',
    ble: null,
    noBle: 'talks only to the Ultrahuman app over Bluetooth and doesn’t broadcast standard heart rate, so it can’t be paired from a browser.',
    routes: 'Apple Health or Health Connect (the Ultrahuman app writes to both), CSV or Wring JSON.',
    sensors: [
      { id: 'ppg', label: 'PPG heart rate', metrics: ['rhr'] },
      { id: 'hrv', label: 'Overnight HRV', metrics: ['hrv'], optional: true, note: 'Only present if the Ultrahuman app writes HRV to your source.' },
      { id: 'temp', label: 'Skin temperature', metrics: ['temp_dev'], optional: true, note: 'Temperature deviation is not passed through Apple Health; import it by CSV.' },
      { id: 'spo2', label: 'SpO₂', metrics: ['spo2'], optional: true },
      { id: 'resp', label: 'Respiratory rate', metrics: ['resp'], optional: true },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep staging', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem', 'sleep_eff'] },
    ],
  },
  whoop: {
    id: 'whoop',
    name: 'WHOOP',
    model: 'WHOOP band',
    form: 'Wrist or arm strap',
    icon: '▬',
    color: 'var(--src-whoop)',
    updateHint: 'Firmware is delivered through the WHOOP app.',
    updateUrl: 'https://support.whoop.com/',
    ble: { how: 'In the WHOOP app: open your device settings and turn on <b>Heart Rate Broadcast</b>, then pair here.' },
    routes: 'Apple Health or Health Connect (the WHOOP app writes to both; Health Connect keeps HRV), CSV or Wring JSON. WHOOP has an official API (OAuth); a cloud sync can be added like Oura’s.',
    sensors: [
      { id: 'ppg', label: 'PPG heart rate', metrics: ['rhr'] },
      { id: 'hrv', label: 'HRV (during sleep)', metrics: ['hrv'], optional: true },
      { id: 'temp', label: 'Skin temperature', metrics: ['temp_dev'], optional: true, note: 'Temperature deviation is not passed through Apple Health; import it by CSV.' },
      { id: 'spo2', label: 'SpO₂', metrics: ['spo2'], optional: true },
      { id: 'resp', label: 'Respiratory rate', metrics: ['resp'], optional: true },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'], optional: true, note: 'Older WHOOP firmware does not count steps.' },
      { id: 'sleep', label: 'Sleep tracking', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem', 'sleep_eff'] },
    ],
  },
  fitbit: {
    id: 'fitbit',
    name: 'Fitbit',
    model: 'Fitbit tracker',
    form: 'Wrist band',
    icon: '▭',
    color: 'var(--src-fitbit)',
    updateHint: 'Firmware is delivered through the Fitbit / Google Health app.',
    updateUrl: 'https://support.google.com/fitbit/',
    ble: { how: 'On models that support it (e.g. Charge 6), turn on <b>heart rate sharing</b> on the device, then pair here. Other Fitbit models don’t broadcast heart rate.' },
    routes: 'Health Connect (Android), CSV or Wring JSON (Fitbit doesn’t write to Apple Health; a third-party sync app can). The old Fitbit Web API was switched off in November 2026; its successor is the Google Health API.',
    sensors: [
      { id: 'ppg', label: 'PPG heart rate', metrics: ['rhr'] },
      { id: 'hrv', label: 'Overnight HRV', metrics: ['hrv'], optional: true },
      { id: 'temp', label: 'Skin temperature', metrics: ['temp_dev'], optional: true },
      { id: 'spo2', label: 'SpO₂', metrics: ['spo2'], optional: true },
      { id: 'resp', label: 'Breathing rate', metrics: ['resp'], optional: true },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep staging', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem'] },
    ],
  },
  applewatch: {
    id: 'applewatch',
    name: 'Apple Watch',
    model: 'Apple Watch',
    form: 'Wrist watch',
    icon: '⌚',
    color: 'var(--src-applewatch)',
    updateHint: 'watchOS updates install through the Watch app on your iPhone (General → Software Update).',
    updateUrl: 'https://support.apple.com/watch',
    ble: { how: 'Apple Watch doesn’t broadcast standard heart rate by itself. With a heart-rate broadcasting app running on the watch, pair it here.' },
    routes: 'Apple Health export (Wring recognises the watch’s records automatically), CSV or Wring JSON.',
    sensors: [
      { id: 'ppg', label: 'Optical heart rate', metrics: ['rhr'] },
      { id: 'hrv', label: 'HRV (SDNN)', metrics: ['hrv'], optional: true, note: 'Apple measures HRV as SDNN, not RMSSD; compare trends rather than values.' },
      { id: 'spo2', label: 'Blood oxygen', metrics: ['spo2'], optional: true, note: 'Not available on every model or in every region.' },
      { id: 'resp', label: 'Respiratory rate', metrics: ['resp'], optional: true },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep stages', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem'] },
    ],
  },
  huawei: {
    id: 'huawei',
    name: 'Huawei',
    model: 'Huawei watch',
    form: 'Wrist watch or band',
    icon: '⌚',
    color: 'var(--src-huawei)',
    updateHint: 'Firmware is delivered through the Huawei Health app (Devices → your device → Firmware update).',
    updateUrl: 'https://consumer.huawei.com/en/support/',
    ble: { how: 'On the watch, turn on <b>HR data broadcasts</b> (Settings → Workout settings on most models), then pair here.' },
    routes: 'Apple Health (Huawei Health on iPhone writes to it), Health Connect through Gadgetbridge or a sync app, CSV or Wring JSON. Huawei has no personal API.',
    sensors: [
      { id: 'ppg', label: 'TruSeen heart rate', metrics: ['rhr'] },
      { id: 'hrv', label: 'HRV', metrics: ['hrv'], optional: true },
      { id: 'spo2', label: 'SpO₂', metrics: ['spo2'], optional: true },
      { id: 'stress', label: 'Stress (TruRelax)', metrics: ['stress'], optional: true, note: 'Stress isn’t passed through Apple Health; import it by CSV.' },
      { id: 'accel', label: 'Accelerometer', metrics: ['steps', 'active_kcal'] },
      { id: 'sleep', label: 'Sleep tracking (TruSleep)', metrics: ['sleep_total', 'sleep_deep', 'sleep_rem'] },
    ],
  },
};

export const SOURCE_IDS = Object.keys(SOURCES);

// ---- the name a device is shown by ----
// The device's own name when its data says which model it is (Oura API ring
// config, Garmin device list, Health Connect / Apple Health device records,
// .fit files), otherwise the brand. The `model` in SOURCES is only a placeholder.
const shownNames = {};
export function deviceName(source, dataset) {
  const s = SOURCES[source];
  if (!s) return String(source);
  const model = String(dataset?.device?.model ?? '').trim();
  if (!model || model === s.model) return s.name;
  const low = model.toLowerCase();
  // "Instinct 2S Solar" alone doesn't say Garmin, but "Oura Ring Gen3" does
  if (low.includes(s.name.toLowerCase()) || (dataset.device.vendor && low.includes(String(dataset.device.vendor).toLowerCase()))) return model;
  return /^(ring|watch|band|tracker|phone|device)$/i.test(model) ? `${s.name} ${model}` : model;
}
/** Sets the names to show, from the datasets in view ({ [source]: dataset }). */
export function setDeviceNames(datasets = {}) {
  for (const id of SOURCE_IDS) shownNames[id] = deviceName(id, datasets[id]);
}
/** The name to show for a device: its own model name when known, else the brand. */
export const sourceName = (source) => shownNames[source] ?? SOURCES[source]?.name ?? String(source);

// ---- device pairing (which devices you own) and inclusion in the metrics ----
// prefs: settings.devices = { [id]: { paired?: boolean, include?: boolean } }.
// A device is paired if you paired it, or (until you decide) if it has data.
// Nothing is paired out of the box, so you only see the devices you own. An excluded device keeps its data and stays
// on the Devices page, but is left out of the consensus, Charge, wellbeing,
// comparisons, insights and probation.
export function isPaired(source, prefs = {}, datasets = {}) {
  const p = prefs?.[source]?.paired;
  return typeof p === 'boolean' ? p : !!datasets?.[source];
}
export function isIncluded(source, prefs = {}) {
  return prefs?.[source]?.include !== false;
}
export const pairedIds = (prefs, datasets) => SOURCE_IDS.filter((s) => isPaired(s, prefs, datasets));
export function activeDatasets(datasets = {}, prefs = {}) {
  return Object.fromEntries(Object.entries(datasets).filter(([s, ds]) => ds && isPaired(s, prefs, datasets) && isIncluded(s, prefs)));
}

// The device filter: with a device in focus, the metrics are worked out from
// that device alone. Without one (or if it has no data in the set), all of them.
export function focusOn(datasets = {}, focus = null) {
  return focus && datasets[focus] ? { [focus]: datasets[focus] } : datasets;
}

// tol: two readings are "congruent" when they differ by no more than
//      max(abs, rel * |reference|). Beyond 2× tol they are a "discrepancy".
// range: physiologically plausible values; outside it a sensor is suspect.
export const METRICS = {
  rhr: { label: 'Resting heart rate', short: 'RHR', unit: 'bpm', dp: 0, tol: { abs: 3 }, range: [30, 110], better: 'lower',
    method: 'Rings (Oura, Ultrahuman) report the lowest overnight HR; wrist devices compute a daily resting HR, and Apple Health uses Apple’s own definition. A small, steady offset is expected.' },
  hrv: { label: 'Overnight HRV', short: 'HRV', unit: 'ms', dp: 0, tol: { abs: 6, rel: 0.12 }, range: [5, 250], better: 'higher', calib: 'scale',
    method: 'Oura, WHOOP, Ultrahuman and Garmin report overnight RMSSD over different windows; Apple Health stores SDNN, which reads differently; Zepp does not document its method (verify). Wring calibrates by ratio; compare trends rather than absolute values.' },
  sleep_total: { label: 'Total sleep', short: 'Sleep', unit: 'min', dp: 0, tol: { abs: 25 }, range: [0, 960], better: 'higher',
    method: 'Wrist devices commonly count quiet wake as sleep, so they tend to read higher than rings and straps.' },
  sleep_deep: { label: 'Deep sleep', short: 'Deep', unit: 'min', dp: 0, tol: { abs: 20 }, range: [0, 300], better: 'higher' },
  sleep_rem: { label: 'REM sleep', short: 'REM', unit: 'min', dp: 0, tol: { abs: 20 }, range: [0, 300], better: 'higher' },
  sleep_eff: { label: 'Sleep efficiency', short: 'Eff.', unit: '%', dp: 0, tol: { abs: 5 }, range: [40, 100], better: 'higher' },
  steps: { label: 'Steps', short: 'Steps', unit: '', dp: 0, tol: { rel: 0.1, abs: 300 }, range: [0, 80000], better: 'higher', cumulative: true, calib: 'scale',
    method: 'A ring sees finger motion, not arm swing; wrist devices see arm motion. Expect ±10%.' },
  active_kcal: { label: 'Active calories', short: 'Active kcal', unit: 'kcal', dp: 0, tol: { rel: 0.2, abs: 60 }, range: [0, 6000], better: 'higher', cumulative: true, calib: 'scale' },
  spo2: { label: 'Overnight SpO₂', short: 'SpO₂', unit: '%', dp: 1, tol: { abs: 1.5 }, range: [80, 100], better: 'higher' },
  resp: { label: 'Respiratory rate', short: 'Resp.', unit: 'br/min', dp: 1, tol: { abs: 1 }, range: [6, 30], better: null },
  temp_dev: { label: 'Skin temp. deviation', short: 'Temp Δ', unit: '°C', dp: 2, tol: { abs: 0.3 }, range: [-3, 3], better: null },
  stress: { label: 'Average stress', short: 'Stress', unit: '/100', dp: 0, tol: { abs: 12 }, range: [0, 100], better: 'lower',
    method: 'Garmin, Zepp and Huawei derive stress from daytime HRV on their own 0–100 scales, so the numbers aren’t interchangeable.' },
};

export const METRIC_IDS = Object.keys(METRICS);

// How much Wring trusts each device for each metric when building the consensus.
// These are editable defaults, based on sensor placement: a ring has a better
// optical signal at night (HRV, RHR, temperature); a wrist device sees arm motion
// (steps, activity) and measures daytime stress.
export const DEFAULT_RELIABILITY = {
  garmin: { rhr: 0.9, hrv: 0.8, sleep_total: 0.75, sleep_deep: 0.6, sleep_rem: 0.6, sleep_eff: 0.6, steps: 1.0, active_kcal: 0.9, spo2: 0.7, resp: 0.8, temp_dev: 0.3, stress: 0.9 },
  zepp: { rhr: 0.8, hrv: 0.6, sleep_total: 0.65, sleep_deep: 0.5, sleep_rem: 0.5, sleep_eff: 0.5, steps: 0.9, active_kcal: 0.7, spo2: 0.6, resp: 0.6, temp_dev: 0.3, stress: 0.75 },
  oura: { rhr: 1.0, hrv: 1.0, sleep_total: 1.0, sleep_deep: 0.9, sleep_rem: 0.9, sleep_eff: 1.0, steps: 0.55, active_kcal: 0.55, spo2: 0.8, resp: 0.9, temp_dev: 1.0, stress: 0.6 },
  // Added devices: the same placement reasoning (rings and straps for night signals,
  // wrist devices for motion). Apple Watch and Huawei HRV is lower because via Apple
  // Health it is SDNN, not RMSSD.
  ultrahuman: { rhr: 0.95, hrv: 0.9, sleep_total: 0.9, sleep_deep: 0.8, sleep_rem: 0.8, sleep_eff: 0.9, steps: 0.55, active_kcal: 0.55, spo2: 0.75, resp: 0.8, temp_dev: 0.9, stress: 0.5 },
  whoop: { rhr: 0.95, hrv: 0.95, sleep_total: 0.85, sleep_deep: 0.75, sleep_rem: 0.75, sleep_eff: 0.85, steps: 0.6, active_kcal: 0.8, spo2: 0.7, resp: 0.9, temp_dev: 0.7, stress: 0.6 },
  fitbit: { rhr: 0.85, hrv: 0.75, sleep_total: 0.8, sleep_deep: 0.65, sleep_rem: 0.65, sleep_eff: 0.7, steps: 0.9, active_kcal: 0.75, spo2: 0.7, resp: 0.75, temp_dev: 0.5, stress: 0.6 },
  applewatch: { rhr: 0.9, hrv: 0.6, sleep_total: 0.8, sleep_deep: 0.6, sleep_rem: 0.6, sleep_eff: 0.65, steps: 0.95, active_kcal: 0.85, spo2: 0.75, resp: 0.75, temp_dev: 0.5, stress: 0.5 },
  huawei: { rhr: 0.85, hrv: 0.6, sleep_total: 0.75, sleep_deep: 0.6, sleep_rem: 0.6, sleep_eff: 0.6, steps: 0.9, active_kcal: 0.7, spo2: 0.7, resp: 0.6, temp_dev: 0.4, stress: 0.75 },
};

export function tolerance(metricId, reference) {
  const t = METRICS[metricId].tol;
  return Math.max(t.abs ?? 0, (t.rel ?? 0) * Math.abs(reference ?? 0));
}

export function emptyDataset(source) {
  const s = SOURCES[source];
  return {
    schema: 'wring/v1',
    source,
    device: { vendor: s.name, model: s.model, firmware: null, battery: null, batteryAt: null, lastSync: null },
    days: {},
    vendor: {},
  };
}

// Where a day's numbers came from. One device can reach Wring by more than one
// route (e.g. Oura through Apple Health and through the Oura API), and the routes
// measure some things differently, so each day remembers its route.
export const ROUTES = {
  'apple-health': 'Apple Health',
  'oura-api': 'Oura API',
  'garmin-bridge': 'Garmin Connect bridge',
  file: 'File import',
  demo: 'Demo data',
};
// Metrics whose method differs between routes (Apple Health: SDNN HRV and
// Apple's own resting-HR definition).
export const ROUTE_SENSITIVE = ['hrv', 'rhr'];

// Merge an incoming dataset into an existing one (incoming wins per value).
// incoming.route (one route for the whole import) or incoming.routes (per day)
// records where each day came from.
export function mergeDataset(base, incoming) {
  const out = base ? structuredClone(base) : emptyDataset(incoming.source);
  out.device = { ...out.device, ...Object.fromEntries(Object.entries(incoming.device || {}).filter(([, v]) => v != null)) };
  for (const [k, m] of Object.entries(incoming.days || {})) {
    out.days[k] = { ...(out.days[k] || {}), ...m };
    const r = incoming.routes?.[k] ?? incoming.route;
    if (r) (out.routes ??= {})[k] = r;
  }
  for (const [k, m] of Object.entries(incoming.vendor || {})) out.vendor[k] = { ...(out.vendor[k] || {}), ...m };
  return out;
}

export function validateDataset(ds) {
  const errors = [];
  if (!ds || typeof ds !== 'object') return ['Not an object'];
  if (ds.schema !== 'wring/v1') errors.push(`Unknown schema "${ds.schema}" (expected wring/v1)`);
  if (typeof ds.source !== "string" || !Object.hasOwn(SOURCES, ds.source)) errors.push(`Unknown source "${String(ds.source).slice(0, 40)}"`);
  if (!ds.days || typeof ds.days !== 'object') errors.push('Missing "days"');
  return errors;
}

// ---- sanitising (security review 2026-12-05) --------------------------------
// Imported files, bridge output and API responses are untrusted. Only known keys
// survive, numbers must be finite and inside generous bounds, dates must be real
// YYYY-MM-DD days, and strings are length-limited. Rendering also escapes text,
// so this is a second line of defence (and keeps garbage out of the analysis).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VENDOR_KEYS = ['readiness', 'body_battery'];
const DEVICE_STRINGS = ['vendor', 'model', 'firmware', 'serial'];
const DEVICE_TIMES = ['lastSync', 'batteryAt', 'fetchedAt'];

const isDayKey = (k) => {
  if (!DATE_RE.test(k)) return false;
  const [y, m, d] = k.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d && y >= 2000 && y <= 2100;
};
const cleanStr = (v, max = 80) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) || null : null);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const cleanTime = (v) => (typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const cleanNum = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

export function sanitizeDataset(ds) {
  if (!ds || !Object.hasOwn(SOURCES, ds.source)) throw new Error("Unknown source");
  const out = emptyDataset(ds.source);
  if (ds.demo === true) out.demo = true;
  const dev = ds.device && typeof ds.device === 'object' ? ds.device : {};
  for (const k of DEVICE_STRINGS) if (dev[k] != null) out.device[k] = cleanStr(dev[k]);
  for (const k of DEVICE_TIMES) if (dev[k] != null) out.device[k] = cleanTime(dev[k]);
  if (dev.battery != null) out.device.battery = cleanNum(dev.battery, 0, 100);
  if (dev.extra && typeof dev.extra === 'object') {
    out.device.extra = {};
    for (const [k, v] of Object.entries(dev.extra).slice(0, 20)) {
      if (!/^[A-Za-z][\w]{0,40}$/.test(k)) continue;
      const val = typeof v === 'number' ? cleanNum(v, -1e9, 1e9) : cleanStr(v, 60);
      if (val != null) out.device.extra[k] = val;
    }
  }
  for (const [k, m] of Object.entries(ds.days || {})) {
    if (!isDayKey(k) || !m || typeof m !== 'object') continue;
    const row = {};
    for (const id of METRIC_IDS) {
      const v = cleanNum(m[id], -1e6, 1e6);
      if (v != null) row[id] = v;
    }
    if (Object.keys(row).length) out.days[k] = row;
  }
  for (const [k, m] of Object.entries(ds.vendor || {})) {
    if (!isDayKey(k) || !m || typeof m !== 'object') continue;
    const row = {};
    for (const id of VENDOR_KEYS) {
      const v = cleanNum(m[id], 0, 100);
      if (v != null) row[id] = v;
    }
    if (Object.keys(row).length) out.vendor[k] = row;
  }
  if (Object.hasOwn(ROUTES, ds.route)) out.route = ds.route;
  if (ds.routes && typeof ds.routes === 'object') {
    for (const [k, r] of Object.entries(ds.routes)) if (out.days[k] && Object.hasOwn(ROUTES, r)) (out.routes ??= {})[k] = r;
  }
  return out;
}

// The routes a device's data came from: [{ route, label, days, first, last, metrics }].
export function routesOf(ds) {
  const by = {};
  for (const [k, r] of Object.entries(ds?.routes || {})) {
    const x = (by[r] ??= { route: r, label: ROUTES[r] ?? r, days: 0, first: k, last: k, metrics: new Set() });
    x.days++;
    if (k < x.first) x.first = k;
    if (k > x.last) x.last = k;
    for (const m of Object.keys(ds.days[k] || {})) x.metrics.add(m);
  }
  return Object.values(by).map((x) => ({ ...x, metrics: [...x.metrics] })).sort((a, b) => a.first.localeCompare(b.first));
}

// A warning when a device's resting HR or HRV comes from more than one route.
export function mixedRoutes(ds) {
  const rs = routesOf(ds).filter((r) => r.route !== 'demo');
  const metrics = ROUTE_SENSITIVE.filter((m) => rs.filter((r) => r.metrics.includes(m)).length > 1);
  return metrics.length ? { routes: rs, metrics } : null;
}
