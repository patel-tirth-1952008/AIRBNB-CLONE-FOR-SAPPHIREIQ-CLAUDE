'use strict';
/**
 * One document per (listing, night) that is occupied.
 * The UNIQUE compound index is the database-level guarantee against double-booking:
 * even if two requests race past every application check, only one can insert a given night.
 */
const mongoose = require('mongoose');

const bookedNightSchema = new mongoose.Schema({
  listing: { type: mongoose.Schema.Types.ObjectId, ref: 'Listing', required: true },
  date: { type: Date, required: true }, // UTC midnight of the night
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
});

bookedNightSchema.index({ listing: 1, date: 1 }, { unique: true });

module.exports = mongoose.models.BookedNight || mongoose.model('BookedNight', bookedNightSchema);
