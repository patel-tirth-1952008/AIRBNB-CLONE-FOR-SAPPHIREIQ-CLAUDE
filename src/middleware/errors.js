'use strict';
const mongoose = require('mongoose');
const config = require('../config');
const logger = require('../lib/logger');
const AppError = require('../lib/AppError');
const { wantsJson } = require('./auth');

function notFound(req, _res, next) {
  next(AppError.notFound(`We couldn't find ${req.path === '/' ? 'that page' : 'the page you were looking for'}.`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  let status = err.status || err.statusCode || 500;
  let message = err.expose || err instanceof AppError ? err.message : 'Something went wrong on our side.';

  if (err instanceof mongoose.Error.CastError) { status = 404; message = 'That resource could not be found.'; }
  if (err instanceof mongoose.Error.ValidationError) { status = 400; message = Object.values(err.errors).map((e) => e.message).join(' '); }
  if (err.type === 'entity.too.large') { status = 413; message = 'Request too large.'; }

  if (status >= 500) {
    logger.error({ err, reqId: req.id, url: req.originalUrl }, 'unhandled error');
    if (config.isProd) message = 'Something went wrong on our side. Our team has been notified.';
  } else {
    req.log?.debug({ status, message }, 'request error');
  }

  if (res.headersSent) return undefined;
  res.status(status);
  if (wantsJson(req)) {
    return res.json({ error: message, ...(err.details && { details: err.details }), requestId: req.id });
  }
  return res.render('errors/error', { title: status === 404 ? 'Not found' : 'Error', status, message, requestId: req.id });
}

module.exports = { notFound, errorHandler };
