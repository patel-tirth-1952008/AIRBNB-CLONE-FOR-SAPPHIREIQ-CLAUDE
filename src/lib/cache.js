'use strict';
/**
 * Application cache.
 *  - Redis when REDIS_URL is set (shared across instances), otherwise an in-process LRU.
 *  - Namespace versioning for O(1) invalidation: keys embed `ns:v<version>`, so bumping the
 *    version makes every old entry unreachable (they expire by TTL) without SCAN/DEL storms.
 *  - Request coalescing ("single flight"): concurrent misses for the same key share one
 *    loader promise, preventing cache stampedes on hot pages.
 */
const { LRUCache } = require('lru-cache');
const config = require('../config');
const logger = require('./logger');

let redis = null;
let redisReady = false;
const memory = new LRUCache({ max: 2000, ttl: config.cacheTtl * 1000 });
const versions = new Map(); // namespace -> version (memory mode)
const inflight = new Map();

function init() {
  if (!config.redisUrl) {
    logger.info('cache: using in-memory LRU (set REDIS_URL to share cache across instances)');
    return null;
  }
  const Redis = require('ioredis');
  redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2, enableOfflineQueue: false, lazyConnect: false });
  redis.on('ready', () => { redisReady = true; logger.info('cache: redis connected'); });
  redis.on('error', (err) => { redisReady = false; logger.warn({ err: err.message }, 'cache: redis error, falling back to memory'); });
  redis.on('end', () => { redisReady = false; });
  return redis;
}

const useRedis = () => redis && redisReady;

async function nsVersion(ns) {
  if (useRedis()) {
    try {
      const v = await redis.get(`ver:${ns}`);
      return v || '0';
    } catch { /* fall through */ }
  }
  return String(versions.get(ns) || 0);
}

async function key(ns, k) {
  return `c:${ns}:v${await nsVersion(ns)}:${k}`;
}

async function get(fullKey) {
  if (useRedis()) {
    try {
      const raw = await redis.get(fullKey);
      return raw ? JSON.parse(raw) : undefined;
    } catch (err) {
      logger.debug({ err: err.message }, 'cache get failed');
    }
  }
  return memory.get(fullKey);
}

async function set(fullKey, value, ttl = config.cacheTtl) {
  if (useRedis()) {
    try {
      await redis.set(fullKey, JSON.stringify(value), 'EX', ttl);
      return;
    } catch (err) {
      logger.debug({ err: err.message }, 'cache set failed');
    }
  }
  memory.set(fullKey, value, { ttl: ttl * 1000 });
}

/** Read-through cache with stampede protection. */
async function wrap(ns, k, loader, ttl = config.cacheTtl) {
  const fullKey = await key(ns, k);
  const hit = await get(fullKey);
  if (hit !== undefined) return hit;
  if (inflight.has(fullKey)) return inflight.get(fullKey);
  const p = (async () => {
    try {
      const value = await loader();
      if (value !== undefined && value !== null) await set(fullKey, value, ttl);
      return value;
    } finally {
      inflight.delete(fullKey);
    }
  })();
  inflight.set(fullKey, p);
  return p;
}

/** Invalidate a whole namespace (e.g. every cached search page) in O(1). */
async function invalidate(...namespaces) {
  for (const ns of namespaces) {
    versions.set(ns, (versions.get(ns) || 0) + 1);
    if (useRedis()) {
      try { await redis.incr(`ver:${ns}`); } catch { /* best effort */ }
    }
  }
}

async function close() {
  if (redis) await redis.quit().catch(() => {});
}

module.exports = { init, wrap, get, set, invalidate, close, get redis() { return useRedis() ? redis : null; } };
