'use strict';
/* ---------- small helpers ---------- */
const $ = id => document.getElementById(id);
const el = (tag, props, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat().filter(k => k != null && k !== false));
  return n;
};
const svg = (shapes, cls) => {
  const make = (tag, props, ...kids) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in props) n.setAttribute(k, props[k]); n.append(...kids); return n; };
  return make('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: cls }, ...shapes.map(([tag, props]) => make(tag, props)));
};
/* By its Lucide name, from lucide.js. Without that file the app still works, only bare. */
const icon = (name, cls = '') => svg((window.LUCIDE || {})[name] || [], ('i ' + cls).trim());
/* What kind of list something is or sits in, in that kind's color. */
const MARKS = { inbox: 'inbox', restock: 'shopping-cart', kit: 'list-checks', stash: 'lightbulb', car: 'car', group: 'folder' };
const mark = type => icon(MARKS[type], 'mark ' + type);
const uid = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
const norm = s => s.trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* ---------- links: shown as a readable name, stored as the full address ---------- */
const URLS = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
/* Text cut into plain strings and { url } parts. Punctuation after an address belongs to the sentence. */
function pieces(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(URLS)) {
    let url = m[0].replace(/[.,;:!?'’”*]+$/, '');
    while (url.endsWith(')') && url.split(')').length > url.split('(').length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
    if (!URL.canParse(href(url))) continue;
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push({ url }); at = m.index + url.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
const href = url => /^www\./i.test(url) ? 'https://' + url : url;
const urlsIn = text => pieces(text).filter(p => p.url).map(p => p.url);
/* The best name an address can give without visiting it: [name, site]. */
function nameOf(url) {
  const u = new URL(href(url)), site = u.hostname.replace(/^(www|m)\./, '');
  const plain = s => { try { return decodeURIComponent(s); } catch { return s; } };
  const q = u.searchParams.get('q') || u.searchParams.get('search_query');
  if (q) return [q, site];
  const parts = u.pathname.split('/').filter(Boolean).map(plain);
  for (const p of [...parts].reverse()) {
    if (/^[@+]/.test(p)) continue;
    const words = p.replace(/\.(html?|php|aspx?)$/i, '').split(/[-_+\s]+/).filter(w => w && !(/\d/.test(w) && w.length > 7));
    if (words.filter(w => /^\p{L}{2,}/u.test(w)).length < 2) continue;
    const name = words.join(' ');
    return [name[0].toUpperCase() + name.slice(1), site];
  }
  const path = [site, ...parts].join('/');
  return [path.length > 48 ? path.slice(0, 47) + '…' : path, ''];
}
const linkName = (i, url) => i.names && i.names[url] ? [i.names[url], new URL(href(url)).hostname.replace(/^(www|m)\./, '')] : nameOf(url);
/* An item as readable words, for messages, labels and finding. */
const say = i => i.kind === 'service' ? SERVICES[i.what][0] : pieces(i.text).map(p => p.url ? linkName(i, p.url)[0] : p).join('') || photoName(i);
/* A photo needs no name: the first line of its text will do. */
const photoName = i => { const t = (i.words || '').split('\n').map(s => s.trim()).find(Boolean) || 'Photo'; return t.length > 60 ? t.slice(0, 59) + '…' : t; };
/* An item as elements. Inside a button the links can't be links, so they are only text. */
const pretty = (i, live) => i.kind === 'service' ? [say(i)] : !i.text ? [photoName(i)] : pieces(i.text).flatMap(p => {
  if (!p.url) return p;
  const [name, site] = linkName(i, p.url);
  return [live ? el('a', { href: href(p.url), target: '_blank', rel: 'noopener noreferrer' }, name) : name, site && el('span', { class: 'site' }, ' ' + site)];
});

/* ---------- storage: everything in memory, mirrored to IndexedDB ---------- */
let index = null;       // lists and items grouped for drawing, rebuilt after any change
const recs = new (class extends Map { set(k, v) { index = null; return super.set(k, v); } })();
const meta = { token: '', since: 0, db: '', recent: [], push: '' };   // push: the time of day for reminders, '' while they are off here
let idb = null;
const tab = 'BroadcastChannel' in window ? new BroadcastChannel('fergit') : null;

/* 'remember' was the app's first name. Renaming this would strand lists already on a device. */
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('remember', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('recs', { keyPath: 'id' }); r.result.createObjectStore('meta'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const readAll = store => new Promise((ok, no) => {
  const t = idb.transaction(store), s = t.objectStore(store), keys = s.getAllKeys(), vals = s.getAll();
  t.oncomplete = () => ok(keys.result.map((k, i) => [k, vals.result[i]]));
  t.onerror = t.onabort = () => no(t.error);
});
function save(list) {
  if (!idb) return Promise.resolve();
  return hold(new Promise(ok => {
    const t = idb.transaction(['recs', 'meta'], 'readwrite');
    for (const r of list) t.objectStore('recs').put(r);
    for (const k in meta) t.objectStore('meta').put(meta[k], k);
    t.oncomplete = () => { tab && tab.postMessage(1); ok(); };
    t.onerror = t.onabort = () => { toast('This device could not save that. Is its storage full?'); ok(); };
  }));
}
async function load() {
  for (const [k, v] of await readAll('meta')) meta[k] = v;
  for (const [, r] of await readAll('recs')) { const h = recs.get(r.id); if (!h || r.updated >= h.updated) recs.set(r.id, r); }
}

/* ---------- photos: the item holds a small square, the picture itself is kept apart ----------
   Its own database, because a new version of the main one would hang behind any tab still open on the old app. */
let pics = null;
const openPics = () => pics = pics || new Promise((ok, no) => {
  const r = indexedDB.open('fergit-photos', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('bytes'); r.result.createObjectStore('sent'); };
  r.onsuccess = () => { r.result.onclose = () => pics = null; ok(r.result); };
  r.onerror = () => { pics = null; no(r.error); };
});
async function inPics(mode, fn) {
  const db = await openPics();
  return new Promise((ok, no) => {
    const t = db.transaction(['bytes', 'sent'], mode), r = fn(t.objectStore('bytes'), t.objectStore('sent'));
    t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error);
  });
}
/* Drawing it again makes it small, turns it upright, and drops the location the camera saved in it. */
async function shrink(file) {
  const img = new Image(), url = URL.createObjectURL(file);
  try {
    await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
    const W = img.naturalWidth, H = img.naturalHeight, side = Math.min(W, H), k = Math.min(1, 2000 / Math.max(W, H));
    const draw = (w, h, sx, sy, sw, sh) => {
      const c = el('canvas', { width: w, height: h }), x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.imageSmoothingQuality = 'high';
      x.drawImage(img, sx, sy, sw, sh, 0, 0, w, h); return c;
    };
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const blob = await new Promise(ok => draw(w, h, 0, 0, W, H).toBlob(ok, 'image/jpeg', .72));
    return { bytes: await blob.arrayBuffer(), photo: { w, h }, thumb: draw(120, 120, (W - side) / 2, (H - side) / 2, side, side).toDataURL('image/jpeg', .6) };
  } finally { URL.revokeObjectURL(url); }
}
async function addPhotos(files) {
  if (!files.length) return;
  /* Anything already typed goes with the photo, and says where it belongs. */
  const text = $('box').value, r = text.trim() ? resolve(text) : { list: getList(view.id) || getList(target), body: '' };
  const l = r.make ? newList('stash', r.make) : r.list, once = { ...onceFor(l), until: untilFor(l, true) }, out = [];
  $('box').value = ''; typed(); toast(files.length > 1 ? 'Saving ' + files.length + ' photos' : 'Saving photo');
  let wrong = '';
  for (const f of files) {
    let p; try { p = await shrink(f); } catch { wrong = 'This browser can’t open that picture.'; continue; }
    const i = newItem(l ? l.id : null, r.body, { ...once, photo: p.photo, thumb: p.thumb });
    try { await inPics('readwrite', bytes => { bytes.put(p.bytes, i.id); }); out.push(i); }
    catch { wrong = 'This device could not save that photo. Is its storage full?'; }
  }
  if (!out.length) { if (!$('box').value) $('box').value = text; typed(); return toast(wrong); }
  if (l) meta.recent = [l.id, ...meta.recent.filter(x => x !== l.id)].slice(0, 20);
  for (const i of out) landed.set(i.id, true);
  const undo = commit([...(r.make ? [l] : []), ...ticked(l, out)]);
  toast(wrong || (out.length > 1 ? out.length + ' photos' : r.body ? say(out[0]) : 'Photo') + ' added to ' + (l ? l.name : 'Inbox') + (once.once === 'next' ? ' for next time' : stays(once.until)), [['Undo', undo]]);
}
/* The full picture, from this device or else from the server. */
async function photoBytes(id) {
  const have = await inPics('readonly', bytes => bytes.get(id)).catch(() => null);
  if (have || !meta.token) return have;
  const got = await send('photo', JSON.stringify({ id })).then(r => r.arrayBuffer());
  await inPics('readwrite', (bytes, sent) => { bytes.put(got, id); sent.put(meta.db, id); }).catch(() => {});
  return got;
}
/* After a sync: send photos this server doesn't have, then fetch the newest unfinished ones so they open offline.
   'sent' holds the database id each photo went to, so a new server gets them all again. */
let moving = false, stuck = '';
const waits = new Map();
async function movePhotos() {
  if (moving || !meta.token || !meta.db) return;
  moving = true;
  try {
    const have = new Set(await inPics('readonly', bytes => bytes.getAllKeys())), old = Date.now() - 30 * 864e5;
    const sentIds = await inPics('readonly', (bytes, sent) => sent.getAllKeys()), sentTo = await inPics('readonly', (bytes, sent) => sent.getAll());
    const sent = new Map(sentIds.map((k, n) => [k, sentTo[n]]));
    const gone = [...have].filter(id => recs.has(id) && recs.get(id).deleted && recs.get(id).updated < old);
    if (gone.length) await inPics('readwrite', (bytes, s) => { for (const id of gone) { bytes.delete(id); s.delete(id); } });
    const live = [...recs.values()].filter(r => r.photo && !r.deleted).sort((a, b) => b.created - a.created);
    const todo = [...live.filter(r => have.has(r.id) && sent.get(r.id) !== meta.db), ...live.filter(r => !r.done && !away(r)).slice(0, 100).filter(r => !have.has(r.id))];
    let trouble = todo.length ? stuck : '';
    for (const { id } of todo) {
      if (Date.now() < (waits.get(id) || 0)) continue;
      try {
        if (have.has(id)) {
          const to = meta.db, bytes = await inPics('readonly', b => b.get(id));
          await send('photo-save&id=' + id, bytes, 'image/jpeg');
          await inPics('readwrite', (b, s) => { s.put(to, id); });
        } else if (await photoBytes(id)) have.add(id);
        trouble = '';
      } catch (e) {
        if (!e.status) throw e;
        waits.set(id, Date.now() + 60000);
        if (have.has(id)) trouble = e.message;
      }
    }
    /* A photo from a Shortcut has no preview yet. Make one, and send back a copy like the ones taken here. */
    for (const { id } of live.filter(r => !r.thumb && have.has(r.id))) {
      if (waits.get(id) === Infinity) continue;
      try {
        const p = await shrink(new Blob([await inPics('readonly', b => b.get(id))])), now = recs.get(id);
        if (now.deleted || now.thumb) continue;
        await inPics('readwrite', (b, s) => { b.put(p.bytes, id); s.delete(id); });
        write([{ ...now, photo: p.photo, thumb: p.thumb }]);
      } catch { waits.set(id, Infinity); }
    }
    stuck = trouble;
    if (state === 'ok' || state === 'error') setState(stuck ? 'error' : 'ok', stuck);
  } catch { /* offline: the next sync tries again */ }
  moving = false;
}

/* Every change goes through here. Returns a function that undoes it. */
function commit(changed) {
  const before = changed.map(c => [c.id, recs.get(c.id)]);
  write(changed);
  return () => write(before.map(([id, old]) => old || { ...recs.get(id), deleted: true }));
}
function write(changed) {
  const out = changed.map(c => {
    const have = recs.get(c.id);
    const r = { ...c, updated: Math.max(Date.now(), have ? have.updated + 1 : 0), dirty: true };
    recs.set(r.id, r); return r;
  });
  save(out); render(); soon();
}

/* ---------- how long a note stays ----------
   'until' is the last day a note shows, or '' to stay. Nothing is written when that day passes: each device works it out. */
const dayOf = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
const dayPlus = n => { const t = new Date(); return dayOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() + n)); };
/* The day turns over at 4 in the morning, so a note doesn't vanish on someone still up. */
const dayNow = () => dayOf(new Date(Date.now() - 4 * 36e5));
const asDate = day => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d); };
/* Checklists and restock lists have their own rhythm, so only the Inbox and ideas can expire. */
const canExpire = l => !l || l.type === 'stash';
let life = null, picking = false;   // what was chosen for the note being typed, null for the usual
const untilFor = (l, photo) => !canExpire(l) ? '' : life ?? (l || photo ? '' : dayPlus(0));
function untilWords(day) {
  const n = Math.round((asDate(day) - asDate(dayPlus(0))) / 864e5);
  return n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : asDate(day).toLocaleDateString(undefined, n < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
}
const LIVES = () => [['Today', dayPlus(0)], ['Keep', ''], ['3 days', dayPlus(3)], ['1 week', dayPlus(7)]];
/* A real date field lies over the label, because a phone only opens its picker for a tap on one. */
function dateButton(until, cls, set) {
  const own = until && !LIVES().some(([, d]) => d === until);
  return el('label', { class: 'date ' + cls + (own ? ' on' : '') }, cls !== 'chip' && icon('calendar'), own ? untilWords(until) : 'Date',
    el('input', { type: 'date', min: dayPlus(0), value: until || '', 'aria-label': 'Last day to show it',
      onclick: e => { try { e.target.showPicker(); } catch { /* the tap itself opens it */ } },
      onchange: e => { const v = e.target.value; if (v >= dayPlus(0)) { e.target.blur(); set(v); } } }));
}
/* Why and when something left the everyday lists, or null while it is still in them. */
function away(r) {
  if (r.archived) return { at: r.archived, why: 'Archived' };
  if (r.kind === 'list') return null;
  const l = getList(r.list);
  if (!l && r.done) return { at: r.done, why: 'Done' };
  return r.until && canExpire(l) && r.until < dayNow() ? { at: +asDate(r.until) + 864e5, why: 'Expired', day: r.until } : null;
}
/* A one-off extra from an earlier run. It stays with its checklist too, to notice what is often added. */
const pastExtra = i => { const l = getList(i.list); return l && l.type === 'kit' && i.once && i.once !== 'next' && i.once !== l.run ? { at: i.once, why: 'Used' } : null; };

/* ---------- lists and items ---------- */
const TYPES = {
  restock: ['Shopping', 'Things you buy again, the most often checked first.'],
  kit: ['Checklist', 'The same things each time. Starts fresh every use.'],
  stash: ['Ideas', 'Saved for a person, event or someday.'],
  car: ['Vehicle', 'Oil changes and other service, with a reminder for the next.'],
};
function grouped() {
  if (index) return index;
  const all = [], items = new Map(), services = new Map(), archive = [], tally = new Map();
  for (const r of recs.values()) {
    if (r.deleted || r.kind === 'group') continue;
    if (r.kind === 'check') {
      const t = tally.get(r.item);
      if (!t) tally.set(r.item, { n: 1, last: r }); else { t.n++; if (r.at > t.last.at) t.last = r; }
      continue;
    }
    const gone = away(r), old = gone || (r.kind === 'item' && pastExtra(r));
    if (old) archive.push({ r, ...old });
    if (gone) continue;
    if (r.kind !== 'service') all.push(r);
    else if (services.has(r.list)) services.get(r.list).push(r); else services.set(r.list, [r]);
  }
  for (const i of all) {
    if (i.kind !== 'item') continue;
    const id = getList(i.list) ? i.list : null;
    items.has(id) ? items.get(id).push(i) : items.set(id, [i]);
  }
  for (const group of items.values()) group.sort((a, b) => a.order - b.order);
  for (const group of services.values()) group.sort((a, b) => b.day.localeCompare(a.day) || b.created - a.created);
  return index = { lists: all.filter(r => r.kind === 'list').sort((a, b) => a.created - b.created), items, services, tally, archive: archive.sort((a, b) => b.at - a.at) };
}
const lists = () => [...grouped().lists];
const getList = id => { const l = id && recs.get(id); return l && !l.deleted && !l.archived ? l : null; };
/* A category exists while a list is in it, so there is never an empty one to tidy up. */
const groupOf = l => { const g = l && l.group && recs.get(l.group); return g && !g.deleted ? g : null; };
const groups = () => [...new Set(lists().map(groupOf).filter(Boolean))].sort((a, b) => a.created - b.created);
const inGroup = g => lists().filter(l => groupOf(l) === g);
const upFrom = l => groupOf(l) ? '#/g/' + l.group : '#/';
const itemsOf = id => [...(grouped().items.get(id) || [])];
const normed = new WeakMap();   // records are replaced, never edited, so this can't go stale
const itemKey = i => { let k = normed.get(i); if (k == null) normed.set(i, k = norm(i.text)); return k; };
const findable = new WeakMap();
const findKey = i => { let k = findable.get(i); if (k == null) findable.set(i, k = i.kind === 'service' ? norm([say(i), ...i.extras, i.note].join(' ')) : i.photo ? norm(['photo', say(i), i.text, i.words || ''].join(' ')) : urlsIn(i.text).length ? norm(say(i)) + ' ' + itemKey(i) : itemKey(i)); return k; };
const kitItems = l => itemsOf(l.id).filter(i => !i.once || i.once === (l.run || 'next'));
const kitLeft = l => kitItems(l).filter(i => i.done !== l.run);
const openItems = l => l.type === 'kit' ? (l.run ? kitLeft(l) : kitItems(l)) : itemsOf(l.id).filter(i => !i.done);

let lastOrder = 0;
const newItem = (list, text, more) => {
  lastOrder = Math.max(Date.now(), lastOrder + 1);
  return { id: uid(), kind: 'item', list, text, created: Date.now(), order: lastOrder, done: 0, ...more };
};
const newList = (type, name, more) => ({ id: uid(), kind: 'list', type, name, created: Date.now(), run: 0, ...more });

/* ---------- check-offs: each one is its own record, so two devices never overwrite each other's count ----------
   On a shopping list 'at' is when it was ticked as needed and 'got' when it was bought. Older ones are only in item.bought. */
const check = (i, more) => ({ id: uid(), kind: 'check', item: i.id, list: i.list, at: Date.now(), got: 0, ...more });
const lastCheck = i => (grouped().tally.get(i.id) || {}).last;
const times = i => (i.bought || []).length + (grouped().tally.get(i.id) || { n: 0 }).n;
const lastTime = i => Math.max(0, (i.bought || []).at(-1) || 0, (lastCheck(i) || { at: 0 }).at);
/* Anything newly put on a shopping list is needed, so it counts as ticked. */
const ticked = (l, items) => l && l.type === 'restock' ? items.flatMap(i => [i, check(i)]) : items;
const dayStart = () => +asDate(dayNow()) + 4 * 36e5;
/* The order is worked out when a list is opened and then holds still, so rows don't move under a tapping finger. */
let ranked = null;
function byTimes(l) {
  const items = itemsOf(l.id);
  if (!ranked || ranked.id !== l.id) ranked = { id: l.id, at: new Map([...items].sort((a, b) => times(b) - times(a) || lastTime(b) - lastTime(a) || a.order - b.order).map((i, n) => [i.id, n])) };
  const at = i => ranked.at.get(i.id) ?? -1;
  return items.sort((a, b) => at(a) - at(b) || b.created - a.created || b.order - a.order);
}

/* ---------- vehicles: each service done is its own record ----------
   'day' is when it was done, 'miles' the mileage (0 if not given), 'extras' what else was done and 'next' the reminder ('' for none).
   Only the newest of a kind reminds, so recording a service also settles the reminder before it. */
const SERVICES = {   // name, icon, months until the next one, what is often done along with it
  oil: ['Oil change', 'droplet', 6, ['Oil filter', 'Engine air filter', 'Cabin air filter', 'Wiper blades', 'Washer fluid', 'Coolant check', 'Brake fluid check', 'Tire pressure', 'Battery test', 'Belts and hoses check']],
  tires: ['Tire rotation', 'circle-dot', 6, ['Tire balancing', 'Wheel alignment', 'Tire pressure', 'Tread depth check', 'Flat repair', 'New tires', 'Brake inspection', 'Brake pads']],
  general: ['General maintenance', 'wrench', 0, ['Engine air filter', 'Cabin air filter', 'Wiper blades', 'Battery', 'Lights and bulbs', 'Spark plugs', 'Belts and hoses', 'Brake inspection', 'Brake pads', 'Brake fluid', 'Coolant flush', 'Transmission fluid', 'Power steering fluid', 'Differential fluid', 'Fuel filter', 'Wheel alignment', 'State inspection']],
};
const servicesOf = id => grouped().services.get(id) || [];
/* The same day some months on, or the last one of a shorter month. */
function monthsOn(day, n) { const d = asDate(day), end = new Date(d.getFullYear(), d.getMonth() + n + 1, 0); return dayOf(new Date(end.getFullYear(), end.getMonth(), Math.min(d.getDate(), end.getDate()))); }
const dayText = day => asDate(day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: day.slice(0, 4) === dayPlus(0).slice(0, 4) ? undefined : 'numeric' });
const milesText = n => n.toLocaleString() + ' mi';
const doneAt = s => dayText(s.day) + (s.miles ? ' · ' + milesText(s.miles) : '');
const alsoDone = s => [...s.extras, s.note].filter(Boolean).join(', ');
/* The newest of each kind that has a reminder, with the days left until it. */
const dues = l => Object.keys(SERVICES).map(what => servicesOf(l.id).find(s => s.what === what)).filter(s => s && s.next).map(s => ({ s, days: Math.round((asDate(s.next) - asDate(dayPlus(0))) / 864e5) }));

/* Same ids on every device, dated 1, so a synced copy always wins over a fresh one. */
function seed() {
  const s = [
    { id: 'seed-out', kind: 'list', type: 'kit', name: 'Heading out', created: 1, run: 0 },
    { id: 'seed-shop', kind: 'list', type: 'restock', name: 'Groceries', created: 2, run: 0 },
    ...['Phone', 'Keys', 'Wallet', 'Water bottle'].map((text, i) => ({ id: 'seed-i' + i, kind: 'item', list: 'seed-out', text, created: 1, order: i, done: 0 })),
  ].map(r => ({ ...r, updated: 1, dirty: true }));
  s.forEach(r => recs.set(r.id, r)); save(s);
}

/* ---------- dates ---------- */
function nextDate(l) {
  if (!l.date) return null;
  const [y, m, d] = l.date.split('-').map(Number);
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let when = new Date(y, m - 1, d);
  if (l.yearly && when < today) { when = new Date(today.getFullYear(), m - 1, d); if (when < today) when = new Date(today.getFullYear() + 1, m - 1, d); }
  return { when, days: Math.round((when - today) / 864e5) };
}
const dayWords = n => n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : n < 0 ? 'Past' : 'In ' + plural(n, 'day');
const dateWords = d => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/* ---------- capture ---------- */
let target = null;      // list chosen with a chip
let kitMode = '';       // 'always' or 'once' while looking at a checklist

function findList(words, only) {
  const toks = norm(words).split(' ').filter(t => t && t !== 'for');
  if (!toks.length) return null;
  const pool = lists().filter(l => !only || l.type === only);
  return pool.find(l => norm(l.name) === norm(words)) ||
    pool.filter(l => { const w = norm(l.name).split(' '); return toks.every(t => w.some(x => x.startsWith(t))); })
      .sort((a, b) => a.name.length - b.name.length)[0] || null;
}
/* Works out where the text belongs: "gift sam: headphones", "groceries: milk", or a known grocery. */
function resolve(text) {
  text = text.trim();
  const m = text.match(/^([^:]{0,39}[^:\d\s])\s*:(?!\/\/)\s*(.+)$/);
  if (m) {
    const gift = m[1].match(/^gifts?\s+(?:for\s+)?(.+)$/i);
    const l = findList(m[1]) || (gift && findList(gift[1], 'stash'));
    if (l) return { list: l, body: m[2] };
    if (gift) return { make: 'Gifts for ' + gift[1].replace(/(^|\s)\S/g, c => c.toUpperCase()), body: m[2] };
  }
  const here = getList(view.id) || getList(target);
  if (here) return { list: here, body: text };
  const shops = lists().filter(l => l.type === 'restock');
  const known = split(text).map(t => norm(amount(t).t)).map(t => shops.filter(l => itemsOf(l.id).some(i => itemKey(i) === t)));
  if (known.length && known.every(k => k.length === 1 && k[0] === known[0][0])) return { list: known[0][0], body: text };
  return { list: null, body: text, prefix: m && m[1].trim(), rest: m && m[2] };
}
/* "milk x2" and "2x milk" say how many. A bare number stays in the name, because of things like "7 Up" and "2% milk". */
function amount(t) {
  const m = t.match(/^(?<n>\d{1,3})[x×]\s+(?<t>.+)$/i) || t.match(/^(?<t>.+?)\s+[x×](?<n>\d{1,3})$/i), n = m ? +m.groups.n : 0;
  return n ? { t: m.groups.t, n } : { t, n: 0 };
}
const many = i => i.qty > 1 ? ' ×' + i.qty : '';
/* Commas inside an address don't separate things. */
const split = s => pieces(s).map(p => p.url ? p.url.replace(/,/g, '\0') : p).join('').split(/,\s+|,(?=\D)|\n/).map(t => t.replace(/\0/g, ',').trim()).filter(Boolean);

/* On a checklist, whether something new is for every time or only for one. */
const onceFor = l => l && l.type === 'kit' && !(view.id === l.id && (kitMode || (l.run ? 'once' : 'always')) === 'always') ? { once: l.run || 'next' } : {};
const shared = {};      // titles that came along with a shared address
const stays = until => !until ? '' : until === dayPlus(0) ? ' for today' : ' until ' + dateWords(asDate(until));
/* 'pick' is an existing item tapped while typing: it takes the place of the last thing typed. */
function capture(text, force, pick) {
  if (!text.trim()) return;
  $('box').value = '';
  let r = force ? { list: force, body: (x => x.list === force ? x.body : text.trim())(resolve(text)) } : resolve(text);
  const out = [];
  let l = r.list;
  if (r.make) { l = newList('stash', r.make); out.push(l); }
  const until = untilFor(l), chosen = life || '';
  const isStash = l && l.type === 'stash';
  const parts = isStash ? [r.body] : split(r.body);
  if (pick) { const { n } = isStash ? { n: 0 } : amount(parts.at(-1)); parts.splice(-1, 1, pick.text); r.body = parts.join(', '); if (n) parts[parts.length - 1] += ' x' + n; }
  let already = 0; const kept = [], changed = [];   // changed: already there, only how many is new
  for (const part of parts) {
    const { t, n } = l && !isStash ? amount(part) : { t: part, n: 0 }, qty = n ? { qty: n } : {};
    const mine = l ? itemsOf(l.id) : [];
    if (l && l.type === 'restock') {
      /* Something archived from this list comes back with its history instead of starting again from nothing. */
      const same = mine.find(i => itemKey(i) === norm(t)) || [...recs.values()].find(i => i.kind === 'item' && i.list === l.id && i.archived && !i.deleted && itemKey(i) === norm(t));
      if (same) { landed.set(same.id, !!same.archived); if (same.done || same.archived) out.push({ ...same, done: 0, archived: 0, ...qty }); else if (n && n !== (same.qty || 1)) changed.push({ ...same, ...qty }); else already++; continue; }
      if (kept.includes(norm(t))) continue;
    }
    const usual = l && l.type === 'kit' && kitItems(l).find(i => norm(i.text) === norm(t));
    if (usual) { landed.set(usual.id, false); if (n && n !== (usual.qty || 1)) changed.push({ ...usual, ...qty }); else already++; continue; }
    const more = { ...onceFor(l), until, ...qty };
    kept.push(norm(t));
    const url = urlsIn(t).find(u => shared[u]);
    if (url) more.names = { [url]: shared[url] };
    if (pick && pick.names && t === pick.text) more.names = pick.names;
    out.push(newItem(l ? l.id : null, t, more));
  }
  if (l) meta.recent = [l.id, ...meta.recent.filter(x => x !== l.id)].slice(0, 20);
  const where = l ? l.name : 'Inbox';
  if (!out.length && !changed.length) { save([]); toast((parts.length > 1 ? 'Those are' : 'That is') + ' already on ' + where); return render(); }
  for (const o of out) if (o.kind === 'item' && !landed.has(o.id)) landed.set(o.id, true);
  sentOff();
  const undo = commit([...out.filter(o => o.kind === 'list'), ...ticked(l, out.filter(o => o.kind === 'item')), ...changed]);
  const items = [...out.filter(o => o.kind === 'item'), ...changed];
  const acts = [['Undo', undo]];
  let msg = (items.length > 1 ? items.length + ' things added to ' : say(items[0]) + many(items[0]) + (out.length ? ' added to ' : ' on ')) + where;
  if (l && l.type === 'kit' && !l.run && items.some(i => i.once)) msg += ' for next time';
  else if (items.length) msg += stays(items[0].until);
  if (parts.length > 1) acts.unshift(['Keep as one', () => { undo(); commit(ticked(l, [newItem(l ? l.id : null, r.body, { until, ...(items[0].once ? { once: items[0].once } : {}) })])); }]);
  else if (r.prefix) acts.unshift(['New list “' + r.prefix + '”', () => { undo(); const n = newList('stash', r.prefix); commit([n, newItem(n.id, r.rest, { until: chosen })]); }]);
  else if (l && l.type === 'kit' && items[0].once) {
    const past = itemsOf(l.id).filter(i => i.once && i.once !== items[0].once && norm(i.text) === norm(items[0].text));
    if (past.length >= 2) { msg = 'You often add ' + say(items[0]); acts.unshift(['Always include it', () => commit([{ ...recs.get(items[0].id), once: 0 }])]); }
  } else if (until && !l) acts.unshift(['Keep', () => { const back = commit(items.map(i => ({ ...recs.get(i.id), until: '' }))); toast(say(items[0]) + ' stays until you archive it', [['Undo', back]]); }]);
  toast(msg, acts);
}

/* ---------- checking things off ---------- */
function toggle(i) {
  const l = getList(i.list), now = Date.now(), last = lastCheck(i);
  if (l && l.type === 'kit') {
    if (i.done !== l.run) commit([{ ...i, done: l.run }, check(i, { at: now, got: now, qty: i.qty || 1 })]);
    else commit([{ ...i, done: 0 }, ...(last && last.at >= l.run ? [{ ...last, deleted: true }] : [])]);
    return;
  }
  /* Tapping again takes it back, so shopping lists need no message. */
  if (l && l.type === 'restock') { commit(view.shop ? gotIt(i, now) : needIt(i, now)); return; }
  const undo = commit([{ ...i, done: i.done ? 0 : now }]);
  if (!i.done) toast(say(i) + ' done', [['Undo', undo]]);
}
/* Unticking on the same day was a slip and doesn't count. Later than that, it was really needed once. */
const needIt = (i, now) => { const last = lastCheck(i); return i.done ? [{ ...i, done: 0 }, check(i, { at: now })] : [{ ...i, done: now }, ...(last && !last.got && last.at >= dayStart() ? [{ ...last, deleted: true }] : [])]; };
const gotIt = (i, now) => { const last = lastCheck(i); return i.done ? [{ ...i, done: 0 }, ...(last && last.got ? [{ ...last, got: 0 }] : [])] : [{ ...i, done: now }, last && !last.got ? { ...last, got: now, qty: i.qty || 1 } : check(i, { got: now, qty: i.qty || 1 })]; };
const setQty = (id, n) => commit([{ ...recs.get(id), qty: Math.min(999, Math.max(1, n)) }]);
function startKit(l) {
  const run = Date.now();
  commit([{ ...l, run }, ...itemsOf(l.id).filter(i => i.once === 'next').map(i => ({ ...i, once: run }))]);
  location.hash = '#/l/' + l.id;
}
function finishKit(l) {
  const undo = commit([{ ...l, run: 0 }]);
  toast(l.name + ' finished', [['Undo', undo]]);
  location.hash = '#/';
}

/* ---------- finding: the box that saves also finds, as you type ---------- */
let finding = false, reveal = null;
const words = text => norm(text).split(' ').filter(Boolean);
const has = (key, t) => (' ' + key).includes(' ' + t);
/* Every word has to be there, and at least one of them in the note itself rather than its list's name. */
const fits = (i, name, toks) => { const mine = toks.filter(t => has(findKey(i), t)); return mine.length > 0 && toks.every(t => mine.includes(t) || has(name, t)); };
function matches(text) {
  const toks = words(text), all = lists();
  if (toks.join('').length < 2) return [];
  const found = [...groups(), ...all].filter(l => toks.every(t => has(norm(l.name), t)));
  for (const l of [null, ...all]) {
    const name = l ? norm(l.name) : '', items = !l ? itemsOf(null) : l.type === 'kit' ? kitItems(l)  : l.type === 'car' ? [...itemsOf(l.id), ...servicesOf(l.id)] : itemsOf(l.id);
    for (const i of items) if (fits(i, name, toks)) found.push(i);
  }
  const put = r => r.kind === 'item' && r.done ? 1 : 0;
  return found.sort((a, b) => put(a) - put(b)).slice(0, 12);
}
/* While adding to a list: things already on any list, to add with a tap. What is open on this list is left to Found. */
function options(text) {
  if (!text.trim()) return null;
  const r = resolve(text), l = r.list;
  if (!l || (r.body === text.trim() && l.id !== view.id && l.id !== target)) return null;
  const toks = words(l.type === 'stash' ? r.body : amount(split(r.body).pop() || '').t), by = new Map();
  if (!toks.length) return null;
  const here = new Set((l.type === 'restock' ? openItems(l) : l.type === 'kit' ? kitItems(l) : itemsOf(l.id)).map(itemKey));
  for (const x of lists()) for (const i of x.type === 'kit' ? kitItems(x) : itemsOf(x.id)) {
    const k = itemKey(i);
    if (i.photo || here.has(k) || !toks.every(t => has(findKey(i), t))) continue;
    const o = by.get(k) || { i, n: 0, on: [], key: k };
    o.n += times(i); if (!o.on.includes(x.name)) o.on.push(x.name); by.set(k, o);
  }
  const starts = o => o.key.startsWith(toks.join(' ')) ? 1 : 0;
  const all = [...by.values()].sort((a, b) => starts(b) - starts(a) || b.n - a.n || a.key.length - b.key.length).slice(0, 8);
  return all.length ? { l, all } : null;
}
const optionRow = (l, o) => el('div', { class: 'row' }, el('button', { type: 'button', class: 'go pad', 'data-k': 'o' + o.i.id,
  onpointerdown: e => { if (document.activeElement === $('box')) e.preventDefault(); },
  onclick: () => { capture($('box').value, l, o.i); $('box').focus(); } }, icon('plus', 'mark'), el('span', {}, pretty(o.i), el('small', {}, o.on.join(', ')))));
function results() {
  const text = $('box').value, add = options(text), keys = new Set(add ? add.all.map(o => o.key) : []);
  const found = matches(text).filter(r => r.kind !== 'item' || !keys.has(itemKey(r)));
  return [add && block('Add to ' + add.l.name, add.all.map(o => optionRow(add.l, o))), found.length > 0 && block('Found', found.map(matchRow))].filter(Boolean);
}
function openMatch(r) {
  $('box').value = '';
  if (r.kind === 'group') { if (view.group === r.id) route(); else location.hash = '#/g/' + r.id; return; }
  const id = r.kind === 'list' ? r.id : getList(r.list) ? r.list : null;
  if (!id) { render(); return editItem(r); }
  reveal = r.kind === 'list' ? null : r;
  if (location.hash === '#/l/' + id) route(); else location.hash = '#/l/' + id;
}
const matchRow = r => {
  if (r.kind === 'group') return groupRow(r);
  const l = r.kind === 'list' ? r : getList(r.list);
  return el('div', { class: 'row' }, el('button', { type: 'button', class: 'go pad', onclick: () => openMatch(r), 'data-k': 'm' + r.id },
    mark(l ? l.type : 'inbox'), el('span', {}, r.kind === 'list' ? r.name : pretty(r), r.kind !== 'list' && el('small', {}, l ? l.name : 'Inbox', r.kind === 'service' && ' · ' + doneAt(r)))),
    r.thumb && el('button', { type: 'button', class: 'thumb', 'aria-label': 'Open photo ' + say(r), onclick: () => editItem(r) }, el('img', { src: r.thumb, alt: '' })));
};
function typed() {
  const main = $('main'), found = results();
  if (found.length) { main.replaceChildren(...found); main.scrollTop = 0; finding = true; }
  else if (finding) return render();
  if ($('box').value) unfold(true);
  drawChips();
}

/* ---------- drawing ---------- */
let view = { name: 'home', id: null }, drawn = '';
const aside = () => view.name === 'settings' || view.name === 'archive';   // pages without the box
const btnIcon = (name, label, fn, k) => el('button', { type: 'button', class: 'icon', 'aria-label': label, onclick: fn, 'data-k': k }, icon(name));

/* How many, on a shopping list. It keeps its place while hidden, so ticking a row doesn't move the others. */
const stepper = (i, how) => el('span', { class: 'qty' + how },
  i.qty > 1 && btnIcon('minus', 'Fewer ' + say(i), () => setQty(i.id, recs.get(i.id).qty - 1), 'q-' + i.id), i.qty > 1 && el('b', {}, i.qty),
  btnIcon('plus', 'More ' + say(i), () => setQty(i.id, (recs.get(i.id).qty || 1) + 1), 'q+' + i.id));

function itemRow(i, l, opts = {}) {
  const type = l ? l.type : 'inbox';
  const on = type === 'kit' ? !!l.run && i.done === l.run : type === 'restock' && !opts.shop ? !i.done : !!i.done;
  const idle = type === 'kit' && !l.run;
  const struck = on && !(type === 'restock' && !opts.shop);   // ticked as needed is not crossed out
  const tag = i.once ? (idle ? 'next time only' : 'just this time') : opts.tag;
  const linked = urlsIn(i.text).length > 0, k = 't' + i.id;
  const label = el('span', { class: 'label' }, pretty(i, true), tag && el('small', {}, tag)), last = i.until && canExpire(l) ? el('span', { class: 'until' }, untilWords(i.until)) : i.qty > 1 && type !== 'restock' ? el('span', { class: 'until' }, '×' + i.qty) : null;
  const act = () => idle ? editItem(i) : toggle(recs.get(i.id));
  const box = { type: 'button', role: 'checkbox', 'aria-checked': String(on), 'data-k': k }, tick = () => el('span', { class: 'tick' }, icon('check'));
  return el('div', { class: `row ${type}${struck ? ' on' : on ? ' want' : ''}`, 'data-r': i.id },
    /* A link can't sit inside a button, so here the row is a plain box: the link opens, the rest checks it off. */
    linked ? el('div', { class: 'go', onclick: e => e.target.closest('a') || act(), ...(idle ? { tabindex: -1, 'data-k': k } : {}) }, !idle && el('button', { ...box, 'aria-label': say(i) }, tick()), label, last)
      : idle ? el('button', { type: 'button', class: 'go', onclick: act, 'data-k': k }, label, last)
        : el('button', { ...box, class: 'go', onclick: act }, tick(), label, last),
    type === 'restock' && stepper(i, struck ? ' got' : on || opts.shop ? '' : ' off'),
    i.photo ? el('button', { type: 'button', class: 'thumb', 'aria-label': 'Open photo ' + say(i), onclick: () => editItem(i), 'data-k': 'e' + i.id }, el('img', { src: i.thumb, alt: '' }))
      : btnIcon('ellipsis', 'Edit ' + say(i), () => editItem(i), 'e' + i.id));
}
const block = (title, rows, side) => el('section', { 'data-r': title || 'all' }, title && el('h2', {}, title, side), el('div', { class: 'rows', 'data-r': 'rows' }, rows));
const progress = l => { const n = kitItems(l).length, b = el('i'); b.style.width = (n ? 100 * (n - kitLeft(l).length) / n : 0) + '%'; return el('div', { class: 'bar kit', 'data-bar': l.id }, b); };

const listRow = l => el('div', { class: 'row', 'data-r': l.id },
  el('button', { type: 'button', class: 'go', onclick: () => location.hash = '#/l/' + l.id, 'data-k': 'l' + l.id },
    mark(l.type), el('span', {}, l.name), el('span', { class: 'count' }, openItems(l).length || '')),
  l.type === 'kit' && !l.run && el('button', { type: 'button', class: 'btn small', 'aria-label': 'Start ' + l.name, onclick: () => startKit(l) }, icon('play'), 'Start'));
/* The number is what there is to get in all its shopping lists. */
const groupRow = g => el('div', { class: 'row', 'data-r': g.id },
  el('button', { type: 'button', class: 'go', onclick: () => openMatch(g), 'data-k': 'g' + g.id }, mark('group'), el('span', {}, g.name),
    el('span', { class: 'count' }, inGroup(g).filter(l => l.type === 'restock').reduce((n, l) => n + openItems(l).length, 0) || '', icon('chevron-right'))));
const drawGroup = g => [inGroup(g).length > 0 && block('', inGroup(g).map(listRow)),
  el('button', { type: 'button', class: 'btn wide', onclick: () => editList(null, g) }, icon('plus'), 'New list')].filter(Boolean);

function drawHome() {
  const out = [], all = lists();
  for (const l of all.filter(l => l.type === 'kit' && l.run)) {
    const left = kitLeft(l);
    out.push(el('section', { 'data-r': 'k' + l.id },
      el('h2', {}, el('button', { type: 'button', class: 'plain', onclick: () => location.hash = '#/l/' + l.id }, l.name), el('span', { class: 'note' }, left.length ? left.length + ' left' : 'All set')),
      progress(l),
      left.length ? el('div', { class: 'rows', 'data-r': 'rows' }, left.map(i => itemRow(i, l)))
        : el('button', { type: 'button', class: 'btn main wide', onclick: () => finishKit(l) }, icon('check-check'), 'Finish')));
  }
  /* Notes with a last day come first, so the ones that stay can pile up without burying them. */
  const inbox = itemsOf(null), stacks = [inbox.filter(i => i.until), inbox.filter(i => !i.until)].filter(g => g.length);
  if (stacks.length) out.push(el('section', { 'data-r': 'inbox' }, el('h2', {}, 'Inbox'), stacks.map(g => el('div', { class: 'rows', 'data-r': g[0].until ? 'dated' : 'kept' }, g.map(i => itemRow(i, null))))));
  /* A date for ideas goes by, but a service stays here until it is done. */
  const coming = [...all.filter(l => l.type === 'stash').map(l => [l, nextDate(l)]).filter(([, d]) => d && d.days >= 0).map(([l, d]) => ({ l, days: d.days, id: 'c' + l.id, name: l.name, small: dayWords(d.days) + ', ' + plural(openItems(l).length, 'idea') + ' saved' })),
    ...all.filter(l => l.type === 'car').flatMap(l => dues(l).map(({ s, days }) => ({ l, days, id: 'c' + l.id + s.what, name: say(s), small: [l.name + ' · ', dueText(s, days)] })))].filter(c => c.days <= 28).sort((a, b) => a.days - b.days);
  if (coming.length) out.push(block('Coming up', coming.map(({ l, id, name, small }) => el('div', { class: 'row', 'data-r': id },
    el('button', { type: 'button', class: 'go pad', onclick: () => location.hash = '#/l/' + l.id }, mark(l.type), el('span', {}, name, el('small', {}, small)))))));
  out.push(block('Lists', [...groups().map(groupRow), ...all.filter(l => !groupOf(l) && !(l.type === 'kit' && l.run)).map(listRow)],
  el('button', { type: 'button', onclick: () => editList(null) }, icon('plus'), 'New list')));
  return out;
}

const dueText = (s, days) => days < 0 ? el('span', { class: 'late' }, 'Was due ' + dayText(s.next)) : days <= 28 ? 'Due ' + (days < 2 ? dayWords(days).toLowerCase() : dayWords(days).replace('In', 'in')) : 'Due ' + dayText(s.next);
/* The three services with when each is due, what is still to do, and everything that was done. */
function drawCar(l) {
  const all = servicesOf(l.id), due = new Map(dues(l).map(d => [d.s.what, d])), open = openItems(l);
  return [block('Record a service', Object.entries(SERVICES).map(([what, [name, pic]]) => {
    const last = all.find(s => s.what === what), d = due.get(what);
    return el('div', { class: 'row', 'data-r': what }, el('button', { type: 'button', class: 'go pad', onclick: () => editService({ list: l.id, what }), 'data-k': 'w' + what },
      icon(pic, 'mark car'), el('span', {}, name, el('small', {}, last ? 'Last ' + doneAt(last) : 'None recorded yet'), d && el('small', { class: 'due' }, dueText(d.s, d.days))), icon('plus', 'end')));
  })),
  open.length > 0 && block('To do', open.map(i => itemRow(i, l))),
  all.length > 0 && block('History', all.map(s => el('div', { class: 'row', 'data-r': s.id }, el('button', { type: 'button', class: 'go pad', onclick: () => editService(s), 'data-k': 't' + s.id },
    icon(SERVICES[s.what][1], 'mark car'), el('span', {}, say(s), el('small', {}, doneAt(s)), alsoDone(s) && el('small', {}, alsoDone(s)))))))].filter(Boolean);
}

function drawList(l) {
  const out = [], mine = l.type === 'kit' ? kitItems(l) : itemsOf(l.id);
  if (l.type === 'kit') {
    if (l.run) {
      const left = kitLeft(l).length, old = new Date(l.run).toDateString() !== new Date().toDateString();
      out.push(el('h2', {}, left ? left + ' left' : 'That’s everything', old && el('span', { class: 'note' }, 'Started ' + dateWords(new Date(l.run)))), progress(l));
      if (mine.length) out.push(block('', mine.map(i => itemRow(i, l))));
      out.push(el('button', { type: 'button', class: 'btn wide' + (left ? '' : ' main'), onclick: () => finishKit(l) }, icon('check-check'), 'Finish'));
    } else {
      out.push(el('section', {}, el('button', { type: 'button', class: 'btn main wide', onclick: () => startKit(l) }, icon('play'), 'Start')));
      out.push(mine.length ? block('What you usually need', mine.map(i => itemRow(i, l))) : el('p', { class: 'hint' }, 'Add the things you need every time.'));
    }
    return out;
  }
  if (l.type === 'restock') {
    const all = byTimes(l), need = all.filter(i => !i.done);
    if (!view.shop) return [all.length ? block('', all.map(i => itemRow(i, l))) : el('p', { class: 'hint' }, 'Add what you buy here, with commas between.')];
    /* What was got today stays in its place, crossed out, so a slip is easy to take back. */
    const show = all.filter(i => { const last = lastCheck(i); return !i.done || (last && last.got === i.done && i.done >= dayStart()); });
    if (show.length) out.push(block('', show.map(i => itemRow(i, l, { shop: true }))));
    if (need.length) out.push(el('button', { type: 'button', class: 'btn wide', onclick: () => { const now = Date.now(), undo = commit(need.flatMap(i => gotIt(recs.get(i.id), now))); toast('Got everything on ' + l.name, [['Undo', undo]]); } }, icon('check-check'), 'Got everything'));
    else out.push(el('p', { class: 'hint' }, show.length ? 'That’s everything.' : 'Nothing to get. Tick what you need under All items.'));
    return out;
  }
  const d = nextDate(l);
  if (d) out.push(el('h2', {}, dateWords(d.when), el('span', { class: 'note' }, dayWords(d.days))));
  if (l.type === 'car') out.push(...drawCar(l));
  const need = l.type === 'car' ? [] : mine.filter(i => !i.done), put = mine.filter(i => i.done).sort((a, b) => b.done - a.done);
  if (need.length) out.push(block('', need.map(i => itemRow(i, l))));
  else if (l.type !== 'car') out.push(el('p', { class: 'hint' }, 'Nothing saved yet.'));
  if (put.length) out.push(el('details', { open: openDone, ontoggle: e => openDone = e.target.open }, el('summary', {}, 'Done (' + put.length + ')'), el('div', { class: 'rows', 'data-r': 'done' }, put.map(i => itemRow(i, l)))));
  return out;
}
let openDone = false;

function drawTop() {
  const top = $('top'), l = getList(view.id), g = recs.get(view.group);
  top.className = view.name === 'home' ? '' : 'sub';
  const back = btnIcon('chevron-left', 'Back', () => location.hash = upFrom(l));
  if (view.name === 'home') top.replaceChildren(el('h1', {}, 'Fergit'), syncBadge() || '', btnIcon('settings', 'Settings', () => location.hash = '#/settings'));
  else if (view.name === 'archive') top.replaceChildren(btnIcon('chevron-left', 'Back', () => location.hash = '#/settings'), el('h1', {}, 'Archive'));
  else if (view.name === 'settings') top.replaceChildren(back, el('h1', {}, 'Settings'));
  else if (g) top.replaceChildren(back, el('h1', {}, g.name), btnIcon('ellipsis', 'Edit category', () => editGroup(g)));
  else top.replaceChildren(back, el('h1', {}, l.name), btnIcon('share', 'Share list', () => shareList(l)), btnIcon('ellipsis', 'Edit list', () => editList(l)));
}
function syncBadge() {
  const n = [...recs.values()].filter(r => r.dirty).length;
  if (!meta.token) return null;
  if (state === 'unpaired') return el('span', { class: 'sync off' }, icon('link-broken'), 'Not paired');
  if (state === 'offline') return el('span', { class: 'sync' }, icon('cloud-off'), n ? 'Offline, ' + n + ' to sync' : 'Offline');
  if (state === 'error') return el('span', { class: 'sync off' }, icon('cloud-exclamation-point'), 'Sync problem');
  return null;
}

function drawChips() {
  const text = $('box').value, box = $('chips');
  const l = getList(view.id);
  if (aside()) return;
  if (box.contains(document.activeElement) && document.activeElement.type === 'date') return;   // its picker is open
  if (!text.trim()) { life = null; picking = false; }
  const chip = (label, on, fn) => el('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(!!on), onpointerdown: e => { if (document.activeElement === $('box')) e.preventDefault(); }, onclick: fn }, ...[label].flat());
  /* Only while something is being typed: one chip that says how long it stays, and opens the choices. */
  const choose = v => { life = v; picking = false; drawChips(); $('box').focus(); };
  const lifeChip = to => {
    const until = untilFor(to), c = chip([icon(until ? 'clock' : 'pin'), until ? untilWords(until) : 'Keep', icon('chevron-down')], false, () => { picking = true; drawChips(); });
    c.classList.add('life'); c.removeAttribute('aria-pressed'); c.setAttribute('aria-label', 'How long it stays: ' + c.textContent); return c;
  };
  const lifeChips = to => { const now = untilFor(to); return [...LIVES().map(([t, d]) => chip(t, now === d, () => choose(d))), dateButton(now, 'chip', choose)].map(c => { c.classList.add('short'); return c; }); };
  if (l) {
    if (l.type === 'restock') {
      const n = openItems(l).length, show = to => () => { history.replaceState(null, '', '#/l/' + l.id + to); route(); };
      return box.replaceChildren(chip('All items', !view.shop, show('')), chip('To get' + (n ? ' ' + n : ''), view.shop, show('/get')));
    }
    if (l.type !== 'kit') return box.replaceChildren(...(!text.trim() || !canExpire(l) ? [] : picking ? lifeChips(l) : [lifeChip(l)]));
    const mode = kitMode || (l.run ? 'once' : 'always');
    const set = m => () => { kitMode = m; drawChips(); };
    return box.replaceChildren(chip('Every time', mode === 'always', set('always')), chip(l.run ? 'Just this time' : 'Next time only', mode === 'once', set('once')));
  }
  const r = text.trim() ? resolve(text) : { list: getList(target) };
  const to = r.make ? { type: 'stash' } : r.list, timed = text.trim() && canExpire(to);
  if (picking && timed) { box.replaceChildren(...lifeChips(to)); box.scrollLeft = 0; return; }
  const last = norm(split(r.body || '').pop() || '');
  const score = x => (r.list === x ? 1e6 : 0) + (last.length > 1 && itemsOf(x.id).some(i => itemKey(i).startsWith(last)) ? 1e5 : 0)
    + (x.type === 'kit' && x.run ? 1e4 : 0) + (view.group && x.group === view.group ? 1e3 : 0) + (meta.recent.includes(x.id) ? 100 - meta.recent.indexOf(x.id) : 0);
  const chips = lists().map(x => [score(x), x]).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, x]) => chip(x.name, r.list === x, () => {
    if ($('box').value.trim()) capture($('box').value, x);
    else { target = target === x.id ? null : x.id; drawChips(); if (target || isOpen()) pickUp(); }
  }));
  if (r.make) chips.unshift(chip('New: ' + r.make, true, () => capture($('box').value)));
  if (timed) chips.unshift(lifeChip(to));
  box.replaceChildren(...chips); box.scrollLeft = 0;
}

