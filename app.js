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
const svg = d => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d); s.append(p); return s;
};
const I = { back: 'M15 5l-7 7 7 7', more: 'M5 12h.01M12 12h.01M19 12h.01', tick: 'M5 12.5l4.5 4.5L19 7.5',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4' };
const uid = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('');
const norm = s => s.trim().toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

/* ---------- storage: everything in memory, mirrored to IndexedDB ---------- */
let index = null;       // lists and items grouped for drawing, rebuilt after any change
const recs = new (class extends Map { set(k, v) { index = null; return super.set(k, v); } })();
const meta = { token: '', since: 0, db: '', recent: [] };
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
  return new Promise(ok => {
    const t = idb.transaction(['recs', 'meta'], 'readwrite');
    for (const r of list) t.objectStore('recs').put(r);
    for (const k in meta) t.objectStore('meta').put(meta[k], k);
    t.oncomplete = () => { tab && tab.postMessage(1); ok(); };
    t.onerror = t.onabort = () => { toast('This device could not save that. Is its storage full?'); ok(); };
  });
}
async function load() {
  for (const [k, v] of await readAll('meta')) meta[k] = v;
  for (const [, r] of await readAll('recs')) { const h = recs.get(r.id); if (!h || r.updated >= h.updated) recs.set(r.id, r); }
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

/* ---------- lists and items ---------- */
const TYPES = {
  kit: ['Checklist', 'The same things each time. Starts fresh every use.'],
  stash: ['Ideas', 'Saved for a person, event or someday.'],
  restock: ['Restock', 'Things you buy again. Checked items wait to come back.'],
};
function grouped() {
  if (index) return index;
  const all = [...recs.values()].filter(r => !r.deleted), items = new Map();
  for (const i of all) {
    if (i.kind !== 'item') continue;
    const id = getList(i.list) ? i.list : null;
    items.has(id) ? items.get(id).push(i) : items.set(id, [i]);
  }
  for (const group of items.values()) group.sort((a, b) => a.order - b.order);
  return index = { lists: all.filter(r => r.kind === 'list').sort((a, b) => a.created - b.created), items };
}
const lists = () => [...grouped().lists];
const getList = id => { const l = id && recs.get(id); return l && !l.deleted ? l : null; };
const itemsOf = id => [...(grouped().items.get(id) || [])];
const normed = new WeakMap();   // records are replaced, never edited, so this can't go stale
const itemKey = i => { let k = normed.get(i); if (k == null) normed.set(i, k = norm(i.text)); return k; };
const kitItems = l => itemsOf(l.id).filter(i => !i.once || i.once === (l.run || 'next'));
const kitLeft = l => kitItems(l).filter(i => i.done !== l.run);
const openItems = l => l.type === 'kit' ? (l.run ? kitLeft(l) : kitItems(l)) : itemsOf(l.id).filter(i => !i.done);

let lastOrder = 0;
const newItem = (list, text, more) => {
  lastOrder = Math.max(Date.now(), lastOrder + 1);
  return { id: uid(), kind: 'item', list, text, created: Date.now(), order: lastOrder, done: 0, ...more };
};
const newList = (type, name, more) => ({ id: uid(), kind: 'list', type, name, created: Date.now(), run: 0, ...more });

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
  const known = split(text).map(norm).map(t => shops.filter(l => itemsOf(l.id).some(i => itemKey(i) === t)));
  if (known.length && known.every(k => k.length === 1 && k[0] === known[0][0])) return { list: known[0][0], body: text };
  return { list: null, body: text, prefix: m && m[1].trim(), rest: m && m[2] };
}
const split = s => s.split(/,\s+|,(?=\D)|\n/).map(t => t.trim()).filter(Boolean);

