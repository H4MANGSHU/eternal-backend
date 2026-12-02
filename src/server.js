'use strict';
// EternalHouse backend — JSON API only. The storefront (ui) and admin (dashboard) are separate apps that talk to this.
const path = require('path');
const fs = require('fs');
const express = require('express');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const cfg = require('./config/env');
const { query, warm, DbBusyError, isTransient } = require('./db/pool');
const valkey = require('./cache/valkey');
const catalogCache = require('./cache/catalogCache');
const { csp, hostGuard, cors, csrf, cookies } = require('./middleware/security');
const { sessionMw, flushAllSessions } = require('./middleware/session');
const { router: authRouter } = require('./auth/googleOAuth');
const art = require('./services/art');

const rootDir = fs.existsSync(path.join(process.cwd(), 'db', 'schema.sql')) ? process.cwd() : path.join(__dirname, '..');
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.set('etag', 'strong');

// Health check sits before hostGuard so AWS ALB / ECS target-group checks using private container IPs succeed.
app.get('/api/health', async (req, res) => {
  const out = { db: { ok: false }, valkey: await valkey.ping() };
  if (Array.isArray(cfg.configProblems) && cfg.configProblems.length) out.configProblems = cfg.configProblems;
  try { const t = Date.now(); await query('SELECT 1'); out.db = { ok: true, ms: Date.now() - t }; } catch (e) { out.db = { ok: false, reason: e.message }; }
  res.status(out.db.ok ? 200 : 503).json({ ok: out.db.ok, ...out });
});

app.use(hostGuard);
app.use(csp());
app.use(cors);
app.use(compression({ threshold: 1024, level: 1 }));

app.get('/', (req, res) => res.json({ service: 'eternalhouse-backend', ok: true, docs: 'JSON API under /api, auth under /auth, generated art under /media' }));

