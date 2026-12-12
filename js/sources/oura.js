// Oura Ring — cloud sync through the Oura API v2 (OAuth2; personal access tokens
// were retired in December 2025, and Gen3 rings need an active Oura Membership
// for API access).
// The Oura API does not allow direct browser calls (CORS), so requests go through
// Wring's local server (`npm start`), which forwards them with your token or the
// OAuth session it holds. Nothing is sent anywhere except api.ouraring.com.

import { emptyDataset } from '../core/model.js';
import { addDays, todayKey } from '../core/util.js';

async function getAll(path, params, token) {
  const out = [];
  let next = null;
  do {
    const q = new URLSearchParams({ ...params, ...(next ? { next_token: next } : {}) });
    const res = await fetch(`/api/oura${path}?${q}`, { headers: token ? { 'x-oura-token': token } : {} });
    if (res.status === 401) throw new Error('Oura rejected the credentials (401). Reconnect with Oura. Old personal access tokens no longer work.');
    if (res.status === 403) throw new Error('Oura refused access (403). Gen3 rings need an active Oura Membership for API access, and the app needs the right scopes.');
    if (res.status === 429) throw new Error('Oura rate limit reached (429). Try again in a few minutes.');
    if (!res.ok) throw new Error(`Oura ${path}: HTTP ${res.status}`);
    const body = await res.json();
    out.push(...(body.data || []));
    next = body.next_token;
  } while (next);
  return out;
}

export async function syncOura({ token, days = 90 } = {}) {
  const end = addDays(todayKey(), 1); // Oura end_date is exclusive for some collections
  const start = addDays(todayKey(), -days);
  const range = { start_date: start, end_date: end };
  const ds = { ...emptyDataset('oura'), route: 'oura-api' };

  const [sleep, readiness, activity, spo2, rings] = await Promise.all([
    getAll('/v2/usercollection/sleep', range, token),
    getAll('/v2/usercollection/daily_readiness', range, token),
    getAll('/v2/usercollection/daily_activity', range, token),
    getAll('/v2/usercollection/daily_spo2', range, token).catch(() => []),
    getAll('/v2/usercollection/ring_configuration', {}, token).catch(() => []),
  ]);

  const day = (d) => (ds.days[d] ??= {});

  // choose the main sleep period per day (long_sleep, else the longest)
  const main = {};
  for (const s of sleep) {
    const cur = main[s.day];
    const better = !cur || (s.type === 'long_sleep' && cur.type !== 'long_sleep') || (s.type === cur.type && (s.total_sleep_duration ?? 0) > (cur.total_sleep_duration ?? 0));
    if (better) main[s.day] = s;
  }
  for (const [d, s] of Object.entries(main)) {
    const m = day(d);
    if (s.total_sleep_duration != null) m.sleep_total = Math.round(s.total_sleep_duration / 60);
    if (s.deep_sleep_duration != null) m.sleep_deep = Math.round(s.deep_sleep_duration / 60);
    if (s.rem_sleep_duration != null) m.sleep_rem = Math.round(s.rem_sleep_duration / 60);
    if (s.efficiency != null) m.sleep_eff = s.efficiency;
    if (s.average_hrv != null) m.hrv = s.average_hrv;
    if (s.lowest_heart_rate != null) m.rhr = s.lowest_heart_rate;
    if (s.average_breath != null) m.resp = Math.round(s.average_breath * 10) / 10;
  }
  for (const r of readiness) {
    if (r.temperature_deviation != null) day(r.day).temp_dev = r.temperature_deviation;
    if (r.score != null) (ds.vendor[r.day] ??= {}).readiness = r.score;
  }
  for (const a of activity) {
    if (a.steps != null) day(a.day).steps = a.steps;
    if (a.active_calories != null) day(a.day).active_kcal = a.active_calories;
  }
  for (const s of spo2) {
    const avg = s.spo2_percentage?.average;
    if (avg) day(s.day).spo2 = Math.round(avg * 10) / 10;
  }

  const ring = rings.sort((a, b) => String(b.set_up_at).localeCompare(String(a.set_up_at)))[0];
  ds.device = {
    ...ds.device,
    model: ring ? `Oura Ring ${ring.hardware_type?.replace('gen', 'Gen') ?? ''} ${ring.design ?? ''}`.trim() : ds.device.model,
    firmware: ring?.firmware_version ?? null,
    // When the ring last synced to Oura's cloud isn't in the API; freshness is
    // judged from the newest day of data instead (see devicehealth.syncStatus).
    fetchedAt: new Date().toISOString(),
    extra: ring ? { color: ring.color, size: ring.size } : undefined,
  };
  return ds;
}

export async function serverStatus() {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (!res.ok) return { online: false };
    return { online: true, ...(await res.json()) };
  } catch {
    return { online: false };
  }
}
