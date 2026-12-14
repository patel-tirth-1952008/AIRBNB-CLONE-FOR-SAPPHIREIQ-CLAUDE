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
