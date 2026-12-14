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
 *
 * Payments (when Razorpay keys are configured):
 *  - Reserve creates a PENDING booking that holds its nights for PAYMENT_HOLD_MINUTES, plus a
 *    Razorpay order for the server-computed total.
 *  - The booking is CONFIRMED only after a verified payment signal (checkout signature or signed
 *    webhook). Unpaid holds EXPIRE and release their nights. Late payments are re-held or refunded.
 *  - Cancelling a paid booking refunds it in full before releasing the nights.
 */
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const BookedNight = require('../models/BookedNight');
const Listing = require('../models/Listing');
const AppError = require('../lib/AppError');
const cache = require('../lib/cache');
const db = require('../config/db');
const { parseDay, toDay, todayUtc, DAY, serviceFeePercent } = require('../lib/format');
const payments = require('../lib/payments');
const mailer = require('../lib/mailer');
const emails = require('../lib/emails');
const logger = require('../lib/logger');
const config = require('../config');

const MAX_NIGHTS = 30;
const MAX_ADVANCE_DAYS = 365;
// Anti-hoarding: limits on upcoming (confirmed or payment-pending) stays per guest.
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
const ACTIVE = ['confirmed', 'pending'];

async function inTransaction(fn) {
  if (db.supportsTransactions) return mongoose.connection.transaction(fn);
  return fn(undefined);
}

async function invalidateFor(booking) {
  await cache.invalidate(`avail:${booking.listing}`, 'listings', `host:${booking.host}`);
}

/** Booking emails (never block or fail the request). */
async function notify(bookingId, kind, extra = {}) {
  try {
    const b = await Booking.findById(bookingId).populate('listing', 'title location country').populate('guest', 'name email').populate('host', 'name email').lean();
    if (!b || !b.listing) return;
    if (kind === 'confirmed') {
      mailer.sendLater(emails.bookingConfirmedGuest(b, b.listing, b.guest));
      mailer.sendLater(emails.bookingConfirmedHost(b, b.listing, b.host, b.guest));
    } else if (kind === 'cancelled') {
      mailer.sendLater(emails.bookingCancelled(b, b.listing, b.guest, extra));
      mailer.sendLater(emails.bookingCancelled(b, b.listing, b.host, {}));
    }
  } catch (err) {
    logger.warn({ err: err.message, bookingId: String(bookingId) }, 'booking email failed');
  }
}

/** Release nights held by unpaid bookings whose hold has run out. */
async function expireHolds({ listing } = {}) {
  const filter = { status: 'pending', holdExpiresAt: { $lte: new Date() }, ...(listing && { listing }) };
  const stale = await Booking.find(filter).select('_id listing host').limit(200).lean();
  for (const b of stale) {
    const updated = await Booking.findOneAndUpdate({ _id: b._id, status: 'pending' }, { $set: { status: 'expired' } });
    if (updated) {
      await BookedNight.deleteMany({ booking: b._id });
      await invalidateFor(b);
    }
  }
  return stale.length;
}

