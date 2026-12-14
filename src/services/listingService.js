'use strict';
const mongoose = require('mongoose');
const Listing = require('../models/Listing');
const Review = require('../models/Review');
const BookedNight = require('../models/BookedNight');
const cache = require('../lib/cache');
const geocode = require('../lib/geocode');
const storage = require('../lib/storage');
const { parseDay } = require('../lib/format');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CARD_FIELDS = 'title price location country category images avgRating reviewCount maxGuests bedrooms beds geometry createdAt';

function sortSpec(sort) {
  switch (sort) {
    case 'price_asc': return { price: 1, _id: 1 };
    case 'price_desc': return { price: -1, _id: 1 };
    case 'rating': return { avgRating: -1, reviewCount: -1, _id: 1 };
    case 'newest': return { createdAt: -1, _id: 1 };
    default: return { avgRating: -1, reviewCount: -1, createdAt: -1, _id: 1 };
  }
}

/** Faceted search with availability filtering. Results are cached per normalised query. */
async function search(params) {
  const p = { ...params, amenities: [...(params.amenities || [])].sort() };
  const cacheKey = JSON.stringify(p);
  return cache.wrap('listings', cacheKey, async () => {
    const filter = { isActive: true };
    if (p.q) {
      const rx = new RegExp(escapeRegex(p.q), 'i');
      filter.$or = [{ location: rx }, { country: rx }, { title: rx }];
    }
    if (p.category) filter.category = p.category;
    if (p.minPrice || p.maxPrice) {
      filter.price = {};
      if (p.minPrice) filter.price.$gte = Number(p.minPrice);
      if (p.maxPrice) filter.price.$lte = Number(p.maxPrice);
    }
    if (p.guests) filter.maxGuests = { $gte: Number(p.guests) };
    if (p.amenities.length) filter.amenities = { $all: p.amenities };

    const checkIn = parseDay(p.checkIn);
    const checkOut = parseDay(p.checkOut);
    if (checkIn && checkOut && checkOut > checkIn) {
      const busy = await BookedNight.distinct('listing', { date: { $gte: checkIn, $lt: checkOut } });
      if (busy.length) filter._id = { $nin: busy };
    }

    const limit = p.limit || 12;
    const page = p.page || 1;
    const [items, total] = await Promise.all([
      Listing.find(filter).select(CARD_FIELDS).sort(sortSpec(p.sort)).skip((page - 1) * limit).limit(limit).lean(),
      Listing.countDocuments(filter),
    ]);
    return {
      items: items.map(toCard),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / limit)),
    };
  });
}

function toCard(l) {
  return {
    id: String(l._id),
    title: l.title,
    price: l.price,
    location: l.location,
    country: l.country,
    category: l.category,
    image: storage.sized(l.images?.[0]?.url || '/img/placeholder.svg', 720),
    images: (l.images || []).slice(0, 4).map((i) => storage.sized(i.url, 720)),
    avgRating: l.avgRating,
    reviewCount: l.reviewCount,
    maxGuests: l.maxGuests,
    bedrooms: l.bedrooms,
    beds: l.beds,
    coords: l.geometry?.coordinates?.length === 2 ? [l.geometry.coordinates[1], l.geometry.coordinates[0]] : null,
  };
}

/** Listing detail (with host + latest reviews). Cached per listing; invalidated on any change. */
async function getDetail(id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return cache.wrap(`listing:${id}`, 'detail', async () => {
    const listing = await Listing.findOne({ _id: id }).populate('owner', 'name username avatarUrl bio createdAt').lean({ virtuals: true });
    if (!listing) return null;
    const reviews = await Review.find({ listing: id }).sort({ createdAt: -1 }).limit(30).populate('author', 'name username avatarUrl').lean();
    return JSON.parse(JSON.stringify({ listing, reviews }));
  });
}

async function buildGeometry(location, country) {
  return geocode(location, country);
}

async function create(data, files, owner) {
  const images = [];
  for (const f of files || []) images.push(await storage.save(f));
  const geometry = await buildGeometry(data.location, data.country);
  const { deleteImages, ...fields } = data;
  const listing = await Listing.create({ ...fields, images, owner: owner._id, ...(geometry && { geometry }) });
  await cache.invalidate('listings');
  return listing;
}

async function update(listing, data, files) {
  const { deleteImages = [], ...fields } = data;
  const locationChanged = fields.location !== listing.location || fields.country !== listing.country;
  Object.assign(listing, fields);

  if (deleteImages.length) {
    const removing = listing.images.filter((img) => deleteImages.includes(img.filename || img.url));
    listing.images = listing.images.filter((img) => !deleteImages.includes(img.filename || img.url));
    await Promise.all(removing.map((img) => storage.remove(img)));
  }
  const room = 8 - listing.images.length;
  for (const f of (files || []).slice(0, Math.max(0, room))) listing.images.push(await storage.save(f));

  if (locationChanged || !listing.geometry?.coordinates?.length) {
    const geometry = await buildGeometry(listing.location, listing.country);
    if (geometry) listing.geometry = geometry;
  }
  await listing.save();
  await cache.invalidate('listings', `listing:${listing._id}`);
  return listing;
}

async function remove(listing) {
  const Booking = require('../models/Booking');
  const upcoming = await Booking.exists({ listing: listing._id, status: 'confirmed', checkOut: { $gt: new Date() } });
  if (upcoming) {
    const AppError = require('../lib/AppError');
    throw AppError.conflict('This listing has upcoming confirmed bookings. Cancel them before deleting it, or pause the listing instead.');
  }
  await Promise.all(listing.images.map((img) => storage.remove(img)));
  await Promise.all([
    Review.deleteMany({ listing: listing._id }),
    BookedNight.deleteMany({ listing: listing._id }),
    require('../models/User').updateMany({ wishlist: listing._id }, { $pull: { wishlist: listing._id } }),
  ]);
  await listing.deleteOne();
  await cache.invalidate('listings', `listing:${listing._id}`);
}

module.exports = { search, getDetail, create, update, remove, toCard };
