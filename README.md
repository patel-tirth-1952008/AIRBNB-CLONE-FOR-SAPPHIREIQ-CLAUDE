# ☀️ SunStay — Travel Listing & Booking Platform (Airbnb-style capstone)

**🌐 Live demo: https://sunstay-g4xb.onrender.com**

> ⏱️ Hosted on Render's free plan — if nobody has visited for 15 minutes, the **first page can take ~50 seconds** to wake up. After that it's fast.

**Demo logins** (password for both: **`Password123`**)

| Role | Email | What's set up |
|---|---|---|
| Guest | `guest@sunstay.dev` | Upcoming trips + a completed stay waiting for a review |
| Host | `host@sunstay.dev` | Host dashboard with listings, bookings and earnings |

You can also **sign up** with your own email (a confirmation email is sent) or use **Continue with Google**.

A production-grade full-stack listings & booking platform built with **Node.js, Express 5, MongoDB (Mongoose), EJS, Passport.js, JWT, Cloudinary, Leaflet/OpenStreetMap and Bootstrap 5** — white & sunflower-yellow UI with smooth animations.

---

## For reviewers — how each SapphireIQ module is covered

| Module | Checkpoint | Try it on the live site |
|---|---|---|
| **1. Backend foundation** | Backend supports all core Airbnb entities | Open [`/api/v1/listings`](https://sunstay-g4xb.onrender.com/api/v1/listings) (REST API, JSON). Entities: User, Listing, Booking, BookedNight, Review, AuthToken; CRUD for each; session + JWT auth middleware; role & ownership guards. |
| **2. Listings & search** | Users can browse and filter real listings | [Explore](https://sunstay-g4xb.onrender.com/listings): type a place ("Goa"), pick a category, open **Filters** (price, amenities, sort), **Show map**. Results update live from the API with skeleton loaders and empty states. |
| **3. Booking flow end-to-end** | Users can complete a booking without conflicts | Log in as the guest → open any stay → pick dates (booked nights are disabled) → live price quote → **Reserve**. Overlaps are blocked from the date picker down to a unique database index inside a transaction; double-clicks can't create duplicates. |
| **4. Maps, reviews & host dashboard** | Hosts can manage listings; guests can review stays | As the guest, open **"Palm-fringed backwater villa"** → review form (only for completed stays). As the host, open **Host dashboard** → create / edit / pause / delete listings, see earnings and reservations. Map on every listing and in Explore. |
| **5. Deployment & polish** | Fully live, end-to-end platform | Live on Render + MongoDB Atlas + Cloudinary. Separate dev/prod config, image optimisation (sharp → WebP, EXIF stripped), CDN-ready fingerprinted assets, caching, security hardening. |

**Beyond the brief:** email verification & password reset, booking emails, Google sign-in, Razorpay payments (code ready, test mode), security-tested (pentest findings fixed, see below), 36 automated tests.

**A note on the stack:** the PDF brief lists a React frontend, while the course project page specifies Node.js, Express, MongoDB, **EJS**, Passport.js, Cloudinary and Bootstrap. SunStay follows the course page (server-rendered EJS) **and** adds a JSON REST API with JWT auth that the frontend calls with `fetch` for live search, availability, price quotes, wishlist and the map — so the API-driven frontend skills from the brief are covered too.

---

## Quick start (zero setup)

```bash
npm install
npm run dev:memory      # embedded MongoDB replica set + auto-seed → http://localhost:3000
```

Demo accounts (dev seed only) — password **`Password123`**

| Role | Email |
|---|---|
| Guest (has trips + a stay awaiting review) | `guest@sunstay.dev` |
| Host (dashboard with data) | `host@sunstay.dev` |

Reset demo data: PowerShell `$env:RESEED="true"; npm run dev:memory` · bash `RESEED=true npm run dev:memory` (or delete `.mongo-data/` while it is stopped).

Only run one copy at a time — a second `npm run dev:memory` exits with a message telling you the app is already running. Stop it with **Ctrl+C**.

### Showcase deployment (demo data on the live site)

Set `DEMO_MODE=true` on the host. On first boot of an **empty** database the server loads the 25 demo stays,
reviews, bookings and demo accounts, and the login page shows the demo logins. If the database already has any
users or listings it does nothing. Turn it off for a real launch — the demo password is public.

### With your own MongoDB (Atlas / local)

```bash
cp .env.example .env      # set MONGO_URL, secrets, optional Cloudinary/Redis
npm run seed
npm run dev               # nodemon
```

### Full stack in Docker (app + Mongo replica set + Redis)

```bash
SESSION_SECRET=$(openssl rand -base64 48) JWT_SECRET=$(openssl rand -base64 48) docker compose up --build
docker compose exec app node scripts/seed.js
```

### Tests

```bash
npm test     # 36 integration tests on an in-memory MongoDB replica set (no network, no real payments/emails)
```

Covers: CSRF, security headers, NoSQL injection, brute-force lockout, search, pricing, a **6-way concurrent double-booking race** (exactly one wins), idempotent double-submit replay, cancellation, review eligibility & aggregation, ownership checks, XSS stripping, upload sanitising, pentest regressions (lockout abuse, session flooding, calendar hoarding), payment signatures/webhooks/refunds, email verification, password reset and Google account linking.

---

## Payments, email & Google sign-in (optional)

Each integration switches on only when its keys are set (see `.env.example`); without them the app works exactly as before.

| Feature | Provider (free tier) | What it does |
|---|---|---|
| Payments | Razorpay **test mode** | Reserve → dates held for 15 min → Razorpay Checkout → booking confirmed only after the payment signature (or signed webhook) is verified. Unpaid holds expire; late payments are re-held or refunded; cancelling a paid stay refunds it in full. |
| Email verification & password reset | Brevo | Sign-up sends a confirmation link (booking/hosting need a confirmed email); "Forgot password?" sends a single-use 30-minute link that also signs out other sessions and revokes API tokens. Tokens are stored hashed. |
| Booking emails | Brevo | Guest and host are emailed on confirmation and cancellation (with refund info). |
| Google sign-in | Google Cloud OAuth | "Continue with Google"; links to an existing account only when Google says the email is verified. |

## Architecture

```
server.js                 boot, HTTP timeouts, graceful shutdown
src/app.js                middleware pipeline (order matters — see comments)
src/config/               validated env config, Mongo connection, Passport
src/models/               Mongoose schemas + indexes
src/services/             business logic (search, booking engine, reviews)
src/controllers/          web (EJS) controllers
src/routes/web.js         server-rendered pages
src/routes/api.js         REST API v1 (JSON, JWT or session)
src/middleware/           security, CSRF, auth, idempotency, rate limits, uploads, errors
src/lib/                  cache, storage (sharp/Cloudinary), geocoder, asset fingerprinting
views/                    EJS (ejs-mate layout + partials)
public/                   CSS design system + vanilla JS (no inline scripts → strict CSP)
tests/                    node:test + supertest
```

### Preventing double booking (defence in depth)
1. **UI** — booked nights are disabled in the date picker; the Reserve button locks on first click.
2. **API** — dates, max stay, guests and availability are re-validated server-side.
3. **Transaction** — the Booking and one `BookedNight` per night are written atomically (MongoDB replica set / Atlas).
4. **Database** — a **unique index on `{listing, date}`** makes overlapping bookings physically impossible, even under races or without transactions (compensating rollback).
5. **Idempotency keys** — every form carries a one-time key; duplicates wait for and replay the original response.

### No double-click side effects
- Client: all POST forms disable their submit button and show a spinner; restored on back-navigation (bfcache).
- Server: `IdempotencyKey` collection (atomic claim, 24 h TTL) — double-clicks, retries and refreshes replay the first result instead of re-executing. Bookings additionally have a unique `{guest, idempotencyKey}` index.
- Wishlist hearts use atomic `$addToSet`/`$pull` with one in-flight request per listing.

### Security
- **Helmet** with a strict **CSP** (per-request nonce, no third-party scripts — all vendor libs are self-hosted), HSTS in prod, `frame-ancestors 'none'`.
- **CSRF**: stateless signed double-submit token (HMAC) on every form & fetch; multipart verified after parsing.
- **Sessions**: Mongo-backed, `httpOnly`, `SameSite=Lax`, `Secure` + `__Host-` prefix in prod, regenerated on login (fixation-safe).
- **Passwords**: bcrypt (cost 12); brute-force blocking per *account + visitor IP* (5 failures → that IP is blocked for 15 min, so attackers can't lock real owners out), extra delay on accounts under distributed attack, timing-safe login.
- **Abuse limits**: max 3 upcoming stays per listing and 6 in total per guest (no calendar hoarding); no server sessions for anonymous visitors; `POST /api/v1/auth/logout` revokes all API tokens.
- **JWT** API auth (HS256, issuer/audience pinned, revocable via `tokenVersion`).
- **Input**: Joi validation everywhere, `$`/`.` key stripping (NoSQL injection), parameter-pollution guard, HTML stripped from text, body-size limits.
- **Uploads**: type/size/count limits, memory storage, every image **re-encoded by sharp** (strips EXIF/GPS, neutralises malicious files).
- **Rate limits** (Redis-backed when available): global, auth, writes, API — keyed on the real visitor IP (`CLIENT_IP_HEADER` / `TRUST_PROXY`), not the CDN hop.
- Ownership & role checks on every mutating route; open-redirect-safe `returnTo`.
- Production refuses to boot with weak secrets.

### Performance & system design
- **Caching**: read-through cache (Redis or in-process LRU) for search pages, listing details, availability and host stats; **O(1) invalidation by namespace versioning**; **single-flight** loader to prevent cache stampedes.
- **HTTP caching**: public API GETs send `Cache-Control: public, s-maxage, stale-while-revalidate` (CDN-cacheable); HTML is `private, no-cache` with ETags (304s).
- **CDN**: set `CDN_URL` and every static asset is served from it with a content-hash (`?v=`) and `immutable, max-age=1y`. Images are delivered by Cloudinary's CDN with `f_auto,q_auto` and responsive widths.
- gzip **compression**, MongoDB **indexes** for every query path (compound, text, 2dsphere), `.lean()` reads, connection pooling.
- Structured **logging** (pino) with request IDs, `/healthz` + `/readyz`, graceful shutdown, keep-alive tuned for load balancers.

---

## REST API (v1)

| Method | Endpoint | Auth |
|---|---|---|
| POST | `/api/v1/auth/token` → `{ token }` | — |
| GET | `/api/v1/auth/me` | ✔ |
| GET | `/api/v1/listings?q=&category=&minPrice=&maxPrice=&guests=&checkIn=&checkOut=&amenities=&sort=&page=` | — |
| GET | `/api/v1/listings/:id` | — |
| POST / PUT / DELETE | `/api/v1/listings[/:id]` (multipart, `images[]`) | host/owner |
| GET | `/api/v1/listings/:id/availability` | — |
| POST | `/api/v1/listings/:id/quote` `{checkIn, checkOut, guests}` | — |
| POST | `/api/v1/listings/:id/bookings` (send `Idempotency-Key` header) | ✔ |
| GET | `/api/v1/bookings` · POST `/api/v1/bookings/:id/cancel` | ✔ |
| GET / POST / DELETE | `/api/v1/listings/:id/reviews[/:reviewId]` | ✔ (completed stay) |
| POST | `/api/v1/wishlist/:id` | ✔ |
| GET | `/api/v1/host/stats` | host |

Use `Authorization: Bearer <token>` for external clients.

---

## Deploying (Render + Atlas + Cloudinary)

1. Create a free **MongoDB Atlas** cluster and copy its connection string.
2. Create a **Cloudinary** account (cloud name / key / secret).
3. Push this repo to GitHub → Render → **New Blueprint** (uses `render.yaml`). Fill `MONGO_URL`, `APP_URL`, Cloudinary vars; secrets are generated automatically.
4. Optional: add **Redis** (`REDIS_URL`) for shared cache/rate limits across instances, a CDN (`CDN_URL`), and a keyed map tile provider (`MAP_TILE_URL`, e.g. MapTiler) for production traffic.
5. Seed once from the Render shell: `SEED_ALLOW_PRODUCTION=true node scripts/seed.js` (demo data only).
