'use strict';
/**
 * DJ MARKY – request handler (works as a Vercel function and as a plain Node server).
 * No npm dependencies. Data lives in Firestore (REST) or, for local dev, a JSON file.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const VIEWS = path.join(ROOT, 'views');
const IS_VERCEL = !!process.env.VERCEL;
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || IS_VERCEL;
const SITE_URL = (process.env.SITE_URL || '').replace(/\/$/, '');
const MAX_BLOB = 900 * 1024; // Firestore documents are limited to 1 MiB
const SESSION_DAYS = 7;
const MAX_VIDEO = 30 * 1024 * 1024; // videos are stored in Firestore as 720 KB pieces
const CHUNK = 720 * 1024;
const RANGE_CAP = 2 * 1024 * 1024; // a serverless response may not exceed 4.5 MB, so videos are served in ranges
const VIDEO_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' };

/* ───────────────────────── store ───────────────────────── */
let _store = null;
function getStore() {
  if (_store) return _store;
  if (process.env.FIREBASE_SERVICE_ACCOUNT) _store = require('./store-firestore').create();
  else if (IS_VERCEL) throw new HttpError(500, 'FIREBASE_SERVICE_ACCOUNT is not set in the Vercel project settings.');
  else _store = require('./store-file').create(process.env.DATA_DIR || path.join(ROOT, 'data'));
  return _store;
}

/* Neutral defaults – nothing here claims facts about DJ MARKY. Everything is editable in the dashboard. */
const DEFAULTS = {
  brand: 'DJ MARKY',
  heroTagline: 'Live sets for clubs, festivals and private events.',
  intro: 'DJ MARKY plays live sets built around the room. Request a date and you will get a personal reply.',
  bio: 'DJ MARKY is a DJ available for club nights, festivals, private parties and corporate events.\n\nFollow the Instagram profile for the latest sets and videos, and use the booking form to request a date.',
  genres: '', experience: '', based: '', email: '', phone: '', whatsapp: '',
  instagram: 'https://www.instagram.com/_vvs.mark_/',
  tiktok: '', youtube: '', soundcloud: '', spotify: '',
  heroMedia: '', heroMediaType: '', aboutPhoto: '', aboutTitle: 'The set is built around the room.', notifyWebhook: '',
  clubIntro: 'Booking a club night, festival stage or a regular residency? Send the venue details and DJ MARKY replies personally.'
};
const PUBLIC_KEYS = Object.keys(DEFAULTS).filter(k => k !== 'notifyWebhook');
async function getSettings() { const o = await getStore().getSettings(); const out = { ...DEFAULTS }; for (const k in o) if (k in DEFAULTS && typeof o[k] === 'string') out[k] = o[k]; return out; }
async function publicSettings() { const s = await getSettings(); return Object.fromEntries(PUBLIC_KEYS.map(k => [k, s[k]])); }

/* ───────────────────────── helpers ───────────────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.woff2': 'font/woff2'
};
const UPLOAD_KINDS = { '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.webp': 'photo', '.gif': 'photo', '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.ogg': 'audio' };
const BASE_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
const ADMIN_CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...BASE_HEADERS, ...headers }); res.end(body); };
const json = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });

function clientIp(req) {
  if (TRUST_PROXY) { const x = req.headers['x-forwarded-for']; if (x) return String(x).split(',')[0].trim(); }
  return req.socket?.remoteAddress || '';
}
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now(); const b = (buckets.get(key) || []).filter(t => now - t < windowMs);
  if (b.length >= max) { buckets.set(key, b); return false; }
  b.push(now); buckets.set(key, b); if (buckets.size > 5000) buckets.clear(); return true;
}
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy?.(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) { const buf = await readBody(req); if (!buf.length) return {}; try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); } }
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || ''); if (!m) throw new HttpError(400, 'Bad upload');
  const boundary = Buffer.from('--' + (m[1] || m[2])); const fields = {}; let file = null; let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const next = buf.indexOf(boundary, pos + boundary.length); if (next === -1) break;
    const part = buf.subarray(pos + boundary.length + 2, next - 2); const sep = part.indexOf('\r\n\r\n');
    if (sep !== -1) {
      const head = part.subarray(0, sep).toString('utf8'); const body = part.subarray(sep + 4);
      const name = /name="([^"]*)"/i.exec(head)?.[1]; const fn = /filename="([^"]*)"/i.exec(head)?.[1];
      if (name && fn !== undefined) { if (fn) file = { field: name, filename: fn, data: body }; } else if (name) fields[name] = body.toString('utf8');
    }
    pos = next;
  }
  return { fields, file };
}
function cookies(req) { const out = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } return out; }
const secureCookie = req => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https' || !!req.socket?.encrypted;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ───────────────────────── admin auth (stateless signed cookie) ───────────────────────── */
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

