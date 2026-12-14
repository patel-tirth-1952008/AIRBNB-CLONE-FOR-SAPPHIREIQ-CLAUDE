'use strict';
/**
 * Forward geocoding via OpenStreetMap Nominatim (no API key needed).
 * Results are cached for 30 days; failures degrade gracefully (listing saves without a pin).
 */
const config = require('../config');
const cache = require('./cache');
const logger = require('./logger');

async function geocode(location, country) {
  const q = [location, country].filter(Boolean).join(', ').trim();
  if (!q || config.isTest) return null;
  return cache.wrap('geo', q.toLowerCase(), async () => {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': config.geocoderUserAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return null;
      const [hit] = await res.json();
      if (!hit) return null;
      return { type: 'Point', coordinates: [Number(hit.lon), Number(hit.lat)] };
    } catch (err) {
      logger.warn({ err: err.message, q }, 'geocode failed');
      return null;
    }
  }, 60 * 60 * 24 * 30);
}

module.exports = geocode;
