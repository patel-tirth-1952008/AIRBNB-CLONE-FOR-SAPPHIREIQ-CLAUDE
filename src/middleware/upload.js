'use strict';
const multer = require('multer');
const AppError = require('../lib/AppError');

const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

// Memory storage: files are validated + CSRF-checked + re-encoded by sharp BEFORE anything is persisted.
const uploader = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024, files: 8, fields: 40, fieldSize: 20 * 1024 },
  fileFilter(_req, file, cb) {
    if (ALLOWED.has(file.mimetype)) return cb(null, true);
    return cb(AppError.badRequest('Only JPG, PNG, WEBP or AVIF images are allowed.'));
  },
});

function images(field = 'images', max = 8) {
  const mw = uploader.array(field, max);
  return (req, res, next) => mw(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each image must be 6 MB or smaller.'
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `You can upload at most ${max} images.`
          : 'Upload failed. Please try again.';
      return next(AppError.badRequest(msg));
    }
    return next(err);
  });
}

module.exports = { images };
