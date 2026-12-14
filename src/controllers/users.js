'use strict';
const passport = require('passport');
const Joi = require('joi');
const User = require('../models/User');
const schemas = require('../validators/schemas');
const authService = require('../services/authService');
const mailer = require('../lib/mailer');
const config = require('../config');
const { safeReturnTo } = require('../middleware/auth');

// One message for "email taken" and "username taken": don't confirm which emails have accounts.
const SIGNUP_TAKEN = "We couldn't create an account with those details. Try a different username, or log in if you already have an account.";
const RESET_SENT = "If an account exists for that email, we've sent a link to reset your password. It expires in 30 minutes.";

const signupPage = (res, status, form, errors) => res.status(status).render('users/signup', { title: 'Create your account', form, errors, googleEnabled: config.google.enabled });
const loginPage = (res, status, form, errors) => res.status(status).render('users/login', { title: 'Log in', form, errors, googleEnabled: config.google.enabled });

exports.signupForm = (req, res) => signupPage(res, 200, { role: req.query.host ? 'host' : 'guest' }, []);
exports.loginForm = (req, res) => {
  const next = safeReturnTo(req.query.next);
  if (next) req.session.returnTo = next;
  loginPage(res, 200, {}, []);
};

function logIn(req, user) {
  const returnTo = safeReturnTo(req.session.returnTo);
  return new Promise((resolve, reject) => {
    // passport regenerates the session on login (session-fixation protection)
    req.login(user, (err) => {
      if (err) return reject(err);
      req.session.authAt = Date.now(); // compared with passwordChangedAt to end old sessions
      return resolve(returnTo);
    });
  });
}
exports.logIn = logIn;

exports.signup = async (req, res) => {
  const { value, error } = schemas.validate(schemas.signup, req.body);
  const form = { ...req.body, password: '' };
  if (error) return signupPage(res, 400, form, error);

  const exists = await User.exists({ $or: [{ email: value.email }, { username: value.username }] });
  if (exists) return signupPage(res, 409, form, [SIGNUP_TAKEN]);

  // Without an email provider there's nothing to verify with, so accounts start verified.
  const user = new User({ name: value.name, username: value.username, email: value.email, role: value.role, emailVerified: !mailer.enabled });
  await user.setPassword(value.password);
  try {
    await user.save();
  } catch (err) {
    if (err.code === 11000) return signupPage(res, 409, form, [SIGNUP_TAKEN]);
    throw err;
  }
  const returnTo = await logIn(req, user);
  const first = user.name.split(' ')[0];
  if (mailer.enabled) {
    await authService.sendVerification(user);
    req.flash('info', `Welcome, ${first}! We've sent a confirmation link to ${user.email}. Confirm it to book or host.`);
  } else {
    req.flash('success', `Welcome to SunStay, ${first}! ☀️`);
  }
  return res.redirect(returnTo || (user.role === 'host' ? '/host' : '/listings'));
};

exports.login = (req, res, next) => {
  const { error } = schemas.validate(schemas.login, req.body);
  if (error) return loginPage(res, 400, { identifier: req.body.identifier }, error);
  return passport.authenticate('local', async (err, user, info) => {
    if (err) return next(err);
    if (!user) return loginPage(res, 401, { identifier: req.body.identifier }, [info?.message || 'Invalid credentials.']);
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

// ---------- Email verification ----------
exports.verifyPending = (req, res) => {
  if (req.user.emailVerified || !mailer.enabled) return res.redirect('/listings');
  return res.render('users/verify', { title: 'Confirm your email' });
};

exports.resendVerification = async (req, res) => {
  if (!req.user.emailVerified && mailer.enabled) {
    const user = await User.findById(req.user._id);
    await authService.sendVerification(user);
  }
  req.flash('info', `We've sent a new confirmation link to ${req.user.email}.`);
  res.redirect('/verify-email');
};

exports.verifyEmail = async (req, res) => {
  const user = await authService.verifyEmail(req.params.token);
  if (!user) {
    req.flash('error', 'That confirmation link is invalid or has expired. Log in and request a new one.');
    return res.redirect(req.user ? '/verify-email' : '/login');
  }
  req.flash('success', 'Email confirmed — you can now book and host. ☀️');
  return res.redirect(req.user ? '/listings' : '/login');
};

// ---------- Password reset ----------
exports.forgotForm = (req, res) => res.render('users/forgot', { title: 'Reset your password', sent: false, errors: [] });

exports.forgot = (req, res) => {
  const { value, error } = schemas.validate(Joi.object({ email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(254).required() }), req.body);
  if (error) return res.status(400).render('users/forgot', { title: 'Reset your password', sent: false, errors: ['Please enter a valid email address.'] });
  authService.requestPasswordReset(value.email);
  return res.render('users/forgot', { title: 'Check your inbox', sent: true, message: RESET_SENT, errors: [] });
};

exports.resetForm = (req, res) => res.render('users/reset', { title: 'Choose a new password', token: req.params.token, errors: [] });

exports.reset = async (req, res) => {
  const { value, error } = schemas.validate(Joi.object({ password: schemas.passwordRule.required(), confirm: Joi.string().required() }), req.body);
  const page = (status, errors) => res.status(status).render('users/reset', { title: 'Choose a new password', token: req.params.token, errors });
  if (error) return page(400, error);
  if (value.password !== value.confirm) return page(400, ['The two passwords do not match.']);
  const user = await authService.resetPassword(req.params.token, value.password);
  if (!user) {
    req.flash('error', 'That reset link is invalid, expired or already used. Please request a new one.');
    return res.redirect('/forgot');
  }
  if (req.user) await new Promise((r) => req.logout(() => r()));
  req.flash('success', 'Password updated. Please log in with your new password — other devices have been signed out.');
  return res.redirect('/login');
};

// ---------- Google sign-in ----------
exports.googleStart = (req, res, next) => {
  if (!config.google.enabled) return res.redirect('/login');
  const next2 = safeReturnTo(req.query.next);
  if (next2) req.session.returnTo = next2;
  return passport.authenticate('google', { scope: ['profile', 'email'], prompt: 'select_account' })(req, res, next);
};

exports.googleCallback = (req, res, next) => {
  if (!config.google.enabled) return res.redirect('/login');
  return passport.authenticate('google', async (err, user) => {
    if (err || !user) {
      req.flash('error', (err && err.expose && err.message) || 'Google sign-in was cancelled or failed. Please try again.');
      return res.redirect('/login');
    }
    try {
      const returnTo = await logIn(req, user);
      req.flash('success', `Welcome, ${user.name.split(' ')[0]}! ☀️`);
      return res.redirect(returnTo || '/listings');
    } catch (e) {
      return next(e);
    }
  })(req, res, next);
};
