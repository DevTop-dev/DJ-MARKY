(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (v !== false && v != null) n.setAttribute(k, v); }
  kids.flat().forEach(c => n.append(c));
  return n;
};
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const pageStart = Date.now();
let SITE = null;

/* ───────── loader ───────── */
function runLoader(done) {
  if (!$('#loader')) { document.body.classList.add('ready'); done && done(); return; }
  const num = $('#loaderNum'); let n = 0; const t0 = performance.now(); const total = reduced ? 200 : 1500;
  (function tick(t) {
    const p = Math.min(1, (t - t0) / total); n = Math.round(p * p * (3 - 2 * p) * 100); num.textContent = n;
    if (p < 1) requestAnimationFrame(tick); else finish();
  })(t0);
  function finish() {
    $('#loader').classList.add('done'); document.body.classList.remove('is-loading');
    setTimeout(() => document.body.classList.add('ready'), reduced ? 0 : 350); done && done();
    setTimeout(() => $('#loader').remove(), 1600);
  }
}

/* ───────── nav ───────── */
function initNav() {
  const nav = $('#nav'), burger = $('#burger'), menu = $('#menu'), sticky = $('#stickyBook'), hasHero = !!$('#hero');
  const onScroll = () => {
    nav.classList.toggle('solid', !hasHero || scrollY > 40);
    if (sticky) { const cta = $('#book-cta'); const r = cta && cta.getBoundingClientRect(); const inCta = r && r.top < innerHeight * .7 && r.bottom > innerHeight * .2; sticky.classList.toggle('show', scrollY > innerHeight * .6 && !inCta); }
  };
  addEventListener('scroll', onScroll, { passive: true }); onScroll();
  const setMenu = open => {
    menu.classList.toggle('open', open); burger.setAttribute('aria-expanded', open); menu.setAttribute('aria-hidden', !open);
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); document.body.classList.toggle('menu-open', open);
  };
  burger.addEventListener('click', () => setMenu(!menu.classList.contains('open')));
  $$('a', menu).forEach(a => a.addEventListener('click', () => setMenu(false)));
  addEventListener('keydown', e => { if (e.key === 'Escape') { setMenu(false); closeLightbox(); } });
}

