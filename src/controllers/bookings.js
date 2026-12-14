'use strict';
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const bookingService = require('../services/bookingService');
const schemas = require('../validators/schemas');
const AppError = require('../lib/AppError');
const payments = require('../lib/payments');
const logger = require('../lib/logger');
const { todayUtc } = require('../lib/format');

exports.create = async (req, res) => {
  const back = `/listings/${req.params.id}#book`;
  const { value, error } = schemas.validate(schemas.booking, req.body);
  if (error) {
    req.flash('error', error.join(' '));
    return res.redirect(back);
  }
  try {
    const { booking } = await bookingService.create({
      listingId: req.params.id, guest: req.user, input: value, idempotencyKey: req.body._idem,
    });
    if (booking.status === 'pending') return res.redirect(`/trips/${booking._id}/pay`);
    req.flash('success', 'Booking confirmed! Pack your bags. ☀️');
    return res.redirect(`/trips/${booking._id}`);
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
    return res.redirect(back);
  }
};

exports.trips = async (req, res) => {
  await bookingService.expireHolds();
  const bookings = await Booking.find({ guest: req.user._id })
    .populate('listing', 'title location country images')
    .sort({ checkIn: -1 }).limit(100).lean({ virtuals: true });
  const today = todayUtc();
  const upcoming = bookings.filter((b) => (b.status === 'confirmed' || b.status === 'pending') && new Date(b.checkOut) > today);
  const past = bookings.filter((b) => b.status === 'confirmed' && new Date(b.checkOut) <= today);
  const cancelled = bookings.filter((b) => b.status === 'cancelled' || b.status === 'expired');
  res.render('bookings/trips', { title: 'Your trips', upcoming: upcoming.reverse(), past, cancelled });
};

async function loadOwnBooking(req, { guestOnly = false } = {}) {
  const booking = await Booking.findById(req.params.id)
    .populate('listing', 'title location country images owner geometry')
    .populate('host', 'name username')
    .populate('guest', 'name username email')
    .lean();
  if (!booking) throw AppError.notFound('Booking not found');
  const uid = String(req.user._id);
  const isGuest = String(booking.guest._id) === uid;
  const allowed = isGuest || (!guestOnly && (String(booking.host._id) === uid || req.user.role === 'admin'));
  if (!allowed) throw AppError.notFound('Booking not found'); // don't reveal existence
  return { booking, isGuest };
}

exports.show = async (req, res) => {
  await bookingService.expireHolds();
  const { booking, isGuest } = await loadOwnBooking(req);
  res.render('bookings/show', {
    title: 'Your reservation',
    booking,
    canCancel: (booking.status === 'confirmed' || booking.status === 'pending') && new Date(booking.checkIn) > todayUtc(),
    isGuest,
  });
};

exports.cancel = async (req, res) => {
  try {
    const b = await bookingService.cancel(req.params.id, req.user);
    req.flash('success', b.payment?.status === 'refunded'
      ? 'Reservation cancelled and fully refunded. Refunds usually arrive within 5–7 working days.'
      : 'Reservation cancelled. Those nights are open again.');
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
  }
  res.redirect(`/trips/${req.params.id}`);
};

// ---------- Payments ----------
exports.payPage = async (req, res) => {
  await bookingService.expireHolds();
  const { booking } = await loadOwnBooking(req, { guestOnly: true });
  if (booking.status === 'confirmed') return res.redirect(`/trips/${booking._id}`);
  if (booking.status !== 'pending' || !booking.payment?.orderId) {
    req.flash('error', 'This payment window has closed — the dates were released. Please reserve again.');
    return res.redirect(booking.listing ? `/listings/${booking.listing._id}` : '/trips');
  }
  const secondsLeft = Math.max(0, Math.floor((new Date(booking.holdExpiresAt) - Date.now()) / 1000));
  return res.render('bookings/pay', {
    title: 'Complete your booking',
    booking,
    secondsLeft,
    checkout: {
      key: payments.keyId,
      orderId: booking.payment.orderId,
      amount: Math.round(booking.pricing.total * 100),
      name: booking.guest.name,
      email: booking.guest.email,
      description: booking.listing ? booking.listing.title.slice(0, 250) : 'SunStay booking',
      // Close the Razorpay window a minute before our hold expires.
      timeout: Math.max(60, secondsLeft - 60),
    },
  });
};

/** Called by the pay page after Razorpay Checkout succeeds (JSON + CSRF header). */
exports.verifyPayment = async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
  if (![orderId, paymentId, signature].every((v) => typeof v === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(v))) {
    throw AppError.badRequest('Invalid payment details.');
  }
  try {
    await bookingService.confirmPayment({ bookingId: req.params.id, orderId, paymentId, signature, source: 'checkout', user: req.user });
    req.flash('success', 'Payment received — your booking is confirmed! Pack your bags. ☀️');
    return res.json({ ok: true, redirect: `/trips/${req.params.id}` });
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
    return res.status(err.status || 400).json({ ok: false, error: err.message, redirect: `/trips/${req.params.id}` });
  }
};

/**
 * Razorpay webhook (server-to-server). Confirms bookings even if the guest closed the browser
 * right after paying. Authenticated by HMAC of the raw body; always answers 2xx for events we
 * don't act on so Razorpay doesn't retry them forever.
 */
exports.webhook = async (req, res) => {
  const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
  if (!payments.enabled || !payments.verifyWebhookSignature(raw, req.get('x-razorpay-signature'))) {
    return res.status(400).json({ error: 'invalid signature' });
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'bad json' }); }

  if (event.event === 'payment.captured' || event.event === 'order.paid') {
    const pay = event.payload?.payment?.entity;
    const orderId = pay?.order_id || event.payload?.order?.entity?.id;
    const booking = orderId && await Booking.findOne({ 'payment.orderId': String(orderId) }).select('_id').lean();
    if (booking && pay?.id) {
      try {
        await bookingService.confirmPayment({ bookingId: booking._id, orderId: String(orderId), paymentId: String(pay.id), amountPaise: Number(pay.amount), source: 'webhook' });
      } catch (err) {
        logger.warn({ err: err.message, orderId }, 'webhook confirmation not applied');
      }
    }
  }
  return res.json({ received: true });
};

exports.isValidId = (id) => mongoose.isValidObjectId(id);
