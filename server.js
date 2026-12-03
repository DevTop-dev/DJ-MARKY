'use strict';
/**
 * DJ MARKY – production server
 * Zero npm dependencies. Requires Node 22+ (uses built-in node:sqlite).
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const SITE_URL = (process.env.SITE_URL || '').replace(/\/$/, '');
const MAX_UPLOAD = (Number(process.env.MAX_UPLOAD_MB) || 200) * 1024 * 1024;
fs.mkdirSync(UPLOADS, { recursive: true });

/* ───────────────────────── database ───────────────────────── */
const db = new DatabaseSync(path.join(DATA, 'marky.db'));
db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admins (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, admin_id INTEGER NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'event',
  status TEXT NOT NULL DEFAULT 'pending',
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT DEFAULT '',
  event_type TEXT NOT NULL, event_date TEXT NOT NULL, location TEXT NOT NULL,
  venue TEXT DEFAULT '', guests INTEGER, genres TEXT DEFAULT '', duration TEXT DEFAULT '',
  budget TEXT DEFAULT '', notes TEXT DEFAULT '', admin_note TEXT DEFAULT '',
  ip TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bookings_date ON bookings(event_date, status);
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, title TEXT DEFAULT '', file TEXT DEFAULT '', url TEXT DEFAULT '',
  visible INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS blocked_dates (date TEXT PRIMARY KEY, reason TEXT DEFAULT '');
`);

/* Neutral defaults – nothing here claims facts about DJ MARKY.
   Everything is editable from the dashboard. */
const DEFAULTS = {
  brand: 'DJ MARKY',
  heroTagline: 'Live sets for clubs, festivals and private events.',
  intro: 'DJ MARKY plays live sets built around the room. Request a date and you will get a personal reply.',
  bio: 'DJ MARKY is a DJ available for club nights, festivals, weddings, private parties and corporate events.\n\nFollow the Instagram profile for the latest sets and videos, and use the booking form to request a date.',
  genres: '',
  experience: '',
  based: '',
  email: '',
  phone: '',
  whatsapp: '',
  instagram: 'https://www.instagram.com/_vvs.mark_/',
  tiktok: '', youtube: '', soundcloud: '', spotify: '',
  heroMedia: '', aboutPhoto: '',
  notifyWebhook: '',
  clubIntro: 'Booking a club night, festival stage or a regular residency? Send the venue details and DJ MARKY replies personally.'
};
const PUBLIC_KEYS = Object.keys(DEFAULTS).filter(k => k !== 'notifyWebhook');
const getSettings = () => {
  const out = { ...DEFAULTS };
  for (const r of db.prepare('SELECT key,value FROM settings').all()) if (r.key in DEFAULTS) out[r.key] = r.value;
  return out;
};
const publicSettings = () => { const s = getSettings(); return Object.fromEntries(PUBLIC_KEYS.map(k => [k, s[k]])); };

/* ───────────────────────── admin bootstrap ───────────────────────── */
const hashPw = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
function bootstrapAdmin() {
  if (db.prepare('SELECT COUNT(*) c FROM admins').get().c) return;
  const username = process.env.ADMIN_USER || 'marky';
  const generated = !process.env.ADMIN_PASSWORD;
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO admins(username,salt,hash) VALUES(?,?,?)').run(username, salt, hashPw(password, salt));
  if (generated) {
    const f = path.join(DATA, 'FIRST_LOGIN.txt');
    fs.writeFileSync(f, `Admin username: ${username}\nAdmin password: ${password}\n\nLog in at /admin, change the password, then delete this file.\n`, { mode: 0o600 });
    console.log(`\n  First admin created.  username: ${username}   password: ${password}\n  (also saved to ${f} – delete it after changing the password)\n`);
  } else console.log(`  First admin created from ADMIN_USER / ADMIN_PASSWORD (${username}).`);
}
bootstrapAdmin();

/* ───────────────────────── helpers ───────────────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.woff2': 'font/woff2'
};
const UPLOAD_KINDS = {
  '.jpg': 'photo', '.jpeg': 'photo', '.png': 'photo', '.webp': 'photo', '.gif': 'photo',
  '.mp4': 'video', '.webm': 'video', '.mov': 'video',
  '.mp3': 'audio', '.wav': 'audio', '.m4a': 'audio', '.ogg': 'audio'
};
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};
const ADMIN_CSP = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'";

const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...BASE_HEADERS, ...headers }); res.end(body); };
const json = (res, code, obj, headers = {}) => send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

function clientIp(req) {
  if (TRUST_PROXY) { const x = req.headers['x-forwarded-for']; if (x) return String(x).split(',')[0].trim(); }
  return req.socket.remoteAddress || '';
}
const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now(); const b = (buckets.get(key) || []).filter(t => now - t < windowMs);
  if (b.length >= max) { buckets.set(key, b); return false; }
  b.push(now); buckets.set(key, b); return true;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of buckets) { if (!v.length || now - v[v.length - 1] > 3600e3) buckets.delete(k); } db.prepare('DELETE FROM sessions WHERE expires < ?').run(now); }, 600e3).unref();

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Invalid JSON'); }
}
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || ''); if (!m) throw new HttpError(400, 'Bad upload');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const fields = {}; let file = null; let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const next = buf.indexOf(boundary, pos + boundary.length); if (next === -1) break;
    let part = buf.subarray(pos + boundary.length + 2, next - 2);
    const sep = part.indexOf('\r\n\r\n'); if (sep !== -1) {
      const head = part.subarray(0, sep).toString('utf8'); const body = part.subarray(sep + 4);
      const name = /name="([^"]*)"/i.exec(head)?.[1]; const fn = /filename="([^"]*)"/i.exec(head)?.[1];
      if (name && fn !== undefined) { if (fn) file = { field: name, filename: fn, data: body }; }
      else if (name) fields[name] = body.toString('utf8');
    }
    pos = next;
  }
  return { fields, file };
}
function cookies(req) {
  const out = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}
const secureCookie = req => process.env.COOKIE_SECURE === '1' || req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted;

function getSession(req) {
  const t = cookies(req).sid; if (!t) return null;
  const th = crypto.createHash('sha256').update(t).digest('hex');
  const s = db.prepare('SELECT s.token,s.csrf,s.expires,a.id admin_id,a.username FROM sessions s JOIN admins a ON a.id=s.admin_id WHERE s.token=?').get(th);
  if (!s || s.expires < Date.now()) return null; return s;
}
function requireAdmin(req) {
  const s = getSession(req); if (!s) throw new HttpError(401, 'Please log in');
  if (req.method !== 'GET') {
    const sent = Buffer.from(String(req.headers['x-csrf-token'] || '')); const want = Buffer.from(s.csrf);
    if (sent.length !== want.length || !crypto.timingSafeEqual(sent, want)) throw new HttpError(403, 'Security check failed. Reload the page.');
  }
  return s;
}

/* ───────────────────────── validation ───────────────────────── */
const EVENT_TYPES = ['Birthday party', 'Wedding', 'Private party', 'Nightclub', 'Club or bar', 'Festival', 'School event', 'Corporate event', 'Graduation party', 'Special celebration', 'Private event', 'Other event'];
const CLUB_TYPES = ['Nightclub', 'Club or bar', 'Festival', 'Event organizer', 'Residency'];
const STATUSES = ['pending', 'confirmed', 'rejected', 'cancelled'];
const today = () => new Date().toISOString().slice(0, 10);
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const isEmail = s => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(s) && s.length <= 254;
const isUrl = s => { try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; } };

function validateBooking(b, kind) {
  const err = {}; const o = {};
  o.name = clean(b.name, 100); if (o.name.length < 2) err.name = 'Enter your name.';
  o.email = clean(b.email, 254).toLowerCase(); if (!isEmail(o.email)) err.email = 'Enter a valid email address.';
  o.phone = clean(b.phone, 30); if (o.phone && !/^[+\d][\d\s().-]{5,}$/.test(o.phone)) err.phone = 'Enter a valid phone number.';
  if (kind === 'event' && !o.phone) err.phone = 'Enter a phone number.';
  o.event_type = clean(b.event_type, 40);
  if (!(kind === 'club' ? CLUB_TYPES : EVENT_TYPES).includes(o.event_type)) err.event_type = 'Choose an event type.';
  o.event_date = clean(b.event_date, 10);
  if (!isDate(o.event_date)) err.event_date = 'Choose a date.';
  else if (o.event_date < today()) err.event_date = 'Choose a date in the future.';
  else if (o.event_date > new Date(Date.now() + 3 * 365 * 864e5).toISOString().slice(0, 10)) err.event_date = 'Choose a date within the next three years.';
  o.location = clean(b.location, 200); if (o.location.length < 2) err.location = 'Enter the event location.';
  const g = clean(b.guests, 8); o.guests = g ? parseInt(g, 10) : null;
  if (g && (!/^\d+$/.test(g) || o.guests < 1 || o.guests > 200000)) err.guests = 'Enter a number of guests.';
  if (kind === 'club' && !g) err.guests = 'Enter the expected audience.';
  o.genres = clean(b.genres, 300); o.duration = clean(b.duration, 60); o.budget = clean(b.budget, 60);
  o.notes = clean(b.notes, 2000); o.venue = clean(b.venue, 150);
  if (kind === 'club' && o.venue.length < 2) err.venue = 'Enter the venue name.';
  return { err, o };
}
function dateTaken(date) {
  if (db.prepare('SELECT 1 FROM blocked_dates WHERE date=?').get(date)) return 'blocked';
  if (db.prepare("SELECT 1 FROM bookings WHERE event_date=? AND status='confirmed'").get(date)) return 'booked';
  return null;
}

/* ───────────────────────── notifications ───────────────────────── */
async function notify(text) {
  const hook = getSettings().notifyWebhook || process.env.NOTIFY_WEBHOOK_URL || '';
  const jobs = [];
  if (hook && isUrl(hook)) jobs.push(fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text.slice(0, 1900), text }) }));
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID)
    jobs.push(fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text }) }));
  const r = await Promise.allSettled(jobs); r.forEach(x => x.status === 'rejected' && console.error('notify failed:', x.reason?.message));
}
const refOf = id => 'MRK-' + String(id).padStart(5, '0');
function bookingSummary(b) {
  return `New ${b.kind === 'club' ? 'club/festival' : 'event'} request ${refOf(b.id)}\n${b.name} · ${b.event_type} · ${b.event_date}\n${b.location}${b.venue ? ' (' + b.venue + ')' : ''}${b.guests ? ' · ' + b.guests + ' guests' : ''}\n${b.email}${b.phone ? ' · ' + b.phone : ''}\nReview it in the dashboard${SITE_URL ? ': ' + SITE_URL + '/admin' : '.'}`;
}

/* ───────────────────────── static files ───────────────────────── */
function serveFile(req, res, file, extra = {}) {
  let st; try { st = fs.statSync(file); } catch { return false; }
  if (!st.isFile()) return false;
  const ext = path.extname(file).toLowerCase(); const type = MIME[ext] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Last-Modified': st.mtime.toUTCString(), ...extra };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? +range[1] : Math.max(0, st.size - +range[2]); let end = range[1] && range[2] ? +range[2] : st.size - 1;
    if (start > end || start >= st.size) { send(res, 416, '', { 'Content-Range': `bytes */${st.size}` }); return true; }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...BASE_HEADERS, ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end(), true;
    fs.createReadStream(file, { start, end }).pipe(res); return true;
  }
  res.writeHead(200, { ...BASE_HEADERS, ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(file).pipe(res); return true;
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function renderIndex(req, res) {
  const s = getSettings(); const base = SITE_URL || `${secureCookie(req) ? 'https' : 'http'}://${req.headers.host}`;
  const desc = esc((s.heroTagline + ' ' + s.intro).slice(0, 300));
  const sameAs = ['instagram', 'tiktok', 'youtube', 'soundcloud', 'spotify'].map(k => s[k]).filter(isUrl);
  const ld = { '@context': 'https://schema.org', '@type': 'MusicGroup', name: s.brand, url: base + '/', description: s.intro, sameAs };
  const ogImage = s.aboutPhoto ? esc(base + s.aboutPhoto) : '';
  const seo = `<title>${esc(s.brand)} – DJ for clubs, festivals and private events</title>
<meta name="description" content="${desc}">
<link rel="canonical" href="${esc(base)}/">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(s.brand)} – Book the DJ">
<meta property="og:description" content="${desc}"><meta property="og:url" content="${esc(base)}/">${ogImage ? `<meta property="og:image" content="${ogImage}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`;
  let html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8').replace('<!--SEO-->', seo);
  send(res, 200, html, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
}

/* ───────────────────────── API routes ───────────────────────── */
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

// public
route('GET', '/api/site', async (req, res) => {
  const media = db.prepare('SELECT id,kind,title,file,url FROM media WHERE visible=1 ORDER BY sort DESC, id DESC').all()
    .map(m => ({ id: m.id, kind: m.kind, title: m.title, src: m.file ? '/uploads/' + m.file : '', url: m.url }));
  json(res, 200, { settings: publicSettings(), media, eventTypes: EVENT_TYPES, clubTypes: CLUB_TYPES }, { 'Cache-Control': 'no-cache' });
});
route('GET', '/api/availability', async (req, res, { query }) => {
  const from = isDate(query.get('from') || '') ? query.get('from') : today();
  const to = isDate(query.get('to') || '') ? query.get('to') : new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10);
  const booked = db.prepare("SELECT DISTINCT event_date d FROM bookings WHERE status='confirmed' AND event_date BETWEEN ? AND ?").all(from, to).map(r => r.d);
  const blocked = db.prepare('SELECT date d FROM blocked_dates WHERE date BETWEEN ? AND ?').all(from, to).map(r => r.d);
  json(res, 200, { unavailable: [...new Set([...booked, ...blocked])].sort() }, { 'Cache-Control': 'public, max-age=30' });
});
route('POST', '/api/bookings', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('attempt:' + ip, 60, 3600e3)) throw new HttpError(429, 'Too many requests. Try again in an hour or message on Instagram.');
  const b = await readJson(req);
  if (b.website) return json(res, 200, { ok: true, reference: 'MRK-00000' }); // honeypot: pretend success
  const age = Date.now() - Number(b.ts); if (!(age > 2500 && age < 864e5)) throw new HttpError(400, 'Please take a moment to fill in the form and try again.');
  const kind = b.kind === 'club' ? 'club' : 'event';
  const { err, o } = validateBooking(b, kind);
  if (Object.keys(err).length) return json(res, 422, { error: 'Check the highlighted fields.', fields: err });
  const taken = dateTaken(o.event_date);
  if (taken) return json(res, 409, { error: 'That date is not available. Choose another date.', fields: { event_date: 'This date is not available.' } });
  const dup = db.prepare("SELECT id FROM bookings WHERE email=? AND event_date=? AND status='pending'").get(o.email, o.event_date);
  if (dup) return json(res, 200, { ok: true, reference: refOf(dup.id), duplicate: true });
  // only successful submissions count toward the tight per-IP limit, so typos never lock a real visitor out
  if (!rateLimit('book:' + ip, 6, 3600e3)) throw new HttpError(429, 'Too many requests from this connection. Try again in an hour or message on Instagram.');
  const r = db.prepare(`INSERT INTO bookings(kind,name,email,phone,event_type,event_date,location,venue,guests,genres,duration,budget,notes,ip) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(kind, o.name, o.email, o.phone, o.event_type, o.event_date, o.location, o.venue, o.guests, o.genres, o.duration, o.budget, o.notes, ip);
  const id = Number(r.lastInsertRowid);
  notify(bookingSummary({ ...o, id, kind })).catch(() => { });
  json(res, 201, { ok: true, reference: refOf(id) });
});

// auth
route('POST', '/api/auth/login', async (req, res) => {
  const ip = clientIp(req);
  if (!rateLimit('login:' + ip, 8, 15 * 60e3)) throw new HttpError(429, 'Too many attempts. Wait 15 minutes.');
  const { username, password } = await readJson(req);
  const a = db.prepare('SELECT * FROM admins WHERE username=?').get(clean(username, 60));
  const fakeSalt = '0'.repeat(32);
  const got = Buffer.from(hashPw(String(password || ''), a ? a.salt : fakeSalt), 'hex');
  const want = Buffer.from(a ? a.hash : '0'.repeat(128), 'hex');
  if (!a || !crypto.timingSafeEqual(got, want)) throw new HttpError(401, 'Wrong username or password.');
  const token = crypto.randomBytes(32).toString('hex'); const csrf = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token,admin_id,csrf,expires) VALUES(?,?,?,?)').run(crypto.createHash('sha256').update(token).digest('hex'), a.id, csrf, Date.now() + 7 * 864e5);
  json(res, 200, { ok: true, csrf, username: a.username }, { 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${7 * 86400}${secureCookie(req) ? '; Secure' : ''}` });
});
route('GET', '/api/auth/me', async (req, res) => {
  const s = getSession(req); if (!s) return json(res, 401, { error: 'Not logged in' });
  json(res, 200, { username: s.username, csrf: s.csrf });
});
route('POST', '/api/auth/logout', async (req, res) => {
  const t = cookies(req).sid; if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(crypto.createHash('sha256').update(t).digest('hex'));
  json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
});
route('POST', '/api/admin/password', async (req, res) => {
  const s = requireAdmin(req); const { current, next } = await readJson(req);
  const a = db.prepare('SELECT * FROM admins WHERE id=?').get(s.admin_id);
  if (!crypto.timingSafeEqual(Buffer.from(hashPw(String(current || ''), a.salt), 'hex'), Buffer.from(a.hash, 'hex'))) throw new HttpError(400, 'Current password is wrong.');
  if (String(next || '').length < 10) throw new HttpError(400, 'Use at least 10 characters.');
  const salt = crypto.randomBytes(16).toString('hex');
  db.prepare('UPDATE admins SET salt=?,hash=? WHERE id=?').run(salt, hashPw(next, salt), a.id);
  db.prepare('DELETE FROM sessions WHERE admin_id=? AND token<>?').run(a.id, crypto.createHash('sha256').update(cookies(req).sid).digest('hex'));
  json(res, 200, { ok: true });
});