/* ───────── hero light rig (canvas) ───────── */
function initRig() {
  const c = $('#rig'); if (!c) return; const ctx = c.getContext('2d'); let w, h, dpr, mx = 0, my = 0, raf, visible = true;
  const beams = Array.from({ length: 7 }, (_, i) => ({ x: (i + .5) / 7, sp: .25 + (i % 3) * .11, ph: i * 1.7, wd: .05 + (i % 4) * .012, a: .16 + (i % 3) * .05 }));
  const dust = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), r: Math.random() * 1.4 + .3, s: Math.random() * .0004 + .00008 }));
  const size = () => { dpr = Math.min(devicePixelRatio || 1, 2); w = c.clientWidth; h = c.clientHeight; c.width = w * dpr; c.height = h * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size(); addEventListener('resize', size);
  addEventListener('pointermove', e => { mx = (e.clientX / innerWidth - .5); my = (e.clientY / innerHeight - .5); }, { passive: true });
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !reduced) loop(performance.now()); }).observe(c);
  function draw(t) {
    ctx.clearRect(0, 0, w, h); ctx.globalCompositeOperation = 'lighter';
    for (const b of beams) {
      const sw = Math.sin(t * .001 * b.sp + b.ph), sw2 = Math.sin(t * .0007 * b.sp + b.ph * 2);
      const ox = b.x * w + mx * 60 * (b.x - .5) * 2, oy = -20;
      const tx = ox + sw * w * .42 + mx * 80, ty = h * (.95 + sw2 * .08);
      const ang = Math.atan2(ty - oy, tx - ox), len = Math.hypot(tx - ox, ty - oy), spread = b.wd * (1 + .3 * sw2);
      const g = ctx.createLinearGradient(ox, oy, tx, ty);
      const pulse = .75 + .25 * Math.sin(t * .0021 + b.ph * 3);
      g.addColorStop(0, `rgba(235,240,255,${b.a * pulse})`); g.addColorStop(.6, `rgba(200,210,235,${b.a * .35 * pulse})`); g.addColorStop(1, 'rgba(200,210,235,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(ang - spread) * len * 1.25, oy + Math.sin(ang - spread) * len * 1.25);
      ctx.lineTo(ox + Math.cos(ang + spread) * len * 1.25, oy + Math.sin(ang + spread) * len * 1.25); ctx.closePath(); ctx.fill();
      ctx.fillStyle = `rgba(255,255,255,${.5 * pulse})`; ctx.beginPath(); ctx.arc(ox, 6, 3, 0, 7); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    for (const d of dust) { d.y -= d.s * 16; if (d.y < -.02) { d.y = 1.02; d.x = Math.random(); } ctx.fillStyle = `rgba(255,255,255,${.12 + d.r * .1})`; ctx.fillRect(d.x * w + mx * 20 * d.r, d.y * h, d.r, d.r); }
    const fl = ctx.createRadialGradient(w / 2, h * 1.05, 0, w / 2, h * 1.05, h * .7); fl.addColorStop(0, 'rgba(255,255,255,.12)'); fl.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = fl; ctx.fillRect(0, 0, w, h);
  }
  function loop(t) { if (!visible) return; draw(t); raf = requestAnimationFrame(loop); }
  if (reduced) draw(4000); else loop(performance.now());
}

/* ───────── fit the giant headline to its container with whichever font is active ───────── */
function fitHero() {
  const title = $('.hero-title'); if (!title) return; const line = $('.line-marky', title), dj = $('.line-dj', title); if (!line) return;
  const avail = $('.hero-content').clientWidth;
  line.style.fontSize = '100px'; const bs = $$('b', line); const natural = bs[bs.length - 1].getBoundingClientRect().right - bs[0].getBoundingClientRect().left;
  if (!natural) return;
  const maxH = innerHeight * (innerWidth < 700 ? .3 : .46);
  const fs = Math.max(60, Math.min(100 * avail / natural, maxH));
  line.style.fontSize = fs + 'px'; dj.style.fontSize = Math.max(34, fs * .36) + 'px';
}
addEventListener('resize', () => requestAnimationFrame(fitHero));
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitHero);

/* ───────── 3D deck tilt ───────── */
function initDeck() {
  const deck = $('#deck'), plate = $('.deck-plate'); if (!deck || reduced || !matchMedia('(hover:hover)').matches) return;
  deck.addEventListener('pointermove', e => { const r = deck.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5; plate.style.setProperty('--ry', (x * 22) + 'deg'); plate.style.setProperty('--rx', (14 - y * 22) + 'deg'); });
  deck.addEventListener('pointerleave', () => { plate.style.removeProperty('--ry'); plate.style.removeProperty('--rx'); });
}
function initReveal() {
  const els = $$('.reveal'); if (reduced || !('IntersectionObserver' in window)) return els.forEach(e => e.classList.add('in'));
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12 });
  els.forEach(e => io.observe(e));
}

/* ───────── content ───────── */
const IG_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.3" cy="6.7" r="1.1" fill="currentColor" stroke="none"/></svg>';
const SOCIAL_LABELS = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', soundcloud: 'SoundCloud', spotify: 'Spotify' };
const safeUrl = u => /^https?:\/\//i.test(u) ? u : '';

