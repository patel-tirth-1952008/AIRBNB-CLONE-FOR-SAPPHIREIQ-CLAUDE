'use strict';
const crypto = require('crypto');
const helmet = require('helmet');
const config = require('../config');

/** Per-request CSP nonce so inline <script nonce> blocks are allowed but injected scripts are not. */
function nonce(req, res, next) {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
}

const onPayPage = (req) => /^\/trips\/[a-f0-9]{24}\/pay$/.test(req.path);

function helmetMw() {
  const cdn = config.cdnUrl ? [config.cdnUrl] : [];
  let tileHost;
  try { tileHost = new URL(config.map.tileUrl.replace(/\{[a-z]\}/g, 'a').replace(/\{[^}]+\}/g, '0')).origin.replace(/^(https:\/\/)a\./, '$1*.'); } catch { tileHost = 'https://tile.openstreetmap.org'; }
  return helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'self'"],
        // Razorpay Checkout is allowed ONLY on the payment page.
        scriptSrc: ["'self'", ...cdn, (req, res) => `'nonce-${res.locals.cspNonce}'`, (req) => (onPayPage(req) ? 'https://checkout.razorpay.com' : '')],
        styleSrc: ["'self'", ...cdn, "'unsafe-inline'"],
        fontSrc: ["'self'", ...cdn, 'data:'],
        imgSrc: [
          "'self'", 'data:', 'blob:', ...cdn,
          'https://res.cloudinary.com',
          'https://images.unsplash.com',
          'https://tile.openstreetmap.org',
          (req) => (onPayPage(req) ? 'https://cdn.razorpay.com' : ''),
          tileHost,
        ],
        connectSrc: ["'self'", (req) => (onPayPage(req) ? 'https://api.razorpay.com https://lumberjack.razorpay.com' : '')],
        frameSrc: ["'self'", (req) => (onPayPage(req) ? 'https://api.razorpay.com https://checkout.razorpay.com' : '')],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false, // allow cross-origin images (Unsplash/Cloudinary/OSM tiles)
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: config.isProd ? { maxAge: 63072000, includeSubDomains: true, preload: true } : false,
  });
}

/**
 * Strip keys beginning with `$` or containing `.` from user input (NoSQL operator injection),
 * and collapse duplicated query params to their last value (HTTP parameter pollution).
 * Works with Express 5, where req.query is a getter, by redefining the property.
 */
function scrub(value, depth = 0) {
  if (depth > 10) return undefined;
  if (Array.isArray(value)) return value.map((v) => scrub(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = scrub(v, depth + 1);
    }
    return out;
  }
  return value;
}

const ARRAY_PARAMS = new Set(['amenities']);

function sanitizeInput(req, _res, next) {
  if (req.body && typeof req.body === 'object') req.body = scrub(req.body);
  if (req.params) {
    for (const k of Object.keys(req.params)) if (typeof req.params[k] !== 'string') delete req.params[k];
  }
  const q = scrub(req.query || {});
  for (const [k, v] of Object.entries(q)) {
    if (Array.isArray(v) && !ARRAY_PARAMS.has(k)) q[k] = v[v.length - 1];
  }
  Object.defineProperty(req, 'query', { value: q, writable: true, configurable: true, enumerable: true });
  next();
}

module.exports = { nonce, helmet: helmetMw, sanitizeInput, scrub };
