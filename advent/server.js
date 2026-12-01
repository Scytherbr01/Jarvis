// Advent calendar builder — zero-dependency Node server.
// Stores calendars as JSON and media as files under ./data.
// Run: node server.js   (PORT env var optional, default 3000)

'use strict';
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const CAL_DIR = path.join(DATA_DIR, 'calendars');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const SHARE_INDEX = path.join(DATA_DIR, 'share-index.json');

const MAX_JSON = 2 * 1024 * 1024;        // 2 MB of calendar JSON
const MAX_MEDIA = 60 * 1024 * 1024;      // 60 MB per uploaded file
const MAX_DAYS = 31;

fs.mkdirSync(CAL_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.heic': 'image/heic', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.mov': 'video/quicktime', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg',
  '.wav': 'audio/wav', '.oga': 'audio/ogg', '.weba': 'audio/webm', '.aac': 'audio/aac',
  '.ico': 'image/x-icon',
};
const UPLOAD_EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'weba',
};

// ---------- helpers ----------
const randHex = (n) => crypto.randomBytes(n).toString('hex');
const isId = (s) => typeof s === 'string' && /^[a-f0-9]{16,48}$/.test(s);
const isFile = (s) => typeof s === 'string' && /^[a-f0-9]{24}\.[a-z0-9]{2,5}$/.test(s);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'));

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': isBuf || typeof body === 'string' ? (headers['Content-Type'] || 'text/plain; charset=utf-8') : 'application/json',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}
const err = (res, status, message, extra = {}) => send(res, status, { error: message, ...extra });

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Payload too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req, MAX_JSON);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function todayIn(tz) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

// ---------- storage (serialised per calendar to avoid write races) ----------
const locks = new Map();
function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(id, next.catch(() => {}));
  return next;
}
const calPath = (id) => path.join(CAL_DIR, id + '.json');
async function loadCal(id) {
  if (!isId(id)) return null;
  try { return JSON.parse(await fsp.readFile(calPath(id), 'utf8')); }
  catch { return null; }
}
async function saveCal(cal) {
  cal.updatedAt = new Date().toISOString();
  const tmp = calPath(cal.id) + '.' + randHex(4) + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(cal));
  await fsp.rename(tmp, calPath(cal.id));
}
let shareIndex = {};
try { shareIndex = JSON.parse(fs.readFileSync(SHARE_INDEX, 'utf8')); } catch { shareIndex = {}; }
async function saveShareIndex() { await fsp.writeFile(SHARE_INDEX, JSON.stringify(shareIndex)); }

// ---------- sanitising ----------
const str = (v, max = 5000) => (typeof v === 'string' ? v.slice(0, max) : '');
const bool = (v) => v === true;
const color = (v, def) => (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : def);
const pick = (v, allowed, def) => (allowed.includes(v) ? v : def);
const fileRef = (v) => (isFile(v) ? v : null);