function renderContent(s) {
  const Q = sel => $(sel) || document.createElement('div'); // pages only contain some of the sections
  document.title = document.title || s.brand;
  Q('#heroKicker').textContent = s.heroTagline; Q('#heroIntro').textContent = s.intro; if (s.aboutTitle) Q('#aboutTitle').textContent = s.aboutTitle;
  const hv = Q('#heroVideo'), hi = Q('#heroImage');
  if (s.heroMedia) {
    if (s.heroMediaType === 'video' || /\.(mp4|webm|mov)(\?|$)/i.test(s.heroMedia)) { hv.src = s.heroMedia; hv.hidden = false; hv.play().catch(() => { }); } else { hi.src = s.heroMedia; hi.hidden = false; }
  }
  if (s.aboutPhoto) { const p = Q('#aboutPhoto'); p.src = s.aboutPhoto; p.hidden = false; Q('.vinyl').style.opacity = .0; Q('.vinyl').style.animation = 'none'; }
  const bio = Q('#bio'); bio.replaceChildren(...s.bio.split(/\n{2,}/).map(t => el('p', { text: t.trim() })).filter(p => p.textContent));
  const facts = Q('#facts'); facts.replaceChildren();
  [['Based in', s.based], ['Experience', s.experience]].forEach(([k, v]) => v && facts.append(el('div', {}, el('dt', { text: k }), el('dd', { text: v }))));
  facts.hidden = !facts.children.length;
  const g = Q('#genres'); g.replaceChildren(...s.genres.split(',').map(x => x.trim()).filter(Boolean).map(x => el('span', { class: 'chip', text: x }))); g.hidden = !g.children.length;
  const soc = Q('#socials'); soc.replaceChildren();
  Object.keys(SOCIAL_LABELS).forEach(k => {
    if (!safeUrl(s[k])) return; const a = el('a', { class: 'social', href: s[k], target: '_blank', rel: 'noopener' });
    if (k === 'instagram') { a.innerHTML = IG_ICON; a.append('Follow DJ MARKY'); } else a.textContent = SOCIAL_LABELS[k]; soc.append(a);
  });
  $$('[data-social]').forEach(a => { const u = safeUrl(s[a.dataset.social]); if (u) a.href = u; else a.hidden = true; });
  Q('#clubIntro').textContent = s.clubIntro;
  Q('#copy').textContent = `© ${new Date().getFullYear()} ${s.brand}`;
  // contact
  const cg = Q('#contactGrid'); cg.replaceChildren();
  const card = (cls, tag, attrs, label, value) => cg.append(el(tag, { class: 'c-card ' + cls, ...attrs }, el('small', { text: label }), el('strong', { text: value })));
  card('', 'a', { href: '#booking' }, 'Booking inquiries', 'Request a date');
  if (s.email) card('', 'a', { href: 'mailto:' + s.email }, 'Email', s.email);
  if (s.phone) card('', 'a', { href: 'tel:' + s.phone.replace(/[^\d+]/g, '') }, 'Phone', s.phone);
  if (safeUrl(s.instagram)) card('', 'a', { href: s.instagram, target: '_blank', rel: 'noopener' }, 'Instagram', '@' + (s.instagram.split('/').filter(Boolean).pop() || ''));
  const wa = (s.whatsapp || '').replace(/\D/g, '');
  if (wa) card('wa', 'a', { href: 'https://wa.me/' + wa + '?text=' + encodeURIComponent('Hi DJ MARKY, I would like to ask about booking you.'), target: '_blank', rel: 'noopener' }, 'WhatsApp', 'Message on WhatsApp');
}