// admin: bookings
route('GET', '/api/admin/stats', async (req, res) => {
  requireAdmin(req);
  const c = st => db.prepare('SELECT COUNT(*) c FROM bookings WHERE status=?').get(st).c;
  json(res, 200, { pending: c('pending'), confirmed: c('confirmed'), rejected: c('rejected'), cancelled: c('cancelled'),
    upcoming: db.prepare("SELECT COUNT(*) c FROM bookings WHERE status='confirmed' AND event_date>=?").get(today()).c });
});
route('GET', '/api/admin/bookings', async (req, res, { query }) => {
  requireAdmin(req);
  const status = query.get('status'); const q = (query.get('q') || '').trim(); const kind = query.get('kind');
  let sql = 'SELECT * FROM bookings WHERE 1=1'; const p = [];
  if (STATUSES.includes(status)) { sql += ' AND status=?'; p.push(status); }
  if (kind === 'club' || kind === 'event') { sql += ' AND kind=?'; p.push(kind); }
  if (q) { sql += ' AND (name LIKE ? OR email LIKE ? OR location LIKE ? OR venue LIKE ?)'; const l = `%${q.replace(/[%_]/g, '')}%`; p.push(l, l, l, l); }
  sql += ' ORDER BY (status=\'pending\') DESC, event_date ASC LIMIT 500';
  json(res, 200, { bookings: db.prepare(sql).all(...p).map(b => ({ ...b, ref: refOf(b.id), ip: undefined })) });
});
route('PATCH', '/api/admin/bookings/:id', async (req, res, { params }) => {
  requireAdmin(req); const b = db.prepare('SELECT * FROM bookings WHERE id=?').get(+params.id);
  if (!b) throw new HttpError(404, 'Booking not found');
  const body = await readJson(req);
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw new HttpError(400, 'Bad status');
    if (body.status === 'confirmed') {
      if (db.prepare('SELECT 1 FROM blocked_dates WHERE date=?').get(b.event_date)) throw new HttpError(409, 'That date is marked unavailable. Unblock it first.');
      const other = db.prepare("SELECT id,name FROM bookings WHERE event_date=? AND status='confirmed' AND id<>?").get(b.event_date, b.id);
      if (other) throw new HttpError(409, `Conflict: ${refOf(other.id)} (${other.name}) is already confirmed for ${b.event_date}.`);
    }
    db.prepare("UPDATE bookings SET status=?, updated_at=datetime('now') WHERE id=?").run(body.status, b.id);
  }
  if (body.admin_note !== undefined) db.prepare("UPDATE bookings SET admin_note=?, updated_at=datetime('now') WHERE id=?").run(clean(body.admin_note, 2000), b.id);
  json(res, 200, { ok: true, booking: { ...db.prepare('SELECT * FROM bookings WHERE id=?').get(b.id), ref: refOf(b.id) } });
});
route('DELETE', '/api/admin/bookings/:id', async (req, res, { params }) => {
  requireAdmin(req); db.prepare('DELETE FROM bookings WHERE id=?').run(+params.id); json(res, 200, { ok: true });
});