function capture(text, force) {
  if (!text.trim()) return;
  let r = force ? { list: force, body: (x => x.list === force ? x.body : text.trim())(resolve(text)) } : resolve(text);
  const out = [];
  let l = r.list;
  if (r.make) { l = newList('stash', r.make); out.push(l); }
  const isStash = l && l.type === 'stash';
  const parts = isStash ? [r.body] : split(r.body);
  let already = 0; const kept = [];
  for (const t of parts) {
    const mine = l ? itemsOf(l.id) : [];
    if (l && l.type === 'restock') {
      const same = mine.find(i => norm(i.text) === norm(t));
      if (same) { if (same.done) out.push({ ...same, done: 0 }); else already++; continue; }
      if (kept.includes(norm(t))) continue;
    }
    let more = {};
    if (l && l.type === 'kit') {
      if (kitItems(l).some(i => norm(i.text) === norm(t))) { already++; continue; }
      const always = view.id === l.id ? (kitMode || (l.run ? 'once' : 'always')) === 'always' : false;
      if (!always) more.once = l.run || 'next';
    }
    kept.push(norm(t));
    out.push(newItem(l ? l.id : null, t, more));
  }
  if (l) meta.recent = [l.id, ...meta.recent.filter(x => x !== l.id)].slice(0, 20);
  const where = l ? l.name : 'Inbox';
  if (!out.length) { save([]); toast((parts.length > 1 ? 'Those are' : 'That is') + ' already on ' + where); return done(); }
  const undo = commit(out);
  const items = out.filter(o => o.kind === 'item');
  const acts = [['Undo', undo]];
  let msg = (items.length > 1 ? items.length + ' things added to ' : items[0].text + ' added to ') + where;
  if (l && l.type === 'kit' && !l.run && items.some(i => i.once)) msg += ' for next time';
  if (parts.length > 1) acts.unshift(['Keep as one', () => { undo(); commit([newItem(l ? l.id : null, r.body, items[0].once ? { once: items[0].once } : {})]); }]);
  else if (r.prefix) acts.unshift(['New list “' + r.prefix + '”', () => { undo(); const n = newList('stash', r.prefix); commit([n, newItem(n.id, r.rest)]); }]);
  else if (l && l.type === 'kit' && items[0].once) {
    const past = itemsOf(l.id).filter(i => i.once && i.once !== items[0].once && norm(i.text) === norm(items[0].text));
    if (past.length >= 2) { msg = 'You often add ' + items[0].text; acts.unshift(['Always include it', () => commit([{ ...recs.get(items[0].id), once: 0 }])]); }
  }
  toast(msg, acts); done();
}
function done() { $('box').value = ''; drawChips(); }

/* ---------- checking things off ---------- */
function toggle(i, box) {
  const l = getList(i.list), kit = l && l.type === 'kit', at = box.getBoundingClientRect();
  if (kit) {
    const on = i.done !== l.run, last = on && kitLeft(l).length === 1;
    commit([{ ...i, done: on ? l.run : 0 }]);
    if (on) cheer(at, 'kit', last);
    return;
  }
  const next = { ...i, done: i.done ? 0 : Date.now() };
  if (!i.done && l && l.type === 'restock') next.bought = [...(i.bought || []), Date.now()].slice(-20);
  const undo = commit([next]);
  if (next.done) cheer(at, l ? l.type : 'inbox');
  if (next.done) toast(i.text + (l && l.type === 'restock' ? ' put away until next time' : ' done'), [['Undo', undo]]);
}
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

/* ---------- motion: always runs after the change is saved and drawn, so it never holds anything up ---------- */
const still = matchMedia('(prefers-reduced-motion: reduce)');
const SPRING = 'cubic-bezier(.2, 1.5, .4, 1)', GLIDE = 'cubic-bezier(.2, .8, .2, 1)';
const move = (n, frames, duration, easing = GLIDE) => still.matches ? null : n.animate(frames, { duration, easing });

