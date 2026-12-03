(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v); }
  kids.flat().forEach(c => c != null && n.append(c));
  return n;
};
let CSRF = '';
async function api(method, url, body, isForm) {
  const opt = { method, headers: { 'X-CSRF-Token': CSRF }, credentials: 'same-origin' };
  if (body !== undefined) { if (isForm) opt.body = body; else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); } }
  const r = await fetch(url, opt); const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.includes('/auth/')) { showLogin(); throw new Error('Please log in again.'); }
  if (!r.ok) throw new Error(j.error || 'Something went wrong.');
  return j;
}
function toast(msg, bad) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3500); }
const run = async (fn, ok) => { try { const r = await fn(); if (ok) toast(ok); return r; } catch (e) { toast(e.message, true); } };
const fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const pad = n => String(n).padStart(2, '0');


/* shrink photos in the browser so they fit the 900 KB storage limit and load fast */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file); let scale = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    for (let round = 0; round < 6; round++) {
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      const g = c.getContext('2d'); g.fillStyle = '#050506'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
      for (const q of [.86, .76, .66, .56]) { const b = await new Promise(r => c.toBlob(r, 'image/jpeg', q)); if (b && b.size <= 820 * 1024) return new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }); }
      scale *= .8;
    }
  } catch { /* fall through: the server reports a clear size error */ }
  return file;
}

/* videos are cut into 720 KB pieces in the browser, so they pass the serverless size limit and are stored in Firestore */
const VIDEO_RE = /\.(mp4|webm|mov)$/i, VIDEO_CHUNK = 720 * 1024, VIDEO_MAX = 30 * 1024 * 1024;
async function uploadVideo(file, opts, onProgress) {
  if (file.size > VIDEO_MAX) throw new Error(`${file.name}: videos can be up to 30 MB. Compress it (720p MP4 works well) or add a link instead.`);
  const u = Array.from(crypto.getRandomValues(new Uint8Array(12))).map(b => b.toString(16).padStart(2, '0')).join(''); const n = Math.ceil(file.size / VIDEO_CHUNK);
  for (let i = 0; i < n; i++) {
    const part = file.slice(i * VIDEO_CHUNK, (i + 1) * VIDEO_CHUNK);
    for (let tries = 1; ; tries++) {
      try {
        const r = await fetch(`/api/admin/upload-chunk?u=${u}&n=${i}`, { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': CSRF, 'Content-Type': 'application/octet-stream' }, body: part });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Upload failed.'); break;
      } catch (e) { if (tries >= 3) throw e; await new Promise(r => setTimeout(r, 700 * tries)); }
    }
    onProgress && onProgress((i + 1) / n);
  }
  return api('POST', '/api/admin/upload-finish', { u, chunks: n, size: file.size, name: file.name, title: opts.title || '', purpose: opts.purpose || '' });
}

/* ── auth ── */
function showLogin() { $('#app').hidden = true; $('#login').hidden = false; CSRF = ''; }
async function showApp() { $('#login').hidden = true; $('#app').hidden = false; go('bookings'); }
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target; const err = $('#loginErr'); err.hidden = true;
  try { const j = await api('POST', '/api/auth/login', { username: f.username.value, password: f.password.value }); CSRF = j.csrf; f.password.value = ''; showApp(); }
  catch (x) { err.textContent = x.message; err.hidden = false; }
});
$('#logout').addEventListener('click', async () => { await run(() => api('POST', '/api/auth/logout', {})); showLogin(); });

/* ── tabs ── */
const views = { bookings: viewBookings, calendar: viewCalendar, media: viewMedia, site: viewSite, security: viewSecurity };
function go(tab) {
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $$('.tab').forEach(s => s.hidden = s.id !== 'tab-' + tab); views[tab]($('#tab-' + tab));
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.tab); });

/* ── drawer ── */
function openDrawer(...nodes) { $('#drawerPanel').replaceChildren(...nodes); $('#drawer').hidden = false; }
function closeDrawer() { $('#drawer').hidden = true; }
$('#drawerBg').addEventListener('click', closeDrawer); addEventListener('keydown', e => e.key === 'Escape' && closeDrawer());

