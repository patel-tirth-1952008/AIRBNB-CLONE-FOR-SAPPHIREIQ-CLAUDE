'use strict';
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60 * 1000;
// Pre-computed hash used to equalise timing when the user does not exist (prevents user enumeration).
let DUMMY_HASH;
const dummyHash = () => (DUMMY_HASH ||= bcrypt.hashSync('timing-equaliser', 12));

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    username: { type: String, required: true, trim: true, lowercase: true, unique: true, match: /^[a-z0-9_.]{3,30}$/ },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['guest', 'host', 'admin'], default: 'guest', index: true },
    avatarUrl: { type: String, default: '' },
    bio: { type: String, maxlength: 500, default: '' },
    wishlist: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Listing' }],
    failedLogins: { type: Number, default: 0, select: false },
    lockUntil: { type: Date, select: false },
    tokenVersion: { type: Number, default: 0, select: false }, // bump to revoke all JWTs
  },
  { timestamps: true },
);

userSchema.methods.setPassword = async function setPassword(plain) {
  this.passwordHash = await bcrypt.hash(plain, 12);
};

userSchema.virtual('isHost').get(function isHost() {
  return this.role === 'host' || this.role === 'admin';
});

/**
 * Verify credentials with brute-force lockout. Returns { user } or { error }.
 * Generic error messages avoid revealing whether an account exists.
 */
userSchema.statics.authenticate = async function authenticate(identifier, password) {
  const id = String(identifier || '').toLowerCase().trim();
  const user = await this.findOne({ $or: [{ email: id }, { username: id }] }).select('+passwordHash +failedLogins +lockUntil');
  if (!user) {
    await bcrypt.compare(String(password || ''), dummyHash());
    return { error: 'Invalid username/email or password.' };
  }
  if (user.lockUntil && user.lockUntil > Date.now()) {
    const mins = Math.ceil((user.lockUntil - Date.now()) / 60000);
    return { error: `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` };
  }
  const ok = await bcrypt.compare(String(password || ''), user.passwordHash);
  if (!ok) {
    const failed = (user.failedLogins || 0) + 1;
    const update = failed >= MAX_FAILED ? { failedLogins: 0, lockUntil: new Date(Date.now() + LOCK_MS) } : { failedLogins: failed };
    await this.updateOne({ _id: user._id }, { $set: update });
    return { error: 'Invalid username/email or password.' };
  }
  if (user.failedLogins || user.lockUntil) {
    await this.updateOne({ _id: user._id }, { $set: { failedLogins: 0 }, $unset: { lockUntil: 1 } });
  }
  return { user };
};

userSchema.set('toJSON', {
  virtuals: true,
  transform(_doc, ret) {
    delete ret.passwordHash;
    delete ret.failedLogins;
    delete ret.lockUntil;
    delete ret.tokenVersion;
    delete ret.__v;
    return ret;
  },
});

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
