'use strict';
const crypto = require('crypto');
const helmet = require('helmet');
const cfg = require('../config/env');

// The backend only speaks JSON (plus generated SVG art), so the CSP is the strictest possible.
function csp() {
  return helmet({
    contentSecurityPolicy: { useDefaults: false, directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"] } },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // generated art may be embedded by the front-ends
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  });
}

// Reject unknown Host headers (the backend's own hostname is listed in ALLOWED_HOSTS).
function hostGuard(req, res, next) {
  const host = (req.headers.host || '').toLowerCase();
  if (!cfg.allowedHosts.includes(host)) return res.status(421).type('text').send('Misdirected request');
  next();
}

// CORS: only the two front-ends, with credentials. (Normally the front-ends proxy /api, so browsers never go cross-origin;
// this keeps direct browser → API calls working too, e.g. a future SPA.)
function cors(req, res, next) {
  const rawOrigin = req.get('origin');
  const origin = rawOrigin ? rawOrigin.replace(/\/+$/, '').toLowerCase() : '';
  if (origin && cfg.origins.includes(origin)) {
    res.set({ 'Access-Control-Allow-Origin': rawOrigin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin',
      'Access-Control-Allow-Headers': 'Content-Type, X-CSRF-Token', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Max-Age': '600' });
    if (req.method === 'OPTIONS') return res.status(204).end();
  } else if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}

const cookieOpts = (extra) => ({ httpOnly: true, sameSite: cfg.cookie.sameSite, secure: cfg.isProd || cfg.cookie.sameSite === 'none', path: '/',
  ...(cfg.cookie.domain ? { domain: cfg.cookie.domain } : {}), ...extra });

// Double-submit CSRF: httpOnly cookie + token echoed in forms / X-CSRF-Token header + Origin check.
// The token is handed to the front-ends in every page-data response (ctx.csrf); a cross-site attacker cannot read it.
function csrf(req, res, next) {
  let token = req.cookies && req.cookies['rs.csrf'];
  if (!token || !/^[a-f0-9]{48}$/.test(token)) {
    token = crypto.randomBytes(24).toString('hex');
    res.cookie('rs.csrf', token, cookieOpts());
  }
  res.locals.csrf = token;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const sent = req.get('x-csrf-token') || (req.body && req.body._csrf) || '';
  const a = Buffer.from(String(sent)); const b = Buffer.from(token);
  const origin = (req.get('origin') || '').replace(/\/+$/, '').toLowerCase();
  const originOk = !origin || cfg.origins.includes(origin);
  const tokenOk = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!tokenOk || !originOk) {
    console.warn('[csrf] rejected', req.method, req.originalUrl, { tokenOk, originOk, origin: origin || null, allowed: cfg.origins });
    return res.status(403).json({ error: 'Invalid CSRF token' });
  }
  next();
}

// tiny cookie parser (avoids another dependency)
function cookies(req, res, next) {
  const h = req.headers.cookie; req.cookies = {};
  if (h) h.split(';').forEach((p) => {
    const i = p.indexOf('='); if (i < 0) return;
    try { req.cookies[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (_) { /* skip */ }
  });
  next();
}

module.exports = { csp, hostGuard, cors, csrf, cookies, cookieOpts };
