'use strict';

/** Operational error with an HTTP status. Anything else is treated as a 500 bug. */
class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.details = details;
    this.expose = true;
  }

  static badRequest(msg = 'Bad request', details) { return new AppError(400, msg, details); }
  static unauthorized(msg = 'Please log in to continue') { return new AppError(401, msg); }
  static forbidden(msg = 'You do not have permission to do that') { return new AppError(403, msg); }
  static notFound(msg = 'Page not found') { return new AppError(404, msg); }
  static conflict(msg = 'Conflict', details) { return new AppError(409, msg, details); }
}

module.exports = AppError;