function cheer(at, type, big) {
  if (navigator.vibrate) navigator.vibrate(big ? [12, 40, 24] : 8);
  if (still.matches) return;
  const fx = el('div', { class: 'fx ' + type, 'aria-hidden': 'true' }), pop = el('span', { class: 'tick' }, svg(I.tick));
  fx.style.left = at.left + at.width / 2 + 'px'; fx.style.top = at.top + at.height / 2 + 'px';
  fx.append(pop); document.body.append(fx);
  move(pop, [{ transform: 'scale(.6)', opacity: 1 }, { transform: 'scale(1.35)', opacity: 1, offset: .45 }, { transform: 'scale(1)', opacity: 0 }], 340);
  const n = big ? 36 : 8;
  for (let k = 0; k < n; k++) {
    const dot = el('i', { class: big ? 'c' + k % 5 : '' }), turn = 2 * Math.PI * (k + Math.random() * .6) / n, far = big ? 70 + Math.random() * 130 : 24 + Math.random() * 12;
    const x = Math.cos(turn) * far, y = Math.sin(turn) * far;
    fx.append(dot);
    move(dot, [{ transform: 'scale(1)', opacity: 1, easing: GLIDE }, { transform: `translate(${x}px, ${y}px) rotate(${x * 3}deg)`, opacity: 1, offset: .5, easing: 'ease-in' },
      { transform: `translate(${x * 1.1}px, ${y + (big ? 90 : 4)}px) rotate(${x * 5}deg) scale(.3)`, opacity: 0 }], big ? 1000 : 380, 'linear');
  }
  setTimeout(() => fx.remove(), big ? 980 : 360);
}

/* Remembers where things were, then after a redraw slides them from there. */
function snapshot() {
  const main = $('main'), rows = main.querySelectorAll('[data-r]');
  if (still.matches || rows.length > 300) return null;
  const was = { top: new Map(), row: new Map(), count: new Map(), bar: new Map() };
  for (const n of main.children) if (n.dataset.s) was.top.set(n.dataset.s, n.getBoundingClientRect().top);
  for (const n of rows) {
    const s = n.closest('[data-s]'), c = n.querySelector('.count');
    was.row.set(n.dataset.r, { s: s.dataset.s, y: n.getBoundingClientRect().top - s.getBoundingClientRect().top });
    if (c) was.count.set(n.dataset.r, c.textContent);
  }
  for (const n of main.querySelectorAll('[data-b]')) was.bar.set(n.dataset.b, n.firstChild.style.width);
  return was;
}
function settle(was) {
  const main = $('main'), jobs = [], y = n => n.getBoundingClientRect().top;
  const appear = n => jobs.push([n, [{ transform: 'translateY(16px) scale(.96)', opacity: 0 }, { transform: 'none', opacity: 1 }], 240, SPRING]);
  const slide = (n, d) => Math.abs(d) > 1 && jobs.push([n, [{ transform: `translateY(${d}px)` }, { transform: 'none' }], 220]);
  /* Measure everything first and animate after, so the browser lays the page out once. */
  for (const n of main.children) if (n.dataset.s) was.top.has(n.dataset.s) ? slide(n, was.top.get(n.dataset.s) - y(n)) : appear(n);
  for (const n of main.querySelectorAll('[data-r]')) {
    const s = n.closest('[data-s]'), old = was.row.get(n.dataset.r), c = n.querySelector('.count');
    if (!was.top.has(s.dataset.s)) continue;
    if (!old || old.s !== s.dataset.s) appear(n); else slide(n, old.y - (y(n) - y(s)));
    if (c && c.textContent && was.count.has(n.dataset.r) && was.count.get(n.dataset.r) !== c.textContent) jobs.push([c, [{ transform: 'scale(1.5)' }, { transform: 'none' }], 320, SPRING]);
  }
  for (const n of main.querySelectorAll('[data-b]')) {
    const from = was.bar.get(n.dataset.b), to = n.firstChild.style.width;
    if (from && from !== to) jobs.push([n.firstChild, [{ width: from }, { width: to }], 320]);
  }
  for (const j of jobs) move(...j);
}

/* ---------- drawing ---------- */
let view = { name: 'home', id: null };
const btnIcon = (d, label, fn, k) => el('button', { type: 'button', class: 'icon', 'aria-label': label, onclick: fn, 'data-k': k }, svg(d));

