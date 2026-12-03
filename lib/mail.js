'use strict';
/* Transactional email through an HTTPS API (no dependencies).
   Google Apps Script (free, sends from the owner's Gmail), Brevo (free 300 mails/day, needs only a verified sender address) or Resend (free 100/day, needs a verified domain).
   Env: BREVO_API_KEY or RESEND_API_KEY, plus MAIL_FROM (the sender address) and optionally MAIL_FROM_NAME. */
const clean = v => String(v || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function provider() {
  const gurl = clean(process.env.GOOGLE_MAIL_URL), gsecret = clean(process.env.GOOGLE_MAIL_SECRET);
  if (/^https:\/\/script\.google(usercontent)?\.com\//.test(gurl) && gsecret) return { name: 'google', url: gurl, secret: gsecret };
  const from = clean(process.env.MAIL_FROM); if (!EMAIL_RE.test(from)) return null;
  if (clean(process.env.BREVO_API_KEY)) return { name: 'brevo', key: clean(process.env.BREVO_API_KEY), from };
  if (clean(process.env.RESEND_API_KEY)) return { name: 'resend', key: clean(process.env.RESEND_API_KEY), from };
  return null;
}
const configured = () => !!provider();

async function sendMail({ to, subject, text, html, replyTo, fromName }) {
  const p = provider(); if (!p) return { sent: false, reason: 'not-configured' };
  if (!EMAIL_RE.test(String(to || ''))) return { sent: false, reason: 'bad-recipient' };
  const name = clean(process.env.MAIL_FROM_NAME) || fromName || 'DJ MARKY'; const reply = EMAIL_RE.test(String(replyTo || '')) ? replyTo : '';
  let r;
  if (p.name === 'google') { // a small Google Apps Script web app that sends through the owner's Gmail (see google-apps-script/Code.gs)
    r = await fetch(p.url, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ secret: p.secret, to, subject, text, html, name, replyTo: reply }), signal: AbortSignal.timeout(12000) });
    const out = await r.json().catch(() => null); if (!r.ok || !out || !out.ok) throw new Error(`google ${r.status}: ${String(out && out.error || 'bad response from the Apps Script (check the deployment access is Anyone)').slice(0, 200)}`);
    return { sent: true };
  }
  if (p.name === 'brevo') {
    r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': p.key, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: { name, email: p.from }, to: [{ email: to }], subject, textContent: text, htmlContent: html, ...(reply ? { replyTo: { email: reply } } : {}) }), signal: AbortSignal.timeout(9000) });
  } else {
    r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + p.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `${name.replace(/[<>"]/g, '')} <${p.from}>`, to: [to], subject, text, html, ...(reply ? { reply_to: reply } : {}) }), signal: AbortSignal.timeout(9000) });
  }
  if (!r.ok) { const body = (await r.text().catch(() => '')).slice(0, 300); throw new Error(`${p.name} ${r.status}: ${body}`); }
  return { sent: true };
}

/* ───────── message templates ───────── */
const when = d => { try { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }); } catch { return d; } };
function layout(brand, title, paragraphs, b, ref) {
  const rows = [['Reference', ref], ['Date', when(b.event_date)], ['Event', b.event_type], ['Location', [b.venue, b.location].filter(Boolean).join(', ')]].filter(r => r[1]);
  const html = `<!doctype html><html><body style="margin:0;background:#0b0b0c;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#e9e9ea">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#141416;border:1px solid #2a2a2e;border-radius:16px">
<tr><td style="padding:28px 32px 8px;font-size:13px;letter-spacing:.18em;font-weight:700;color:#ffffff">${esc(brand)}</td></tr>
<tr><td style="padding:8px 32px 0;font-size:24px;font-weight:700;color:#ffffff;line-height:1.25">${esc(title)}</td></tr>
<tr><td style="padding:16px 32px 0;font-size:15px;line-height:1.6;color:#cfcfd3">${paragraphs.map(p => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('')}</td></tr>
<tr><td style="padding:6px 32px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #2a2a2e">${rows.map(([k, v]) => `<tr><td style="padding:10px 0;font-size:13px;color:#8d8d94;width:110px;border-bottom:1px solid #2a2a2e">${esc(k)}</td><td style="padding:10px 0;font-size:14px;color:#ffffff;border-bottom:1px solid #2a2a2e">${esc(v)}</td></tr>`).join('')}</table></td></tr>
</table></td></tr></table></body></html>`;
  const text = `${title}\n\n${paragraphs.join('\n\n')}\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${brand}`;
  return { html, text };
}
/** kind: received | confirmed | rejected | cancelled | reopened. note: optional personal message from the DJ. */
function customerMail(kind, b, ref, s, note) {
  const brand = s.brand || 'DJ MARKY'; const first = String(b.name || '').split(/\s+/)[0] || 'there';
  const contact = [s.email && `Email: ${s.email}`, s.phone && `Phone: ${s.phone}`].filter(Boolean).join('\n');
  const extra = note ? [`A message from ${brand}:\n${note}`] : [];
  const T = {
    received: { subject: `We got your request – ${ref}`, title: 'Thank you, your request was sent', p: [`Hi ${first},`, `Thank you for your interest in ${brand}. Your booking request has been received.`, `It is not confirmed yet. Every request is reviewed personally, and you will get another email as soon as there is a decision. The date stays open for others until then.`, `Please keep your reference (${ref}) in case you want to get in touch.`] },
    confirmed: { subject: `Your booking is confirmed – ${ref}`, title: 'Your booking is confirmed', p: [`Hi ${first},`, `Good news: ${brand} confirmed your booking for ${when(b.event_date)}. The date is now reserved for you.`, ...extra, `We will be in touch about the details.${contact ? '\n' + contact : ''}`] },
    rejected: { subject: `About your request – ${ref}`, title: 'Your request could not be accepted', p: [`Hi ${first},`, `Thank you for thinking of ${brand}. Unfortunately the request for ${when(b.event_date)} cannot be accepted this time.`, ...extra, `You are welcome to send a request for another date.`] },
    cancelled: { subject: `Your booking was cancelled – ${ref}`, title: 'Your booking was cancelled', p: [`Hi ${first},`, `The booking for ${when(b.event_date)} has been cancelled and the date is open again.`, ...extra, `If this is a surprise, please get in touch.${contact ? '\n' + contact : ''}`] }
  }[kind];
  if (!T) return null; return { subject: T.subject, ...layout(brand, T.title, T.p, b, ref) };
}
function ownerMail(b, ref, s, adminUrl) {
  const brand = s.brand || 'DJ MARKY';
  const p = [`${b.name} (${b.email}${b.phone ? ', ' + b.phone : ''}) sent a ${b.kind === 'club' ? 'club / festival inquiry' : 'booking request'}.`, b.guests ? `Guests: ${b.guests}` : '', b.notes ? `Notes: ${b.notes}` : '', adminUrl ? `Review it in the dashboard: ${adminUrl}` : ''].filter(Boolean);
  return { subject: `New ${b.kind === 'club' ? 'club inquiry' : 'booking request'} ${ref} – ${b.event_date}`, ...layout(brand, 'New request', p, b, ref) };
}
module.exports = { sendMail, configured, customerMail, ownerMail, EMAIL_RE };
