'use strict';
/**
 * REST API v1 — consumed by the site's own front-end (live search, availability, quotes,
 * wishlist) and usable by external clients with a JWT (`POST /api/v1/auth/token`).
 */
const express = require('express');
const Booking = require('../models/Booking');
const Review = require('../models/Review');
const User = require('../models/User');
const listingService = require('../services/listingService');
const bookingService = require('../services/bookingService');
const reviewService = require('../services/reviewService');
const hostController = require('../controllers/host');
const wishlist = require('../controllers/wishlist');
const schemas = require('../validators/schemas');
const AppError = require('../lib/AppError');
const { isLoggedIn, requireRole, requireVerified, validId, isListingOwner, isReviewAuthor, signToken, apiAuth } = require('../middleware/auth');
const { verifyDeferred } = require('../middleware/csrf');
const { idempotent } = require('../middleware/idempotency');
const upload = require('../middleware/upload');
const payments = require('../lib/payments');
const limiters = require('../middleware/rateLimiters');

const router = express.Router();
router.use(apiAuth);
router.use((req, res, next) => limiters.api(req, res, next));

/** Public, user-agnostic GETs are CDN-cacheable for a short time. */
const publicCache = (seconds) => (req, res, next) => {
  res.set('Cache-Control', `public, max-age=${seconds}, s-maxage=${seconds * 2}, stale-while-revalidate=${seconds * 4}`);
  next();
};
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

const parse = (schema, data) => {
  const { value, error } = schemas.validate(schema, data);
  if (error) throw AppError.badRequest(error.join(' '), error);
  return value;
};

// ---------- Auth ----------
router.post('/auth/token', (req, res, next) => limiters.auth(req, res, next), noStore, async (req, res) => {
  const { identifier, password } = parse(schemas.login, req.body);
  const { user, error } = await User.authenticate(identifier, password, req);
  if (error) throw AppError.unauthorized(error);
  res.json({ token: await signToken(user), tokenType: 'Bearer', user: user.toJSON() });
});
router.get('/auth/me', noStore, isLoggedIn, (req, res) => res.json({ user: req.user }));
// Revoke every API token for this user (bumps tokenVersion, which apiAuth checks on each request).
router.post('/auth/logout', noStore, isLoggedIn, async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  res.status(204).end();
});

// ---------- Listings ----------
router.get('/listings', publicCache(30), async (req, res) => {
  const params = parse(schemas.search, req.query);
  res.json(await listingService.search(params));
});

router.get('/listings/:id', validId(), publicCache(30), async (req, res) => {
  const detail = await listingService.getDetail(req.params.id);
  if (!detail || !detail.listing.isActive) throw AppError.notFound('Listing not found');
  res.json(detail);
});

router.post('/listings', noStore, isLoggedIn, requireRole('host', 'admin'), requireVerified, upload.images(), verifyDeferred, idempotent, async (req, res) => {
  const value = parse(schemas.listing, req.body);
  const listing = await listingService.create(value, req.files, req.user);
  res.status(201).json({ listing });
});

router.put('/listings/:id', validId(), noStore, isLoggedIn, requireRole('host', 'admin'), isListingOwner, upload.images(), verifyDeferred, async (req, res) => {
  const value = parse(schemas.listing, req.body);
  res.json({ listing: await listingService.update(req.listing, value, req.files) });
});

router.delete('/listings/:id', validId(), noStore, isLoggedIn, requireRole('host', 'admin'), isListingOwner, async (req, res) => {
  await listingService.remove(req.listing);
  res.status(204).end();
});

// ---------- Availability & booking ----------
router.get('/listings/:id/availability', validId(), noStore, async (req, res) => {
  res.json({ booked: await bookingService.bookedDates(req.params.id), maxNights: bookingService.MAX_NIGHTS });
});

router.post('/listings/:id/quote', validId(), noStore, async (req, res) => {
  const detail = await listingService.getDetail(req.params.id);
  if (!detail || !detail.listing.isActive) throw AppError.notFound('Listing not found');
  const input = parse(schemas.booking, req.body);
  const q = bookingService.quote(detail.listing, input);
  const available = await bookingService.isAvailable(req.params.id, q.checkIn, q.checkOut);
  res.json({ available, pricing: q.pricing });
});

router.post('/listings/:id/bookings', validId(), noStore, isLoggedIn, requireVerified, (req, res, next) => limiters.write(req, res, next), idempotent, async (req, res) => {
  const input = parse(schemas.booking, req.body);
  const { booking, replayed } = await bookingService.create({
    listingId: req.params.id, guest: req.user, input, idempotencyKey: req.get('idempotency-key') || req.body._idem,
  });
  const payment = booking.status === 'pending' && booking.payment?.orderId
    ? { provider: 'razorpay', keyId: payments.keyId, orderId: booking.payment.orderId, amount: Math.round(booking.pricing.total * 100), currency: 'INR', holdExpiresAt: booking.holdExpiresAt }
    : undefined;
  res.status(replayed ? 200 : 201).json({ booking, ...(payment && { payment }) });
});

router.get('/bookings', noStore, isLoggedIn, async (req, res) => {
  const bookings = await Booking.find({ guest: req.user._id }).populate('listing', 'title location country').sort({ checkIn: -1 }).limit(100).lean({ virtuals: true });
  res.json({ bookings });
});

router.post('/bookings/:id/pay/verify', validId(), noStore, isLoggedIn, async (req, res) => {
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body || {};
  if (![orderId, paymentId, signature].every((v) => typeof v === 'string' && /^[A-Za-z0-9_]{1,100}$/.test(v))) throw AppError.badRequest('Invalid payment details.');
  res.json({ booking: await bookingService.confirmPayment({ bookingId: req.params.id, orderId, paymentId, signature, source: 'checkout', user: req.user }) });
});

router.post('/bookings/:id/cancel', validId(), noStore, isLoggedIn, async (req, res) => {
  res.json({ booking: await bookingService.cancel(req.params.id, req.user) });
});

// ---------- Reviews ----------
router.get('/listings/:id/reviews', validId(), publicCache(30), async (req, res) => {
  const reviews = await Review.find({ listing: req.params.id }).sort({ createdAt: -1 }).limit(50).populate('author', 'name username').lean();
  res.json({ reviews });
});

router.post('/listings/:id/reviews', validId(), noStore, isLoggedIn, idempotent, async (req, res) => {
  const value = parse(schemas.review, req.body);
  res.status(201).json({ review: await reviewService.create(req.params.id, req.user, value) });
});

router.delete('/listings/:id/reviews/:reviewId', validId(), validId('reviewId'), noStore, isLoggedIn, isReviewAuthor, async (req, res) => {
  await reviewService.remove(req.review);
  res.status(204).end();
});

// ---------- Wishlist & host ----------
router.post('/wishlist/:id', validId(), noStore, isLoggedIn, wishlist.toggle);
router.get('/host/stats', noStore, isLoggedIn, requireRole('host', 'admin'), async (req, res) => {
  res.json(await hostController.stats(req.user._id));
});

router.use((req, _res, next) => next(AppError.notFound('Endpoint not found')));

module.exports = router;
