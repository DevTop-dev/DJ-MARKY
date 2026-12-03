# DJ MARKY – website, booking system and dashboard

No npm dependencies. Node 22 or newer. Data is stored in **Firestore** (free Spark plan is enough) or, for local development, in a JSON file.

## Deploy on Vercel (what this repo is set up for)

1. Create a Firebase project (Spark plan), enable **Firestore** (production mode, so the client rules deny everything; the server uses a service account and never exposes the database to browsers).
2. In Vercel, project **Settings, Environment Variables**, add:

| Name | Value |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | the full service-account JSON file contents |
| `ADMIN_USER` | dashboard username |
| `ADMIN_PASSWORD` | dashboard password (10+ characters; can be changed later in the dashboard) |
| `SESSION_SECRET` | any random text, 32+ characters |
| `SITE_URL` | optional, e.g. `https://your-domain.com`, used for SEO links |
| `NOTIFY_WEBHOOK_URL` | optional Discord or Slack webhook (also editable in the dashboard) |

3. Push to `main`. Vercel deploys automatically. The dashboard is at `/admin`.

## Run locally

```bash
ADMIN_PASSWORD=choose-a-password npm start   # http://localhost:3000, data in ./data/store.json
npm test                                      # 119 end-to-end checks against a fake Firestore and the file store
```

Without `ADMIN_PASSWORD` a random password is printed once on first start. Set `FIREBASE_SERVICE_ACCOUNT` to use Firestore locally too.

## What is inside

| Area | How it works |
|---|---|
| Public site | Cinematic hero, about, performance gallery with media player, event booking, club and festival inquiries, contact, mobile menu. |
| Booking | Saved in Firestore, never auto-confirmed. Visitors see unavailable dates in the calendar picker. |
| Double bookings | Each confirmed or blocked date is an atomic lock document in Firestore, so two requests can never both be confirmed for the same date. |
| Notifications | Discord or Slack webhook in Dashboard, Website. Telegram through `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. |
| Dashboard | Bookings (accept, reject, cancel, notes, email/call/WhatsApp), monthly calendar, media, all website text and contact details, password change. |
| Security | Scrypt password hashing, signed HttpOnly SameSite=Strict session cookie, CSRF token on every change, login rate limit, strict CSP on the dashboard, upload allow-list. |
| Spam | Hidden honeypot field, minimum fill time, per-IP rate limits (per server instance on Vercel), validation, duplicate detection. |
| SEO | Server-rendered title, description, Open Graph and JSON-LD, `sitemap.xml`, `robots.txt`. |

## Media

- **Photos** are shrunk in the browser to under 900 KB and stored in Firestore. **Music previews** must be short clips under 900 KB (about 45 seconds of MP3).
- **Videos** are not uploaded. Add an Instagram reel or a direct `https` link to an MP4 or WebM instead. (Firestore documents are limited to 1 MiB; large video upload would need object storage such as Vercel Blob or Firebase Storage on the paid Blaze plan.)
- Instagram does not allow automated reading of profiles, so nothing is scraped and no password is ever requested. Paste the link of a public reel or post and it is shown through Instagram's official embed.

## Before launch

- Dashboard, Website: replace the neutral placeholder text with DJ MARKY's real biography, genres, email, phone and WhatsApp. Empty fields stay hidden.
- Add a notification webhook and press "Save and send test". Email delivery is not built in.

## Other hosts

`server.js` runs the same code on any Node host with a persistent disk (set `DATA_DIR`), or use the included `Dockerfile`.


## Pages
- `/` home, `/book` private-event booking, `/clubs` club and festival inquiries, `/admin` dashboard (not linked anywhere on the site, open it by typing the address).

## Media uploads
- Photos (auto-shrunk) and short audio previews up to 900 KB are stored in Firestore.
- Videos (MP4, WebM, MOV) up to 30 MB are uploaded in 720 KB pieces and served with HTTP range requests. Keep clips short and compressed; Firestore's free tier has daily read limits.
- The About section (title, biography, photo) is edited in Dashboard, Website.

## Emails
Easiest: deploy google-apps-script/Code.gs as a web app and set `GOOGLE_MAIL_URL` and `GOOGLE_MAIL_SECRET` (sends from your Gmail). Otherwise set `BREVO_API_KEY` (or `RESEND_API_KEY`) and `MAIL_FROM` (a sender address verified at the provider). Customers then get an email when they send a request and when it is accepted, rejected or cancelled; the owner gets one per new request at the public email. Without these variables the site works as before and no emails are sent.
