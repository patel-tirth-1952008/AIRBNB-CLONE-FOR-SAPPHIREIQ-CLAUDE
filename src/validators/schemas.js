'use strict';
const Joi = require('joi');
const sanitizeHtml = require('sanitize-html');
const { CATEGORIES, AMENITIES } = require('../models/Listing');

/** Strip ALL html from free text — EJS escapes on output too, this is defence in depth. */
const clean = (value) => sanitizeHtml(value, { allowedTags: [], allowedAttributes: {} }).replace(/&amp;/g, '&').trim();
const text = (min, max) => Joi.string().trim().min(min).max(max).custom((v) => clean(v), 'sanitize');

const listing = Joi.object({
  title: text(5, 100).required(),
  description: text(20, 5000).required(),
  price: Joi.number().integer().min(1).max(1_000_000).required(),
  cleaningFee: Joi.number().integer().min(0).max(100_000).default(0),
  location: text(2, 120).required(),
  country: text(2, 60).required(),
  category: Joi.string().valid(...CATEGORIES).required(),
  maxGuests: Joi.number().integer().min(1).max(32).required(),
  bedrooms: Joi.number().integer().min(0).max(50).default(1),
  beds: Joi.number().integer().min(1).max(50).default(1),
  baths: Joi.number().min(0).max(50).default(1),
  amenities: Joi.array().items(Joi.string().valid(...AMENITIES)).single().unique().default([]),
  deleteImages: Joi.array().items(Joi.string().max(200)).single().default([]),
});

const review = Joi.object({
  rating: Joi.number().integer().min(1).max(5).required().messages({ 'any.required': 'Please choose a star rating.' }),
  comment: text(5, 2000).required(),
  booking: Joi.string().hex().length(24).required(),
});

const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

const booking = Joi.object({
  checkIn: isoDate.required(),
  checkOut: isoDate.required(),
  guests: Joi.number().integer().min(1).max(32).required(),
});

const passwordRule = Joi.string().min(8).max(128)
  .pattern(/[A-Za-z]/, 'letter').pattern(/\d/, 'number')
  .messages({ 'string.pattern.name': 'Password must contain at least one letter and one number.' });

const signup = Joi.object({
  name: text(2, 60).required(),
  username: Joi.string().trim().lowercase().pattern(/^[a-z0-9_.]{3,30}$/).required()
    .messages({ 'string.pattern.base': 'Username must be 3-30 characters: letters, numbers, "_" or "."' }),
  email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(254).required(),
  password: passwordRule.required(),
  role: Joi.string().valid('guest', 'host').default('guest'),
});

const login = Joi.object({
  identifier: Joi.string().trim().max(254).required(),
  password: Joi.string().max(128).required(),
});

const search = Joi.object({
  q: Joi.string().trim().max(100).allow(''),
  category: Joi.string().valid(...CATEGORIES).allow(''),
  minPrice: Joi.number().integer().min(0).max(1_000_000).allow(''),
  maxPrice: Joi.number().integer().min(0).max(1_000_000).allow(''),
  guests: Joi.number().integer().min(1).max(32).allow(''),
  checkIn: isoDate.allow(''),
  checkOut: isoDate.allow(''),
  amenities: Joi.array().items(Joi.string().valid(...AMENITIES)).single().default([]),
  sort: Joi.string().valid('recommended', 'price_asc', 'price_desc', 'rating', 'newest').default('recommended'),
  page: Joi.number().integer().min(1).max(500).default(1),
  limit: Joi.number().integer().min(1).max(48).default(12),
}).unknown(true);

function validate(schema, data) {
  const { value, error } = schema.validate(data, { abortEarly: false, stripUnknown: true, convert: true });
  if (error) {
    const messages = [...new Set(error.details.map((d) => d.message.replace(/["]/g, '')))];
    return { error: messages };
  }
  return { value };
}

module.exports = { listing, review, booking, signup, login, search, validate, passwordRule };
