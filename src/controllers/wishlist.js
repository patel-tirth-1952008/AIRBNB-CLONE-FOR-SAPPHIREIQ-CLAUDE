'use strict';
const mongoose = require('mongoose');
const User = require('../models/User');
const Listing = require('../models/Listing');
const AppError = require('../lib/AppError');
const { toCard } = require('../services/listingService');

exports.index = async (req, res) => {
  const user = await User.findById(req.user._id).select('wishlist').populate({ path: 'wishlist', match: { isActive: true } }).lean();
  res.render('wishlist/index', { title: 'Wishlist', items: (user?.wishlist || []).map(toCard) });
};

/** Idempotent toggle: atomic $addToSet / $pull, so rapid clicks can never corrupt state. */
exports.toggle = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id) || !(await Listing.exists({ _id: id }))) throw AppError.notFound('Listing not found');
  const want = req.body && typeof req.body.saved === 'boolean' ? req.body.saved : null;
  const has = await User.exists({ _id: req.user._id, wishlist: id });
  const save = want === null ? !has : want;
  await User.updateOne({ _id: req.user._id }, save ? { $addToSet: { wishlist: id } } : { $pull: { wishlist: id } });
  res.json({ saved: save });
};
