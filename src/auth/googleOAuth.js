'use strict';
/**
 * Google OAuth 2.0 / OIDC — Authorization Code + PKCE (S256), single-use state + nonce.
 *
 * redirect_uri_mismatch fix:
 *  1. The redirect URI is a single constant (cfg.google.redirectUri) used for BOTH the authorize
 *     request and the token exchange. It is never derived from the incoming Host header.
 *  2. It is validated against APP_ORIGIN at boot (see config/env.js).
 *  3. server.js 308-redirects any non-canonical host (e.g. 127.0.0.1 -> localhost) so the session
 *     cookie that holds state/nonce/PKCE is always on the same host Google redirects back to.
 *  4. The exact URI to whitelist in Google Cloud Console is printed at boot and on /auth/debug (dev).
 */
const express = require('express');
const crypto = require('crypto');
const { Issuer, generators } = require('openid-client');
const cfg = require('../config/env');
const { query, tx } = require('../db/pool');
const cart = require('../services/cart');
const wishlist = require('../services/wishlist');
const mail = require('../services/mail');
const password = require('./password');
const rateLimit = require('express-rate-limit');

const router = express.Router();

// Static Google metadata: no network call at boot, and no discovery failure can block startup.
const googleIssuer = new Issuer({
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  userinfo_endpoint: 'https://openidconnect.googleapis.com/v1/userinfo',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
});

// One OIDC client; the redirect URI is passed per request and chosen from a fixed allow-list (never from request headers).
let client = null;
function getClient() {
  if (!cfg.googleConfigured) return null;
  if (!client) {
    client = new googleIssuer.Client({
      client_id: cfg.google.clientId,
      client_secret: cfg.google.clientSecret,
      redirect_uris: Object.values(cfg.google.redirectUris),
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post',
    });
    client[require('openid-client').custom.clock_tolerance] = 10;
  }
  return client;
}
const appOf = (v) => (v === 'dashboard' ? 'dashboard' : 'ui');

function safeNext(n) {
  if (typeof n !== 'string' || n.length > 300) return '/';
  if (!n.startsWith('/') || n.startsWith('//') || n.includes('\\') || /[\u0000-\u001f]/.test(n)) return '/';
  return n;
}

async function upsertUser({ sub, email, name, picture, verified }) {
  const role = cfg.adminEmails.includes(email.toLowerCase()) ? 'admin' : null;
  const { rows } = await query(
    `INSERT INTO users (google_sub, email, name, picture, email_verified, role, last_login)
     VALUES ($1,$2,$3,$4,$5,COALESCE($6,'customer'), now())
     ON CONFLICT (email) DO UPDATE SET
       google_sub = COALESCE(users.google_sub, EXCLUDED.google_sub),
       name = CASE WHEN users.name = '' THEN EXCLUDED.name ELSE users.name END,
       picture = EXCLUDED.picture, email_verified = users.email_verified OR EXCLUDED.email_verified,
       role = CASE WHEN $6 = 'admin' THEN 'admin' ELSE users.role END,
       last_login = now()
     RETURNING id, email, name, username, phone, role, created_at, (xmax = 0) AS created`,
    [sub, email.toLowerCase(), name || '', picture || null, !!verified, role]);
  return rows[0];
}

function welcomeSubject(user) {
  const n = String((user && (user.name || user.username)) || '').trim();
  const first = (n && !n.includes('@')) ? n.split(/\s+/)[0] : '';
  return first ? `Welcome to EternalHouse, ${first}` : 'Welcome to EternalHouse';
}

// Awaits SMTP send with a safe timeout so Vercel serverless functions finish sending welcome emails before exit,
// while never failing account creation on transient mail blips.
async function sendWelcomeSafe(user) {
  if (!user || !user.email) return { ok: false };
  try {
    const html = mail.templates.welcome(user, { storeUrl: cfg.uiOrigin });
    return await Promise.race([
      mail.sendNow(user.email, welcomeSubject(user), html, 'registration'),
      new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 'deferred' }), 4500)),
    ]);
  } catch (e) {
    console.error('[mail] welcome send failed:', e.message);
    return { ok: false, error: e.message };
  }
}

