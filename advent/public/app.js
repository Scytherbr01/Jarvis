/* Advent Studio — single-page app (no build step, no dependencies).
   Routes:
     /            my calendars
     /new         create wizard
     /edit/:id    editor (needs the edit key, kept in localStorage or ?k=)
     /c/:shareId  the recipient's calendar (?preview=<editKey> for the creator's preview)
*/
'use strict';
(() => {

const ART = window.AdventArt || null; // set when running as a claude.ai Artifact (see artifact/backend.js)
const newTab = (path) => (ART ? { href: path, 'data-link': true } : { href: path, target: '_blank' });

// =============================================================
// tiny DOM helper
// =============================================================
const $ = (s, r = document) => r.querySelector(s);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) if (sv != null) e.style.setProperty(sk, sv); }
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (['value', 'checked', 'selected', 'disabled', 'muted', 'volume'].includes(k)) e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  append(e, kids);
  return e;
}
function append(e, ...kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false || k === true) continue;
    e.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}
function copyText(text, okMsg) {
  const fallback = () => { const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } }); document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} ta.remove(); toast(ok ? okMsg : text); };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); else fallback();
}
const clear = (e) => { while (e.firstChild) e.removeChild(e.firstChild); return e; };

function toast(msg, ms = 2600) {
  const t = h('div', { class: 'toast' }, msg);
  $('#toasts').appendChild(t);
  setTimeout(() => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, ms);
}

function dialog(title, body, { wide } = {}) {
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  let onClose = null;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const ov = h('div', { class: 'overlay', onclick: (e) => { if (e.target === ov) close(); } },
    h('div', { class: 'dialog', style: wide ? { 'max-width': '640px' } : null, role: 'dialog', 'aria-label': title },
      h('div', { class: 'dialog-head' }, h('h3', null, title), h('button', { class: 'btn ghost icon', 'aria-label': 'Close', onclick: () => close() }, '✕')),
      h('div', { class: 'dialog-body' }, body)));
  document.body.appendChild(ov);
  document.addEventListener('keydown', onKey);
  return { close, el: ov, set onClose(fn) { onClose = fn; } };
}
function confirmBox(title, text, okLabel = 'Confirm', danger = false) {
  return new Promise((resolve) => {
    let done = false;
    const d = dialog(title, [
      h('p', { style: { margin: '0 0 18px' } }, text),
      h('div', { class: 'row', style: { 'justify-content': 'flex-end' } },
        h('button', { class: 'btn', onclick: () => { done = true; d.close(); resolve(false); } }, 'Cancel'),
        h('button', { class: 'btn primary', style: danger ? { background: '#c0283c', 'border-color': '#c0283c' } : null, onclick: () => { done = true; d.close(); resolve(true); } }, okLabel)),
    ]);
    d.onClose = () => { if (!done) resolve(false); };
  });
}

// =============================================================
// API
// =============================================================
async function api(path, { method = 'GET', body, key, pin } = {}) {
  if (ART) return ART.request(method, path, body, { key, pin });
  const headers = {};
  if (key) headers['X-Edit-Key'] = key;
  if (pin) headers['X-Pin'] = pin;
  const opts = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(path, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || r.statusText), { status: r.status, data });
  return data;
}
function uploadBlob(calId, key, blob, onProgress) {
  if (ART) return ART.upload(blob, onProgress);
  return new Promise((resolve, reject) => {
    const type = (blob.type || '').split(';')[0];
    if (!type) return reject(new Error('Unknown file type'));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/calendars/${calId}/media`);
    xhr.setRequestHeader('X-Edit-Key', key);
    xhr.setRequestHeader('Content-Type', type);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {}; try { data = JSON.parse(xhr.responseText); } catch {}
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || 'Upload failed'));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(blob);
  });
}
async function prepImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 700 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const max = 2200, scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

// =============================================================
// local storage of "my calendars"
// =============================================================
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const Store = {
  list: () => LS.get('advent.cals', []),
  get: (id) => Store.list().find((c) => c.id === id),
  upsert(entry) {
    const list = Store.list().filter((c) => c.id !== entry.id);
    list.unshift({ ...(Store.get(entry.id) || {}), ...entry });
    LS.set('advent.cals', list);
  },
  remove(id) { LS.set('advent.cals', Store.list().filter((c) => c.id !== id)); },
};

// =============================================================
// dates
// =============================================================
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const fmtDate = (d, o = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(d + 'T12:00:00Z').toLocaleDateString(undefined, { ...o, timeZone: 'UTC' });
const fmtLong = (d) => fmtDate(d, { weekday: 'long', month: 'long', day: 'numeric' });
const fmtTs = (iso) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function todayIn(tz) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}
function secondsToMidnight(tz) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, +x.value]));
    return 86400 - (p.hour * 3600 + p.minute * 60 + p.second);
  } catch { const n = new Date(); return 86400 - (n.getHours() * 3600 + n.getMinutes() * 60 + n.getSeconds()); }
}
const pad = (n) => String(n).padStart(2, '0');
const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
const doorDate = (settings, day) => addDays(settings.startDate, day - 1);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// =============================================================
// themes & options
// =============================================================
const PRESETS = [
  { id: 'classic', name: 'Classic Red', bg: '#8a1426', bg2: '#3d0710', door: '#f6ead7', door2: '#e6cfa8', doorText: '#8a1426', accent: '#e8b44a', text: '#fff7ec', pattern: 'snow', font: 'festive' },
  { id: 'forest', name: 'Pine Forest', bg: '#235a3f', bg2: '#0e2619', door: '#f3efe2', door2: '#d9d1b8', doorText: '#1f4d36', accent: '#e0b04a', text: '#f4f1e6', pattern: 'trees', font: 'serif' },
  { id: 'midnight', name: 'Midnight Gold', bg: '#1b2347', bg2: '#060915', door: '#262e58', door2: '#161b38', doorText: '#f2d27a', accent: '#f2d27a', text: '#eef0ff', pattern: 'stars', font: 'display' },
  { id: 'nordic', name: 'Nordic Snow', bg: '#e4edf4', bg2: '#b4c8d9', door: '#ffffff', door2: '#e4edf4', doorText: '#2b4a66', accent: '#c8102e', text: '#1d3347', pattern: 'snow', font: 'serif' },
  { id: 'candy', name: 'Candy Cane', bg: '#fbe1e8', bg2: '#f3b9c9', door: '#ffffff', door2: '#fde9ef', doorText: '#d6334f', accent: '#2f9e6f', text: '#5a1f2d', pattern: 'stripes', font: 'sans' },
  { id: 'gingerbread', name: 'Gingerbread', bg: '#93613f', bg2: '#4f3020', door: '#f4e1c6', door2: '#e2c193', doorText: '#7a3e1d', accent: '#ffffff', text: '#fff4e6', pattern: 'dots', font: 'hand' },
  { id: 'lavender', name: 'Lavender Dream', bg: '#ebe6f8', bg2: '#c9bfef', door: '#fffdf8', door2: '#f0ebfc', doorText: '#5b4b9a', accent: '#ef8fa6', text: '#3b3266', pattern: 'hearts', font: 'script' },
  { id: 'noir', name: 'Black Tie', bg: '#1a1a1a', bg2: '#000000', door: '#202020', door2: '#2a2a2a', doorText: '#e8c66a', accent: '#e8c66a', text: '#f5f5f5', pattern: 'paper', font: 'display' },
  { id: 'kraft', name: 'Kraft Paper', bg: '#c9a77c', bg2: '#8c6b45', door: '#f8f1e4', door2: '#eadcc2', doorText: '#3c2a1a', accent: '#b3122c', text: '#2e2014', pattern: 'paper', font: 'hand' },
  { id: 'ocean', name: 'Winter Ocean', bg: '#0f5c6e', bg2: '#04252e', door: '#e7f6f7', door2: '#bfe3e7', doorText: '#0c4c5c', accent: '#ffcf6e', text: '#eafcff', pattern: 'snow', font: 'sans' },
];
const PATTERNS = [['plain', 'Plain', '⬜'], ['snow', 'Snow', '❄️'], ['stars', 'Stars', '⭐'], ['dots', 'Dots', '⚪'], ['stripes', 'Stripes', '🍭'], ['trees', 'Trees', '🎄'], ['hearts', 'Hearts', '❤️'], ['paper', 'Paper', '📜']];
const SHAPES = [['rounded', 'Rounded', '▢'], ['square', 'Square', '■'], ['circle', 'Circle', '●'], ['arch', 'Arch', '⌂'], ['gift', 'Gift box', '🎁'], ['ornament', 'Bauble', '🔴'], ['house', 'House', '🏠'], ['ticket', 'Ticket', '🎟️']];
const FONTS = [['festive', 'Festive'], ['serif', 'Elegant'], ['script', 'Script'], ['hand', 'Handwritten'], ['sans', 'Rounded'], ['display', 'Bold'], ['mono', 'Typewriter']];
const LAYOUTS = [['grid', 'In order', '🔢'], ['shuffle', 'Shuffled', '🔀'], ['tree', 'Tree', '🎄'], ['calendar', 'Week view', '📅']];
const WRAP_PATTERNS = [['stars', 'Stars', '⭐'], ['stripes', 'Stripes', '🍭'], ['dots', 'Dots', '⚪'], ['trees', 'Trees', '🎄'], ['hearts', 'Hearts', '❤️'], ['plain', 'Plain', '⬜']];
const TEXT_FONTS = [['body', 'Clean'], ['serif', 'Elegant'], ['script', 'Script'], ['hand', 'Handwritten'], ['festive', 'Festive'], ['mono', 'Typewriter']];
const DOOR_EMOJI = ['🎄', '⭐', '🎁', '❄️', '⛄', '🦌', '🔔', '🕯️', '🍪', '☕', '🧦', '🎅', '🌟', '💝', '📸', '🎵', '💌', '🍫', '🧸', '🎀', '✨', '❤️', '🍷', '🎬', '📖', '🏔️', '🥂', '🌙'];
const REACTIONS = ['❤️', '🥹', '😂', '🎉', '🤗', '😍', '🙏', '🔥'];
const IDEAS = [
  'Record yourself telling the story of how you met.',
  'Hide a photo from your very first trip together.',
  'Write down 5 little things they do that make you smile.',
  'A voucher for breakfast in bed — redeemable any Sunday.',
  'Share the song that reminds you of them, and say why.',
  'A riddle whose answer is where a real gift is hidden.',
  'Record a voice note of you reading their favourite poem.',
  'A throwback photo from childhood, with a caption only they will get.',
  'Write the letter you would give them on their worst day.',
  'A coupon for "one argument I will let you win".',
  'A video of friends and family wishing them happy holidays.',
  'List 3 places you want to go together next year.',
  'Your favourite recipe of theirs, with a promise to cook it.',
  'A voucher for a movie night — they pick, you bring snacks.',
  'Share an inside joke and the photo that started it.',
  'Record the sound of something that reminds you of home.',
  'A playlist link for their next long drive.',
  'A riddle: "What has a heart that doesn\'t beat?" (an artichoke 🥬)',
];
const BLOCKS = {
  text: { icon: '✍️', name: 'Message' },
  photo: { icon: '📷', name: 'Photos' },
  audio: { icon: '🎙️', name: 'Voice note' },
  video: { icon: '🎬', name: 'Video' },
  embed: { icon: '🎵', name: 'Song / link' },
  gift: { icon: '🎁', name: 'Gift voucher' },
  riddle: { icon: '🧩', name: 'Riddle' },
};
function luminance(hex) {
  let c = hex.replace('#', ''); if (c.length === 3) c = c.split('').map((x) => x + x).join('');
  const [r, g, b] = [0, 2, 4].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** An accent colour that reads well on the white door sheet. */
function readableAccent(t) { return [t.accent, t.bg, t.doorText, t.bg2].find((c) => c && luminance(c) < 0.3) || '#8a1426'; }
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

function applyStage(stage, settings, mediaUrl) {
  const t = settings.theme;
  stage.className = `cal-stage pat-${t.pattern} font-${t.font}`;
  const vars = { '--bg': t.bg, '--bg2': t.bg2, '--door': t.door, '--door2': t.door2, '--door-text': t.doorText, '--accent': t.accent, '--text': t.text, '--dim': String((t.bgDim ?? 35) / 100) };
  for (const [k, v] of Object.entries(vars)) stage.style.setProperty(k, v);
  stage.querySelectorAll(':scope > .bg-img, :scope > .bg-pattern').forEach((n) => n.remove());
  if (t.backgroundImage && mediaUrl) stage.prepend(h('div', { class: 'bg-img', style: { 'background-image': `url("${mediaUrl(t.backgroundImage)}")` } }));
  stage.prepend(h('div', { class: 'bg-pattern' }));
}

// =============================================================
// effects: snowfall & confetti
// =============================================================
function startSnow(host, fixed) {
  const c = h('canvas', { class: 'snow', 'aria-hidden': 'true' });
  host.appendChild(c);
  const ctx = c.getContext('2d');
  let w, hgt, flakes = [], raf, alive = true;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  function size() {
    w = fixed ? innerWidth : host.clientWidth; hgt = fixed ? innerHeight : host.clientHeight;
    c.width = w * dpr; c.height = hgt * dpr; c.style.width = w + 'px'; c.style.height = hgt + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(140, (w * hgt) / 9000));
    flakes = Array.from({ length: n }, () => ({ x: Math.random() * w, y: Math.random() * hgt, r: Math.random() * 2.4 + 0.8, s: Math.random() * 0.6 + 0.3, d: Math.random() * Math.PI * 2 }));
  }
  size();
  const ro = new ResizeObserver(size); ro.observe(fixed ? document.body : host);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tick() {
    if (!alive) return;
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    for (const f of flakes) {
      f.y += f.s; f.d += 0.01; f.x += Math.sin(f.d) * 0.4;
      if (f.y > hgt + 5) { f.y = -5; f.x = Math.random() * w; }
      ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2); ctx.fill();
    }
    if (!reduce) raf = requestAnimationFrame(tick);
  }
  tick();
  return () => { alive = false; cancelAnimationFrame(raf); ro.disconnect(); c.remove(); };
}
function confetti(colors = ['#e8b44a', '#b3122c', '#2f9e6f', '#ffffff', '#4a7fd4']) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = h('canvas', { class: 'confetti' });
  document.body.appendChild(c);
  const ctx = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const parts = Array.from({ length: 220 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.55,
    vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 18 - 6, g: 0.38 + Math.random() * 0.1,
    w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3,
    col: colors[Math.floor(Math.random() * colors.length)],
  }));
  const start = performance.now();
  (function f(now) {
    ctx.clearRect(0, 0, c.width, c.height);
    for (const p of parts) {
      p.vy += p.g; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.a += p.va;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.col;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.a * 2))); ctx.restore();
    }
    if (now - start < 4500) requestAnimationFrame(f); else c.remove();
  })(start);
}

// =============================================================
// door grid
// =============================================================
function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function firstPhoto(door) {
  if (door.cover) return door.cover;
  for (const b of door.blocks || []) { if (b.type === 'photo' && b.files && b.files[0]) return b.files[0]; if (b.type === 'gift' && b.image) return b.image; }
  return null;
}

/** doors: [{day, date, unlocked, label, emoji, color, blocks?, cover?}] */
function renderDoors(settings, doors, { today, opened = {}, mediaUrl, onDoor, mini } = {}) {
  const t = settings.theme;
  const n = settings.days;
  const makeDoor = (d) => {
    const finale = d.day === n;
    const isOpened = !!opened[d.day];
    const cls = ['door', d.unlocked ? 'unlocked' : 'locked', isOpened ? 'opened' : 'unopened'];
    if (d.date === today) cls.push('today');
    if (finale) cls.push('finale');
    if (finale && t.bigFinale && (t.layout === 'grid' || t.layout === 'shuffle')) cls.push('big');
    const thumb = d.unlocked && isOpened ? firstPhoto(d) : null;
    const el = h('button', {
      class: cls.join(' '), type: 'button', 'data-day': d.day,
      style: d.color ? { '--dc': d.color } : null,
      'aria-label': `Door ${d.day}${d.label ? ` (${d.label})` : ''}, ${d.unlocked ? 'open' : 'opens ' + fmtLong(d.date)}`,
      onclick: () => onDoor && onDoor(d, el),
    },
      h('span', { class: 'face back' }, thumb && mediaUrl ? h('img', { src: mediaUrl(thumb), alt: '', loading: 'lazy' }) : h('span', { class: 'be' }, d.emoji || (d.empty ? '🌙' : '✨'))),
      h('span', { class: 'face front' },
        d.label ? h('span', { class: 'lbl' }, d.label) : h('span', { class: 'num' }, d.day),
        t.showEmoji && d.emoji ? h('span', { class: 'em' }, d.emoji) : null,
        !d.unlocked ? h('span', { class: 'lock', 'aria-hidden': 'true' }, '🔒') : null,
        h('span', { class: 'knob' })),
      d.date === today && !isOpened && !mini ? h('span', { class: 'badge' }, 'TODAY') : null);
    return el;
  };

  const wrapCls = `shape-${t.shape}`;
  if (t.layout === 'tree') {
    const top = doors.find((d) => d.day === n);
    const rest = doors.filter((d) => d.day !== n);
    const rows = []; let left = rest.length, size = 2;
    while (left >= size) { rows.push(size); left -= size; size++; }
    if (!rows.length && left) { rows.push(left); left = 0; }
    for (let i = rows.length - 1; left > 0; i = i <= 0 ? rows.length - 1 : i - 1) { rows[i]++; left--; }
    const tree = h('div', { class: `tree ${wrapCls}` }, h('div', { class: 'tree-row' }, makeDoor(top)));
    let idx = 0;
    for (const r of rows) tree.appendChild(h('div', { class: 'tree-row' }, rest.slice(idx, idx += r).map(makeDoor)));
    tree.appendChild(h('div', { class: 'trunk' }));
    return tree;
  }
  let list = doors.slice();
  const grid = h('div', { class: `doors layout-${t.layout} ${wrapCls} ${mini ? 'mini' : ''}` });
  if (t.layout === 'shuffle') {
    const r = mulberry(t.seed || 1);
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  }
  if (t.layout === 'calendar') {
    ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach((w) => grid.appendChild(h('div', { class: 'wd' }, mini ? w[0] : w)));
    const wd = (new Date(settings.startDate + 'T12:00:00Z').getUTCDay() + 6) % 7;
    for (let i = 0; i < wd; i++) grid.appendChild(h('div'));
  }
  list.forEach((d) => grid.appendChild(makeDoor(d)));
  return grid;
}

// =============================================================
// door content rendering (shared by recipient, editor preview, keepsake)
// =============================================================
function embedInfo(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host.endsWith('spotify.com')) {
      const m = u.pathname.match(/(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/);
      if (m) return { kind: 'Spotify', src: `https://open.spotify.com/embed/${m[1]}/${m[2]}`, height: m[1] === 'track' || m[1] === 'episode' ? 152 : 380 };
    }
    let yt = null;
    if (host === 'youtu.be') yt = u.pathname.slice(1);
    if (host.endsWith('youtube.com')) yt = u.searchParams.get('v') || (u.pathname.match(/\/(shorts|embed|live)\/([\w-]+)/) || [])[2];
    if (yt && /^[\w-]{6,}$/.test(yt)) return { kind: 'YouTube', src: `https://www.youtube-nocookie.com/embed/${yt}`, ratio: true };
    if (host === 'music.apple.com') return { kind: 'Apple Music', src: url.replace('://music.apple.com', '://embed.music.apple.com'), height: u.searchParams.get('i') ? 175 : 450 };
    if (host === 'soundcloud.com') return { kind: 'SoundCloud', src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(url)}&color=%23b3122c`, height: 166 };
    if (host === 'vimeo.com') { const id = (u.pathname.match(/\/(\d+)/) || [])[1]; if (id) return { kind: 'Vimeo', src: `https://player.vimeo.com/video/${id}`, ratio: true }; }
  } catch {}
  return null;
}

