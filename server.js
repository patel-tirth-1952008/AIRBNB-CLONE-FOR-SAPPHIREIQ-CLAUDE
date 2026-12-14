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
