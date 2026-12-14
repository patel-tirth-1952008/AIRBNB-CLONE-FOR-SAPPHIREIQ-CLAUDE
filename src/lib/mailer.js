'use strict';
/**
 * Outgoing email.
 *  - brevo:  Brevo transactional HTTP API (works on hosts that block SMTP ports, e.g. Render free).
 *  - log:    no provider configured -> log the email (full body in development, subject only in prod).
 *  - memory: tests capture emails in `mailer.outbox`.
 * Sending never throws into the request: failures are logged and reported as `false`.
 */
const config = require('../config');
const logger = require('./logger');

const state = {
  transport: config.email.enabled ? 'brevo' : (config.isTest ? 'memory' : 'log'),
  enabled: config.email.enabled,
};
const outbox = [];

async function sendBrevo({ to, toName, subject, html, text }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': config.email.apiKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: config.email.fromEmail, name: config.email.fromName },
      to: [{ email: to, ...(toName && { name: toName }) }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

async function send(msg) {
  try {
    if (state.transport === 'memory') { outbox.push(msg); return true; }
    if (state.transport === 'brevo') { await sendBrevo(msg); return true; }
    if (config.isProd) logger.info({ to: msg.to, subject: msg.subject }, 'email not sent: no email provider configured');
    else logger.info({ to: msg.to, subject: msg.subject, text: msg.text }, 'email (dev, not sent)');
    return false;
  } catch (err) {
    logger.error({ err: err.message, to: msg.to, subject: msg.subject }, 'email send failed');
    return false;
  }
}

/** Fire-and-forget variant for notifications that must not slow down or fail the request. */
function sendLater(msg) {
  setImmediate(() => { send(msg); });
}

module.exports = {
  send,
  sendLater,
  outbox,
  /** True when real emails go out — only then is email verification enforced. */
  get enabled() { return state.enabled; },
  /** Test hook: switch to in-memory capture with verification enforced (or back). */
  __setTestMode(enabled) { state.transport = 'memory'; state.enabled = enabled; outbox.length = 0; },
};
