'use strict';
const reviewService = require('../services/reviewService');
const schemas = require('../validators/schemas');

exports.create = async (req, res) => {
  const { value, error } = schemas.validate(schemas.review, req.body);
  if (error) {
    req.flash('error', error.join(' '));
    return res.redirect(`/listings/${req.params.id}#reviews`);
  }
  try {
    await reviewService.create(req.params.id, req.user, value);
    req.flash('success', 'Thanks for sharing your experience!');
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('error', err.message);
  }
  return res.redirect(`/listings/${req.params.id}#reviews`);
};

exports.destroy = async (req, res) => {
  await reviewService.remove(req.review);
  req.flash('success', 'Review deleted.');
  res.redirect(`/listings/${req.params.id}#reviews`);
};