function itemRow(i, l, opts = {}) {
  const type = l ? l.type : 'inbox';
  const on = type === 'kit' ? !!l.run && i.done === l.run : !!i.done;
  const idle = type === 'kit' && !l.run;
  const asleep = type === 'restock' && i.done;
  const tag = i.once ? (idle ? 'next time only' : 'just this time') : opts.tag;
  return el('div', { class: `row ${type}${on && !asleep ? ' on' : ''}${asleep ? ' asleep' : ''}`, 'data-r': i.id },
    idle ? el('button', { type: 'button', class: 'go', onclick: () => editItem(i), 'data-k': 't' + i.id }, el('span', { class: 'label' }, i.text, tag && el('small', {}, tag)))
      : el('button', { type: 'button', class: 'go', role: 'checkbox', 'aria-checked': String(on), onclick: e => toggle(recs.get(i.id), e.currentTarget.firstChild), 'data-k': 't' + i.id },
        el('span', { class: 'tick' }, svg(I.tick)), el('span', { class: 'label' }, i.text, tag && el('small', {}, tag))),
    btnIcon(I.more, 'Edit ' + i.text, () => editItem(i), 'e' + i.id));
}
const block = (title, rows, side) => el('section', { 'data-s': title || 'main' }, title && el('h2', {}, title, side), el('div', { class: 'rows' }, rows));
const progress = l => { const n = kitItems(l).length, b = el('i'); b.style.width = (n ? 100 * (n - kitLeft(l).length) / n : 0) + '%'; return el('div', { class: 'bar kit', 'data-b': l.id }, b); };

function drawHome() {
  const out = [], all = lists();
  for (const l of all.filter(l => l.type === 'kit' && l.run)) {
    const left = kitLeft(l);
    out.push(el('section', { 'data-s': l.id },
      el('h2', {}, el('button', { type: 'button', class: 'plain', onclick: () => location.hash = '#/l/' + l.id }, l.name), el('span', { class: 'note' }, left.length ? left.length + ' left' : 'All set')),
      progress(l),
      left.length ? el('div', { class: 'rows' }, left.map(i => itemRow(i, l)))
        : el('button', { type: 'button', class: 'btn main wide', onclick: () => finishKit(l) }, 'Finish')));
  }
  const inbox = itemsOf(null).filter(i => !i.done);
  if (inbox.length) out.push(block('Inbox', inbox.map(i => itemRow(i, null))));
  const soonLists = all.filter(l => l.type === 'stash').map(l => [l, nextDate(l)]).filter(([, d]) => d && d.days >= 0 && d.days <= 28).sort((a, b) => a[1].days - b[1].days);
  if (soonLists.length) out.push(block('Coming up', soonLists.map(([l, d]) => el('div', { class: 'row' },
    el('button', { type: 'button', class: 'go pad', onclick: () => location.hash = '#/l/' + l.id }, el('span', { class: 'mark stash' }),
      el('span', {}, l.name, el('small', {}, dayWords(d.days) + ', ' + plural(openItems(l).length, 'idea') + ' saved')))))));
  out.push(block('Lists', all.filter(l => !(l.type === 'kit' && l.run)).map(l => el('div', { class: 'row', 'data-r': l.id },
    el('button', { type: 'button', class: 'go', onclick: () => location.hash = '#/l/' + l.id, 'data-k': 'l' + l.id },
      el('span', { class: 'mark ' + l.type }), el('span', {}, l.name), el('span', { class: 'count' }, openItems(l).length || '')),
    l.type === 'kit' && el('button', { type: 'button', class: 'btn small start', 'aria-label': 'Start ' + l.name, onclick: () => startKit(l) }, 'Start'))),
  el('button', { type: 'button', onclick: () => editList(null) }, 'New list')));
  return out;
}