async function establishSession(req, user) {
  const prevCartId = req.session.cartId;
  await new Promise((res, rej) => req.session.regenerate((e) => (e ? rej(e) : res()))); // anti-fixation
  req.session.uid = user.id;
  await new Promise((res, rej) => req.session.save((e) => (e ? rej(e) : res())));
  if (prevCartId) {
    await Promise.all([
      cart.merge('a:' + prevCartId, 'u:' + user.id),
      wishlist.merge('a:' + prevCartId, 'u:' + user.id),
    ]);
  }
}

router.get('/auth/google', (req, res, next) => {
  if (req.query.app === 'dashboard') return res.redirect('/login?e=pw_only');
  const c = getClient();
  if (!c) return res.redirect('/login?e=not_configured');
  const state = generators.state();
  const nonce = generators.nonce();
  const verifier = generators.codeVerifier();
  const app = appOf(req.query.app); // which front-end started the login: 'ui' (storefront) or 'dashboard'
  const redirectUri = cfg.google.redirectUris[app];
  req.session.oauth = { state, nonce, verifier, redirectUri, next: safeNext(req.query.next), t: Date.now() };
  const url = c.authorizationUrl({
    scope: 'openid email profile',
    redirect_uri: redirectUri, // same value is replayed from the session in callback()
    state, nonce,
    code_challenge: generators.codeChallenge(verifier),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  req.session.save((e) => (e ? next(e) : res.redirect(url)));
});

router.get('/auth/google/callback', async (req, res, next) => {
  try {
    const c = getClient();
    const o = req.session.oauth;
    delete req.session.oauth; // single use
    // FIX: report what Google said (e.g. access_denied) before falling back to "expired", and send dashboard logins back to the dashboard login page.
    if (req.query.error) return res.redirect('/login?e=' + encodeURIComponent(String(req.query.error).replace(/[^a-z_]/gi, '').slice(0, 40) || 'failed'));
    if (!c) return res.redirect('/login?e=not_configured');
    if (!o || Date.now() - o.t > 10 * 60 * 1000) {
      if (!o) console.warn('[oauth] callback without a saved login attempt: the session cookie was not sent back (cookie blocked, different host than the one that started login, or the sign-in page was reopened).');
      return res.redirect('/login?e=expired');
    }
    const params = c.callbackParams(req);
    const tokenSet = await c.callback(o.redirectUri, params,
      { state: o.state, nonce: o.nonce, code_verifier: o.verifier });
    const claims = tokenSet.claims();
    if (!claims.email || !(claims.email_verified === true || claims.email_verified === 'true')) return res.redirect('/login?e=unverified');
    const displayName = String(claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' ') || '').trim();
    const user = await upsertUser({ sub: claims.sub, email: claims.email, name: displayName, picture: claims.picture, verified: true });
    if (req.app.locals.dropUser) req.app.locals.dropUser(user.id);
    await establishSession(req, user);
    if (user.created) await sendWelcomeSafe(user);
    res.redirect(safeNext(o.next));
  } catch (e) {
    // FIX: the old log line only said e.message; Google's own reason (invalid_grant, redirect_uri_mismatch, invalid_client…) is what you need to fix it.
    console.error('[oauth] callback failed:', e.name, '-', e.message, e.error ? `| google error: ${e.error}${e.error_description ? ' (' + e.error_description + ')' : ''}` : '', o && o.redirectUri ? `| redirect_uri used: ${o.redirectUri}` : '');
    if (e.error === 'invalid_client') return res.redirect('/login?e=bad_client');
    res.redirect('/login?e=failed');
  }
});

// Dev-only login so the whole DFD can be exercised without Google credentials.
router.post('/auth/dev', async (req, res, next) => {
  if (!cfg.devLogin) return res.status(404).end();
  try {
    const email = String(req.body.email || 'dev@eternalhouse.local').toLowerCase().slice(0, 120);
    const user = await upsertUser({ sub: null, email, name: req.body.name || 'Dev User', picture: null, verified: true });
    await establishSession(req, user);
    if (user.created) await sendWelcomeSafe(user);
    res.redirect(safeNext(req.body.next));
  } catch (e) { next(e); }
});

// Username + password admin sign-in (credentials live in backend/.env as ADMIN_USERNAME + ADMIN_PASSWORD_HASH).
const adminLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.redirect('/login?e=locked') });
router.post('/auth/admin-login', adminLimiter, async (req, res, next) => {
  try {
    if (!cfg.adminPasswordLogin) return res.redirect('/login?e=pw_not_configured');
    const u = String(req.body.username || '').trim().slice(0, 80);
    const p = String(req.body.password || '').slice(0, 200);
    const userOk = u.length === cfg.admin.username.length && crypto.timingSafeEqual(Buffer.from(u), Buffer.from(cfg.admin.username));
    const passOk = password.verify(p, cfg.admin.passwordHash); // always run: constant work whether or not the username matched
    if (!userOk || !passOk) return res.redirect('/login?e=badcreds&next=' + encodeURIComponent(safeNext(req.body.next)));
    const email = `${cfg.admin.username.toLowerCase().replace(/[^a-z0-9._-]/g, '')}@admin.eternalhouse.local`;
    const { rows } = await query(
      `INSERT INTO users (email, name, email_verified, role, last_login) VALUES ($1,$2,true,'admin', now())
       ON CONFLICT (email) DO UPDATE SET role='admin', last_login=now() RETURNING id, email, name, role`, [email, cfg.admin.username]);
    await establishSession(req, rows[0]);
    if (req.app.locals.dropUser) req.app.locals.dropUser(rows[0].id);
    res.redirect(safeNext(req.body.next));
  } catch (e) { next(e); }
});

