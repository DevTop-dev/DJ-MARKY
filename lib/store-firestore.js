'use strict';
/**
 * Firestore store over the REST API – no npm packages needed.
 * Auth: service account JSON (env FIREBASE_SERVICE_ACCOUNT) → signed JWT → OAuth access token.
 * Collections: settings/main, meta/<key>, bookings/<id>, dates/<YYYY-MM-DD>, media/<id>, blobs/<id>
 */
const crypto = require('node:crypto');

function parseServiceAccount(raw) {
  try { return JSON.parse(raw); } catch { /* pasted with real line breaks inside private_key */ }
  const fixed = raw.replace(/("private_key"\s*:\s*")([\s\S]*?)("\s*,\s*")/, (m, a, key, c) => a + key.replace(/\r?\n/g, '\\n') + c);
  return JSON.parse(fixed);
}
const b64url = b => Buffer.from(b).toString('base64url');

function create({ serviceAccount: raw, fetchImpl, baseUrl, tokenUrl } = {}) {
  const sa = parseServiceAccount(raw || process.env.FIREBASE_SERVICE_ACCOUNT || '');
  if (!sa.project_id || !sa.private_key || !sa.client_email) throw new Error('FIREBASE_SERVICE_ACCOUNT is missing project_id, private_key or client_email');
  const doFetch = fetchImpl || fetch;
  const BASE = baseUrl || `https://firestore.googleapis.com/v1/projects/${sa.project_id}/databases/(default)/documents`;
  const TOKEN_URL = tokenUrl || sa.token_uri || 'https://oauth2.googleapis.com/token';
  let token = null, tokenExp = 0;

  async function accessToken() {
    if (token && Date.now() < tokenExp - 60e3) return token;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: TOKEN_URL, iat: now, exp: now + 3600 }));
    const sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(sa.private_key).toString('base64url');
    const r = await doFetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error('Firebase sign-in failed: ' + (j.error_description || j.error || r.status));
    token = j.access_token; tokenExp = Date.now() + (j.expires_in || 3600) * 1000; return token;
  }

  /* ── value encoding ── */
  const enc = v => {
    if (v === null || v === undefined) return { nullValue: null };
    if (Buffer.isBuffer(v)) return { bytesValue: v.toString('base64') };
    if (typeof v === 'string') return { stringValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    throw new Error('Unsupported value type');
  };
  const dec = v => {
    if ('stringValue' in v) return v.stringValue; if ('integerValue' in v) return Number(v.integerValue); if ('doubleValue' in v) return v.doubleValue;
    if ('booleanValue' in v) return v.booleanValue; if ('bytesValue' in v) return Buffer.from(v.bytesValue, 'base64'); if ('nullValue' in v) return null;
    if ('timestampValue' in v) return v.timestampValue; return null;
  };
  const toFields = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
  const fromDoc = d => { const o = Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)])); o._id = d.name.split('/').pop(); return o; };

  async function call(method, path, body, query) {
    const url = BASE + path + (query ? '?' + new URLSearchParams(query) : '');
    const r = await doFetch(url, { method, headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, json: j };
  }
  const fail = (what, r) => { throw new Error(`Firestore ${what} failed (${r.status}): ${r.json?.error?.message || ''}`); };
  const enc_id = id => encodeURIComponent(id);

  async function get(col, id) { const r = await call('GET', `/${col}/${enc_id(id)}`); if (r.status === 404) return null; if (!r.ok) fail('read', r); return fromDoc(r.json); }
  async function put(col, id, obj) { const clean = { ...obj }; delete clean._id; const r = await call('PATCH', `/${col}/${enc_id(id)}`, { fields: toFields(clean) }); if (!r.ok) fail('write', r); }
  async function del(col, id) { const r = await call('DELETE', `/${col}/${enc_id(id)}`); if (!r.ok && r.status !== 404) fail('delete', r); }
  async function list(col) {
    const out = []; let pageToken;
    do { const q = { pageSize: '300' }; if (pageToken) q.pageToken = pageToken; const r = await call('GET', `/${col}`, null, q); if (!r.ok) fail('list', r); (r.json.documents || []).forEach(d => out.push(fromDoc(d))); pageToken = r.json.nextPageToken; } while (pageToken);
    return out;
  }
  const strip = o => { if (!o) return o; const c = { ...o }; delete c._id; return c; };

  return {
    kind: 'firestore',
    async init() { },
    async getSettings() { return strip(await get('settings', 'main')) || {}; },
    async setSettings(o) { await put('settings', 'main', o); },
    async getMeta(k) { return strip(await get('meta', k)); },
    async setMeta(k, o) { await put('meta', k, o); },
    async deleteMeta(k) { await del('meta', k); },
    async nextBookingId() {
      const doc = `projects/${sa.project_id}/databases/(default)/documents/meta/counter`;
      const r = await call('POST', ':commit', { writes: [{ transform: { document: doc, fieldTransforms: [{ fieldPath: 'n', increment: { integerValue: '1' } }] } }] });
      if (!r.ok) fail('counter', r);
      return Number(r.json.writeResults[0].transformResults[0].integerValue);
    },
    async putBooking(b) { await put('bookings', String(b.id), b); },
    async getBooking(id) { return strip(await get('bookings', String(id))); },
    async listBookings() { return (await list('bookings')).map(strip); },
    async deleteBooking(id) { await del('bookings', String(id)); },
    async listDates() { return (await list('dates')).map(d => ({ date: d._id, ...strip(d) })); },
    async getDate(date) { const d = await get('dates', date); return d ? { date, ...strip(d) } : null; },
    async lockDate(date, o) { // atomic: only succeeds if the date doc does not exist yet
      const r = await call('PATCH', `/dates/${date}`, { fields: toFields(o) }, { 'currentDocument.exists': 'false' });
      if (r.ok) return true; if (r.status === 409 || r.json?.error?.status === 'ALREADY_EXISTS' || r.json?.error?.status === 'FAILED_PRECONDITION') return false; fail('lock', r);
    },
    async setDate(date, o) { await put('dates', date, o); },
    async unlockDate(date) { await del('dates', date); },
    async putMedia(m) { await put('media', String(m.id), m); },
    async getMedia(id) { return strip(await get('media', String(id))); },
    async listMedia() { return (await list('media')).map(strip); },
    async deleteMedia(id) { await del('media', String(id)); },
    async putBlob(id, { mime, data }) { await put('blobs', id, { mime, data }); },
    async getBlob(id) { const d = await get('blobs', id); return d ? { mime: d.mime, data: d.data } : null; },
    async deleteBlob(id) { await del('blobs', id); }
  };
}
module.exports = { create };
