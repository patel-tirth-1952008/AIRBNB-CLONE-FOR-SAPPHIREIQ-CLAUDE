'use strict';
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const config = require('../config');
const AppError = require('../lib/AppError');
const User = require('../models/User');
const Listing = require('../models/Listing');
const Review = require('../models/Review');

const wantsJson = (req) => req.originalUrl.startsWith('/api/') || req.xhr || (req.get('accept') || '').includes('application/json');

/** Only allow same-site relative paths as post-login redirect targets (no open redirects). */
function safeReturnTo(url) {
  return typeof url === 'string' && /^\/(?!\/|\\)[\w\-./?=&%#]*$/.test(url) ? url : null;
}

function isLoggedIn(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  if (wantsJson(req)) return next(AppError.unauthorized());
  if (req.method === 'GET') req.session.returnTo = safeReturnTo(req.originalUrl);
  req.flash('error', 'Please log in to continue.');
  return res.redirect('/login');
}

function isGuestOnly(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated()) return res.redirect('/listings');
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(AppError.unauthorized());
    if (roles.includes(req.user.role)) return next();
    if (!wantsJson(req) && roles.includes('host')) {
      req.flash('info', 'Switch to hosting to manage listings — it only takes a click.');
      return res.redirect('/host/become');
    }
    return next(AppError.forbidden());
  };
}

function validId(param = 'id') {
  return (req, _res, next) => (mongoose.isValidObjectId(req.params[param]) ? next() : next(AppError.notFound('That page could not be found')));
}

/** Ownership check: only the listing's owner (or an admin) may modify it. */
async function isListingOwner(req, _res, next) {
  const listing = await Listing.findById(req.params.id);
  if (!listing) return next(AppError.notFound('Listing not found'));
  if (String(listing.owner) !== String(req.user._id) && req.user.role !== 'admin') {
    return next(AppError.forbidden('Only the host of this listing can do that.'));
  }
  req.listing = listing;
  return next();
}

async function isReviewAuthor(req, _res, next) {
  const review = await Review.findById(req.params.reviewId);
  if (!review || String(review.listing) !== String(req.params.id)) return next(AppError.notFound('Review not found'));
  if (String(review.author) !== String(req.user._id) && req.user.role !== 'admin') {
    return next(AppError.forbidden('You can only delete your own reviews.'));
  }
  req.review = review;
  return next();
}

/**
 * Booking and hosting need a confirmed email — but only when real emails can be sent
 * (otherwise accounts start verified and this is a no-op).
 */
function requireVerified(req, res, next) {
  const mailer = require('../lib/mailer');
  if (!mailer.enabled || !req.user || req.user.emailVerified) return next();
  if (wantsJson(req)) return next(AppError.forbidden('Please confirm your email address first.'));
  req.flash('info', 'Please confirm your email address first — check your inbox, or send a new link below.');
  return res.redirect('/verify-email');
}

// ---------- JWT (stateless API auth) ----------
async function signToken(user) {
  const fresh = await User.findById(user._id).select('+tokenVersion').lean();
  return jwt.sign({ sub: String(user._id), role: user.role, tv: fresh?.tokenVersion || 0 }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
    issuer: config.appName,
    audience: 'sunstay-api',
    algorithm: 'HS256',
  });
}

/** Accepts either a session cookie (our own frontend) or `Authorization: Bearer <jwt>` (API clients). */
async function apiAuth(req, _res, next) {
  const header = req.get('authorization') || '';
  if (!/^Bearer\s/i.test(header)) return next();
  try {
    const payload = jwt.verify(header.slice(7).trim(), config.jwt.secret, { algorithms: ['HS256'], issuer: config.appName, audience: 'sunstay-api' });
    const user = await User.findById(payload.sub).select('+tokenVersion').lean();
    if (!user || (user.tokenVersion || 0) !== payload.tv) return next(AppError.unauthorized('Token revoked'));
    user.isHost = user.role === 'host' || user.role === 'admin';
    delete user.tokenVersion;
    req.user = user;
    req.isAuthenticated = () => true;
    req.authViaJwt = true;
    return next();
  } catch {
    return next(AppError.unauthorized('Invalid or expired token'));
  }
}

module.exports = { isLoggedIn, isGuestOnly, requireRole, requireVerified, validId, isListingOwner, isReviewAuthor, signToken, apiAuth, safeReturnTo, wantsJson };