router.get('/auth/debug', (req, res) => {
  if (cfg.isProd) return res.status(404).end();
  res.json({
    register_these_exact_redirect_uris: cfg.google.redirectUris,
    register_this_exact_redirect_uri: cfg.google.redirectUris.ui,
    also_add_authorized_javascript_origins: cfg.origins,
    google_configured: cfg.googleConfigured,
    admin_password_login: cfg.adminPasswordLogin,
    admin_emails_count: cfg.adminEmails.length,
  });
});

router.post('/auth/logout', (req, res, next) => {
  req.session.destroy((e) => {
    if (e) return next(e);
    res.clearCookie('rs.sid', { path: '/', ...(cfg.cookie.domain ? { domain: cfg.cookie.domain } : {}) });
    res.redirect('/');
  });
});

// ---- Customer Password Sign-In + 6-Digit Email OTP Password Change ----
const otpHash = (userId, code) => crypto.createHmac('sha256', cfg.sessionSecret || 'otp-secret')
  .update(`${userId}:${String(code).trim()}`).digest('hex');

const otpReqLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: 'Too many OTP requests. Please wait a few minutes.' }) });

const pwLoginLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => (req.is('application/json') || req.get('accept') === 'application/json')
    ? res.status(429).json({ ok: false, error: 'Too many sign-in attempts. Please wait a few minutes.' })
    : res.redirect('/login?e=locked') });

function validateSignupInput(b = {}) {
  const username = String(b.username || '').trim().replace(/\s+/g, ' ');
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const phoneRaw = String(b.phone || '').trim().replace(/\s+/g, ' ');
  const phoneDigits = phoneRaw.replace(/\D/g, '');
  const pw = String(b.password || '');
  const confirm = b.confirmPassword === undefined ? undefined : String(b.confirmPassword);

  if (username.length < 3 || username.length > 30 || !/^[A-Za-z0-9][A-Za-z0-9._\- ]{1,28}[A-Za-z0-9]$/.test(username)) {
    return { error: 'Username must be 3–30 characters using letters, numbers, dots, underscores, or hyphens.', field: 'username' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { error: 'Enter a valid email address (e.g. name@example.com).', field: 'email' };
  }
  if (!/^[0-9+\-() ]{10,18}$/.test(phoneRaw) || phoneDigits.length < 10 || phoneDigits.length > 15 || /^(\d)\1{6,}$/.test(phoneDigits)) {
    return { error: 'Enter a valid phone number (10–15 digits).', field: 'phone' };
  }
  if (pw.length < 8 || pw.length > 200 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    return { error: 'Password must be at least 8 characters and include both letters and numbers.', field: 'password' };
  }
  if (confirm !== undefined && pw !== confirm) {
    return { error: 'Password and confirm password do not match.', field: 'confirmPassword' };
  }
  return { v: { username, email, phone: phoneRaw, password: pw } };
}

const signupLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, error: 'Too many signup attempts. Please wait a few minutes.' }),
});

