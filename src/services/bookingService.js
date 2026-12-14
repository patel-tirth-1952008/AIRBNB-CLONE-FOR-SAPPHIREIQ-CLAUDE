'use strict';
/**
 * Booking engine.
 * Layers of double-booking protection, from UI to database:
 *  1. Date picker disables already-booked nights (GET /api/v1/listings/:id/availability).
 *  2. Server re-validates dates & availability before writing (fast, friendly error).
 *  3. Booking + one BookedNight per night are written atomically in a MongoDB transaction
 *     (when the deployment supports it — replica set / Atlas).
 *  4. A UNIQUE index on BookedNight {listing, date} makes overlap physically impossible,
 *     even under concurrent requests or without transactions (compensating rollback).
 *  5. Idempotency keys turn double-clicks / retries into a replay of the first booking.
 */
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const BookedNight = require('../models/BookedNight');
const Listing = require('../models/Listing');
const AppError = require('../lib/AppError');
const cache = require('../lib/cache');
const db = require('../config/db');
const { parseDay, toDay, todayUtc, DAY, serviceFeePercent } = require('../lib/format');

const MAX_NIGHTS = 30;
const MAX_ADVANCE_DAYS = 365;
// Anti-hoarding: without payment, one account could otherwise block a listing's whole calendar.
const MAX_UPCOMING_PER_LISTING = 3;
const MAX_UPCOMING_TOTAL = 6;

function nightsBetween(checkIn, checkOut) {
  return Math.round((checkOut - checkIn) / DAY);
}

/** Validates the requested stay and returns a price quote. Throws AppError on invalid input. */
function quote(listing, { checkIn: ci, checkOut: co, guests }) {
  const checkIn = parseDay(ci);
  const checkOut = parseDay(co);
  if (!checkIn || !checkOut) throw AppError.badRequest('Please select valid check-in and check-out dates.');
  const today = todayUtc();
  if (checkIn < today) throw AppError.badRequest('Check-in date cannot be in the past.');
  if (checkOut <= checkIn) throw AppError.badRequest('Check-out must be after check-in.');
  if (checkIn > new Date(today.getTime() + MAX_ADVANCE_DAYS * DAY)) throw AppError.badRequest('Bookings open up to one year in advance.');
  const nights = nightsBetween(checkIn, checkOut);
  if (nights > MAX_NIGHTS) throw AppError.badRequest(`Stays are limited to ${MAX_NIGHTS} nights.`);
  const g = Number(guests);
  if (!Number.isInteger(g) || g < 1) throw AppError.badRequest('Please choose the number of guests.');
  if (g > listing.maxGuests) throw AppError.badRequest(`This place allows up to ${listing.maxGuests} guests.`);

  const subtotal = listing.price * nights;
  const cleaningFee = listing.cleaningFee || 0;
  const serviceFee = Math.round((subtotal * serviceFeePercent) / 100);
  return {
    checkIn, checkOut, guests: g,
    pricing: { nightly: listing.price, nights, subtotal, cleaningFee, serviceFee, total: subtotal + cleaningFee + serviceFee },
  };
}

/** Booked nights (YYYY-MM-DD) from today onward, for the date picker. Short-TTL cached. */
async function bookedDates(listingId) {
  return cache.wrap(`avail:${listingId}`, 'dates', async () => {
    const nights = await BookedNight.find({ listing: listingId, date: { $gte: todayUtc() } }).select('date -_id').sort({ date: 1 }).lean();
    return nights.map((n) => toDay(n.date));
  }, 30);
}

async function isAvailable(listingId, checkIn, checkOut) {
  return !(await BookedNight.exists({ listing: listingId, date: { $gte: checkIn, $lt: checkOut } }));
}

function nightDocs(listingId, bookingId, checkIn, nights) {
  return Array.from({ length: nights }, (_, i) => ({ listing: listingId, booking: bookingId, date: new Date(checkIn.getTime() + i * DAY) }));
}

