// Lets the app open with no connection. Pages: network first, so updates show straight away.
// Built files have a hash in their name, so a cached copy is always the right one.
// All the apps share one web address, so caches are named after this app's folder and only those are tidied up.
const PREFIX = `offline:${new URL(self.registration.scope).pathname}:`;
const CACHE = `${PREFIX}v1`;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './manifest.webmanifest', './icon.svg'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  const keep = (res) => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(request.mode === 'navigate' ? './' : request, copy)));
    }
    return res;
  };
  if (request.mode === 'navigate') {
    e.respondWith(fetch(request).then(keep, () => caches.match('./', { cacheName: CACHE }).then((r) => r ?? Response.error())));
    return;
  }
  e.respondWith(caches.match(request, { cacheName: CACHE }).then((hit) => hit ?? fetch(request).then(keep)));
});