/* ───────── gallery ───────── */
const ICONS = {
  play: '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  note: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
  ig: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4.2"/></svg>'
};
const KIND_LABEL = { photo: 'Photo', video: 'Video', audio: 'Music', instagram: 'Reel' };
let filter = 'all';
function renderGallery() {
  const items = SITE.media; const grid = $('#grid'); grid.replaceChildren();
  const shown = items.filter(m => filter === 'all' || m.kind === filter);
  shown.forEach(m => {
    const t = el('button', { class: 'tile is-' + (m.kind === 'instagram' ? 'ig' : m.kind), type: 'button', 'aria-label': (m.title || KIND_LABEL[m.kind]) + ' – open' });
    if (m.kind === 'photo') t.append(el('img', { src: m.src, alt: m.title || 'DJ MARKY photo', loading: 'lazy', decoding: 'async' }));
    if (m.kind === 'video') { const v = el('video', { src: m.src + '#t=0.5', preload: 'metadata', muted: '', playsinline: '' }); t.append(v, el('span', { class: 'tile-play', html: '' })); t.lastChild.innerHTML = ICONS.play; }
    if (m.kind === 'audio') { t.append(el('span', { class: 'big-ic' })); t.firstChild.innerHTML = ICONS.note; }
    if (m.kind === 'instagram') { t.append(el('span', { class: 'big-ic' })); t.firstChild.innerHTML = ICONS.ig; }
    t.append(el('span', { class: 'tile-meta' }, el('span', { class: 'tile-title', text: m.title || KIND_LABEL[m.kind] }), el('span', { class: 'tile-kind', text: KIND_LABEL[m.kind] })));
    t.addEventListener('click', () => m.kind === 'audio' ? playTrack(m) : openLightbox(m));
    if (!reduced && matchMedia('(hover:hover)').matches) {
      t.addEventListener('pointermove', e => { const r = t.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5; t.style.transform = `perspective(900px) rotateY(${x * 8}deg) rotateX(${-y * 8}deg) translateY(-4px)`; });
      t.addEventListener('pointerleave', () => t.style.transform = '');
    }
    grid.append(t);
  });
  $('#gridEmpty').hidden = shown.length > 0;
  const audio = items.filter(m => m.kind === 'audio'); $('#player').hidden = !audio.length || (filter !== 'all' && filter !== 'audio');
  const list = $('#plList'); list.replaceChildren(...audio.map(m => { const b = el('button', { class: 'pl-item' + (m.id === currentTrack ? ' on' : ''), type: 'button', text: m.title || 'Track' }); b.onclick = () => playTrack(m); return b; }));
  $$('.tab').forEach(b => b.classList.toggle('is-on', b.dataset.f === filter));
}
$('#tabs')?.addEventListener('click', e => { const b = e.target.closest('.tab'); if (b) { filter = b.dataset.f; renderGallery(); } });

/* audio player */
let currentTrack = null; const audio = $('#audio'), pl = $('#player'), seek = $('#plSeek');
const fmt = s => isFinite(s) ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';
function playTrack(m) {
  if (currentTrack === m.id) { audio.paused ? audio.play() : audio.pause(); return; }
  currentTrack = m.id; audio.src = m.src; $('#plTitle').textContent = m.title || 'Music preview'; audio.play().catch(() => { }); $('#player').hidden = false;
  $$('.pl-item').forEach(b => b.classList.toggle('on', b.textContent === (m.title || 'Track')));
}
$('#plBtn')?.addEventListener('click', () => { if (!audio.src) { const a = SITE.media.find(m => m.kind === 'audio'); a && playTrack(a); } else audio.paused ? audio.play() : audio.pause(); });
audio?.addEventListener('play', () => pl.classList.add('playing')); audio?.addEventListener('pause', () => pl.classList.remove('playing'));
audio?.addEventListener('loadedmetadata', () => $('#plDur').textContent = fmt(audio.duration));
audio?.addEventListener('timeupdate', () => { $('#plCur').textContent = fmt(audio.currentTime); const p = audio.duration ? audio.currentTime / audio.duration * 1000 : 0; seek.value = p; seek.style.setProperty('--p', p / 10 + '%'); });
audio?.addEventListener('ended', () => { const list = SITE.media.filter(m => m.kind === 'audio'); const i = list.findIndex(m => m.id === currentTrack); if (list[i + 1]) { currentTrack = null; playTrack(list[i + 1]); } });
seek?.addEventListener('input', () => { if (audio.duration) audio.currentTime = seek.value / 1000 * audio.duration; });