function drawList(l) {
  const out = [], mine = l.type === 'kit' ? kitItems(l) : itemsOf(l.id);
  if (l.type === 'kit') {
    if (l.run) {
      const left = kitLeft(l).length, old = new Date(l.run).toDateString() !== new Date().toDateString();
      out.push(el('h2', {}, left ? left + ' left' : 'That’s everything', old && el('span', { class: 'note' }, 'Started ' + dateWords(new Date(l.run)))), progress(l));
      if (mine.length) out.push(block('', mine.map(i => itemRow(i, l))));
      out.push(el('button', { type: 'button', class: 'btn wide' + (left ? '' : ' main'), onclick: () => finishKit(l) }, 'Finish'));
    } else {
      out.push(el('section', {}, el('button', { type: 'button', class: 'btn main wide', onclick: () => startKit(l) }, 'Start')));
      out.push(mine.length ? block('What you usually need', mine.map(i => itemRow(i, l))) : el('p', { class: 'hint' }, 'Add the things you need every time.'));
    }
    return out;
  }
  const d = nextDate(l);
  if (d) out.push(el('h2', {}, dateWords(d.when), el('span', { class: 'note' }, dayWords(d.days))));
  const need = mine.filter(i => !i.done), put = mine.filter(i => i.done).sort((a, b) => b.done - a.done);
  if (need.length) out.push(block('', need.map(i => itemRow(i, l))));
  else out.push(el('p', { class: 'hint' }, l.type === 'restock' ? (put.length ? 'Nothing needed. Tap something below to bring it back.' : 'Add what you need. Checked items wait here for next time.') : 'Nothing saved yet.'));
  if (put.length && l.type === 'restock') out.push(block('Not needed now', put.map(i => itemRow(i, l))));
  else if (put.length) out.push(el('details', { open: openDone, ontoggle: e => openDone = e.target.open }, el('summary', {}, 'Done (' + put.length + ')'), el('div', { class: 'rows' }, put.map(i => itemRow(i, l)))));
  return out;
}
let openDone = false;

function drawTop() {
  const top = $('top'), l = getList(view.id);
  top.className = view.name === 'home' ? '' : 'sub';
  const back = btnIcon(I.back, 'Back', () => location.hash = '#/');
  if (view.name === 'home') top.replaceChildren(el('h1', {}, 'Fergit'), syncBadge() || '', btnIcon(I.gear, 'Settings', () => location.hash = '#/settings'));
  else if (view.name === 'settings') top.replaceChildren(back, el('h1', {}, 'Settings'));
  else top.replaceChildren(back, el('h1', {}, l.name), btnIcon(I.more, 'Edit list', () => editList(l)));
}
function syncBadge() {
  const n = [...recs.values()].filter(r => r.dirty).length;
  if (!meta.token) return null;
  if (state === 'unpaired') return el('span', { class: 'sync off' }, 'Not paired');
  if (state === 'offline') return el('span', { class: 'sync' }, n ? 'Offline, ' + n + ' to sync' : 'Offline');
  if (state === 'error') return el('span', { class: 'sync off' }, 'Sync problem');
  return null;
}

function drawChips() {
  const text = $('box').value, box = $('chips');
  const l = getList(view.id);
  if (view.name === 'settings') return box.replaceChildren();
  const chip = (label, on, fn) => el('button', { type: 'button', class: 'chip' + (on ? ' on' : ''), 'aria-pressed': String(!!on), onpointerdown: e => { if (document.activeElement === $('box')) e.preventDefault(); }, onclick: fn }, label);
  if (l) {
    if (l.type !== 'kit') return box.replaceChildren();
    const mode = kitMode || (l.run ? 'once' : 'always');
    const set = m => () => { kitMode = m; drawChips(); };
    return box.replaceChildren(chip('Every time', mode === 'always', set('always')), chip(l.run ? 'Just this time' : 'Next time only', mode === 'once', set('once')));
  }
  const r = text.trim() ? resolve(text) : { list: getList(target) };
  const last = norm(split(r.body || '').pop() || '');
  const score = x => (r.list === x ? 1e6 : 0) + (last.length > 1 && itemsOf(x.id).some(i => itemKey(i).startsWith(last)) ? 1e5 : 0)
    + (x.type === 'kit' && x.run ? 1e4 : 0) + (meta.recent.includes(x.id) ? 100 - meta.recent.indexOf(x.id) : 0);
  const chips = lists().map(x => [score(x), x]).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, x]) => chip(x.name, r.list === x, () => {
    if ($('box').value.trim()) capture($('box').value, x);
    else { target = target === x.id ? null : x.id; drawChips(); $('box').focus(); }
  }));
  if (r.make) chips.unshift(chip('New: ' + r.make, true, () => capture($('box').value)));
  box.replaceChildren(...chips); box.scrollLeft = 0;
}