// ---- generated product / lookbook visuals (memoized in RAM for <1ms hits) ----
let productIndex = null;
let productIndexAt = 0;
const svgCache = new Map();
async function products(force) {
  if (!productIndex || force || Date.now() - productIndexAt > 10 * 60 * 1000) {
    const { rows } = await query('SELECT id, brand, name, category, subcategory FROM products');
    productIndex = new Map(rows.map((r) => [r.id, r]));
    productIndexAt = Date.now();
  }
  return productIndex;
}
function sendSvg(res, svg) {
  res.set({ 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  res.send(svg);
}
app.get('/media/p/:id/:n.svg', async (req, res, next) => {
  try {
    const pid = parseInt(req.params.id, 10);
    const n = parseInt(req.params.n, 10);
    if (!Number.isInteger(pid) || ![1, 2, 3, 4].includes(n)) return res.status(404).end();
    const key = `p:${pid}:${n}`;
    let svg = svgCache.get(key);
    if (!svg) {
      let p = (await products()).get(pid);
      if (!p && Date.now() - productIndexAt > 30000) p = (await products(true)).get(pid);
      if (!p) return res.status(404).end();
      svg = art.render(p, n);
      if (svgCache.size > 3000) svgCache.clear();
      svgCache.set(key, svg);
    }
    sendSvg(res, svg);
  } catch (e) { next(e); }
});
// real CSV product photography (served cleanly as /media/r/<key>/<1..4>.jpg; falls back to S3 when not bundled on serverless)
const realMediaDir = path.join(rootDir, 'data', 'real-media');
app.use('/media/r', express.static(realMediaDir, {
  maxAge: '1h',
  index: false,
  setHeaders: (res) => res.set({ 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" }),
}));
let mediaS3Client = null;
app.get('/media/r/:key/:file', async (req, res, next) => {
  try {
    const key = String(req.params.key || ''), file = String(req.params.file || '');
    if (!/^[a-z0-9_-]{4,64}$/i.test(key) || !/^[1-9]\.(jpg|jpeg|png|webp)$/i.test(file) || !cfg.s3.bucket) return res.status(404).end();
    if (!mediaS3Client) {
      const { S3Client } = require('@aws-sdk/client-s3');
      mediaS3Client = new S3Client({ region: cfg.s3.region });
    }
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    const obj = await mediaS3Client.send(new GetObjectCommand({ Bucket: cfg.s3.bucket, Key: `media/r/${key}/${file}` }));
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const bytes = await obj.Body.transformToByteArray();
    res.set({
      'Content-Type': obj.ContentType || mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    }).send(Buffer.from(bytes));
  } catch (e) {
    if (e && (e.name === 'NoSuchKey' || (e.$metadata && e.$metadata.httpStatusCode === 404))) return res.status(404).end();
    next(e);
  }
});
const uploadCache = new Map();
app.get('/media/u/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) return res.status(404).end();
    const hit = uploadCache.get(id);
    if (hit) {
      return res.set({ 'Content-Type': hit.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'" }).send(hit.data);
    }
    const { rows } = await query('SELECT mime, data FROM product_images WHERE id=$1', [id]);
    if (!rows[0]) return res.status(404).end();
    if (uploadCache.size > 500) uploadCache.clear();
    uploadCache.set(id, rows[0]);
    res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'" }).send(rows[0].data);
  } catch (e) { next(e); }
});
app.get('/media/l/:id.svg', async (req, res, next) => {
  try {
    const lid = parseInt(req.params.id, 10) || 0;
    const key = `l:${lid}`;
    let svg = svgCache.get(key);
    if (!svg) {
      const { rows } = await query('SELECT title, designer, year FROM lookbook WHERE id=$1', [lid]);
      if (!rows[0]) return res.status(404).end();
      svg = art.renderLook(rows[0]);
      if (svgCache.size > 3000) svgCache.clear();
      svgCache.set(key, svg);
    }
    sendSvg(res, svg);
  } catch (e) { next(e); }
});

// ---- Webhooks: raw body + signature check, mounted before express.json() and CSRF ----
app.post('/api/razorpay/webhook', express.raw({ type: 'application/json', limit: '1mb' }), require('./routes/razorpayWebhook'));
app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), require('./routes/stripeWebhook'));

// ---- API ----
app.use(cookies);
// Admin photo upload: raw image bytes (jpeg/png/webp, <= 4 MB). Parsed here so the 20 kb JSON limit below stays tight everywhere else.
app.use('/api/admin/images', express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' }));
// Product create/edit carry descriptions (JSON, no images), a little more room than the default.
app.use('/api/admin/product', express.json({ limit: '64kb' }));
app.use(express.json({ limit: '20kb' }));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));
app.use(csrf);
app.use('/auth', rateLimit({ windowMs: 10 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false }));
app.use('/api', rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: true, legacyHeaders: false }));
app.use(sessionMw);

// Load the signed-in user once per request. FIX: a short in-memory cache avoids one DB round trip per request
// (the main source of pool pressure); role changes show up within USER_TTL_MS.
const USER_TTL_MS = 120000;
const userCache = new Map();
app.locals.dropUser = (id) => userCache.delete(id);
setInterval(() => { const now = Date.now(); for (const [k, v] of userCache) if (v.exp < now) userCache.delete(k); }, 60000).unref();
app.use(async (req, res, next) => {
  try {
    req.user = null;
    const uid = req.session && req.session.uid;
    if (uid) {
      const hit = userCache.get(uid);
      if (hit && hit.exp > Date.now()) { req.user = hit.user; return next(); }
      const { rows } = await query('SELECT id, email, name, username, phone, picture, role FROM users WHERE id=$1', [uid]);
      if (rows[0]) { req.user = rows[0]; userCache.set(uid, { user: rows[0], exp: Date.now() + USER_TTL_MS }); } else delete req.session.uid;
    }
    next();
  } catch (e) { next(e); }
});