function audioPlayer(src, who, ctx) {
  const audio = new Audio();
  audio.preload = 'metadata'; if (ART) ART.setSrc(audio, src); else audio.src = src;
  if (ctx && ctx.media) ctx.media.push(audio);
  let seed = 0; for (const ch of src) seed = (seed * 31 + ch.charCodeAt(0)) | 0;
  const r = mulberry(seed);
  const bars = Array.from({ length: 42 }, (_, i) => h('i', { style: { height: `${25 + Math.round(Math.abs(Math.sin(i / 3.2)) * 45 + r() * 30)}%` } }));
  const tm = h('div', { class: 'tm' }, '0:00');
  const fmt = (s) => (isFinite(s) ? `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}` : '0:00');
  const pp = h('button', { class: 'pp', 'aria-label': 'Play', onclick: () => { audio.paused ? audio.play().catch(() => toast('Could not play this audio on this device')) : audio.pause(); } }, '▶');
  audio.addEventListener('play', () => { pp.textContent = '❚❚'; pp.setAttribute('aria-label', 'Pause'); ctx && ctx.media && ctx.media.forEach((m) => m !== audio && m.pause()); });
  audio.addEventListener('pause', () => { pp.textContent = '▶'; pp.setAttribute('aria-label', 'Play'); });
  audio.addEventListener('loadedmetadata', () => { tm.textContent = `0:00 / ${fmt(audio.duration)}`; });
  audio.addEventListener('timeupdate', () => {
    const p = audio.duration ? audio.currentTime / audio.duration : 0;
    bars.forEach((b, i) => b.classList.toggle('on', i / bars.length < p));
    tm.textContent = `${fmt(audio.currentTime)}${isFinite(audio.duration) ? ' / ' + fmt(audio.duration) : ''}`;
  });
  audio.addEventListener('ended', () => bars.forEach((b) => b.classList.remove('on')));
  const barWrap = h('div', { class: 'bars', onclick: (e) => { const rc = barWrap.getBoundingClientRect(); if (isFinite(audio.duration)) audio.currentTime = ((e.clientX - rc.left) / rc.width) * audio.duration; } }, bars);
  return h('div', { class: 'player' }, pp, h('div', { class: 'info' }, h('div', { class: 'who' }, who), barWrap, tm));
}

function lightbox(src) {
  const lb = h('div', { class: 'lightbox', onclick: () => lb.remove() }, h('img', { src, alt: '' }));
  document.body.appendChild(lb);
}

function renderBlock(b, ctx) {
  const url = ctx.mediaUrl;
  switch (b.type) {
    case 'text':
      if (!b.text) return null;
      return h('div', { class: `blk blk-text f-${b.font} s-${b.size} a-${b.align}` }, b.text);
    case 'photo': {
      if (!b.files || !b.files.length) return null;
      const style = b.style || 'polaroid';
      const imgs = b.files.map((f, i) => {
        const img = h('img', { src: url(f), alt: b.caption || 'Photo', loading: 'lazy', onclick: () => lightbox(url(f)) });
        return style === 'polaroid' ? h('figure', { style: { '--r': `${[-3, 2, -1.5, 3, -2.5, 1][i % 6]}deg` } }, img) : img;
      });
      return h('div', { class: 'blk' }, h('div', { class: `photos-${style}` }, imgs), b.caption ? h('div', { class: 'caption' }, b.caption) : null);
    }
    case 'audio':
      if (!b.file) return null;
      return h('div', { class: 'blk' }, audioPlayer(url(b.file), b.caption || (b.recorded ? `🎙️ A voice note from ${ctx.senderName || 'me'}` : '🎵 Have a listen'), ctx));
    case 'video': {
      if (!b.file) return null;
      const v = h('video', { src: url(b.file), controls: true, playsinline: true, preload: 'metadata' });
      if (ctx.media) ctx.media.push(v);
      return h('div', { class: 'blk' }, v, b.caption ? h('div', { class: 'caption' }, b.caption) : null);
    }
    case 'embed': {
      if (!b.url) return null;
      const info = embedInfo(b.url);
      const inner = info && !ctx.print && !ART
        ? h('iframe', { class: 'embed-frame', src: info.src, loading: 'lazy', allow: 'autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture', allowfullscreen: true, style: info.ratio ? { 'aspect-ratio': '16/9', height: 'auto' } : { height: info.height + 'px' }, title: info.kind })
        : h('a', { class: 'link-card', href: b.url, target: '_blank', rel: 'noopener noreferrer' }, h('span', { style: { 'font-size': '24px' } }, info ? '🎵' : '🔗'), h('span', null, info ? `Listen on ${info.kind} ↗` : b.url));
      return h('div', { class: 'blk' }, inner, b.caption ? h('div', { class: 'caption' }, b.caption) : null);
    }
    case 'gift': {
      const redeemed = ctx.redeemed && ctx.redeemed[b.id];
      const style = b.style || 'ticket';
      const content = [
        h('div', { class: 'kicker' }, '🎁 A gift for you'),
        h('h3', null, b.title || 'A little something'),
        b.image ? h('img', { src: url(b.image), alt: '' }) : null,
        b.description ? h('div', { class: 'desc' }, b.description) : null,
        b.code ? h('div', { class: 'code' }, h('span', null, b.code), h('button', { class: 'btn small', onclick: () => copyText(b.code, 'Code copied') }, 'Copy')) : null,
        b.instructions ? h('div', { class: 'meta' }, '📝 ', b.instructions) : null,
        b.expires ? h('div', { class: 'meta' }, `⏳ Valid until ${fmtLong(b.expires)}`) : null,
        ctx.print ? null : h('div', { class: 'actions' },
          b.link ? h('a', { class: 'btn small', href: b.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open link ↗') : null,
          ctx.onRedeem ? h('button', { class: 'btn small', onclick: async () => { try { await ctx.onRedeem(b, !!redeemed); wrapper.replaceWith(renderBlock(b, ctx)); } catch (e) { toast(e.message); } } }, redeemed ? '↺ Mark as not used' : '✓ Mark as redeemed') : null),
      ];
      const wrapper = h('div', { class: 'blk' }, h('div', { class: `gift style-${style}` },
        style === 'box' ? h('div', { class: 'gift-in' }, content) : content,
        redeemed ? h('div', { class: 'stamp' }, 'REDEEMED') : null));
      return wrapper;
    }
    case 'riddle': {
      if (!b.question) return null;
      const out = h('div');
      const box = h('div', { class: 'riddle' }, h('div', { class: 'q' }, '🧩 ', b.question), out);
      const reveal = () => { clear(out).appendChild(h('div', { class: 'a' }, b.answer || '🤫')); };
      if (ctx.print) { reveal(); return h('div', { class: 'blk' }, box); }
      const hintBtn = b.hint ? h('button', { class: 'btn small', onclick: () => { hintBtn.replaceWith(h('div', { class: 'muted small', style: { margin: '6px 0' } }, '💡 ', b.hint)); } }, '💡 Hint') : null;
      if (b.mode === 'guess') {
        const inp = h('input', { type: 'text', placeholder: 'Your answer…', style: { 'margin-bottom': '8px', background: '#fff' } });
        const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
        const check = () => {
          if (!inp.value.trim()) return;
          if (norm(inp.value) === norm(b.answer)) { reveal(); toast('🎉 Correct!'); } else { box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake'); toast('Not quite — try again!'); }
        };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') check(); });
        append(out, [inp, h('div', { class: 'row tight' }, h('button', { class: 'btn small primary', onclick: check }, 'Check'), hintBtn, h('button', { class: 'btn small ghost', onclick: reveal }, 'Give up'))]);
      } else {
        append(out, h('div', { class: 'row tight' }, hintBtn, h('button', { class: 'btn small primary', onclick: reveal }, 'Reveal the answer')));
      }
      return h('div', { class: 'blk' }, box);
    }
  }
  return null;
}

/** Opens the door sheet. ctx: {settings, door, mediaUrl, nav:{prev,next}, onClose, interactive, reply, onReply, redeemed, onRedeem} */
function openSheet(ctx) {
  const { settings, door } = ctx;
  ctx.media = [];
  const sheetAccent = readableAccent(settings.theme);
  if (!ctx.senderName) ctx.senderName = settings.senderName;
  const close = () => { ctx.media.forEach((m) => { try { m.pause(); } catch {} }); ov.remove(); document.removeEventListener('keydown', onKey); ctx.onClose && ctx.onClose(); };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowRight' && ctx.nav && ctx.nav.next) { close(); ctx.nav.next(); }
    if (e.key === 'ArrowLeft' && ctx.nav && ctx.nav.prev) { close(); ctx.nav.prev(); }
  };
  const blocks = (door.blocks || []).map((b) => renderBlock(b, ctx)).filter(Boolean);
  const isFinale = door.day === settings.days;
  const body = h('div', { class: 'sheet-body' },
    blocks.length ? blocks : h('div', { class: 'blk', style: { 'text-align': 'center', color: '#8a7b71', padding: '20px 0' } }, h('div', { style: { 'font-size': '40px' } }, '🌙'), 'Nothing behind this door yet… check back soon!'),
    isFinale && settings.finaleMessage ? h('div', { class: 'blk blk-text f-hand s-l a-center', style: { color: sheetAccent } }, settings.finaleMessage) : null,
    ctx.onReply ? replyBox(ctx) : null);
  const ov = h('div', { class: 'sheet-overlay', onclick: (e) => { if (e.target === ov) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': `Door ${door.day}`, style: { '--sheet-accent': sheetAccent } },
      h('div', { class: 'sheet-top' },
        h('div', { class: 'nav' },
          ctx.nav && ctx.nav.prev ? h('button', { class: 'btn small', onclick: () => { close(); ctx.nav.prev(); } }, '‹ Prev') : null,
          ctx.nav && ctx.nav.next ? h('button', { class: 'btn small', onclick: () => { close(); ctx.nav.next(); } }, 'Next ›') : null),
        h('button', { class: 'btn icon', 'aria-label': 'Close', onclick: close }, '✕')),
      h('div', { class: `sheet-hero font-${settings.theme.font}` },
        h('div', { class: 'dnum' }, door.label || door.day),
        h('div', { class: 'ddate' }, fmtLong(door.date)),
        door.title ? h('h2', null, door.title) : null),
      body));
  document.body.appendChild(ov);
  document.addEventListener('keydown', onKey);
  return close;
}

function replyBox(ctx) {
  const cur = ctx.reply || {};
  let emoji = cur.emoji || '';
  const btns = REACTIONS.map((e) => h('button', { class: emoji === e ? 'on' : '', 'aria-label': `React ${e}`, onclick: () => { emoji = emoji === e ? '' : e; btns.forEach((b) => b.classList.toggle('on', b.textContent === emoji)); } }, e));
  const ta = h('textarea', { placeholder: `Leave a note for ${ctx.settings.senderName || 'them'}…`, value: cur.text || '' });
  const status = h('span', { class: 'small', style: { color: '#8a7b71' } }, cur.at ? `Sent ${fmtTs(cur.at)}` : '');
  return h('div', { class: 'reply-box' },
    h('div', { style: { 'font-weight': 700, 'margin-bottom': '8px' } }, `Send ${ctx.settings.senderName || 'them'} a reaction`),
    h('div', { class: 'reacts' }, btns), ta,
    h('div', { class: 'row', style: { 'margin-top': '8px', 'justify-content': 'space-between' } }, status,
      h('button', { class: 'btn primary small', onclick: async () => {
        try { const r = await ctx.onReply({ emoji, text: ta.value.trim() }); status.textContent = r && r.preview ? 'Preview — not sent' : 'Sent ✓'; } catch (e) { toast(e.message); }
      } }, 'Send')));
}

// =============================================================
// voice recorder
// =============================================================
function openRecorder() {
  return new Promise((resolve) => {
    let stream, rec, chunks = [], t0 = 0, timer, raf, analyser, audioCtx, result = null, resolved = false;
    const finish = (v) => { if (!resolved) { resolved = true; resolve(v); } };
    const MAX = 300;
    const timeEl = h('div', { class: 'rec-time' }, '0:00');
    const meter = h('div', { class: 'meter' }, Array.from({ length: 24 }, () => h('i')));
    const btn = h('button', { class: 'rec-btn', 'aria-label': 'Start recording', onclick: () => (rec && rec.state === 'recording' ? stop() : start()) }, '🎙️');
    const msg = h('div', { class: 'muted small' }, 'Tap the microphone to start. Up to 5 minutes.');
    const after = h('div');
    const d = dialog('Record a voice note', h('div', { class: 'rec' }, msg, btn, timeEl, meter, after));
    d.onClose = () => { cleanup(); finish(null); };

    function cleanup() {
      clearInterval(timer); cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      if (audioCtx) audioCtx.close().catch(() => {});
      stream = null; audioCtx = null;
    }
    async function start() {
      clear(after); result = null;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) { msg.textContent = 'Microphone access was blocked. Allow it in your browser settings, or upload an audio file instead.'; return; }
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
      try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
      catch { msg.textContent = 'Recording is not supported in this browser. Please upload an audio file instead.'; cleanup(); return; }
      chunks = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        const dur = (Date.now() - t0) / 1000;
        const type = (rec.mimeType || mime || 'audio/webm').split(';')[0];
        const blob = new Blob(chunks, { type });
        cleanup();
        result = { blob, duration: dur };
        btn.classList.remove('on'); btn.textContent = '🎙️'; btn.setAttribute('aria-label', 'Record again');
        msg.textContent = 'Listen back. Happy with it?';
        clear(after).appendChild(h('div', null,
          h('audio', { src: URL.createObjectURL(blob), controls: true, style: { width: '100%', margin: '10px 0' } }),
          h('div', { class: 'row', style: { 'justify-content': 'center' } },
            h('button', { class: 'btn', onclick: start }, '↺ Record again'),
            h('button', { class: 'btn primary', onclick: () => { finish(result); d.close(); } }, '✓ Use this recording'))));
      };
      // level meter
      try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioCtx.createAnalyser(); analyser.fftSize = 64;
        audioCtx.createMediaStreamSource(stream).connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const bars = [...meter.children];
        const draw = () => { analyser.getByteFrequencyData(data); bars.forEach((b, i) => { b.style.height = `${4 + (data[i % data.length] / 255) * 36}px`; }); raf = requestAnimationFrame(draw); };
        draw();
      } catch {}
      rec.start(250); t0 = Date.now();
      btn.classList.add('on'); btn.textContent = '■'; btn.setAttribute('aria-label', 'Stop recording');
      msg.textContent = 'Recording… tap to stop.';
      timer = setInterval(() => {
        const s = Math.floor((Date.now() - t0) / 1000);
        timeEl.textContent = `${Math.floor(s / 60)}:${pad(s % 60)}`;
        if (s >= MAX) stop();
      }, 250);
    }
    function stop() { if (rec && rec.state === 'recording') rec.stop(); clearInterval(timer); cancelAnimationFrame(raf); [...meter.children].forEach((b) => { b.style.height = '4px'; }); }
  });
}

