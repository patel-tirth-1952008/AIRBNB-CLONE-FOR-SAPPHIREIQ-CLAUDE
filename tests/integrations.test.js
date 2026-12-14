'use strict';
/**
 * Payments (Razorpay), email verification, password reset, booking emails and Google sign-in.
 * External services are replaced by in-process fakes — no network calls, no real money or email.
 */
process.env.NODE_ENV = 'test';
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const session = require('express-session');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

let rs; let app; let db; let User; let Listing; let Booking; let BookedNight; let mailer; let payments; let bookingService; let authService;
const PASSWORD = 'Password123';
const day = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

async function makeUser(username, role = 'guest', extra = {}) {
  const u = new User({ name: username, username, email: `${username}@t.dev`, role, emailVerified: true, ...extra });
  await u.setPassword(PASSWORD);
  return u.save();
}
async function token(identifier, ip = '198.51.100.1') {
  const res = await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', ip).send({ identifier, password: PASSWORD });
  assert.equal(res.status, 200, res.text);
  return res.body.token;
}
async function webLogin(identifier, password = PASSWORD) {
  const agent = request.agent(app);
  const page = await agent.get('/login');
  const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const res = await agent.post('/login').type('form').send({ _csrf: csrf, identifier, password });
  return { agent, res, csrf };
}
const linkFrom = (mail, path) => (mail.text.match(new RegExp(`${path}/([A-Za-z0-9_-]+)`)) || [])[1];

// ---- Fake Razorpay API ----
const rzp = { calls: [], failOrders: false, n: 0 };
function fakeRazorpay(method, path, body) {
  rzp.calls.push({ method, path, body });
  if (method === 'POST' && path === '/orders') {
    if (rzp.failOrders) throw Object.assign(new Error('Razorpay 500'), { status: 500 });
    rzp.n += 1;
    return { id: `order_test${rzp.n}`, amount: body.amount, currency: body.currency, status: 'created' };
  }
  if (method === 'POST' && /\/payments\/.+\/refund$/.test(path)) return { id: `rfnd_${rzp.calls.length}`, amount: body.amount };
  throw new Error(`unexpected ${method} ${path}`);
}

before(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  db = require('../src/config/db');
  await db.connect(rs.getUri('sunstay-int'));
  require('../src/lib/cache').init();
  User = require('../src/models/User');
  Listing = require('../src/models/Listing');
  Booking = require('../src/models/Booking');
  BookedNight = require('../src/models/BookedNight');
  mailer = require('../src/lib/mailer');
  payments = require('../src/lib/payments');
  bookingService = require('../src/services/bookingService');
  authService = require('../src/services/authService');
  await Promise.all([User, Listing, Booking, BookedNight, require('../src/models/AuthToken'), require('../src/models/IdempotencyKey')].map((m) => m.syncIndexes()));
  app = require('../src/app')({ sessionStore: new session.MemoryStore() });
});

after(async () => {
  payments.__setTestMode(null);
  await db.disconnect();
  await rs.stop();
});

