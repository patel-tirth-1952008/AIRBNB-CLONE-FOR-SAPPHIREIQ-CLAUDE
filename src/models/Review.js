'use strict';
const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema(
  {
    listing: { type: mongoose.Schema.Types.ObjectId, ref: 'Listing', required: true },
    author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true, trim: true, minlength: 5, maxlength: 2000 },
  },
  { timestamps: true },
);

// One review per completed stay — enforced by the database, not just the UI.
reviewSchema.index({ booking: 1 }, { unique: true });
reviewSchema.index({ listing: 1, createdAt: -1 });

reviewSchema.set('toJSON', { virtuals: true, versionKey: false });

module.exports = mongoose.models.Review || mongoose.model('Review', reviewSchema);
