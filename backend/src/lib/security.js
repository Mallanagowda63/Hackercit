'use strict';
// Small security helpers shared by the routes: the login-token secret and request rate limits.
const crypto = require('crypto');

// The secret that signs login tokens. It must come from JWT_SECRET in backend/.env. Without it a
// random secret is used, so nobody can forge tokens with a guessable default (everyone is just
// logged out when the server restarts).
let jwtSecret = null;
function getJwtSecret() {
  if (jwtSecret) return jwtSecret;
  const configured = String(process.env.JWT_SECRET || '').trim();
  if (configured && configured !== 'devsecret' && configured !== 'changemeverywhere') {
    jwtSecret = configured;
  } else {
    jwtSecret = crypto.randomBytes(48).toString('hex');
    console.warn('[security] JWT_SECRET is missing or a default value. Using a random secret: set a long random JWT_SECRET in backend/.env.');
  }
  return jwtSecret;
}

// The visitor's address. The backend only listens behind nginx and the frontend server, which pass
// it on in X-Real-IP (nginx sets this header itself, so a visitor cannot fake it).
function clientIp(req) {
  const real = String(req.headers['x-real-ip'] || '').trim();
  if (real) return real;
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || 'unknown';
}

// rateLimit({ windowMs, max, key }) allows `max` requests per `windowMs` for each key (by default
// the visitor's address). Extra requests get 429 with a "try again" message.
// With failuresOnly, only answers with status 400 or above count (for example wrong passwords).
function rateLimit({ windowMs, max, key = clientIp, message, name = 'limit', failuresOnly = false }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, entry] of hits) if (entry.resetAt <= now) hits.delete(k);
  }, Math.min(windowMs, 60000)).unref();

  return (req, res, next) => {
    const id = `${name}:${key(req)}`;
    const now = Date.now();
    let entry = hits.get(id);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(id, entry);
    }
    if (entry.count >= max) {
      const seconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(seconds));
      const minutes = Math.ceil(seconds / 60);
      return res.status(429).json({ error: message || `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
    }
    if (failuresOnly) {
      res.on('finish', () => { if (res.statusCode >= 400) entry.count += 1; });
    } else {
      entry.count += 1;
    }
    return next();
  };
}

// Request values that must be plain text (emails, tokens, passwords). Objects such as
// {"not": "x"} would otherwise be read as database conditions.
function text(value) {
  return typeof value === 'string' ? value : '';
}

module.exports = { getJwtSecret, clientIp, rateLimit, text };
