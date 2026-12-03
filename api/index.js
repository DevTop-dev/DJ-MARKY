'use strict';
// Vercel serverless function – every dynamic URL is rewritten here (see vercel.json).
const { handler } = require('../lib/app');
module.exports = (req, res) => handler(req, res);
