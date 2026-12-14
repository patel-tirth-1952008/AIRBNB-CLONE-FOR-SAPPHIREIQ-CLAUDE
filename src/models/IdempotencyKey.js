'use strict';
const mongoose = require('mongoose');

const idempotencySchema = new mongoose.Schema({
  _id: { type: String }, // `${principal}:${key}`
  status: { type: String, enum: ['processing', 'done'], default: 'processing' },
  response: { type: mongoose.Schema.Types.Mixed },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 }, // TTL: 24h
});

module.exports = mongoose.models.IdempotencyKey || mongoose.model('IdempotencyKey', idempotencySchema);
