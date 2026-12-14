'use strict';
const passport = require('passport');
const { Strategy: LocalStrategy } = require('passport-local');
const User = require('../models/User');

passport.use(
  new LocalStrategy({ usernameField: 'identifier', passwordField: 'password', passReqToCallback: true }, async (req, identifier, password, done) => {
    try {
      const { user, error } = await User.authenticate(identifier, password, req);
      if (error) return done(null, false, { message: error });
      return done(null, user);
    } catch (err) {
      return done(err);
    }
  }),
);

// Google sign-in (only when GOOGLE_CLIENT_ID/SECRET are configured).
const config = require('./index');
if (config.google.enabled) {
  const { Strategy: GoogleStrategy } = require('passport-google-oauth20');
  const authService = require('../services/authService');
  passport.use(new GoogleStrategy({
    clientID: config.google.clientId,
    clientSecret: config.google.clientSecret,
    callbackURL: `${config.appUrl}/auth/google/callback`,
    state: true, // CSRF protection for the OAuth redirect (stored in the session)
  }, async (_accessToken, _refreshToken, profile, done) => {
    try {
      return done(null, await authService.findOrCreateGoogleUser(profile));
    } catch (err) {
      return done(err);
    }
  }));
}

passport.serializeUser((user, done) => done(null, String(user._id)));

passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findById(id).lean({ virtuals: false });
    if (!user) return done(null, false);
    user.isHost = user.role === 'host' || user.role === 'admin';
    return done(null, user);
  } catch (err) {
    return done(err);
  }
});

module.exports = passport;