// =============================================================
// router
// =============================================================
const app = $('#app');
let cleanups = [];
const onCleanup = (fn) => cleanups.push(fn);
let artPath = '/';
let routeQs = new URLSearchParams();
let skipHash = false;
const hashToPath = () => { const m = location.hash.match(/^#c-([a-f0-9]+)$/); return m ? `/c/${m[1]}` : '/'; };
function route() {
  cleanups.forEach((fn) => { try { fn(); } catch {} }); cleanups = [];
  document.querySelectorAll('.sheet-overlay, .overlay, .lightbox, canvas.confetti').forEach((n) => n.remove());
  clear(app); window.scrollTo(0, 0);
  if (!ART) document.documentElement.removeAttribute('data-theme');
  const full = ART ? artPath : location.pathname + location.search;
  const qi = full.indexOf('?');
  const p = qi < 0 ? full : full.slice(0, qi);
  routeQs = new URLSearchParams(qi < 0 ? '' : full.slice(qi + 1));
  let m;
  if (p === '/new') return pageNew();
  if ((m = p.match(/^\/edit\/([a-f0-9]+)/))) return pageEditor(m[1]);
  if ((m = p.match(/^\/c\/([a-f0-9]+)/))) return pageRecipient(m[1]);
  return pageHome();
}
function go(path) {
  if (ART) {
    artPath = path;
    const m = path.match(/^\/c\/([a-f0-9]+)/);
    const want = m ? `#c-${m[1]}` : '';
    if (location.hash !== want && !(want === '' && (location.hash === '' || location.hash === '#'))) { skipHash = true; location.hash = want; }
    route();
  } else { history.pushState({}, '', path); route(); }
}
if (ART) { artPath = hashToPath(); window.addEventListener('hashchange', () => { if (skipHash) { skipHash = false; return; } artPath = hashToPath(); route(); }); }
else window.addEventListener('popstate', route);
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[data-link]');
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && a.target !== '_blank') { e.preventDefault(); go(a.getAttribute('href')); }
});

function topbar(...right) {
  return h('header', { class: 'topbar' }, h('div', { class: 'topbar-in' },
    h('a', { class: 'brand', href: '/', 'data-link': true }, h('span', { class: 'brand-mark' }, h('i'), h('i'), h('i'), h('i')), 'Advent Studio'),
    h('div', { class: 'grow' }), right));
}

// =============================================================
// HOME — my calendars
// =============================================================
async function pageHome() {
  document.title = 'My calendars · Advent Studio';
  const page = h('main', { class: 'page' });
  let list = Store.list(), editor = true;
  if (ART) {
    append(app, [topbar(), page]);
    page.appendChild(h('p', { class: 'muted' }, 'Loading calendars…'));
    editor = await ART.canEdit();
    try { list = await ART.list(); } catch (e) { clear(page).appendChild(h('div', { class: 'card empty-state' }, h('div', { class: 'big-emoji' }, '🔌'), h('p', null, e.message))); return; }
    if (!editor && list.length === 1) return go(`/c/${list[0].shareId}`);
    clear(app);
  }
  append(app, [topbar(editor ? h('a', { class: 'btn primary', href: '/new', 'data-link': true }, '+ New calendar') : null), clear(page)]);
  page.appendChild(h('div', { class: 'home-hero' },
    h('div', null, h('h1', null, editor ? 'Your calendars' : 'Calendars for you'), h('div', { class: 'muted' }, ART ? (editor ? 'Everything you build here is saved with this page. Send each calendar\'s own link to the person it\'s for.' : 'Pick a calendar to open.') : 'Calendars you build on this device are listed here. Open the edit link to work on one from another device.'))));
  if (!list.length && !editor) { page.appendChild(h('div', { class: 'card empty-state' }, h('div', { class: 'big-emoji' }, '🎄'), h('p', null, 'No calendars here yet.'))); return; }
  if (!list.length) {
    page.appendChild(h('div', { class: 'card empty-state' },
      h('div', { class: 'big-emoji' }, '🎄'),
      h('h2', { style: { 'font-family': 'var(--f-serif)', margin: '0 0 6px' } }, 'Make your first calendar'),
      h('p', { class: 'muted', style: { margin: '0 auto 20px', 'max-width': '420px' } }, 'Hide letters, photos, voice notes, videos, songs and gifts behind every door. Each one unlocks on its own day.'),
      h('a', { class: 'btn primary big', href: '/new', 'data-link': true }, 'Start building')));
    return;
  }
  const grid = h('div', { class: 'cal-list' });
  for (const c of list) {
    const th = c.thumb || {};
    grid.appendChild(h('div', { class: 'card cal-card' },
      h('a', { class: 'thumb', href: editor ? `/edit/${c.id}` : `/c/${c.shareId}`, 'data-link': true, style: { background: `radial-gradient(ellipse at top, ${th.bg || '#8a1426'}, ${th.bg2 || '#3d0710'})` } },
        h('div', { class: 'mini-doors' }, Array.from({ length: 12 }, (_, i) => h('i', { style: { background: i === 11 ? th.accent || '#e8b44a' : th.door || '#f6ead7', opacity: 0.92 } })))),
      h('div', { class: 'body' },
        h('h3', null, c.title || `For ${c.recipientName || 'someone special'}`),
        h('div', { class: 'muted small' }, c.startDate ? `${fmtDate(c.startDate, { month: 'short', day: 'numeric' })} – ${fmtDate(addDays(c.startDate, (c.days || 24) - 1), { month: 'short', day: 'numeric' })} · ${plural(c.days || 24, 'door')}` : ''),
        h('div', { class: 'row tight', style: { 'margin-top': '12px' } },
          editor ? h('a', { class: 'btn small primary', href: `/edit/${c.id}`, 'data-link': true }, 'Edit') : h('a', { class: 'btn small primary', href: `/c/${c.shareId}`, 'data-link': true }, 'Open'),
          editor ? h('a', { class: 'btn small', ...newTab(`/c/${c.shareId}?preview=${c.editKey}`) }, 'Preview') : null,
          h('div', { class: 'grow' }),
          ART ? null : h('button', { class: 'btn small ghost', title: 'Remove from this list (does not delete it)', onclick: async () => {
            if (await confirmBox('Remove from list?', 'This only forgets the calendar on this device. Keep its edit link if you want to come back to it.', 'Remove')) { Store.remove(c.id); route(); }
          } }, '✕')))));
  }
  page.appendChild(grid);
}

// =============================================================
// NEW — 3 step wizard
// =============================================================
function occasionPresets() {
  const today = todayIn(localTz());
  let y = +today.slice(0, 4);
  if (today > `${y}-12-24`) y++;
  return [
    { id: 'advent', name: 'Advent', desc: 'Dec 1 → Dec 24 · 24 doors', start: `${y}-12-01`, days: 24 },
    { id: 'advent25', name: 'Advent + Christmas Day', desc: 'Dec 1 → Dec 25 · 25 doors', start: `${y}-12-01`, days: 25 },
    { id: 'twelve', name: '12 Days of Christmas', desc: 'Dec 25 → Jan 5 · 12 doors', start: `${y}-12-25`, days: 12 },
    { id: 'countdown', name: 'Countdown to a date', desc: 'Birthday, trip, wedding…', start: null, days: 14 },
    { id: 'custom', name: 'Custom', desc: 'Pick any start date & length', start: today, days: 24 },
  ];
}

function defaultSettings() {
  const p = PRESETS[0];
  return {
    recipientName: '', senderName: '', title: '', intro: '', finaleMessage: '',
    startDate: occasionPresets()[0].start, days: 24, timezone: localTz(), pin: '',
    theme: { preset: p.id, bg: p.bg, bg2: p.bg2, door: p.door, door2: p.door2, doorText: p.doorText, accent: p.accent, text: p.text, pattern: p.pattern, shape: 'rounded', font: p.font, layout: 'grid', seed: Math.floor(Math.random() * 1e9), snowfall: true, bigFinale: true, confetti: true, showCountdown: true, showEmoji: true, backgroundImage: null, bgDim: 35 },
    wrap: { enabled: true, paper: '#b3122c', ribbon: '#f2c14e', pattern: 'stars', tag: '' },
    music: null,
  };
}
function applyPreset(theme, p) { Object.assign(theme, { preset: p.id, bg: p.bg, bg2: p.bg2, door: p.door, door2: p.door2, doorText: p.doorText, accent: p.accent, text: p.text, pattern: p.pattern, font: p.font }); }