const BLOCK_TYPES = ['text', 'photo', 'audio', 'video', 'embed', 'gift', 'riddle'];
function cleanBlock(b) {
  if (!b || typeof b !== 'object' || !BLOCK_TYPES.includes(b.type)) return null;
  const out = { id: typeof b.id === 'string' && /^[a-z0-9]{6,32}$/.test(b.id) ? b.id : randHex(6), type: b.type };
  switch (b.type) {
    case 'text':
      out.text = str(b.text, 20000);
      out.font = pick(b.font, ['body', 'serif', 'script', 'hand', 'festive', 'mono'], 'body');
      out.align = pick(b.align, ['left', 'center', 'right'], 'left');
      out.size = pick(b.size, ['s', 'm', 'l', 'xl'], 'm');
      break;
    case 'photo':
      out.files = Array.isArray(b.files) ? b.files.filter(isFile).slice(0, 20) : [];
      out.caption = str(b.caption, 1000);
      out.style = pick(b.style, ['stack', 'polaroid', 'grid', 'full'], 'polaroid');
      break;
    case 'audio':
      out.file = fileRef(b.file); out.caption = str(b.caption, 1000); out.recorded = bool(b.recorded);
      out.duration = typeof b.duration === 'number' ? Math.max(0, Math.min(36000, b.duration)) : null;
      break;
    case 'video':
      out.file = fileRef(b.file); out.caption = str(b.caption, 1000);
      break;
    case 'embed':
      out.url = /^https?:\/\//i.test(b.url || '') ? str(b.url, 2000) : '';
      out.caption = str(b.caption, 1000);
      break;
    case 'gift':
      out.title = str(b.title, 200); out.description = str(b.description, 4000);
      out.code = str(b.code, 200); out.instructions = str(b.instructions, 2000);
      out.expires = isDate(b.expires) ? b.expires : '';
      out.image = fileRef(b.image); out.link = /^https?:\/\//i.test(b.link || '') ? str(b.link, 2000) : '';
      out.style = pick(b.style, ['ticket', 'card', 'box'], 'ticket');
      break;
    case 'riddle':
      out.question = str(b.question, 2000); out.answer = str(b.answer, 2000);
      out.hint = str(b.hint, 1000); out.mode = pick(b.mode, ['reveal', 'guess'], 'reveal');
      break;
  }
  return out;
}

function cleanDoor(d, day) {
  d = d && typeof d === 'object' ? d : {};
  return {
    day,
    title: str(d.title, 200),
    label: str(d.label, 12),
    emoji: str(d.emoji, 16),
    color: color(d.color, ''),
    cover: fileRef(d.cover),
    blocks: Array.isArray(d.blocks) ? d.blocks.map(cleanBlock).filter(Boolean).slice(0, 40) : [],
  };
}

const PATTERNS = ['plain', 'snow', 'stars', 'dots', 'stripes', 'trees', 'paper', 'hearts'];
const SHAPES = ['rounded', 'square', 'circle', 'arch', 'gift', 'ornament', 'house', 'ticket'];
const FONTS = ['festive', 'serif', 'script', 'sans', 'hand', 'mono', 'display'];
const LAYOUTS = ['grid', 'shuffle', 'tree', 'calendar'];
function cleanSettings(s, prev = {}) {
  s = s && typeof s === 'object' ? s : {};
  const t = s.theme && typeof s.theme === 'object' ? s.theme : {};
  const w = s.wrap && typeof s.wrap === 'object' ? s.wrap : {};
  const days = Math.max(1, Math.min(MAX_DAYS, parseInt(s.days, 10) || 24));
  return {
    recipientName: str(s.recipientName, 120),
    senderName: str(s.senderName, 120),
    title: str(s.title, 160),
    intro: str(s.intro, 4000),
    finaleMessage: str(s.finaleMessage, 4000),
    startDate: isDate(s.startDate) ? s.startDate : (prev.startDate || `${new Date().getUTCFullYear()}-12-01`),
    days,
    timezone: str(s.timezone, 64) || prev.timezone || 'UTC',
    pin: str(s.pin, 32),
    lang: str(s.lang, 8),
    theme: {
      preset: str(t.preset, 32) || 'classic',
      bg: color(t.bg, '#7a1020'), bg2: color(t.bg2, '#3d0710'),
      door: color(t.door, '#f6ead7'), door2: color(t.door2, '#e9d3b0'),
      doorText: color(t.doorText, '#7a1020'), accent: color(t.accent, '#e8b44a'),
      text: color(t.text, '#fff7ec'),
      pattern: pick(t.pattern, PATTERNS, 'snow'),
      shape: pick(t.shape, SHAPES, 'rounded'),
      font: pick(t.font, FONTS, 'festive'),
      layout: pick(t.layout, LAYOUTS, 'grid'),
      seed: Number.isInteger(t.seed) ? t.seed : Math.floor(Math.random() * 1e9),
      snowfall: t.snowfall !== false,
      bigFinale: t.bigFinale !== false,
      confetti: t.confetti !== false,
      showCountdown: t.showCountdown !== false,
      showEmoji: t.showEmoji !== false,
      backgroundImage: fileRef(t.backgroundImage),
      bgDim: Math.max(0, Math.min(90, parseInt(t.bgDim, 10) || 35)),
    },
    wrap: {
      enabled: w.enabled !== false,
      paper: color(w.paper, '#b3122c'), ribbon: color(w.ribbon, '#f2c14e'),
      pattern: pick(w.pattern, ['stripes', 'dots', 'stars', 'plain', 'trees', 'hearts'], 'stars'),
      tag: str(w.tag, 300),
    },
    music: s.music && isFile(s.music.file) ? { file: s.music.file, name: str(s.music.name, 200), autoplay: bool(s.music.autoplay) } : null,
  };
}

