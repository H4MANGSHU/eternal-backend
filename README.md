# EternalHouse — backend (JSON API)

Express API for the EternalHouse store: PostgreSQL (RDS/Aurora IAM auth supported), Valkey/Redis cache, Stripe Checkout,
Google OAuth, Brevo email. **No HTML, no static files** — the storefront (`eternalhouse-ui`) and the admin
(`eternalhouse-dashboard`) are separate repos that call this API.

```
src/server.js            app wiring (CORS, CSRF, sessions, rate limits, JSON errors)
src/routes/catalog.js    storefront page data   GET /api/home /shop /product/:slug /lookbook /checkout /orders /orders/:no /me
src/routes/api.js        cart, checkout, Stripe return, admin mutations
src/routes/admin.js      dashboard data         GET /api/admin/reports|products|orders|users|emails   (admins only)
src/routes/stripeWebhook.js   POST /api/stripe/webhook (raw body + signature)
src/auth/googleOAuth.js  /auth/google?app=ui|dashboard, /auth/google/callback, /auth/dev (dev only), /auth/logout
db/schema.sql  data/catalog.csv  scripts/
```
Every page-data response is `{ ctx, ...data }` where `ctx = { user, cartCount, csrf, cfg }`.

## Run
```
cp .env.example .env     # fill in; see the comments
npm install
psql "$DATABASE_URL" -f db/schema.sql && npm run seed
npm start                # http://localhost:4000
```

## How the three repos connect
Each front-end proxies `/api`, `/auth` (and the UI also `/media/p`, `/media/l`) to this backend, so **cookies are first-party on
each front-end's own domain** and no third-party-cookie/CORS trouble. Because of that the backend must know the public origins:

| backend `.env` | meaning |
|---|---|
| `UI_ORIGIN` | public origin of the storefront (OAuth redirect, Stripe return URLs, CSRF origin check) |
| `DASHBOARD_ORIGIN` | public origin of the dashboard |
| `ALLOWED_HOSTS` | this API's own hostname (what the front-ends put in `Host`) — required in production |

**Google OAuth:** add *both* `UI_ORIGIN/auth/google/callback` and `DASHBOARD_ORIGIN/auth/google/callback` as authorised redirect URIs
on the same OAuth client (the server prints them at boot; `/auth/debug` lists them in dev). **Stripe webhook:** point it straight at
the backend: `https://<api-host>/api/stripe/webhook`. **Admins:** list emails in `ADMIN_EMAILS`, or promote users on the dashboard.

If you ever call the API straight from a browser on another domain, CORS for the two origins is already enabled (with credentials);
use `COOKIE_SAMESITE=none` (https) or a shared `COOKIE_DOMAIN`.

## Database connection test (RDS / IAM)
```
npm run check:db
```
Uses `DB_HOST/DB_PORT/DB_NAME/DB_USER` (+ `DB_IAM_AUTH=1` with AWS credentials, or `DATABASE_URL`). To test with a token you generated yourself:
```
DB_IAM_TOKEN="$(aws rds generate-db-auth-token --hostname $DB_HOST --port 5432 --region eu-north-1 --username postgres)" npm run check:db
```
It prints target, auth mode, TLS, latency, server version, and a hint for the usual failures (timeout → security group / public access,
PAM auth failed → expired token or missing `GRANT rds_iam`, …). `npm run check:cloud` additionally checks Valkey and S3.
Never put the token or AWS keys in git.

## Tests
```
npm run verify        # 93 checks: Postgres, Valkey, OAuth URIs (UI + dashboard), JSON endpoints, CORS/CSRF, cart→checkout→email→admin, race, Valkey-down
npm run test:stripe   # 47 checks against a local fake Stripe API (no key/network)
```
Both need a Postgres (`DATABASE_URL`) and Valkey/Redis (`VALKEY_URL`) with the schema seeded.

## Payments
Stripe Checkout (hosted, INR). Orders turn *paid* only after the session is re-fetched from Stripe and amount/currency/order match,
via the return URL or the signed webhook (idempotent). Production refuses to start without `STRIPE_SECRET_KEY`. Without a key,
development runs in simulated-payment mode. Cancelling a paid order in the dashboard refunds it and restocks.

## Simulated order tracking
`GET /api/orders/:no` also returns `tracking` (Flipkart-style: Created → Approved → Packed → Ready To Dispatch → Pick up Complete → Delivered,
courier partner, forward/shipment IDs, expected delivery). It is **fake and deterministic** (seeded by the order number): delivery lands
6–30 days after the order, and stages tick over as real time passes. Admin "shipped"/"delivered" statuses are respected.
Logic: `src/services/tracking.js`; shown on the UI's order page. Replace it with a real courier API later without touching the UI.
