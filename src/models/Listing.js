'use strict';
const mongoose = require('mongoose');

const CATEGORIES = ['beach', 'mountains', 'cabins', 'city', 'countryside', 'lakefront', 'castles', 'camping', 'tropical', 'arctic', 'design', 'pools'];
const AMENITIES = ['wifi', 'kitchen', 'parking', 'pool', 'ac', 'heating', 'washer', 'tv', 'workspace', 'hot_tub', 'gym', 'pets', 'breakfast', 'fireplace', 'ev_charger', 'beach_access'];

const imageSchema = new mongoose.Schema(
  {
    url: { type: String, required: true },
    filename: { type: String, default: '' },
    provider: { type: String, enum: ['cloudinary', 'local', 'external'], default: 'external' },
  },
  { _id: false },
);

const listingSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, minlength: 5, maxlength: 100 },
    description: { type: String, required: true, trim: true, minlength: 20, maxlength: 5000 },
    images: { type: [imageSchema], validate: [(v) => v.length <= 8, 'At most 8 images'] },
    price: { type: Number, required: true, min: 1, max: 1_000_000 },
    cleaningFee: { type: Number, default: 0, min: 0, max: 100_000 },
    location: { type: String, required: true, trim: true, maxlength: 120 },
    country: { type: String, required: true, trim: true, maxlength: 60 },
    geometry: {
      type: { type: String, enum: ['Point'], default: undefined },
      coordinates: { type: [Number], default: undefined }, // [lng, lat]
    },
    category: { type: String, enum: CATEGORIES, required: true, index: true },
    amenities: [{ type: String, enum: AMENITIES }],
    maxGuests: { type: Number, required: true, min: 1, max: 32 },
    bedrooms: { type: Number, default: 1, min: 0, max: 50 },
    beds: { type: Number, default: 1, min: 1, max: 50 },
    baths: { type: Number, default: 1, min: 0, max: 50 },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    avgRating: { type: Number, default: 0, min: 0, max: 5 },
    reviewCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

listingSchema.index({ title: 'text', location: 'text', country: 'text', description: 'text' }, { weights: { location: 10, country: 8, title: 5, description: 1 }, name: 'listing_text' });
listingSchema.index({ geometry: '2dsphere' }, { sparse: true });
listingSchema.index({ isActive: 1, category: 1, price: 1 });
listingSchema.index({ isActive: 1, createdAt: -1 });
listingSchema.index({ isActive: 1, avgRating: -1 });

listingSchema.virtual('coverImage').get(function coverImage() {
  return this.images && this.images[0] ? this.images[0].url : '/img/placeholder.svg';
});

listingSchema.set('toJSON', { virtuals: true, versionKey: false });

listingSchema.statics.CATEGORIES = CATEGORIES;
listingSchema.statics.AMENITIES = AMENITIES;

module.exports = mongoose.models.Listing || mongoose.model('Listing', listingSchema);
module.exports.CATEGORIES = CATEGORIES;
module.exports.AMENITIES = AMENITIES;
