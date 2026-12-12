// Wring service worker.
//  • Receives files shared into the installed app on Android ("Share → Wring").
//    The files are parked in a private cache, and the page imports them on the
//    Sources view, then deletes them. Nothing leaves the phone.
//  • Keeps an offline copy of the app shell (network first, so updates show
//    up straight away). API and auth calls are never cached.

const SHELL = 'wring-shell-v1';
const SHARE = 'wring-share';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL && k !== SHARE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(e.request));
    return;
  }
  if (e.request.method !== 'GET' || /\/(api|auth)\//.test(url.pathname)) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(e.request, copy));
      }
      return res;
    } catch {
      return (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('./index.html') : Response.error());
    }
  })());
});

async function receiveShare(request) {
  let n = 0;
  try {
    const form = await request.formData();
    const files = form.getAll('file').filter((f) => f && typeof f === 'object');
    const cache = await caches.open(SHARE);
    for (const k of await cache.keys()) await cache.delete(k);
    for (const f of files) {
      await cache.put(new URL(`./shared/${n++}`, self.location).href, new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name || `shared-${n}`) } }));
    }
  } catch {
    n = 0;
  }
  return Response.redirect(new URL(`./#sources?shared=${n}`, self.location).href, 303);
}
