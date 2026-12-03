'use strict';
/**
 * End-to-end tests: `npm test`
 * Runs the whole app against (1) a fake Firestore REST server that also verifies the service-account JWT, and (2) the JSON-file store.
 */
process.env.ADMIN_USER = 'marky'; process.env.ADMIN_PASSWORD = 'TestPass12345'; process.env.SESSION_SECRET = 'test-secret-test-secret-test-secret-1234';
delete process.env.FIREBASE_SERVICE_ACCOUNT; delete process.env.VERCEL;
const http = require('node:http'), crypto = require('node:crypto'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const app = require('../lib/app');

let pass = 0, failed = 0;
const ok = (cond, name, extra = '') => { if (cond) pass++; else { failed++; console.log('  FAIL:', name, extra); } };


/* ── fake email provider (Brevo) ── */
const MAILS = []; let MAIL_FAIL = false; const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt) => {
  if (String(url).startsWith('https://api.brevo.com/')) { if (MAIL_FAIL) return new Response('{"message":"nope"}', { status: 401 }); MAILS.push({ headers: opt.headers, ...JSON.parse(opt.body) }); return new Response('{"messageId":"x"}', { status: 201 }); }
  return realFetch(url, opt);
};
process.env.BREVO_API_KEY = ' "test-key" '; process.env.MAIL_FROM = 'marky@example.com';
const GOOGLE_MAILS = [];
const fetch1 = globalThis.fetch;
globalThis.fetch = async (url, opt) => { if (String(url).startsWith('https://script.google.com/')) { const b = JSON.parse(opt.body); if (b.secret !== 'gsecret') return new Response('{"ok":false,"error":"bad secret"}', { status: 200 }); GOOGLE_MAILS.push(b); return new Response('{"ok":true}', { status: 200 }); } return fetch1(url, opt); };

/* ── fake Firestore ── */
function fakeFirestore() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const docs = new Map(); let jwtOk = false;
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c); const body = Buffer.concat(chunks).toString();
    const u = new URL(req.url, 'http://x'); const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (u.pathname === '/token') {
      const a = new URLSearchParams(body).get('assertion') || ''; const [h, c, s] = a.split('.');
      const v = crypto.createVerify('RSA-SHA256').update(h + '.' + c).verify(publicKey, Buffer.from(s, 'base64url')); const claim = JSON.parse(Buffer.from(c, 'base64url'));
      if (!v || claim.iss !== 'svc@test.iam' || !claim.scope.includes('datastore')) return send(401, { error: 'bad jwt' });
      jwtOk = true; return send(200, { access_token: 'tok', expires_in: 3600 });
    }
    if (req.headers.authorization !== 'Bearer tok') return send(401, { error: { message: 'unauth' } });
    const prefix = '/v1/projects/p/databases/(default)/documents'; const rest = decodeURIComponent(u.pathname).slice(prefix.length);
    const full = id => `projects/p/databases/(default)/documents/${id}`;
    if (rest === ':commit' && req.method === 'POST') {
      const w = JSON.parse(body).writes[0].transform; const key = w.document.split('/documents/')[1]; const cur = docs.get(key) || { n: { integerValue: '0' } };
      const n = Number(cur.n.integerValue) + 1; docs.set(key, { n: { integerValue: String(n) } }); return send(200, { writeResults: [{ transformResults: [{ integerValue: String(n) }] }] });
    }
    const parts = rest.replace(/^\//, '').split('/');
    if (parts.length === 1 && req.method === 'GET') { const col = parts[0]; const documents = [...docs.entries()].filter(([k]) => k.startsWith(col + '/')).map(([k, f]) => ({ name: full(k), fields: f })); return send(200, documents.length ? { documents } : {}); }
    const key = parts.join('/');
    if (req.method === 'GET') return docs.has(key) ? send(200, { name: full(key), fields: docs.get(key) }) : send(404, { error: { status: 'NOT_FOUND' } });
    if (req.method === 'PATCH') {
      if (u.searchParams.get('currentDocument.exists') === 'false' && docs.has(key)) return send(409, { error: { status: 'ALREADY_EXISTS', message: 'exists' } });
      docs.set(key, JSON.parse(body).fields); return send(200, { name: full(key), fields: docs.get(key) });
    }
    if (req.method === 'DELETE') { docs.delete(key); return send(200, {}); }
    send(400, {});
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const sa = JSON.stringify({ project_id: 'p', client_email: 'svc@test.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
    r({ server, docs, jwtOk: () => jwtOk, store: require('../lib/store-firestore').create({ serviceAccount: sa, baseUrl: `http://127.0.0.1:${port}/v1/projects/p/databases/(default)/documents`, tokenUrl: `http://127.0.0.1:${port}/token` }) });
  }));
}