/* ---------- motion: each one shows where something came from, went or landed ----------
   The page is always drawn in its final state first and the motion plays over it, so it never holds up typing or a tap.
   'data-r' names the parts of a page. A path of those names says whether a part came, went or stayed between two draws. */
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
const moves = () => !look.still && !document.hidden;
const landed = new Map();   // ids of what was just added, to show where it went, and whether it made a new row
let scene = '', effects = [], swiped = false;
const flat = { height: '0px', minHeight: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0, overflow: 'hidden' };
const full = n => ({ height: n.offsetHeight + 'px', opacity: 1, overflow: 'hidden' });
const EFFECTS = {
  open: [200, n => [n.animate([flat, full(n)], { duration: 200, easing: EASE })]],
  /* Lucide's check starts at its long end. The negative offset draws it from the short one, like a pen. */
  tick: [180, n => [n.querySelector('.tick').animate([{ transform: 'scale(.75)' }, { transform: 'scale(1.12)', offset: .6 }, { transform: 'none' }], { duration: 180, easing: 'ease-out' }),
    n.querySelector('.tick path')?.animate([{ strokeDasharray: 24, strokeDashoffset: -24 }, { strokeDasharray: 24, strokeDashoffset: 0 }], { duration: 180, easing: 'ease-out' })]],
  /* A change of color is no movement, so this one also shows with motion off. */
  flash: [900, n => [n.animate([{ backgroundColor: 'rgb(242 182 50 / .45)' }, { backgroundColor: 'rgb(242 182 50 / 0)' }], { duration: 900, easing: 'ease-in' })]],
};
const start = (n, name) => { effects.push({ path: n.path, name, t: performance.now() }); EFFECTS[name][1](n); };
const isTicked = n => n.classList.contains('on') || n.classList.contains('want');
/* What is on the page now, by path. 'up' is the part it sits in, '' for the page, or null inside something unnamed. */
function parts() {
  const main = $('main'), out = new Map();
  for (const n of main.querySelectorAll('[data-r]')) {
    const p = n.parentElement;
    n.up = p === main ? '' : p.path ?? null; n.path = (n.up || '') + '/' + n.dataset.r;
    n.prev = n.previousElementSibling; n.at = n.prev && n.prev.path ? n.prev.at + 1 : [...p.children].indexOf(n);
    out.set(n.path, n);
  }
  return out;
}
const beforeDraw = () => ({ scene: finding ? '' : scene, parts: parts(), bars: new Map([...$('main').querySelectorAll('[data-bar]')].map(b => [b.dataset.bar, b.firstChild.offsetWidth])) });
function showChange(old) {
  const now = parts(), t = performance.now();
  scene = finding ? '' : [view.name, view.id, view.group, !!view.shop].join(' ');
  /* Another draw can come halfway, from a sync or fast typing. What was still moving goes on from where it was. */
  effects = effects.filter(e => t - e.t < EFFECTS[e.name][0]);
  for (const e of effects) { const n = now.get(e.path); if (n) for (const a of EFFECTS[e.name][1](n)) a.currentTime = t - e.t; }
  if (moves() && scene && scene === old.scene) {
    const had = path => { const o = old.parts.get(path); return o && !o.inert; };
    const came = [...now.values()].filter(n => !had(n.path) && (n.up === '' || had(n.up)));
    const went = [...old.parts.values()].filter(o => !now.has(o.path) && (o.up === '' || now.has(o.up)));
    for (const [path, n] of now) if (isTicked(n) && had(path) && !isTicked(old.parts.get(path))) start(n, 'tick');
    /* More than this at once is a new page rather than a change to follow. */
    if (came.length + went.length <= 12) { for (const n of came) start(n, 'open'); for (const o of went) foldAway(o, now); }
    for (const b of $('main').querySelectorAll('[data-bar]')) if (old.bars.has(b.dataset.bar)) b.firstChild.animate([{ width: old.bars.get(b.dataset.bar) + 'px' }, { width: b.firstChild.style.width }], { duration: 250, easing: EASE });
  }
  for (const n of new Set([...landed.keys()].map(id => landing(id, now)))) if (n) {
    if (!old.scene && moves() && landed.get(n.dataset.r)) start(n, 'open');   // the box was showing results, so there is nothing to compare with
    start(n, 'flash');
  }
  landed.clear();
}
/* Puts something that left back in its old place, out of reach, while it is crossed out and closes up. */
function foldAway(o, now) {
  const up = o.up ? now.get(o.up) : $('main');
  let p = o.prev; while (p && !now.has(p.path)) p = p.prev;
  if (p) now.get(p.path).after(o); else up.insertBefore(o, up.children[o.at] || null);
  now.set(o.path, o);
  if (o.inert) return;   // it was already closing when the page was drawn again
  o.inert = true; let wait = 0;
  for (const n of o.querySelectorAll('[data-k]')) n.removeAttribute('data-k');
  for (const n of [o, ...o.querySelectorAll('.row')]) {
    const r = recs.get(n.dataset.r);
    if (r && r.done && !isTicked(n) && n.querySelector('.tick')) { n.classList.add('on'); EFFECTS.tick[1](n); wait = 140; }
  }
  o.animate([full(o), flat], { duration: 180, delay: wait, easing: EASE, fill: 'both' }).onfinish = () => o.remove();
}
/* The row something new is in, or else the list or category it went to. */
function landing(id, now) {
  const l = getList(recs.get(id).list), rows = [...now.values()].filter(n => !n.inert);
  for (const x of [id, l && l.id, l && l.group]) { const n = x && rows.find(n => n.dataset.r === x); if (n) return n; }
}
/* Going from screen to screen. The new one is drawn and works at once, and slides in from the right while a copy of the
   old one moves off. Going back is the reverse. Only transforms and opacity move, so a phone can keep it smooth.
   The curve covers most of the way in the first third, which keeps it quick. */
