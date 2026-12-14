'use strict';
/**
 * Central, validated configuration.
 * Environment separation: NODE_ENV selects .env.<env> (if present) layered over .env.
 * The process refuses to boot in production with weak/missing secrets.
 */
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const Joi = require('joi');

const NODE_ENV = process.env.NODE_ENV || 'development';
const root = path.resolve(__dirname, '..', '..');
for (const file of [`.env.${NODE_ENV}.local`, `.env.${NODE_ENV}`, '.env']) {
  const p = path.join(root, file);
  if (fs.existsSync(p)) dotenv.config({ path: p, quiet: true });
}

const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'production', 'test').default('development'),
  PORT: Joi.number().port().default(3000),
  APP_NAME: Joi.string().default('SunStay'),
  APP_URL: Joi.string().uri().default('http://localhost:3000'),
  MONGO_URL: Joi.string().default('mongodb://127.0.0.1:27017/sunstay'),
  REDIS_URL: Joi.string().allow('').default(''),
  SESSION_SECRET: Joi.string().min(16).default('dev-only-session-secret-change-me'),
  JWT_SECRET: Joi.string().min(16).default('dev-only-jwt-secret-change-me-now'),
  JWT_EXPIRES_IN: Joi.string().default('1h'),
  CDN_URL: Joi.string().allow('').default(''),
  CLOUDINARY_CLOUD_NAME: Joi.string().allow('').default(''),
  CLOUDINARY_KEY: Joi.string().allow('').default(''),
  CLOUDINARY_SECRET: Joi.string().allow('').default(''),
  CACHE_TTL_SECONDS: Joi.number().integer().min(1).default(60),
  TRUST_PROXY: Joi.alternatives(Joi.number(), Joi.boolean(), Joi.string()).default(1),
  GEOCODER_USER_AGENT: Joi.string().default('SunStay/1.0 (listing geocoder)'),
  LOG_LEVEL: Joi.string().valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent').default('info'),
  SERVICE_FEE_PERCENT: Joi.number().min(0).max(50).default(12),
  MAP_TILE_URL: Joi.string().empty('').default('https://tile.openstreetmap.org/{z}/{x}/{y}.png'),
  // Email (Brevo HTTP API). Off unless BREVO_API_KEY + MAIL_FROM_EMAIL are set.
  BREVO_API_KEY: Joi.string().empty('').default(''),
  MAIL_FROM_EMAIL: Joi.string().email({ tlds: { allow: false } }).empty('').default(''),
  SUPPORT_EMAIL: Joi.string().email({ tlds: { allow: false } }).empty('').default(''),
  MAIL_FROM_NAME: Joi.string().empty('').default('SunStay'),
  // Payments (Razorpay). Off unless both keys are set.
  RAZORPAY_KEY_ID: Joi.string().empty('').default(''),
  RAZORPAY_KEY_SECRET: Joi.string().empty('').default(''),
  RAZORPAY_WEBHOOK_SECRET: Joi.string().empty('').default(''),
  PAYMENT_HOLD_MINUTES: Joi.number().integer().min(5).max(60).default(15),
  // Google sign-in. Off unless both are set.
  GOOGLE_CLIENT_ID: Joi.string().empty('').default(''),
  GOOGLE_CLIENT_SECRET: Joi.string().empty('').default(''),
  DEMO_MODE: Joi.boolean().truthy('1').falsy('0', '').default(false),
  CLIENT_IP_HEADER: Joi.string().lowercase().pattern(/^[a-z0-9-]+$/).empty('').default(''),
  MAP_ATTRIBUTION: Joi.string().empty('').default('&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'),
}).unknown(true);

const { value: env, error } = schema.validate(process.env, { abortEarly: false, convert: true });
if (error) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:\n' + error.details.map((d) => ` - ${d.message}`).join('\n'));
  process.exit(1);
}

const isProd = env.NODE_ENV === 'production';
if (isProd) {
  const weak = ['SESSION_SECRET', 'JWT_SECRET'].filter((k) => /dev-only|change-me/i.test(env[k]) || env[k].length < 32);
  if (weak.length) {
    // eslint-disable-next-line no-console
    console.error(`Refusing to start in production: set strong (32+ char) values for ${weak.join(', ')}`);
    process.exit(1);
  }
}

module.exports = Object.freeze({
  env: env.NODE_ENV,
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: env.PORT,
  appName: env.APP_NAME,
  appUrl: env.APP_URL.replace(/\/$/, ''),
  mongoUrl: env.MONGO_URL,
  redisUrl: env.REDIS_URL,
  sessionSecret: env.SESSION_SECRET,
  jwt: { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
  cdnUrl: env.CDN_URL.replace(/\/$/, ''),
  cloudinary: {
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    key: env.CLOUDINARY_KEY,
    secret: env.CLOUDINARY_SECRET,
    enabled: Boolean(env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_KEY && env.CLOUDINARY_SECRET),
  },
  cacheTtl: env.CACHE_TTL_SECONDS,
  trustProxy: env.TRUST_PROXY,
  clientIpHeader: env.CLIENT_IP_HEADER,
  demoMode: env.DEMO_MODE,
  supportEmail: env.SUPPORT_EMAIL || env.MAIL_FROM_EMAIL || '',
  email: {
    apiKey: env.BREVO_API_KEY,
    fromEmail: env.MAIL_FROM_EMAIL,
    fromName: env.MAIL_FROM_NAME,
    enabled: Boolean(env.BREVO_API_KEY && env.MAIL_FROM_EMAIL),
  },
  razorpay: {
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    holdMinutes: env.PAYMENT_HOLD_MINUTES,
    enabled: Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET),
  },
  google: {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    enabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  },
  geocoderUserAgent: env.GEOCODER_USER_AGENT,
  logLevel: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  serviceFeePercent: env.SERVICE_FEE_PERCENT,
  map: { tileUrl: env.MAP_TILE_URL, attribution: env.MAP_ATTRIBUTION },
  root,
});
