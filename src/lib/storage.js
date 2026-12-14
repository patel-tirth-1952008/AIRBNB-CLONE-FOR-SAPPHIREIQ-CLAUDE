'use strict';
/**
 * Image storage with optimization.
 *  - Every upload is decoded & re-encoded by sharp: EXIF/GPS metadata stripped, auto-rotated,
 *    resized to max 1600px, converted to WebP. This also neutralises polyglot/malicious files,
 *    because only real decodable images survive.
 *  - Cloudinary (CDN-delivered, f_auto/q_auto) when configured; local disk fallback for dev.
 */
const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');
const sharp = require('sharp');
const config = require('../config');
const AppError = require('./AppError');

let cloudinary = null;
if (config.cloudinary.enabled) {
  cloudinary = require('cloudinary').v2;
  cloudinary.config({
    cloud_name: config.cloudinary.cloudName,
    api_key: config.cloudinary.key,
    api_secret: config.cloudinary.secret,
    secure: true,
  });
}

const LOCAL_DIR = path.join(config.root, 'uploads');

async function optimize(buffer) {
  try {
    return await sharp(buffer, { limitInputPixels: 50_000_000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
  } catch {
    throw AppError.badRequest('One of the uploaded files is not a valid image.');
  }
}

async function save(file) {
  const data = await optimize(file.buffer);
  const id = crypto.randomBytes(12).toString('hex');
  if (cloudinary) {
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        { folder: 'sunstay', public_id: id, resource_type: 'image', format: 'webp' },
        (err, res) => (err ? reject(err) : resolve(res)),
      );
      stream.end(data);
    });
    return { url: result.secure_url, filename: result.public_id, provider: 'cloudinary' };
  }
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  const filename = `${id}.webp`;
  await fs.writeFile(path.join(LOCAL_DIR, filename), data);
  return { url: `/uploads/${filename}`, filename, provider: 'local' };
}

async function remove(image) {
  if (!image || !image.filename) return;
  try {
    if (image.provider === 'cloudinary' && cloudinary) {
      await cloudinary.uploader.destroy(image.filename);
    } else if (image.provider === 'local' && /^[a-f0-9]{24}\.webp$/.test(image.filename)) {
      await fs.unlink(path.join(LOCAL_DIR, image.filename));
    }
  } catch { /* deleting a missing asset is not fatal */ }
}

/**
 * Build a responsive, CDN-optimised URL for an image.
 * Cloudinary → on-the-fly transforms; Unsplash → w/q params; local → as is.
 */
function sized(url, width = 800) {
  if (!url) return url;
  if (url.includes('res.cloudinary.com') && url.includes('/upload/')) {
    return url.replace('/upload/', `/upload/f_auto,q_auto,c_limit,w_${width}/`);
  }
  if (url.includes('images.unsplash.com')) {
    const u = new URL(url);
    u.searchParams.set('w', String(width));
    u.searchParams.set('q', '75');
    u.searchParams.set('auto', 'format');
    u.searchParams.set('fit', 'crop');
    return u.toString();
  }
  return url;
}

module.exports = { save, remove, sized, LOCAL_DIR };