/* ══════════ BOOKINGS ══════════ */
let bFilter = { status: '', kind: '', q: '' };
async function viewBookings(root) {
  root.replaceChildren(el('h1', { text: 'Bookings' }));
  const stats = el('div', { class: 'cards' }); const bar = el('div', { class: 'bar' }); const list = el('div', { class: 'list' });
  const sel = (k, opts) => { const s = el('select', { 'aria-label': k, onchange: e => { bFilter[k] = e.target.value; load(); } }, opts.map(([v, t]) => el('option', { value: v, text: t }))); s.value = bFilter[k]; return s; };
  const q = el('input', { type: 'search', placeholder: 'Search name, email, venue', value: bFilter.q, oninput: e => { bFilter.q = e.target.value; clearTimeout(q.t); q.t = setTimeout(load, 250); } });
  bar.append(q, sel('status', [['', 'All statuses'], ['pending', 'Pending'], ['confirmed', 'Confirmed'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']]), sel('kind', [['', 'All requests'], ['event', 'Events'], ['club', 'Clubs and festivals']]));
  root.append(stats, bar, list);
  async function load() {
    const [s, b] = await Promise.all([api('GET', '/api/admin/stats'), api('GET', '/api/admin/bookings?' + new URLSearchParams(bFilter))]).catch(e => { toast(e.message, true); return []; });
    if (!s) return;
    stats.replaceChildren(...[['Pending', s.pending], ['Confirmed', s.confirmed], ['Upcoming shows', s.upcoming], ['Rejected', s.rejected]].map(([t, n]) => el('div', { class: 'stat' }, el('b', { text: n }), el('span', { text: t }))));
    const pb = $('#pendBadge'); pb.hidden = !s.pending; pb.textContent = s.pending;
    list.replaceChildren(...(b.bookings.length ? b.bookings.map(bk => el('button', { class: 'row', onclick: () => bookingDrawer(bk, load) },
      el('div', {}, el('div', { class: 't', text: `${bk.name} · ${bk.event_type}` }), el('div', { class: 's', text: `${fmtDate(bk.event_date)} · ${bk.venue ? bk.venue + ', ' : ''}${bk.location} · ${bk.ref}${bk.kind === 'club' ? ' · club' : ''}` })),
      el('span', { class: 'pill ' + bk.status, text: bk.status }))) : [el('div', { class: 'empty', text: 'No booking requests match. New requests from the website appear here.' })]));
  }
  load();
}
function bookingDrawer(b, reload) {
  const rows = [['Reference', b.ref], ['Status', b.status], ['Type', b.event_type + (b.kind === 'club' ? ' (club / festival)' : '')], ['Date', fmtDate(b.event_date)], ['Location', b.location], ['Venue', b.venue], ['Guests', b.guests], ['Genres', b.genres], ['Duration', b.duration], ['Budget', b.budget], ['Contact', b.name], ['Email', b.email], ['Phone', b.phone], ['Notes', b.notes], ['Received', b.created_at + ' UTC']].filter(r => r[1] !== '' && r[1] != null);
  const dl = el('dl', { class: 'kv' }); rows.forEach(([k, v]) => dl.append(el('dt', { text: k }), el('dd', { text: String(v) })));
  const note = el('textarea', { placeholder: 'Private note (only you see this)' }); note.value = b.admin_note || '';
  const msg = el('textarea', { placeholder: 'Optional message for the customer (added to the email)', rows: 3 }); const sendMail = el('input', { type: 'checkbox', checked: '' }); sendMail.checked = true;
  const mailLine = el('label', { class: 'hint', style: 'display:flex;gap:8px;align-items:center;margin:6px 0' }, sendMail, 'Email the customer about this decision');
  const EMAIL_MSG = { sent: ' The customer was emailed.', 'not-configured': ' No email was sent: email is not set up yet (Security tab).', failed: ' The email could not be sent.', 'bad-recipient': ' The email address looks invalid.' };
  const set = (status, text) => async () => { const r = await run(() => api('PATCH', '/api/admin/bookings/' + b.id, { status, notify: sendMail.checked, message: msg.value }), null); if (r) { toast(text + (sendMail.checked && status !== 'pending' ? (EMAIL_MSG[r.emailed] || '') : ''), r.emailed === 'failed'); closeDrawer(); reload(); } };
  const wa = (b.phone || '').replace(/\D/g, '');
  const contact = el('div', { class: 'actions' },
    el('a', { class: 'btn sm', href: `mailto:${b.email}?subject=${encodeURIComponent('DJ MARKY booking ' + b.ref)}` }, 'Email'),
    b.phone ? el('a', { class: 'btn sm', href: 'tel:' + b.phone.replace(/[^\d+]/g, '') }, 'Call') : null,
    wa.length > 6 ? el('a', { class: 'btn sm', href: 'https://wa.me/' + wa, target: '_blank', rel: 'noopener' }, 'WhatsApp') : null);
  const act = el('div', { class: 'actions' },
    b.status !== 'confirmed' ? el('button', { class: 'btn ok', onclick: set('confirmed', 'Booking accepted. The date is now blocked on the website.') }, 'Accept') : null,
    b.status === 'pending' ? el('button', { class: 'btn danger', onclick: set('rejected', 'Booking rejected.') }, 'Reject') : null,
    b.status === 'confirmed' ? el('button', { class: 'btn danger', onclick: set('cancelled', 'Booking cancelled. The date is open again.') }, 'Cancel booking') : null,
    (b.status === 'rejected' || b.status === 'cancelled') ? el('button', { class: 'btn', onclick: set('pending', 'Moved back to pending.') }, 'Reopen') : null);
  openDrawer(el('div', { class: 'actions' }, el('h2', { text: `${b.name}` }), el('span', { class: 'pill ' + b.status, text: b.status })), dl, el('h2', { text: 'Contact' }), contact, el('h2', { text: 'Decision' }), msg, mailLine, act,
    el('h2', { text: 'Note' }), note, el('div', { class: 'actions' }, el('button', { class: 'btn sm', onclick: async () => { await run(() => api('PATCH', '/api/admin/bookings/' + b.id, { admin_note: note.value }), 'Note saved.'); } }, 'Save note'),
      el('button', { class: 'btn sm danger', onclick: async () => { if (confirm('Delete this request permanently?')) { await run(() => api('DELETE', '/api/admin/bookings/' + b.id), 'Deleted.'); closeDrawer(); reload(); } } }, 'Delete')));
}

/* ══════════ CALENDAR ══════════ */
let calMonth = new Date().toISOString().slice(0, 7);
async function viewCalendar(root) {
  root.replaceChildren(el('h1', { text: 'Calendar' }));
  const nav = el('div', { class: 'cal-nav' }); const grid = el('div', { class: 'cal-grid' }); root.append(nav, grid, el('div', { class: 'legend' }, el('span', { class: 'ev confirmed', text: 'Confirmed' }), el('span', { class: 'ev pending', text: 'Pending request' }), el('span', { class: 'ev blocked', text: 'Unavailable' }), el('span', { text: 'Click a day to see details or mark it unavailable.' })));
  const shift = n => { const [y, m] = calMonth.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); calMonth = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; draw(); };
  async function draw() {
    const [y, m] = calMonth.split('-').map(Number); const data = await api('GET', '/api/admin/calendar?month=' + calMonth).catch(e => (toast(e.message, true), null)); if (!data) return;
    nav.replaceChildren(el('button', { class: 'btn sm', onclick: () => shift(-1), 'aria-label': 'Previous month' }, '‹'), el('strong', { text: new Date(y, m - 1, 1).toLocaleString('en', { month: 'long', year: 'numeric' }) }), el('button', { class: 'btn sm', onclick: () => shift(1), 'aria-label': 'Next month' }, '›'), el('button', { class: 'btn sm', onclick: () => { calMonth = new Date().toISOString().slice(0, 7); draw(); } }, 'Today'));
    grid.replaceChildren(...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => el('div', { class: 'cal-dow', text: d })));
    const off = (new Date(y, m - 1, 1).getDay() + 6) % 7; for (let i = 0; i < off; i++) grid.append(el('div', { class: 'day blank' }));
    const todayIso = new Date().toISOString().slice(0, 10);
    for (let d = 1; d <= new Date(y, m, 0).getDate(); d++) {
      const iso = `${calMonth}-${pad(d)}`; const bs = data.bookings.filter(b => b.event_date === iso); const bl = data.blocked.find(b => b.date === iso);
      grid.append(el('button', { class: 'day' + (bl ? ' blocked' : '') + (iso === todayIso ? ' today' : ''), onclick: () => dayDrawer(iso, bs, bl, draw) },
        el('span', { class: 'n', text: d }), ...bs.map(b => el('span', { class: 'ev ' + b.status, text: b.name })), bl ? el('span', { class: 'ev blocked', text: bl.reason || 'Unavailable' }) : null));
    }
  }
  draw();
}
function dayDrawer(iso, bs, bl, redraw) {
  const reason = el('input', { placeholder: 'Reason (optional, private)', value: bl ? bl.reason : '' });
  openDrawer(el('h2', { text: fmtDate(iso) }),
    ...(bs.length ? bs.map(b => el('button', { class: 'row', onclick: async () => { const all = await api('GET', '/api/admin/bookings?q=' + encodeURIComponent(b.name)).catch(() => null); const full = all && all.bookings.find(x => x.id === b.id); full && bookingDrawer(full, redraw); } }, el('div', {}, el('div', { class: 't', text: `${b.name} · ${b.event_type}` }), el('div', { class: 's', text: b.location + ' · ' + b.ref })), el('span', { class: 'pill ' + b.status, text: b.status }))) : [el('p', { class: 'muted', text: 'No requests on this day.' })]),
    el('h2', { text: 'Availability' }),
    bl ? el('p', { class: 'muted', text: 'This date is marked unavailable. Visitors cannot request it.' }) : el('p', { class: 'muted', text: 'Mark the date unavailable to stop requests, for example when you are travelling.' }), reason,
    el('div', { class: 'actions' }, bl ? el('button', { class: 'btn', onclick: async () => { await run(() => api('DELETE', '/api/admin/blocked/' + iso), 'Date is open again.'); closeDrawer(); redraw(); } }, 'Make available')
      : el('button', { class: 'btn primary', onclick: async () => { if (await run(() => api('POST', '/api/admin/blocked', { date: iso, reason: reason.value }), 'Date marked unavailable.')) { closeDrawer(); redraw(); } } }, 'Mark unavailable')));
}

/* ══════════ MEDIA ══════════ */
async function viewMedia(root) {
  root.replaceChildren(el('h1', { text: 'Media' }));
  const file = el('input', { type: 'file', accept: '.jpg,.jpeg,.png,.webp,.gif,.mp4,.webm,.mov,.mp3,.wav,.m4a,.ogg', multiple: '' });
  const title = el('input', { placeholder: 'Title (optional)' }); const prog = el('div', { class: 'prog', hidden: '' }, el('i'));
  const up = el('button', { class: 'btn primary', onclick: async () => {
    if (!file.files.length) return toast('Choose a file first.', true);
    up.disabled = true; prog.hidden = false;
    for (const f of file.files) {
      if (VIDEO_RE.test(f.name)) { try { await uploadVideo(f, { title: file.files.length === 1 ? title.value : '' }, p => { prog.firstChild.style.width = (p * 100) + '%'; }); } catch (e) { toast(e.message, true); } continue; }
      await new Promise(async res => { const fd = new FormData(); fd.append('title', file.files.length === 1 ? title.value : ''); fd.append('file', await shrinkImage(f)); const x = new XMLHttpRequest(); x.open('POST', '/api/admin/upload'); x.setRequestHeader('X-CSRF-Token', CSRF); x.upload.onprogress = e => { prog.firstChild.style.width = (e.loaded / e.total * 100) + '%'; }; x.onload = () => { if (x.status >= 300) toast((JSON.parse(x.responseText || '{}').error) || 'Upload failed.', true); res(); }; x.onerror = () => { toast('Upload failed. Check your connection.', true); res(); }; x.send(fd); });
    }
    up.disabled = false; prog.hidden = true; prog.firstChild.style.width = 0; file.value = ''; title.value = ''; toast('Upload finished.'); load();
  } }, 'Upload');
  const igUrl = el('input', { placeholder: 'https://www.instagram.com/reel/… or https://…/video.mp4' }); const igTitle = el('input', { placeholder: 'Title (optional)' });
  const add = el('button', { class: 'btn primary', onclick: async () => { if (await run(() => api('POST', '/api/admin/media/link', { url: igUrl.value, title: igTitle.value }), 'Instagram link added.')) { igUrl.value = igTitle.value = ''; load(); } } }, 'Add link');
  const grid = el('div', { class: 'media-grid' });
  root.append(el('div', { class: 'panel' }, el('h2', { text: 'Upload photos, videos or music previews' }), el('div', { class: 'grid2' }, file, title), prog, el('div', {}, up), el('p', { class: 'hint', text: 'Photos are shrunk automatically. Videos can be MP4, WebM or MOV up to 30 MB (short clips, 720p or 1080p MP4 work best). Music previews must be short MP3, M4A or WAV clips under 900 KB. You can select several files at once.' })),
    el('div', { class: 'panel' }, el('h2', { text: 'Or add an Instagram reel, post or video link' }), el('div', { class: 'grid2' }, igUrl, igTitle), el('div', {}, add), el('p', { class: 'hint', text: 'Instagram links use Instagram’s official embed, and the post must be public. A video link must be a direct https link to an MP4 or WebM file.' })), grid);
  async function load() {
    const { media } = await api('GET', '/api/admin/media').catch(e => (toast(e.message, true), { media: [] }));
    grid.replaceChildren(...(media.length ? media.map((m, i) => {
      const prev = el('div', { class: 'm-prev' }, m.kind === 'photo' ? el('img', { src: m.src, alt: '' }) : m.kind === 'video' ? el('video', { src: m.src + '#t=0.5', preload: 'metadata', muted: '' }) : el('span', { text: m.kind === 'audio' ? 'Music' : 'Instagram' }));
      const t = el('input', { value: m.title, 'aria-label': 'Title' }); t.addEventListener('change', () => run(() => api('PATCH', '/api/admin/media/' + m.id, { title: t.value }), 'Title saved.'));
      return el('div', { class: 'm-card' + (m.visible ? '' : ' hid') }, prev, el('div', { class: 'm-body' }, t, el('div', { class: 'actions' },
        el('button', { class: 'btn sm', 'aria-label': 'Move earlier', onclick: async () => { await run(() => api('PATCH', '/api/admin/media/' + m.id, { move: 'up' })); load(); } }, '↑'),
        el('button', { class: 'btn sm', 'aria-label': 'Move later', onclick: async () => { await run(() => api('PATCH', '/api/admin/media/' + m.id, { move: 'down' })); load(); } }, '↓'),
        el('button', { class: 'btn sm', onclick: async () => { await run(() => api('PATCH', '/api/admin/media/' + m.id, { visible: !m.visible }), m.visible ? 'Hidden from the website.' : 'Visible on the website.'); load(); } }, m.visible ? 'Hide' : 'Show'),
        el('button', { class: 'btn sm danger', onclick: async () => { if (confirm('Delete this item permanently?')) { await run(() => api('DELETE', '/api/admin/media/' + m.id), 'Deleted.'); load(); } } }, 'Delete'))));
    }) : [el('div', { class: 'empty', text: 'No media yet. Upload a file or add an Instagram reel above.' })]));
  }
  load();
}

/* ══════════ WEBSITE ══════════ */
async function viewSite(root) {
  root.replaceChildren(el('h1', { text: 'Website' }));
  const { settings: s } = await api('GET', '/api/admin/settings').catch(e => (toast(e.message, true), { settings: {} }));
  const inputs = {}; const mailState = el('p', { class: 'hint', text: 'Checking…' });
  api('GET', '/api/admin/stats').then(st => { mailState.textContent = st.mail ? 'Email sending is set up.' : 'Email sending is not set up yet. Add BREVO_API_KEY and MAIL_FROM in Vercel (see the guide), then redeploy.'; }).catch(() => { mailState.textContent = ''; });
  const field = (key, label, o = {}) => { const i = el(o.area ? 'textarea' : 'input', { placeholder: o.ph || '', ...(o.area ? { rows: o.rows || 4 } : { type: o.type || 'text' }) }); i.value = s[key] || ''; inputs[key] = i; return el('label', {}, label, i, o.hint ? el('span', { class: 'hint', text: o.hint }) : null); };
  const asset = (key, label, hint) => {
    const prev = el('span', { class: 'hint', text: s[key] ? 'Current: ' + s[key] : 'Nothing set.' }); const f = el('input', { type: 'file', accept: key === 'heroMedia' ? '.jpg,.jpeg,.png,.webp,.mp4,.webm,.mov' : '.jpg,.jpeg,.png,.webp' });
    f.addEventListener('change', async () => {
      const file0 = f.files[0]; if (!file0) return; let r;
      if (VIDEO_RE.test(file0.name)) { prev.textContent = 'Uploading video…'; r = await run(() => uploadVideo(file0, { purpose: 'asset' }, p => { prev.textContent = 'Uploading video… ' + Math.round(p * 100) + '%'; })); }
      else { const fd = new FormData(); fd.append('file', await shrinkImage(file0)); r = await run(() => api('POST', '/api/admin/upload?purpose=asset', fd, true)); }
      if (r) { inputs[key].value = r.url; prev.textContent = 'Uploaded. Press Save changes to publish.'; }
    });
    const i = el('input', { type: 'text', placeholder: 'Or paste a link' }); i.value = s[key] || ''; inputs[key] = i;
    return el('div', { class: 'panel' }, el('strong', { text: label }), f, i, prev, el('span', { class: 'hint', text: hint }));
  };
  const save = el('button', { class: 'btn primary', onclick: async () => { const body = {}; for (const k in inputs) body[k] = inputs[k].value; if (await run(() => api('PUT', '/api/admin/settings', body), 'Saved. The website is updated.')) { } } }, 'Save changes');
  root.append(
    el('div', { class: 'panel' }, el('h2', { text: 'About section' }), field('aboutTitle', 'Section title'), field('bio', 'Biography', { area: true, rows: 7, hint: 'Separate paragraphs with a blank line. Only write what is true.' }),
      el('div', { class: 'grid2' }, field('genres', 'Music genres', { ph: 'House, Afro, Hip hop', hint: 'Separate with commas. Hidden when empty.' }), field('based', 'Based in')), field('experience', 'Experience', { hint: 'Shown only when filled in.' })),
    asset('aboutPhoto', 'About photo (shown on the record)', 'Optional. A square or portrait photo works best.'),
    el('div', { class: 'panel' }, el('h2', { text: 'Homepage' }), field('heroTagline', 'Line above the name', { ph: 'Live sets for clubs, festivals and private events.' }), field('intro', 'Short introduction', { area: true, rows: 3 })),
    asset('heroMedia', 'Homepage background (video or photo)', 'Optional. Without one, the animated light rig plays. Videos up to 30 MB; a short, muted 1080p MP4 loop works best.'),
    el('div', { class: 'panel' }, el('h2', { text: 'Clubs and festivals section' }), field('clubIntro', 'Introduction', { area: true, rows: 3 })),
    el('div', { class: 'panel' }, el('h2', { text: 'Contact details' }), el('div', { class: 'grid2' }, field('email', 'Public email', { type: 'email' }), field('phone', 'Public phone', { type: 'tel' })), field('whatsapp', 'WhatsApp number', { ph: '40712345678', hint: 'Digits with country code, no plus. The WhatsApp button appears only when this is set.' })),
    el('div', { class: 'panel' }, el('h2', { text: 'Social links' }), el('div', { class: 'grid2' }, field('instagram', 'Instagram', { type: 'url' }), field('tiktok', 'TikTok', { type: 'url' }), field('youtube', 'YouTube', { type: 'url' }), field('soundcloud', 'SoundCloud', { type: 'url' }), field('spotify', 'Spotify', { type: 'url' }))),
    el('div', { class: 'panel' }, el('h2', { text: 'Emails to customers' }), el('p', { class: 'hint', text: 'Customers get an automatic email when they send a request and when you accept, reject or cancel it. The emails are sent from the address set as MAIL_FROM in Vercel, and replies go to your public email. You also get an email for every new request at your public email.' }),
      mailState, el('div', {}, el('button', { class: 'btn', onclick: async () => { const r = await run(() => api('POST', '/api/admin/test-email', {})); if (r) toast('Test email sent to ' + r.to + '.'); } }, 'Send test email to me'))),
    el('div', { class: 'panel' }, el('h2', { text: 'Booking notifications' }), field('notifyWebhook', 'Webhook URL', { type: 'url', hint: 'A Discord or Slack webhook. Every new request is posted there instantly. Telegram can be set on the server.' }),
      el('div', {}, el('button', { class: 'btn', onclick: async () => { const body = { notifyWebhook: inputs.notifyWebhook.value }; await run(() => api('PUT', '/api/admin/settings', body)); await run(() => api('POST', '/api/admin/test-notify', {}), 'Test message sent.'); } }, 'Save and send test'))),
    el('div', {}, save));
}

/* ══════════ SECURITY ══════════ */
function viewSecurity(root) {
  root.replaceChildren(el('h1', { text: 'Security' }));
  const cur = el('input', { type: 'password', autocomplete: 'current-password' }), nxt = el('input', { type: 'password', autocomplete: 'new-password' });
  root.append(el('div', { class: 'panel', style: 'max-width:480px' }, el('h2', { text: 'Change password' }), el('label', {}, 'Current password', cur), el('label', {}, 'New password', nxt, el('span', { class: 'hint', text: 'At least 10 characters.' })),
    el('div', {}, el('button', { class: 'btn primary', onclick: async () => { const r = await run(() => api('POST', '/api/admin/password', { current: cur.value, next: nxt.value }), 'Password changed.'); if (r) { if (r.csrf) CSRF = r.csrf; cur.value = nxt.value = ''; } } }, 'Change password'))));
}

/* ── boot ── */
(async () => { try { const r = await fetch('/api/auth/me', { credentials: 'same-origin' }); if (r.ok) { CSRF = (await r.json()).csrf; showApp(); } else showLogin(); } catch { showLogin(); } })();
})();
