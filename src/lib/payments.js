'use strict';
/**
 * Razorpay integration (REST API, no SDK).
 * Security model:
 *  - The amount always comes from our server-side quote, never from the browser.
 *  - A payment only confirms a booking after we verify Razorpay's HMAC-SHA256 signature
 *    (checkout handler: HMAC(order_id|payment_id, key_secret); webhook: HMAC(raw body, webhook_secret)).
 *  - Signatures are compared in constant time.
 * Test mode keys (rzp_test_...) move no real money.
 */
const crypto = require('crypto');
const config = require('../config');

const state = {
  enabled: config.razorpay.enabled,
  keyId: config.razorpay.keyId,
  keySecret: config.razorpay.keySecret,
  webhookSecret: config.razorpay.webhookSecret,
  api: null, // test hook: replaces HTTP calls
};

async function http(method, path, body) {
  if (state.api) return state.api(method, path, body);
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${state.keyId}:${state.keySecret}`).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Razorpay ${res.status}: ${data?.error?.description || 'request failed'}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
};
const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

/** amountRupees is an integer rupee amount from our own pricing. */
function createOrder({ amountRupees, bookingId, notes }) {
  return http('POST', '/orders', {
    amount: Math.round(amountRupees * 100), // paise
    currency: 'INR',
    receipt: String(bookingId),
    notes: { bookingId: String(bookingId), ...notes },
  });
}

function verifyCheckoutSignature({ orderId, paymentId, signature }) {
  return safeEqual(hmac(state.keySecret, `${orderId}|${paymentId}`), signature);
}

function verifyWebhookSignature(rawBody, signature) {
  if (!state.webhookSecret) return false;
  return safeEqual(hmac(state.webhookSecret, rawBody), signature);
}

function fetchPayment(paymentId) {
  return http('GET', `/payments/${encodeURIComponent(paymentId)}`);
}

function refund(paymentId, amountRupees) {
  return http('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, {
    amount: Math.round(amountRupees * 100),
    speed: 'normal',
  });
}

module.exports = {
  createOrder, verifyCheckoutSignature, verifyWebhookSignature, fetchPayment, refund, hmac,
  get enabled() { return state.enabled; },
  get keyId() { return state.keyId; },
  /** Test hook: enable with fake keys and a fake HTTP API. Pass null to disable. */
  __setTestMode(opts) {
    if (!opts) { Object.assign(state, { enabled: false, api: null }); return; }
    Object.assign(state, { enabled: true, keyId: 'rzp_test_dummy', keySecret: opts.keySecret, webhookSecret: opts.webhookSecret, api: opts.api });
  },
};
