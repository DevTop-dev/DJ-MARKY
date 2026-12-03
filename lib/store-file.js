'use strict';
/** JSON-file store for local development and plain Node hosts with a persistent disk. Same interface as the Firestore store. */
const fs = require('node:fs');
const path = require('node:path');

function create(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'store.json');
  let db = { settings: {}, meta: {}, counter: 0, bookings: {}, dates: {}, media: {}, blobs: {} };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db)); fs.renameSync(tmp, file); };
  const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
  return {
    kind: 'file',
    async init() { },
    async getSettings() { return clone(db.settings); },
    async setSettings(o) { db.settings = clone(o); save(); },
    async getMeta(k) { return clone(db.meta[k]) || null; },
    async setMeta(k, o) { db.meta[k] = clone(o); save(); },
    async deleteMeta(k) { delete db.meta[k]; save(); },
    async nextBookingId() { db.counter += 1; save(); return db.counter; },
    async putBooking(b) { db.bookings[String(b.id)] = clone(b); save(); },
    async getBooking(id) { return clone(db.bookings[String(id)]) || null; },
    async listBookings() { return Object.values(db.bookings).map(clone); },
    async deleteBooking(id) { delete db.bookings[String(id)]; save(); },
    async listDates() { return Object.entries(db.dates).map(([date, v]) => ({ date, ...clone(v) })); },
    async getDate(date) { return db.dates[date] ? { date, ...clone(db.dates[date]) } : null; },
    async lockDate(date, o) { if (db.dates[date]) return false; db.dates[date] = clone(o); save(); return true; },
    async setDate(date, o) { db.dates[date] = clone(o); save(); },
    async unlockDate(date) { delete db.dates[date]; save(); },
    async putMedia(m) { db.media[String(m.id)] = clone(m); save(); },
    async getMedia(id) { return clone(db.media[String(id)]) || null; },
    async listMedia() { return Object.values(db.media).map(clone); },
    async deleteMedia(id) { delete db.media[String(id)]; save(); },
    async putBlob(id, { mime, data }) { db.blobs[id] = { mime, data: data.toString('base64') }; save(); },
    async getBlob(id) { const b = db.blobs[id]; return b ? { mime: b.mime, data: Buffer.from(b.data, 'base64') } : null; },
    async deleteBlob(id) { delete db.blobs[id]; save(); }
  };
}
module.exports = { create };
