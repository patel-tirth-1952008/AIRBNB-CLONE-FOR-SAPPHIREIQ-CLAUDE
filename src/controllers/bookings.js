'use strict';
const Booking = require('../models/Booking');
const bookingService = require('../services/bookingService');
const schemas = require('../validators/schemas');
const AppError = require('../lib/AppError');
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
    req.flash('success', 'Booking confirmed! Pack your bags. ☀️');
    return res.redirect(`/trips/${booking._id}`);
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
    return res.redirect(back);
  }
};

exports.trips = async (req, res) => {
  const bookings = await Booking.find({ guest: req.user._id })
    .populate('listing', 'title location country images')
    .sort({ checkIn: -1 }).limit(100).lean({ virtuals: true });
  const today = todayUtc();
  const upcoming = bookings.filter((b) => b.status === 'confirmed' && new Date(b.checkOut) > today);
  const past = bookings.filter((b) => b.status === 'confirmed' && new Date(b.checkOut) <= today);
  const cancelled = bookings.filter((b) => b.status === 'cancelled');
  res.render('bookings/trips', { title: 'Your trips', upcoming: upcoming.reverse(), past, cancelled });
};

exports.show = async (req, res) => {
  const booking = await Booking.findById(req.params.id)
    .populate('listing', 'title location country images owner geometry')
    .populate('host', 'name username')
    .populate('guest', 'name username')
    .lean();
  if (!booking) throw AppError.notFound('Booking not found');
  const uid = String(req.user._id);
  if (String(booking.guest._id) !== uid && String(booking.host._id) !== uid && req.user.role !== 'admin') {
    throw AppError.notFound('Booking not found'); // don't reveal existence
  }
  res.render('bookings/show', {
    title: 'Your reservation',
    booking,
    canCancel: booking.status === 'confirmed' && new Date(booking.checkIn) > todayUtc(),
    isGuest: String(booking.guest._id) === uid,
  });
};

exports.cancel = async (req, res) => {
  try {
    await bookingService.cancel(req.params.id, req.user);
    req.flash('success', 'Reservation cancelled. Those nights are open again.');
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
  }
  res.redirect(`/trips/${req.params.id}`);
};
