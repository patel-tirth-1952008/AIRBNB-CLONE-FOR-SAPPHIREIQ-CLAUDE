'use strict';
/**
 * Zero-setup local run: starts an embedded single-node MongoDB *replica set* (so multi-document
 * transactions work exactly like Atlas), persists data in ./.mongo-data, seeds on first run,
 * then boots the app.  Usage: npm run dev:memory
 */
const path = require('path');
const fs = require('fs');
const net = require('net');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const DB_PORT = 27027;

/**
 * Resolves true if something is already listening on the port. Uses a TCP connect rather than a
 * test listen: on Windows, binding 0.0.0.0 does not conflict with a process bound to 127.0.0.1.
 */
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.setTimeout(1000);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(false));
  });
}

function fail(lines) {
  // eslint-disable-next-line no-console
  console.error(`\n  ✖ ${lines.join('\n    ')}\n`);
  process.exit(1);
}

(async () => {
  const appPort = Number(require('../src/config').port);
  // Two copies sharing ./.mongo-data crash inside mongod with a cryptic error — catch it up front.
  if (await portInUse(DB_PORT)) {
    fail([
      'SunStay is already running (its embedded MongoDB holds port 27027 and the .mongo-data folder).',
      `Open http://localhost:${appPort}, or stop the other copy with Ctrl+C in its terminal and run this again.`,
    ]);
  }
  if (await portInUse(appPort)) {
    fail([
      `Port ${appPort} is already in use by another program.`,
      'Stop it, or pick another port, e.g. in PowerShell:  $env:PORT=3001; npm run dev:memory',
    ]);
  }

  const dbPath = path.join(__dirname, '..', '.mongo-data');
  const fresh = !fs.existsSync(dbPath);
  fs.mkdirSync(dbPath, { recursive: true });
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ dbPath, port: DB_PORT }],
  });
  const url = rs.getUri('sunstay');
  process.env.MONGO_URL = url;
  // eslint-disable-next-line no-console
  console.log(`Embedded MongoDB replica set ready at ${url}`);

  const db = require('../src/config/db');
  const Listing = require('../src/models/Listing');
  await db.connect(url);
  if (fresh || process.env.RESEED === 'true' || !(await Listing.estimatedDocumentCount())) await require('./seed').seed();
  await db.disconnect();
  const { start } = require('../server');
  await start({ mongoUrl: url });

  const stop = async () => { await rs.stop({ doCleanup: false }); };
  process.on('exit', () => { stop(); });
})().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
