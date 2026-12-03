// DJ MARKY – email sender. Paste this into script.google.com, set SECRET, then Deploy > New deployment > Web app
// (Execute as: Me, Who has access: Anyone). Copy the Web app URL into Vercel as GOOGLE_MAIL_URL.
const SECRET = 'CHANGE-THIS-TO-A-LONG-RANDOM-TEXT'; // the same text goes into Vercel as GOOGLE_MAIL_SECRET

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (String(d.secret || '').trim() !== SECRET.trim()) return out({ ok: false, error: 'bad secret' });
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(d.to || '')) return out({ ok: false, error: 'bad recipient' });
    const opts = { to: d.to, subject: String(d.subject || '').slice(0, 200), body: d.text || '', htmlBody: d.html || undefined, name: d.name || 'DJ MARKY' };
    if (d.replyTo) opts.replyTo = d.replyTo;
    MailApp.sendEmail(opts);
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
