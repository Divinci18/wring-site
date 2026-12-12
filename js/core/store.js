// Local-first persistence: all data stays in this browser (localStorage) unless
// you export it. One key per dataset keeps writes small.

import { DEFAULT_RELIABILITY, SOURCE_IDS, mergeDataset, sanitizeDataset } from './model.js';
import { DEFAULT_SETTINGS } from './charge.js';

const KEY = 'wring:v1';
const mem = new Map();
const ls = typeof localStorage !== 'undefined' ? localStorage : { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };

const read = (k, fallback) => {
  try {
    const v = ls.getItem(`${KEY}:${k}`);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
};
// Browsers allow ~5 MB per site. Surface quota errors instead of failing silently.
export class StorageFullError extends Error {}
const write = (k, v) => {
  try {
    ls.setItem(`${KEY}:${k}`, JSON.stringify(v));
  } catch (e) {
    if (e?.name === 'QuotaExceededError' || e?.code === 22) throw new StorageFullError('Browser storage is full. Export a backup, then remove a device or older data.');
    throw e;
  }
};

export const store = {
  loadDatasets() {
    // re-sanitise on load: protects against data written by older versions or tampering
    return Object.fromEntries(SOURCE_IDS.map((s) => [s, read(`ds:${s}`, null)]).filter(([s, v]) => v && v.source === s).map(([s, v]) => [s, sanitizeDataset(v)]));
  },
  saveDataset(ds) {
    write(`ds:${ds.source}`, ds);
  },
  mergeDataset(ds) {
    const cur = read(`ds:${ds.source}`, null);
    // never mix demo and real data for one device
    const merged = mergeDataset(cur && !!cur.demo === !!ds.demo ? sanitizeDataset(cur) : null, sanitizeDataset(ds));
    if (!ds.demo) delete merged.demo;
    this.saveDataset(merged);
    // importing data for a device pairs it (it keeps its include/exclude choice)
    if (read('settings', {}).devices?.[ds.source]?.paired === false) this.setDevice(ds.source, { paired: true });
    return merged;
  },
  // Pairing and inclusion: settings.devices[id] = { paired, include } (see model.js)
  setDevice(source, patch) {
    const cur = read('settings', {});
    const devices = { ...(cur.devices || {}) };
    devices[source] = { ...(devices[source] || {}), ...patch };
    write('settings', { ...cur, devices });
  },
  removeDataset(source) {
    ls.removeItem(`${KEY}:ds:${source}`);
  },
  settings() {
    const s = read('settings', {});
    return {
      ...DEFAULT_SETTINGS,
      stepGoal: 8000,
      calibrate: true,
      ...s,
      weights: { ...DEFAULT_SETTINGS.weights, ...(s.weights || {}) },
      reliability: Object.fromEntries(SOURCE_IDS.map((id) => [id, { ...DEFAULT_RELIABILITY[id], ...(s.reliability?.[id] || {}) }])),
      latestFirmware: { ...(s.latestFirmware || {}) },
      devices: { ...(s.devices || {}) },
    };
  },
  rawTheme() { return read('settings', {}).theme ?? null; },
  saveSettings(patch) {
    const cur = read('settings', {});
    write('settings', { ...cur, ...patch });
  },
  // Secrets (an Oura access token) live in sessionStorage: gone when the tab
  // closes, never written to disk. The preferred route is server-side OAuth.
  secret(name) {
    try { return sessionStorage.getItem(`${KEY}:secret:${name}`); } catch { return null; }
  },
  setSecret(name, v) {
    try {
      ls.removeItem(`${KEY}:secret:${name}`); // clean up tokens saved by v0.1
      v ? sessionStorage.setItem(`${KEY}:secret:${name}`, v) : sessionStorage.removeItem(`${KEY}:secret:${name}`);
    } catch { /* storage unavailable */ }
  },
};
