'use strict';
/**
 * Brute-force protection that cannot be turned against the account owner.
 *
 * Old behaviour: 5 failures on an account locked it for everyone -> anyone who knew a username could
 * lock the real owner out. New behaviour:
 *   - Failures are counted per (account, visitor IP). 5 failures from one IP block only that IP from
 *     that account for 15 minutes; the owner logging in from their own network is unaffected.
 *   - Distributed guessing (many IPs, one account) is slowed with an added delay once the account
 *     sees many failures, instead of a hard lock. Combined with the per-IP auth rate limit and
 *     bcrypt(12), online guessing stays impractical.
 * Counters live in Redis when available (shared across instances), otherwise in memory.
 */
const { LRUCache } = require('lru-cache');
const cache = require('./cache');
const { clientKey } = require('./clientIp');

const WINDOW_S = 15 * 60;
const MAX_PER_IP = 5;
const SLOWDOWN_AFTER = 20; // account-wide failures in the window before adding delay
const SLOWDOWN_MS = 2000;

const mem = new LRUCache({ max: 50_000, ttl: WINDOW_S * 1000 });

async function incr(key) {
  const r = cache.redis;
  if (r) {
    try {
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, WINDOW_S);
      return n;
    } catch { /* fall back to memory */ }
  }
  const n = (mem.get(key) || 0) + 1;
  mem.set(key, n, { ttl: WINDOW_S * 1000, noUpdateTTL: n > 1 });
  return n;
}

async function read(key) {
  const r = cache.redis;
  if (r) {
    try { return Number(await r.get(key)) || 0; } catch { /* memory */ }
  }
  return mem.get(key) || 0;
}

async function clear(key) {
  const r = cache.redis;
  if (r) { try { await r.del(key); } catch { /* memory */ } }
  mem.delete(key);
}

const pairKey = (account, req) => `lg:pair:${account}:${clientKey(req)}`;
const acctKey = (account) => `lg:acct:${account}`;

/** Call before checking the password. Returns an error message if this IP is blocked for this account. */
async function check(account, req) {
  if ((await read(pairKey(account, req))) >= MAX_PER_IP) {
    return 'Too many failed attempts from your network. Please wait 15 minutes or reset your connection.';
  }
  if ((await read(acctKey(account))) >= SLOWDOWN_AFTER) await new Promise((r) => setTimeout(r, SLOWDOWN_MS));
  return null;
}

async function fail(account, req) {
  await Promise.all([incr(pairKey(account, req)), incr(acctKey(account))]);
}

async function succeed(account, req) {
  await clear(pairKey(account, req));
}

module.exports = { check, fail, succeed, MAX_PER_IP };