function referencedFiles(cal) {
  const set = new Set();
  const s = cal.settings;
  if (s.music) set.add(s.music.file);
  if (s.theme.backgroundImage) set.add(s.theme.backgroundImage);
  for (const d of cal.doors) for (const f of doorFiles(d)) set.add(f);
  return set;
}
function doorFiles(d) {
  const out = [];
  if (d.cover) out.push(d.cover);
  for (const b of d.blocks) {
    if (b.files) out.push(...b.files);
    if (b.file) out.push(b.file);
    if (b.image) out.push(b.image);
  }
  return out;
}

// ---------- recipient view ----------
function doorDate(cal, day) { return addDays(cal.settings.startDate, day - 1); }

function publicView(cal, asOf, preview) {
  const s = cal.settings;
  const today = asOf || todayIn(s.timezone);
  const doors = cal.doors.map((d) => {
    const date = doorDate(cal, d.day);
    const unlocked = date <= today;
    const base = { day: d.day, date, label: d.label, emoji: d.emoji, color: d.color, unlocked, empty: d.blocks.length === 0 };
    if (!unlocked) return base;
    return { ...base, title: d.title, cover: d.cover, blocks: d.blocks.map((b) => ({ ...b })) };
  });
  const { pin, ...settings } = s;
  const lastDate = doorDate(cal, s.days);
  return {
    shareId: cal.shareId,
    settings: { ...settings, finaleMessage: today >= lastDate ? s.finaleMessage : '' },
    doors,
    today,
    preview: !!preview,
    finished: today >= lastDate,
    activity: {
      opened: cal.activity.opened,
      redeemed: cal.activity.redeemed,
      replies: cal.activity.replies,
      unwrappedAt: cal.activity.unwrappedAt || null,
    },
  };
}

async function resolveShare(req, url, shareId) {
  const id = isId(shareId) ? shareIndex[shareId] : null;
  const cal = id ? await loadCal(id) : null;
  if (!cal) return { error: [404, 'Calendar not found'] };
  const previewKey = url.searchParams.get('preview') || req.headers['x-edit-key'];
  const preview = previewKey && safeEqual(previewKey, cal.editKey);
  if (!preview && cal.settings.pin) {
    const pin = url.searchParams.get('pin') || req.headers['x-pin'] || '';
    if (!safeEqual(String(pin), cal.settings.pin)) return { error: [401, 'PIN required', { needPin: true, recipientName: cal.settings.recipientName }] };
  }
  let asOf = null;
  if (preview) {
    const a = url.searchParams.get('asOf');
    if (a === 'all') asOf = '9999-12-31';
    else if (isDate(a)) asOf = a;
  }
  return { cal, preview, asOf };
}

// ---------- media ----------
async function streamFile(req, res, filePath) {
  let stat;
  try { stat = await fsp.stat(filePath); } catch { return err(res, 404, 'Not found'); }
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (m && !m[1] && m[2]) { start = Math.max(0, stat.size - parseInt(m[2], 10)); end = stat.size - 1; }
    if (start >= stat.size || end >= stat.size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    fs.createReadStream(filePath).pipe(res);
  }
}