const TURN = 300, GLIDE = 'cubic-bezier(.32, .72, 0, 1)';
const depth = v => ({ home: 0, group: 1, settings: 1 })[v.name] ?? 2;
const place = v => [v.name, v.id, v.group].join(' ');
const spots = new Map();   // how far each screen was scrolled, to come back to the same spot
let turning = [];          // what puts things in order when a turn ends, or when the next one starts first
const endTurn = () => { const all = turning; turning = []; for (const end of all) end(); };
/* The screen as it is, taken before the next one is drawn. */
function leaving() {
  const main = $('main'), top = $('top'), dock = $('dock');
  if (!finding) spots.set(place(view), main.scrollTop);
  const x = turning.length ? new DOMMatrix(getComputedStyle(main).transform).m41 : 0;   // still sliding when the next tap came
  endTurn();
  return { view, x, y: main.scrollTop, main: [...main.childNodes], at: main.offsetTop, tall: main.offsetHeight,
    top: [...top.childNodes], cls: top.className, high: top.offsetHeight, dock: dock.offsetHeight };
}
function turnPage(old) {
  const skip = place(old.view) === place(view) || swiped || !moves();
  swiped = false;
  if (skip) return;
  const main = $('main'), top = $('top'), dock = $('dock'), back = depth(view) < depth(old.view), way = back ? -1 : 1;
  const go = (n, from, to, ms = TURN) => n.animate([from, to], { duration: ms, easing: GLIDE, fill: 'backwards' });
  const copy = (cls, y, h, kids) => { const n = el('div', { class: cls, inert: true, 'aria-hidden': 'true' }, kids); n.style.top = y + 'px'; n.style.height = h + 'px'; $('app').append(n); turning.push(() => n.remove()); return n; };
  /* The screen on top crosses the whole width and the one beneath only a part. On a wide window that is too far to travel. */
  const wide = innerWidth > 680, w = main.offsetWidth, far = wide ? 72 : w, near = wide ? 72 : w * .28;
  const put = (x, o) => ({ transform: `translateX(${x}px)`, opacity: o });
  const was = copy('was' + (back ? ' over' : ''), old.at, old.tall, old.main); was.scrollTop = old.y;
  go(was, put(old.x, 1), put(back ? far : -near, wide ? 0 : back ? 1 : .4), wide ? 140 : TURN).onfinish = () => { was.hidden = true; };
  const last = go(main, put(way * (back ? near : far), wide ? 0 : back ? .4 : 1), put(0, 1));
  last.onfinish = () => { if (was.isConnected) endTurn(); };
  /* The bar at the top stays, only what it says changes. A back button in both is left alone. */
  const both = old.cls === 'sub' && top.className === 'sub', head = copy('was-top ' + old.cls, 0, old.high, old.top);
  if (both) head.firstElementChild.style.visibility = 'hidden';
  go(head, { opacity: 1 }, { opacity: 0 }, 160).onfinish = () => { head.hidden = true; };
  go(head.querySelector('h1'), put(0, 1), put(-way * 40, 1), 160);
  for (const n of top.children) if (n.tagName === 'H1') go(n, put(way * 56, 0), put(0, 1)); else if (!both || n !== top.firstElementChild) go(n, { opacity: 0 }, { opacity: 1 });
  /* So does the box at the bottom. It leaves only for screens without it, and otherwise grows or shrinks to fit its chips. */
  const now = dock.offsetHeight, d = now - old.dock, down = { transform: 'translateY(100%)' }, up = { transform: 'none' };
  if (old.dock && !now) {
    dock.inert = true; dock.hidden = false; dock.classList.add('going');
    turning.push(() => { dock.inert = false; dock.classList.remove('going'); dock.hidden = aside(); });
    go(dock, up, down);
  } else if (!old.dock && now) go(dock, down, up);
  else if (now) {
    go($('chips'), { opacity: .4 }, { opacity: 1 }, 200);
    if (d) go($('toast'), { transform: `translateY(${d}px)` }, up);
    if (d > 0) go(dock, { clipPath: `inset(${d}px 0 0)` }, { clipPath: 'inset(0 0 0)' });
    if (d < 0) go(copy('was-dock', dock.offsetTop + d, 2 - d, []), up, { transform: `translateY(${-d}px)` });
  }
}
/* ---------- the box: a quill until there is something to write ---------- */
let pressing = false;
const isOpen = () => $('dock').classList.contains('open');
/* The focus comes in the same tap, or iOS keeps its keyboard down. */
function pickUp() { unfold(true); $('box').focus(); }
/* Only an empty box goes away, and not while it or something next to it is in use from the keyboard. */
function putAway() {
  const box = $('box'), at = document.activeElement;
  if (pressing || !isOpen() || at === box || box.value.trim() || ($('dock').contains(at) && at.matches(':focus-visible'))) return;
  box.value = ''; unfold(false);
}
/* The quill's button stretches into the box, and the quill glides to where the writing starts. Putting it away is the reverse. */
let folding = [];
function unfold(open) {
  const dock = $('dock'), old = dock.offsetHeight;
  if (open === isOpen()) return;
  for (const end of folding) end();
  folding = [];
  dock.classList.toggle('open', open);
  if (!moves() || dock.hidden || dock.inert) return;
  const field = dock.querySelector('.field'), box = $('box'), d = dock.offsetHeight - old, wide = dock.clientWidth - 24, css = getComputedStyle(dock);
  const go = (n, from, to, ms = 280) => { const a = n.animate(open ? [from, to] : [to, from], { duration: ms, easing: GLIDE, fill: 'backwards' }); folding.push(() => a.cancel()); return a; };
  const lay = (cls, y, ...kids) => { const n = el('div', { class: cls, inert: true, 'aria-hidden': 'true' }, ...kids); n.style.top = y + 'px'; dock.insertBefore(n, field); folding.push(() => n.remove()); return n; };
  const color = name => css.getPropertyValue(name).trim(), y = field.offsetTop, h = Math.abs(d);
  const button = `inset(0 0 0 ${wide - 52}px round 14px)`, sheet = 'inset(0 112px 0 0 round 14px)';   // 112: the camera, the arrow and their gaps
  const paper = lay('paper', y), pen = lay('pen', y, $('quill').firstElementChild.cloneNode(true));
  pen.style.left = open ? '12px' : wide - 40 + 'px';
  const far = wide - 52, off = open ? 0 : -far;
  go(paper, { clipPath: button, backgroundColor: color('--sun') }, { clipPath: sheet, backgroundColor: color('--card') }).onfinish = () => { for (const end of folding) end(); folding = []; };
  go(pen, { transform: `translateX(${off + far}px)`, color: color('--sun-ink') }, { transform: `translateX(${off}px) rotate(-24deg)`, color: color('--soft') });
  pen.animate(open ? [{ opacity: 1 }, { opacity: 1, offset: .55 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1, offset: .3 }, { opacity: 1 }], { duration: 280, fill: 'both' });
  go($('snap'), { opacity: .2 }, { opacity: 1 });
  if (open) {
    /* The text is never covered: only as much of the box shows as there is paper under it. */
    go(box, { clipPath: `inset(-6px -120px -6px ${far}px)`, backgroundColor: 'transparent' }, { clipPath: 'inset(-6px -120px -6px 0)', backgroundColor: 'transparent' });
    box.animate([{ outlineColor: 'transparent' }, { outlineColor: 'transparent', offset: .6 }, {}], 280);
    box.classList.add('opening'); folding.push(() => box.classList.remove('opening'));   // the hint waits for the quill to land
    go($('add').firstElementChild, { transform: 'translateY(38px)' }, { transform: 'none' });
    go(dock, { clipPath: `inset(${h}px 0 0)` }, { clipPath: 'inset(0)' });
  } else {
    go($('quill'), { opacity: 0 }, { opacity: 0 });
    const above = lay('above', -h); above.style.height = h + 2 + 'px';
    above.animate([{ transform: 'none' }, { transform: `translateY(${h}px)` }], { duration: 280, easing: GLIDE, fill: 'both' });
  }
  for (const n of [$('chips'), $('toast')]) { const a = n.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 280, easing: GLIDE }); folding.push(() => a.cancel()); }
}
/* The arrow leaves the button and the next one arrives: it is saved, and the box is ready again. */
const sentOff = () => moves() && $('add').firstElementChild.animate([{ transform: 'none' }, { transform: 'translateY(-38px)', offset: .5 }, { transform: 'translateY(38px)', offset: .5 }, { transform: 'none' }], { duration: 260, easing: 'ease-in-out' });

