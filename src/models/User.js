'use strict';
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const loginGuard = require('../lib/loginGuard');

// Pre-computed hash used to equalise timing when the user does not exist (prevents user enumeration).
let DUMMY_HASH;
const dummyHash = () => (DUMMY_HASH ||= bcrypt.hashSync('timing-equaliser', 12));

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    username: { type: String, required: true, trim: true, lowercase: true, unique: true, match: /^[a-z0-9_.]{3,30}$/ },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true, maxlength: 254 },
    passwordHash: { type: String, select: false }, // absent for Google-only accounts
    emailVerified: { type: Boolean, default: false },
    googleId: { type: String, select: false },
    passwordChangedAt: { type: Date },
    role: { type: String, enum: ['guest', 'host', 'admin'], default: 'guest', index: true },
    avatarUrl: { type: String, default: '' },
    bio: { type: String, maxlength: 500, default: '' },
    wishlist: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Listing' }],
    tokenVersion: { type: Number, default: 0, select: false }, // bump to revoke all JWTs
  },
  { timestamps: true },
);

userSchema.index({ googleId: 1 }, { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } });

userSchema.methods.setPassword = async function setPassword(plain) {
  this.passwordHash = await bcrypt.hash(plain, 12);
};

userSchema.virtual('isHost').get(function isHost() {
  return this.role === 'host' || this.role === 'admin';
});

/**
 * Verify credentials. Returns { user } or { error }.
 * `req` (when given) enables per-(account, IP) brute-force blocking — see lib/loginGuard.js.
 * Generic error messages and a dummy hash for unknown users avoid revealing whether an account exists.
 */
userSchema.statics.authenticate = async function authenticate(identifier, password, req) {
  const id = String(identifier || '').toLowerCase().trim();
  const user = await this.findOne({ $or: [{ email: id }, { username: id }] }).select('+passwordHash');
  // Key by account id when it exists, so switching between email and username shares one counter.
  const account = user ? String(user._id) : `unknown:${id}`;
  if (req) {
    const blocked = await loginGuard.check(account, req);
    if (blocked) return { error: blocked };
  }
  const ok = user && user.passwordHash
    ? await bcrypt.compare(String(password || ''), user.passwordHash)
    : (await bcrypt.compare(String(password || ''), dummyHash()), false);
  if (!ok) {
    if (req) await loginGuard.fail(account, req);
    return { error: 'Invalid username/email or password.' };
  }
  if (req) await loginGuard.succeed(account, req);
  return { user };
};

userSchema.set('toJSON', {
  virtuals: true,
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.failedLogins;
    delete ret.lockUntil;
    delete ret.tokenVersion;
    delete ret.googleId;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