// ---------- API ----------
function requireEdit(req, url, cal) {
  const key = req.headers['x-edit-key'] || url.searchParams.get('k');
  return cal && safeEqual(String(key || ''), cal.editKey);
}

async function api(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = req.method;

  // POST /api/calendars
  if (parts[1] === 'calendars' && parts.length === 2 && method === 'POST') {
    const body = await readJson(req);
    const id = randHex(12), shareId = randHex(10), editKey = randHex(20);
    const settings = cleanSettings(body.settings || {});
    const doors = Array.from({ length: settings.days }, (_, i) => cleanDoor((body.doors || [])[i], i + 1));
    const cal = { id, shareId, editKey, createdAt: new Date().toISOString(), settings, doors, activity: { opened: {}, redeemed: {}, replies: {} } };
    await saveCal(cal);
    shareIndex[shareId] = id; await saveShareIndex();
    await fsp.mkdir(path.join(MEDIA_DIR, id), { recursive: true });
    return send(res, 201, { id, shareId, editKey });
  }

  // /api/calendars/:id[/media[/:file]]
  if (parts[1] === 'calendars' && isId(parts[2])) {
    const id = parts[2];
    if (parts.length === 3) {
      if (method === 'GET') {
        const cal = await loadCal(id);
        if (!cal) return err(res, 404, 'Calendar not found');
        if (!requireEdit(req, url, cal)) return err(res, 403, 'Invalid edit key');
        return send(res, 200, { ...cal, today: todayIn(cal.settings.timezone) });
      }
      if (method === 'PUT') {
        const body = await readJson(req);
        return withLock(id, async () => {
          const cal = await loadCal(id);
          if (!cal) return err(res, 404, 'Calendar not found');
          if (!requireEdit(req, url, cal)) return err(res, 403, 'Invalid edit key');
          if (body.settings) cal.settings = cleanSettings(body.settings, cal.settings);
          const n = cal.settings.days;
          const incoming = Array.isArray(body.doors) ? body.doors : cal.doors;
          cal.doors = Array.from({ length: n }, (_, i) => cleanDoor(incoming[i] || cal.doors[i], i + 1));
          await saveCal(cal);
          return send(res, 200, { ok: true, updatedAt: cal.updatedAt, settings: cal.settings, doors: cal.doors });
        });
      }
      if (method === 'DELETE') {
        return withLock(id, async () => {
          const cal = await loadCal(id);
          if (!cal) return err(res, 404, 'Calendar not found');
          if (!requireEdit(req, url, cal)) return err(res, 403, 'Invalid edit key');
          await fsp.rm(calPath(id), { force: true });
          await fsp.rm(path.join(MEDIA_DIR, id), { recursive: true, force: true });
          delete shareIndex[cal.shareId]; await saveShareIndex();
          return send(res, 200, { ok: true });
        });
      }
    }
    if (parts[3] === 'media') {
      const cal = await loadCal(id);
      if (!cal) return err(res, 404, 'Calendar not found');
      if (!requireEdit(req, url, cal)) return err(res, 403, 'Invalid edit key');
      if (parts.length === 4 && method === 'POST') {
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const ext = UPLOAD_EXT[type];
        if (!ext) return err(res, 415, `Unsupported file type: ${type || 'unknown'}`);
        const buf = await readBody(req, MAX_MEDIA);
        if (!buf.length) return err(res, 400, 'Empty file');
        const file = randHex(12) + '.' + ext;
        await fsp.mkdir(path.join(MEDIA_DIR, id), { recursive: true });
        await fsp.writeFile(path.join(MEDIA_DIR, id, file), buf);
        return send(res, 201, { file, size: buf.length, type });
      }
      if (parts.length === 5 && isFile(parts[4]) && method === 'GET') {
        return streamFile(req, res, path.join(MEDIA_DIR, id, parts[4]));
      }
    }
    return err(res, 404, 'Not found');
  }

  // /api/share/:shareId[...]
  if (parts[1] === 'share' && parts[2]) {
    const r = await resolveShare(req, url, parts[2]);
    if (r.error) return err(res, r.error[0], r.error[1], r.error[2]);
    const { cal, preview, asOf } = r;

    if (parts.length === 3 && method === 'GET') return send(res, 200, publicView(cal, asOf, preview));

    // GET /api/share/:id/media/:file — only for files of unlocked doors or calendar-level files
    if (parts[3] === 'media' && isFile(parts[4]) && method === 'GET') {
      const today = asOf || todayIn(cal.settings.timezone);
      const allowed = new Set();
      if (cal.settings.music) allowed.add(cal.settings.music.file);
      if (cal.settings.theme.backgroundImage) allowed.add(cal.settings.theme.backgroundImage);
      for (const d of cal.doors) if (doorDate(cal, d.day) <= today) doorFiles(d).forEach((f) => allowed.add(f));
      if (!allowed.has(parts[4])) return err(res, 403, 'This door is still locked');
      return streamFile(req, res, path.join(MEDIA_DIR, cal.id, parts[4]));
    }

    // Recipient activity: open / redeem / reply / unwrap. Preview never records.
    if (method === 'POST' && ['open', 'redeem', 'reply', 'unwrap'].includes(parts[3])) {
      const body = await readJson(req);
      if (preview) return send(res, 200, { ok: true, preview: true });
      return withLock(cal.id, async () => {
        const fresh = await loadCal(cal.id);
        const today = todayIn(fresh.settings.timezone);
        const act = fresh.activity;
        const now = new Date().toISOString();
        if (parts[3] === 'unwrap') { act.unwrappedAt = act.unwrappedAt || now; }
        else {
          const day = parseInt(body.day, 10);
          const door = fresh.doors[day - 1];
          if (!door) return err(res, 400, 'Unknown day');
          if (doorDate(fresh, day) > today) return err(res, 403, 'This door is still locked');
          if (parts[3] === 'open') act.opened[day] = act.opened[day] || now;
          if (parts[3] === 'redeem') {
            const block = door.blocks.find((b) => b.id === body.blockId && b.type === 'gift');
            if (!block) return err(res, 400, 'Unknown gift');
            if (body.undo) delete act.redeemed[block.id]; else act.redeemed[block.id] = now;
          }
          if (parts[3] === 'reply') {
            const text = str(body.text, 2000), emoji = str(body.emoji, 16);
            if (!text && !emoji) delete act.replies[day];
            else act.replies[day] = { text, emoji, at: now };
          }
        }
        await saveCal(fresh);
        return send(res, 200, { ok: true, activity: act });
      });
    }
    return err(res, 404, 'Not found');
  }

  if (parts[1] === 'health') return send(res, 200, { ok: true });
  return err(res, 404, 'Not found');
}

// ---------- static ----------
async function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  // SPA routes
  if (p === '/' || /^\/(new|edit|c|my)(\/|$)/.test(p)) p = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, p));
  if (!filePath.startsWith(PUBLIC_DIR)) return err(res, 403, 'Forbidden');
  try {
    const data = await fsp.readFile(filePath);
    const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    send(res, 200, data, { 'Content-Type': type, 'Cache-Control': p === '/index.html' ? 'no-cache' : 'public, max-age=300' });
  } catch {
    err(res, 404, 'Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return err(res, 405, 'Method not allowed');
    return await serveStatic(req, res, url);
  } catch (e) {
    if (!res.headersSent) err(res, e.status || 500, e.status ? e.message : 'Server error');
    if (!e.status) console.error(e);
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Advent calendar running at http://localhost:${PORT}`));
}
module.exports = { server, cleanSettings, publicView, todayIn, addDays };
