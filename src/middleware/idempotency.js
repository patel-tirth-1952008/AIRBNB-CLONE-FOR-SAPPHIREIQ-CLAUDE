'use strict';
/**
 * Server-side double-submit protection (idempotency keys).
 *
 * Every mutating form carries a one-time `_idem` key (UUID) rendered into the page; API clients
 * may send an `Idempotency-Key` header instead. The first request with a key claims it atomically
 * (unique _id insert). A duplicate (double-click, network retry, impatient refresh) either:
 *   - waits for the original to finish and replays its response (same redirect / same JSON), or
 *   - gets 409 if the original is still running after the wait budget.
 * Failed requests (4xx/5xx) release the key so the user can fix input and resubmit.
 */
const IdempotencyKey = require('../models/IdempotencyKey');
const AppError = require('../lib/AppError');

const KEY_RE = /^[A-Za-z0-9-]{16,64}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForResult(id, budgetMs = 6000) {
  const until = Date.now() + budgetMs;
  while (Date.now() < until) {
    const doc = await IdempotencyKey.findById(id).lean();
    if (!doc) return null; // released after failure → caller may proceed
    if (doc.status === 'done') return doc.response;
    await sleep(150);
  }
  return undefined;
}

function replay(res, response) {
  if (response.type === 'redirect') return res.redirect(response.status || 302, response.url);
  return res.status(response.status || 200).json(response.body);
}

function idempotent(req, res, next) {
  const key = req.get('idempotency-key') || (req.body && req.body._idem);
  if (!key || !KEY_RE.test(String(key))) return next();
  const principal = req.user ? String(req.user._id) : `anon:${req.csrfSeed || req.ip}`;
  const id = `${principal}:${req.method}:${req.baseUrl}${req.path}:${key}`;

  (async () => {
    try {
      await IdempotencyKey.create({ _id: id });
    } catch (err) {
      if (err && err.code === 11000) {
        const response = await waitForResult(id);
        if (response) return replay(res, response);
        if (response === null) return idempotent(req, res, next); // original failed; retry claim
        return next(AppError.conflict('This request is already being processed.'));
      }
      return next(err);
    }

    let recorded = false;
    const record = (response) => {
      recorded = true;
      IdempotencyKey.updateOne({ _id: id }, { $set: { status: 'done', response } }).catch(() => {});
    };
    const origRedirect = res.redirect.bind(res);
    res.redirect = (a, b) => {
      const [status, url] = typeof a === 'number' ? [a, b] : [302, a];
      if (status < 400) record({ type: 'redirect', status, url });
      return origRedirect(status, url);
    };
    const origJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode < 400) record({ type: 'json', status: res.statusCode, body });
      return origJson(body);
    };
    // NB: we deliberately do NOT release on 'close' — a double-click aborts the first HTTP request
    // while its handler is still running; releasing then would let the duplicate execute too.
    res.on('finish', () => {
      if (!recorded || res.statusCode >= 400) IdempotencyKey.deleteOne({ _id: id }).catch(() => {});
    });
    return next();
  })().catch(next);
}

module.exports = { idempotent };