/* lightbox */
let igLoaded = false;
function openLightbox(m) {
  const body = $('#lbBody'); body.replaceChildren();
  if (m.kind === 'photo') body.append(el('img', { src: m.src, alt: m.title || '' }));
  else if (m.kind === 'video') { const v = el('video', { src: m.src, controls: '', autoplay: '', playsinline: '' }); body.append(v); }
  else if (m.kind === 'instagram') {
    const wrap = el('div', { class: 'ig-wrap' }); const bq = el('blockquote', { class: 'instagram-media', 'data-instgrm-permalink': m.url, 'data-instgrm-version': '14', style: 'width:100%;margin:0;min-width:280px;background:#fff;border:0' }, el('a', { href: m.url, target: '_blank', rel: 'noopener', text: 'Watch on Instagram' }));
    wrap.append(bq); body.append(wrap);
    if (window.instgrm) window.instgrm.Embeds.process(); else if (!igLoaded) { igLoaded = true; const s = el('script', { src: 'https://www.instagram.com/embed.js', async: '' }); document.body.append(s); } else setTimeout(() => window.instgrm && window.instgrm.Embeds.process(), 800);
  }
  $('#lightbox').hidden = false; document.body.classList.add('lb-open'); $('#lbClose').focus();
}
function closeLightbox() { const lb = $('#lightbox'); if (!lb || lb.hidden) return; lb.hidden = true; $('#lbBody').replaceChildren(); document.body.classList.remove('lb-open'); }
$('#lbClose')?.addEventListener('click', closeLightbox); $('#lightbox')?.addEventListener('click', e => { if (e.target.id === 'lightbox' || e.target.id === 'lbBody') closeLightbox(); });

/* ───────── date picker ───────── */
const cal = $('#cal'); let calBtn = null, calMonth, unavailable = new Set(), availLoaded = 0;
const pad = n => String(n).padStart(2, '0'); const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
async function loadAvailability() {
  if (Date.now() - availLoaded < 30000) return; availLoaded = Date.now();
  try { const r = await fetch('/api/availability'); const j = await r.json(); unavailable = new Set(j.unavailable || []); } catch { }
}
function drawCal() {
  const [y, m] = calMonth; const first = new Date(y, m, 1); const startOffset = (first.getDay() + 6) % 7; const days = new Date(y, m + 1, 0).getDate();
  const now = new Date(); const todayIso = iso(now.getFullYear(), now.getMonth(), now.getDate()); const sel = calBtn.nextElementSibling.value;
  $('#calTitle').textContent = first.toLocaleString('en', { month: 'long', year: 'numeric' });
  const box = $('#calDays'); box.replaceChildren(...Array.from({ length: startOffset }, () => el('span')));
  for (let d = 1; d <= days; d++) {
    const v = iso(y, m, d); const past = v < todayIso, off = unavailable.has(v);
    const b = el('button', { type: 'button', text: d, class: [v === sel ? 'sel' : '', off ? 'off' : '', v === todayIso ? 'today' : ''].join(' '), 'aria-label': v + (off ? ' not available' : '') });
    b.disabled = past || off; b.onclick = () => pickDate(v); box.append(b);
  }
}
function pickDate(v) {
  const hidden = calBtn.nextElementSibling; hidden.value = v; calBtn.textContent = new Date(v + 'T12:00:00').toLocaleDateString('en', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }); calBtn.classList.add('has');
  clearErr(calBtn.closest('form'), 'event_date'); closeCal(); calBtn.focus();
}
function closeCal() { if (cal) cal.hidden = true; }
async function openCal(btn) {
  calBtn = btn; await loadAvailability(); const cur = btn.nextElementSibling.value ? new Date(btn.nextElementSibling.value + 'T12:00:00') : new Date(); calMonth = [cur.getFullYear(), cur.getMonth()];
  cal.hidden = false; drawCal(); const r = btn.getBoundingClientRect(); const left = Math.min(r.left + scrollX, scrollX + innerWidth - cal.offsetWidth - 16);
  cal.style.left = Math.max(scrollX + 16, left) + 'px'; cal.style.top = (r.bottom + scrollY + 8) + 'px';
}
if (cal) $('#calPrev').onclick = () => { const [y, m] = calMonth; calMonth = m === 0 ? [y - 1, 11] : [y, m - 1]; drawCal(); };
if (cal) $('#calNext').onclick = () => { const [y, m] = calMonth; calMonth = m === 11 ? [y + 1, 0] : [y, m + 1]; drawCal(); };
document.addEventListener('click', e => { if (!cal || cal.hidden) return; if (!cal.contains(e.target) && !e.target.closest('.datebtn')) closeCal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCal(); });
if (cal) document.body.append(cal);
$$('.datebtn').forEach(b => b.addEventListener('click', () => cal.hidden || calBtn !== b ? openCal(b) : closeCal()));

