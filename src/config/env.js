'use strict';
require('dotenv').config();

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const isVercel = env.VERCEL === '1';
const PLACEHOLDER = /^(dev-google-secret|REPLACE_|CHANGE_ME)/i;

const int = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
};
const list = (v) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const normOrigin = (raw, fallback) => {
  const v = String(raw || '').trim().replace(/\/+$/, '') || fallback;
  const withProto = /^https?:\/\//i.test(v) ? v : (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(v) ? 'http://' : 'https://') + v;
  try { return new URL(withProto).origin; } catch (_) { return withProto; }
};

const rawStripeKey = (env.STRIPE_SECRET_KEY || '').trim();
const rawWebhookSecret = (env.STRIPE_WEBHOOK_SECRET || '').trim();
// If user placed a Razorpay key (rzp_test_... / rzp_live_...) in STRIPE_SECRET_KEY, honor it automatically too.
const rzpKeyFromStripeEnv = /^rzp_(test|live)_[A-Za-z0-9]{6,}$/.test(rawStripeKey) ? rawStripeKey : '';
const rzpKeyId = (env.RAZORPAY_KEY_ID || rzpKeyFromStripeEnv || '').trim();
const rzpKeySecret = (env.RAZORPAY_KEY_SECRET || (rzpKeyFromStripeEnv ? rawWebhookSecret : '') || '').trim();

