'use strict';
const { rateLimit } = require('express-rate-limit');
const config = require('../config');
const cache = require('../lib/cache');
const { clientKey } = require('../lib/clientIp');

function sameHostBack(req) {
  try {
    const u = new URL(req.get('referer'));
    if (u.host === req.get('host')) return u.pathname + u.search;
  } catch { /* no/invalid referer */ }
  return '/';
}

/** Uses Redis when available so limits hold across multiple app instances. */
function store(prefix) {
  if (!cache.redis) return undefined;
  const { RedisStore } = require('rate-limit-redis');
  return new RedisStore({ prefix: `rl:${prefix}:`, sendCommand: (...args) => cache.redis.call(...args) });
}

function make(prefix, windowMs, limit, message) {
  return rateLimit({
    windowMs,
    limit: config.isTest ? 10_000 : limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store: store(prefix),
    keyGenerator: clientKey, // real visitor IP, not the CDN/load-balancer hop (see lib/clientIp.js)
    handler(req, res) {
      if (req.originalUrl.startsWith('/api/') || req.xhr) return res.status(429).json({ error: message });
      if (req.flash) req.flash('error', message);
      return res.redirect(sameHostBack(req));
    },
  });
}

module.exports = {
  init() {
    module.exports.global = make('global', 15 * 60 * 1000, 1000, 'Too many requests. Please slow down.');
    module.exports.auth = make('auth', 15 * 60 * 1000, 20, 'Too many login attempts. Please wait a few minutes.');
    module.exports.write = make('write', 60 * 1000, 30, 'You are doing that too quickly. Please wait a moment.');
    module.exports.api = make('api', 60 * 1000, 300, 'API rate limit exceeded.');
    return module.exports;
  },
};