// admin: calendar
route('GET', '/api/admin/calendar', async (req, res, { query }) => {
  requireAdmin(req); const m = query.get('month') || today().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(m)) throw new HttpError(400, 'Bad month');
  const bookings = db.prepare("SELECT id,name,event_type,event_date,status,location,kind FROM bookings WHERE event_date LIKE ? AND status IN ('pending','confirmed') ORDER BY event_date").all(m + '-%').map(b => ({ ...b, ref: refOf(b.id) }));
  const blocked = db.prepare('SELECT date,reason FROM blocked_dates WHERE date LIKE ? ORDER BY date').all(m + '-%');
  json(res, 200, { bookings, blocked });
});
route('POST', '/api/admin/blocked', async (req, res) => {
  requireAdmin(req); const { date, reason } = await readJson(req);
  if (!isDate(date)) throw new HttpError(400, 'Bad date');
  const c = db.prepare("SELECT id FROM bookings WHERE event_date=? AND status='confirmed'").get(date);
  if (c) throw new HttpError(409, `${refOf(c.id)} is already confirmed on that date.`);
  db.prepare('INSERT OR REPLACE INTO blocked_dates(date,reason) VALUES(?,?)').run(date, clean(reason, 120)); json(res, 200, { ok: true });
});
route('DELETE', '/api/admin/blocked/:date', async (req, res, { params }) => {
  requireAdmin(req); db.prepare('DELETE FROM blocked_dates WHERE date=?').run(params.date); json(res, 200, { ok: true });
});