const cfg = {
  isProd,
  isVercel,
  port: int(env.PORT, 4000),
  allowedHosts: list(env.ALLOWED_HOSTS),
  uiOrigin: normOrigin(
    (isVercel && (!(env.UI_ORIGIN || env.APP_ORIGIN) || /^(http:\/\/localhost\b|https?:\/\/replace_with_)/i.test(env.UI_ORIGIN || env.APP_ORIGIN)))
      ? 'https://eternal-ui.vercel.app'
      : (env.UI_ORIGIN || env.APP_ORIGIN),
    isVercel ? 'https://eternal-ui.vercel.app' : 'http://localhost:3000'
  ),
  dashboardOrigin: normOrigin(
    (isVercel && (!env.DASHBOARD_ORIGIN || /^(http:\/\/localhost\b|https?:\/\/replace_with_)/i.test(env.DASHBOARD_ORIGIN)))
      ? 'https://eternal-dashboard.vercel.app'
      : env.DASHBOARD_ORIGIN,
    isVercel ? 'https://eternal-dashboard.vercel.app' : 'http://localhost:3001'
  ),
  cookie: { sameSite: (env.COOKIE_SAMESITE || 'lax').toLowerCase(), domain: (env.COOKIE_DOMAIN || '').trim() || undefined },
  db: {
    url: env.DATABASE_URL,
    poolMax: int(env.DB_POOL_MAX, 10),
    acquireTimeoutMs: int(env.DB_ACQUIRE_TIMEOUT_MS, 8000),
    statementTimeoutMs: int(env.DB_STATEMENT_TIMEOUT_MS, 10000),
    host: (env.DB_HOST || '').trim(),
    port: int(env.DB_PORT, 5432),
    name: env.DB_NAME || 'postgres',
    user: env.DB_USER || 'postgres',
    password: env.DB_PASSWORD || '',
    iamToken: (env.DB_IAM_TOKEN || '').trim(),
    iamAuth: env.DB_IAM_AUTH === '1',
    ssl: env.DB_SSL !== '0',
    region: env.AWS_REGION || env.AWS_DEFAULT_REGION || 'eu-north-1',
  },
  s3: { bucket: (env.S3_BUCKET || '').trim(), region: env.S3_REGION || env.AWS_REGION || 'eu-north-1' },
  valkey: {
    url: env.VALKEY_URL || env.REDIS_URL,
    host: (env.VALKEY_HOST || '').trim(),
    port: int(env.VALKEY_PORT, 6379),
    tls: env.VALKEY_TLS !== '0',
    connectTimeoutMs: int(env.VALKEY_CONNECT_TIMEOUT_MS, 500),
    ttlSeconds: 3600,
  },
  sessionSecret: env.SESSION_SECRET || '',
  google: {
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: (isVercel && /^(http:\/\/localhost\b|https?:\/\/replace_with_)/i.test(env.GOOGLE_REDIRECT_URI || ''))
      ? ''
      : (env.GOOGLE_REDIRECT_URI || ''),
    dashboardRedirectUri: (isVercel && /^(http:\/\/localhost\b|https?:\/\/replace_with_)/i.test(env.GOOGLE_DASHBOARD_REDIRECT_URI || ''))
      ? ''
      : (env.GOOGLE_DASHBOARD_REDIRECT_URI || ''),
  },
  adminEmails: list(env.ADMIN_EMAILS),
  admin: { username: (env.ADMIN_USERNAME || '').trim(), passwordHash: (env.ADMIN_PASSWORD_HASH || env.ADMIN_PASSWORD || '').trim() },
  devLogin: env.DEV_LOGIN === '1' && !isProd,
  usdInr: Number(env.USD_INR) || 92.5,
  razorpay: {
    keyId: rzpKeyId,
    keySecret: rzpKeySecret,
    webhookSecret: (env.RAZORPAY_WEBHOOK_SECRET || '').trim(),
    apiBase: (env.RAZORPAY_API_BASE || 'https://api.razorpay.com/v1').replace(/\/+$/, ''),
  },
  stripe: {
    secretKey: rzpKeyFromStripeEnv ? '' : rawStripeKey,
    webhookSecret: rzpKeyFromStripeEnv ? '' : rawWebhookSecret,
    apiBase: (env.STRIPE_API_BASE || '').trim(),
  },
  groq: {
    apiKey: (env.GROQ_API_KEY || '').trim(),
    model: (env.GROQ_MODEL || 'qwen/qwen3.8-27b').trim(),
    apiBase: (env.GROQ_API_BASE || 'https://api.groq.com/openai/v1').replace(/\/+$/, ''),
  },
  geoapify: {
    apiKey: (env.GEOAPIFY_API_KEY || '').trim(),
    apiBase: (env.GEOAPIFY_API_BASE || 'https://api.geoapify.com/v1').replace(/\/+$/, ''),
  },
  mail: {
    from: (env.MAIL_FROM || env.EMAIL_FROM || '').trim(),
    refreshToken: env.GMAIL_REFRESH_TOKEN || '',
    brevoKey: env.BREVO_API_KEY || '',
    smtp: {
      host: (env.SMTP_HOST || 'smtp-relay.brevo.com').trim(),
      port: int(env.SMTP_PORT, 587),
      user: (env.SMTP_USER || '').trim(),
      pass: (env.SMTP_KEY || env.SMTP_PASS || '').trim(),
    },
    brevoBase: (env.BREVO_API_BASE || 'https://api.brevo.com').replace(/\/+$/, ''),
  },
};

cfg.googleConfigured =
  !!cfg.google.clientId && !!cfg.google.clientSecret && !PLACEHOLDER.test(cfg.google.clientSecret) && cfg.google.clientSecret.length > 8;
cfg.adminPasswordLogin = !!cfg.admin.username && !!cfg.admin.passwordHash;
cfg.razorpayConfigured = /^rzp_(test|live)_[A-Za-z0-9]{6,}$/.test(cfg.razorpay.keyId) && cfg.razorpay.keySecret.length >= 8;
cfg.razorpayTestMode = cfg.razorpayConfigured && cfg.razorpay.keyId.includes('_test_');
cfg.stripeConfigured = /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,}$/.test(cfg.stripe.secretKey);
cfg.stripeTestMode = cfg.stripeConfigured && cfg.stripe.secretKey.includes('_test_');
cfg.paymentMode = (cfg.stripe.apiBase && cfg.stripeConfigured) ? 'stripe' : cfg.razorpayConfigured ? 'razorpay' : 'stripe';
cfg.groqConfigured = cfg.groq.apiKey.length > 10;
cfg.geoapifyConfigured = cfg.geoapify.apiKey.length >= 16;

