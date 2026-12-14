'use strict';
/**
 * Integration tests against a real (in-memory) MongoDB replica set.
 * Run: npm test
 */
process.env.NODE_ENV = 'test';
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const session = require('express-session');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

let rs; let app; let db; let store;
let User; let Listing; let Booking; let BookedNight;
const PASSWORD = 'Password123';

const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

async function token(identifier) {
  const res = await request(app).post('/api/v1/auth/token').send({ identifier, password: PASSWORD });
  assert.equal(res.status, 200, res.text);
  return res.body.token;
}

async function makeUser(username, role = 'guest') {
  const u = new User({ name: username, username, email: `${username}@t.dev`, role });
  await u.setPassword(PASSWORD);
  return u.save();
}

before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  db = require('../src/config/db');
  await db.connect(rs.getUri('sunstay-test'));
  require('../src/lib/cache').init();
  User = require('../src/models/User');
  Listing = require('../src/models/Listing');
  Booking = require('../src/models/Booking');
  BookedNight = require('../src/models/BookedNight');
  await Promise.all([User, Listing, Booking, BookedNight, require('../src/models/Review'), require('../src/models/IdempotencyKey')].map((m) => m.syncIndexes()));
  store = new session.MemoryStore();
  app = require('../src/app')({ sessionStore: store });
});

after(async () => {
  await db.disconnect();
  await rs.stop();
});

