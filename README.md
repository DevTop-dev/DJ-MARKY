# DJ MARKY – website, booking system and dashboard

Zero npm dependencies. Needs **Node 22.5 or newer** (it uses the built-in SQLite).

## Run it

```bash
cp .env.example .env        # optional, then export the variables or set them on your host
npm start                   # http://localhost:3000
```

On first start an admin account is created. Set `ADMIN_USER` and `ADMIN_PASSWORD`, or leave the password empty and a random one is printed in the console and saved to `data/FIRST_LOGIN.txt`. Log in at **/admin**, change the password under Security, then delete that file.

## Deploy

Any host that runs Node works (Render, Railway, Fly.io, a VPS). Two things matter:

1. **Mount a persistent disk** and point `DATA_DIR` at it. The database and every uploaded photo and video live there.
2. Set `TRUST_PROXY=1` and `SITE_URL=https://your-domain.com`. Serve it over HTTPS so admin cookies are marked Secure.

A `Dockerfile` is included (`docker build -t marky . && docker run -p 3000:3000 -v marky-data:/data marky`).

## What is inside

| Area | How it works |
|---|---|
| Public site | Cinematic hero, about, performance gallery with media player, event booking, club and festival inquiries, contact, mobile menu. |
| Booking | Saved in the database, never auto-confirmed. Visitors see unavailable dates in the calendar picker. |
| Double bookings | A confirmed date is closed to new requests. Accepting a second request for the same date is refused. Dates can also be blocked by hand. |
| Notifications | Paste a Discord or Slack webhook in Dashboard, Website. Telegram works through `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. |
| Dashboard | Bookings (accept, reject, cancel, notes, email/call/WhatsApp links), monthly calendar, media uploads and Instagram links, all website text and contact details, password change. |
| Security | Scrypt password hashing, HttpOnly SameSite=Strict session cookie, CSRF token on every change, login rate limit, strict CSP on the dashboard, upload type allow-list, path traversal protection. |
| Spam | Hidden honeypot field, minimum fill time, per-IP rate limits, input validation, duplicate-request detection. |
| SEO | Server-rendered title, description, Open Graph and JSON-LD, `sitemap.xml`, `robots.txt`. |

## Instagram

Instagram does not allow automated reading of profiles, so nothing is scraped and no password is ever requested. In Dashboard, Media, paste the link of any public reel or post. It appears in the gallery through Instagram's official embed. Photos and videos can also be uploaded directly.

## Before launch

- Open Dashboard, Website and replace the neutral placeholder text with DJ MARKY's real biography, genres, email, phone and WhatsApp number. Empty fields stay hidden on the site.
- Upload a hero video or photo. Without one the animated light rig plays.
- Add a notification webhook and press "Save and send test".
- Email delivery is not built in. Notifications go through the webhook or Telegram, and every request is always visible in the dashboard.
