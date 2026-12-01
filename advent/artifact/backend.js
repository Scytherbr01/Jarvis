/* Advent Studio — claude.ai Artifact backend.
   Implements the same request/response shapes as server.js on top of the
   artifact runtime: `db` for calendars and activity, `assets` for photos and
   video, and db-chunked storage for audio formats the asset store refuses. */
'use strict';
(() => {
  const use = (name) => (window.claude && typeof window.claude.use === 'function' ? window.claude.use(name) : Promise.resolve(null));
  const E = (status, message, extra = {}) => Object.assign(new Error(message), { status, data: { error: message, ...extra } });
  const rid = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const todayIn = (tz) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch { return new Date().toISOString().slice(0, 10); } };
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

  async function getDb() {
    const db = await use('db');
    if (!db) throw E(503, 'Calendar storage is not available here. Open this page on claude.ai while signed in.');
    return db;
  }
  async function retry(fn) {
    try { return await fn(); }
    catch (e) {
      if (e && e.code === 'unavailable') { await new Promise((r) => setTimeout(r, 400 + Math.random() * 600)); return fn(); }
      if (e && e.code === 'invalid_argument') throw E(403, 'You can view this calendar but not save changes. Ask whoever shared it for Contributor access.');
      if (e && e.code === 'quota_exceeded') throw E(507, 'Storage is full: ' + e.message);
      throw e;
    }
  }
  let editP = null;
  function canEdit() {
    if (!editP) editP = use('user').then((u) => (u ? u.canEdit() : false)).then((v) => !!v, () => false);
    return editP;
  }
  async function requireEdit() { if (!(await canEdit())) throw E(403, 'Only people who can edit this page can change calendars.'); }

  const calRef = (db, id) => db.doc('calendars/' + id);
  const actRef = (db, id) => db.doc('activity/' + id);
  async function loadCal(db, id) {
    if (!/^[a-f0-9]{8,48}$/.test(id || '')) return null;
    const s = await retry(() => calRef(db, id).get());
    return s.exists ? JSON.parse(JSON.stringify(s.data())) : null;
  }
  async function loadAct(db, id) {
    const s = await retry(() => actRef(db, id).get());
    const a = s.exists ? JSON.parse(JSON.stringify(s.data())) : {};
    const clean = (m) => Object.fromEntries(Object.entries(m || {}).filter(([, v]) => v != null));
    return { opened: clean(a.opened), redeemed: clean(a.redeemed), replies: clean(a.replies), unwrappedAt: a.unwrappedAt || null };
  }
  async function findByShare(db, shareId) {
    if (!/^[a-f0-9]{8,48}$/.test(shareId || '')) return null;
    const q = await retry(() => db.collection('calendars').where('shareId', '==', shareId).limit(1).get());
    return q.empty ? null : JSON.parse(JSON.stringify(q.docs[0].data()));
  }
  const emptyDoor = (day) => ({ day, title: '', label: '', emoji: '', color: '', cover: null, blocks: [] });
  function normDoors(doors, n) { return Array.from({ length: n }, (_, i) => ({ ...emptyDoor(i + 1), ...((doors || [])[i] || {}), day: i + 1 })); }
  const doorDate = (cal, day) => addDays(cal.settings.startDate, day - 1);

  function publicView(cal, act, asOf, preview) {
    const s = cal.settings;
    const today = asOf || todayIn(s.timezone);
    const doors = cal.doors.map((d) => {
      const date = doorDate(cal, d.day);
      const unlocked = date <= today;
      const base = { day: d.day, date, label: d.label, emoji: d.emoji, color: d.color, unlocked, empty: !(d.blocks || []).length };
      return unlocked ? { ...base, title: d.title, cover: d.cover, blocks: d.blocks || [] } : base;
    });
    const { pin, ...settings } = s;
    const last = doorDate(cal, s.days);
    return { shareId: cal.shareId, calId: preview ? cal.id : undefined, settings: { ...settings, finaleMessage: today >= last ? s.finaleMessage : '' }, doors, today, preview: !!preview, finished: today >= last, activity: act };
  }

  async function request(method, path, body, opts = {}) {
    const url = new URL(path, 'https://x.invalid');
    const parts = url.pathname.split('/').filter(Boolean);
    const db = await getDb();

    if (parts[1] === 'calendars' && parts.length === 2 && method === 'POST') {
      await requireEdit();
      const id = rid(12), shareId = rid(10);
      const settings = body.settings;
      const now = new Date().toISOString();
      const cal = { id, shareId, createdAt: now, updatedAt: now, settings, doors: normDoors([], settings.days) };
      await retry(() => calRef(db, id).set(cal));
      await retry(() => actRef(db, id).set({ opened: {}, redeemed: {}, replies: {}, unwrappedAt: null }));
      return { id, shareId, editKey: 'art' };
    }
    if (parts[1] === 'calendars' && parts[2]) {
      const id = parts[2];
      await requireEdit();
      const cal = await loadCal(db, id);
      if (!cal) throw E(404, 'Calendar not found');
      if (method === 'GET') return { ...cal, activity: await loadAct(db, id), editKey: 'art', today: todayIn(cal.settings.timezone) };
      if (method === 'PUT') {
        if (body.settings) cal.settings = body.settings;
        cal.doors = normDoors(body.doors || cal.doors, cal.settings.days);
        cal.updatedAt = new Date().toISOString();
        if (JSON.stringify(cal).length > 250000) throw E(413, 'This calendar has too much text to save. Shorten some messages.');
        await retry(() => calRef(db, id).set(cal));
        return { ok: true, updatedAt: cal.updatedAt };
      }
      if (method === 'DELETE') {
        const assets = await use('assets');
        const files = new Set();
        const s = cal.settings;
        if (s.music) files.add(s.music.file);
        if (s.theme.backgroundImage) files.add(s.theme.backgroundImage);
        for (const d of cal.doors) { if (d.cover) files.add(d.cover); for (const b of d.blocks || []) { (b.files || []).forEach((f) => files.add(f)); if (b.file) files.add(b.file); if (b.image) files.add(b.image); } }
        for (const f of files) {
          try {
            if (f.startsWith('au-')) await deleteChunked(db, f);
            else if (assets) await assets.delete(f);
          } catch {}
        }
        await retry(() => calRef(db, id).delete());
        await retry(() => actRef(db, id).delete());
        return { ok: true };
      }
    }
    if (parts[1] === 'share' && parts[2]) {
      const cal = await findByShare(db, parts[2]);
      if (!cal) throw E(404, 'Calendar not found');
      const preview = url.searchParams.has('preview') && (await canEdit());
      if (!preview && cal.settings.pin && String(opts.pin || '') !== cal.settings.pin) throw E(401, 'PIN required', { needPin: true, recipientName: cal.settings.recipientName });
      let asOf = null;
      if (preview) { const a = url.searchParams.get('asOf'); if (a === 'all') asOf = '9999-12-31'; else if (isDate(a)) asOf = a; }
      if (parts.length === 3 && method === 'GET') return publicView(cal, await loadAct(db, cal.id), asOf, preview);
      if (method === 'POST') {
        if (preview) return { ok: true, preview: true };
        const what = parts[3];
        const now = new Date().toISOString();
        const ref = actRef(db, cal.id);
        if (what === 'unwrap') await retry(() => ref.update({ unwrappedAt: now }));
        else {
          const day = parseInt(body.day, 10);
          const door = cal.doors[day - 1];
          if (!door) throw E(400, 'Unknown day');
          if (doorDate(cal, day) > todayIn(cal.settings.timezone)) throw E(403, 'This door is still locked');
          if (what === 'open') { const a = await loadAct(db, cal.id); if (!a.opened[day]) await retry(() => ref.update({ opened: { [day]: now } })); }
          if (what === 'redeem') {
            if (!(door.blocks || []).some((b) => b.id === body.blockId && b.type === 'gift')) throw E(400, 'Unknown gift');
            await retry(() => ref.update({ redeemed: { [body.blockId]: body.undo ? null : now } }));
          }
          if (what === 'reply') {
            const text = String(body.text || '').slice(0, 2000), emoji = String(body.emoji || '').slice(0, 16);
            await retry(() => ref.update({ replies: { [day]: text || emoji ? { text, emoji, at: now } : null } }));
          }
        }
        return { ok: true, activity: await loadAct(db, cal.id) };
      }
    }
    throw E(404, 'Not found');
  }

  async function list() {
    const db = await getDb();
    const q = await retry(() => db.collection('calendars').get());
    return q.docs.map((d) => d.data()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((c) => ({
      id: c.id, shareId: c.shareId, editKey: 'art', title: c.settings.title, recipientName: c.settings.recipientName, senderName: c.settings.senderName,
      startDate: c.settings.startDate, days: c.settings.days, thumb: { bg: c.settings.theme.bg, bg2: c.settings.theme.bg2, door: c.settings.theme.door, accent: c.settings.theme.accent },
    }));
  }

  // ---------- media ----------
  const ASSET_TYPE = {
    'image/jpeg': 'image/jpeg', 'image/png': 'image/png', 'image/gif': 'image/gif', 'image/webp': 'image/webp',
    'video/mp4': 'video/mp4', 'video/webm': 'video/webm', 'video/quicktime': 'video/mp4', 'video/x-m4v': 'video/mp4',
    'audio/mp4': 'video/mp4', 'audio/x-m4a': 'video/mp4', 'audio/m4a': 'video/mp4', 'audio/webm': 'video/webm',
  };
  const CHUNK = 150 * 1024;
  async function upload(blob, onProgress) {
    let type = (blob.type || '').split(';')[0].toLowerCase();
    if (!type && blob.name) {
      const ext = blob.name.split('.').pop().toLowerCase();
      type = { m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', aac: 'audio/aac', mov: 'video/quicktime', mp4: 'video/mp4', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic' }[ext] || '';
    }
    if (type === 'image/heic' || type === 'image/heif') throw E(415, 'HEIC photos are not supported here. On iPhone, choose "Most Compatible" in camera settings or export the photo as JPEG.');
    const assetType = ASSET_TYPE[type];
    if (assetType) {
      if (blob.size > 20 * 1024 * 1024) throw E(413, 'That file is over 20 MB. Trim or compress it, then try again.');
      const assets = await use('assets');
      if (!assets) throw E(403, 'Only people who can edit this page can upload files.');
      if (onProgress) onProgress(0.3);
      try {
        const r = await assets.upload(blob, { type: assetType });
        if (onProgress) onProgress(1);
        return { file: r.id };
      } catch (e) {
        if (e && e.code === 'store_unavailable') { const r = await assets.upload(blob, { type: assetType }); return { file: r.id }; }
        throw E(400, e && e.code === 'quota_or_state' ? 'Storage for this page is full.' : (e && e.message) || 'Upload failed');
      }
    }
    if (type.startsWith('audio/')) return uploadChunked(blob, type, onProgress);
    throw E(415, `This file type (${type || 'unknown'}) is not supported. Use JPEG/PNG/WebP photos, MP4/MOV/WebM video, or MP3/M4A/WAV/OGG audio.`);
  }
  async function uploadChunked(blob, type, onProgress) {
    if (blob.size > 10 * 1024 * 1024) throw E(413, 'Audio files in MP3/WAV/OGG format can be up to 10 MB here. M4A files can be up to 20 MB.');
    await requireEdit();
    const db = await getDb();
    const aid = rid(12);
    const buf = new Uint8Array(await blob.arrayBuffer());
    const n = Math.ceil(buf.length / CHUNK);
    for (let i = 0; i < n; i++) {
      const slice = buf.subarray(i * CHUNK, (i + 1) * CHUNK);
      let bin = ''; for (let j = 0; j < slice.length; j += 8192) bin += String.fromCharCode.apply(null, slice.subarray(j, j + 8192));
      await retry(() => db.doc(`audio/${aid}/parts/p${String(i).padStart(4, '0')}`).set({ b: btoa(bin) }));
      if (onProgress) onProgress((i + 1) / (n + 1));
    }
    await retry(() => db.doc(`audio/${aid}`).set({ type, n, size: buf.length }));
    if (onProgress) onProgress(1);
    return { file: 'au-' + aid };
  }
  async function deleteChunked(db, f) {
    const aid = f.slice(3);
    const meta = await db.doc(`audio/${aid}`).get();
    const n = meta.exists ? meta.data().n : 0;
    for (let i = 0; i < n; i++) await db.doc(`audio/${aid}/parts/p${String(i).padStart(4, '0')}`).delete();
    await db.doc(`audio/${aid}`).delete();
  }
  const chunkCache = new Map();
  function resolveChunked(f) {
    if (!chunkCache.has(f)) chunkCache.set(f, (async () => {
      const db = await getDb();
      const aid = f.slice(3);
      const meta = await retry(() => db.doc(`audio/${aid}`).get());
      if (!meta.exists) throw new Error('Audio not found');
      const { type, n } = meta.data();
      const q = await retry(() => db.collection(`audio/${aid}/parts`).get());
      const parts = q.docs.slice().sort((a, b) => a.id.localeCompare(b.id)).map((d) => { const s = atob(d.data().b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; });
      if (parts.length !== n) throw new Error('Audio is incomplete');
      return URL.createObjectURL(new Blob(parts, { type }));
    })().catch((e) => { chunkCache.delete(f); throw e; }));
    return chunkCache.get(f);
  }
  const mediaUrl = (f) => (String(f).startsWith('au-') ? 'pending:' + f : '/_blob/' + f);
  function setSrc(el, src) {
    if (src.startsWith('pending:')) resolveChunked(src.slice(8)).then((u) => { el.src = u; }, () => {});
    else el.src = src;
  }

  async function download(blob, filename) {
    const dl = await use('downloads');
    if (!dl) throw E(501, 'Downloads are not available in this view.');
    return dl.save({ filename, data: blob });
  }

  function shareLink(shareId) {
    const base = window.ADVENT_ARTIFACT_URL || '';
    return base ? `${base}#c-${shareId}` : `#c-${shareId}`;
  }

  window.AdventArt = { request, upload, list, mediaUrl, setSrc, canEdit, download, shareLink };
})();
