'use strict';
const crypto = require('crypto');
const User = require('../models/User');
const AuthToken = require('../models/AuthToken');
const mailer = require('../lib/mailer');
const emails = require('../lib/emails');
const logger = require('../lib/logger');

const TTL = { verify: 24 * 60 * 60 * 1000, reset: 30 * 60 * 1000 };
const hash = (raw) => crypto.createHash('sha256').update(String(raw)).digest('hex');

async function issueToken(userId, type) {
  const raw = crypto.randomBytes(32).toString('base64url');
  await AuthToken.deleteMany({ user: userId, type }); // only the newest link works
  await AuthToken.create({ user: userId, type, tokenHash: hash(raw), expiresAt: new Date(Date.now() + TTL[type]) });
  return raw;
}

/** Single-use: atomically deletes the token. Returns the user id or null (unknown/expired/used). */
async function consumeToken(raw, type) {
  if (!raw || !/^[A-Za-z0-9_-]{20,100}$/.test(raw)) return null;
  const doc = await AuthToken.findOneAndDelete({ tokenHash: hash(raw), type, expiresAt: { $gt: new Date() } });
  return doc ? doc.user : null;
}

async function sendVerification(user) {
  if (!mailer.enabled) return false;
  const token = await issueToken(user._id, 'verify');
  return mailer.send(emails.verifyEmail(user, token));
}

async function verifyEmail(raw) {
  const userId = await consumeToken(raw, 'verify');
  if (!userId) return null;
  return User.findByIdAndUpdate(userId, { $set: { emailVerified: true } }, { returnDocument: 'after' });
}

/**
 * Always behaves the same whether or not the email exists (no account enumeration):
 * the caller shows one generic message and the work happens in the background.
 */
function requestPasswordReset(email) {
  const address = String(email || '').trim().toLowerCase();
  setImmediate(async () => {
    try {
      const user = await User.findOne({ email: address });
      if (!user) return;
      const token = await issueToken(user._id, 'reset');
      await mailer.send(emails.resetPassword(user, token));
    } catch (err) {
      logger.error({ err: err.message }, 'password reset email failed');
    }
  });
}

async function resetPassword(raw, newPassword) {
  const userId = await consumeToken(raw, 'reset');
  if (!userId) return null;
  const user = await User.findById(userId);
  if (!user) return null;
  await user.setPassword(newPassword);
  user.passwordChangedAt = new Date(); // signs out every existing session (see app.js)
  user.emailVerified = true; // they proved they control the inbox
  await user.save();
  await User.updateOne({ _id: user._id }, { $inc: { tokenVersion: 1 } }); // revokes all API tokens
  await AuthToken.deleteMany({ user: user._id, type: 'reset' });
  return user;
}

function usernameFrom(email) {
  const base = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9_.]/g, '').slice(0, 20) || 'guest';
  return (base.length < 3 ? `${base}user` : base) + '_' + crypto.randomBytes(3).toString('hex');
}

/**
 * Google sign-in: find by Google id, else link to an existing account with the same email
 * (only when Google says the email is verified), else create a new verified guest account.
 */
async function findOrCreateGoogleUser(profile) {
  const googleId = String(profile.id);
  const emailEntry = (profile.emails || [])[0] || {};
  const email = String(emailEntry.value || '').toLowerCase();
  const emailVerified = emailEntry.verified === true || emailEntry.verified === 'true' || profile._json?.email_verified === true;
  if (!email) throw Object.assign(new Error('Your Google account has no email address.'), { expose: true, status: 400 });

  const byGoogle = await User.findOne({ googleId });
  if (byGoogle) return byGoogle;

  const byEmail = await User.findOne({ email });
  if (byEmail) {
    if (!emailVerified) throw Object.assign(new Error('Please verify your email with Google first, or log in with your password.'), { expose: true, status: 400 });
    byEmail.googleId = googleId;
    byEmail.emailVerified = true;
    await byEmail.save();
    return byEmail;
  }

  const name = String(profile.displayName || email.split('@')[0]).slice(0, 60);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await User.create({ name, username: usernameFrom(email), email, googleId, emailVerified, role: 'guest' });
    } catch (err) {
      if (err.code !== 11000 || attempt === 2) throw err; // username clash -> retry with a new suffix
    }
  }
  return null;
}

module.exports = { issueToken, consumeToken, sendVerification, verifyEmail, requestPasswordReset, resetPassword, findOrCreateGoogleUser };