function pageNew() {
  document.title = 'New calendar · Advent Studio';
  const s = defaultSettings();
  let step = 1, occasion = 'advent', countdownTo = addDays(todayIn(localTz()), 14);
  const page = h('main', { class: 'page' });
  append(app, [topbar(), page]);

  const render = () => {
    clear(page);
    const w = h('div', { class: 'wizard' });
    w.appendChild(h('div', { class: 'muted small', style: { 'font-weight': 600 } }, `Step ${step} of 3`));
    w.appendChild(h('div', { class: 'steps' }, [1, 2, 3].map((i) => h('i', { class: i <= step ? 'on' : '' }))));
    if (step === 1) {
      const rn = h('input', { type: 'text', value: s.recipientName, placeholder: 'e.g. Sam', maxlength: 120, oninput: (e) => { s.recipientName = e.target.value; } });
      const sn = h('input', { type: 'text', value: s.senderName, placeholder: 'e.g. Alex', maxlength: 120, oninput: (e) => { s.senderName = e.target.value; } });
      append(w, [h('h2', null, 'Who is it for?'),
        h('label', { class: 'field' }, h('span', null, 'Their name'), rn),
        h('label', { class: 'field' }, h('span', null, 'Your name (how you\'ll sign)'), sn),
        h('div', { class: 'nav' }, h('a', { class: 'btn ghost', href: '/', 'data-link': true }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => { if (!s.recipientName.trim()) { rn.focus(); return toast('Add their name first'); } step = 2; render(); } }, 'Next →'))]);
      setTimeout(() => rn.focus(), 50);
    } else if (step === 2) {
      const opts = occasionPresets();
      const summary = h('div', { class: 'card pad small', style: { 'margin-top': '6px' } });
      const custom = h('div');
      const updSummary = () => {
        const end = addDays(s.startDate, s.days - 1);
        const today = todayIn(s.timezone);
        const early = Math.max(0, Math.min(s.days, daysBetween(s.startDate, today) + 1));
        clear(summary).append(h('b', null, `${fmtLong(s.startDate)} → ${fmtLong(end)}`), h('div', { class: 'muted' }, `${plural(s.days, 'door')}. One unlocks each day at midnight (${s.timezone}).`),
          early > 0 ? h('div', { style: { color: 'var(--ui-warn)', 'margin-top': '6px' } }, `${plural(early, 'door')} will already be open when they receive it — you can still fill ${early === 1 ? 'it' : 'them'}.`) : null);
      };
      const renderCustom = () => {
        clear(custom);
        if (occasion === 'countdown') {
          const sync = () => { s.startDate = addDays(countdownTo, -(s.days - 1)); updSummary(); };
          append(custom, h('div', { class: 'grid2' },
            h('label', { class: 'field' }, h('span', null, 'The big day (last door)'), h('input', { type: 'date', value: countdownTo, onchange: (e) => { if (e.target.value) { countdownTo = e.target.value; sync(); } } })),
            h('label', { class: 'field' }, h('span', null, 'Number of doors (1–31)'), h('input', { type: 'number', min: 1, max: 31, value: s.days, oninput: (e) => { s.days = Math.max(1, Math.min(31, +e.target.value || 1)); sync(); } }))));
          sync();
        } else if (occasion === 'custom') {
          append(custom, h('div', { class: 'grid2' },
            h('label', { class: 'field' }, h('span', null, 'First door opens on'), h('input', { type: 'date', value: s.startDate, onchange: (e) => { if (e.target.value) { s.startDate = e.target.value; updSummary(); } } })),
            h('label', { class: 'field' }, h('span', null, 'Number of doors (1–31)'), h('input', { type: 'number', min: 1, max: 31, value: s.days, oninput: (e) => { s.days = Math.max(1, Math.min(31, +e.target.value || 1)); updSummary(); } }))));
        }
        updSummary();
      };
      const occBtns = opts.map((o) => h('button', { class: `occasion ${occasion === o.id ? 'on' : ''}`, onclick: () => {
        occasion = o.id; if (o.start) s.startDate = o.start; s.days = o.days;
        occBtns.forEach((b, i) => b.classList.toggle('on', opts[i].id === o.id)); renderCustom();
      } }, h('b', null, o.name), h('small', null, o.desc)));
      append(w, [h('h2', null, 'When does it run?'), h('div', { class: 'occasions' }, occBtns), custom, summary,
        h('div', { class: 'nav' }, h('button', { class: 'btn ghost', onclick: () => { step = 1; render(); } }, '← Back'), h('button', { class: 'btn primary', onclick: () => { step = 3; render(); } }, 'Next →'))]);
      renderCustom();
    } else {
      const preview = h('div', { class: 'design-preview', style: { height: '360px', position: 'relative', top: 0 } });
      const renderPreview = () => { const old = preview.firstChild; if (old && old._stopSnow) old._stopSnow(); clear(preview).appendChild(stagePreview(s, null, { mini: true, compact: true })); };
      const presetBtns = PRESETS.map((p) => h('button', { class: `preset ${s.theme.preset === p.id ? 'on' : ''}`, onclick: () => {
        applyPreset(s.theme, p); presetBtns.forEach((b, i) => b.classList.toggle('on', PRESETS[i].id === p.id)); renderPreview();
      } }, h('span', { class: 'sw', style: { background: `linear-gradient(160deg, ${p.bg}, ${p.bg2})` } }, h('i', { style: { background: p.door } }), h('i', { style: { background: p.door } }), h('i', { style: { background: p.door } }), h('i', { style: { background: p.accent } })), h('span', { class: 'nm' }, p.name)));
      const shapeBtns = SHAPES.map(([id, nm, ic]) => h('button', { class: `opt ${s.theme.shape === id ? 'on' : ''}`, onclick: () => { s.theme.shape = id; shapeBtns.forEach((b, i) => b.classList.toggle('on', SHAPES[i][0] === id)); renderPreview(); } }, h('div', { class: 'vis' }, ic), nm));
      const createBtn = h('button', { class: 'btn primary', onclick: async () => {
        createBtn.disabled = true; createBtn.textContent = 'Creating…';
        try {
          const r = await api('/api/calendars', { method: 'POST', body: { settings: s } });
          Store.upsert({ id: r.id, editKey: r.editKey, shareId: r.shareId, recipientName: s.recipientName, title: s.title, startDate: s.startDate, days: s.days, thumb: { bg: s.theme.bg, bg2: s.theme.bg2, door: s.theme.door, accent: s.theme.accent } });
          go(`/edit/${r.id}`);
        } catch (e) { toast(e.message); createBtn.disabled = false; createBtn.textContent = 'Create calendar ✨'; }
      } }, 'Create calendar ✨');
      append(w, [h('h2', null, 'Pick a look'), h('div', { class: 'muted small', style: { 'margin-top': '-10px', 'margin-bottom': '14px' } }, 'You can fine-tune every colour, font and shape later.'),
        h('div', { class: 'presets' }, presetBtns),
        h('div', { class: 'section-title', style: { 'margin-top': '18px' } }, 'Door shape'), h('div', { class: 'opt-grid' }, shapeBtns),
        h('div', { class: 'section-title' }, 'Preview'), preview,
        h('div', { class: 'nav' }, h('button', { class: 'btn ghost', onclick: () => { step = 2; render(); } }, '← Back'), createBtn)]);
      renderPreview();
    }
    page.appendChild(w);
  };
  render();
}

/** A themed stage showing the calendar as the recipient would see it (used in design previews). */
function stagePreview(settings, doors, { mediaUrl, mini, compact, today, onDoor, opened } = {}) {
  const stage = h('div');
  applyStage(stage, settings, mediaUrl);
  today = today || todayIn(settings.timezone);
  const list = Array.from({ length: settings.days }, (_, i) => {
    const d = (doors && doors[i]) || { day: i + 1, blocks: [] };
    const date = doorDate(settings, i + 1);
    return { ...d, day: i + 1, date, unlocked: date <= today, empty: !(d.blocks || []).length };
  });
  const title = settings.title || (settings.recipientName ? `${settings.recipientName}'s Advent` : 'Your Advent');
  stage.appendChild(h('div', { class: 'cal-inner', style: compact ? { padding: '18px 14px 30px' } : null },
    h('div', { class: 'cal-header' },
      settings.recipientName || settings.senderName ? h('div', { class: 'for' }, [settings.recipientName && `For ${settings.recipientName}`, settings.senderName && `from ${settings.senderName}`].filter(Boolean).join(' · ')) : null,
      h('h1', { style: compact ? { 'font-size': '30px' } : null }, title),
      !compact && settings.intro ? h('div', { class: 'intro' }, settings.intro) : null),
    renderDoors(settings, list, { today, mediaUrl, mini, onDoor, opened: opened || {} })));
  if (settings.theme.snowfall) setTimeout(() => { if (stage.isConnected) { const stop = startSnow(stage, false); onCleanup(stop); stage._stopSnow = stop; } }, 0);
  return stage;
}

