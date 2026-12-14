'use strict';
const passport = require('passport');
const User = require('../models/User');
const schemas = require('../validators/schemas');
const { safeReturnTo } = require('../middleware/auth');

// One message for "email taken" and "username taken": don't confirm which emails have accounts.
// (Full protection would need email verification; this removes the explicit confirmation.)
const SIGNUP_TAKEN = "We couldn't create an account with those details. Try a different username, or log in if you already have an account.";

exports.signupForm = (req, res) => res.render('users/signup', { title: 'Create your account', form: { role: req.query.host ? 'host' : 'guest' }, errors: [] });
exports.loginForm = (req, res) => {
  const next = safeReturnTo(req.query.next);
  if (next) req.session.returnTo = next;
  res.render('users/login', { title: 'Log in', form: {}, errors: [] });
};

function logIn(req, user) {
  const returnTo = safeReturnTo(req.session.returnTo);
  return new Promise((resolve, reject) => {
    // passport regenerates the session on login (session-fixation protection)
    req.login(user, (err) => (err ? reject(err) : resolve(returnTo)));
  });
}

exports.signup = async (req, res) => {
  const { value, error } = schemas.validate(schemas.signup, req.body);
  const form = { ...req.body, password: '' };
  if (error) return res.status(400).render('users/signup', { title: 'Create your account', form, errors: error });

  const exists = await User.exists({ $or: [{ email: value.email }, { username: value.username }] });
  if (exists) {
    return res.status(409).render('users/signup', { title: 'Create your account', form, errors: [SIGNUP_TAKEN] });
  }
  const user = new User({ name: value.name, username: value.username, email: value.email, role: value.role });
  await user.setPassword(value.password);
  try {
    await user.save();
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).render('users/signup', { title: 'Create your account', form, errors: [SIGNUP_TAKEN] });
    }
    throw err;
  }
  const returnTo = await logIn(req, user);
  req.flash('success', `Welcome to SunStay, ${user.name.split(' ')[0]}! ☀️`);
  return res.redirect(returnTo || (user.role === 'host' ? '/host' : '/listings'));
};

exports.login = (req, res, next) => {
  const { error } = schemas.validate(schemas.login, req.body);
  if (error) return res.status(400).render('users/login', { title: 'Log in', form: { identifier: req.body.identifier }, errors: error });
  return passport.authenticate('local', async (err, user, info) => {
    if (err) return next(err);
    if (!user) {
      return res.status(401).render('users/login', { title: 'Log in', form: { identifier: req.body.identifier }, errors: [info?.message || 'Invalid credentials.'] });
    }
    try {
      const returnTo = await logIn(req, user);
      req.flash('success', `Welcome back, ${user.name.split(' ')[0]}!`);
      return res.redirect(returnTo || '/listings');
    } catch (e) {
      return next(e);
    }
  })(req, res, next);
};

exports.logout = (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    req.flash('success', 'You have been logged out. See you soon!');
    return res.redirect('/');
  });
};
