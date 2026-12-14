'use strict';
const http = require('http');
const config = require('./src/config');
const logger = require('./src/lib/logger');
const db = require('./src/config/db');
const cache = require('./src/lib/cache');

async function start({ mongoUrl } = {}) {
  cache.init();
  await db.connect(mongoUrl);
  if (config.demoMode) {
    // Showcase deployments: load the demo stays/accounts on first boot of an EMPTY database only.
    try {
      if (await require('./scripts/seed').seedIfEmpty()) logger.info('DEMO_MODE: demo data loaded into empty database');
    } catch (err) {
      logger.error({ err }, 'DEMO_MODE: demo seed failed (app will still start)');
    }
  }
  // Accounts created before email verification existed count as verified (no lock-out on upgrade).
  await require('./src/models/User').updateMany({ emailVerified: { $exists: false } }, { $set: { emailVerified: true } });
  // Release nights held by unpaid bookings once their payment window closes.
  const { expireHolds } = require('./src/services/bookingService');
  const sweeper = setInterval(() => { expireHolds().catch((err) => logger.warn({ err: err.message }, 'hold sweeper failed')); }, 60_000);
  sweeper.unref();
  logger.info({ email: config.email.enabled, payments: config.razorpay.enabled, google: config.google.enabled }, 'optional integrations');

  const createApp = require('./src/app');
  const app = createApp();
  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000; // > typical LB idle timeout (60s)
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  await new Promise((resolve) => server.listen(config.port, resolve));
  logger.info(`${config.appName} listening on http://localhost:${config.port} (${config.env})`);

  // Graceful shutdown: stop accepting, finish in-flight requests, close DB/cache.
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 10_000).unref();
    server.close(async () => {
      await Promise.allSettled([db.disconnect(), cache.close()]);
      clearTimeout(force);
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  return server;
}

process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandledRejection'));
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaughtException — exiting');
  process.exit(1);
});

if (require.main === module) {
  start().catch((err) => {
    logger.fatal({ err }, 'failed to start');
    process.exit(1);
  });
}

module.exports = { start };