app.use(authRouter);
app.use('/api', require('./routes/catalog'));
app.use('/api', require('./routes/api'));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err instanceof DbBusyError || isTransient(err) ? 503 : err.type === 'entity.parse.failed' || err.type === 'entity.too.large' ? 400 : err.status || 500;
  if (status >= 500) console.error('[error]', err.message);
  if (status === 503) res.set('Retry-After', '2');
  const msg = status === 503 ? 'Busy, please retry' : status < 500 && err.message ? err.message : 'Something went wrong';
  res.status(status).json({ error: msg });
});

// Apply the (idempotent) schema additions at boot so a fresh deploy never needs a manual migration.
const schemaFile = path.join(rootDir, 'db', 'schema.sql');
const migrate = () => (fs.existsSync(schemaFile)
  ? query(fs.readFileSync(schemaFile, 'utf8')).then(() => console.log('[db] schema up to date'))
  : Promise.resolve())
  .catch((e) => console.error('[db] schema migration FAILED:', e.message));
valkey.init();
if (!cfg.isVercel && (cfg.db.host || cfg.db.url)) {
  warm(2);
  migrate().then(() => {
    catalogCache.warm().catch(() => {});
    products(true).catch(() => {});
  });
  const mailSvc = require('./services/mail');
  setInterval(() => mailSvc.flushDueEmails(15).catch(() => {}), 60 * 1000).unref();
}

if (require.main === module && !cfg.isVercel) {
  const server = app.listen(cfg.port, () => {
    console.log(`EternalHouse backend listening on :${cfg.port}  (${cfg.isProd ? 'production' : 'development'})`);
    console.log(`[origins] ui ${cfg.uiOrigin} | dashboard ${cfg.dashboardOrigin} | hosts ${cfg.allowedHosts.join(', ')}`);
    console.log(`[oauth] Redirect URIs to whitelist in Google Cloud Console: ${cfg.google.redirectUris.ui}  and  ${cfg.google.redirectUris.dashboard}`);
    console.log(`[oauth] Google ${cfg.googleConfigured ? 'configured' : 'NOT configured'}${cfg.devLogin ? ' | DEV_LOGIN on' : ''}`);
    if (!cfg.googleConfigured) {
      const miss = [!cfg.google.clientId && 'GOOGLE_CLIENT_ID', (!cfg.google.clientSecret || cfg.google.clientSecret.length <= 8 || /^(dev-google-secret|REPLACE_|CHANGE_ME)/i.test(cfg.google.clientSecret)) && 'GOOGLE_CLIENT_SECRET'].filter(Boolean);
      console.warn(`[oauth] WARNING: Google sign-in is OFF — missing/invalid in backend/.env: ${miss.join(', ')}`);
    }
    if (!cfg.adminEmails.length) console.warn('[oauth] WARNING: ADMIN_EMAILS is empty — no Google account will get admin access (username/password admin login still works)');
    console.log(`[pay] mode: ${cfg.paymentMode}${cfg.paymentMode === 'razorpay' ? (cfg.razorpayTestMode ? ' (Razorpay TEST)' : ' (Razorpay LIVE)') : cfg.stripeConfigured ? (cfg.stripeTestMode ? ' (Stripe TEST)' : ' (Stripe LIVE)') : ''} | help AI ${cfg.groqConfigured ? 'ON' : 'off'}`);
    console.log(`[mail] ${(cfg.mail.smtp.user && cfg.mail.smtp.pass && cfg.mail.from) ? `smtp (${cfg.mail.smtp.host}:${cfg.mail.smtp.port} as ${cfg.mail.smtp.user})` : 'logged-only (no SMTP)'}`);
  });

  function shutdown() {
    server.close(async () => {
      await Promise.allSettled([catalogCache.flushViewsToDb(), flushAllSessions(), valkey.close()]);
      require('./db/pool').pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 5000).unref();
  }
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
}

module.exports = app;
