// Change VERSION whenever you change any app file, so devices pick it up.
const VERSION = 'fergit-13';
const FILES = ['./', 'app.css', 'look.js', 'app.js', 'qrcode.js', 'manifest.webmanifest', 'icons/192.png', 'icons/512.png', 'icons/apple.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => /^(fergit|remember)-/.test(k) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(caches.open(VERSION).then(async c =>
    (await c.match(e.request.mode === 'navigate' ? './' : e.request)) || fetch(e.request)));
});
