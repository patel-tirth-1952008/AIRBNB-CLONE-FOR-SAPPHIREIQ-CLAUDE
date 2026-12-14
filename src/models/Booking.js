'use strict';
const mongoose = require('mongoose');

const bookingSchema = new mongoose.Schema(
  {
    listing: { type: mongoose.Schema.Types.ObjectId, ref: 'Listing', required: true, index: true },
    guest: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    host: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    checkIn: { type: Date, required: true },
    checkOut: { type: Date, required: true },
    guests: { type: Number, required: true, min: 1, max: 32 },
    pricing: {
      nightly: { type: Number, required: true },
      nights: { type: Number, required: true },
      subtotal: { type: Number, required: true },
      cleaningFee: { type: Number, required: true },
      serviceFee: { type: Number, required: true },
      total: { type: Number, required: true },
    },
    // pending = nights held while the guest pays; expired = hold ran out unpaid.
    status: { type: String, enum: ['pending', 'confirmed', 'cancelled', 'expired'], default: 'confirmed', index: true },
    cancelledAt: { type: Date },
    holdExpiresAt: { type: Date },
    payment: {
      provider: { type: String, enum: ['razorpay', 'none'], default: 'none' },
      orderId: { type: String },
      paymentId: { type: String },
      status: { type: String, enum: ['created', 'paid', 'refunded', 'refund_failed'] },
      paidAt: { type: Date },
      refundId: { type: String },
    },
    idempotencyKey: { type: String },
  },
  { timestamps: true },
);

// A retried/double-submitted request with the same key can never create a second booking.
bookingSchema.index({ guest: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
bookingSchema.index({ listing: 1, checkIn: 1, checkOut: 1 });
bookingSchema.index({ host: 1, checkIn: -1 });
bookingSchema.index({ 'payment.orderId': 1 }, { sparse: true });
bookingSchema.index({ status: 1, holdExpiresAt: 1 });

bookingSchema.virtual('isCompleted').get(function isCompleted() {
  return this.status === 'confirmed' && this.checkOut <= new Date();
});
bookingSchema.virtual('isUpcoming').get(function isUpcoming() {
  return this.status === 'confirmed' && this.checkIn > new Date();
});

bookingSchema.set('toJSON', { virtuals: true, versionKey: false });

module.exports = mongoose.models.Booking || mongoose.model('Booking', bookingSchema);
