'use strict';
/**
 * One-time tokens for email verification and password reset.
 * Only a SHA-256 hash of the token is stored, so a database leak cannot be used to take over accounts.
 * Tokens are single-use (deleted when consumed) and expire automatically (TTL index).
 */
const mongoose = require('mongoose');

const authTokenSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  type: { type: String, enum: ['verify', 'reset'], required: true },
  tokenHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
});

authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.AuthToken || mongoose.model('AuthToken', authTokenSchema);