const conflict = () => AppError.conflict('Sorry — some of those nights were just booked by someone else. Please choose different dates.');

async function create({ listingId, guest, input, idempotencyKey }) {
  const listing = await Listing.findById(listingId).lean();
  if (!listing || !listing.isActive) throw AppError.notFound('This listing is not available.');
  if (String(listing.owner) === String(guest._id)) throw AppError.badRequest("You can't book your own listing.");

  if (idempotencyKey) {
    const existing = await Booking.findOne({ guest: guest._id, idempotencyKey });
    if (existing) return { booking: existing, replayed: true };
  }

  const q = quote(listing, input);

  const upcoming = { guest: guest._id, status: 'confirmed', checkOut: { $gt: new Date() } };
  const [forListing, total] = await Promise.all([
    Booking.countDocuments({ ...upcoming, listing: listing._id }),
    Booking.countDocuments(upcoming),
  ]);
  if (forListing >= MAX_UPCOMING_PER_LISTING) {
    throw AppError.conflict(`You already have ${MAX_UPCOMING_PER_LISTING} upcoming stays at this place. Cancel one to book again.`);
  }
  if (total >= MAX_UPCOMING_TOTAL) {
    throw AppError.conflict(`You can have up to ${MAX_UPCOMING_TOTAL} upcoming trips at a time.`);
  }

  if (!(await isAvailable(listing._id, q.checkIn, q.checkOut))) throw conflict();

  const doc = {
    listing: listing._id, guest: guest._id, host: listing.owner,
    checkIn: q.checkIn, checkOut: q.checkOut, guests: q.guests, pricing: q.pricing,
    ...(idempotencyKey && { idempotencyKey }),
  };

  let booking;
  try {
    if (db.supportsTransactions) {
      await mongoose.connection.transaction(async (session) => {
        [booking] = await Booking.create([doc], { session });
        await BookedNight.insertMany(nightDocs(listing._id, booking._id, q.checkIn, q.pricing.nights), { session, ordered: true });
      });
    } else {
      booking = await Booking.create(doc);
      try {
        await BookedNight.insertMany(nightDocs(listing._id, booking._id, q.checkIn, q.pricing.nights), { ordered: true });
      } catch (err) {
        // Compensating rollback when transactions are unavailable.
        await BookedNight.deleteMany({ booking: booking._id });
        await Booking.deleteOne({ _id: booking._id });
        throw err;
      }
    }
  } catch (err) {
    if (err && err.code === 11000) {
      if (String(err.message).includes('idempotencyKey') && idempotencyKey) {
        const existing = await Booking.findOne({ guest: guest._id, idempotencyKey });
        if (existing) return { booking: existing, replayed: true };
      }
      throw conflict();
    }
    throw err;
  }

  await cache.invalidate(`avail:${listing._id}`, 'listings', `host:${listing.owner}`);
  return { booking, replayed: false };
}

async function cancel(bookingId, user) {
  const booking = await Booking.findById(bookingId);
  if (!booking) throw AppError.notFound('Booking not found');
  const isGuest = String(booking.guest) === String(user._id);
  const isHost = String(booking.host) === String(user._id);
  if (!isGuest && !isHost && user.role !== 'admin') throw AppError.forbidden();
  if (booking.status === 'cancelled') return booking;
  if (booking.checkIn <= todayUtc()) throw AppError.badRequest('Stays that have already started cannot be cancelled online.');

  const apply = async (session) => {
    booking.status = 'cancelled';
    booking.cancelledAt = new Date();
    await booking.save({ session });
    await BookedNight.deleteMany({ booking: booking._id }, { session });
  };
  if (db.supportsTransactions) await mongoose.connection.transaction(apply);
  else await apply(undefined);

  await cache.invalidate(`avail:${booking.listing}`, 'listings', `host:${booking.host}`);
  return booking;
}

module.exports = { quote, bookedDates, isAvailable, create, cancel, MAX_NIGHTS, MAX_UPCOMING_PER_LISTING, MAX_UPCOMING_TOTAL };