// =============================================================
// EDITOR
// =============================================================
async function pageEditor(id) {
  const qs = routeQs;
  let entry = Store.get(id);
  let key = ART ? 'art' : qs.get('k') || (entry && entry.editKey);
  const page = h('main', { class: 'page' });
  const saveState = h('div', { class: 'save-state' }, h('span', { class: 'dot' }), h('span', { class: 'lbl' }, 'Loading…'));
  const previewBtn = h('a', { class: 'btn small', ...newTab('#') }, '👀 Preview');
  append(app, [topbar(saveState, previewBtn), page]);
  if (!key) { page.appendChild(h('div', { class: 'card empty-state' }, h('div', { class: 'big-emoji' }, '🔑'), h('h2', null, 'Edit link needed'), h('p', { class: 'muted' }, 'Open this calendar with its full edit link (it contains ?k=…).'))); return; }
  let cal;
  try { cal = await api(`/api/calendars/${id}`, { key }); }
  catch (e) { page.appendChild(h('div', { class: 'card empty-state' }, h('div', { class: 'big-emoji' }, '🤷'), h('h2', null, e.status === 403 ? 'That edit key is not valid' : 'Calendar not found'), h('a', { class: 'btn', href: '/', 'data-link': true }, 'Back home'))); return; }
  if (!ART && qs.get('k')) history.replaceState({}, '', `/edit/${id}`);
  const S = cal.settings;
  const today = cal.today;
  const mediaUrl = (f) => (ART ? ART.mediaUrl(f) : `/api/calendars/${id}/media/${f}?k=${encodeURIComponent(key)}`);
  previewBtn.setAttribute('href', `/c/${cal.shareId}?preview=${key}`);
  const syncStore = () => Store.upsert({ id, editKey: key, shareId: cal.shareId, recipientName: S.recipientName, title: S.title, startDate: S.startDate, days: S.days, thumb: { bg: S.theme.bg, bg2: S.theme.bg2, door: S.theme.door, accent: S.theme.accent } });
  syncStore();

  // ---- saving ----
  let saveTimer = null, saving = false, dirty = false, pendingAgain = false;
  const setState = (cls, txt) => { saveState.className = `save-state ${cls}`; saveState.querySelector('.lbl').textContent = txt; };
  setState('', 'All changes saved');
  const save = () => { dirty = true; setState('saving', 'Saving…'); clearTimeout(saveTimer); saveTimer = setTimeout(flush, 700); };
  async function flush() {
    if (saving) { pendingAgain = true; return; }
    saving = true; dirty = false;
    try { await api(`/api/calendars/${id}`, { method: 'PUT', key, body: { settings: S, doors: cal.doors } }); setState('', 'All changes saved'); syncStore(); }
    catch (e) { dirty = true; setState('error', 'Not saved — retrying'); clearTimeout(saveTimer); saveTimer = setTimeout(flush, 3000); }
    saving = false;
    if (pendingAgain) { pendingAgain = false; flush(); }
  }
  const beforeUnload = (e) => { if (dirty || saving) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  onCleanup(() => { window.removeEventListener('beforeunload', beforeUnload); if (dirty) flush(); });

  // ---- uploads ----
  async function uploadFiles(files, statusEl) {
    const out = [];
    const bar = h('div', { class: 'progress' }, h('i'));
    if (statusEl) statusEl.appendChild(bar);
    try {
      for (let i = 0; i < files.length; i++) {
        let f = files[i];
        if (f.type.startsWith('image/')) f = await prepImage(f);
        const r = await uploadBlob(id, key, f, (p) => { bar.firstChild.style.width = `${((i + p) / files.length) * 100}%`; });
        out.push(r.file);
      }
    } catch (e) { toast(e.message); }
    bar.remove();
    return out;
  }
  function dropZone(label, accept, multiple, onFiles) {
    const input = h('input', { type: 'file', accept, multiple, class: 'hidden', onchange: async () => { const f = [...input.files]; input.value = ''; if (f.length) onFiles(await uploadFiles(f, z)); } });
    const z = h('div', { class: 'drop', tabindex: 0, role: 'button', onclick: (e) => { if (e.target === z || e.target.parentNode === z) input.click(); }, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') input.click(); },
      ondragover: (e) => { e.preventDefault(); z.classList.add('over'); }, ondragleave: () => z.classList.remove('over'),
      ondrop: async (e) => { e.preventDefault(); z.classList.remove('over'); const f = [...e.dataTransfer.files].filter((x) => accept.split(',').some((a) => x.type.startsWith(a.replace('*', '').trim()))); if (f.length) onFiles(await uploadFiles(multiple ? f : f.slice(0, 1), z)); } },
      h('div', null, label), input);
    return z;
  }

  // ---- layout ----
  let tab = 'doors';
  const firstOpenable = cal.doors.find((d) => doorDate(S, d.day) >= today);
  let sel = firstOpenable ? firstOpenable.day : 1;
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const body = h('div');
  const TABS = [['doors', '🚪 Doors'], ['design', '🎨 Design'], ['details', '📝 Details & dates'], ['share', '💌 Share & activity']];
  const renderTabs = () => { clear(tabsEl); TABS.forEach(([k, l]) => tabsEl.appendChild(h('button', { class: tab === k ? 'on' : '', role: 'tab', onclick: () => { tab = k; renderTabs(); renderBody(); } }, l))); };
  const header = h('div', { class: 'row', style: { 'margin-bottom': '14px' } });
  const renderHeader = () => {
    document.title = `${S.title || `For ${S.recipientName || 'someone'}`} · Advent Studio`;
    clear(header).append(h('div', { class: 'grow' },
      h('h1', { style: { 'font-family': 'var(--f-serif)', margin: 0, 'font-size': '28px', 'font-weight': 600 } }, S.title || `${S.recipientName || 'Their'}'s calendar`),
      h('div', { class: 'muted small' }, `For ${S.recipientName || '—'} · ${fmtDate(S.startDate)} → ${fmtDate(addDays(S.startDate, S.days - 1))} · ${cal.doors.filter((d) => d.blocks.length).length}/${S.days} doors filled`)));
  };
  append(page, [header, tabsEl, body]);
  renderHeader(); renderTabs();

  function renderBody() {
    clear(body);
    document.querySelectorAll('.design-preview canvas.snow').forEach((c) => c.remove());
    if (tab === 'doors') body.appendChild(doorsTab());
    if (tab === 'design') body.appendChild(designTab());
    if (tab === 'details') body.appendChild(detailsTab());
    if (tab === 'share') body.appendChild(shareTab());
  }

  // ---------------- DOORS TAB ----------------
  function doorsTab() {
    const wrap = h('div', { class: 'editor-doors' });
    const pickerGrid = h('div', { class: 'grid' });
    const editorCol = h('div');
    const renderPicker = () => {
      clear(pickerGrid);
      cal.doors.forEach((d) => {
        const date = doorDate(S, d.day);
        pickerGrid.appendChild(h('button', {
          class: `dp ${d.blocks.length ? 'filled' : ''} ${date < today ? 'past' : ''} ${date === today ? 'today' : ''} ${sel === d.day ? 'sel' : ''}`,
          title: `${fmtLong(date)}${d.title ? ' — ' + d.title : ''}`, style: d.color ? { 'border-bottom': `3px solid ${d.color}` } : null,
          onclick: () => { sel = d.day; renderPicker(); renderDoorEditor(); },
        }, d.label ? h('span', { style: { 'font-size': '10px' } }, d.label.slice(0, 5)) : d.day, d.emoji ? h('span', { class: 'e' }, d.emoji) : null, h('span', { class: 'st' })));
      });
    };
    const filled = cal.doors.filter((d) => d.blocks.length).length;
    wrap.appendChild(h('div', { class: 'door-picker' }, h('div', { class: 'card pad' },
      h('div', { class: 'row', style: { 'margin-bottom': '10px' } }, h('b', { class: 'grow' }, 'Pick a door'), h('span', { class: 'pill' }, `${filled}/${S.days} filled`)),
      pickerGrid,
      h('div', { class: 'legend' }, h('span', null, h('i', { style: { background: 'var(--ui-good)' } }), 'has content'), h('span', null, h('i', { style: { background: 'var(--ui-line)' } }), 'empty'), h('span', null, h('i', { style: { background: 'var(--ui-soft)', border: '1px solid var(--ui-muted)' } }), 'already unlocked')))));
    wrap.appendChild(editorCol);
    renderPicker();

    function renderDoorEditor() {
      clear(editorCol);
      const d = cal.doors[sel - 1];
      const date = doorDate(S, d.day);
      const until = daysBetween(today, date);
      const opened = cal.activity.opened[d.day];
      const status = date < today || date === today
        ? (opened ? h('span', { class: 'pill good' }, `✓ Opened by ${S.recipientName || 'them'} · ${fmtTs(opened)}`) : h('span', { class: 'pill warn' }, date === today ? '🔓 Unlocks today — edits show instantly' : '🔓 Already unlocked — edits show instantly'))
        : h('span', { class: 'pill' }, `🔒 Opens in ${plural(until, 'day')}`);
      const ideaEl = h('span', null, IDEAS[(d.day * 7) % IDEAS.length]);
      editorCol.appendChild(h('div', { class: 'door-head' },
        h('div', null, h('div', { class: 'muted small', style: { 'font-weight': 600 } }, fmtLong(date)), h('h2', null, `Door ${d.day}`, d.day === S.days ? ' ⭐' : ''), h('div', { style: { 'margin-top': '6px' } }, status)),
        h('div', { class: 'row tight' },
          h('button', { class: 'btn small', disabled: d.day === 1, onclick: () => { sel--; renderPicker(); renderDoorEditor(); } }, '‹'),
          h('button', { class: 'btn small', onclick: () => openSheet({ settings: S, door: { ...d, date }, mediaUrl, redeemed: cal.activity.redeemed }) }, '👀 Preview door'),
          h('button', { class: 'btn small', disabled: d.day === S.days, onclick: () => { sel++; renderPicker(); renderDoorEditor(); } }, '›'))));

      // appearance
      const emojiBtns = DOOR_EMOJI.map((e) => h('button', { class: d.emoji === e ? 'on' : '', onclick: () => { d.emoji = d.emoji === e ? '' : e; emojiBtns.forEach((b) => b.classList.toggle('on', b.textContent === d.emoji)); customEmoji.value = DOOR_EMOJI.includes(d.emoji) ? '' : d.emoji; save(); renderPicker(); } }, e));
      const customEmoji = h('input', { type: 'text', maxlength: 8, placeholder: 'Other', value: DOOR_EMOJI.includes(d.emoji) ? '' : d.emoji, style: { width: '80px' }, oninput: (e) => { d.emoji = e.target.value; emojiBtns.forEach((b) => b.classList.toggle('on', b.textContent === d.emoji)); save(); renderPicker(); } });
      const coverHost = h('div');
      const renderCover = () => {
        clear(coverHost);
        if (d.cover) coverHost.appendChild(h('div', { class: 'thumbs', style: { 'grid-template-columns': '92px' } }, h('div', { class: 't' }, h('img', { src: mediaUrl(d.cover), alt: '' }), h('button', { class: 'x', 'aria-label': 'Remove', onclick: () => { d.cover = null; save(); renderCover(); } }, '✕'))));
        else coverHost.appendChild(dropZone('📷 Add a photo that peeks out once the door is open (optional)', 'image/*', false, (files) => { if (files[0]) { d.cover = files[0]; save(); renderCover(); } }));
      };
      renderCover();
      const details = h('details', { class: 'card', style: { 'margin-bottom': '16px' }, open: !d.blocks.length && !d.title },
        h('summary', { style: { padding: '14px 16px', cursor: 'pointer', 'font-weight': 600 } }, '🚪 Door title & appearance'),
        h('div', { style: { padding: '0 16px 16px' } },
          h('div', { class: 'grid2' },
            h('label', { class: 'field' }, h('span', null, 'Title inside the door'), h('input', { type: 'text', value: d.title, maxlength: 200, placeholder: 'e.g. Remember Lisbon?', oninput: (e) => { d.title = e.target.value; save(); } })),
            h('label', { class: 'field' }, h('span', null, 'Text on the door (instead of the number)'), h('input', { type: 'text', value: d.label, maxlength: 12, placeholder: String(d.day), oninput: (e) => { d.label = e.target.value; save(); renderPicker(); } }))),
          h('div', { class: 'field-label' }, 'Door icon'),
          h('div', { class: 'row tight', style: { 'margin-bottom': '14px' } }, h('div', { class: 'emoji-pick' }, emojiBtns), customEmoji),
          h('div', { class: 'row', style: { 'margin-bottom': '14px' } },
            h('span', { class: 'field-label', style: { margin: 0 } }, 'Door colour'),
            h('input', { type: 'color', value: d.color || S.theme.door, oninput: (e) => { d.color = e.target.value; save(); renderPicker(); } }),
            h('button', { class: 'btn small ghost', onclick: () => { d.color = ''; save(); renderPicker(); renderDoorEditor(); } }, 'Use theme colour')),
          coverHost));
      editorCol.appendChild(details);

      // blocks
      const blocksHost = h('div');
      const renderBlocks = () => {
        clear(blocksHost);
        d.blocks.forEach((b, i) => blocksHost.appendChild(blockEditor(d, b, i, () => { renderBlocks(); renderPicker(); renderHeader(); })));
      };
      renderBlocks();
      editorCol.appendChild(blocksHost);
      editorCol.appendChild(h('div', { class: 'card pad' },
        h('div', { class: 'row', style: { 'margin-bottom': '10px' } }, h('b', { class: 'grow' }, d.blocks.length ? 'Add more to this door' : 'What\'s behind this door?')),
        h('div', { class: 'add-blocks' }, Object.entries(BLOCKS).map(([type, info]) => h('button', { class: 'add-block', onclick: async () => {
          const b = { id: uid(), type };
          if (type === 'text') Object.assign(b, { text: '', font: 'body', size: 'm', align: 'left' });
          if (type === 'photo') Object.assign(b, { files: [], caption: '', style: 'polaroid' });
          if (type === 'gift') Object.assign(b, { title: '', description: '', code: '', instructions: '', expires: '', link: '', image: null, style: 'ticket' });
          if (type === 'riddle') Object.assign(b, { question: '', answer: '', hint: '', mode: 'reveal' });
          if (type === 'embed') Object.assign(b, { url: '', caption: '' });
          if (type === 'audio' || type === 'video') Object.assign(b, { file: null, caption: '' });
          d.blocks.push(b); save(); renderBlocks(); renderPicker(); renderHeader();
          const last = blocksHost.lastElementChild; if (last) { last.scrollIntoView({ behavior: 'smooth', block: 'center' }); const f = last.querySelector('textarea, input[type=text], input[type=url]'); if (f && type !== 'audio') setTimeout(() => f.focus(), 300); }
          if (type === 'audio' && !ART) { const r = await openRecorder(); if (r) { const [f] = await uploadFiles([r.blob], blocksHost.lastElementChild); if (f) { b.file = f; b.recorded = true; b.duration = r.duration; save(); renderBlocks(); } } }
        } }, h('span', { class: 'ic' }, info.icon), info.name))),
        h('div', { class: 'row small muted', style: { 'margin-top': '14px', gap: '6px' } }, '💡 Idea:', ideaEl, h('button', { class: 'btn small ghost', 'aria-label': 'Another idea', onclick: () => { ideaEl.textContent = IDEAS[Math.floor(Math.random() * IDEAS.length)]; } }, '🔀'))));
    }
    renderDoorEditor();
    return wrap;
  }

  function seg(options, value, onChange) {
    const btns = options.map(([v, l]) => h('button', { type: 'button', class: v === value ? 'on' : '', onclick: () => { btns.forEach((b, i) => b.classList.toggle('on', options[i][0] === v)); onChange(v); } }, l));
    return h('div', { class: 'seg' }, btns);
  }

  function blockEditor(door, b, i, rerender) {
    const info = BLOCKS[b.type];
    const bodyEl = h('div', { class: 'block-ed-body' });
    const move = (dir) => { const j = i + dir; if (j < 0 || j >= door.blocks.length) return; [door.blocks[i], door.blocks[j]] = [door.blocks[j], door.blocks[i]]; save(); rerender(); };
    const card = h('div', { class: 'card block-ed' },
      h('div', { class: 'block-ed-head' }, h('span', null, info.icon), h('b', null, info.name),
        h('button', { class: 'btn ghost icon small', 'aria-label': 'Move up', disabled: i === 0, onclick: () => move(-1) }, '↑'),
        h('button', { class: 'btn ghost icon small', 'aria-label': 'Move down', disabled: i === door.blocks.length - 1, onclick: () => move(1) }, '↓'),
        h('button', { class: 'btn ghost icon small danger', 'aria-label': 'Delete', onclick: async () => { if (isEmptyBlock(b) || await confirmBox('Remove this?', `Delete this ${info.name.toLowerCase()} from door ${door.day}?`, 'Delete', true)) { door.blocks.splice(i, 1); save(); rerender(); } } }, '🗑')),
      bodyEl);
    const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
    const txt = (prop, ph, max = 2000) => h('input', { type: 'text', value: b[prop] || '', placeholder: ph, maxlength: max, oninput: (e) => { b[prop] = e.target.value; save(); } });
    const area = (prop, ph, rows = 4) => h('textarea', { rows, placeholder: ph, value: b[prop] || '', oninput: (e) => { b[prop] = e.target.value; save(); } });
    const fontFam = { body: 'var(--f-body)', serif: 'var(--f-serif)', script: 'var(--f-script)', hand: 'var(--f-hand)', festive: 'var(--f-festive)', mono: 'var(--f-mono)' };
    const sizePx = { s: '14px', m: '16px', l: '20px', xl: '26px' };

    switch (b.type) {
      case 'text': {
        const ta = area('text', `Write something for ${S.recipientName || 'them'}…`, 6);
        const style = () => { ta.style.fontFamily = fontFam[b.font]; ta.style.fontSize = sizePx[b.size]; ta.style.textAlign = b.align; };
        style();
        append(bodyEl, [
          h('div', { class: 'row', style: { 'margin-bottom': '10px' } },
            seg(TEXT_FONTS, b.font, (v) => { b.font = v; style(); save(); }),
            seg([['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']], b.size, (v) => { b.size = v; style(); save(); }),
            seg([['left', 'Left'], ['center', 'Center'], ['right', 'Right']], b.align, (v) => { b.align = v; style(); save(); })),
          ta]);
        break;
      }
      case 'photo': {
        const thumbs = h('div', { class: 'thumbs' });
        const renderThumbs = () => {
          clear(thumbs);
          b.files.forEach((f, k) => thumbs.appendChild(h('div', { class: 't' }, h('img', { src: mediaUrl(f), alt: '' }),
            h('button', { class: 'x', 'aria-label': 'Remove photo', onclick: () => { b.files.splice(k, 1); save(); renderThumbs(); } }, '✕'),
            b.files.length > 1 ? h('div', { class: 'mv' },
              k > 0 ? h('button', { 'aria-label': 'Move left', onclick: () => { [b.files[k - 1], b.files[k]] = [b.files[k], b.files[k - 1]]; save(); renderThumbs(); } }, '◀') : null,
              k < b.files.length - 1 ? h('button', { 'aria-label': 'Move right', onclick: () => { [b.files[k + 1], b.files[k]] = [b.files[k], b.files[k + 1]]; save(); renderThumbs(); } }, '▶') : null) : null)));
        };
        renderThumbs();
        append(bodyEl, [thumbs,
          dropZone('📷 Tap to add photos, or drop them here', 'image/*', true, (files) => { b.files.push(...files); b.files = b.files.slice(0, 20); save(); renderThumbs(); }),
          h('div', { class: 'row', style: { margin: '12px 0' } }, h('span', { class: 'field-label', style: { margin: 0 } }, 'Display'), seg([['polaroid', 'Polaroids'], ['grid', 'Grid'], ['stack', 'Swipe'], ['full', 'Full width']], b.style, (v) => { b.style = v; save(); })),
          field('Caption (handwritten style)', txt('caption', 'e.g. Our first snow day ❄️', 1000))]);
        break;
      }
      case 'audio': {
        if (b.file) {
          append(bodyEl, [audioPlayer(mediaUrl(b.file), b.caption || (b.recorded ? `🎙️ A voice note from ${S.senderName || 'me'}` : '🎵 Audio')),
            h('div', { style: { height: '12px' } }),
            field('Label', txt('caption', b.recorded ? `🎙️ A voice note from ${S.senderName || 'me'}` : 'e.g. Our song', 1000)),
            h('div', { class: 'row tight' },
              ART ? null : h('button', { class: 'btn small', onclick: async () => { const r = await openRecorder(); if (r) { const [f] = await uploadFiles([r.blob], bodyEl); if (f) { b.file = f; b.recorded = true; b.duration = r.duration; save(); rerender(); } } } }, '🎙️ Re-record'),
              h('button', { class: 'btn small ghost', onclick: () => { b.file = null; save(); rerender(); } }, 'Remove audio'))]);
        } else {
          append(bodyEl, [
            ART ? h('p', { class: 'hint', style: { 'margin-top': 0 } }, 'Record it with your phone\'s voice recorder app (Voice Memos, Recorder…), then upload it here.') : null,
            ART ? null : h('div', { class: 'row', style: { 'margin-bottom': '10px' } },
              h('button', { class: 'btn primary', onclick: async () => { const r = await openRecorder(); if (r) { const [f] = await uploadFiles([r.blob], bodyEl); if (f) { b.file = f; b.recorded = true; b.duration = r.duration; save(); rerender(); } } } }, '🎙️ Record a voice note'),
              h('span', { class: 'muted small' }, 'or')),
            dropZone(ART ? '🎙️ Upload a voice memo or audio file (m4a, mp3, wav…)' : '⬆️ Upload an audio file (mp3, m4a, wav…)', 'audio/*', false, (files) => { if (files[0]) { b.file = files[0]; b.recorded = false; save(); rerender(); } })]);
        }
        break;
      }
      case 'video': {
        if (b.file) append(bodyEl, [h('video', { src: mediaUrl(b.file), controls: true, playsinline: true, preload: 'metadata', style: { width: '100%', 'border-radius': '12px', 'max-height': '360px', background: '#000' } }),
          h('div', { style: { height: '12px' } }), field('Caption', txt('caption', 'Optional caption', 1000)),
          h('button', { class: 'btn small ghost', onclick: () => { b.file = null; save(); rerender(); } }, 'Replace video')]);
        else append(bodyEl, [dropZone('🎬 Tap to choose or record a video (mp4 / mov / webm, max 60 MB)', 'video/*', false, (files) => { if (files[0]) { b.file = files[0]; save(); rerender(); } }), h('div', { style: { height: '12px' } }), field('Caption', txt('caption', 'Optional caption', 1000))]);
        break;
      }
      case 'embed': {
        const hint = h('div', { class: 'hint' });
        const prev = h('div', { style: { 'margin-top': '10px' } });
        const upd = () => {
          const info = b.url && embedInfo(b.url);
          hint.textContent = !b.url ? 'Paste a Spotify, Apple Music, YouTube, SoundCloud or Vimeo link — or any web link.' : info ? (ART ? `✓ ${info.kind} link — shows as a button that opens it.` : `✓ ${info.kind} detected — it will play right inside the door.`) : 'This will show as a link card.';
          clear(prev); if (info) prev.appendChild(renderBlock({ type: 'embed', url: b.url }, { mediaUrl }));
        };
        const inp = h('input', { type: 'url', value: b.url || '', placeholder: 'https://open.spotify.com/track/…', oninput: (e) => { b.url = e.target.value.trim(); save(); clearTimeout(inp._t); inp._t = setTimeout(upd, 500); } });
        append(bodyEl, [h('label', { class: 'field' }, h('span', null, 'Link'), inp, hint), field('Caption', txt('caption', 'e.g. This one always makes me think of you', 1000)), prev]);
        upd();
        break;
      }
      case 'gift': {
        const imgHost = h('div');
        const renderImg = () => {
          clear(imgHost);
          if (b.image) imgHost.appendChild(h('div', { class: 'thumbs', style: { 'grid-template-columns': '120px' } }, h('div', { class: 't' }, h('img', { src: mediaUrl(b.image), alt: '' }), h('button', { class: 'x', onclick: () => { b.image = null; save(); renderImg(); } }, '✕'))));
          else imgHost.appendChild(dropZone('🖼️ Add a picture of the gift (optional)', 'image/*', false, (f) => { if (f[0]) { b.image = f[0]; save(); renderImg(); } }));
        };
        renderImg();
        append(bodyEl, [
          h('div', { class: 'row', style: { 'margin-bottom': '12px' } }, h('span', { class: 'field-label', style: { margin: 0 } }, 'Style'), seg([['ticket', '🎟️ Ticket'], ['card', '💳 Card'], ['box', '🎁 Wrapped']], b.style, (v) => { b.style = v; save(); })),
          field('What is it?', txt('title', 'e.g. One weekend away — you pick where', 200)),
          field('Description', area('description', 'Tell them about the gift…', 3)),
          h('div', { class: 'grid2' },
            field('Code / voucher number (optional)', txt('code', 'e.g. XMAS-2026', 200)),
            field('Valid until (optional)', h('input', { type: 'date', value: b.expires || '', onchange: (e) => { b.expires = e.target.value; save(); } }))),
          field('How to redeem (optional)', area('instructions', 'e.g. Show this to me any Saturday morning', 2)),
          field('Link (optional)', h('input', { type: 'url', value: b.link || '', placeholder: 'https://…', oninput: (e) => { b.link = e.target.value.trim(); save(); } }), 'For e-gift cards, tickets or bookings.'),
          imgHost,
          cal.activity.redeemed[b.id] ? h('div', { class: 'pill good', style: { 'margin-top': '10px' } }, `✓ Redeemed ${fmtTs(cal.activity.redeemed[b.id])}`) : null]);
        break;
      }
      case 'riddle': {
        append(bodyEl, [
          h('div', { class: 'row', style: { 'margin-bottom': '12px' } }, h('span', { class: 'field-label', style: { margin: 0 } }, 'How it works'), seg([['reveal', 'Tap to reveal'], ['guess', 'They must guess']], b.mode, (v) => { b.mode = v; save(); })),
          field('Riddle or question', area('question', 'e.g. I have keys but open no locks…', 3)),
          field('Answer', txt('answer', 'e.g. A piano 🎹', 2000), 'When guessing, matching ignores capitals, spaces and punctuation.'),
          field('Hint (optional)', txt('hint', 'e.g. You play it at Grandma\'s', 1000))]);
        break;
      }
    }
    return card;
  }
  const isEmptyBlock = (b) => (b.type === 'text' && !b.text) || (b.type === 'photo' && !b.files.length) || ((b.type === 'audio' || b.type === 'video') && !b.file) || (b.type === 'embed' && !b.url) || (b.type === 'gift' && !b.title && !b.description && !b.code) || (b.type === 'riddle' && !b.question);

  // ---------------- DESIGN TAB ----------------
  function designTab() {
    const t = S.theme;
    const preview = h('div', { class: 'design-preview' });
    const renderPreview = () => {
      const old = preview.firstChild;
      if (old && old._stopSnow) old._stopSnow();
      clear(preview).appendChild(stagePreview(S, cal.doors, { mediaUrl, today, opened: cal.activity.opened, onDoor: (d, el) => { if (!d.unlocked) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); } else openSheet({ settings: S, door: d, mediaUrl, redeemed: cal.activity.redeemed }); } }));
    };
    const changed = () => { save(); renderPreview(); };
    const optGroup = (items, cur, onPick, visFn) => {
      const btns = items.map(([id, nm, ic]) => h('button', { class: `opt ${cur() === id ? 'on' : ''}`, onclick: () => { onPick(id); btns.forEach((b, i) => b.classList.toggle('on', items[i][0] === cur())); changed(); } }, h('div', { class: 'vis' }, visFn ? visFn(id) : ic), nm));
      return h('div', { class: 'opt-grid' }, btns);
    };
    const colorInputs = h('div', { class: 'colors' });
    const renderColors = () => {
      clear(colorInputs);
      [['bg', 'Background'], ['bg2', 'Background edge'], ['door', 'Doors'], ['door2', 'Door shading'], ['doorText', 'Door numbers'], ['accent', 'Accent / glow'], ['text', 'Title text']].forEach(([k, l]) =>
        colorInputs.appendChild(h('label', null, h('input', { type: 'color', value: t[k], oninput: (e) => { t[k] = e.target.value; t.preset = 'custom'; presetBtns.forEach((b) => b.classList.remove('on')); clearTimeout(colorInputs._t); colorInputs._t = setTimeout(changed, 120); } }), l)));
    };
    const presetBtns = PRESETS.map((p) => h('button', { class: `preset ${t.preset === p.id ? 'on' : ''}`, onclick: () => { applyPreset(t, p); presetBtns.forEach((b, i) => b.classList.toggle('on', PRESETS[i].id === p.id)); renderColors(); changed(); } },
      h('span', { class: 'sw', style: { background: `linear-gradient(160deg, ${p.bg}, ${p.bg2})` } }, h('i', { style: { background: p.door } }), h('i', { style: { background: p.door } }), h('i', { style: { background: p.door } }), h('i', { style: { background: p.accent } })), h('span', { class: 'nm' }, p.name)));
    renderColors();
    const toggle = (obj, k, label, desc) => h('label', { class: 'toggle' }, h('span', null, h('div', { style: { 'font-weight': 600 } }, label), desc ? h('div', { class: 'hint', style: { margin: 0 } }, desc) : null), h('input', { type: 'checkbox', checked: !!obj[k], onchange: (e) => { obj[k] = e.target.checked; changed(); } }));

    const bgHost = h('div');
    const renderBg = () => {
      clear(bgHost);
      if (t.backgroundImage) bgHost.appendChild(h('div', { class: 'row' }, h('div', { class: 'thumbs', style: { 'grid-template-columns': '92px', margin: 0 } }, h('div', { class: 't' }, h('img', { src: mediaUrl(t.backgroundImage), alt: '' }))),
        h('div', { class: 'grow' }, h('div', { class: 'field-label' }, 'Darken photo'), h('input', { type: 'range', min: 0, max: 90, value: t.bgDim, style: { width: '100%' }, oninput: (e) => { t.bgDim = +e.target.value; clearTimeout(bgHost._t); bgHost._t = setTimeout(changed, 100); } }),
          h('button', { class: 'btn small ghost', onclick: () => { t.backgroundImage = null; changed(); renderBg(); } }, 'Remove photo'))));
      else bgHost.appendChild(dropZone('🖼️ Use your own photo as the background', 'image/*', false, (f) => { if (f[0]) { t.backgroundImage = f[0]; changed(); renderBg(); } }));
    };
    renderBg();

    const w = S.wrap;
    const musicHost = h('div');
    const renderMusic = () => {
      clear(musicHost);
      if (S.music) append(musicHost, [audioPlayer(mediaUrl(S.music.file), S.music.name || 'Background music'), h('div', { style: { height: '8px' } }),
        h('label', { class: 'field' }, h('span', null, 'Song name'), h('input', { type: 'text', value: S.music.name || '', maxlength: 200, oninput: (e) => { S.music.name = e.target.value; save(); } })),
        toggle(S.music, 'autoplay', 'Start playing after unwrapping', 'Browsers only allow sound after a tap, so it starts when they unwrap the gift.'),
        h('button', { class: 'btn small ghost', onclick: () => { S.music = null; save(); renderMusic(); } }, 'Remove music')]);
      else musicHost.appendChild(dropZone('🎶 Upload background music (mp3 / m4a) that plays while they browse', 'audio/*', false, (f) => { if (f[0]) { S.music = { file: f[0], name: '', autoplay: true }; save(); renderMusic(); } }));
    };
    renderMusic();

    const controls = h('div', null,
      h('div', { class: 'section-title' }, 'Theme'), h('div', { class: 'presets' }, presetBtns),
      h('div', { class: 'section-title' }, 'Colours'), colorInputs,
      h('div', { class: 'section-title' }, 'Background pattern'), optGroup(PATTERNS, () => t.pattern, (v) => { t.pattern = v; }),
      h('div', { class: 'section-title' }, 'Background photo'), bgHost,
      h('div', { class: 'section-title' }, 'Door shape'), optGroup(SHAPES, () => t.shape, (v) => { t.shape = v; }),
      h('div', { class: 'section-title' }, 'Number font'), optGroup(FONTS, () => t.font, (v) => { t.font = v; }, (id) => h('span', { style: { 'font-family': `var(--f-${id})`, 'font-size': '22px', 'font-weight': 700 } }, '24')),
      h('div', { class: 'section-title' }, 'Arrangement'), optGroup(LAYOUTS, () => t.layout, (v) => { t.layout = v; }),
      h('button', { class: 'btn small ghost', style: { 'margin-top': '6px' }, onclick: () => { t.seed = Math.floor(Math.random() * 1e9); if (t.layout !== 'shuffle') { t.layout = 'shuffle'; renderBody(); } changed(); } }, '🔀 Reshuffle doors'),
      h('div', { class: 'section-title' }, 'Effects'),
      h('div', { class: 'card', style: { padding: '2px 16px' } },
        toggle(t, 'snowfall', 'Falling snow'), toggle(t, 'bigFinale', 'Make the last door bigger'), toggle(t, 'confetti', 'Confetti on the last door'),
        toggle(t, 'showCountdown', 'Show countdown to the next door'), toggle(t, 'showEmoji', 'Show icons on doors')),
      h('div', { class: 'section-title' }, 'Gift wrapping'),
      h('div', { class: 'card pad' },
        h('label', { class: 'toggle', style: { 'padding-top': 0 } }, h('span', null, h('div', { style: { 'font-weight': 600 } }, 'Wrap it up'), h('div', { class: 'hint', style: { margin: 0 } }, 'They pull a ribbon to unwrap the calendar the first time they open the link.')), h('input', { type: 'checkbox', checked: w.enabled, onchange: (e) => { w.enabled = e.target.checked; save(); } })),
        h('div', { class: 'colors', style: { margin: '12px 0' } },
          h('label', null, h('input', { type: 'color', value: w.paper, oninput: (e) => { w.paper = e.target.value; save(); } }), 'Paper'),
          h('label', null, h('input', { type: 'color', value: w.ribbon, oninput: (e) => { w.ribbon = e.target.value; save(); } }), 'Ribbon')),
        h('div', { class: 'field-label' }, 'Paper pattern'),
        optGroup(WRAP_PATTERNS, () => w.pattern, (v) => { w.pattern = v; }),
        h('label', { class: 'field', style: { 'margin-top': '12px' } }, h('span', null, 'Gift tag message'), h('textarea', { rows: 2, maxlength: 300, placeholder: `To ${S.recipientName || 'you'}, with love — ${S.senderName || 'me'}`, value: w.tag, oninput: (e) => { w.tag = e.target.value; save(); } })),
        h('a', { class: 'btn small', ...newTab(`/c/${cal.shareId}?preview=${key}&unwrap=1`) }, '🎁 Try the unwrapping')),
      h('div', { class: 'section-title' }, 'Music'), musicHost);
    const wrap = h('div', { class: 'design-wrap' }, controls, h('div', { class: 'design-side' }, h('div', { class: 'muted small', style: { 'margin-bottom': '8px', 'font-weight': 600 } }, `Live preview — as it looks on ${fmtDate(today)}`), preview));
    setTimeout(renderPreview, 0);
    return wrap;
  }

  // ---------------- DETAILS TAB ----------------
  function detailsTab() {
    const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint ? h('div', { class: 'hint' }, hint) : null);
    const inp = (k, ph, max = 160, after) => h('input', { type: 'text', value: S[k] || '', maxlength: max, placeholder: ph, oninput: (e) => { S[k] = e.target.value; save(); renderHeader(); after && after(); } });
    const range = h('div', { class: 'hint' });
    const updRange = () => { range.textContent = `Runs ${fmtLong(S.startDate)} → ${fmtLong(addDays(S.startDate, S.days - 1))} · doors unlock at midnight in ${S.timezone}.`; };
    updRange();
    const setDays = async (n, el) => {
      n = Math.max(1, Math.min(31, n | 0 || 1));
      if (n < cal.doors.length) {
        const lost = cal.doors.slice(n).filter((d) => d.blocks.length || d.title);
        if (lost.length && !(await confirmBox('Remove doors?', `Doors ${lost.map((d) => d.day).join(', ')} have content that will be deleted.`, 'Remove doors', true))) { el.value = S.days; return; }
        cal.doors = cal.doors.slice(0, n);
      }
      while (cal.doors.length < n) cal.doors.push({ day: cal.doors.length + 1, title: '', label: '', emoji: '', color: '', cover: null, blocks: [] });
      S.days = n; if (sel > n) sel = n; save(); renderHeader(); updRange();
    };
    const daysInp = h('input', { type: 'number', min: 1, max: 31, value: S.days, onchange: (e) => setDays(+e.target.value, e.target) });
    const startInp = h('input', { type: 'date', value: S.startDate, onchange: (e) => { if (e.target.value) { S.startDate = e.target.value; save(); renderHeader(); updRange(); } } });
    let tzList = [];
    try { tzList = Intl.supportedValuesOf('timeZone'); } catch { tzList = [localTz(), 'UTC']; }
    if (!tzList.includes(S.timezone)) tzList.unshift(S.timezone);
    const presets = occasionPresets().filter((o) => o.start && o.id !== 'custom');
    return h('div', { style: { 'max-width': '720px' } },
      h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, 'People & words'),
        h('div', { class: 'grid2' }, field('Their name', inp('recipientName', 'e.g. Sam', 120)), field('Your name', inp('senderName', 'e.g. Alex', 120))),
        field('Calendar title', inp('title', `${S.recipientName || 'Sam'}'s Advent`), 'Shown big at the top. Leave empty for the default.'),
        field('Welcome message', h('textarea', { rows: 3, maxlength: 4000, value: S.intro, placeholder: 'A note they see above the doors…', oninput: (e) => { S.intro = e.target.value; save(); } })),
        field('Final message', h('textarea', { rows: 3, maxlength: 4000, value: S.finaleMessage, placeholder: 'Shown on the last day, with the celebration 🎉', oninput: (e) => { S.finaleMessage = e.target.value; save(); } }), 'Stays hidden until the last door unlocks.')),
      h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, 'Dates'),
        h('div', { class: 'row tight', style: { 'margin-bottom': '12px' } }, presets.map((o) => h('button', { class: 'btn small', onclick: async () => { S.startDate = o.start; await setDays(o.days, daysInp); daysInp.value = S.days; startInp.value = S.startDate; save(); renderHeader(); updRange(); } }, o.name))),
        h('div', { class: 'grid2' },
          field('First door opens on', startInp),
          field('Number of doors', daysInp)),
        range,
        h('div', { style: { height: '12px' } }),
        field('Time zone (when midnight happens)', (() => { const sel = h('select', { onchange: (e) => { S.timezone = e.target.value; save(); updRange(); } }, tzList.map((z) => h('option', { value: z }, z.replace(/_/g, ' ')))); sel.value = S.timezone; return sel; })(), 'Pick the time zone where they live.')),
      h('div', { class: 'card pad' },
        h('div', { class: 'section-title' }, 'Privacy'),
        field('Optional PIN', h('input', { type: 'text', inputmode: 'numeric', maxlength: 32, value: S.pin, placeholder: 'No PIN', oninput: (e) => { S.pin = e.target.value.trim(); save(); } }), 'If set, they need this PIN to open the calendar. Tell it to them in person or put it on the card.')));
  }

  // ---------------- SHARE TAB ----------------
  function shareTab() {
    const link = ART ? ART.shareLink(cal.shareId) : `${location.origin}/c/${cal.shareId}`;
    const editLink = `${location.origin}/edit/${id}?k=${key}`;
    const qrHost = h('div', { class: 'qr' }, h('span', { class: 'muted small' }, 'Loading…'));
    const message = `I made you something 🎁 Open a new door every day: ${link}${S.pin ? `\nYour PIN: ${S.pin}` : ''}`;
    loadQr().then((qrcode) => {
      const q = qrcode(0, 'M'); q.addData(link); q.make();
      clear(qrHost).appendChild(h('img', { src: q.createDataURL(6, 2), alt: 'QR code for the calendar link' }));
    }).catch(() => { clear(qrHost).appendChild(h('span', { class: 'muted small' }, 'QR unavailable offline')); });

    const act = cal.activity;
    const openedList = Object.entries(act.opened).sort((a, b) => a[0] - b[0]);
    const replies = Object.entries(act.replies || {}).sort((a, b) => a[0] - b[0]);
    const gifts = cal.doors.flatMap((d) => d.blocks.filter((b) => b.type === 'gift').map((b) => ({ d, b })));

    return h('div', { style: { 'max-width': '760px' } },
      h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, `Send it to ${S.recipientName || 'them'}`),
        h('p', { class: 'muted small', style: { 'margin-top': 0 } }, 'This private link is all they need — no app, no sign-up. You can keep editing doors after sending; locked doors stay secret until their day.'),
        h('div', { class: 'share-box' }, h('input', { type: 'text', readonly: true, value: link, onclick: (e) => e.target.select() }),
          h('button', { class: 'btn primary', onclick: () => copyText(link, 'Link copied') }, 'Copy')),
        h('div', { class: 'row tight', style: { 'margin-top': '12px' } },
          !ART && navigator.share ? h('button', { class: 'btn small', onclick: () => navigator.share({ title: S.title || 'A calendar for you', text: message }).catch(() => {}) }, '📤 Share…') : null,
          h('a', { class: 'btn small', href: `https://wa.me/?text=${encodeURIComponent(message)}`, target: '_blank', rel: 'noopener' }, '💬 WhatsApp'),
          ART ? h('button', { class: 'btn small', onclick: () => copyText(message, 'Message copied — paste it anywhere') }, '📋 Copy message') : h('a', { class: 'btn small', href: `sms:?&body=${encodeURIComponent(message)}` }, '📱 Text'),
          ART ? null : h('a', { class: 'btn small', href: `mailto:?subject=${encodeURIComponent(S.title || 'A little something for you')}&body=${encodeURIComponent(message)}` }, '✉️ Email'),
          h('a', { class: 'btn small', ...newTab(`/c/${cal.shareId}?preview=${key}`) }, '👀 Preview as them')),
        ART ? h('p', { class: 'hint', style: { 'margin-top': '12px' } }, 'They open it on claude.ai. Use the Share button at the top of this page to give them access: Contributor lets them save which doors they opened, their reactions and redeemed gifts. Viewer only lets them look.') : null,
        S.pin ? h('div', { class: 'pill warn', style: { 'margin-top': '12px' } }, `🔐 PIN protected — they'll need ${S.pin}`) : null),
      h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, 'QR code & printable card'),
        h('div', { class: 'qr-wrap' }, qrHost,
          h('div', { class: 'grow' }, h('p', { class: 'muted small', style: { 'margin-top': 0 } }, 'Give it in person: print a card with the QR code, or tuck it into a real present.'),
            h('div', { class: 'row tight' },
              h('button', { class: 'btn small', onclick: () => { const img = qrHost.querySelector('img'); if (!img) return; if (ART) { const bin = atob(img.src.split(',')[1]); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); ART.download(new Blob([u], { type: 'image/gif' }), 'calendar-qr.gif').catch((e) => toast(e.message || 'Download cancelled')); } else { const a = h('a', { href: img.src, download: 'calendar-qr.gif' }); a.click(); } } }, '⬇️ Download QR'),
              h('button', { class: 'btn small primary', onclick: () => printCard(link, qrHost.querySelector('img')) }, ART ? '🎴 Show gift card' : '🖨️ Print a gift card'))))),
      h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, 'Activity'),
        h('div', { class: 'row', style: { 'margin-bottom': '8px' } },
          h('span', { class: 'pill' }, act.unwrappedAt ? `🎁 Unwrapped ${fmtTs(act.unwrappedAt)}` : '🎁 Not unwrapped yet'),
          h('span', { class: 'pill' }, `🚪 ${openedList.length} door${openedList.length === 1 ? '' : 's'} opened`),
          h('span', { class: 'pill' }, `💬 ${replies.length} reaction${replies.length === 1 ? '' : 's'}`),
          h('button', { class: 'btn small ghost', onclick: async () => { try { const fresh = await api(`/api/calendars/${id}`, { key }); cal.activity = fresh.activity; renderBody(); toast('Refreshed'); } catch (e) { toast(e.message); } } }, '↻ Refresh')),
        replies.length ? h('ul', { class: 'activity-list' }, replies.map(([day, r]) => h('li', null, h('span', { class: 'n' }, day), h('div', { class: 'grow' }, h('div', null, r.emoji ? h('span', { style: { 'font-size': '20px', 'margin-right': '6px' } }, r.emoji) : null, r.text), h('div', { class: 'muted small' }, fmtTs(r.at)))))) : null,
        openedList.length ? h('details', { style: { 'margin-top': '10px' } }, h('summary', { class: 'small', style: { cursor: 'pointer', 'font-weight': 600 } }, 'When each door was opened'),
          h('ul', { class: 'activity-list' }, openedList.map(([day, ts]) => h('li', null, h('span', { class: 'n' }, day), h('div', { class: 'grow small' }, `Opened ${fmtTs(ts)}`))))) : h('p', { class: 'muted small' }, 'Nothing opened yet. You\'ll see each door they open here.'),
        gifts.length ? h('div', { style: { 'margin-top': '12px' } }, h('div', { class: 'field-label' }, 'Gifts'),
          h('ul', { class: 'activity-list' }, gifts.map(({ d, b }) => h('li', null, h('span', { class: 'n' }, d.day), h('div', { class: 'grow small' }, b.title || 'Gift', ' — ', act.redeemed[b.id] ? h('b', { style: { color: 'var(--ui-good)' } }, `redeemed ${fmtTs(act.redeemed[b.id])}`) : h('span', { class: 'muted' }, 'not redeemed')))))) : null),
      ART ? null : h('div', { class: 'card pad', style: { 'margin-bottom': '18px' } },
        h('div', { class: 'section-title' }, 'Keep editing elsewhere'),
        h('p', { class: 'muted small', style: { 'margin-top': 0 } }, 'Your edit link is your key to this calendar. Keep it private — anyone with it can change the doors.'),
        h('div', { class: 'share-box' }, h('input', { type: 'password', readonly: true, value: editLink, onfocus: (e) => { e.target.type = 'text'; e.target.select(); }, onblur: (e) => { e.target.type = 'password'; } }),
          h('button', { class: 'btn', onclick: () => copyText(editLink, 'Edit link copied — keep it safe') }, 'Copy'))),
      h('div', { class: 'card pad' },
        h('div', { class: 'section-title', style: { color: '#c0283c' } }, 'Delete'),
        h('button', { class: 'btn danger', onclick: async () => {
          if (!(await confirmBox('Delete this calendar?', 'The link will stop working and every photo, recording and message is deleted for good.', 'Delete forever', true))) return;
          try { clearTimeout(saveTimer); dirty = false; await api(`/api/calendars/${id}`, { method: 'DELETE', key }); Store.remove(id); toast('Calendar deleted'); go('/'); } catch (e) { toast(e.message); }
        } }, 'Delete calendar')));
  }

  function printCard(link, qrImg) {
    const host = h('div', { class: 'keepsake keepsake-host' },
      h('div', { class: 'k-tools' }, ART ? h('span', { class: 'muted small grow' }, 'Take a screenshot to print or send it.') : null, h('button', { class: 'btn', onclick: () => host.remove() }, 'Close'), ART ? null : h('button', { class: 'btn primary', onclick: () => window.print() }, '🖨️ Print')),
      h('div', { class: 'keepsake-in', style: { 'text-align': 'center' } },
        h('div', { style: { border: `3px solid ${S.theme.bg}`, 'border-radius': '24px', padding: '40px 30px', 'max-width': '460px', margin: '20px auto', background: '#fff' } },
          h('div', { style: { 'font-size': '13px', 'letter-spacing': '.16em', 'text-transform': 'uppercase', color: '#8a7b71', 'font-weight': 700 } }, `For ${S.recipientName || 'you'}`),
          h('h1', { style: { 'font-family': 'var(--f-festive)', color: S.theme.bg, 'font-size': '40px', margin: '8px 0 14px' } }, S.title || 'Your Advent calendar'),
          qrImg ? h('img', { src: qrImg.src, alt: '', style: { width: '200px', height: '200px', margin: '0 auto', 'image-rendering': 'pixelated' } }) : null,
          h('p', { style: { 'font-family': 'var(--f-hand)', 'font-size': '24px', margin: '14px 0 4px' } }, `Scan me — the first door opens ${fmtLong(S.startDate)}`),
          S.pin ? h('p', { style: { 'font-family': 'var(--f-mono)' } }, `PIN: ${S.pin}`) : null,
          h('p', { class: 'small', style: { color: '#8a7b71', 'overflow-wrap': 'anywhere' } }, link),
          S.senderName ? h('p', { style: { 'font-family': 'var(--f-script)', 'font-size': '22px', 'margin-top': '14px' } }, `With love, ${S.senderName}`) : null)));
    app.appendChild(host);
  }

  renderBody();
}

