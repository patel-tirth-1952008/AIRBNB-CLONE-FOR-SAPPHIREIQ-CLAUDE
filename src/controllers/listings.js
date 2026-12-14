'use strict';
const Listing = require('../models/Listing');
const listingService = require('../services/listingService');
const reviewService = require('../services/reviewService');
const bookingService = require('../services/bookingService');
const schemas = require('../validators/schemas');
const AppError = require('../lib/AppError');

function formError(req, res, view, errors, data, extra = {}) {
  res.status(400);
  return res.render(view, { title: extra.title, errors, form: data, ...extra });
}

exports.home = async (req, res) => {
  const [top, fresh] = await Promise.all([
    listingService.search({ sort: 'rating', limit: 8, page: 1 }),
    listingService.search({ sort: 'newest', limit: 4, page: 1 }),
  ]);
  res.render('home', { title: 'Find your place in the sun', top: top.items, fresh: fresh.items, total: top.total });
};

exports.index = async (req, res) => {
  const { value, error } = schemas.validate(schemas.search, req.query);
  const params = error ? { sort: 'recommended', page: 1, limit: 12, amenities: [] } : value;
  const results = await listingService.search(params);
  res.render('listings/index', { title: params.q ? `Stays in ${params.q}` : 'Explore stays', results, params });
};

exports.newForm = (req, res) => {
  res.render('listings/new', { title: 'List your place', form: { amenities: [] }, errors: [] });
};

exports.create = async (req, res) => {
  const { value, error } = schemas.validate(schemas.listing, req.body);
  if (error) return formError(req, res, 'listings/new', error, req.body, { title: 'List your place' });
  if (!req.files || !req.files.length) {
    return formError(req, res, 'listings/new', ['Please add at least one photo of your place.'], req.body, { title: 'List your place' });
  }
  const listing = await listingService.create(value, req.files, req.user);
  req.flash('success', 'Your listing is live! 🎉');
  return res.redirect(`/listings/${listing._id}`);
};

exports.show = async (req, res) => {
  const detail = await listingService.getDetail(req.params.id);
  if (!detail || (!detail.listing.isActive && String(detail.listing.owner._id) !== String(req.user?._id))) {
    throw AppError.notFound('This listing does not exist or was removed.');
  }
  const reviewable = await reviewService.reviewableBookings(req.params.id, req.user?._id);
  res.render('listings/show', {
    title: detail.listing.title,
    listing: detail.listing,
    reviews: detail.reviews,
    reviewable,
    maxNights: bookingService.MAX_NIGHTS,
    isOwner: req.user && String(detail.listing.owner._id) === String(req.user._id),
    metaDescription: detail.listing.description.slice(0, 155),
  });
};

exports.editForm = (req, res) => {
  res.render('listings/edit', { title: 'Edit listing', listing: req.listing, form: req.listing.toObject(), errors: [] });
};

exports.update = async (req, res) => {
  const { value, error } = schemas.validate(schemas.listing, req.body);
  if (error) {
    return formError(req, res, 'listings/edit', error, { ...req.body, images: req.listing.images }, { title: 'Edit listing', listing: req.listing });
  }
  const remaining = req.listing.images.filter((img) => !value.deleteImages.includes(img.filename || img.url)).length;
  if (remaining + (req.files?.length || 0) < 1) {
    return formError(req, res, 'listings/edit', ['A listing needs at least one photo.'], { ...req.body, images: req.listing.images }, { title: 'Edit listing', listing: req.listing });
  }
  await listingService.update(req.listing, value, req.files);
  req.flash('success', 'Listing updated.');
  return res.redirect(`/listings/${req.listing._id}`);
};

exports.toggleActive = async (req, res) => {
  req.listing.isActive = !req.listing.isActive;
  await req.listing.save();
  await require('../lib/cache').invalidate('listings', `listing:${req.listing._id}`);
  req.flash('success', req.listing.isActive ? 'Listing is visible to guests again.' : 'Listing paused — guests can no longer find or book it.');
  res.redirect('/host');
};

exports.destroy = async (req, res) => {
  await listingService.remove(req.listing);
  req.flash('success', 'Listing deleted.');
  res.redirect('/host');
};

exports.categories = Listing.CATEGORIES;