async function sessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) return process.env.SESSION_SECRET;
  if (IS_VERCEL) throw new HttpError(500, 'SESSION_SECRET is not set (use at least 32 random characters).');
  const store = getStore(); let m = await store.getMeta('secret');
  if (!m) { m = { v: crypto.randomBytes(32).toString('hex') }; await store.setMeta('secret', m); }
  return m.v;
}
/** The admin account: a password changed in the dashboard (stored hashed) wins over the ADMIN_* env variables. */
async function loadAdmin() {
  const store = getStore(); const saved = await store.getMeta('admin');
  if (saved && saved.hash) return { username: saved.username, check: pw => safeEq(hashPw(pw, saved.salt), saved.hash), fp: saved.hash };
  const envClean = v => String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim(); // pasted Vercel values often carry spaces or quotes
  let user = envClean(process.env.ADMIN_USER) || 'marky'; let pass = envClean(process.env.ADMIN_PASSWORD);
  if (!pass) {
    if (IS_VERCEL) throw new HttpError(500, 'ADMIN_PASSWORD is not set in the Vercel project settings.');
    pass = crypto.randomBytes(9).toString('base64url'); const salt = crypto.randomBytes(16).toString('hex');
    await store.setMeta('admin', { username: user, salt, hash: hashPw(pass, salt) });
    console.log(`\n  First admin created.  username: ${user}   password: ${pass}\n  Log in at /admin and change the password.\n`);
    return loadAdmin();
  }
  const digest = crypto.createHash('sha256').update(pass).digest('hex');
  return { username: user, check: pw => safeEq(crypto.createHash('sha256').update(pw).digest('hex'), digest), fp: digest };
}
async function makeSession(admin) {
  const secret = await sessionSecret();
  const payload = Buffer.from(JSON.stringify({ u: admin.username, exp: Date.now() + SESSION_DAYS * 864e5, fp: hmac(secret, 'fp' + admin.fp).slice(0, 16) })).toString('base64url');
  const token = payload + '.' + hmac(secret, payload);
  return { token, csrf: hmac(secret, 'csrf' + token).slice(0, 32) };
}
async function getSession(req) {
  const t = cookies(req).sid; if (!t || !t.includes('.')) return null;
  let secret; try { secret = await sessionSecret(); } catch { return null; }
  const [payload, sig] = t.split('.'); if (!safeEq(sig, hmac(secret, payload))) return null;
  let p; try { p = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!p.exp || p.exp < Date.now()) return null;
  const admin = await loadAdmin().catch(() => null); if (!admin || admin.username !== p.u || !safeEq(p.fp, hmac(secret, 'fp' + admin.fp).slice(0, 16))) return null;
  return { username: p.u, csrf: hmac(secret, 'csrf' + t).slice(0, 32), token: t };
}
async function requireAdmin(req) {
  const s = await getSession(req); if (!s) throw new HttpError(401, 'Please log in');
  if (req.method !== 'GET' && !safeEq(String(req.headers['x-csrf-token'] || ''), s.csrf)) throw new HttpError(403, 'Security check failed. Reload the page.');
  return s;
}

/* ───────────────────────── validation ───────────────────────── */
const EVENT_TYPES = ['Birthday party', 'Private party', 'Nightclub', 'Club or bar', 'Festival', 'School event', 'Corporate event', 'Graduation party', 'Special celebration', 'Private event', 'Other event'];
const CLUB_TYPES = ['Nightclub', 'Club or bar', 'Festival', 'Event organizer', 'Residency'];
const STATUSES = ['pending', 'confirmed', 'rejected', 'cancelled'];
const today = () => new Date().toISOString().slice(0, 10);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const isEmail = s => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(s) && s.length <= 254;
const isUrl = s => { try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; } };
const refOf = id => 'MRK-' + String(id).padStart(5, '0');

function validateBooking(b, kind) {
  const err = {}; const o = {};
  o.name = clean(b.name, 100); if (o.name.length < 2) err.name = 'Enter your name.';
  o.email = clean(b.email, 254).toLowerCase(); if (!isEmail(o.email)) err.email = 'Enter a valid email address.';
  o.phone = clean(b.phone, 30); if (o.phone && !/^[+\d][\d\s().-]{5,}$/.test(o.phone)) err.phone = 'Enter a valid phone number.';
  if (kind === 'event' && !o.phone) err.phone = 'Enter a phone number.';
  o.event_type = clean(b.event_type, 40); if (!(kind === 'club' ? CLUB_TYPES : EVENT_TYPES).includes(o.event_type)) err.event_type = 'Choose an event type.';
  o.event_date = clean(b.event_date, 10);
  if (!isDate(o.event_date)) err.event_date = 'Choose a date.';
  else if (o.event_date < today()) err.event_date = 'Choose a date in the future.';
  else if (o.event_date > new Date(Date.now() + 3 * 365 * 864e5).toISOString().slice(0, 10)) err.event_date = 'Choose a date within the next three years.';
  o.location = clean(b.location, 200); if (o.location.length < 2) err.location = 'Enter the event location.';
  const g = clean(b.guests, 8); o.guests = g ? parseInt(g, 10) : null;
  if (g && (!/^\d+$/.test(g) || o.guests < 1 || o.guests > 200000)) err.guests = 'Enter a number of guests.';
  if (kind === 'club' && !g) err.guests = 'Enter the expected audience.';
  o.genres = clean(b.genres, 300); o.duration = clean(b.duration, 60); o.budget = clean(b.budget, 60); o.notes = clean(b.notes, 2000); o.venue = clean(b.venue, 150);
  if (kind === 'club' && o.venue.length < 2) err.venue = 'Enter the venue name.';
  return { err, o };
}