describe('SunStay', () => {
  let host; let guest; let other; let listing;

  before(async () => {
    host = await makeUser('hosty', 'host');
    guest = await makeUser('guesty');
    other = await makeUser('otherguest');
    listing = await Listing.create({
      title: 'Test villa by the sea', description: 'A lovely test villa with sea views and sunshine.', price: 1000, cleaningFee: 100,
      location: 'Goa', country: 'India', category: 'beach', maxGuests: 4, owner: host._id,
      images: [{ url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e', provider: 'external' }],
      geometry: { type: 'Point', coordinates: [73.8, 15.5] },
    });
  });

  test('health check', async () => {
    const res = await request(app).get('/healthz');
    assert.equal(res.status, 200);
  });

  test('security headers are set (CSP, frame denial, no x-powered-by)', async () => {
    const res = await request(app).get('/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-security-policy'], /default-src 'self'/);
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.ok(res.headers['x-request-id']);
  });

  test('state-changing form POST without CSRF token is rejected', async () => {
    const res = await request(app).post('/login').type('form').send({ identifier: 'guesty', password: PASSWORD });
    assert.equal(res.status, 403);
  });

  test('web login works with CSRF token and regenerates the session', async () => {
    const agent = request.agent(app);
    const page = await agent.get('/login');
    const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await agent.post('/login').type('form').send({ _csrf: csrf, identifier: 'guesty', password: PASSWORD });
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, '/listings');
    const trips = await agent.get('/trips');
    assert.equal(trips.status, 200);
  });

  test('NoSQL operator injection in login is neutralised', async () => {
    const res = await request(app).post('/api/v1/auth/token').send({ identifier: { $ne: null }, password: { $ne: null } });
    assert.ok([400, 401].includes(res.status), `got ${res.status}`);
    assert.equal(res.body.token, undefined);
  });

  test('wrong password gives a generic error and locks after repeated failures', async () => {
    const locked = await makeUser('lockme');
    for (let i = 0; i < 5; i++) {
      const r = await request(app).post('/api/v1/auth/token').send({ identifier: 'lockme', password: 'wrong-password1' });
      assert.equal(r.status, 401);
    }
    const r = await request(app).post('/api/v1/auth/token').send({ identifier: 'lockme', password: PASSWORD });
    assert.equal(r.status, 401);
    assert.match(r.body.error, /Too many failed attempts/);
    assert.ok(locked);
  });

  test('search API filters and returns paginated cards', async () => {
    const res = await request(app).get('/api/v1/listings?q=goa&guests=2');
    assert.equal(res.status, 200);
    assert.equal(res.body.total, 1);
    assert.equal(res.body.items[0].title, 'Test villa by the sea');
    assert.match(res.headers['cache-control'], /public/);
    const none = await request(app).get('/api/v1/listings?guests=10');
    assert.equal(none.body.total, 0);
  });

  test('quote returns correct pricing', async () => {
    const res = await request(app).post(`/api/v1/listings/${listing._id}/quote`).set('Authorization', `Bearer ${await token('guesty')}`)
      .send({ checkIn: day(30), checkOut: day(33), guests: 2 });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.pricing.nights, 3);
    assert.equal(res.body.pricing.subtotal, 3000);
    assert.equal(res.body.pricing.total, 3000 + 100 + 360);
  });

  test('concurrent bookings for overlapping dates: exactly one succeeds (no double-booking)', async () => {
    const [t1, t2] = await Promise.all([token('guesty'), token('otherguest')]);
    const attempts = await Promise.all(Array.from({ length: 6 }, (_, i) => request(app)
      .post(`/api/v1/listings/${listing._id}/bookings`)
      .set('Authorization', `Bearer ${i % 2 ? t1 : t2}`)
      .send({ checkIn: day(40 + (i % 2)), checkOut: day(44), guests: 2 })));
    const ok = attempts.filter((r) => r.status === 201);
    const conflicts = attempts.filter((r) => r.status === 409);
    assert.equal(ok.length, 1, attempts.map((r) => `${r.status}:${r.text}`).join('\n'));
    assert.equal(conflicts.length, 5);
    const nights = await BookedNight.countDocuments({ listing: listing._id });
    assert.equal(nights, ok[0].body.booking.pricing.nights);
  });

  test('idempotency key: a double-submitted booking is created once and replayed', async () => {
    const t = await token('guesty');
    const send = () => request(app).post(`/api/v1/listings/${listing._id}/bookings`)
      .set('Authorization', `Bearer ${t}`).set('Idempotency-Key', 'test-key-1234567890abcdef')
      .send({ checkIn: day(60), checkOut: day(62), guests: 1 });
    const [a, b] = await Promise.all([send(), send()]);
    const statuses = [a.status, b.status].sort();
    assert.ok(statuses.every((s) => s === 200 || s === 201), statuses.join(','));
    assert.equal(String(a.body.booking._id), String(b.body.booking._id));
    const count = await Booking.countDocuments({ listing: listing._id, checkIn: new Date(`${day(60)}T00:00:00Z`) });
    assert.equal(count, 1);
  });

  test('cancelling releases the nights for others', async () => {
    const t = await token('guesty');
    const res = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${t}`)
      .send({ checkIn: day(80), checkOut: day(82), guests: 1 });
    assert.equal(res.status, 201, res.text);
    const cancel = await request(app).post(`/api/v1/bookings/${res.body.booking._id}/cancel`).set('Authorization', `Bearer ${t}`);
    assert.equal(cancel.status, 200);
    const again = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${await token('otherguest')}`)
      .send({ checkIn: day(80), checkOut: day(82), guests: 1 });
    assert.equal(again.status, 201, again.text);
  });

  test('hosts cannot book their own listing; past dates rejected', async () => {
    const t = await token('hosty');
    const own = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${t}`)
      .send({ checkIn: day(90), checkOut: day(91), guests: 1 });
    assert.equal(own.status, 400);
    const past = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${await token('guesty')}`)
      .send({ checkIn: day(-3), checkOut: day(-1), guests: 1 });
    assert.equal(past.status, 400);
  });

  test('only completed stays can be reviewed, once; rating aggregates update', async () => {
    const t = await token('otherguest');
    const future = await Booking.findOne({ guest: other._id, status: 'confirmed' });
    const early = await request(app).post(`/api/v1/listings/${listing._id}/reviews`).set('Authorization', `Bearer ${t}`)
      .send({ rating: 5, comment: 'Amazing place!', booking: String(future._id) });
    assert.equal(early.status, 400);

    const past = await Booking.create({
      listing: listing._id, guest: other._id, host: host._id, checkIn: new Date(Date.now() - 5 * 864e5), checkOut: new Date(Date.now() - 2 * 864e5),
      guests: 1, pricing: { nightly: 1000, nights: 3, subtotal: 3000, cleaningFee: 100, serviceFee: 360, total: 3460 },
    });
    const ok = await request(app).post(`/api/v1/listings/${listing._id}/reviews`).set('Authorization', `Bearer ${t}`)
      .send({ rating: 4, comment: 'Lovely stay, would return.', booking: String(past._id) });
    assert.equal(ok.status, 201, ok.text);
    const dup = await request(app).post(`/api/v1/listings/${listing._id}/reviews`).set('Authorization', `Bearer ${t}`)
      .send({ rating: 5, comment: 'Second review attempt', booking: String(past._id) });
    assert.equal(dup.status, 409);
    const l = await Listing.findById(listing._id).lean();
    assert.equal(l.reviewCount, 1);
    assert.equal(l.avgRating, 4);

    const stranger = await request(app).post(`/api/v1/listings/${listing._id}/reviews`).set('Authorization', `Bearer ${await token('guesty')}`)
      .send({ rating: 1, comment: 'I never stayed here', booking: String(past._id) });
    assert.equal(stranger.status, 403);
  });

  test('ownership: guests and other hosts cannot modify a listing', async () => {
    await makeUser('hosttwo', 'host');
    const guestRes = await request(app).delete(`/api/v1/listings/${listing._id}`).set('Authorization', `Bearer ${await token('guesty')}`);
    assert.equal(guestRes.status, 403);
    const otherHost = await request(app).delete(`/api/v1/listings/${listing._id}`).set('Authorization', `Bearer ${await token('hosttwo')}`);
    assert.equal(otherHost.status, 403);
    assert.ok(await Listing.exists({ _id: listing._id }));
  });

  test('unauthenticated API writes get 401; unknown ids 404', async () => {
    const res = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).send({ checkIn: day(5), checkOut: day(6), guests: 1 });
    assert.equal(res.status, 401);
    const nf = await request(app).get('/listings/000000000000000000000000');
    assert.equal(nf.status, 404);
    const bad = await request(app).get('/listings/not-an-id');
    assert.equal(bad.status, 404);
  });

  test('image uploads: real JPEGs are optimised, disguised SVG/TIFF are rejected', async () => {
    const sharp = require('sharp');
    const t = await token('hosty');
    const fields = (req) => req.set('Authorization', `Bearer ${t}`)
      .field('title', 'Upload safety test listing').field('description', 'Checks that only safe image formats are decoded.')
      .field('price', '1500').field('location', 'Pune').field('country', 'India').field('category', 'city').field('maxGuests', '2');

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const evil = await fields(request(app).post('/api/v1/listings')).attach('images', svg, { filename: 'photo.jpg', contentType: 'image/jpeg' });
    assert.equal(evil.status, 400, evil.text);
    const tiff = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).tiff().toBuffer();
    const evil2 = await fields(request(app).post('/api/v1/listings')).attach('images', tiff, { filename: 'photo.png', contentType: 'image/png' });
    assert.equal(evil2.status, 400, evil2.text);
    assert.equal(await Listing.countDocuments({ title: 'Upload safety test listing' }), 0);

    const jpg = await sharp({ create: { width: 2400, height: 1600, channels: 3, background: '#ffc824' } }).jpeg().toBuffer();
    const ok = await fields(request(app).post('/api/v1/listings')).attach('images', jpg, { filename: 'sunny.jpg', contentType: 'image/jpeg' });
    assert.equal(ok.status, 201, ok.text);
    const saved = ok.body.listing.images[0];
    assert.match(saved.filename, /^[a-f0-9]{24}\.webp$/);
    const meta = await sharp(require('path').join(require('../src/lib/storage').LOCAL_DIR, saved.filename)).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 1600);
    await require('../src/lib/storage').remove(saved);
  });

  test('pentest fix: an attacker cannot lock the real owner out of their account', async () => {
    await makeUser('victimhost', 'host');
    const attacker = '203.0.113.66';
    for (let i = 0; i < 6; i++) {
      await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', attacker).send({ identifier: 'victimhost', password: 'wrong-guess-1' });
    }
    const blocked = await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', attacker).send({ identifier: 'victimhost', password: PASSWORD });
    assert.equal(blocked.status, 401, 'attacker IP stays blocked even with the right password');
    const owner = await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', '198.51.100.7').send({ identifier: 'victimhost', password: PASSWORD });
    assert.equal(owner.status, 200, `owner from their own network must still log in: ${owner.text}`);
    const viaEmail = await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', attacker).send({ identifier: 'victimhost@t.dev', password: PASSWORD });
    assert.equal(viaEmail.status, 401, 'switching to the email address must not reset the counter');
  });

  test('pentest fix: anonymous page views do not create sessions', async () => {
    const count = () => new Promise((resolve, reject) => store.length((err, n) => (err ? reject(err) : resolve(n))));
    const before = await count();
    for (const p of ['/', '/listings', '/login', '/signup', '/listings?q=goa']) {
      const res = await request(app).get(p);
      assert.equal(res.status, 200);
      assert.ok(!(res.headers['set-cookie'] || []).some((c) => c.startsWith('sunstay.sid')), `${p} set a session cookie`);
    }
    assert.equal(await count(), before);
  });

  test('pentest fix: one guest cannot hoard a calendar', async () => {
    await makeUser('hoarder');
    const t = await token('hoarder');
    const l = await Listing.create({
      title: 'Hoarding test cottage', description: 'Used to check the upcoming-booking caps per guest.', price: 500,
      location: 'Ooty', country: 'India', category: 'cabins', maxGuests: 2, owner: host._id,
      images: [{ url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e', provider: 'external' }],
    });
    const { MAX_UPCOMING_PER_LISTING } = require('../src/services/bookingService');
    const statuses = [];
    for (let k = 0; k < MAX_UPCOMING_PER_LISTING + 2; k++) {
      const r = await request(app).post(`/api/v1/listings/${l._id}/bookings`).set('Authorization', `Bearer ${t}`)
        .send({ checkIn: day(100 + k * 31), checkOut: day(130 + k * 31), guests: 1 });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [...Array(MAX_UPCOMING_PER_LISTING).fill(201), 409, 409]);
  });

  test('pentest fix: oversized X-Request-Id is replaced, valid ones kept', async () => {
    const big = await request(app).get('/healthz').set('X-Request-Id', 'A'.repeat(4000));
    assert.ok(big.headers['x-request-id'].length <= 64);
    assert.notEqual(big.headers['x-request-id'], 'A'.repeat(4000));
    const ok = await request(app).get('/healthz').set('X-Request-Id', 'trace-123_abc');
    assert.equal(ok.headers['x-request-id'], 'trace-123_abc');
  });

  test('pentest fix: API logout revokes existing tokens', async () => {
    const t = await token('guesty');
    assert.equal((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`)).status, 200);
    assert.equal((await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${t}`)).status, 204);
    assert.equal((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${t}`)).status, 401);
    const fresh = await token('guesty');
    assert.equal((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${fresh}`)).status, 200);
  });

  test('pentest fix: signup does not confirm which emails are registered', async () => {
    const agent = request.agent(app);
    const page = await agent.get('/signup');
    const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await agent.post('/signup').type('form').send({ _csrf: csrf, name: 'Probe', username: 'probe_new', email: 'guesty@t.dev', password: PASSWORD, role: 'guest' });
    assert.equal(res.status, 409);
    assert.doesNotMatch(res.text, /already registered/i);
  });

  test('flash messages are shown to the user once', async () => {
    const agent = request.agent(app);
    await agent.get('/wishlist'); // members-only -> redirect with "Please log in to continue."
    const first = await agent.get('/login');
    assert.match(first.text, /toast-sun error[\s\S]*Please log in to continue/);
    const again = await agent.get('/login');
    assert.doesNotMatch(again.text, /Please log in to continue/);
  });

  test('stored XSS payloads are stripped from text fields', async () => {
    const schemas = require('../src/validators/schemas');
    const { value } = schemas.validate(schemas.review, { rating: 5, comment: '<script>alert(1)</script>Great <b>stay</b>', booking: '0123456789abcdef01234567' });
    assert.equal(value.comment, 'Great stay');
  });
});