router.post('/auth/signup', signupLimiter, async (req, res, next) => {
  try {
    const r = validateSignupInput(req.body || {});
    if (r.error) return res.status(400).json({ ok: false, error: r.error, field: r.field });
    const v = r.v;

    const dup = await query(
      'SELECT id, email, username FROM users WHERE lower(email)=$1 OR (username IS NOT NULL AND lower(username)=lower($2)) LIMIT 1',
      [v.email, v.username]
    );
    if (dup.rows[0]) {
      const emailTaken = String(dup.rows[0].email || '').toLowerCase() === v.email;
      return res.status(409).json({
        ok: false,
        field: emailTaken ? 'email' : 'username',
        error: emailTaken
          ? 'An account with that email already exists. Sign in or reset your password below.'
          : 'That username is already taken. Please choose another username.',
      });
    }

    const pwHash = password.hash(v.password);
    const role = cfg.adminEmails.includes(v.email) ? 'admin' : 'customer';
    let user;
    try {
      const ins = await query(
        `INSERT INTO users (email, name, username, phone, password_hash, email_verified, role, last_login)
         VALUES ($1,$2,$3,$4,$5,false,$6,now())
         RETURNING id, email, name, username, phone, role, created_at`,
        [v.email, v.username, v.username, v.phone, pwHash, role]
      );
      user = ins.rows[0];
    } catch (e) {
      if (e.code === '23505') {
        return res.status(409).json({ ok: false, error: 'An account with that email or username already exists.' });
      }
      throw e;
    }

    if (req.app.locals.dropUser) req.app.locals.dropUser(user.id);
    await establishSession(req, user);
    const welcome = await sendWelcomeSafe(user);
    return res.status(201).json({
      ok: true,
      user: { id: user.id, email: user.email, name: user.name, username: user.username, phone: user.phone },
      welcomeSent: !!(welcome && welcome.ok),
      next: safeNext(req.body && req.body.next),
      message: `Welcome to EternalHouse, ${user.name}! Your account has been created and a welcome email has been sent to ${user.email}.`,
    });
  } catch (e) { next(e); }
});

router.post('/auth/login', pwLoginLimiter, async (req, res, next) => {
  try {
    const ident = String((req.body && (req.body.email || req.body.username)) || '').trim().toLowerCase().slice(0, 120);
    const pw = String((req.body && req.body.password) || '').slice(0, 200);
    const wantsJson = req.is('application/json') || /application\/json/i.test(req.get('accept') || '');
    const fail = (errCode, msg) => (wantsJson
      ? res.status(401).json({ ok: false, error: msg })
      : res.redirect('/login?e=' + errCode + '&next=' + encodeURIComponent(safeNext(req.body && req.body.next))));
    if (!ident || !pw) return fail('badcreds', 'Enter both email/username and password.');
    const { rows } = await query(
      'SELECT id, email, name, username, phone, picture, role, password_hash FROM users WHERE lower(email)=$1 OR lower(username)=$1 LIMIT 1',
      [ident]
    );
    const u = rows[0];
    if (!u || !u.password_hash || !password.verify(pw, u.password_hash)) {
      return fail('badcreds', 'Incorrect email or password (or set a password via Email OTP below).');
    }
    await query('UPDATE users SET last_login=now() WHERE id=$1', [u.id]);
    await establishSession(req, u);
    if (req.app.locals.dropUser) req.app.locals.dropUser(u.id);
    if (wantsJson) return res.json({ ok: true, next: safeNext(req.body && req.body.next) });
    res.redirect(safeNext(req.body && req.body.next));
  } catch (e) { next(e); }
});