let drawn = '';
function render() {
  if (view.id && !getList(view.id)) { view = { name: 'home', id: null }; history.replaceState(null, '', '#/'); }
  const key = document.activeElement && document.activeElement.dataset.k, main = $('main'), y = main.scrollTop;
  const here = view.name + (view.id || ''), was = drawn === here && view.name !== 'settings' ? snapshot() : null;
  drawTop();
  if (view.name !== 'settings') main.replaceChildren(...(view.id ? drawList(getList(view.id)) : drawHome()));
  $('dock').hidden = view.name === 'settings';
  drawChips(); main.scrollTop = y;
  if (key) { const n = document.querySelector('[data-k="' + key + '"]'); n && n.focus({ preventScroll: true }); }
  if (was) settle(was);
  else if (drawn && drawn !== here) move(main, [{ transform: `translateX(${view.name === 'home' ? -18 : 18}px)`, opacity: .3 }, { transform: 'none', opacity: 1 }], 160);
  drawn = here;
}
function route() {
  const h = location.hash.slice(2).split('/');
  view = h[0] === 'l' && getList(h[1]) ? { name: 'list', id: h[1] } : h[0] === 'settings' || h[0] === 'pair' ? { name: 'settings', id: null } : { name: 'home', id: null };
  target = null; kitMode = ''; openDone = false;
  render(); $('main').scrollTop = 0;
  if (view.name === 'settings') drawSettings(h[0] === 'pair' ? h[1] : '');
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, acts = []) {
  const t = $('toast');
  t.replaceChildren(el('span', {}, msg), ...acts.map(([label, fn]) => el('button', { type: 'button', onpointerdown: e => { if (document.activeElement === $('box')) e.preventDefault(); }, onclick: () => { t.hidden = true; fn(); } }, label)));
  t.hidden = false; clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, acts.length ? 7000 : 4000);
}

/* ---------- sheets ---------- */
const sheet = $('sheet');
function openSheet(...kids) { sheet.replaceChildren(...kids); sheet.showModal(); }
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

