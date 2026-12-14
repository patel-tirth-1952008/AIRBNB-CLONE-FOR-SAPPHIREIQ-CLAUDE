'use strict';
const mongoose = require('mongoose');
const config = require('./index');
const logger = require('../lib/logger');

mongoose.set('strictQuery', true);
// NoSQL operator injection is blocked upstream: src/middleware/security.js strips `$`/`.` keys
// from all user input, and every handler validates input into primitives with Joi.

let supportsTransactions = false;

async function connect(url = config.mongoUrl) {
  await mongoose.connect(url, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 8000,
    autoIndex: !config.isProd || process.env.MONGO_AUTO_INDEX === 'true',
  });
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    supportsTransactions = Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch {
    supportsTransactions = false;
  }
  logger.info({ transactions: supportsTransactions }, 'mongo: connected');
  if (config.isProd) {
    // Indexes are critical for correctness here (unique booked-night index), so sync them explicitly.
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes().catch((err) => logger.error({ err, model: m.modelName }, 'index sync failed'))));
  }
  return mongoose.connection;
}

async function disconnect() {
  await mongoose.disconnect();
}

module.exports = { connect, disconnect, get supportsTransactions() { return supportsTransactions; } };
