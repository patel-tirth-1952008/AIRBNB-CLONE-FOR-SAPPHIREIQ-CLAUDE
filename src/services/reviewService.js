'use strict';
const mongoose = require('mongoose');
const Review = require('../models/Review');
const Booking = require('../models/Booking');
const Listing = require('../models/Listing');
const AppError = require('../lib/AppError');
const cache = require('../lib/cache');

/** Review aggregation: recompute average + count from the source of truth. */
async function recompute(listingId) {
  const [agg] = await Review.aggregate([
    { $match: { listing: new mongoose.Types.ObjectId(String(listingId)) } },
    { $group: { _id: '$listing', avg: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);
  await Listing.updateOne(
    { _id: listingId },
    { $set: { avgRating: agg ? Math.round(agg.avg * 100) / 100 : 0, reviewCount: agg ? agg.count : 0 } },
  );
  await cache.invalidate('listings', `listing:${listingId}`);
}

/** Completed, confirmed stays by this user at this listing that have not been reviewed yet. */
async function reviewableBookings(listingId, userId) {
  if (!userId) return [];
  const bookings = await Booking.find({ listing: listingId, guest: userId, status: 'confirmed', checkOut: { $lte: new Date() } })
    .select('checkIn checkOut').sort({ checkOut: -1 }).lean();
  if (!bookings.length) return [];
  const reviewed = new Set((await Review.find({ booking: { $in: bookings.map((b) => b._id) } }).select('booking').lean()).map((r) => String(r.booking)));
  return bookings.filter((b) => !reviewed.has(String(b._id)));
}

async function create(listingId, user, { rating, comment, booking: bookingId }) {
  const booking = await Booking.findById(bookingId).lean();
  if (!booking || String(booking.listing) !== String(listingId) || String(booking.guest) !== String(user._id)) {
    throw AppError.forbidden('You can only review places you have stayed at.');
  }
  if (booking.status !== 'confirmed' || booking.checkOut > new Date()) {
    throw AppError.badRequest('You can leave a review after your stay is complete.');
  }
  try {
    const review = await Review.create({ listing: listingId, author: user._id, booking: bookingId, rating, comment });
    await recompute(listingId);
    return review;
  } catch (err) {
    if (err && err.code === 11000) throw AppError.conflict('You have already reviewed this stay.');
    throw err;
  }
}

async function remove(review) {
  await review.deleteOne();
  await recompute(review.listing);
}

module.exports = { create, remove, recompute, reviewableBookings };