function editItem(i) {
  i = recs.get(i.id);
  let to = getList(i.list) ? i.list : null, once = i.once || 0;
  const text = el('input', { value: i.text, enterKeyHint: 'done' });
  const pick = el('div', { class: 'pick' }), often = el('div', { class: 'pick' });
  const b = (label, on, fn) => el('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => { fn(); draw(); } }, label);
  const draw = () => {
    const l = getList(to);
    pick.replaceChildren(b('Inbox', !to, () => to = null), ...lists().map(x => b(x.name, to === x.id, () => to = x.id)));
    often.hidden = !l || l.type !== 'kit';
    if (!often.hidden) often.replaceChildren(b('Every time', !once, () => once = 0), b(l.run ? 'Just this time' : 'Next time only', !!once, () => once = l.run || 'next'));
  };
  draw();
  const store = more => {
    const l = getList(to), moved = to !== (getList(i.list) ? i.list : null);
    commit([{ ...recs.get(i.id), text: text.value.trim() || i.text, list: to, once: l && l.type === 'kit' ? (once ? l.run || 'next' : 0) : 0, ...(moved ? { done: 0 } : {}), ...more }]);
    sheet.close();
  };
  openSheet(el('form', { onsubmit: e => { e.preventDefault(); store(); } },
    el('label', { class: 'f' }, 'Item', text), el('div', { class: 'f' }, 'List', pick, often),
    el('div', { class: 'acts' }, el('button', { class: 'btn main' }, 'Save'),
      el('button', { type: 'button', class: 'btn', onclick: () => store({ order: Math.min(0, ...itemsOf(to).map(x => x.order)) - 1 }) }, 'To top'),
      el('button', { type: 'button', class: 'btn bad end', onclick: () => { sheet.close(); toast(i.text + ' deleted', [['Undo', commit([{ ...recs.get(i.id), deleted: true }])]]); } }, 'Delete'))));
}

function editList(l) {
  let type = l ? l.type : 'kit';
  const name = el('input', { value: l ? l.name : '', placeholder: 'Beach day, Sam’s birthday, Hardware store', required: true });
  const date = el('input', { type: 'date', value: l && l.date || '' }), yearly = el('input', { type: 'checkbox', checked: l && l.date ? !!l.yearly : true });
  const when = el('div', {}, el('label', { class: 'f' }, 'Date (optional)', date), el('label', { class: 'check' }, yearly, 'Repeats every year'));
  const types = el('div', { class: 'types' });
  const draw = () => {
    if (!l) types.replaceChildren(...Object.entries(TYPES).map(([k, [t, d]]) => el('button', { type: 'button', class: type === k ? 'on' : '', 'aria-pressed': String(type === k), onclick: () => { type = k; draw(); } },
      el('span', { class: 'mark ' + k }), el('span', {}, t, el('small', {}, d)))));
    when.hidden = type !== 'stash';
  };
  draw();
  openSheet(el('form', { onsubmit: e => {
    e.preventDefault();
    const n = name.value.trim(); if (!n) return;
    const more = type === 'stash' ? { date: date.value, yearly: yearly.checked } : {};
    const r = l ? { ...recs.get(l.id), name: n, ...more } : newList(type, n, more);
    commit([r]); sheet.close(); if (!l) location.hash = '#/l/' + r.id;
  } }, el('h3', {}, l ? 'Edit list' : 'New list'), el('label', { class: 'f' }, 'Name', name), types, when,
    el('div', { class: 'acts' }, el('button', { class: 'btn main' }, l ? 'Save' : 'Create list'),
      l && el('button', { type: 'button', class: 'btn bad end', onclick: () => {
        sheet.close();
        const undo = commit([recs.get(l.id), ...itemsOf(l.id)].map(r => ({ ...r, deleted: true })));
        location.hash = '#/'; toast(l.name + ' deleted', [['Undo', undo]]);
      } }, 'Delete list'))));
}

/* ---------- sync ---------- */
let state = 'ok', problem = '', busy = false, again = false, timer, touched = Date.now();
async function api(what, body) {
  const r = await fetch('api/index.php?do=' + what, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Token': meta.token }, body: JSON.stringify(body || {}) });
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
      const sent = [...recs.values()].filter(r => r.dirty).slice(0, 200);
      const res = await api('sync', { since: meta.since, db: meta.db, changes: sent.map(({ id, kind, updated, dirty, ...data }) => ({ id, kind, updated, data })) });
      const touch = new Map();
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
      more = res.more || [...recs.values()].some(r => r.dirty);
    }
    setState('ok');
  } catch (e) {
    if (e.status === 401) setState('unpaired', e.message);
    else if (e.status) setState('error', e.message);
    else setState('offline');
  }
  busy = false;
  if (again) { again = false; soon(); }
}
let soonTimer;
const soon = () => { touched = Date.now(); clearTimeout(soonTimer); soonTimer = setTimeout(sync, 400); };
(function poll() { timer = setTimeout(() => { if (!document.hidden) sync(); poll(); }, Date.now() - touched < 120000 ? 5000 : 20000); })();
document.addEventListener('visibilitychange', () => { touched = Date.now(); sync(); });
addEventListener('online', sync); addEventListener('focus', sync);

/* ---------- settings ---------- */
const deviceName = () => { const u = navigator.userAgent; return /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : 'Computer'; };

