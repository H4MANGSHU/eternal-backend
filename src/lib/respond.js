'use strict';
// Shared helpers for page-data endpoints: every response is { ctx, ...data } where ctx is what every page needs
// (signed-in user, bag count, CSRF token, public feature flags). The front-ends render this with their own templates.
const cfg = require('../config/env');
const cart = require('../services/cart');
const wishlist = require('../services/wishlist');

async function ctx(req, res) {
  const owner = cart.ownerKey(req);
  const [cartCount, wishIds] = await Promise.all([
    cart.count(owner),
    wishlist.ids(owner),
  ]);
  return {
    user: req.user || null,
    cartCount,
    wishlistCount: wishIds.length,
    wishlistIds: wishIds,
    csrf: res.locals.csrf,
    cfg: { devLogin: cfg.devLogin, adminPasswordLogin: cfg.adminPasswordLogin, googleConfigured: cfg.googleConfigured, paymentMode: cfg.paymentMode, isProd: cfg.isProd,
      razorpay: cfg.razorpayConfigured, razorpayTest: cfg.razorpayTestMode,
      stripe: cfg.stripeConfigured, stripeTest: cfg.stripeTestMode,
      groq: cfg.groqConfigured,
      redirectUri: cfg.google.redirectUris.ui, redirectUris: cfg.google.redirectUris },
  };
}

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }

// wrap(async (req, res) => data) → JSON { ctx, ...data }
const page = (fn) => async (req, res, next) => {
  try {
    // PERF: the page data and the shared ctx (bag count) are independent queries; run them together instead of one after the other.
    const ctxP = ctx(req, res); ctxP.catch(() => {});
    const data = await fn(req, res);
    if (res.headersSent) return;
    res.set('Cache-Control', 'no-store').json({ ctx: await ctxP, ...data });
  } catch (e) { next(e); }
};

const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please sign in', login: '/login' }));
const needAdmin = (req, res, next) => (req.user && req.user.role === 'admin' ? next() : res.status(req.user ? 403 : 401).json({ error: req.user ? 'Admins only' : 'Please sign in' }));

module.exports = { ctx, page, HttpError, needUser, needAdmin };