/* ───────────────────────── notifications ───────────────────────── */
async function notify(text) {
  const hook = (await getSettings()).notifyWebhook || process.env.NOTIFY_WEBHOOK_URL || ''; const jobs = [];
  if (hook && isUrl(hook)) jobs.push(fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900), text }) }));
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID)
    jobs.push(fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }) }));
  (await Promise.allSettled(jobs)).forEach(x => x.status === 'rejected' && console.error('notify failed:', x.reason?.message));
}
const mail = require('./mail');
async function emailCustomer(kind, b, note) {
  if (!mail.configured()) return 'not-configured';
  try { const s = await getSettings(); const m = mail.customerMail(kind, b, refOf(b.id), s, note); if (!m) return 'skipped'; const r = await mail.sendMail({ to: b.email, replyTo: s.email, fromName: s.brand, ...m }); return r.sent ? 'sent' : r.reason; }
  catch (e) { console.error('customer email failed:', e.message); return 'failed'; }
}
async function emailOwner(b, req) {
  if (!mail.configured()) return; try { const s = await getSettings(); if (!mail.EMAIL_RE.test(s.email || '')) return; const base = SITE_URL || `${secureCookie(req) ? 'https' : 'http'}://${req.headers.host}`; const m = mail.ownerMail(b, refOf(b.id), s, base + '/admin'); await mail.sendMail({ to: s.email, replyTo: b.email, fromName: s.brand, ...m }); } catch (e) { console.error('owner email failed:', e.message); }
}
const summary = b => `New ${b.kind === 'club' ? 'club/festival' : 'event'} request ${refOf(b.id)}\n${b.name} · ${b.event_type} · ${b.event_date}\n${b.location}${b.venue ? ' (' + b.venue + ')' : ''}${b.guests ? ' · ' + b.guests + ' guests' : ''}\n${b.email}${b.phone ? ' · ' + b.phone : ''}\nReview it in the dashboard${SITE_URL ? ': ' + SITE_URL + '/admin' : '.'}`;
const publicBooking = b => ({ ...b, ref: refOf(b.id), ip: undefined });

