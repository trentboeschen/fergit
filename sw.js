/* The app always opens from the copy kept here, so opening never waits for the network. Each time it opens or comes
   back, the files are compared with the server's in the background. app.js decides when it's fine to show new ones. */
const CACHE = 'fergit-files', STAMP = 'stamp';   // STAMP holds the time the files here last changed
const FILES = ['./', 'app.css', 'look.js', 'lucide.js', 'app.js', 'qrcode.js', 'manifest.webmanifest', 'logo/192.png', 'logo/512.png', 'logo/apple.png'];

const same = (a, b) => { const x = new Uint8Array(a), y = new Uint8Array(b); return x.length === y.length && x.every((v, i) => v === y[i]); };
/* 'no-cache' asks the server every time, but a file that hasn't changed isn't sent again. */
async function compare(cache, file) {
  const [now, old] = await Promise.all([fetch(new Request(file, { cache: 'no-cache' })), cache.match(file)]);
  const bytes = await now.clone().arrayBuffer(), page = /html/i.test(now.headers.get('Content-Type') || '');
  /* A host's own error or notice page can come with a 200. Keeping it would break the app offline. */
  if (!now.ok || (file === './' ? !new TextDecoder().decode(bytes).includes('app.js') : page)) throw new Error('Not an app file: ' + file);
  return old && same(bytes, await old.arrayBuffer()) ? null : [file, now];
}
/* All or nothing: if one file can't be had, the copy stays as it is. */
async function refresh() {
  const cache = await caches.open(CACHE), had = await cache.match('./');
  const changed = (await Promise.all(FILES.map(f => compare(cache, f)))).filter(Boolean);
  if (!changed.length) return;
  await Promise.all(changed.map(([f, r]) => cache.put(f, r)));
  if (had) await cache.put(STAMP, new Response(String(Date.now())));
}
/* Opening the app asks twice, once for the page and once from app.js, so one answer does for a few seconds. */
let running = null, last = 0;
const check = () => running = running || (Date.now() - last < 5000 ? Promise.resolve() : refresh().then(() => { last = Date.now(); }))
  .finally(() => { running = null; });
async function tell() {
  const at = await (await caches.open(CACHE)).match(STAMP);
  if (!at) return;
  const changed = Number(await at.text());
  for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ changed });
}

self.addEventListener('install', e => e.waitUntil(check().then(tell).then(() => self.skipWaiting())));
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => /^(fergit|remember)-/.test(k) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('message', e => { if (e.data === 'check') e.waitUntil(check().catch(() => {}).then(tell)); });
/* A reminder from api/cron.php. Newer iPhones could show it without this, others need it. */
self.addEventListener('push', e => {
  const { title, body, tag, navigate } = e.data.json().notification;
  e.waitUntil(self.registration.showNotification(title, { body, tag, icon: 'logo/192.png', data: navigate }));
});
/* An open app goes there by itself, which keeps what was being typed. */
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const to = e.notification.data;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async ([open]) => {
    if (!open) return self.clients.openWindow(to);
    open.postMessage({ go: new URL(to).hash });
    return open.focus();
  }));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), open = e.request.mode === 'navigate';
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(caches.open(CACHE).then(async c => (await c.match(open ? './' : e.request)) || fetch(e.request)));
  /* Checked from here too, so a broken app.js can still be replaced. */
  if (open) e.waitUntil(check().then(tell).catch(() => {}));
});
