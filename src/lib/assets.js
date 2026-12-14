'use strict';
/**
 * Static asset fingerprinting + CDN prefixing.
 * asset('/css/app.css') -> `${CDN_URL}/css/app.css?v=<content-hash>`
 * Fingerprinted URLs are served with `Cache-Control: public, max-age=31536000, immutable`,
 * so browsers/CDNs cache them forever and a deploy busts them automatically.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const hashes = new Map();

function resolveFile(urlPath) {
  const clean = urlPath.split('?')[0];
  const vendor = clean.match(/^\/vendor\/([^/]+)\/(.+)$/);
  if (vendor) {
    const map = require('./vendorMap');
    const base = map[vendor[1]];
    return base ? path.join(base, vendor[2]) : null;
  }
  return path.join(config.root, 'public', clean);
}

function hashOf(urlPath) {
  if (!config.isProd && hashes.has(urlPath)) hashes.delete(urlPath); // dev: always fresh
  if (hashes.has(urlPath)) return hashes.get(urlPath);
  let h = 'dev';
  try {
    const file = resolveFile(urlPath);
    if (file) h = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
  } catch { /* missing asset: leave unhashed */ }
  hashes.set(urlPath, h);
  return h;
}

function asset(urlPath) {
  return `${config.cdnUrl}${urlPath}?v=${hashOf(urlPath)}`;
}

module.exports = { asset };
