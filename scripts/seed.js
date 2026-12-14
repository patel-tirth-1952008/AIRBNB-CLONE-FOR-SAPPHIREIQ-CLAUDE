'use strict';
/**
 * Seeds demo users, listings, past stays + verified reviews, and upcoming bookings.
 *   npm run seed            (uses MONGO_URL)
 * Refuses to run in production unless SEED_ALLOW_PRODUCTION=true.
 */
const mongoose = require('mongoose');
const config = require('../src/config');
const db = require('../src/config/db');
const logger = require('../src/lib/logger');
const User = require('../src/models/User');
const Listing = require('../src/models/Listing');
const Booking = require('../src/models/Booking');
const BookedNight = require('../src/models/BookedNight');
const Review = require('../src/models/Review');
const IdempotencyKey = require('../src/models/IdempotencyKey');
const reviewService = require('../src/services/reviewService');
const { todayUtc, DAY, serviceFeePercent } = require('../src/lib/format');
const listings = require('./seed-data');

const { REVIEW_TEXT } = listings;
const PASSWORD = 'Password123';

async function makeUser(data) {
  const u = new User({ emailVerified: true, ...data });
  await u.setPassword(PASSWORD);
  return u.save();
}

function pricing(listing, nights) {
  const subtotal = listing.price * nights;
  const serviceFee = Math.round((subtotal * serviceFeePercent) / 100);
  return { nightly: listing.price, nights, subtotal, cleaningFee: listing.cleaningFee, serviceFee, total: subtotal + listing.cleaningFee + serviceFee };
}

async function book(listing, guest, startOffsetDays, nights, guests = 2) {
  const checkIn = new Date(todayUtc().getTime() + startOffsetDays * DAY);
  const checkOut = new Date(checkIn.getTime() + nights * DAY);
  const booking = await Booking.create({
    listing: listing._id, guest: guest._id, host: listing.owner,
    checkIn, checkOut, guests: Math.min(guests, listing.maxGuests), pricing: pricing(listing, nights),
  });
  await BookedNight.insertMany(Array.from({ length: nights }, (_, i) => ({ listing: listing._id, booking: booking._id, date: new Date(checkIn.getTime() + i * DAY) })));
  return booking;
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.wipe=true]  delete existing demo collections first (CLI behaviour)
 * @param {boolean} [opts.allowProduction=false]  set by the server's DEMO_MODE seed-if-empty path
 */
async function seed({ wipe = true, allowProduction = false } = {}) {
  if (config.isProd && !allowProduction && process.env.SEED_ALLOW_PRODUCTION !== 'true') {
    throw new Error('Refusing to seed a production database (set SEED_ALLOW_PRODUCTION=true to override).');
  }
  if (wipe) await Promise.all([User, Listing, Booking, BookedNight, Review, IdempotencyKey].map((m) => m.deleteMany({})));
  await Promise.all([User, Listing, Booking, BookedNight, Review].map((m) => m.syncIndexes()));

  const host = await makeUser({ name: 'Riya Kapoor', username: 'riya', email: 'host@sunstay.dev', role: 'host', bio: 'Architect turned host. I love restoring old homes and sharing hidden corners of India with travellers.' });
  const host2 = await makeUser({ name: 'Marco Bianchi', username: 'marco', email: 'host2@sunstay.dev', role: 'host', bio: 'Travel photographer hosting design-led stays around the world.' });
  const guest = await makeUser({ name: 'Aanya Shah', username: 'aanya', email: 'guest@sunstay.dev', role: 'guest' });
  const reviewers = await Promise.all([
    ['Kabir Rao', 'kabir'], ['Meera Iyer', 'meera'], ['Daniel Kim', 'daniel'], ['Sofia Lopez', 'sofia'], ['Ishaan Verma', 'ishaan'],
  ].map(([name, username]) => makeUser({ name, username, email: `${username}@sunstay.dev`, role: 'guest' })));

  const docs = await Listing.insertMany(listings.map((l, i) => {
    const { coords, ...rest } = l;
    return { ...rest, owner: i % 3 === 1 ? host2._id : host._id, geometry: { type: 'Point', coordinates: coords }, createdAt: new Date(Date.now() - (listings.length - i) * DAY * 3) };
  }));

  // Past, completed stays with verified reviews (non-overlapping per listing).
  let r = 0;
  for (const [i, listing] of docs.entries()) {
    const count = i % 5 === 4 ? 0 : 1 + (i % 3); // some listings stay "New"
    for (let k = 0; k < count; k++) {
      const reviewer = reviewers[(i + k) % reviewers.length];
      const b = await book(listing, reviewer, -(20 + k * 12 + (i % 4) * 3), 3 + (k % 3));
      const [rating, comment] = REVIEW_TEXT[r++ % REVIEW_TEXT.length];
      await Review.create({ listing: listing._id, author: reviewer._id, booking: b._id, rating, comment, createdAt: b.checkOut });
    }
    await reviewService.recompute(listing._id);
  }

  // The demo guest: a completed stay awaiting review, plus upcoming trips (shows blocked dates + host dashboard data).
  await book(docs[0], guest, -9, 3);
  await book(docs[0], guest, 10, 4, 2);
  await book(docs[5], guest, 21, 5, 4);
  await book(docs[1], reviewers[0], 6, 3);
  await book(docs[3], reviewers[1], 14, 2);
  await book(docs[2], reviewers[2], 3, 5);

  logger.info({ users: 3 + reviewers.length, listings: docs.length }, `seed complete — log in with guest@sunstay.dev / host@sunstay.dev, password ${PASSWORD}`);
}

if (require.main === module) {
  db.connect()
    .then(seed)
    .then(() => mongoose.disconnect())
    .then(() => process.exit(0))
    .catch((err) => { logger.error({ err }, 'seed failed'); process.exit(1); });
}

/**
 * DEMO_MODE helper: seed ONLY when the database has no users and no listings, so it can never
 * overwrite or mix with real data. Returns true if it seeded.
 */
async function seedIfEmpty() {
  const [users, listingCount] = await Promise.all([User.estimatedDocumentCount(), Listing.estimatedDocumentCount()]);
  if (users > 0 || listingCount > 0) {
    logger.info({ users, listings: listingCount }, 'demo seed skipped: database already has data');
    return false;
  }
  await seed({ wipe: false, allowProduction: true });
  return true;
}

module.exports = { seed, seedIfEmpty };
