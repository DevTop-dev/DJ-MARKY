'use strict';
/** Plain Node entry point (local development, VPS, Render, Railway, Docker). On Vercel the same code runs from api/index.js. */
const http = require('node:http');
const { handler } = require('./lib/app');
const PORT = Number(process.env.PORT) || 3000;
const server = http.createServer((req, res) => handler(req, res, { serveStatic: true }));
server.requestTimeout = 60e3; server.headersTimeout = 30e3;
server.listen(PORT, () => console.log(`DJ MARKY site running on http://localhost:${PORT}  (admin: /admin)`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
