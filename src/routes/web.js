'use strict';
const express = require('express');
const listings = require('../controllers/listings');
const reviews = require('../controllers/reviews');
const bookings = require('../controllers/bookings');
const users = require('../controllers/users');
const host = require('../controllers/host');
const wishlist = require('../controllers/wishlist');
const { isLoggedIn, isGuestOnly, requireRole, requireVerified, validId, isListingOwner, isReviewAuthor } = require('../middleware/auth');
const { verifyDeferred } = require('../middleware/csrf');
const { idempotent } = require('../middleware/idempotency');
const upload = require('../middleware/upload');
const limiters = require('../middleware/rateLimiters');

const router = express.Router();
const hostOnly = [isLoggedIn, requireRole('host', 'admin')];
const write = () => limiters.write;

// Pages
router.get('/', listings.home);
const config = require('../config');
router.get('/privacy', (req, res) => res.render('legal/privacy', { title: 'Privacy policy', supportEmail: config.supportEmail, updated: '14 December 2026' }));
router.get('/terms', (req, res) => res.render('legal/terms', { title: 'Terms of service', supportEmail: config.supportEmail, updated: '14 December 2026' }));

// Auth
router.get('/signup', isGuestOnly, users.signupForm);
router.post('/signup', (req, res, next) => limiters.auth(req, res, next), isGuestOnly, users.signup);
router.get('/login', isGuestOnly, users.loginForm);
router.post('/login', (req, res, next) => limiters.auth(req, res, next), isGuestOnly, users.login);
router.post('/logout', isLoggedIn, users.logout);
const authLimit = (req, res, next) => limiters.auth(req, res, next);

// Email verification & password reset
router.get('/verify-email', isLoggedIn, users.verifyPending);
router.post('/verify-email/resend', isLoggedIn, authLimit, users.resendVerification);
router.get('/verify-email/:token', users.verifyEmail);
router.get('/forgot', users.forgotForm);
router.post('/forgot', authLimit, users.forgot);
router.get('/reset/:token', users.resetForm);
router.post('/reset/:token', authLimit, users.reset);

// Google sign-in
router.get('/auth/google', authLimit, users.googleStart);
router.get('/auth/google/callback', authLimit, users.googleCallback);

// Listings
router.get('/listings', listings.index);
router.get('/listings/new', ...hostOnly, requireVerified, listings.newForm);
router.post('/listings', ...hostOnly, requireVerified, (req, res, next) => write()(req, res, next), upload.images(), verifyDeferred, idempotent, listings.create);
router.get('/listings/:id', validId(), listings.show);
router.get('/listings/:id/edit', validId(), ...hostOnly, isListingOwner, listings.editForm);
router.put('/listings/:id', validId(), ...hostOnly, (req, res, next) => write()(req, res, next), isListingOwner, upload.images(), verifyDeferred, idempotent, listings.update);
router.post('/listings/:id/toggle', validId(), ...hostOnly, isListingOwner, listings.toggleActive);
router.delete('/listings/:id', validId(), ...hostOnly, isListingOwner, listings.destroy);

// Reviews (only guests with a completed stay — enforced in the service)
router.post('/listings/:id/reviews', validId(), isLoggedIn, (req, res, next) => write()(req, res, next), idempotent, reviews.create);
router.delete('/listings/:id/reviews/:reviewId', validId(), validId('reviewId'), isLoggedIn, isReviewAuthor, reviews.destroy);

// Bookings
router.post('/listings/:id/bookings', validId(), isLoggedIn, requireVerified, (req, res, next) => write()(req, res, next), idempotent, bookings.create);
router.get('/trips', isLoggedIn, bookings.trips);
router.get('/trips/:id', validId(), isLoggedIn, bookings.show);
router.post('/trips/:id/cancel', validId(), isLoggedIn, idempotent, bookings.cancel);
router.get('/trips/:id/pay', validId(), isLoggedIn, bookings.payPage);
router.post('/trips/:id/pay/verify', validId(), isLoggedIn, bookings.verifyPayment);

// Host
router.get('/host', ...hostOnly, host.dashboard);
router.get('/host/become', isLoggedIn, host.becomeForm);
router.post('/host/become', isLoggedIn, host.become);

// Wishlist
router.get('/wishlist', isLoggedIn, wishlist.index);

module.exports = router;