/* ───────── forms ───────── */
function clearErr(form, name) { const e = $(`.err[data-for="${name}"]`, form); if (e) e.textContent = ''; const f = $(`[name="${name}"]`, form); f && f.closest('.field')?.classList.remove('bad'); }
function showErrors(form, fields) {
  let first = null;
  Object.entries(fields || {}).forEach(([k, msg]) => { const e = $(`.err[data-for="${k}"]`, form); if (e) e.textContent = msg; const inp = $(`[name="${k}"]`, form); const fld = inp?.closest('.field'); fld?.classList.add('bad'); first = first || (k === 'event_date' ? $('.datebtn', form) : inp) || e; });
  first && first.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' }); if (first && first.focus) first.focus({ preventScroll: true });
}
function initForms() {
  const et = $('#eventTypes');
  if (et) SITE.eventTypes.forEach((t, i) => et.append(el('label', { class: 'type' }, el('input', { type: 'radio', name: 'event_type', value: t, required: false }), el('span', { text: t }))));
  const ct = $('#clubType'); if (ct) ct.append(el('option', { value: '', text: 'Choose a booking type' }), ...SITE.clubTypes.map(t => el('option', { value: t, text: t })));
  $$('form.form').forEach(form => {
    form.addEventListener('input', e => { if (e.target.name) clearErr(form, e.target.name); $('.form-error', form).hidden = true; });
    form.addEventListener('submit', async e => {
      e.preventDefault(); const kind = form.dataset.kind; const btn = $('button[type=submit]', form); const errBox = $('.form-error', form);
      const data = Object.fromEntries(new FormData(form).entries()); data.kind = kind; data.ts = pageStart;
      $$('.err', form).forEach(x => x.textContent = ''); $$('.bad', form).forEach(x => x.classList.remove('bad')); errBox.hidden = true;
      const label = btn.firstElementChild.textContent; btn.disabled = true; btn.firstElementChild.replaceWith(el('i', { class: 'spin' }));
      try {
        const r = await fetch('/api/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) {
          const done = $(kind === 'club' ? '#clubDone' : '#eventDone'); $$('[data-fill=email]', done).forEach(x => x.textContent = data.email); $$('[data-fill=ref]', done).forEach(x => x.textContent = j.reference);
          form.hidden = true; done.hidden = false; done.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' }); done.focus({ preventScroll: true });
          if (j.reference) { availLoaded = 0; }
        } else { if (j.fields) showErrors(form, j.fields); errBox.textContent = j.error || 'Could not send the request. Try again.'; errBox.hidden = false; }
      } catch { errBox.textContent = 'No connection. Check your internet and try again.'; errBox.hidden = false; }
      finally { btn.disabled = false; const sp = $('.spin', btn); sp && sp.replaceWith(el('span', { text: label })); }
    });
  });
  $$('[data-again]').forEach(b => b.addEventListener('click', () => {
    const form = $('#' + b.dataset.again); form.reset(); $$('.datebtn', form).forEach(d => { d.textContent = 'Choose a date'; d.classList.remove('has'); }); form.hidden = false; b.closest('.confirm').hidden = true; $('input,select', form)?.focus();
  }));
}

/* ───────── boot ───────── */
async function boot() {
  initNav(); initRig(); fitHero();
  const load = fetch('/api/site').then(r => r.json()).catch(() => null);
  runLoader();
  SITE = await load;
  if (!SITE) { SITE = { settings: { brand: 'DJ MARKY', heroTagline: '', intro: '', bio: '', genres: '', experience: '', based: '', instagram: 'https://www.instagram.com/_vvs.mark_/', clubIntro: '' }, media: [], eventTypes: ['Other event'], clubTypes: ['Event organizer'] }; }
  renderContent(SITE.settings); if ($('#grid')) renderGallery(); initForms(); initDeck();
  $$('.about-copy > *, .perf-head, .booking-intro > *, .clubs-copy > *, .contact-title, .c-card').forEach(e => e.classList.add('reveal'));
  initReveal();
}
boot();
})();