/* ── the suite ── */
async function suite(label, store) {
  console.log('\n' + label); app._setStore(store); app._resetLimits();
  const srv = http.createServer((q, s) => app.handler(q, s)); await new Promise(r => srv.listen(0, '127.0.0.1', r)); const S = 'http://127.0.0.1:' + srv.address().port;
  const j = (m, p, body, h = {}) => fetch(S + p, { method: m, headers: { 'Content-Type': 'application/json', ...h }, body: body ? JSON.stringify(body) : undefined });
  const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); const ts = () => Date.now() - 5000;
  const book = (o = {}) => j('POST', '/api/bookings', { kind: 'event', name: 'Anna Pop', email: 'anna@example.com', phone: '+40712345678', event_type: 'Birthday party', event_date: day(30), location: 'Cluj-Napoca', ts: ts(), ...o });
  const login = async (pw = 'TestPass12345') => { const r = await j('POST', '/api/auth/login', { username: 'marky', password: pw }); return { r, cookie: (r.headers.get('set-cookie') || '').split(';')[0], body: await r.json() }; };

  let r = await j('GET', '/api/site'); ok(r.status === 200 && (await r.json()).settings.brand === 'DJ MARKY', 'site settings');
  r = await book(); const b1 = await r.json(); ok(r.status === 201 && b1.reference === 'MRK-00001', 'valid booking', JSON.stringify(b1));
  r = await book({ name: 'A', email: 'bad', event_date: '2020-01-01' }); ok(r.status === 422, 'invalid booking rejected');
  r = await book({ ts: Date.now() }); ok(r.status === 400, 'too-fast submit rejected');
  r = await j('POST', '/api/bookings', { website: 'spam', ts: ts() }); ok(r.status === 200, 'honeypot looks successful');
  r = await book(); ok((await r.json()).duplicate === true, 'duplicate pending request detected');

  r = await j('GET', '/api/admin/bookings'); ok(r.status === 401, 'admin API needs login');
  let l = await login('wrong'); ok(l.r.status === 401, 'wrong password rejected');
  l = await login(); ok(l.r.status === 200 && l.cookie.startsWith('sid='), 'login works'); const H = { Cookie: l.cookie, 'X-CSRF-Token': l.body.csrf };
  r = await j('GET', '/api/auth/me', null, { Cookie: l.cookie }); ok(r.status === 200, 'session recognised');
  r = await j('GET', '/api/auth/me', null, { Cookie: l.cookie.slice(0, -3) + 'abc' }); ok(r.status === 401, 'tampered cookie rejected');
  r = await j('PATCH', '/api/admin/bookings/1', { status: 'confirmed' }, { Cookie: l.cookie }); ok(r.status === 403, 'CSRF token required');
  r = await j('GET', '/api/admin/bookings', null, H); const list = (await r.json()).bookings; ok(list.length === 1 && list[0].ref === 'MRK-00001' && list[0].ip === undefined, 'booking listed without IP');

  r = await j('PATCH', '/api/admin/bookings/1', { status: 'confirmed' }, H); ok(r.status === 200, 'accept booking');
  r = await j('GET', '/api/availability'); ok((await r.json()).unavailable.includes(day(30)), 'confirmed date unavailable');
  r = await book({ email: 'late@example.com' }); ok(r.status === 409, 'public booking on confirmed date refused');
  r = await book({ email: 'g2@example.com', name: 'Guest Two', event_date: day(45) }); ok(r.status === 201, 'second booking on free date');
  await book({ email: 'g3@example.com', name: 'Guest Three', event_date: day(45) });
  r = await j('PATCH', '/api/admin/bookings/3', { status: 'confirmed' }, H); ok(r.status === 200, 'confirm #3');
  r = await j('PATCH', '/api/admin/bookings/2', { status: 'confirmed' }, H); const cj = await r.json(); ok(r.status === 409 && /Conflict/.test(cj.error), 'second confirm on same date refused', JSON.stringify(cj));
  r = await j('PATCH', '/api/admin/bookings/3', { status: 'cancelled' }, H); ok(r.status === 200, 'cancel #3 frees the date');
  r = await j('PATCH', '/api/admin/bookings/2', { status: 'confirmed' }, H); ok(r.status === 200, 'confirm #2 after cancel');

  r = await j('POST', '/api/admin/blocked', { date: day(60), reason: 'travel' }, H); ok(r.status === 200, 'block a date');
  r = await book({ email: 'blk@example.com', event_date: day(60) }); ok(r.status === 409, 'blocked date refused publicly');
  r = await j('POST', '/api/admin/blocked', { date: day(30) }, H); ok(r.status === 409, 'cannot block a confirmed date');
  r = await j('GET', '/api/admin/calendar?month=' + day(60).slice(0, 7), null, H); const cal = await r.json(); ok(Array.isArray(cal.bookings) && cal.blocked.some(x => x.date === day(60) && x.reason === 'travel'), 'calendar shows blocked date');
  r = await j('DELETE', '/api/admin/blocked/' + day(60), null, H); ok(r.status === 200, 'unblock');
  r = await book({ email: 'blk@example.com', event_date: day(60) }); ok(r.status === 201, 'date bookable again');
  r = await j('DELETE', '/api/admin/bookings/1', null, H); r = await j('GET', '/api/availability'); ok(!(await r.json()).unavailable.includes(day(30)), 'deleting a confirmed booking frees the date');

  // club
  r = await j('POST', '/api/bookings', { kind: 'club', name: 'Club Owner', email: 'c@example.com', event_type: 'Nightclub', venue: 'Hangar', event_date: day(80), location: 'Bucharest', guests: '800', ts: ts() }); ok(r.status === 201, 'club inquiry');
  r = await j('GET', '/api/admin/stats', null, H); const st = await r.json(); ok(st.pending >= 2 && st.confirmed === 1, 'stats', JSON.stringify(st));

  // media
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), crypto.randomBytes(500)]);
  const up = async (name, data, qs = '') => { const fd = new FormData(); fd.append('title', 'Test photo'); fd.append('file', new Blob([data]), name); return fetch(S + '/api/admin/upload' + qs, { method: 'POST', headers: H, body: fd }); };
  r = await up('a.png', png); const upj = await r.json(); ok(r.status === 201 && upj.id, 'photo upload', JSON.stringify(upj));
  r = await j('GET', '/api/site'); const media = (await r.json()).media; ok(media.length === 1 && media[0].src.startsWith('/api/blob/'), 'photo listed on site');
  r = await fetch(S + media[0].src); const got = Buffer.from(await r.arrayBuffer()); ok(r.status === 200 && got.equals(png) && r.headers.get('content-type') === 'image/png', 'photo served intact');
  r = await fetch(S + media[0].src, { headers: { Range: 'bytes=0-9' } }); ok(r.status === 206 && (await r.arrayBuffer()).byteLength === 10, 'range request');
  r = await up('clip.mp4', Buffer.alloc(100)); ok(r.status === 400 && /pieces/.test((await r.json()).error), 'video upload refused with guidance');
  r = await up('big.png', Buffer.alloc(950 * 1024)); ok(r.status === 413, 'oversize refused');
  r = await up('x.exe', Buffer.alloc(10)); ok(r.status === 400, 'bad type refused');
  r = await up('hero.png', png, '?purpose=asset'); const asset = await r.json(); ok(r.status === 201 && /^\/api\/blob\/[a-f0-9]+$/.test(asset.url), 'asset upload');
  r = await j('POST', '/api/admin/media/link', { url: 'https://www.instagram.com/reel/ABC123xyz/?igsh=1', title: 'Reel' }, H); ok(r.status === 201, 'instagram link');
  r = await j('POST', '/api/admin/media/link', { url: 'https://www.instagram.com/reel/ABC123xyz/' }, H); ok(r.status === 409, 'duplicate link refused');
  r = await j('POST', '/api/admin/media/link', { url: 'https://cdn.example.com/set.mp4', title: 'Clip' }, H); ok(r.status === 201, 'video link');
  r = await j('POST', '/api/admin/media/link', { url: 'https://evil.com/page' }, H); ok(r.status === 400, 'random link refused');
  r = await j('GET', '/api/site'); let m2 = (await r.json()).media; ok(m2.length === 3 && m2.some(x => x.kind === 'video' && x.src.endsWith('set.mp4')) && m2.some(x => x.kind === 'instagram' && x.url.includes('instagram.com/reel/ABC123xyz')), 'all media kinds on site');
  const first = m2[0].id; r = await j('PATCH', '/api/admin/media/' + first, { move: 'down' }, H); r = await j('GET', '/api/site'); ok((await r.json()).media[1].id === first, 'reorder');
  r = await j('PATCH', '/api/admin/media/' + first, { visible: false }, H); r = await j('GET', '/api/site'); ok((await r.json()).media.length === 2, 'hide');
  r = await j('GET', '/api/admin/media', null, H); const am = (await r.json()).media; const photo = am.find(x => x.kind === 'photo');
  r = await j('DELETE', '/api/admin/media/' + photo.id, null, H); r = await fetch(S + media[0].src); ok(r.status === 404, 'delete removes the file too');

  // settings
  r = await j('PUT', '/api/admin/settings', { email: 'book@example.com', genres: 'House, Afro', instagram: 'javascript:alert(1)' }, H); ok(r.status === 400, 'unsafe link refused');
  r = await j('PUT', '/api/admin/settings', { email: 'book@example.com', genres: 'House, Afro', aboutPhoto: asset.url }, H); ok(r.status === 200, 'settings saved');
  r = await j('GET', '/api/site'); const ss = (await r.json()).settings; ok(ss.email === 'book@example.com' && ss.genres === 'House, Afro' && !('notifyWebhook' in ss), 'public settings correct and webhook hidden');
  r = await fetch(S + '/api/index?__p=site'); ok(r.status === 200 && (await r.json()).settings, 'vercel-style rewrite for /api');
  r = await fetch(S + '/api/index?__p=__home'); const html = await r.text(); ok(r.status === 200 && html.includes('<title>DJ MARKY') && html.includes('application/ld+json') && html.includes('/og-image.jpg'), 'home page with SEO injected');
  r = await fetch(S + '/api/index?__p=__robots'); ok(/Disallow: \/admin/.test(await r.text()), 'robots via rewrite');
  r = await fetch(S + '/api/index?__p=blob/' + asset.url.split('/').pop()); ok(r.status === 200, 'blob via rewrite');

  // separate pages
  for (const [p, needle, absent] of [['__home', 'id="hero"', 'id="eventForm"'], ['__book', 'id="eventForm"', 'id="hero"'], ['__clubs', 'id="clubForm"', 'id="eventForm"']]) {
    r = await fetch(S + '/api/index?__p=' + p); const h = await r.text();
    ok(r.status === 200 && h.includes(needle) && !h.includes(absent) && h.includes('id="nav"') && !h.includes('href="/admin"') && !h.includes('<!--NAV-->') && !h.includes('<!--FOOT-->'), 'page ' + p);
  }
  r = await fetch(S + '/api/index?__p=__home'); const hh = await r.text(); ok(hh.includes('property="og:image" content="') && hh.includes('/og-image.jpg') && hh.includes('twitter:image'), 'share preview image set');
  r = await fetch(S + '/book'); ok(r.status === 200 && (await r.text()).includes('<title>Book DJ MARKY'), '/book path');
  r = await fetch(S + '/clubs'); ok(r.status === 200, '/clubs path');
  r = await fetch(S + '/sitemap.xml'); const sm = await r.text(); ok(sm.includes('/book') && sm.includes('/clubs'), 'sitemap lists pages');
  r = await fetch(S + '/api/index?__p=__home'); ok((await r.text()).includes('href="/book"'), 'home links to /book');

  // chunked video upload
  const CH = 720 * 1024; const vid = crypto.randomBytes(2 * CH + 12345); const uid = crypto.randomBytes(12).toString('hex');
  for (let i = 0; i < 3; i++) { r = await fetch(S + `/api/admin/upload-chunk?u=${uid}&n=${i}`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: vid.subarray(i * CH, (i + 1) * CH) }); ok(r.status === 200, 'video part ' + i); }
  r = await j('POST', '/api/admin/upload-finish', { u: uid, chunks: 3, size: vid.length, name: 'Set One.mp4', title: 'Live set' }, H); const vj = await r.json(); ok(r.status === 201 && vj.id, 'video finished', JSON.stringify(vj));
  r = await j('POST', '/api/admin/upload-finish', { u: uid, chunks: 3, size: vid.length, name: 'Set One.mp4' }, H); ok(r.status === 409, 'cannot finish twice');
  r = await j('POST', '/api/admin/upload-finish', { u: crypto.randomBytes(12).toString('hex'), chunks: 3, size: vid.length, name: 'x.mp4' }, H); ok(r.status === 400, 'missing pieces refused');
  r = await j('POST', '/api/admin/upload-finish', { u: crypto.randomBytes(12).toString('hex'), chunks: 44, size: 31 * 1024 * 1024, name: 'x.mp4' }, H); ok(r.status === 413, 'oversize video refused');
  r = await j('POST', '/api/admin/upload-finish', { u: crypto.randomBytes(12).toString('hex'), chunks: 1, size: 10, name: 'x.exe' }, H); ok(r.status === 400, 'non-video refused');
  r = await fetch(S + `/api/admin/upload-chunk?u=nothex&n=0`, { method: 'POST', headers: H, body: Buffer.alloc(5) }); ok(r.status === 400, 'bad upload id refused');
  r = await j('GET', '/api/site'); const vm = (await r.json()).media.find(x => x.kind === 'video' && x.src === '/api/blob/' + uid); ok(!!vm && vm.title === 'Live set', 'video listed on site');
  const rng = async h => { const x = await fetch(S + '/api/blob/' + uid, { headers: h }); return { st: x.status, buf: Buffer.from(await x.arrayBuffer()), cr: x.headers.get('content-range'), ct: x.headers.get('content-type') }; };
  let g = await rng({ Range: 'bytes=0-99' }); ok(g.st === 206 && g.buf.equals(vid.subarray(0, 100)) && g.cr === `bytes 0-99/${vid.length}` && g.ct === 'video/mp4', 'video range start');
  g = await rng({ Range: `bytes=${CH - 50}-${CH + 49}` }); ok(g.st === 206 && g.buf.equals(vid.subarray(CH - 50, CH + 50)), 'video range across a piece boundary');
  g = await rng({ Range: 'bytes=-100' }); ok(g.st === 206 && g.buf.equals(vid.subarray(vid.length - 100)), 'video suffix range (moov at end)');
  g = await rng({ Range: `bytes=${CH + 10}-` }); ok(g.st === 206 && g.buf.equals(vid.subarray(CH + 10)), 'video open-ended range');
  g = await rng({}); ok(g.st === 200 && g.buf.equals(vid), 'small video without Range served whole');
  g = await rng({ Range: `bytes=${vid.length + 5}-` }); ok(g.st === 416, 'range past the end refused');
  const asset2 = crypto.randomBytes(12).toString('hex'); await fetch(S + `/api/admin/upload-chunk?u=${asset2}&n=0`, { method: 'POST', headers: H, body: Buffer.alloc(4000, 7) });
  r = await j('POST', '/api/admin/upload-finish', { u: asset2, chunks: 1, size: 4000, name: 'hero.webm', purpose: 'asset' }, H); const av = await r.json(); ok(r.status === 201 && av.url === '/api/blob/' + asset2, 'hero video asset');
  r = await j('PUT', '/api/admin/settings', { heroMedia: av.url, aboutTitle: 'Custom about title' }, H); r = await j('GET', '/api/site'); const s3 = (await r.json()).settings; ok(s3.heroMediaType === 'video' && s3.aboutTitle === 'Custom about title', 'hero type detected and about title editable', JSON.stringify([s3.heroMediaType, s3.aboutTitle]));
  r = await j('PUT', '/api/admin/settings', { heroMedia: asset.url }, H); r = await j('GET', '/api/site'); ok((await r.json()).settings.heroMediaType === 'image', 'hero image type detected');
  r = await j('DELETE', '/api/admin/media/' + vj.id, null, H); r = await fetch(S + '/api/blob/' + uid); ok(r.status === 404 && !(await store.getBlob(uid + '_1')) && !(await store.getMeta('vid_' + uid)), 'deleting a video removes all pieces');

  r = await book({ event_type: 'Wedding', email: 'w@example.com' }); ok(r.status === 422, 'wedding is no longer a booking type');
  // emails
  MAILS.length = 0; r = await j('PUT', '/api/admin/settings', { email: 'djmarky@example.com' }, H);
  r = await book({ email: 'mail1@example.com', name: 'Mia Kovacs', event_date: day(60) }); const mb = await r.json(); ok(r.status === 201 && mb.reference, 'booking for email test');
  const cm = MAILS.find(m => m.to[0].email === 'mail1@example.com'), om = MAILS.find(m => m.to[0].email === 'djmarky@example.com');
  ok(cm && /received/i.test(cm.htmlContent) && cm.subject.includes(mb.reference) && cm.sender.email === 'marky@example.com' && cm.replyTo.email === 'djmarky@example.com' && cm.headers['api-key'] === 'test-key', 'customer gets a received email (key cleaned, reply-to set)', JSON.stringify(cm && cm.subject));
  ok(om && om.subject.includes('New booking request'), 'DJ gets a new request email');
  ok(cm && !cm.htmlContent.includes('<script') && cm.textContent.includes('not confirmed yet'), 'received email says it is not confirmed');
  r = await j('GET', '/api/admin/bookings?status=pending', null, H); const mid = (await r.json()).bookings.find(x => x.email === 'mail1@example.com').id;
  MAILS.length = 0; r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'confirmed', message: 'See you <b>there</b>!' }, H); let pj = await r.json();
  ok(r.status === 200 && pj.emailed === 'sent' && MAILS.length === 1 && MAILS[0].to[0].email === 'mail1@example.com' && /confirmed/i.test(MAILS[0].subject) && MAILS[0].htmlContent.includes('See you &lt;b&gt;there') && !MAILS[0].htmlContent.includes('<b>there'), 'confirm emails the customer, message escaped');
  r = await j('GET', '/api/availability'); ok((await r.json()).unavailable.includes(day(60)), 'confirmed date is now unavailable on the site');
  MAILS.length = 0; r = await j('PATCH', '/api/admin/bookings/' + mid, { admin_note: 'x' }, H); ok(MAILS.length === 0, 'note change sends no email');
  MAILS.length = 0; r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'confirmed' }, H); ok(MAILS.length === 0, 'same status again sends no email');
  r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'cancelled' }, H); ok(MAILS.length === 1 && /cancelled/i.test(MAILS[0].subject), 'cancel emails the customer');
  r = await j('GET', '/api/availability'); ok(!(await r.json()).unavailable.includes(day(60)), 'cancelled date opens again');
  MAILS.length = 0; r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'rejected', notify: false }, H); ok(MAILS.length === 0, 'admin can skip the email');
  r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'pending' }, H); ok(MAILS.length === 0, 'reopening sends no email');
  MAILS.length = 0; r = await j('PATCH', '/api/admin/bookings/' + mid, { status: 'rejected' }, H); ok(MAILS.length === 1 && /about your request/i.test(MAILS[0].subject), 'reject emails the customer');
  app._resetLimits(); MAIL_FAIL = true; r = await book({ email: 'mail2@example.com', name: 'Noah Ionescu', event_date: day(61) }); ok(r.status === 201, 'booking still works when the email service fails'); MAIL_FAIL = false;
  r = await j('POST', '/api/admin/test-email', {}, H); ok(r.status === 200, 'test email route');
  r = await j('POST', '/api/admin/blocked', { date: day(70), reason: 'Private' }, H); ok(r.status === 200 || r.status === 201, 'admin blocks a day');
  r = await book({ email: 'mail3@example.com', name: 'Eli Pop', event_date: day(70) }); ok(r.status === 409, 'customers cannot book a day the admin blocked');
  app._resetLimits(); r = await j('DELETE', '/api/admin/blocked/' + day(70), null, H); r = await book({ email: 'mail3@example.com', name: 'Eli Pop', event_date: day(70) }); ok(r.status === 201, 'unblocked day can be booked again');

  // Google Apps Script provider wins when configured
  process.env.GOOGLE_MAIL_URL = 'https://script.google.com/macros/s/AKtest/exec'; process.env.GOOGLE_MAIL_SECRET = ' gsecret '; MAILS.length = 0; GOOGLE_MAILS.length = 0; app._resetLimits();
  r = await book({ email: 'g1@example.com', name: 'Gina Pop', event_date: day(80) }); ok(r.status === 201 && GOOGLE_MAILS.some(m => m.to === 'g1@example.com' && m.replyTo === 'djmarky@example.com' && m.html.includes('not confirmed')) && MAILS.length === 0, 'emails go through the Google script when configured');
  process.env.GOOGLE_MAIL_SECRET = 'wrong'; r = await j('POST', '/api/admin/test-email', {}, H); ok(r.status === 502, 'bad Google secret reported');
  delete process.env.GOOGLE_MAIL_URL; delete process.env.GOOGLE_MAIL_SECRET;
  // password change invalidates old sessions
  r = await j('POST', '/api/admin/password', { current: 'nope', next: 'AnotherPass-98765' }, H); ok(r.status === 400, 'wrong current password');
  r = await j('POST', '/api/admin/password', { current: 'TestPass12345', next: 'AnotherPass-98765' }, H); const pw = await r.json(); ok(r.status === 200 && pw.csrf, 'password changed');
  const newCookie = (r.headers.get('set-cookie') || '').split(';')[0];
  r = await j('GET', '/api/auth/me', null, { Cookie: l.cookie }); ok(r.status === 401, 'old session revoked');
  r = await j('GET', '/api/auth/me', null, { Cookie: newCookie }); ok(r.status === 200, 'new session works');
  l = await login('TestPass12345'); ok(l.r.status === 401, 'old password no longer works');
  l = await login('AnotherPass-98765'); ok(l.r.status === 200, 'new password works');
  srv.close();
}

(async () => {
  const fs1 = await fakeFirestore();
  await suite('Firestore store (fake REST server)', fs1.store); ok(fs1.jwtOk(), 'service-account JWT verified by token endpoint'); fs1.server.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marky-test-')); await suite('File store', require('../lib/store-file').create(dir));
  console.log(`\n${pass} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
