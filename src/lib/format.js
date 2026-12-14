'use strict';
const config = require('../config');

const CURRENCY = process.env.CURRENCY || 'INR';
const LOCALE = process.env.LOCALE || 'en-IN';
const money = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY, maximumFractionDigits: 0 });
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

const DAY = 24 * 60 * 60 * 1000;

/** Parse YYYY-MM-DD as a UTC midnight Date (nights are calendar days, independent of server TZ). */
function parseDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return null;
  const d = new Date(`${s}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
}

const toDay = (d) => new Date(d).toISOString().slice(0, 10);
const todayUtc = () => parseDay(new Date().toISOString().slice(0, 10));

const LABELS = {
  categories: {
    beach: ['Beachfront', 'bi-water'], mountains: ['Mountains', 'bi-triangle'], cabins: ['Cabins', 'bi-house'],
    city: ['Iconic cities', 'bi-buildings'], countryside: ['Countryside', 'bi-tree'], lakefront: ['Lakefront', 'bi-droplet'],
    castles: ['Castles', 'bi-bank'], camping: ['Camping', 'bi-fire'], tropical: ['Tropical', 'bi-sun'],
    arctic: ['Arctic', 'bi-snow'], design: ['Design', 'bi-palette'], pools: ['Amazing pools', 'bi-life-preserver'],
  },
  amenities: {
    wifi: ['Wi-Fi', 'bi-wifi'], kitchen: ['Kitchen', 'bi-egg-fried'], parking: ['Free parking', 'bi-p-square'],
    pool: ['Pool', 'bi-water'], ac: ['Air conditioning', 'bi-snow2'], heating: ['Heating', 'bi-thermometer-sun'],
    washer: ['Washer', 'bi-basket'], tv: ['TV', 'bi-tv'], workspace: ['Dedicated workspace', 'bi-laptop'],
    hot_tub: ['Hot tub', 'bi-droplet-half'], gym: ['Gym', 'bi-heart-pulse'], pets: ['Pets allowed', 'bi-heart'],
    breakfast: ['Breakfast', 'bi-cup-hot'], fireplace: ['Fireplace', 'bi-fire'], ev_charger: ['EV charger', 'bi-ev-station'],
    beach_access: ['Beach access', 'bi-umbrella'],
  },
};

module.exports = {
  money: (n) => money.format(Number(n) || 0),
  currency: CURRENCY,
  date: (d) => dateFmt.format(new Date(d)),
  shortDate: (d) => shortFmt.format(new Date(d)),
  parseDay,
  toDay,
  todayUtc,
  DAY,
  LABELS,
  serviceFeePercent: config.serviceFeePercent,
};