const problems = [];
const parse = (name, v) => { try { return new URL(v); } catch { problems.push(`${name} is not a valid URL`); return null; } };
const ui = parse('UI_ORIGIN', cfg.uiOrigin);
const dash = parse('DASHBOARD_ORIGIN', cfg.dashboardOrigin);
cfg.appOrigin = cfg.uiOrigin;
cfg.origins = [...new Set([cfg.uiOrigin, cfg.dashboardOrigin, ...(env.EXTRA_ORIGINS || '').split(',').map((s) => normOrigin(s, '')).filter(Boolean)].map((o) => o.toLowerCase()))];
const CB = '/auth/google/callback';
cfg.google.redirectUris = { ui: cfg.google.redirectUri || `${cfg.uiOrigin}${CB}`, dashboard: cfg.google.dashboardRedirectUri || `${cfg.dashboardOrigin}${CB}` };
cfg.google.redirectUri = cfg.google.redirectUris.ui;
for (const [app, o] of [['ui', ui], ['dashboard', dash]]) {
  const r = parse(`Google redirect URI (${app})`, cfg.google.redirectUris[app]);
  if (r && o && r.origin !== o.origin) problems.push(`Google redirect URI for ${app} (${r.origin}) must equal its origin (${o.origin})`);
  if (r && r.pathname !== CB) problems.push(`Google redirect URI for ${app} must end with ${CB}`);
}
if (isProd && ui && ui.protocol !== 'https:') problems.push('UI_ORIGIN must be https in production');
if (isProd && dash && dash.protocol !== 'https:') problems.push('DASHBOARD_ORIGIN must be https in production');
if (isVercel) {
  for (const h of [env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_URL, env.VERCEL_BRANCH_URL]) {
    const clean = String(h || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    if (clean && !cfg.allowedHosts.includes(clean)) cfg.allowedHosts.push(clean);
  }
}
if (!['lax', 'none', 'strict'].includes(cfg.cookie.sameSite)) problems.push('COOKIE_SAMESITE must be lax, strict or none');
if (!cfg.allowedHosts.length) cfg.allowedHosts.push(`localhost:${cfg.port}`, `127.0.0.1:${cfg.port}`, `backend:${cfg.port}`);
if (!cfg.db.url && !cfg.db.host) problems.push('DATABASE_URL or DB_HOST is required');
if (cfg.stripe.secretKey && !cfg.stripeConfigured) problems.push('STRIPE_SECRET_KEY does not look like a Stripe key (expected sk_/rk_ + test_/live_)');

if (isProd) {
  if (!env.ALLOWED_HOSTS && !isVercel) problems.push('ALLOWED_HOSTS is required (the backend\'s own hostname)');
  if (cfg.sessionSecret.length < 32) problems.push('SESSION_SECRET must be >= 32 chars');
  if (!cfg.googleConfigured) problems.push('GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET (real values) are required');
  if (!cfg.razorpayConfigured && !cfg.stripeConfigured) problems.push('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (or STRIPE_SECRET_KEY) is required in production');
  if (cfg.paymentMode === 'stripe' && !cfg.stripe.webhookSecret) console.warn('[config] WARNING: STRIPE_WEBHOOK_SECRET is not set; payments are only confirmed when the customer returns to the site');
  if (cfg.razorpayTestMode || cfg.stripeTestMode) console.warn('[config] WARNING: running in production with a TEST payment key — no real money will move');
  cfg.configProblems = problems;
  if (problems.length) {
    console.error('FATAL config errors:\n - ' + problems.join('\n - '));
    if (!isVercel) process.exit(1);
    if (!cfg.sessionSecret) cfg.sessionSecret = require('crypto').randomBytes(32).toString('hex');
  }
} else {
  if (!cfg.razorpayConfigured && !cfg.stripeConfigured) console.warn('[config] WARNING: No payment key configured (set RAZORPAY_KEY_ID/SECRET or STRIPE_SECRET_KEY) — checkout is disabled');
  if (!cfg.sessionSecret) cfg.sessionSecret = require('crypto').randomBytes(32).toString('hex');
  problems.forEach((p) => console.warn('[config] WARNING:', p));
}

module.exports = cfg;