function render() {
  if ((view.id && !getList(view.id)) || (view.group && !recs.has(view.group))) { view = { name: 'home', id: null }; history.replaceState(null, '', '#/'); }
  const key = document.activeElement && document.activeElement.dataset.k, main = $('main'), y = main.scrollTop, old = beforeDraw();
  drawTop(); drawn = dayNow();
  if (view.name === 'archive') fillArchive();
  else if (view.name !== 'settings') {
    const found = results();
    finding = found.length > 0;
    main.replaceChildren(...(finding ? found : view.id ? drawList(getList(view.id)) : view.group ? drawGroup(recs.get(view.group)) : drawHome()));
  }
  $('dock').hidden = aside() && !$('dock').inert;
  drawChips(); showChange(old); main.scrollTop = y;
  if (key) { const n = document.querySelector('[data-k="' + key + '"]'); n && n.focus({ preventScroll: true }); }
}
function route() {
  const old = drawn && leaving(); let h = location.hash.slice(2).split('/');
  /* From a notification: the list that a note is on, or the home screen if it's in the Inbox or gone. */
  if (h[0] === 'at') { const i = recs.get(h[1]), l = i && getList(i.list); reveal = i || null; h = l ? ['l', l.id] : ['']; history.replaceState(null, '', '#/' + h.join('/')); }
  view = h[0] === 'l' && getList(h[1]) ? { name: 'list', id: h[1], shop: h[2] === 'get' } : h[0] === 'g' && recs.has(h[1]) ? { name: 'group', id: null, group: h[1] } : h[0] === 'archive' ? { name: 'archive', id: null } : h[0] === 'settings' || h[0] === 'pair' ? { name: 'settings', id: null } : { name: 'home', id: null };
  if (view.name === 'archive') drawArchive();
  target = null; kitMode = ''; ranked = null; openDone = !!(reveal && reveal.done);
  render(); $('main').scrollTop = old && depth(view) < depth(old.view) && spots.get(place(view)) || 0;
  const at = reveal && document.querySelector('[data-k="t' + reveal.id + '"]');
  if (at) { at.scrollIntoView({ block: 'center' }); at.focus({ preventScroll: true }); start(at.closest('.row'), 'flash'); }
  reveal = null;
  if (view.name === 'settings') drawSettings(h[0] === 'pair' ? h[1] : '');
  if (old) turnPage(old);
}