/* ───────────────────────── files ───────────────────────── */
function serveBuffer(req, res, buf, type, extra = {}) {
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', ...extra };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? +range[1] : Math.max(0, buf.length - +range[2]); const end = Math.min(range[1] && range[2] ? +range[2] : buf.length - 1, buf.length - 1);
    if (start > end || start >= buf.length) return send(res, 416, '', { 'Content-Range': `bytes */${buf.length}` });
    return send(res, 206, req.method === 'HEAD' ? '' : buf.subarray(start, end + 1), { ...headers, 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1 });
  }
  send(res, 200, req.method === 'HEAD' ? '' : buf, { ...headers, 'Content-Length': buf.length });
}
async function serveChunked(req, res, store, id, m) {
  const size = m.size, CH = m.chunkSize || CHUNK; let start = 0, end = Math.min(size - 1, RANGE_CAP - 1), partial = true;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = +r[1]; end = r[2] ? +r[2] : size - 1; } else { start = Math.max(0, size - +r[2]); end = size - 1; }
    if (start > end || start >= size) return send(res, 416, '', { 'Content-Range': `bytes */${size}` });
    end = Math.min(end, size - 1, start + RANGE_CAP - 1);
  } else if (size <= 4 * 1024 * 1024) { end = size - 1; partial = false; }
  const first = Math.floor(start / CH), last = Math.floor(end / CH);
  const parts = await Promise.all(Array.from({ length: last - first + 1 }, (_, i) => store.getBlob(`${id}_${first + i}`)));
  if (parts.some(p => !p)) throw new HttpError(500, 'Video data is incomplete. Delete it and upload it again.');
  const off = start - first * CH; const body = Buffer.concat(parts.map(p => p.data)).subarray(off, off + (end - start + 1));
  const headers = { 'Content-Type': m.mime, 'Accept-Ranges': 'bytes', 'Content-Length': body.length, 'Cache-Control': 'public, max-age=31536000, immutable' };
  if (partial) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  send(res, partial ? 206 : 200, req.method === 'HEAD' ? '' : body, headers);
}
function serveStaticFile(req, res, file, extra = {}) {
  let buf; try { if (!fs.statSync(file).isFile()) return false; buf = fs.readFileSync(file); } catch { return false; }
  serveBuffer(req, res, buf, MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', extra); return true;
}
const PAGES = {
  home: { file: 'index.html', path: '/', title: s => `${s.brand} – DJ for clubs, festivals and private events`, desc: s => `${s.heroTagline} ${s.intro}` },
  book: { file: 'book.html', path: '/book', title: s => `Book ${s.brand} – birthdays, parties and private events`, desc: s => `Request ${s.brand} for your birthday, private party, school or corporate event. Pick a date and send a booking request.` },
  clubs: { file: 'clubs.html', path: '/clubs', title: s => `Clubs and festival bookings – ${s.brand}`, desc: s => `Booking inquiries for clubs, bars, festivals and event organizers. Send the venue, date and expected audience to ${s.brand}.` }
};
const PAGE_PATHS = { '/': 'home', '/index.html': 'home', '/__home': 'home', '/book': 'book', '/book/': 'book', '/__book': 'book', '/clubs': 'clubs', '/clubs/': 'clubs', '/__clubs': 'clubs' };
const partial = n => fs.readFileSync(path.join(VIEWS, 'partials', n), 'utf8');
async function renderPage(req, res, name) {
  const pg = PAGES[name]; const s = await getSettings(); const base = SITE_URL || `${secureCookie(req) ? 'https' : 'http'}://${req.headers.host}`;
  const desc = esc(pg.desc(s).slice(0, 300)); const title = esc(pg.title(s)); const canon = base + pg.path;
  const sameAs = ['instagram', 'tiktok', 'youtube', 'soundcloud', 'spotify'].map(k => s[k]).filter(isUrl);
  const ld = { '@context': 'https://schema.org', '@type': 'MusicGroup', name: s.brand, url: base + '/', logo: base + '/icon-512.png', description: s.intro, sameAs };
  const ogImage = esc(base + '/og-image.jpg'); // the DJ MARKY logo card shown above shared links
  const seo = `<title>${title}</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${esc(canon)}">
<meta property="og:type" content="website"><meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}"><meta property="og:url" content="${esc(canon)}"><meta property="og:image" content="${ogImage}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="DJ MARKY logo">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${ogImage}">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
  const html = fs.readFileSync(path.join(VIEWS, pg.file), 'utf8').replace('<!--SEO-->', () => seo)
    .replace('<!--NAV-->', () => partial('nav.html')).replace('<!--FOOT-->', () => partial('footer.html')).replace('<!--CAL-->', () => partial('cal.html'));
  send(res, 200, html, { 'Content-Type': MIME['.html'], 'Cache-Control': IS_VERCEL ? 'public, s-maxage=60, stale-while-revalidate=300' : 'no-cache' });
}

/* ───────────────────────── API routes ───────────────────────── */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });
const edgeCache = (s, swr) => IS_VERCEL ? `public, s-maxage=${s}, stale-while-revalidate=${swr}` : 'no-cache';
const mediaSrc = m => m.file ? '/api/blob/' + m.file : (m.kind === 'video' ? m.url : '');
const sortMedia = list => list.sort((a, b) => (b.sort - a.sort) || String(b.id).localeCompare(String(a.id)));

// public
route('GET', '/api/site', async (req, res) => {
  const store = getStore();
  const [settings, media] = await Promise.all([publicSettings(), store.listMedia()]);
  json(res, 200, { settings, media: sortMedia(media).filter(m => m.visible).map(m => ({ id: m.id, kind: m.kind, title: m.title, src: mediaSrc(m), url: m.kind === 'instagram' ? m.url : '' })), eventTypes: EVENT_TYPES, clubTypes: CLUB_TYPES }, { 'Cache-Control': edgeCache(20, 120) });
});
route('GET', '/api/availability', async (req, res, { query }) => {
  const from = isDate(query.get('from') || '') ? query.get('from') : today();
  const to = isDate(query.get('to') || '') ? query.get('to') : new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10);
  const dates = (await getStore().listDates()).map(d => d.date).filter(d => d >= from && d <= to).sort();
  json(res, 200, { unavailable: dates }, { 'Cache-Control': edgeCache(15, 60) });
});
route('GET', '/api/blob/:id', async (req, res, { params }) => {
  if (!/^[a-f0-9]{8,40}$/.test(params.id)) throw new HttpError(404, 'Not found');
  const store = getStore(); const b = await store.getBlob(params.id);
  if (b) return serveBuffer(req, res, b.data, b.mime, { 'Cache-Control': 'public, max-age=31536000, immutable' });
  const m = await store.getMeta('vid_' + params.id); if (!m) throw new HttpError(404, 'Not found');
  await serveChunked(req, res, store, params.id, m);
});
route('POST', '/api/bookings', async (req, res) => {
  const ip = clientIp(req); const store = getStore();
  if (!rateLimit('attempt:' + ip, 60, 3600e3)) throw new HttpError(429, 'Too many requests. Try again in an hour or message on Instagram.');
  const b = await readJson(req);
  if (b.website) return json(res, 200, { ok: true, reference: 'MRK-00000' }); // honeypot: pretend success
  const age = Date.now() - Number(b.ts); if (!(age > 2500 && age < 864e5)) throw new HttpError(400, 'Please take a moment to fill in the form and try again.');
  const kind = b.kind === 'club' ? 'club' : 'event';
  const { err, o } = validateBooking(b, kind);
  if (Object.keys(err).length) return json(res, 422, { error: 'Check the highlighted fields.', fields: err });
  if (await store.getDate(o.event_date)) return json(res, 409, { error: 'That date is not available. Choose another date.', fields: { event_date: 'This date is not available.' } });
  const all = await store.listBookings();
  const dup = all.find(x => x.email === o.email && x.event_date === o.event_date && x.status === 'pending');
  if (dup) return json(res, 200, { ok: true, reference: refOf(dup.id), duplicate: true });
  if (!rateLimit('book:' + ip, 6, 3600e3)) throw new HttpError(429, 'Too many requests from this connection. Try again in an hour or message on Instagram.');
  const id = await store.nextBookingId(); const now = new Date().toISOString();
  const booking = { id, kind, status: 'pending', ...o, guests: o.guests, admin_note: '', ip, created_at: now, updated_at: now };
  await store.putBooking(booking);
  await Promise.all([notify(summary(booking)).catch(() => { }), emailCustomer('received', booking), emailOwner(booking, req)]); // awaited so serverless functions do not freeze before they are sent
  json(res, 201, { ok: true, reference: refOf(id) });
});

// auth
route('POST', '/api/auth/login', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('login:' + ip, 8, 15 * 60e3)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
  const { username, password } = await readJson(req); const admin = await loadAdmin();
  const okUser = safeEq(clean(username, 60).toLowerCase(), String(admin.username).toLowerCase()); const pw0 = String(password || ''); const okPass = admin.check(pw0) || admin.check(pw0.trim());
  if (!okUser || !okPass) throw new HttpError(401, 'Wrong username or password.');
  const s = await makeSession(admin);
  json(res, 200, { ok: true, csrf: s.csrf, username: admin.username }, { 'Set-Cookie': `sid=${s.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secureCookie(req) ? '; Secure' : ''}` });
});
route('GET', '/api/auth/me', async (req, res) => { const s = await getSession(req); if (!s) return json(res, 401, { error: 'Not logged in' }); json(res, 200, { username: s.username, csrf: s.csrf }); });
route('POST', '/api/auth/logout', async (req, res) => json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }));
route('POST', '/api/admin/password', async (req, res) => {
  const s = await requireAdmin(req); const { current, next } = await readJson(req); const admin = await loadAdmin();
  if (!admin.check(String(current || ''))) throw new HttpError(400, 'Current password is wrong.');
  if (String(next || '').length < 10) throw new HttpError(400, 'Use at least 10 characters.');
  const salt = crypto.randomBytes(16).toString('hex');
  await getStore().setMeta('admin', { username: admin.username, salt, hash: hashPw(next, salt) });
  const fresh = await loadAdmin(); const ns = await makeSession(fresh); // old sessions everywhere stop working, this one continues
  json(res, 200, { ok: true, csrf: ns.csrf }, { 'Set-Cookie': `sid=${ns.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secureCookie(req) ? '; Secure' : ''}` });
});

// admin: bookings
route('GET', '/api/admin/stats', async (req, res) => {
  await requireAdmin(req); const all = await getStore().listBookings(); const c = st => all.filter(b => b.status === st).length;
  json(res, 200, { mail: mail.configured(), pending: c('pending'), confirmed: c('confirmed'), rejected: c('rejected'), cancelled: c('cancelled'), upcoming: all.filter(b => b.status === 'confirmed' && b.event_date >= today()).length });
});
route('GET', '/api/admin/bookings', async (req, res, { query }) => {
  await requireAdmin(req); const status = query.get('status'), kind = query.get('kind'), q = (query.get('q') || '').trim().toLowerCase();
  let list = await getStore().listBookings();
  if (STATUSES.includes(status)) list = list.filter(b => b.status === status);
  if (kind === 'club' || kind === 'event') list = list.filter(b => b.kind === kind);
  if (q) list = list.filter(b => [b.name, b.email, b.location, b.venue].some(f => String(f || '').toLowerCase().includes(q)));
  list.sort((a, b) => ((b.status === 'pending') - (a.status === 'pending')) || a.event_date.localeCompare(b.event_date));
  json(res, 200, { bookings: list.slice(0, 500).map(publicBooking) });
});
route('PATCH', '/api/admin/bookings/:id', async (req, res, { params }) => {
  await requireAdmin(req); const store = getStore(); const b = await store.getBooking(params.id); if (!b) throw new HttpError(404, 'Booking not found');
  const body = await readJson(req); let statusChanged = false, emailed = 'skipped';
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw new HttpError(400, 'Bad status');
    const lock = await store.getDate(b.event_date); const mine = lock && lock.type === 'booked' && String(lock.bookingId) === String(b.id);
    if (body.status === 'confirmed') {
      if (!mine) {
        if (lock && lock.type === 'blocked') throw new HttpError(409, 'That date is marked unavailable. Make it available first.');
        if (lock) { const other = await store.getBooking(lock.bookingId); throw new HttpError(409, `Conflict: ${refOf(lock.bookingId)}${other ? ' (' + other.name + ')' : ''} is already confirmed for ${b.event_date}.`); }
        if (!await store.lockDate(b.event_date, { type: 'booked', bookingId: String(b.id), reason: '' })) throw new HttpError(409, `Another booking was just confirmed for ${b.event_date}.`);
      }
    } else if (mine) await store.unlockDate(b.event_date);
    statusChanged = b.status !== body.status; b.status = body.status;
  }
  if (body.admin_note !== undefined) b.admin_note = clean(body.admin_note, 2000);
  b.updated_at = new Date().toISOString(); await store.putBooking(b);
  if (statusChanged && body.notify !== false && ['confirmed', 'rejected', 'cancelled'].includes(b.status)) emailed = await emailCustomer(b.status, b, clean(body.message, 1000));
  json(res, 200, { ok: true, booking: publicBooking(b), emailed });
});
route('DELETE', '/api/admin/bookings/:id', async (req, res, { params }) => {
  await requireAdmin(req); const store = getStore(); const b = await store.getBooking(params.id);
  if (b) { const lock = await store.getDate(b.event_date); if (lock && lock.type === 'booked' && String(lock.bookingId) === String(b.id)) await store.unlockDate(b.event_date); await store.deleteBooking(b.id); }
  json(res, 200, { ok: true });
});

// admin: calendar
route('GET', '/api/admin/calendar', async (req, res, { query }) => {
  await requireAdmin(req); const m = query.get('month') || today().slice(0, 7); if (!/^\d{4}-\d{2}$/.test(m)) throw new HttpError(400, 'Bad month');
  const store = getStore(); const [all, dates] = await Promise.all([store.listBookings(), store.listDates()]);
  const bookings = all.filter(b => b.event_date.startsWith(m + '-') && (b.status === 'pending' || b.status === 'confirmed')).sort((a, b) => a.event_date.localeCompare(b.event_date)).map(b => ({ id: b.id, name: b.name, event_type: b.event_type, event_date: b.event_date, status: b.status, location: b.location, kind: b.kind, ref: refOf(b.id) }));
  const blocked = dates.filter(d => d.type === 'blocked' && d.date.startsWith(m + '-')).map(d => ({ date: d.date, reason: d.reason || '' })).sort((a, b) => a.date.localeCompare(b.date));
  json(res, 200, { bookings, blocked });
});
route('POST', '/api/admin/blocked', async (req, res) => {
  await requireAdmin(req); const { date, reason } = await readJson(req); if (!isDate(date)) throw new HttpError(400, 'Bad date');
  const store = getStore(); const rec = { type: 'blocked', bookingId: '', reason: clean(reason, 120) };
  if (!await store.lockDate(date, rec)) {
    const lock = await store.getDate(date);
    if (lock && lock.type === 'booked') throw new HttpError(409, `${refOf(lock.bookingId)} is already confirmed on that date.`);
    await store.setDate(date, rec);
  }
  json(res, 200, { ok: true });
});
route('DELETE', '/api/admin/blocked/:date', async (req, res, { params }) => {
  await requireAdmin(req); if (!isDate(params.date)) throw new HttpError(400, 'Bad date');
  const store = getStore(); const lock = await store.getDate(params.date); if (lock && lock.type === 'blocked') await store.unlockDate(params.date);
  json(res, 200, { ok: true });
});

// admin: media
route('GET', '/api/admin/media', async (req, res) => { await requireAdmin(req); json(res, 200, { media: sortMedia(await getStore().listMedia()).map(m => ({ ...m, src: mediaSrc(m) })) }); });
route('POST', '/api/admin/upload', async (req, res, { query }) => {
  await requireAdmin(req); const store = getStore();
  const buf = await readBody(req, MAX_BLOB + 200 * 1024); const { fields, file } = parseMultipart(buf, req.headers['content-type']);
  if (!file) throw new HttpError(400, 'Choose a file to upload.');
  const ext = path.extname(file.filename).toLowerCase();
  if (VIDEO_TYPES[ext]) throw new HttpError(400, 'Videos are uploaded in pieces by the dashboard. Use the Upload button in Media.');
  const kind = UPLOAD_KINDS[ext]; if (!kind) throw new HttpError(400, 'Allowed files: JPG, PNG, WebP, GIF, MP3, WAV, M4A, OGG.');
  if (file.data.length > MAX_BLOB) throw new HttpError(413, `File is larger than ${Math.round(MAX_BLOB / 1024)} KB. ${kind === 'photo' ? 'Photos are shrunk automatically when you upload them from the dashboard.' : 'Use a short preview clip (about 45 seconds as MP3).'}`);
  const blobId = crypto.randomBytes(12).toString('hex'); await store.putBlob(blobId, { mime: MIME[ext], data: file.data });
  if (query.get('purpose') === 'asset') return json(res, 201, { ok: true, url: '/api/blob/' + blobId, kind });
  const id = crypto.randomBytes(6).toString('hex'); const title = clean(fields.title || path.basename(file.filename, ext).replace(/[_-]+/g, ' '), 120);
  await store.putMedia({ id, kind, title, file: blobId, url: '', visible: true, sort: Math.floor(Date.now() / 1000), created_at: new Date().toISOString() });
  json(res, 201, { ok: true, id });
});
route('POST', '/api/admin/upload-chunk', async (req, res, { query }) => {
  await requireAdmin(req); const u = query.get('u') || ''; const n = parseInt(query.get('n'), 10);
  if (!/^[a-f0-9]{24}$/.test(u) || !(n >= 0 && n < Math.ceil(MAX_VIDEO / CHUNK))) throw new HttpError(400, 'Bad upload part.');
  const data = await readBody(req, CHUNK + 4096); if (!data.length) throw new HttpError(400, 'Empty upload part.'); if (data.length > CHUNK) throw new HttpError(413, 'Upload part too large.');
  await getStore().putBlob(`${u}_${n}`, { mime: 'application/octet-stream', data }); json(res, 200, { ok: true });
});
route('POST', '/api/admin/upload-finish', async (req, res) => {
  await requireAdmin(req); const b = await readJson(req); const store = getStore();
  const u = String(b.u || ''); const size = Number(b.size); const ext = path.extname(String(b.name || '')).toLowerCase(); const mime = VIDEO_TYPES[ext];
  if (!/^[a-f0-9]{24}$/.test(u) || !mime) throw new HttpError(400, 'Allowed videos: MP4, WebM, MOV.');
  if (!(size > 0) || size > MAX_VIDEO) throw new HttpError(413, `Videos can be up to ${MAX_VIDEO / 1048576} MB. Compress the video or add a link instead.`);
  const chunks = Math.ceil(size / CHUNK); if (Number(b.chunks) !== chunks) throw new HttpError(400, 'Upload is incomplete. Try again.');
  if (await store.getMeta('vid_' + u)) throw new HttpError(409, 'This upload was already saved.');
  const [firstPart, lastPart] = await Promise.all([store.getBlob(`${u}_0`), store.getBlob(`${u}_${chunks - 1}`)]);
  if (!firstPart || !lastPart || lastPart.data.length !== size - (chunks - 1) * CHUNK || (chunks > 1 && firstPart.data.length !== CHUNK)) throw new HttpError(400, 'Upload is incomplete. Try again.');
  await store.setMeta('vid_' + u, { mime, size, chunks, chunkSize: CHUNK });
  if (b.purpose === 'asset') return json(res, 201, { ok: true, url: '/api/blob/' + u, kind: 'video' });
  const id = crypto.randomBytes(6).toString('hex');
  await store.putMedia({ id, kind: 'video', title: clean(b.title || path.basename(String(b.name), ext).replace(/[_-]+/g, ' '), 120), file: u, url: '', chunks, size, visible: true, sort: Math.floor(Date.now() / 1000), created_at: new Date().toISOString() });
  json(res, 201, { ok: true, id });
});
route('POST', '/api/admin/media/link', async (req, res) => {
  await requireAdmin(req); const { url, title } = await readJson(req); const store = getStore(); const raw = clean(url, 400);
  const u = raw.split('?')[0].replace(/\/?$/, '/'); const ig = /^https:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/$/.exec(u);
  let kind, link;
  if (ig) { kind = 'instagram'; link = `https://www.instagram.com/${ig[2] === 'reels' ? 'reel' : ig[2]}/${ig[3]}/`; }
  else if (/^https:\/\/[^\s]+\.(mp4|webm|mov)(\?[^\s]*)?$/i.test(raw) && isUrl(raw)) { kind = 'video'; link = raw; }
  else throw new HttpError(400, 'Paste a link to an Instagram post or reel (https://www.instagram.com/reel/XXXX/) or a direct https link to an MP4 or WebM video.');
  if ((await store.listMedia()).some(m => m.url === link)) throw new HttpError(409, 'That link is already in the gallery.');
  await store.putMedia({ id: crypto.randomBytes(6).toString('hex'), kind, title: clean(title, 120), file: '', url: link, visible: true, sort: Math.floor(Date.now() / 1000), created_at: new Date().toISOString() });
  json(res, 201, { ok: true });
});
route('PATCH', '/api/admin/media/:id', async (req, res, { params }) => {
  await requireAdmin(req); const b = await readJson(req); const store = getStore(); const m = await store.getMedia(params.id); if (!m) throw new HttpError(404, 'Not found');
  if (b.title !== undefined) m.title = clean(b.title, 120);
  if (b.visible !== undefined) m.visible = !!b.visible;
  await store.putMedia(m);
  if (b.move === 'up' || b.move === 'down') { // renumber so every item has a distinct sort, then swap with its neighbour
    const list = sortMedia(await store.listMedia()); const i = list.findIndex(x => String(x.id) === String(m.id)); const j = b.move === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < list.length) { [list[i], list[j]] = [list[j], list[i]]; await Promise.all(list.map((x, k) => { const s = list.length - k; return x.sort === s ? null : store.putMedia({ ...x, sort: s }); }).filter(Boolean)); }
  }
  json(res, 200, { ok: true });
});
route('DELETE', '/api/admin/media/:id', async (req, res, { params }) => {
  await requireAdmin(req); const store = getStore(); const m = await store.getMedia(params.id);
  if (m) {
    await store.deleteMedia(m.id);
    if (m.file && m.chunks) { await Promise.all(Array.from({ length: m.chunks }, (_, i) => store.deleteBlob(`${m.file}_${i}`))); await store.deleteMeta('vid_' + m.file); }
    else if (m.file) await store.deleteBlob(m.file);
  }
  json(res, 200, { ok: true });
});