describe('integrations', () => {
  let host; let listing;
  before(async () => {
    host = await makeUser('ihost', 'host');
    listing = await Listing.create({
      title: 'Integration test villa', description: 'A villa used to test payments and emails end to end.', price: 2000, cleaningFee: 200,
      location: 'Goa', country: 'India', category: 'beach', maxGuests: 4, owner: host._id,
      images: [{ url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e', provider: 'external' }],
    });
  });

  // ---------------- Email verification ----------------
  test('signup sends a verification email; booking is blocked until the link is used (once)', async () => {
    mailer.__setTestMode(true);
    const agent = request.agent(app);
    const page = await agent.get('/signup');
    const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await agent.post('/signup').type('form').send({ _csrf: csrf, name: 'Vera New', username: 'vera_new', email: 'vera@t.dev', password: PASSWORD, role: 'guest' });
    assert.equal(res.status, 302);
    const mail = mailer.outbox.find((m) => m.to === 'vera@t.dev');
    assert.ok(mail, 'verification email sent');
    assert.match(mail.subject, /Confirm your email/);
    const raw = linkFrom(mail, '/verify-email');
    assert.ok(raw);
    assert.equal((await User.findOne({ username: 'vera_new' })).emailVerified, false);

    const t = await token('vera_new', '198.51.100.20');
    const blocked = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${t}`).send({ checkIn: day(40), checkOut: day(42), guests: 1 });
    assert.equal(blocked.status, 403);
    const webBlocked = await agent.get('/listings/new');
    assert.ok([302, 303].includes(webBlocked.status));

    const v = await agent.get(`/verify-email/${raw}`);
    assert.equal(v.status, 302);
    assert.equal((await User.findOne({ username: 'vera_new' })).emailVerified, true);
    const again = await request(app).get(`/verify-email/${raw}`);
    assert.equal(again.headers.location, '/login', 'a used link is rejected');

    const ok = await request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${t}`).send({ checkIn: day(40), checkOut: day(42), guests: 1 });
    assert.equal(ok.status, 201, ok.text);
    mailer.__setTestMode(false);
  });

  test('stored tokens are hashed (a database leak cannot be replayed)', async () => {
    const u = await makeUser('hashcheck');
    const raw = await authService.issueToken(u._id, 'verify');
    const stored = await require('../src/models/AuthToken').findOne({ user: u._id }).lean();
    assert.notEqual(stored.tokenHash, raw);
    assert.equal(stored.tokenHash.length, 64);
  });

  // ---------------- Password reset ----------------
  test('password reset: same answer for unknown emails, single-use link, old sessions and tokens revoked', async () => {
    mailer.__setTestMode(true);
    const u = await makeUser('resetme');
    const oldJwt = await token('resetme', '198.51.100.30');
    const { agent: oldSession } = await webLogin('resetme');
    assert.equal((await oldSession.get('/trips')).status, 200);

    const page = await request.agent(app).get('/forgot');
    assert.equal(page.status, 200);
    const a1 = request.agent(app); const p1 = await a1.get('/forgot');
    const r1 = await a1.post('/forgot').type('form').send({ _csrf: p1.text.match(/name="_csrf" value="([^"]+)"/)[1], email: 'resetme@t.dev' });
    const a2 = request.agent(app); const p2 = await a2.get('/forgot');
    const r2 = await a2.post('/forgot').type('form').send({ _csrf: p2.text.match(/name="_csrf" value="([^"]+)"/)[1], email: 'nobody-here@t.dev' });
    assert.equal(r1.status, 200); assert.equal(r2.status, 200);
    const msg = (t) => (t.match(/If an account exists[^<]*/) || [])[0];
    assert.equal(msg(r1.text), msg(r2.text), 'identical response for known and unknown emails');
    await tick(150);
    assert.equal(mailer.outbox.filter((m) => m.to === 'nobody-here@t.dev').length, 0);
    const mail = mailer.outbox.find((m) => m.to === 'resetme@t.dev' && /Reset/.test(m.subject));
    const raw = linkFrom(mail, '/reset');
    assert.ok(raw);

    const form = await a1.get(`/reset/${raw}`);
    const csrf = form.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const mismatch = await a1.post(`/reset/${raw}`).type('form').send({ _csrf: csrf, password: 'NewPassw0rd', confirm: 'Different1' });
    assert.equal(mismatch.status, 400);
    const done = await a1.post(`/reset/${raw}`).type('form').send({ _csrf: csrf, password: 'NewPassw0rd', confirm: 'NewPassw0rd' });
    assert.equal(done.status, 302);
    assert.equal(done.headers.location, '/login');

    const reuse = await a1.post(`/reset/${raw}`).type('form').send({ _csrf: csrf, password: 'Another1pass', confirm: 'Another1pass' });
    assert.equal(reuse.headers.location, '/forgot', 'link works only once');
    assert.equal((await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', '198.51.100.31').send({ identifier: 'resetme', password: PASSWORD })).status, 401);
    assert.equal((await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', '198.51.100.31').send({ identifier: 'resetme', password: 'NewPassw0rd' })).status, 200);
    assert.equal((await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${oldJwt}`)).status, 401, 'old API token revoked');
    assert.equal((await oldSession.get('/trips')).status, 302, 'old browser session signed out');
    assert.ok(u);
    mailer.__setTestMode(false);
  });

  // ---------------- Payments ----------------
  describe('payments', () => {
    const SECRET = 'test_key_secret_123';
    const WH = 'test_webhook_secret_456';
    const sign = (orderId, paymentId) => payments.hmac(SECRET, `${orderId}|${paymentId}`);
    let tGuest; let tOther;

    before(async () => {
      payments.__setTestMode({ keySecret: SECRET, webhookSecret: WH, api: fakeRazorpay });
      await makeUser('payguest'); await makeUser('payother');
      tGuest = await token('payguest', '198.51.100.40');
      tOther = await token('payother', '198.51.100.41');
    });
    after(() => payments.__setTestMode(null));

    let n = 0;
    const freshGuest = async () => { n += 1; await makeUser(`payfresh${n}`); return token(`payfresh${n}`, `198.51.100.${60 + n}`); };
    const book = (t, a, b) => request(app).post(`/api/v1/listings/${listing._id}/bookings`).set('Authorization', `Bearer ${t}`).send({ checkIn: day(a), checkOut: day(b), guests: 2 });

    test('reserve creates a pending booking that holds the nights, with an order for the server-side total', async () => {
      const res = await book(tGuest, 60, 63);
      assert.equal(res.status, 201, res.text);
      assert.equal(res.body.booking.status, 'pending');
      assert.equal(res.body.payment.amount, (2000 * 3 + 200 + Math.round(6000 * 0.12)) * 100);
      const order = rzp.calls.find((c) => c.path === '/orders' && c.body.receipt === String(res.body.booking._id));
      assert.equal(order.body.amount, res.body.payment.amount, 'amount comes from our pricing');
      assert.equal(await BookedNight.countDocuments({ booking: res.body.booking._id }), 3, 'nights are held');
      const clash = await book(tOther, 61, 62);
      assert.equal(clash.status, 409, 'held nights cannot be double-booked');
    });

    test('forged or mismatched payment signatures are rejected; a valid one confirms and emails both sides', async () => {
      mailer.__setTestMode(false);
      const res = await book(tGuest, 70, 72);
      const { _id: id } = res.body.booking; const orderId = res.body.payment.orderId;
      const bad = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_fake1', razorpay_signature: 'deadbeef' });
      assert.equal(bad.status, 400);
      const otherOrder = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: 'order_someoneelse', razorpay_payment_id: 'pay_x', razorpay_signature: sign('order_someoneelse', 'pay_x') });
      assert.equal(otherOrder.status, 404, 'a valid signature for a different order does not work');
      const stranger = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tOther}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_ok1', razorpay_signature: sign(orderId, 'pay_ok1') });
      assert.equal(stranger.status, 404, "another user can't confirm someone else's booking");
      assert.equal((await Booking.findById(id)).status, 'pending');

      mailer.__setTestMode(true);
      const good = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_ok1', razorpay_signature: sign(orderId, 'pay_ok1') });
      assert.equal(good.status, 200, good.text);
      const b = await Booking.findById(id);
      assert.equal(b.status, 'confirmed');
      assert.equal(b.payment.status, 'paid');
      assert.equal(b.payment.paymentId, 'pay_ok1');
      await tick(150);
      assert.ok(mailer.outbox.find((m) => m.to === 'payguest@t.dev' && /Booking confirmed/.test(m.subject)), 'guest emailed');
      assert.ok(mailer.outbox.find((m) => m.to === 'ihost@t.dev' && /New booking/.test(m.subject)), 'host emailed');
      mailer.__setTestMode(false);
    });

    test('webhook: confirms when the browser closed, checks signature and amount, and is idempotent', async () => {
      const res = await book(tOther, 80, 82);
      const { _id: id } = res.body.booking; const { orderId, amount } = res.body.payment;
      const send = (payload, sig) => request(app).post('/webhooks/razorpay').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig).send(payload);
      const event = (amt) => JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_wh1', order_id: orderId, amount: amt, status: 'captured' } } } });

      assert.equal((await send(event(amount), 'forged')).status, 400);
      const wrongAmount = event(100);
      await send(wrongAmount, payments.hmac(WH, wrongAmount));
      assert.equal((await Booking.findById(id)).status, 'pending', 'wrong amount ignored');

      const body = event(amount);
      const ok = await send(body, payments.hmac(WH, body));
      assert.equal(ok.status, 200);
      assert.equal((await Booking.findById(id)).status, 'confirmed');
      const dup = await send(body, payments.hmac(WH, body));
      assert.equal(dup.status, 200, 'duplicate deliveries are harmless');
    });

    test('unpaid holds expire and release nights; a late payment re-holds them if still free', async () => {
      const res = await book(tGuest, 90, 92);
      const { _id: id } = res.body.booking; const { orderId } = res.body.payment;
      await Booking.updateOne({ _id: id }, { $set: { holdExpiresAt: new Date(Date.now() - 1000) } });
      await bookingService.expireHolds();
      assert.equal((await Booking.findById(id)).status, 'expired');
      assert.equal(await BookedNight.countDocuments({ booking: id }), 0, 'nights released');
      const late = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_late', razorpay_signature: sign(orderId, 'pay_late') });
      assert.equal(late.status, 200, late.text);
      assert.equal((await Booking.findById(id)).status, 'confirmed');
      assert.equal(await BookedNight.countDocuments({ booking: id }), 2);
    });

    test('late payment for nights taken meanwhile is refunded automatically', async () => {
      tGuest = await freshGuest();
      const res = await book(tGuest, 100, 102);
      const { _id: id } = res.body.booking; const { orderId } = res.body.payment;
      await Booking.updateOne({ _id: id }, { $set: { holdExpiresAt: new Date(Date.now() - 1000) } });
      await bookingService.expireHolds();
      const taker = await book(await freshGuest(), 100, 102);
      assert.equal(taker.status, 201);
      const before = rzp.calls.filter((c) => /refund/.test(c.path)).length;
      const late = await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_toolate', razorpay_signature: sign(orderId, 'pay_toolate') });
      assert.equal(late.status, 409);
      assert.equal(rzp.calls.filter((c) => /refund/.test(c.path)).length, before + 1, 'refund issued');
      assert.equal((await Booking.findById(id)).payment.status, 'refunded');
    });

    test('cancelling a paid booking refunds the full amount before releasing nights', async () => {
      tGuest = await freshGuest();
      const res = await book(tGuest, 110, 113);
      const { _id: id } = res.body.booking; const { orderId } = res.body.payment;
      await request(app).post(`/api/v1/bookings/${id}/pay/verify`).set('Authorization', `Bearer ${tGuest}`)
        .send({ razorpay_order_id: orderId, razorpay_payment_id: 'pay_c1', razorpay_signature: sign(orderId, 'pay_c1') });
      const cancel = await request(app).post(`/api/v1/bookings/${id}/cancel`).set('Authorization', `Bearer ${tGuest}`);
      assert.equal(cancel.status, 200, cancel.text);
      const refundCall = rzp.calls.filter((c) => c.path === '/payments/pay_c1/refund')[0];
      assert.equal(refundCall.body.amount, res.body.payment.amount);
      const b = await Booking.findById(id);
      assert.equal(b.status, 'cancelled');
      assert.equal(b.payment.status, 'refunded');
      assert.equal(await BookedNight.countDocuments({ booking: id }), 0);
    });

    test('if Razorpay is down, no dates are held', async () => {
      rzp.failOrders = true;
      const res = await book(await freshGuest(), 120, 121);
      rzp.failOrders = false;
      assert.equal(res.status, 502);
      const again = await book(await freshGuest(), 120, 121);
      assert.ok([201, 409].includes(again.status));
      assert.notEqual(again.status, 409, 'the failed attempt left no hold behind');
    });

    test('payment page is only for the guest and loads Razorpay under a page-specific CSP', async () => {
      const res = await book(tOther, 130, 131);
      const id = res.body.booking._id;
      const { agent } = await webLogin('payother');
      const page = await agent.get(`/trips/${id}/pay`);
      assert.equal(page.status, 200);
      assert.match(page.headers['content-security-policy'], /checkout\.razorpay\.com/);
      assert.match(page.text, /order_test\d+/);
      const { agent: intruder } = await webLogin('payguest');
      assert.equal((await intruder.get(`/trips/${id}/pay`)).status, 404);
      const other = await agent.get('/listings');
      assert.doesNotMatch(other.headers['content-security-policy'], /razorpay/, 'Razorpay is not allowed on other pages');
    });
  });

  // ---------------- Google sign-in ----------------
  test('Google sign-in: creates a verified account, links by verified email only, reuses by Google id', async () => {
    const fresh = await authService.findOrCreateGoogleUser({ id: 'g-111', displayName: 'Gita Google', emails: [{ value: 'Gita@Gmail.com', verified: true }] });
    assert.equal(fresh.email, 'gita@gmail.com');
    assert.equal(fresh.emailVerified, true);
    assert.ok(!(await User.findById(fresh._id).select('+passwordHash')).passwordHash, 'no password on Google-only accounts');
    const pw = await request(app).post('/api/v1/auth/token').set('X-Forwarded-For', '198.51.100.50').send({ identifier: fresh.username, password: 'anything1' });
    assert.equal(pw.status, 401, 'password login fails cleanly for Google-only users');

    const again = await authService.findOrCreateGoogleUser({ id: 'g-111', displayName: 'Gita', emails: [{ value: 'gita@gmail.com', verified: true }] });
    assert.equal(String(again._id), String(fresh._id));

    const existing = await makeUser('linkme', 'guest', { emailVerified: false });
    await assert.rejects(authService.findOrCreateGoogleUser({ id: 'g-222', emails: [{ value: 'linkme@t.dev', verified: false }] }), /verify your email/);
    const linked = await authService.findOrCreateGoogleUser({ id: 'g-222', emails: [{ value: 'linkme@t.dev', verified: true }] });
    assert.equal(String(linked._id), String(existing._id));
    assert.equal(linked.emailVerified, true);
  });
});
