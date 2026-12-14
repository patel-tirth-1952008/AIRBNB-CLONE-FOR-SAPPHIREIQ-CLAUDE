'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const ejsMate = require('ejs-mate');
const session = require('express-session');
const { MongoStore } = require('connect-mongo');
const flash = require('connect-flash');
const methodOverride = require('method-override');
const compression = require('compression');
const pinoHttp = require('pino-http');
const mongoose = require('mongoose');

const config = require('./config');
const logger = require('./lib/logger');
const passport = require('./config/passport');
const security = require('./middleware/security');
const { csrf } = require('./middleware/csrf');
const limiters = require('./middleware/rateLimiters');
const { notFound, errorHandler } = require('./middleware/errors');
const { asset } = require('./lib/assets');
const vendorMap = require('./lib/vendorMap');
const fmt = require('./lib/format');
const storage = require('./lib/storage');
const Listing = require('./models/Listing');
const mailer = require('./lib/mailer');
const payments = require('./lib/payments');

function createApp({ sessionStore } = {}) {
  limiters.init();
  const app = express();

  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.engine('ejs', ejsMate);
  app.set('view engine', 'ejs');
  app.set('views', path.join(config.root, 'views'));
  if (config.isProd) app.set('view cache', true);

  // ---- Observability ----
  app.use(pinoHttp({
    logger,
    genReqId: (req, res) => {
      // Accept a caller's request id only if it looks like one (no log/header stuffing).
      const given = req.get('x-request-id');
      const id = given && /^[A-Za-z0-9._-]{1,64}$/.test(given) ? given : crypto.randomUUID();
      res.set('X-Request-Id', id);
      return id;
    },
    autoLogging: { ignore: (req) => req.url.startsWith('/vendor') || req.url.startsWith('/css') || req.url.startsWith('/js') || req.url.startsWith('/img') || req.url === '/healthz' },
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    serializers: { req: (req) => ({ method: req.method, url: req.url }), res: (res) => ({ status: res.statusCode }) },
  }));

  // ---- Security headers + compression ----
  app.use(security.nonce);
  app.use(security.helmet());
  app.use(compression({ threshold: 1024 }));

  // ---- Static assets (before sessions: no DB hit for assets). Fingerprinted => immutable. ----
  const staticOpts = {
    etag: true,
    fallthrough: true,
    setHeaders(res, _path) {
      const fingerprinted = res.req && /[?&]v=[a-f0-9]{10}\b/.test(res.req.originalUrl);
      res.set('Cache-Control', fingerprinted && config.isProd ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
      res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  };
  for (const [name, dir] of Object.entries(vendorMap)) app.use(`/vendor/${name}`, express.static(dir, staticOpts));
  app.use(express.static(path.join(config.root, 'public'), staticOpts));
  app.use('/uploads', express.static(storage.LOCAL_DIR, { ...staticOpts, setHeaders: (res) => res.set('Cache-Control', 'public, max-age=2592000, immutable') }));

  // ---- Health checks (for load balancers / Render / k8s) ----
  app.get('/healthz', (_req, res) => res.json({ status: 'ok', uptime: process.uptime() }));
  app.get('/readyz', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'starting', db: ready });
  });

  // ---- Razorpay webhook: needs the RAW body for signature checks; no session/CSRF (HMAC-authenticated) ----
  app.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
    require('./controllers/bookings').webhook(req, res).catch(next);
  });

  // ---- Body parsing + input hardening ----
  app.use(express.urlencoded({ extended: true, limit: '100kb', parameterLimit: 200 }));
  app.use(express.json({ limit: '100kb' }));
  app.use(security.sanitizeInput);
  // HTML forms can only POST; allow `?_method=PUT|DELETE` overrides (query-based so multipart works too).
  app.use(methodOverride('_method', { methods: ['POST'] }));

  // ---- Sessions (server-side, Mongo-backed, hardened cookie) ----
  app.use(session({
    name: config.isProd ? '__Host-sunstay.sid' : 'sunstay.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    store: sessionStore || MongoStore.create({ client: mongoose.connection.getClient(), touchAfter: 24 * 3600 }),
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd,
      maxAge: 1000 * 60 * 60 * 24 * 7,
      path: '/',
    },
  }));
  app.use(passport.initialize());
  app.use(passport.session());
  app.use(flash());
  // After a password reset, end every session that logged in before the change.
  app.use((req, res, next) => {
    const changed = req.user && req.user.passwordChangedAt && new Date(req.user.passwordChangedAt).getTime();
    if (!changed || req.authViaJwt || (req.session.authAt && req.session.authAt >= changed)) return next();
    return req.logout(() => next());
  });
  app.use(csrf);

  // ---- View locals ----
  app.use((req, res, next) => {
    const user = req.user || null;
    const hasFlash = Boolean(req.session && req.session.flash && Object.keys(req.session.flash).length);
    Object.assign(res.locals, {
      appName: config.appName,
      mapTiles: config.map,
      showDemoLogins: !config.isProd || config.demoMode,
      googleEnabled: config.google.enabled,
      paymentsEnabled: payments.enabled,
      needsEmailVerify: Boolean(user && mailer.enabled && !user.emailVerified),
      currentUser: user,
      wishlistSet: new Set((user?.wishlist || []).map(String)),
      // Read flash only if this visitor already has one: calling req.flash() on an empty session
      // creates session state, which would store a DB session for every anonymous page view.
      success: hasFlash ? req.flash('success') : [],
      error: hasFlash ? req.flash('error') : [],
      info: hasFlash ? req.flash('info') : [],
      path: req.path,
      query: req.query,
      asset,
      fmt,
      sized: storage.sized,
      LABELS: fmt.LABELS,
      CATEGORIES: Listing.CATEGORIES,
      AMENITIES: Listing.AMENITIES,
      idem: () => crypto.randomUUID(),
      metaDescription: 'SunStay — discover and book unique stays, cabins, villas and city apartments around the world.',
      canonical: config.appUrl + req.path,
    });
    if (!req.originalUrl.startsWith('/api/')) res.set('Cache-Control', 'private, no-cache');
    next();
  });

  app.use((req, res, next) => limiters.global(req, res, next));

  // ---- Routes ----
  app.use('/api/v1', require('./routes/api'));
  app.use('/', require('./routes/web'));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

module.exports = createApp;