async function create({ listingId, guest, input, idempotencyKey }) {
  const listing = await Listing.findById(listingId).lean();
  if (!listing || !listing.isActive) throw AppError.notFound('This listing is not available.');
  if (String(listing.owner) === String(guest._id)) throw AppError.badRequest("You can't book your own listing.");

  if (idempotencyKey) {
    const existing = await Booking.findOne({ guest: guest._id, idempotencyKey });
    if (existing) return { booking: existing, replayed: true };
  }

  const q = quote(listing, input);
  await expireHolds({ listing: listing._id });

  const upcoming = { guest: guest._id, status: { $in: ACTIVE }, checkOut: { $gt: new Date() } };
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

  const paid = payments.enabled;
  const doc = {
    listing: listing._id, guest: guest._id, host: listing.owner,
    checkIn: q.checkIn, checkOut: q.checkOut, guests: q.guests, pricing: q.pricing,
    status: paid ? 'pending' : 'confirmed',
    ...(paid && { holdExpiresAt: new Date(Date.now() + config.razorpay.holdMinutes * 60_000), payment: { provider: 'razorpay', status: 'created' } }),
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

  await invalidateFor(booking);

  if (paid) {
    try {
      const order = await payments.createOrder({ amountRupees: q.pricing.total, bookingId: booking._id, notes: { listing: listing.title.slice(0, 200) } });
      booking.payment.orderId = order.id;
      await booking.save();
    } catch (err) {
      // Could not start the payment: release the hold straight away.
      logger.error({ err: err.message, booking: String(booking._id) }, 'razorpay order creation failed');
      await Booking.updateOne({ _id: booking._id }, { $set: { status: 'expired' } });
      await BookedNight.deleteMany({ booking: booking._id });
      await invalidateFor(booking);
      throw new AppError(502, 'The payment service is unavailable right now. Your dates were not held — please try again in a minute.');
    }
  } else {
    notify(booking._id, 'confirmed');
  }
  return { booking, replayed: false };
}

/**
 * Confirm a pending booking after a verified payment.
 * source 'checkout': caller passes Razorpay's checkout signature, verified here.
 * source 'webhook':  signature already verified on the raw body; amount is double-checked.
 */
async function confirmPayment({ bookingId, orderId, paymentId, signature, amountPaise, source, user }) {
  const booking = await Booking.findById(bookingId);
  if (!booking || booking.payment?.provider !== 'razorpay' || booking.payment.orderId !== orderId) throw AppError.notFound('Booking not found');
  if (user && String(booking.guest) !== String(user._id)) throw AppError.notFound('Booking not found');
  if (source === 'checkout' && !payments.verifyCheckoutSignature({ orderId, paymentId, signature })) {
    throw AppError.badRequest('We could not verify this payment. If money was taken, it will be refunded automatically.');
  }
  if (amountPaise !== undefined && amountPaise !== Math.round(booking.pricing.total * 100)) {
    logger.error({ booking: String(booking._id), amountPaise }, 'payment amount mismatch');
    throw AppError.badRequest('Payment amount mismatch.');
  }
  if (booking.status === 'confirmed') return booking; // idempotent (checkout + webhook both arrive)

  const paidFields = { status: 'confirmed', 'payment.paymentId': paymentId, 'payment.status': 'paid', 'payment.paidAt': new Date() };

  let confirmed = await Booking.findOneAndUpdate({ _id: booking._id, status: 'pending' }, { $set: paidFields, $unset: { holdExpiresAt: 1 } }, { returnDocument: 'after' });

  if (!confirmed) {
    const fresh = await Booking.findById(booking._id);
    if (fresh.status === 'confirmed') return fresh;
    if (fresh.status === 'expired') {
      // Paid after the hold ran out: take the nights again if still free, otherwise refund.
      try {
        await inTransaction(async (session) => {
          await BookedNight.insertMany(nightDocs(fresh.listing, fresh._id, fresh.checkIn, fresh.pricing.nights), { session, ordered: true });
          await Booking.updateOne({ _id: fresh._id }, { $set: paidFields, $unset: { holdExpiresAt: 1 } }, { session });
        });
        confirmed = await Booking.findById(fresh._id);
      } catch (err) {
        if (err.code !== 11000) throw err;
        await BookedNight.deleteMany({ booking: fresh._id });
        const r = await payments.refund(paymentId, fresh.pricing.total).catch((e) => { logger.error({ err: e.message }, 'auto-refund failed'); return null; });
        await Booking.updateOne({ _id: fresh._id }, { $set: { 'payment.paymentId': paymentId, 'payment.status': r ? 'refunded' : 'refund_failed', ...(r && { 'payment.refundId': r.id }) } });
        throw AppError.conflict('Your payment arrived after the hold expired and those nights were taken meanwhile. You have been refunded in full.');
      }
    } else {
      // Cancelled while paying: refund.
      const r = await payments.refund(paymentId, fresh.pricing.total).catch(() => null);
      await Booking.updateOne({ _id: fresh._id }, { $set: { 'payment.paymentId': paymentId, 'payment.status': r ? 'refunded' : 'refund_failed' } });
      throw AppError.conflict('This booking was cancelled before payment completed. Your payment has been refunded.');
    }
  }

  await invalidateFor(confirmed);
  notify(confirmed._id, 'confirmed');
  return confirmed;
}

async function cancel(bookingId, user) {
  const booking = await Booking.findById(bookingId);
  if (!booking) throw AppError.notFound('Booking not found');
  const isGuest = String(booking.guest) === String(user._id);
  const isHost = String(booking.host) === String(user._id);
  if (!isGuest && !isHost && user.role !== 'admin') throw AppError.forbidden();
  if (booking.status === 'cancelled' || booking.status === 'expired') return booking;
  if (booking.checkIn <= todayUtc()) throw AppError.badRequest('Stays that have already started cannot be cancelled online.');

  let refunded = false;
  if (booking.payment?.status === 'paid' && booking.payment.paymentId) {
    try {
      const r = await payments.refund(booking.payment.paymentId, booking.pricing.total);
      booking.payment.status = 'refunded';
      booking.payment.refundId = r.id;
      refunded = true;
    } catch (err) {
      logger.error({ err: err.message, booking: String(booking._id) }, 'refund failed');
      throw new AppError(502, "We couldn't process the refund right now, so the booking is still active. Please try again in a few minutes.");
    }
  }

  await inTransaction(async (session) => {
    booking.status = 'cancelled';
    booking.cancelledAt = new Date();
    booking.holdExpiresAt = undefined;
    await booking.save({ session });
    await BookedNight.deleteMany({ booking: booking._id }, { session });
  });

  await invalidateFor(booking);
  notify(booking._id, 'cancelled', { refunded });
  return booking;
}

module.exports = { quote, bookedDates, isAvailable, create, cancel, confirmPayment, expireHolds, MAX_NIGHTS, MAX_UPCOMING_PER_LISTING, MAX_UPCOMING_TOTAL };
