// App shell cache so the waiter app opens even when the venue's internet drops.
// API calls are never cached; orders made offline are queued in localStorage by app.js.
const CACHE = 'sala-v4';
const SHELL = ['/app', '/static/app.js', '/static/ops1.js', '/static/ops2.js', '/static/ops3.js', '/static/app.css', '/static/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  // network first, cache fallback: staff always get the newest code when online
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