// admin: media
route('GET', '/api/admin/media', async (req, res) => {
  requireAdmin(req); json(res, 200, { media: db.prepare('SELECT * FROM media ORDER BY sort DESC, id DESC').all().map(m => ({ ...m, src: m.file ? '/uploads/' + m.file : '' })) });
});
route('POST', '/api/admin/upload', async (req, res, { query }) => {
  requireAdmin(req);
  const buf = await readBody(req, MAX_UPLOAD + 1024 * 1024);
  const { fields, file } = parseMultipart(buf, req.headers['content-type']);
  if (!file) throw new HttpError(400, 'Choose a file to upload.');
  if (file.data.length > MAX_UPLOAD) throw new HttpError(413, `File is larger than ${MAX_UPLOAD / 1048576} MB.`);
  const ext = path.extname(file.filename).toLowerCase(); const kind = UPLOAD_KINDS[ext];
  if (!kind) throw new HttpError(400, 'Allowed files: JPG, PNG, WebP, GIF, MP4, WebM, MOV, MP3, WAV, M4A, OGG.');
  const name = crypto.randomBytes(12).toString('hex') + ext; fs.writeFileSync(path.join(UPLOADS, name), file.data);
  if (query.get('purpose') === 'asset') return json(res, 201, { ok: true, url: '/uploads/' + name, kind });
  const title = clean(fields.title || path.basename(file.filename, ext).replace(/[_-]+/g, ' '), 120);
  const r = db.prepare('INSERT INTO media(kind,title,file,sort) VALUES(?,?,?,?)').run(kind, title, name, Math.floor(Date.now() / 1000));
  json(res, 201, { ok: true, id: Number(r.lastInsertRowid) });
});
route('POST', '/api/admin/media/link', async (req, res) => {
  requireAdmin(req); const { url, title } = await readJson(req);
  const u = clean(url, 300).split('?')[0].replace(/\/?$/, '/');
  const m = /^https:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)\/$/.exec(u);
  if (!m) throw new HttpError(400, 'Paste a link to an Instagram post or reel, like https://www.instagram.com/reel/XXXX/');
  const clean_url = `https://www.instagram.com/${m[2] === 'reels' ? 'reel' : m[2]}/${m[3]}/`;
  if (db.prepare('SELECT 1 FROM media WHERE url=?').get(clean_url)) throw new HttpError(409, 'That link is already in the gallery.');
  db.prepare('INSERT INTO media(kind,title,url,sort) VALUES(?,?,?,?)').run('instagram', clean(title, 120), clean_url, Math.floor(Date.now() / 1000));
  json(res, 201, { ok: true });
});
route('PATCH', '/api/admin/media/:id', async (req, res, { params }) => {
  requireAdmin(req); const b = await readJson(req); const id = +params.id;
  if (!db.prepare('SELECT 1 FROM media WHERE id=?').get(id)) throw new HttpError(404, 'Not found');
  if (b.title !== undefined) db.prepare('UPDATE media SET title=? WHERE id=?').run(clean(b.title, 120), id);
  if (b.visible !== undefined) db.prepare('UPDATE media SET visible=? WHERE id=?').run(b.visible ? 1 : 0, id);
  if (b.move === 'up' || b.move === 'down') { // reorder by swapping sort with neighbour
    const ids = db.prepare('SELECT id FROM media ORDER BY sort DESC, id DESC').all().map(r => r.id); // display order
    const i = ids.indexOf(id), j = b.move === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < ids.length) {
      [ids[i], ids[j]] = [ids[j], ids[i]];
      const setSort = db.prepare('UPDATE media SET sort=? WHERE id=?');
      ids.forEach((mid, k) => setSort.run(ids.length - k, mid)); // renumber so every item has a distinct sort
    }
  }
  json(res, 200, { ok: true });
});
route('DELETE', '/api/admin/media/:id', async (req, res, { params }) => {
  requireAdmin(req); const m = db.prepare('SELECT * FROM media WHERE id=?').get(+params.id);
  if (m) { db.prepare('DELETE FROM media WHERE id=?').run(m.id); if (m.file) fs.rm(path.join(UPLOADS, path.basename(m.file)), () => { }); }
  json(res, 200, { ok: true });
});