// admin: settings
route('GET', '/api/admin/settings', async (req, res) => { await requireAdmin(req); json(res, 200, { settings: await getSettings() }); });
route('PUT', '/api/admin/settings', async (req, res) => {
  await requireAdmin(req); const b = await readJson(req); const store = getStore(); const cur = await store.getSettings(); const urlKeys = ['instagram', 'tiktok', 'youtube', 'soundcloud', 'spotify', 'notifyWebhook'];
  for (const [k, v] of Object.entries(b)) {
    if (!(k in DEFAULTS) || k === 'heroMediaType') continue; let val = (k === 'bio' || k === 'intro' || k === 'clubIntro') ? String(v ?? '').replace(/\r/g, '').trim().slice(0, 4000) : clean(v, 500);
    if (urlKeys.includes(k) && val && !isUrl(val)) throw new HttpError(400, `${k}: enter a full link starting with https://`);
    if (k === 'email' && val && !isEmail(val)) throw new HttpError(400, 'Enter a valid contact email.');
    if (k === 'whatsapp' && val && !/^\d{7,15}$/.test(val.replace(/[\s+()-]/g, ''))) throw new HttpError(400, 'WhatsApp number: digits with country code, e.g. 40712345678.');
    if ((k === 'heroMedia' || k === 'aboutPhoto') && val && !(/^\/api\/blob\/[a-f0-9]+$/.test(val) || isUrl(val))) throw new HttpError(400, `${k}: upload a photo or paste a link.`);
    cur[k] = val;
  }
  if ('heroMedia' in b) { const hm = cur.heroMedia || ''; const bid = /^\/api\/blob\/([a-f0-9]+)$/.exec(hm)?.[1]; cur.heroMediaType = !hm ? '' : (bid ? ((await store.getMeta('vid_' + bid)) ? 'video' : 'image') : (/\.(mp4|webm|mov)(\?|$)/i.test(hm) ? 'video' : 'image')); }
  await store.setSettings(cur); json(res, 200, { ok: true, settings: await getSettings() });
});
route('POST', '/api/admin/test-email', async (req, res) => {
  await requireAdmin(req); if (!mail.configured()) throw new HttpError(400, 'Email is not set up yet. Add GOOGLE_MAIL_URL and GOOGLE_MAIL_SECRET in Vercel.');
  const to = (await getSettings()).email; if (!mail.EMAIL_RE.test(to || '')) throw new HttpError(400, 'Set your public email in Website, Contact details first. The test goes there.');
  try { await mail.sendMail({ to, subject: 'DJ MARKY website: test email', text: 'Email sending works. Customers will now get automatic emails about their requests.', html: '<p>Email sending works. Customers will now get automatic emails about their requests.</p>' }); } catch (e) { throw new HttpError(502, 'The email service refused it: ' + e.message.slice(0, 160)); }
  json(res, 200, { ok: true, to });
});
route('POST', '/api/admin/test-notify', async (req, res) => { await requireAdmin(req); await notify('DJ MARKY website: test notification. Bookings will arrive here.'); json(res, 200, { ok: true }); });