router.post('/auth/password-otp/request', otpReqLimiter, async (req, res, next) => {
  try {
    const rawEmail = req.user ? req.user.email : ((req.body && req.body.email) || '');
    const email = String(rawEmail).trim().toLowerCase().slice(0, 120);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ ok: false, error: 'Enter a valid registered email address.' });
    }
    const { rows } = await query('SELECT id, email, name, role, created_at FROM users WHERE lower(email)=$1 LIMIT 1', [email]);
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ ok: false, error: 'No signed-up account found for that email. Sign in with Google first.' });
    }
    const recent = await query(
      "SELECT id FROM password_otps WHERE user_id=$1 AND used_at IS NULL AND created_at > now() - interval '30 seconds' LIMIT 1",
      [user.id]
    );
    if (recent.rows[0]) {
      return res.status(429).json({ ok: false, error: 'Please wait 30 seconds before requesting another 6-digit OTP.' });
    }
    const code = String(crypto.randomInt(100000, 1000000));
    const hashed = otpHash(user.id, code);
    await query('UPDATE password_otps SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [user.id]);
    await query(
      "INSERT INTO password_otps (user_id, email, code_hash, expires_at) VALUES ($1,$2,$3, now() + interval '10 minutes')",
      [user.id, user.email, hashed]
    );
    const subj = `Your EternalHouse 6-digit verification code: ${code}`;
    const html = mail.templates.passwordOtp({ user, otp: code, expiresMinutes: 10, storeUrl: cfg.uiOrigin });
    const sent = await mail.sendNow(user.email, subj, html, 'password_otp');
    if (!sent.ok) {
      return res.status(502).json({ ok: false, error: 'Could not send OTP email right now. Please try again shortly.' });
    }
    return res.json({ ok: true, email: user.email, status: sent.status, message: `A 6-digit verification code has been sent to ${user.email}.` });
  } catch (e) { next(e); }
});

router.post('/auth/password-otp/reset', otpReqLimiter, async (req, res, next) => {
  try {
    const b = req.body || {};
    const rawEmail = req.user ? req.user.email : (b.email || '');
    const email = String(rawEmail).trim().toLowerCase().slice(0, 120);
    const otp = String(b.otp || '').trim();
    const newPassword = String(b.newPassword || '');
    const confirmPassword = String(b.confirmPassword || '');

    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ ok: false, error: 'Enter a valid email address.' });
    if (!/^\d{6}$/.test(otp)) return res.status(400).json({ ok: false, error: 'Enter the exact 6-digit OTP code from your email.' });
    if (newPassword.length < 8 || newPassword.length > 200) {
      return res.status(400).json({ ok: false, error: 'New password must be 8 to 200 characters long.' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ ok: false, error: 'New password and confirm password do not match.' });
    }

    const uRes = await query('SELECT id, email, name, role FROM users WHERE lower(email)=$1 LIMIT 1', [email]);
    const user = uRes.rows[0];
    if (!user) return res.status(404).json({ ok: false, error: 'Account not found.' });

    const otpRes = await query(
      'SELECT id, code_hash, attempts, expires_at FROM password_otps WHERE user_id=$1 AND used_at IS NULL ORDER BY id DESC LIMIT 1',
      [user.id]
    );
    const rec = otpRes.rows[0];
    if (!rec) return res.status(400).json({ ok: false, error: 'No active OTP found. Request a new 6-digit code.' });
    if (new Date(rec.expires_at).getTime() <= Date.now()) {
      await query('UPDATE password_otps SET used_at=now() WHERE id=$1', [rec.id]);
      return res.status(400).json({ ok: false, error: 'This 6-digit OTP has expired. Request a fresh code.' });
    }
    if (rec.attempts >= 5) {
      await query('UPDATE password_otps SET used_at=now() WHERE id=$1', [rec.id]);
      return res.status(429).json({ ok: false, error: 'Too many wrong attempts. Request a new 6-digit code.' });
    }

    const got = Buffer.from(otpHash(user.id, otp), 'hex');
    const want = Buffer.from(rec.code_hash, 'hex');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      await query('UPDATE password_otps SET attempts=attempts+1 WHERE id=$1', [rec.id]);
      return res.status(400).json({ ok: false, error: 'Invalid 6-digit OTP code. Please check your email and try again.' });
    }

    const newHash = password.hash(newPassword);
    await query('UPDATE users SET password_hash=$1 WHERE id=$2', [newHash, user.id]);
    await query('UPDATE password_otps SET used_at=now() WHERE id=$1', [rec.id]);
    if (req.app.locals.dropUser) req.app.locals.dropUser(user.id);
    if (!req.user) await establishSession(req, user);
    return res.json({ ok: true, message: 'Password updated cleanly. You can now sign in with your new password.' });
  } catch (e) { next(e); }
});

module.exports = { router, safeNext, validateSignupInput };
