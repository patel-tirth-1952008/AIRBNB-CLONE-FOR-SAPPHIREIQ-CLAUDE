'use strict';
const mongoose = require('mongoose');
const Listing = require('../models/Listing');
const Booking = require('../models/Booking');
const User = require('../models/User');
const cache = require('../lib/cache');
const { todayUtc } = require('../lib/format');

/** Aggregated host statistics (cached per host, invalidated on bookings/listing changes). */
async function stats(hostId) {
  return cache.wrap(`host:${hostId}`, 'stats', async () => {
    const id = new mongoose.Types.ObjectId(String(hostId));
    const [earn] = await Booking.aggregate([
      { $match: { host: id, status: 'confirmed' } },
      {
        $group: {
          _id: null,
          revenue: { $sum: { $subtract: ['$pricing.total', '$pricing.serviceFee'] } },
          nights: { $sum: '$pricing.nights' },
          bookings: { $sum: 1 },
        },
      },
    ]);
    const monthly = await Booking.aggregate([
      { $match: { host: id, status: 'confirmed', checkIn: { $gte: new Date(Date.now() - 365 * 864e5) } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$checkIn' } }, revenue: { $sum: { $subtract: ['$pricing.total', '$pricing.serviceFee'] } } } },
      { $sort: { _id: 1 } },
    ]);
    const [rating] = await Listing.aggregate([
      { $match: { owner: id, reviewCount: { $gt: 0 } } },
      { $group: { _id: null, reviews: { $sum: '$reviewCount' }, weighted: { $sum: { $multiply: ['$avgRating', '$reviewCount'] } } } },
    ]);
    return {
      revenue: earn?.revenue || 0,
      nights: earn?.nights || 0,
      bookings: earn?.bookings || 0,
      reviews: rating?.reviews || 0,
      avgRating: rating ? Math.round((rating.weighted / rating.reviews) * 100) / 100 : 0,
      monthly,
    };
  }, 120);
}

exports.stats = stats;

exports.dashboard = async (req, res) => {
  const hostId = req.user._id;
  const today = todayUtc();
  const [listings, upcoming, s] = await Promise.all([
    Listing.find({ owner: hostId }).select('title location country price images avgRating reviewCount isActive createdAt').sort({ createdAt: -1 }).lean(),
    Booking.find({ host: hostId, status: 'confirmed', checkOut: { $gt: today } })
      .populate('listing', 'title images').populate('guest', 'name username')
      .sort({ checkIn: 1 }).limit(25).lean(),
    stats(hostId),
  ]);
  res.render('host/dashboard', { title: 'Host dashboard', listings, upcoming, stats: s });
};

exports.becomeForm = (req, res) => res.render('host/become', { title: 'Become a host' });

exports.become = async (req, res) => {
  if (req.user.role === 'guest') await User.updateOne({ _id: req.user._id }, { $set: { role: 'host' } });
  req.flash('success', "You're now a host! Let's list your first place.");
  res.redirect('/listings/new');
};
