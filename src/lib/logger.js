'use strict';
const pino = require('pino');
const config = require('../config');

let transport;
if (!config.isProd && !config.isTest) {
  try {
    require.resolve('pino-pretty');
    transport = { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } };
  } catch {
    transport = undefined;
  }
}

const logger = pino({
  level: config.logLevel,
  base: { app: config.appName },
  // Never leak secrets into logs.
  redact: {
    paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]', '*.password', '*.token'],
    censor: '[redacted]',
  },
  transport,
});

module.exports = logger;