/* ---------- sharing and printing a list: what is still open on it ---------- */
const toShare = l => l.type === 'restock' ? byTimes(l).filter(i => !i.done) : l.type === 'car' ? [...openItems(l), ...servicesOf(l.id)] : openItems(l);
const serviceLine = s => say(s) + ', ' + doneAt(s) + (alsoDone(s) ? ' · ' + alsoDone(s) : '');
/* Plain lines, the name first: Notes makes that the title. A link keeps its address, after its title if it has one. */
const asText = l => l.name + '\n\n' + toShare(l).map(i => i.kind === 'service' ? serviceLine(i) : (pieces(i.text).map(p => !p.url ? p : i.names && i.names[p.url] ? i.names[p.url] + ' ' + href(p.url) : p.url).join('') || photoName(i)) + many(i)).join('\n');
const nothingOpen = l => !toShare(l).length && (toast(l.type === 'restock' ? 'Nothing to get. Tick what you need first.' : l.type === 'car' ? 'Nothing recorded for ' + l.name + ' yet' : 'Nothing left on ' + l.name), true);
async function shareList(l) {
  if (nothingOpen(l)) return;
  const text = asText(l);
  try {
    if (navigator.share) return await navigator.share({ title: l.name, text });
    await navigator.clipboard.writeText(text); toast('List copied');
  } catch (e) { if (!['AbortError', 'InvalidStateError'].includes(e.name)) toast('Couldn’t share the list'); }   // closed, or already open
}
/* The browser's own print command gives the same page while a list is open. */
let printed = false;
addEventListener('beforeprint', () => {
  const l = getList(view.id); printed = true;
  document.querySelectorAll('.sheet-paper').forEach(n => n.remove());
  if (!l) return;
  const items = toShare(l);
  document.body.append(el('div', { class: 'sheet-paper' }, el('h1', {}, l.name), el('ul', { class: items.length > 24 ? 'long' : '' }, items.map(i => el('li', { class: i.kind === 'service' && 'past' }, i.kind === 'service' ? serviceLine(i) : say(i) + many(i))))));
});
/* Some iOS versions ignore print() in an app opened from the Home Screen, without an error. */
function printList(l) {
  if (nothingOpen(l)) return;
  printed = false; print();
  setTimeout(() => printed || toast('Printing didn’t open. Share the list to Notes and print it there.', [['Share', () => shareList(l)]]), 1500);
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, acts = []) {
  const t = $('toast');
  t.replaceChildren(el('span', {}, msg), ...acts.map(([label, fn]) => el('button', { type: 'button', onpointerdown: e => { if (document.activeElement === $('box')) e.preventDefault(); }, onclick: () => { t.hidden = true; fn(); } }, label)));
  t.hidden = false; clearTimeout(toastTimer);
  if (moves()) t.animate([{ transform: 'translateY(14px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 160, easing: EASE });
  toastTimer = setTimeout(() => t.hidden = true, acts.length ? 7000 : 4000);
}

/* ---------- sheets ---------- */
const sheet = $('sheet');
function openSheet(...kids) { sheet.replaceChildren(...kids); sheet.showModal(); }
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

/* The top of a photo's sheet: the picture, then a place for the text in it. */
function photoParts(i) {
  const img = el('img', { src: i.thumb, width: i.photo.w, height: i.photo.h, alt: say(i) }), note = el('p', { class: 'hint', hidden: true });
  const frame = el('div', { class: 'photo', tabindex: -1, autofocus: true, onclick: () => { if (getSelection().isCollapsed) frame.classList.toggle('full'); } }, img);
  const words = el('textarea', { rows: 3, maxLength: 10000, value: i.words || '', placeholder: /iPhone|iPad|Mac/.test(navigator.userAgent) ? 'Select the text in the photo, copy it, then tap Paste text.' : 'Text you put here can be found by searching.' });
  const paste = el('button', { type: 'button', class: 'btn', onclick: async () => {
    try { const t = (await navigator.clipboard.readText()).trim(); if (t) words.value = [words.value.trim(), t].filter(Boolean).join('\n').slice(0, 10000); }
    catch { words.focus(); }
  } }, 'Paste text');
  const tell = t => { note.textContent = t; note.hidden = false; };
  photoBytes(i.id).then(b => {
    if (!b) return tell('The full photo isn’t on this device.');
    if (!frame.isConnected) return;
    img.src = URL.createObjectURL(new Blob([b], { type: 'image/jpeg' }));
    sheet.addEventListener('close', () => URL.revokeObjectURL(img.src), { once: true });
  }, e => tell(e.status === 404 ? 'The full photo is still on the device that took it. Open Fergit there to send it.' : e.status ? e.message : 'Connect to the internet to see the full photo.'));
  return { words, top: [frame, note], field: el('div', { class: 'f' }, el('label', {}, 'Text in the photo', words), paste) };
}

/* Whether something with a date notifies on that day. 'quiet' is only set on what shouldn't. */
function bellBox(r) {
  const box = el('input', { type: 'checkbox', checked: !r.quiet });
  return { row: el('div', { class: 'bell' }, el('label', { class: 'check' }, box, 'Notify me that day'), !meta.push && el('p', { class: 'hint' }, 'Notifications are off on this device. Turn them on in Settings.')),
    value: () => box.checked === !r.quiet ? {} : { quiet: !box.checked } };
}

function editItem(i) {
  i = recs.get(i.id);
  const pic = i.photo && photoParts(i);
  const from = getList(i.list) ? i.list : null, gone = away(i) || pastExtra(i);
  let to = from, once = i.once || 0, until = gone ? '' : i.until || '', set = false;
  const text = el('input', { value: i.text, enterKeyHint: 'done' });
  const qty = el('input', { type: 'number', min: 1, max: 999, inputMode: 'numeric', value: i.qty || 1, 'aria-label': 'Quantity', onfocus: () => qty.select() });
  const count = () => Math.min(999, Math.max(1, Math.round(+qty.value) || 1)), by = (d, name, label) => el('button', { type: 'button', class: 'btn', 'aria-label': label, onclick: () => qty.value = Math.min(999, Math.max(1, count() + d)) }, icon(name));
  const amounts = el('div', { class: 'f' }, 'Quantity', el('div', { class: 'number' }, by(-1, 'minus', 'Fewer'), qty, by(1, 'plus', 'More')));
  const pick = el('div', { class: 'pick' }), often = el('div', { class: 'pick' }), lives = el('div', { class: 'pick' }), bell = bellBox(i), stay = el('div', {}, el('div', { class: 'f' }, 'How long it stays', lives), bell.row);
  const b = (label, on, fn) => el('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { fn(); draw(); } }, label);
  const draw = () => {
    const l = getList(to);
    /* A note for today that is filed under a list is worth keeping, unless a day was picked here. */
    const move = id => () => { to = id; if (!set) until = to === from && !gone ? i.until || '' : ''; };
    pick.replaceChildren(b('Inbox', !to, move(null)), ...lists().map(x => b(x.name, to === x.id, move(x.id))));
    stay.hidden = !canExpire(l); amounts.hidden = !l; bell.row.hidden = !until;
    const last = v => { until = v; set = true; };
    lives.replaceChildren(...LIVES().map(([t, d]) => b(t, until === d, () => last(d))), dateButton(until, '', v => { last(v); draw(); }));
    often.hidden = !l || l.type !== 'kit';
    if (!often.hidden) often.replaceChildren(b('Every time', !once, () => once = 0), b(l.run ? 'Just this time' : 'Next time only', !!once, () => once = l.run || 'next'));
  };
  draw();
  const store = more => {
    const l = getList(to), moved = to !== from;
    const undo = commit([{ ...recs.get(i.id), text: text.value.trim() || (pic ? '' : i.text), ...(pic ? { words: pic.words.value.trim() } : {}), list: to, qty: count(), once: l && l.type === 'kit' ? (once ? l.run || 'next' : 0) : 0, until: canExpire(l) ? until : '', ...bell.value(), ...(moved || gone ? { done: 0, archived: 0 } : {}), ...more }]);
    sheet.close(); if (gone) toast(say(recs.get(i.id)) + ' is back in ' + (l ? l.name : 'Inbox'), [['Undo', undo]]);
  };
  openSheet(el('form', { onsubmit: e => { e.preventDefault(); store(); } },
    pic && pic.top, el('label', { class: 'f' }, pic ? 'Note' : 'Item', text), pic && pic.field, amounts, el('div', { class: 'f' }, 'List', pick, often), stay,
    el('div', { class: 'acts' }, el('button', { class: 'btn main' }, gone ? 'Restore' : 'Save'),
      !gone && el('button', { type: 'button', class: 'btn', onclick: () => store({ order: Math.min(0, ...itemsOf(to).map(x => x.order)) - 1 }) }, 'To top'),
      !gone && el('button', { type: 'button', class: 'btn end', onclick: () => { sheet.close(); toast(say(i) + ' archived', [['Undo', commit([{ ...recs.get(i.id), archived: Date.now() }])]]); } }, icon('archive'), 'Archive'))));
}

/* Records a service, or changes one when it has an id. The reminder follows the date until it is set by hand. */
function editService(s) {
  const isNew = !s.id, [name, , months, usual] = SERVICES[s.what], gone = s.archived, today = dayPlus(0), other = { oil: 'tires', tires: 'oil' }[s.what];
  s = isNew ? { miles: 0, extras: [], note: '', day: today, next: months ? monthsOn(today, months) : '', ...s } : recs.get(s.id);
  const extras = new Set(s.extras), before = Math.max(0, ...servicesOf(s.list).map(x => x.miles)), gaps = [[3, '3 months'], [6, '6 months'], [12, '1 year'], [0, 'None']];
  const on = (n, day) => n ? monthsOn(day, n) : '';
  let gap = (gaps.find(([n]) => on(n, s.day) === s.next) || [null])[0], both = false;   // null: a date of its own
  const miles = el('input', { inputMode: 'numeric', autocomplete: 'off', maxLength: 11, enterKeyHint: 'done', value: s.miles ? s.miles.toLocaleString() : '', placeholder: before ? 'Last ' + before.toLocaleString() : '45,200' });
  const day = el('input', { type: 'date', required: true, max: today, value: s.day, onchange: () => { if (gap !== null && day.value) next.value = on(gap, day.value); draw(); } });
  const next = el('input', { type: 'date', value: s.next, onchange: () => { gap = next.value ? null : 0; draw(); } });
  const note = el('input', { value: s.note, enterKeyHint: 'done', placeholder: 'Shop, cost, parts' });
  const bell = bellBox(s), pick = el('div', { class: 'pick tight' }), adds = el('div', { class: 'pick' }), also = el('p', { class: 'hint' });
  const b = (label, sel, fn) => el('button', { type: 'button', class: sel ? 'on' : '', 'aria-pressed': String(sel), onclick: () => { fn(); draw(); } }, label);
  const draw = () => {
    pick.replaceChildren(...gaps.map(([n, t]) => b(t, gap === n, () => { gap = n; next.value = on(n, day.value || today); })));
    bell.row.hidden = !next.value;
    adds.replaceChildren(...(isNew && other ? [b(SERVICES[other][0], both, () => both = !both)] : []),
      ...[...new Set([...usual, ...s.extras])].map(x => b(x, extras.has(x), () => extras.delete(x) || extras.add(x))));
    also.hidden = !both; if (both) also.textContent = SERVICES[other][0] + ' is recorded too, with its own reminder on ' + dayText(monthsOn(day.value || today, SERVICES[other][2])) + '.';
  };
  draw();
  openSheet(el('form', { onsubmit: e => {
    e.preventDefault();
    if (gone && !getList(s.list)) { sheet.close(); return bringBack(s); }
    const made = { ...s, kind: 'service', day: day.value, miles: +miles.value.replace(/\.\d?$/, '').replace(/\D/g, ''), extras: [...extras], note: note.value.trim(), next: next.value, archived: 0, ...bell.value() };
    const out = isNew ? [{ ...made, id: uid(), created: Date.now() }] : [made];
    if (both) out.push({ ...out[0], id: uid(), what: other, extras: [], note: '', next: monthsOn(made.day, SERVICES[other][2]) });
    for (const x of out) landed.set(x.id, isNew);
    const undo = commit(out); sheet.close();
    if (gone) return toast(name + ' is back in ' + getList(s.list).name, [['Undo', undo]]);
    if (isNew) toast(name + (both ? ' and ' + SERVICES[other][0].toLowerCase() : '') + ' recorded' + (made.next ? '. Next ' + dayText(made.next) : ''), [['Undo', undo]]);
  } }, el('h3', {}, name),
    el('div', { class: 'two' }, el('label', { class: 'f' }, 'Mileage', miles), el('label', { class: 'f' }, 'Date', day)),
    el('div', { class: 'f' }, el('label', {}, 'Reminder', next), pick), bell.row,
    el('div', { class: 'f' }, 'Also done', also, adds), el('label', { class: 'f' }, 'Note', note),
    el('div', { class: 'acts' }, el('button', { class: 'btn main' }, gone ? 'Restore' : 'Save'),
      !isNew && !gone && el('button', { type: 'button', class: 'btn end', onclick: () => { sheet.close(); toast(name + ' archived', [['Undo', commit([{ ...recs.get(s.id), archived: Date.now() }])]]); } }, icon('archive'), 'Archive'))));
}

function editGroup(g) {
  const name = el('input', { value: g.name, required: true });
  openSheet(el('form', { onsubmit: e => { e.preventDefault(); const n = name.value.trim(); if (!n) return; commit([{ ...recs.get(g.id), name: n }]); sheet.close(); } },
    el('h3', {}, 'Edit category'), el('label', { class: 'f' }, 'Name', name), el('div', { class: 'acts' }, el('button', { class: 'btn main' }, 'Save'))));
}
function editList(l, g = groupOf(l)) {
  let type = l ? l.type : 'restock';
  const cat = el('input', { value: g ? g.name : '', placeholder: 'Shopping', oninput: () => drawCats() }), cats = el('div', { class: 'pick' });
  const drawCats = () => { cats.hidden = !groups().length; cats.replaceChildren(...groups().map(x => { const on = norm(cat.value) === norm(x.name); return el('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { cat.value = on ? '' : x.name; drawCats(); } }, x.name); })); };
  drawCats();
  const name = el('input', { value: l ? l.name : '', placeholder: 'Costco, Beach day, Sam’s birthday', required: true });
  const date = el('input', { type: 'date', value: l && l.date || '' }), yearly = el('input', { type: 'checkbox', checked: l && l.date ? !!l.yearly : true });
  const bell = bellBox(l || {}), dated = () => { bell.row.hidden = !date.value; }; date.addEventListener('input', dated); dated();
  const when = el('div', {}, el('label', { class: 'f' }, 'Date (optional)', date), el('label', { class: 'check' }, yearly, 'Repeats every year'), bell.row);
  const types = el('div', { class: 'types' });
  const draw = () => {
    if (!l) types.replaceChildren(...Object.entries(TYPES).map(([k, [t, d]]) => el('button', { type: 'button', class: type === k ? 'on' : '', 'aria-pressed': String(type === k), onclick: () => { type = k; draw(); } },
      mark(k), el('span', {}, t, el('small', {}, d)))));
    when.hidden = type !== 'stash'; name.placeholder = type === 'car' ? 'Honda Civic' : 'Costco, Beach day, Sam’s birthday';
  };
  draw();
  openSheet(el('form', { onsubmit: e => {
    e.preventDefault();
    const n = name.value.trim(); if (!n) return;
    const more = type === 'stash' ? { date: date.value, yearly: yearly.checked, ...bell.value() } : {};
    const c = cat.value.trim(), old = c && [...groups(), ...[...recs.values()].filter(x => x.kind === 'group' && !x.deleted)].find(x => norm(x.name) === norm(c));
    const made = c && !old && { id: uid(), kind: 'group', name: c, created: Date.now() };
    more.group = c ? (old || made).id : null;
    const r = l ? { ...recs.get(l.id), name: n, ...more } : newList(type, n, more);
    commit(made ? [made, r] : [r]); sheet.close(); if (!l) location.hash = '#/l/' + r.id;
  } }, el('h3', {}, l ? 'Edit list' : 'New list'), el('label', { class: 'f' }, 'Name', name), el('div', { class: 'f' }, el('label', {}, 'Category (optional)', cat), cats), types, when,
    el('div', { class: 'acts' }, el('button', { class: 'btn main' }, l ? 'Save' : 'Create list'),
      l && el('button', { type: 'button', class: 'btn', onclick: () => { sheet.close(); printList(l); } }, 'Print'),
      l && el('button', { type: 'button', class: 'btn end', onclick: () => {
        sheet.close(); const archived = Date.now();   // the same on all of them, so they come back together
        const undo = commit([recs.get(l.id), ...itemsOf(l.id), ...servicesOf(l.id)].map(r => ({ ...r, archived })));
        location.hash = upFrom(l); toast(l.name + ' archived', [['Undo', undo]]);
      } }, icon('archive'), 'Archive'))));
}

/* ---------- sync ---------- */
/* A server that hasn't been updated yet drops kinds it doesn't know, so those wait here until it says it can take them. */
let kinds = ['list', 'item'];
const unsent = () => [...recs.values()].filter(r => r.dirty && kinds.includes(r.kind));
let state = 'ok', problem = '', busy = false, again = false, timer, touched = Date.now();
const post = (what, body, type = 'application/json') => fetch('api/index.php?do=' + what, { method: 'POST', headers: { 'Content-Type': type, 'X-Device-Token': meta.token }, body });
/* For photos: the answer as it came, or an error like the ones from api(). */
async function send(what, body, type) {
  const r = await post(what, body, type);
  if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || 'The server refused a photo (' + r.status + ').'), { status: r.status });
  return r;
}
async function api(what, body) {
  const r = await post(what, JSON.stringify(body || {}));
  let j; try { j = await r.json(); } catch { j = { error: 'The server sent something unexpected (' + r.status + ').' }; }
  if (!r.ok || j.error) throw Object.assign(new Error(j.error), { status: r.status });
  return j;
}
const setState = (s, p = '') => { const c = s !== state; state = s; problem = p; if (c) drawTop(); };
async function sync() {
  if (!meta.token || !idb) return;
  if (busy) { again = true; return; }
  busy = true;
  try {
    for (let more = true, n = 0; more && n < 200; n++) {
      const sent = unsent().slice(0, 200);
      const res = await api('sync', { since: meta.since, db: meta.db, changes: sent.map(({ id, kind, updated, dirty, ...data }) => ({ id, kind, updated, data })) });
      const touch = new Map(); kinds = res.kinds || ['list', 'item'];
      if (res.reset) {
        for (const r of recs.values()) { const c = { ...r, dirty: true }; recs.set(r.id, c); touch.set(r.id, c); }
        meta.since = 0; meta.db = res.db; await save([...touch.values()]); continue;
      }
      for (const s of sent) { const h = recs.get(s.id); if (h.updated === s.updated) { const c = { ...h, dirty: false }; recs.set(s.id, c); touch.set(s.id, c); } }
      let news = false;
      for (const c of res.changes) {
        const h = recs.get(c.id);
        if (h && h.updated >= c.updated) continue;
        const r = { ...c.data, id: c.id, kind: c.kind, updated: c.updated, dirty: false };
        recs.set(r.id, r); touch.set(r.id, r); news = true;
      }
      const moved = meta.since !== res.seq || meta.db !== res.db;
      meta.since = res.seq; meta.db = res.db;
      if (touch.size || moved) await save([...touch.values()]);
      if (news) render();
      more = res.more || unsent().length > 0;
    }
    setState(stuck ? 'error' : 'ok', stuck); nameLinks(); movePhotos(); renewPush();
  } catch (e) {
    if (e.status === 401) setState('unpaired', e.message);
    else if (e.status) setState('error', e.message);
    else setState('offline');
  }
  busy = false;
  if (again) { again = false; soon(); }
}
/* The server reads page titles, because a browser isn't allowed to. Each address gets one answer: '' means it has none.
   A site that was busy or out of reach gets three tries, a minute apart. */
let naming = false;
const tries = new Map();
async function nameLinks() {
  if (naming) return;
  naming = true;
  try {
    for (const { id } of [...recs.values()].filter(r => r.kind === 'item' && !r.deleted && urlsIn(r.text).length)) {
      for (const url of urlsIn(recs.get(id).text)) {
        if ((recs.get(id).names || {})[url] != null) continue;
        const [n, last] = tries.get(url) || [0, 0];
        if (Date.now() - last < 60000) continue;
        const { title, later } = await api('title', { url: href(url) }), now = recs.get(id);
        if (later && n < 2) { tries.set(url, [n + 1, Date.now()]); continue; }
        if (!now.deleted && urlsIn(now.text).includes(url)) write([{ ...now, names: { ...now.names, [url]: title } }]);
      }
    }
  } catch { /* offline or an older server: the next sync tries again */ }
  naming = false;
}
/* ---------- notifications: the server's cron job sends them, see api/cron.php, and sw.js shows them ----------
   Each device signs up for itself, with its own time of day. */
const canPush = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const base = () => location.href.split(/[?#]/)[0].replace(/[^/]*$/, '');
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
let signedUp = '';
async function signUp(at) {
  const { key } = await api('push'), { pushManager } = await navigator.serviceWorker.ready;
  const same = s => { const k = s.options.applicationServerKey; return k && btoa(String.fromCharCode(...new Uint8Array(k))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === key; };
  let sub = await pushManager.getSubscription();
  if (sub && !same(sub)) { await sub.unsubscribe(); sub = null; }   // from before the server started over
  sub = sub || await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const now = await api('push', { sub: sub.toJSON(), at, zone: zone(), base: base() });
  signedUp = zone(); meta.push = at; await save([]);
  return now;
}
/* Once each time the app opens, and after traveling: the address or the time zone may have changed. */
async function renewPush() {
  if (!meta.push || signedUp === zone() || !canPush()) return;
  signedUp = zone();
  try { if (Notification.permission === 'granted') await signUp(meta.push); else await signOff(); } catch { /* the next time it opens tries again */ }
}
async function signOff() {
  await api('push-off'); meta.push = ''; await save([]);
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
  if (sub) await sub.unsubscribe();
}
function pushPart() {
  const inside = el('div'), about = 'Fergit can tell you on the day that a note, an idea list or a vehicle reminder is dated for. Each one can be turned off where you set its date.';
  const hint = (t, cls = '') => el('p', { class: 'hint' + cls }, t), button = (label, fn, cls = '') => el('button', { type: 'button', class: 'btn' + cls, onclick: async e => {
    const b = e.currentTarget; b.disabled = true;
    try { await fn(); } catch (x) { toast(x.status ? x.message : navigator.onLine ? 'This device couldn’t turn on notifications.' : 'Connect to the internet to change notifications.'); }
    b.disabled = false;
  } }, label);
  const draw = now => {
    if (!canPush()) return inside.replaceChildren(hint(/iPhone|iPad/.test(navigator.userAgent) || apple ? 'On iPhone and iPad, notifications only work in the app on your Home Screen. Add Fergit there and open it from there.' : 'This browser doesn’t support notifications.'));
    if (Notification.permission === 'denied') return inside.replaceChildren(hint('Notifications for Fergit are blocked on this device. Allow them in the device’s settings, then come back.'));
    if (!meta.push) return inside.replaceChildren(hint(about), button('Turn on', async () => {
      /* Asked first, because an iPhone only asks right after a tap. */
      if (await Notification.requestPermission() === 'granted') draw(await signUp('09:00')); else draw();
    }, ' main'));
    const at = el('input', { type: 'time', required: true, value: meta.push, onchange: () => at.value && signUp(at.value).then(draw, x => { at.value = meta.push; toast(x.status ? x.message : 'Connect to the internet to change the time.'); }) });
    const line = now && el('input', { value: now.cron, readOnly: true, 'aria-label': 'Line for cron', onfocus: () => line.select() });
    inside.replaceChildren(hint(about), el('label', { class: 'f' }, 'Time of day', at),
      ...(!now || (now.ago !== null && now.ago < 3600) ? [] : [hint(now.ago === null ? 'Your host isn’t sending reminders yet. Add this line to its cron jobs:' : 'Your host’s cron job hasn’t run since ' + new Date(Date.now() - now.ago * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) + '. It should have this line:', ' err'),
        el('div', { class: 'f' }, line, button('Copy line', () => navigator.clipboard.writeText(line.value).then(() => toast('Copied'), () => line.focus())))]),
      el('div', { class: 'acts' }, button('Send a test', async () => { await api('push-test'); toast('Sent. It should arrive in a moment.'); }), button('Turn off', async () => { await signOff(); draw(); })));
  };
  draw();
  if (meta.push && canPush()) api('push').then(now => { if (now.on || !meta.push) return draw(now); return signUp(meta.push).then(draw); }).catch(() => {});
  return part('bell', 'Notifications', inside);
}

let soonTimer;
const soon = () => { touched = Date.now(); clearTimeout(soonTimer); soonTimer = setTimeout(sync, 400); };
(function poll() { timer = setTimeout(() => { if (!document.hidden) sync(); poll(); }, Date.now() - touched < 120000 ? 5000 : 20000); })();
const newDay = () => { if (drawn && drawn !== dayNow()) { index = null; render(); } };
setInterval(newDay, 20000);
document.addEventListener('visibilitychange', () => { newDay(); touched = Date.now(); sync(); });
addEventListener('online', sync); addEventListener('focus', sync);

/* ---------- new app files: sw.js fetches them in the background, and starting again shows them ----------
   That happens before the first tap after opening the app, or else once it's out of sight, and never over unfinished work. */
let stale = false, idle = true, choosing = false, holds = 0;
/* Work that starting again would cut off. */
function hold(p) { holds++; return p.finally(() => holds--); }
const unfinished = () => holds || choosing || sheet.open || !$('toast').hidden || $('app').classList.contains('typing')
  || [...document.querySelectorAll('input, textarea')].some(n => !['file', 'checkbox', 'radio'].includes(n.type) && n.value !== n.defaultValue);
function startAgain() {
  if (!stale || !(idle || document.hidden) || unfinished()) return;
  try {
    /* A host that changes the files on every request would keep this going round. */
    if (Date.now() - Number(sessionStorage.getItem('renewed')) < 60000) return;
    sessionStorage.setItem('renewed', Date.now());
  } catch { return; }
  /* A letter typed at the last moment and the place on the page come along. */
  addEventListener('pagehide', () => sessionStorage.setItem('carry', JSON.stringify([$('box').value, $('main').scrollTop])));
  location.reload();
}
function carried() {
  try {
    const [text, y] = JSON.parse(sessionStorage.getItem('carry')) || ['', 0]; sessionStorage.removeItem('carry');
    if (text) { $('box').value = text; typed(); pickUp(); } else $('main').scrollTop = y;
  } catch { /* storage is blocked */ }
}
for (const what of ['pointerdown', 'keydown', 'input']) addEventListener(what, () => { idle = false; if (what === 'pointerdown') choosing = false; }, { capture: true, passive: true });
/* The camera or file picker can hide the app while it's open. */
addEventListener('click', e => { if (e.target.type === 'file') choosing = true; }, true);
for (const what of ['change', 'cancel']) addEventListener(what, e => { if (e.target.type === 'file') choosing = false; }, true);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data.go) { location.hash = e.data.go; return; }   // a notification was tapped. An open sheet stays, with what was typed in it
    stale = e.data.changed > performance.timeOrigin; startAgain(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { idle = true; checkFiles(); } startAgain(); });
}
const checkFiles = () => navigator.serviceWorker.ready.then(r => { r.active.postMessage('check'); return r.update(); }).catch(() => {});

/* ---------- archive: everything checked off, expired or put away. Only here, never in the box's results ---------- */
let dig = '', digAll = false, fillArchive = () => {};
const withList = l => [...recs.values()].filter(i => (i.kind === 'item' || i.kind === 'service') && !i.deleted && i.list === l.id && i.archived === l.archived);
function bringBack(r) {
  if (r.kind === 'service' && !getList(r.list)) return toast('Restore ' + recs.get(r.list).name + ' first, then this can go back on it.');
  const l = r.kind === 'list' ? null : getList(r.list);
  const undo = commit(r.kind === 'list' ? [r, ...withList(r)].map(x => ({ ...x, archived: 0 }))
    : r.kind === 'service' ? [{ ...r, archived: 0 }] : [{ ...r, list: l ? l.id : null, archived: 0, done: 0, until: '', once: r.once && l ? l.run || 'next' : 0 }]);
  toast(r.kind === 'list' ? r.name + ' is back' : say(r) + ' is back in ' + (l ? l.name : 'Inbox'), [['Undo', undo]]);
}
function oldList(l) {
  const items = withList(l);
  openSheet(el('h3', {}, l.name), items.length ? el('div', { class: 'rows' }, items.map(i => el('div', { class: 'row' }, el('div', { class: 'go pad' }, el('span', {}, pretty(i, true)))))) : el('p', { class: 'hint' }, 'Nothing was on it.'),
    el('div', { class: 'acts after' }, el('button', { type: 'button', class: 'btn main', onclick: () => { sheet.close(); bringBack(l); } }, 'Restore'), el('button', { type: 'button', class: 'btn', onclick: () => sheet.close() }, 'Close')));
}
function drawArchive() {
  dig = ''; digAll = false;
  const box = el('input', { type: 'search', class: 'dig', placeholder: 'Find in the archive', 'aria-label': 'Find in the archive', autocomplete: 'off', oninput: () => { dig = box.value; digAll = false; fillArchive(); } }), list = el('div');
  fillArchive = () => {
    const toks = words(dig), nameOfList = r => { const l = r.kind !== 'list' && r.list && recs.get(r.list); return l ? l.name : ''; };
    const found = grouped().archive.filter(({ r }) => {
      if (toks.length) return r.kind === 'list' ? toks.every(t => has(norm(r.name), t)) : fits(r, norm(nameOfList(r)), toks);
      const l = r.kind !== 'list' && r.archived && recs.get(r.list);
      return !(l && !l.deleted && l.archived === r.archived);   // shown as one row, the list
    });
    const show = digAll ? found : found.slice(0, 100);
    list.replaceChildren(...(found.length ? [el('div', { class: 'rows', 'data-r': 'archive' }, show.map(({ r, at, why, day }) => {
      const when = day ? asDate(day) : new Date(at), year = when.getFullYear() === new Date().getFullYear() ? '' : ', ' + when.getFullYear();
      return el('div', { class: 'row', 'data-r': r.id }, el('button', { type: 'button', class: 'go', onclick: () => r.kind === 'list' ? oldList(r) : r.kind === 'service' ? editService(r) : editItem(r), 'data-k': 'a' + r.id },
        el('span', {}, r.kind === 'list' ? r.name : pretty(r), el('small', {}, [r.kind === 'list' ? 'List' : nameOfList(r), r.kind === 'service' && doneAt(r), why + ' ' + dateWords(when) + year].filter(Boolean).join(' · ')))),
      r.thumb && el('img', { class: 'thumb', src: r.thumb, alt: '' }),
      el('button', { type: 'button', class: 'btn small', 'aria-label': 'Restore ' + (r.kind === 'list' ? r.name : say(r)), onclick: () => bringBack(r) }, 'Restore'));
    })), found.length > show.length && el('button', { type: 'button', class: 'btn wide', onclick: () => { digAll = true; fillArchive(); } }, 'Show all ' + found.length)].filter(Boolean)
      : [el('p', { class: 'hint' }, toks.length ? 'Nothing in the archive matches that.' : 'Nothing here yet. Notes you check off, archive or let expire are kept here.')]));
  };
  $('main').replaceChildren(box, list);
}

/* ---------- settings ---------- */
const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : 'Computer'; };

/* The choices for one part of look.js. '' follows the device. */
function lookPick(what, title, choices) {
  const row = el('div', { class: 'pick', role: 'group', 'aria-label': title, 'data-look': what }), show = () => { for (const b of row.children) { const on = b.value === look[what]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); } };
  row.append(...choices.map(([value, label, name]) => el('button', { type: 'button', value, onclick: () => { look.set(what, value); show(); } }, name && icon(name), label)));
  show(); row.show = show;
  return el('div', { class: 'f' }, title, row);
}

/* One card of the page. The icon is there to find it by while scrolling. */
const part = (name, title, ...inside) => el('section', { class: 'part' }, el('h2', {}, el('span', { class: 'badge' }, icon(name)), title), ...inside);

function drawSettings(code = '') {
  const paired = meta.token && state !== 'unpaired', main = $('main'), out = [];
  out.push(part('archive', 'Archive', el('p', { class: 'hint' }, 'Notes you checked off, archived or let expire. Nothing is deleted.'), el('button', { type: 'button', class: 'btn', onclick: () => location.hash = '#/archive' }, 'Open archive')));
  out.push(part('palette', 'Look and motion', el('p', { class: 'hint' }, 'These apply to this device only.'),
    lookPick('mode', 'Light or dark', [['', 'Same as device'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']]),
    lookPick('motion', 'Motion', [['', 'Same as device'], ['on', 'On'], ['off', 'Off']])));
  if (!paired) {
    const c = el('input', { value: code, autocapitalize: 'off', autocomplete: 'off', spellcheck: false, required: true }), n = el('input', { value: deviceName() }), err = el('p', { class: 'hint err', role: 'alert' });
    out.push(part('monitor-smartphone', 'Pair this device', el('p', { class: 'hint' }, 'For your first device, use the setup code from config.php. After that, get a code from a device that’s already paired.'),
      el('form', { onsubmit: async e => {
        e.preventDefault(); err.textContent = '';
        try {
          const r = await api('pair', { code: c.value, name: n.value });
          meta.token = r.token; meta.since = 0; state = 'ok';
          for (const x of recs.values()) recs.set(x.id, { ...x, dirty: true });
          await save([...recs.values()]); await sync();
          location.hash = '#/'; toast('Paired. Your lists are syncing.');
        } catch (x) { err.textContent = x.status ? x.message : 'Couldn’t reach the server. Check your connection.'; }
      } }, el('label', { class: 'f' }, 'Code', c), el('label', { class: 'f' }, 'Name for this device', n), err, el('button', { class: 'btn main' }, 'Pair device'))));
  } else {
    const box = el('div', { class: 'rows' });
    const fill = () => api('devices').then(r => box.replaceChildren(...r.devices.map(d => el('div', { class: 'row' },
      el('div', { class: 'go' }, el('span', {}, d.name, el('small', {}, d.me ? 'This device' : 'Last seen ' + new Date(d.seen).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })))),
      el('button', { type: 'button', class: 'btn small bad', onclick: async e => {
        if (e.target.dataset.sure) { try { await api('revoke', { id: d.id }); if (d.me) { meta.token = ''; meta.push = ''; await save([]); drawSettings(); } else fill(); } catch (x) { toast(x.message); } }
        else { e.target.dataset.sure = 1; e.target.textContent = 'Really remove?'; }
      } }, 'Remove'))))).catch(() => box.replaceChildren(el('p', { class: 'hint pad' }, 'Connect to see your devices.')));
    fill();
    out.push(part('monitor-smartphone', 'Devices', box, el('button', { type: 'button', class: 'btn main wide', onclick: pairSheet }, icon('qr-code'), 'Pair another device')));
    out.push(pushPart());
    out.push(part('zap', 'Apple Shortcut', el('p', { class: 'hint' }, 'Take a photo, read the text in it and save both, without opening Fergit.'), el('button', { type: 'button', class: 'btn', onclick: shortcutSheet }, 'Set up the Shortcut')));
    if (problem) out.push(el('p', { class: 'hint err' }, problem));
  }
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: restore });
  out.push(part('database-backup', 'Backup', el('p', { class: 'hint' }, 'The server keeps 14 daily copies. You can also save your own. An exported file has your notes and small previews, not the full photos.'),
    el('div', { class: 'acts' }, el('button', { type: 'button', class: 'btn', onclick: download }, icon('download'), 'Export'), el('button', { type: 'button', class: 'btn', onclick: () => file.click() }, icon('upload'), 'Import'), file)));
  out.push(part('keyboard', 'Quick typing', el('p', { class: 'hint' }, '“milk, eggs, bread” adds three things.'), el('p', { class: 'hint' }, '“milk x2” or “2x milk” on a shopping list or checklist sets how many.'), el('p', { class: 'hint' }, '“gift sam: headphones” saves an idea for Sam, and makes the list if needed.'), el('p', { class: 'hint' }, '“groceries: batteries” goes straight to that list. The first few letters are enough.')));
  main.replaceChildren(...out);
}
/* iOS only installs a Shortcut file that was signed on a Mac, so this one is made by hand. The address holds a key that can only add. */
function shortcutSheet() {
  const spot = el('div', {}, el('button', { type: 'button', class: 'btn', onclick: async () => {
    try {
      const { key } = await api('key'), box = el('input', { value: base() + 'api/index.php?do=add&key=' + key, readOnly: true, 'aria-label': 'Your address', onfocus: e => e.target.select() });
      const copy = el('button', { type: 'button', class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(box.value); copy.textContent = 'Copied'; } catch { box.focus(); } } }, 'Copy address');
      spot.replaceChildren(box, copy);
    } catch (e) { spot.append(el('p', { class: 'hint err' }, e.status ? e.message : 'Connect to the internet to make the address.')); }
  } }, 'Make my address'));
  const step = (name, ...how) => el('li', {}, el('b', {}, name), ...how.map(h => typeof h === 'string' ? el('p', {}, h) : h));
  openSheet(el('h3', {}, 'Apple Shortcut'),
    el('div', { class: 'f' }, 'Your address', spot),
    el('p', { class: 'hint' }, 'Keep it to yourself: anyone who has it can add notes, but not read them. To turn it off, remove “Shortcut” under Devices.'),
    el('p', { class: 'hint' }, 'In the Shortcuts app, make a new shortcut called “Photo note” and add these actions in order:'),
    el('ol', { class: 'steps' },
      step('Take Photo'),
      step('Extract Text from Image', 'Image: Photo'),
      step('Resize Image', 'Image: Photo, not the text. Width: 1500. Height: Auto.'),
      step('Convert Image', 'Image: Resized Image. Format: JPEG. Turn off Preserve Metadata.'),
      step('Get Contents of URL', 'URL: paste your address. Method: POST. Request Body: Form.', 'Add a File field called photo, set to Converted Image.', 'Add a Text field called words, set to Text from Image.'),
      step('Show Notification', 'Text: Contents of URL')),
    el('p', { class: 'hint' }, 'Run it once and allow what it asks for. Then add it to your Home Screen or the Action button, or say its name to Siri.'),
    el('div', { class: 'acts' }, el('button', { type: 'button', class: 'btn', onclick: () => sheet.close() }, 'Close')));
}
/* Only this sheet needs the QR library, so it isn't loaded at startup. */
const loadQr = () => window.qrcode ? Promise.resolve() : new Promise((ok, no) => document.head.append(el('script', { src: 'qrcode.js', onload: ok, onerror: no })));
async function pairSheet() {
  try {
    await loadQr();
    const { code } = await api('code');
    const link = location.href.split(/[?#]/)[0] + '#/pair/' + code;
    const q = qrcode(0, 'M'); q.addData(link); q.make();
    const n = q.getModuleCount(); let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
    const pic = svg([['path', { d }]], 'qr'); pic.setAttribute('viewBox', `0 0 ${n + 8} ${n + 8}`); pic.setAttribute('shape-rendering', 'crispEdges');
    openSheet(el('h3', {}, 'Pair another device'), pic, el('p', { class: 'code' }, code.slice(0, 4) + '-' + code.slice(4)),
      el('p', { class: 'hint' }, 'Scan this, or open the app there and enter the code in Settings. It works once, for 10 minutes.'),
      el('p', { class: 'hint' }, 'On iPhone or iPad, add the app to the Home Screen first, then type the code inside it. Safari and the installed app store things separately.'),
      el('div', { class: 'acts' }, el('button', { type: 'button', class: 'btn', onclick: () => sheet.close() }, 'Close')));
  } catch (e) { toast(e.status ? e.message : 'Connect to the internet to pair a device.'); }
}
function download() {
  const data = { app: 'fergit', version: 1, records: [...recs.values()].map(({ dirty, ...r }) => r) };
  const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' })), download: 'fergit-' + new Date().toISOString().slice(0, 10) + '.json' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const DAY = /^\d{4}-\d\d-\d\d$/;
async function restore(e) {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!['fergit', 'remember'].includes(j.app) || !Array.isArray(j.records)) throw 0;
    const ok = j.records.filter(r => r && typeof r.id === 'string' && (r.kind === 'list' ? typeof r.name === 'string' && TYPES[r.type] : r.kind === 'item' ? typeof r.text === 'string' : r.kind === 'group' ? typeof r.name === 'string' : r.kind === 'service' ? SERVICES[r.what] && DAY.test(r.day) && (!r.next || DAY.test(r.next)) && Array.isArray(r.extras) && r.miles >= 0 : r.kind === 'check' && typeof r.item === 'string' && r.at > 0));
    const plain = r => r && JSON.stringify(Object.entries(r).filter(([k]) => k !== 'updated' && k !== 'dirty').sort());
    const diff = ok.filter(r => plain(r) !== plain(recs.get(r.id)));
    if (!diff.length) return toast('Everything in that file is already here.');
    toast(plural(diff.length, 'change') + ' restored', [['Undo', commit(diff)]]);
  } catch { toast('That isn’t a Fergit backup file.'); }
}

/* ---------- start ---------- */
$('dock').addEventListener('submit', e => { e.preventDefault();
  if (!$('box').value.trim()) return $('box').blur();   // nothing more to write, which puts the box away
  capture($('box').value); $('box').focus();
});
$('quill').addEventListener('click', pickUp);
/* A press that takes the focus away is finished first, so what it was on doesn't move from under it. */
addEventListener('pointerdown', () => { pressing = true; }, true);
for (const kind of ['pointerup', 'pointercancel']) addEventListener(kind, () => { pressing = false; setTimeout(putAway); }, true);
$('dock').addEventListener('focusout', () => setTimeout(putAway));
$('snap').addEventListener('click', () => $('shot').click());
$('shot').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; hold(addPhotos(files)); });
/* iOS only shows pressed styles when something listens for touches. */
document.addEventListener('touchstart', () => {}, { passive: true });
$('box').addEventListener('input', typed);
$('box').addEventListener('paste', e => {
  const t = e.clipboardData.getData('text'), pictures = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'));
  if (!t && pictures.length) { e.preventDefault(); return hold(addPhotos(pictures)); }
  if (!/\n/.test(t.trim())) return;
  e.preventDefault(); $('box').setRangeText(t.trim().split(/\s*\n\s*/).filter(Boolean).join(', '), $('box').selectionStart, $('box').selectionEnd, 'end'); typed();
});
/* Typing anywhere goes to the box. Arrows move through what it found, Escape clears it and then puts it away. */
document.addEventListener('keydown', e => {
  if (sheet.open || aside() || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
  const box = $('box'), at = document.activeElement;
  if (e.key === 'Escape' && box.value) { box.value = ''; typed(); box.focus(); }
  else if (e.key === 'Escape' && isOpen()) { box.blur(); putAway(); $('quill').focus(); }
  else if (finding && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    const all = [box, ...$('main').querySelectorAll('.go')], n = all.length;
    e.preventDefault(); all[(Math.max(0, all.indexOf(at)) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n].focus();
  } else if (at !== box && e.key.length === 1 && e.key !== ' ') { if (e.key === '/') e.preventDefault(); pickUp(); }
});
/* A swipe back moves the page by itself, so it isn't moved twice. Newer browsers say so. On an older iPhone it was a swipe
   if nothing was tapped just before. This fires before hashchange. */
let tapped = 0;
for (const kind of ['click', 'submit', 'keydown']) document.addEventListener(kind, () => tapped = performance.now(), true);
const apple = navigator.vendor.startsWith('Apple') && navigator.maxTouchPoints > 0;
addEventListener('popstate', e => swiped = e.hasUAVisualTransition ?? (apple && performance.now() - tapped > 700));
addEventListener('hashchange', route);
if (window.visualViewport) {
  const vv = visualViewport, fit = () => {
    const a = $('app'), up = innerHeight - vv.height > 120;
    a.classList.toggle('typing', up);
    a.style.height = up ? vv.height + 'px' : ''; a.style.top = up ? vv.offsetTop + 'px' : '';
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
}
/* Changed in another tab. */
addEventListener('storage', () => { look.read(); for (const row of document.querySelectorAll('[data-look]')) row.show(); });
if (tab) tab.onmessage = async () => { await load(); render(); };

(async () => {
  try { idb = await openDb(); await load(); }
  catch { toast('This browser is blocking storage, so nothing will be kept.'); }
  if (!recs.size) seed();
  const p = new URLSearchParams(location.search), title = p.get('title'), words = [p.get('text'), p.get('url')].filter(Boolean).join(' '), [link] = urlsIn(words);
  /* Sharing from a browser sends the title too, so there is nothing to look up. */
  const bare = link && title && !words.replaceAll(link, '').replace(title, '').trim();
  if (bare) shared[link] = title.trim().slice(0, 200);
  const given = bare ? link : [...new Set([title, p.get('text'), p.get('url')].filter(Boolean))].join(' ').replace(/\s*\n\s*/g, ' ');
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  route(); carried();
  if (given) { $('box').value = given; typed(); }
  sync();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(checkFiles, () => {});
})();