// admin: settings
route('GET', '/api/admin/settings', async (req, res) => { requireAdmin(req); json(res, 200, { settings: getSettings() }); });
route('PUT', '/api/admin/settings', async (req, res) => {
  requireAdmin(req); const b = await readJson(req); const upd = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
  const urlKeys = ['instagram', 'tiktok', 'youtube', 'soundcloud', 'spotify', 'notifyWebhook'];
  for (const [k, v] of Object.entries(b)) {
    if (!(k in DEFAULTS)) continue; let val = clean(v, k === 'bio' || k === 'intro' ? 4000 : 500);
    if (k === 'bio' || k === 'intro') val = String(v ?? '').replace(/\r/g, '').trim().slice(0, 4000);
    if (urlKeys.includes(k) && val && !isUrl(val)) throw new HttpError(400, `${k}: enter a full link starting with https://`);
    if (k === 'email' && val && !isEmail(val)) throw new HttpError(400, 'Enter a valid contact email.');
    if (k === 'whatsapp' && val && !/^\d{7,15}$/.test(val.replace(/[\s+()-]/g, ''))) throw new HttpError(400, 'WhatsApp number: digits with country code, e.g. 40712345678.');
    if ((k === 'heroMedia' || k === 'aboutPhoto') && val && !(val.startsWith('/uploads/') || isUrl(val))) throw new HttpError(400, `${k}: upload a file or paste a link.`);
    upd.run(k, val);
  }
  json(res, 200, { ok: true, settings: getSettings() });
});
route('POST', '/api/admin/test-notify', async (req, res) => { requireAdmin(req); await notify('DJ MARKY website: test notification. Bookings will arrive here.'); json(res, 200, { ok: true }); });

