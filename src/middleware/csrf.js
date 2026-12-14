'use strict';
/**
 * Stateless CSRF protection (signed double-submit cookie).
 *  - An httpOnly random cookie is issued once per browser.
 *  - Forms/fetch send token = HMAC(secret, cookie). An attacker on another origin can neither
 *    read the cookie nor compute the HMAC, so forged cross-site requests fail.
 *  - Stateless => anonymous visitors don't create server sessions just to view a page.
 *  - Requests authenticated by `Authorization: Bearer` (JWT API clients) are exempt, because
 *    browsers never attach that header cross-site automatically.
 *  - Cookie-less /api/ calls are exempt: no session cookie means no ambient authority to forge.
 *  - multipart/form-data is verified *after* multer parses the body (verifyDeferred).
 */
const crypto = require('crypto');
const config = require('../config');
const AppError = require('../lib/AppError');

const COOKIE = config.isProd ? '__Host-sunstay.csrf' : 'sunstay.csrf';
const SESSION_COOKIE = config.isProd ? '__Host-sunstay.sid' : 'sunstay.sid';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > -1 && part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

const sign = (seed) => crypto.createHmac('sha256', config.sessionSecret).update(`csrf:${seed}`).digest('base64url');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function submittedToken(req) {
  return req.get('x-csrf-token') || (req.body && req.body._csrf) || null;
}

function isValid(req) {
  const seed = req.csrfSeed;
  const token = submittedToken(req);
  return Boolean(seed && token && safeEqual(token, sign(seed)));
}

function csrf(req, res, next) {
  let seed = readCookie(req, COOKIE);
  if (!seed || !/^[A-Za-z0-9_-]{32,64}$/.test(seed)) {
    seed = crypto.randomBytes(32).toString('base64url');
    res.cookie(COOKIE, seed, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/' });
    req.csrfSeedIsNew = true;
  }
  req.csrfSeed = seed;
  res.locals.csrfToken = sign(seed);

  if (SAFE.has(req.method)) return next();
  if (/^Bearer\s/i.test(req.get('authorization') || '')) return next();
  // API calls that carry no session cookie have no ambient credentials to abuse (and the token
  // endpoint returns a JWT in the body, it never sets a session), so CSRF does not apply.
  if (req.originalUrl.startsWith('/api/') && !readCookie(req, SESSION_COOKIE)) return next();
  if (req.is('multipart/form-data')) {
    req.csrfDeferred = true;
    return next();
  }
  if (!isValid(req)) return next(new AppError(403, 'Your session form token expired. Please refresh the page and try again.'));
  return next();
}

function verifyDeferred(req, _res, next) {
  if (!req.csrfDeferred || isValid(req)) return next();
  return next(new AppError(403, 'Your session form token expired. Please refresh the page and try again.'));
}

module.exports = { csrf, verifyDeferred };