let qrPromise = null;
function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (ART) return Promise.reject(new Error('QR library missing'));
  if (!qrPromise) qrPromise = new Promise((res, rej) => {
    const s = h('script', { src: '/vendor/qrcode.js', onload: () => (window.qrcode ? res(window.qrcode) : rej()), onerror: () => { qrPromise = null; rej(); } });
    document.head.appendChild(s);
  });
  return qrPromise;
}

// =============================================================
// RECIPIENT
// =============================================================
async function pageRecipient(shareId) {
  const qs = routeQs;
  const previewKey = qs.get('preview');
  let asOf = qs.get('asOf') || '';
  let pin = (() => { try { return sessionStorage.getItem(`advent.pin.${shareId}`) || ''; } catch { return ''; } })();
  let view = null, music = null, musicOn = false;
  const openedKey = `advent.opened.${shareId}${new URLSearchParams(routeQs).has('preview') ? '.preview' : ''}`;
  const localOpened = LS.get(openedKey, {});
  if (!ART) document.documentElement.setAttribute('data-theme', 'light');

  const mediaQs = () => { const p = new URLSearchParams(); if (pin) p.set('pin', pin); if (previewKey) p.set('preview', previewKey); if (asOf) p.set('asOf', asOf); const s = p.toString(); return s ? '?' + s : ''; };
  const mediaUrl = (f) => (ART ? ART.mediaUrl(f) : `/api/share/${shareId}/media/${f}${mediaQs()}`);
  const post = (what, body) => api(`/api/share/${shareId}/${what}${previewKey ? `?preview=${previewKey}` : ''}`, { method: 'POST', body, pin });

  async function load() {
    try {
      view = await api(`/api/share/${shareId}${mediaQs()}`, { pin });
      return true;
    } catch (e) {
      if (e.status === 401 && e.data && e.data.needPin) { showPin(e.data.recipientName, !!pin); return false; }
      clear(app).appendChild(h('div', { class: 'pin-screen' }, h('div', { class: 'box' }, h('div', { style: { 'font-size': '48px' } }, '🎄'), h('h1', null, 'Not found'), h('p', null, 'This calendar link doesn\'t exist anymore, or it was typed incorrectly.'))));
      return false;
    }
  }

  function showPin(name, wrong) {
    const inp = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', 'aria-label': 'PIN' });
    const submit = async () => { pin = inp.value.trim(); try { sessionStorage.setItem(`advent.pin.${shareId}`, pin); } catch {} if (await load()) start(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    clear(app).appendChild(h('div', { class: 'pin-screen' }, h('div', { class: 'box' },
      h('div', { style: { 'font-size': '48px' } }, '🔐'),
      h('h1', null, name ? `Hi ${name}!` : 'Hello!'),
      h('p', null, 'Someone made you something special. Enter the PIN they gave you.'),
      inp, wrong ? h('div', { style: { color: '#ffb3b3', 'margin-bottom': '10px' } }, 'That PIN didn\'t work — try again.') : null,
      h('button', { class: 'btn primary big', style: { width: '100%', background: '#e8b44a', color: '#2a050b', border: 0 }, onclick: submit }, 'Open'))));
    setTimeout(() => inp.focus(), 50);
  }

  const isOpened = (day) => !!(localOpened[day] || (view.activity.opened || {})[day]);

  function start() {
    const S = view.settings;
    document.title = S.title || (S.recipientName ? `${S.recipientName}'s Advent` : 'Your Advent calendar');
    const meta = $('meta[name=theme-color]'); if (meta) meta.content = S.theme.bg2;
    render();
    const unwrapped = LS.get(`advent.unwrapped.${shareId}`, false);
    if (S.wrap.enabled && (qs.get('unwrap') === '1' || (!previewKey && !unwrapped && !view.activity.unwrappedAt))) showWrap();
  }

  function render() {
    const S = view.settings;
    clear(app);
    const stage = h('div');
    applyStage(stage, S, mediaUrl);
    if (previewKey) app.appendChild(previewBar());

    // header
    const title = S.title || (S.recipientName ? `${S.recipientName}'s Advent` : 'Your Advent calendar');
    const countdownEl = h('div');
    const doorsList = view.doors;
    const opened = {}; doorsList.forEach((d) => { if (isOpened(d.day)) opened[d.day] = true; });
    const grid = renderDoors(S, doorsList, { today: view.today, opened, mediaUrl, onDoor });
    const inner = h('div', { class: 'cal-inner' },
      h('header', { class: 'cal-header' },
        h('div', { class: 'for' }, [S.recipientName && `For ${S.recipientName}`, S.senderName && `from ${S.senderName}`].filter(Boolean).join(' · ')),
        h('h1', null, title),
        S.intro ? h('div', { class: 'intro' }, S.intro) : null,
        S.theme.showCountdown ? countdownEl : null),
      grid,
      view.finished ? h('div', { class: 'finale-banner' },
        h('h3', null, '🎉 Every door is open!'),
        S.finaleMessage ? h('p', null, S.finaleMessage) : null,
        h('button', { class: 'btn', onclick: openKeepsake }, ART ? '📖 Your keepsake' : '📖 Your keepsake — save as PDF')) : null);
    stage.appendChild(inner);

    const tools = h('div', { class: 'stage-tools' },
      Object.keys(opened).length ? h('button', { class: 'stage-btn', title: 'Keepsake of opened doors', 'aria-label': 'Open keepsake', onclick: openKeepsake }, '📖') : null,
      S.music ? h('button', { class: 'stage-btn', id: 'music-btn', title: S.music.name || 'Music', 'aria-label': 'Toggle music', onclick: toggleMusic }, musicOn ? '🔊' : '🔈') : null);
    stage.appendChild(tools);
    app.appendChild(stage);
    if (S.theme.snowfall) onCleanup(startSnow(stage, true));

    // countdown ticker
    if (S.theme.showCountdown) {
      const tick = () => {
        const first = doorsList[0].date, last = doorsList[doorsList.length - 1].date;
        const td = view.today;
        clear(countdownEl);
        if (td >= last) return;
        if (asOf) { countdownEl.appendChild(h('div', { class: 'countdown' }, '🗓️ Showing the calendar as of ', h('b', null, fmtDate(td)))); return; }
        let secs = secondsToMidnight(S.timezone);
        if (td < first) secs += (daysBetween(td, first) - 1) * 86400;
        if (secs <= 1 && !tick.busy) { tick.busy = true; setTimeout(() => load().then((ok) => ok && render()), 2500); }
        const d = Math.floor(secs / 86400), hh = Math.floor((secs % 86400) / 3600), mm = Math.floor((secs % 3600) / 60), ss = secs % 60;
        const label = td < first ? 'First door opens in' : 'Next door opens in';
        countdownEl.appendChild(h('div', { class: 'countdown' }, '⏳ ', label, ' ', h('b', null, `${d ? d + 'd ' : ''}${pad(hh)}:${pad(mm)}:${pad(ss)}`)));
      };
      tick();
      const iv = setInterval(tick, 1000);
      onCleanup(() => clearInterval(iv));
    }
    // refresh when tab comes back (new day / new content)
    const onVis = () => { if (document.visibilityState === 'visible' && !document.querySelector('.sheet-overlay')) load().then((ok) => ok && render()); };
    document.addEventListener('visibilitychange', onVis);
    onCleanup(() => document.removeEventListener('visibilitychange', onVis));
  }

  function previewBar() {
    const dateInp = h('input', { type: 'date', value: asOf && asOf !== 'all' ? asOf : view.today, onchange: (e) => { asOf = e.target.value; reload(); } });
    const reload = () => load().then((ok) => ok && render());
    return h('div', { class: 'preview-bar' },
      ART && view.calId ? h('button', { class: 'btn small', onclick: () => go(`/edit/${view.calId}`) }, '← Editor') : null,
      h('b', null, '👀 Preview'), h('span', null, 'Only you see this bar. Simulate a date:'), dateInp,
      h('button', { class: `btn small ${asOf === 'all' ? 'on' : ''}`, onclick: () => { asOf = 'all'; reload(); } }, 'Open everything'),
      h('button', { class: `btn small ${!asOf ? 'on' : ''}`, onclick: () => { asOf = ''; reload(); } }, 'Real today'),
      view.settings.wrap.enabled ? h('button', { class: 'btn small', onclick: showWrap }, '🎁 Unwrap again') : null,
      h('button', { class: 'btn small', onclick: () => { Object.keys(localOpened).forEach((k) => delete localOpened[k]); LS.set(openedKey, localOpened); view.activity.opened = {}; render(); } }, '↺ Close doors'));
  }

  function onDoor(d, el) {
    const S = view.settings;
    if (!d.unlocked) {
      el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
      const n = daysBetween(view.today, d.date);
      toast(`🔒 Patience! Door ${d.day} opens ${fmtLong(d.date)} — ${n === 1 ? 'tomorrow' : `in ${n} days`}.`);
      return;
    }
    const first = !isOpened(d.day);
    const show = () => {
      if (first) {
        localOpened[d.day] = new Date().toISOString(); LS.set(openedKey, localOpened);
        post('open', { day: d.day }).catch(() => {});
      }
      const unlocked = view.doors.filter((x) => x.unlocked);
      const idx = unlocked.findIndex((x) => x.day === d.day);
      const navTo = (x) => () => { const target = app.querySelector(`.door[data-day="${x.day}"]`); onDoor(x, target || el); };
      openSheet({
        settings: S, door: d, mediaUrl,
        nav: { prev: idx > 0 ? navTo(unlocked[idx - 1]) : null, next: idx < unlocked.length - 1 ? navTo(unlocked[idx + 1]) : null },
        reply: (view.activity.replies || {})[d.day],
        onReply: async (r) => { const res = await post('reply', { day: d.day, ...r }); if (!res.preview) { view.activity.replies = res.activity.replies; } else { view.activity.replies = { ...(view.activity.replies || {}), [d.day]: { ...r, at: new Date().toISOString() } }; } return res; },
        redeemed: view.activity.redeemed,
        onRedeem: async (b, undo) => {
          const res = await post('redeem', { day: d.day, blockId: b.id, undo });
          const r = view.activity.redeemed;
          if (undo) delete r[b.id]; else r[b.id] = (res.activity && res.activity.redeemed[b.id]) || new Date().toISOString();
          toast(undo ? 'Marked as not used' : '🎉 Enjoy your gift!');
        },
        onClose: () => { if (first) render(); },
      });
      if (first && d.day === S.days && S.theme.confetti) setTimeout(() => confetti([S.theme.accent, S.theme.bg, S.theme.door, '#ffffff']), 250);
    };
    if (first && el) { el.classList.add('opening'); setTimeout(show, 650); } else show();
  }

  function toggleMusic(forceOn) {
    const S = view.settings;
    if (!S.music) return;
    if (!music) { music = new Audio(); if (ART) ART.setSrc(music, mediaUrl(S.music.file)); else music.src = mediaUrl(S.music.file); music.loop = true; music.volume = 0.6; onCleanup(() => { music.pause(); music = null; }); }
    const want = forceOn === true ? true : !musicOn;
    if (want) music.play().then(() => { musicOn = true; upd(); }).catch(() => {}); else { music.pause(); musicOn = false; upd(); }
    function upd() { const b = $('#music-btn'); if (b) b.textContent = musicOn ? '🔊' : '🔈'; }
  }

  function showWrap() {
    const S = view.settings, w = S.wrap;
    const tag = w.tag || `To ${S.recipientName || 'you'}${S.senderName ? `, from ${S.senderName}` : ''}`;
    const el = h('div', { class: 'wrap-screen', style: { '--paper': w.paper, '--ribbon': w.ribbon } },
      h('div', { class: `paper-half l wp-${w.pattern}` }), h('div', { class: `paper-half r wp-${w.pattern}` }),
      h('div', { class: 'ribbon-v' }), h('div', { class: 'ribbon-h' }), h('div', { class: 'bow' }, h('i')),
      h('div', { class: 'gift-tag' }, tag, h('small', null, `${plural(S.days, 'door')} · starting ${fmtLong(S.startDate)}`)),
      h('div', { class: 'unwrap-cta' }, h('button', { class: 'btn big', onclick: unwrap }, '🎀 Pull the ribbon')));
    let done = false;
    function unwrap() {
      if (done) return; done = true;
      el.classList.add('go');
      setTimeout(() => el.classList.add('go2'), 650);
      setTimeout(() => el.remove(), 1900);
      LS.set(`advent.unwrapped.${shareId}`, true);
      post('unwrap', {}).catch(() => {});
      if (S.music && S.music.autoplay) toggleMusic(true);
      if (S.theme.confetti) setTimeout(() => confetti([w.ribbon, w.paper, S.theme.accent, '#ffffff']), 900);
    }
    let sx = null;
    el.addEventListener('pointerdown', (e) => { sx = e.clientX; });
    el.addEventListener('pointerup', (e) => { if (sx != null && Math.abs(e.clientX - sx) > 60) unwrap(); sx = null; });
    app.appendChild(el);
  }

  function openKeepsake() {
    const S = view.settings;
    const accent = readableAccent(S.theme);
    const doors = view.doors.filter((d) => d.unlocked && isOpened(d.day));
    const ctx = { mediaUrl, print: true, senderName: S.senderName, redeemed: view.activity.redeemed, media: [] };
    const host = h('div', { class: 'keepsake keepsake-host', style: { '--sheet-accent': accent } },
      h('div', { class: 'k-tools' }, h('button', { class: 'btn', onclick: () => { ctx.media.forEach((m) => m.pause()); host.remove(); } }, 'Close'), ART ? null : h('button', { class: 'btn primary', style: { background: accent, 'border-color': accent, color: '#fff' }, onclick: () => window.print() }, '🖨️ Save as PDF / Print')),
      h('div', { class: 'keepsake-in' },
        h('div', { class: 'k-cover' },
          h('div', { class: 'small', style: { 'letter-spacing': '.16em', 'text-transform': 'uppercase', color: '#8a7b71', 'font-weight': 700 } }, [S.recipientName && `For ${S.recipientName}`, S.senderName && `from ${S.senderName}`].filter(Boolean).join(' · ')),
          h('h1', null, S.title || 'Our Advent'),
          h('div', { class: 'muted' }, `${fmtLong(S.startDate)} – ${fmtLong(addDays(S.startDate, S.days - 1))}`),
          S.intro ? h('p', { style: { 'white-space': 'pre-wrap', 'max-width': '520px', margin: '16px auto 0' } }, S.intro) : null),
        doors.length ? doors.map((d) => h('section', { class: 'k-door' },
          h('h2', null, h('span', { class: 'dn' }, d.label || d.day), h('span', null, d.title || fmtLong(d.date))),
          (d.blocks || []).map((b) => renderBlock(b, ctx)).filter(Boolean),
          view.activity.replies && view.activity.replies[d.day] ? h('div', { class: 'small', style: { color: '#8a7b71' } }, `Your reaction: ${view.activity.replies[d.day].emoji || ''} ${view.activity.replies[d.day].text || ''}`) : null))
          : h('p', { class: 'muted', style: { 'text-align': 'center' } }, 'Open some doors first — they\'ll be collected here.'),
        view.finished && S.finaleMessage ? h('p', { style: { 'font-family': 'var(--f-hand)', 'font-size': '28px', 'text-align': 'center', color: accent, 'white-space': 'pre-wrap' } }, S.finaleMessage) : null));
    app.appendChild(host);
  }

  if (await load()) start();
}

route();
})();