/* ───────────────────────── server ───────────────────────── */
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x'); let pathname; try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad URL'); }
    if (pathname.startsWith('/api/')) {
      if (req.method === 'OPTIONS') return send(res, 204, '');
      const r = routes.find(r => r.method === req.method && r.re.test(pathname));
      if (!r) throw new HttpError(404, 'Not found');
      const params = pathname.match(r.re).groups || {};
      return await r.handler(req, res, { params, query: url.searchParams });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    if (pathname === '/' || pathname === '/index.html') return renderIndex(req, res);
    if (pathname === '/admin' || pathname === '/admin/') return serveFile(req, res, path.join(PUBLIC, 'admin/index.html'), { 'Content-Security-Policy': ADMIN_CSP, 'Cache-Control': 'no-cache', 'X-Frame-Options': 'DENY' });
    if (pathname === '/robots.txt') return send(res, 200, `User-agent: *\nDisallow: /admin\nDisallow: /api/\nSitemap: ${SITE_URL || `http://${req.headers.host}`}/sitemap.xml\n`, { 'Content-Type': MIME['.txt'] });
    if (pathname === '/sitemap.xml') return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${esc(SITE_URL || `http://${req.headers.host}`)}/</loc></url></urlset>`, { 'Content-Type': MIME['.xml'] });
    if (pathname.startsWith('/uploads/')) {
      const f = path.join(UPLOADS, path.basename(pathname));
      return serveFile(req, res, f, { 'Cache-Control': 'public, max-age=31536000, immutable' }) || (() => { throw new HttpError(404, 'Not found'); })();
    }
    const file = path.normalize(path.join(PUBLIC, pathname));
    if (!file.startsWith(PUBLIC + path.sep)) throw new HttpError(403, 'Forbidden');
    const isAdminAsset = pathname.startsWith('/admin/');
    const ok = serveFile(req, res, file, { 'Cache-Control': 'public, max-age=3600', ...(isAdminAsset ? { 'Content-Security-Policy': ADMIN_CSP } : {}) });
    if (!ok) throw new HttpError(404, 'Not found');
  } catch (e) {
    const code = e instanceof HttpError ? e.code : 500; if (code === 500) console.error(e);
    if (res.headersSent) return res.end();
    if (req.url.startsWith('/api/')) json(res, code, { error: code === 500 ? 'Something went wrong. Try again.' : e.message });
    else send(res, code, code === 404 ? 'Not found' : e.message, { 'Content-Type': MIME['.txt'] });
  }
});
server.requestTimeout = 10 * 60e3; server.headersTimeout = 30e3;
server.listen(PORT, () => console.log(`DJ MARKY site running on http://localhost:${PORT}  (admin: /admin)`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