/* ───────────────────────── main handler ───────────────────────── */
async function handler(req, res, { serveStatic = false } = {}) {
  try {
    const url = new URL(req.url, 'http://x'); let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad URL'); }
    // On Vercel every dynamic URL is rewritten to /api/index?__p=<what was asked for>
    const forwarded = url.searchParams.get('__p');
    if (forwarded !== null && /^\/api\/index(\.js)?$/.test(pathname)) { pathname = forwarded.startsWith('__') ? '/' + forwarded : '/api/' + forwarded.replace(/^\/+/, ''); url.searchParams.delete('__p'); }

    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return send(res, 204, '');
      const r = routes.find(r => r.method === req.method && r.re.test(pathname)); if (!r) throw new HttpError(404, 'Not found');
      return await r.handler(req, res, { params: pathname.match(r.re).groups || {}, query: url.searchParams });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    const host = req.headers.host || 'localhost'; const base = SITE_URL || `${secureCookie(req) ? 'https' : 'http'}://${host}`;
    if (PAGE_PATHS[pathname]) return await renderPage(req, res, PAGE_PATHS[pathname]);
    if (pathname === '/robots.txt' || pathname === '/__robots') return send(res, 200, `User-agent: *\nDisallow: /admin\nDisallow: /api/\nSitemap: ${base}/sitemap.xml\n`, { 'Content-Type': MIME['.txt'] });
    if (pathname === '/sitemap.xml' || pathname === '/__sitemap') return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Object.values(PAGES).map(p => `<url><loc>${esc(base + p.path)}</loc></url>`).join('')}</urlset>`, { 'Content-Type': MIME['.xml'] });
    if (serveStatic) { // local / plain Node hosting only – Vercel serves /public itself
      if (pathname === '/admin' || pathname === '/admin/') return serveStaticFile(req, res, path.join(PUBLIC, 'admin/index.html'), { 'Content-Security-Policy': ADMIN_CSP, 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY' });
      const file = path.normalize(path.join(PUBLIC, pathname)); if (!file.startsWith(PUBLIC + path.sep)) throw new HttpError(403, 'Forbidden');
      if (serveStaticFile(req, res, file, { 'Cache-Control': 'public, max-age=3600', ...(pathname.startsWith('/admin/') ? { 'Content-Security-Policy': ADMIN_CSP } : {}) })) return;
    }
    throw new HttpError(404, 'Not found');
  } catch (e) {
    const code = e instanceof HttpError ? e.code : 500; if (code === 500 && !(e instanceof HttpError)) console.error(e);
    if (res.headersSent) return res.end();
    const isApi = (req.url || '').includes('/api/');
    if (isApi) json(res, code, { error: code === 500 && !(e instanceof HttpError) ? 'Something went wrong. Try again.' : e.message });
    else send(res, code, code === 404 ? 'Not found' : e.message, { 'Content-Type': MIME['.txt'] });
  }
}

module.exports = { handler, ADMIN_CSP, _setStore: s => { _store = s; }, _resetLimits: () => buckets.clear() };