function drawSettings(code = '') {
  const paired = meta.token && state !== 'unpaired', main = $('main'), out = [];
  if (!paired) {
    const c = el('input', { value: code, autocapitalize: 'off', autocomplete: 'off', spellcheck: false, required: true }), n = el('input', { value: deviceName() }), err = el('p', { class: 'hint err', role: 'alert' });
    out.push(el('section', {}, el('h2', {}, 'Pair this device'), el('p', { class: 'hint' }, 'For your first device, use the setup code from config.php. After that, get a code from a device that’s already paired.'),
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
        if (e.target.dataset.sure) { try { await api('revoke', { id: d.id }); if (d.me) { meta.token = ''; await save([]); drawSettings(); } else fill(); } catch (x) { toast(x.message); } }
        else { e.target.dataset.sure = 1; e.target.textContent = 'Really remove?'; }
      } }, 'Remove'))))).catch(() => box.replaceChildren(el('p', { class: 'hint pad' }, 'Connect to see your devices.')));
    fill();
    out.push(el('section', {}, el('h2', {}, 'Devices'), box, el('button', { type: 'button', class: 'btn main wide', onclick: pairSheet }, 'Pair another device')));
    if (problem) out.push(el('p', { class: 'hint err' }, problem));
  }
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: restore });
  out.push(el('section', {}, el('h2', {}, 'Backup'), el('p', { class: 'hint' }, 'The server keeps 14 daily copies. You can also save your own.'),
    el('div', { class: 'acts' }, el('button', { type: 'button', class: 'btn', onclick: download }, 'Export'), el('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Import'), file)));
  out.push(el('section', {}, el('h2', {}, 'Quick typing'), el('p', { class: 'hint' }, '“milk, eggs, bread” adds three things.'), el('p', { class: 'hint' }, '“gift sam: headphones” saves an idea for Sam, and makes the list if needed.'), el('p', { class: 'hint' }, '“groceries: batteries” goes straight to that list. The first few letters are enough.')));
  main.replaceChildren(...out);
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
    const pic = svg(d); pic.setAttribute('viewBox', `0 0 ${n + 8} ${n + 8}`); pic.setAttribute('class', 'qr'); pic.setAttribute('shape-rendering', 'crispEdges');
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
async function restore(e) {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!['fergit', 'remember'].includes(j.app) || !Array.isArray(j.records)) throw 0;
    const ok = j.records.filter(r => r && typeof r.id === 'string' && (r.kind === 'list' ? typeof r.name === 'string' && TYPES[r.type] : r.kind === 'item' && typeof r.text === 'string'));
    const plain = r => r && JSON.stringify(Object.entries(r).filter(([k]) => k !== 'updated' && k !== 'dirty').sort());
    const diff = ok.filter(r => plain(r) !== plain(recs.get(r.id)));
    if (!diff.length) return toast('Everything in that file is already here.');
    toast(plural(diff.length, 'change') + ' restored', [['Undo', commit(diff)]]);
  } catch { toast('That isn’t a Fergit backup file.'); }
}

/* ---------- start ---------- */
$('dock').addEventListener('submit', e => { e.preventDefault();
  if ($('box').value.trim()) move($('add').firstElementChild, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-34px)', opacity: 0, offset: .45 }, { transform: 'translateY(26px)', opacity: 0, offset: .46 }, { transform: 'none', opacity: 1 }], 320);
  capture($('box').value); $('box').focus();
});
/* iOS only shows pressed styles when something listens for touches. */
document.addEventListener('touchstart', () => {}, { passive: true });
$('box').addEventListener('input', drawChips);
$('box').addEventListener('paste', e => {
  const t = e.clipboardData.getData('text'); if (!/\n/.test(t.trim())) return;
  e.preventDefault(); $('box').setRangeText(t.trim().split(/\s*\n\s*/).filter(Boolean).join(', '), $('box').selectionStart, $('box').selectionEnd, 'end'); drawChips();
});
document.addEventListener('keydown', e => { if (e.key === '/' && !/INPUT/.test(document.activeElement.tagName) && !sheet.open && view.name !== 'settings') { e.preventDefault(); $('box').focus(); } });
addEventListener('hashchange', route);
if (window.visualViewport) {
  const vv = visualViewport, fit = () => {
    const a = $('app'), up = innerHeight - vv.height > 120;
    a.classList.toggle('typing', up);
    a.style.height = up ? vv.height + 'px' : ''; a.style.top = up ? vv.offsetTop + 'px' : '';
  };
  vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
}
if (tab) tab.onmessage = async () => { await load(); render(); };

(async () => {
  try { idb = await openDb(); await load(); }
  catch { toast('This browser is blocking storage, so nothing will be kept.'); }
  if (!recs.size) seed();
  const p = new URLSearchParams(location.search), shared = [p.get('title'), p.get('text'), p.get('url')].filter(Boolean);
  if (location.search) history.replaceState(null, '', location.pathname + location.hash);
  route();
  if (shared.length) { $('box').value = [...new Set(shared)].join(' ').replace(/\s*\n\s*/g, ' '); drawChips(); }
  if (view.name === 'home' && !lists().some(l => l.run)) $('box').focus();
  sync();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
