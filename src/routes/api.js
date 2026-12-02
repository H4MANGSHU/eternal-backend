'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const cfg = require('../config/env');
const { query } = require('../db/pool');
const valkey = require('../cache/valkey');
const catalogCache = require('../cache/catalogCache');
const cart = require('../services/cart');
const wishlist = require('../services/wishlist');
const orders = require('../services/orders');
const mail = require('../services/mail');
const geoapify = require('../services/geoapify');

const router = express.Router();
const int = (v, d, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : d; };
const { page, needUser, needAdmin } = require('../lib/respond');

function ensureOwner(req) {
  let k = cart.ownerKey(req);
  if (!k) { req.session.cartId = require('crypto').randomBytes(12).toString('hex'); k = 'a:' + req.session.cartId; }
  return k;
}

// ---- 2.0 Product & Cart Management ----
router.get('/products/:id/summary', async (req, res, next) => { // D2 read via Valkey (name, price, stock)
  try {
    const id = int(req.params.id, 0, 1, 1e9);
    const m = await valkey.getSummaries([id]);
    if (!m.has(id)) return res.status(404).json({ error: 'Not found' });
    res.set('Cache-Control', 'no-store').json({ id, ...m.get(id), cache: valkey.isHealthy() ? 'valkey' : 'db' });
  } catch (e) { next(e); }
});

async function cartPayload(req) {
  const owner = cart.ownerKey(req);
  const code = req.session && req.session.coupon;
  const [items, chk] = await Promise.all([
    cart.list(owner),
    code ? cart.validateCouponForUser(req.user && req.user.id, code, { allowLegacyTest: !!cfg.stripe.apiBase }) : Promise.resolve(null),
  ]);
  let couponObj = null;
  if (chk) {
    if (chk.ok) couponObj = chk.coupon;
    else if (req.session) delete req.session.coupon;
  }
  return { items, totals: cart.totals(items, couponObj), appliedCoupon: couponObj };
}
router.get('/cart', page(async (req) => ({ ...(await cartPayload(req)), free: cart.FREE_SHIPPING_AT })));

router.post('/cart/add', async (req, res, next) => {
  try {
    const r = await cart.add(ensureOwner(req), int(req.body.id, 0, 1, 1e9), int(req.body.qty, 1, 1, 10));
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true, count: r.count !== undefined ? r.count : await cart.count(cart.ownerKey(req)) });
  } catch (e) { next(e); }
});
router.post('/cart/set', async (req, res, next) => {
  try {
    const k = cart.ownerKey(req); if (!k) return res.json({ ok: true, count: 0 });
    await cart.setQty(k, int(req.body.id, 0, 1, 1e9), int(req.body.qty, 0, 0, 10));
    res.json({ ok: true, ...(await cartPayload(req)) });
  } catch (e) { next(e); }
});
router.post('/cart/coupon', async (req, res, next) => {
  try {
    const raw = String((req.body && req.body.code) || '').trim().toUpperCase();
    if (!raw) {
      if (req.session) delete req.session.coupon;
      return res.json({ ok: true, cleared: true, ...(await cartPayload(req)) });
    }
    const check = await cart.validateCouponForUser(req.user && req.user.id, raw, { allowLegacyTest: !!cfg.stripe.apiBase });
    if (!check.ok) {
      return res.status(400).json({ ok: false, error: check.reason, reason: check.reason, code: raw.slice(0, 12) });
    }
    ensureOwner(req);
    req.session.coupon = check.coupon.code;
    res.json({ ok: true, code: check.coupon.code, coupon: check.coupon, ...(await cartPayload(req)) });
  } catch (e) { next(e); }
});

// ---- 2.5 Zara / H&M Wishlist ("Saved Favorites" to view or buy later) ----
router.get('/wishlist', page(async (req) => {
  const items = await wishlist.list(wishlist.ownerKey(req));
  return { items, count: items.length, ids: items.map((x) => x.id) };
}));

router.post('/wishlist/toggle', async (req, res, next) => {
  try {
    const r = await wishlist.toggle(ensureOwner(req), int(req.body.id, 0, 1, 1e9));
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json(r);
  } catch (e) { next(e); }
});

router.post('/wishlist/move-to-bag', async (req, res, next) => {
  try {
    const owner = ensureOwner(req);
    const pid = int(req.body.id, 0, 1, 1e9);
    const addR = await cart.add(owner, pid, 1);
    if (addR.error) return res.status(addR.status).json({ error: addR.error });
    const wR = await wishlist.remove(owner, pid);
    res.json({
      ok: true,
      count: addR.count !== undefined ? addR.count : await cart.count(owner),
      wishCount: wR.count,
      ids: wR.ids,
    });
  } catch (e) { next(e); }
});

// ---- Geoapify Location Detection & Address Verification ----
router.get('/geo/reverse', async (req, res) => {
  try {
    const { lat, lon, mode } = req.query;
    let location;
    if (mode !== 'ip' && lat !== undefined && lon !== undefined && lat !== '' && lon !== '') {
      location = await geoapify.reverse(lat, lon);
    } else {
      location = await geoapify.ipLookup(req.headers['x-forwarded-for'] || req.ip);
    }
    res.json({ ok: true, location });
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, error: e.message || 'Location detection unavailable right now.' });
  }
});

router.post('/geo/validate', needUser, async (req, res) => {
  try {
    const b = req.body || {};
    const clean = (v, n) => String(v || '').trim().slice(0, n);
    const ship = { line1: clean(b.line1, 160), city: clean(b.city, 60), state: clean(b.state, 60), pin: clean(b.pin, 10) };
    if (ship.line1.length < 3 || ship.city.length < 2 || ship.state.length < 2 || !/^[A-Za-z0-9\- ]{4,10}$/.test(ship.pin)) {
      return res.status(400).json({ ok: false, valid: false, reason: 'Complete street address, city, state, and a valid postal/PIN code first.' });
    }
    const v = await geoapify.validateAddress(ship);
    res.json({ ok: true, valid: v.valid, reason: v.reason || '', normalized: v.normalized || null });
  } catch (e) {
    res.status(e.status || 502).json({ ok: false, valid: false, reason: e.message || 'Location check failed.' });
  }
});

// ---- 3.0 Order & Checkout Processing ----
router.post('/checkout', needUser, async (req, res, next) => {
  try {
    const b = req.body || {};
    const clean = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);
    const gstin = clean(b.gstin, 20).replace(/\s+/g, '').toUpperCase();
    if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
      return res.status(400).json({ error: 'Enter a valid 15-character GSTIN (e.g. 24CYDPH8967Q3ZH) or leave it blank.', field: 'gstin' });
    }
    const ship = { name: clean(b.name, 80), phone: clean(b.phone, 18), line1: clean(b.line1, 160), city: clean(b.city, 60), state: clean(b.state, 60), pin: clean(b.pin, 10), ...(gstin ? { gstin } : {}) };
    const phoneDigits = ship.phone.replace(/\D/g, '');
    if (ship.name.length < 2 || !/^[a-zA-Z\u00C0-\u024F\u0900-\u097F.'\- ]{2,80}$/.test(ship.name)) {
      return res.status(400).json({ error: 'Enter a valid full recipient name (letters only).' });
    }
    if (!/^[0-9+\-() ]{7,18}$/.test(ship.phone) || phoneDigits.length < 7 || phoneDigits.length > 15) {
      return res.status(400).json({ error: 'Enter a valid phone number (7–15 digits).' });
    }
    if (ship.line1.length < 4 || ship.city.length < 2 || ship.state.length < 2 || !/^[A-Za-z0-9\- ]{4,10}$/.test(ship.pin)) {
      return res.status(400).json({ error: 'Please complete the shipping address (valid street, city, state, and postal code).' });
    }
    if (!geoapify.isPinFormatServiceable(ship.pin)) {
      return res.status(400).json({ error: `PIN code "${ship.pin}" is not serviceable for delivery. Order cannot be placed.`, field: 'pin' });
    }
    let geoVerified = false;
    if (cfg.geoapifyConfigured && !cfg.stripe.apiBase) {
      try {
        const gv = await geoapify.validateAddress(ship);
        if (!gv.valid) {
          return res.status(400).json({ error: gv.reason || 'Shipping location could not be verified by Geoapify.', field: 'geo' });
        }
        geoVerified = !gv.skipped;
      } catch (ge) {
        if (ge.status && ge.status < 500) return res.status(400).json({ error: ge.message, field: 'geo' });
      }
    }
    const r = await orders.create(req.user, 'u:' + req.user.id, ship, req.session.coupon, { geoVerified });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true, orderId: r.order.id, orderNo: r.order.order_no, total: r.order.total, provider: r.provider, checkoutUrl: r.checkoutUrl, razorpay: r.razorpay });
  } catch (e) { next(e); }
});

// Razorpay Checkout verification: checks HMAC signature AND fetches payment status server-to-server.
router.post('/checkout/razorpay/verify', needUser, async (req, res, next) => {
  try {
    const b = req.body || {};
    const orderNo = String(b.orderNo || '').trim().slice(0, 40);
    const { rows } = await query('SELECT id, order_no, total, status, provider_order_id FROM orders WHERE order_no=$1 AND user_id=$2 AND payment_provider=$3', [orderNo, req.user.id, 'razorpay']);
    const o = rows[0];
    if (!o) return res.status(404).json({ error: 'Order not found' });
    if (o.status !== 'pending_payment') return res.json({ ok: true, redirectUrl: '/orders/' + o.order_no });
    const c = await orders.confirmRazorpayPayment(o, {
      razorpay_order_id: String(b.razorpay_order_id || '').trim().slice(0, 80),
      razorpay_payment_id: String(b.razorpay_payment_id || '').trim().slice(0, 80),
      razorpay_signature: String(b.razorpay_signature || '').trim().slice(0, 160),
    });
    if (!c.paid) return res.status(400).json({ error: c.reason || 'Payment verification failed' });
    await orders.markPaid(o.id, c.paymentId, req.user.id);
    if (req.session) delete req.session.coupon;
    res.json({ ok: true, redirectUrl: '/orders/' + o.order_no });
  } catch (e) { next(e); }
});

router.post('/checkout/razorpay/cancel', needUser, async (req, res, next) => {
  try {
    const orderNo = String((req.body && req.body.orderNo) || '').trim().slice(0, 40);
    const { rows } = await query('SELECT id FROM orders WHERE order_no=$1 AND user_id=$2 AND status=$3', [orderNo, req.user.id, 'pending_payment']);
    if (rows[0]) await orders.cancelOrder(rows[0].id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

// AI Help Assistant (backed by Groq API — key never leaves backend)
const helpLimiter = rateLimit({ windowMs: 60 * 1000, limit: 25, standardHeaders: true, legacyHeaders: false });
router.post('/help', helpLimiter, async (req, res) => {
  const msg = String((req.body && req.body.message) || '').trim().slice(0, 500);
  if (!msg) return res.status(400).json({ error: 'Ask a question first.' });
  if (!cfg.groqConfigured) return res.status(503).json({ error: 'Help assistant is offline right now.' });
  const hist = Array.isArray(req.body.history) ? req.body.history.slice(-6) : [];
  const messages = [];
  let catalogHint = '';
  try {
    const h = await catalogCache.getHome();
    const topStr = (h.top || []).slice(0, 6).map((p) => `${p.brand} ${p.name} (₹${p.price_inr}, ${p.category})`).join('; ');
    catalogHint = `Featured pieces right now: ${topStr}.`;
  } catch (_) { /* ignore */ }
  messages.push({
    role: 'system',
    content: 'You are the concise, helpful shopping assistant for EternalHouse ("Style Never Dies", Established 2019 · Mumbai, Since 2013 · Bhandup West, Mumbai · Now shipping pan-India, Registered Office: 402 Sunrise Industrial Estate, LBS Marg, Bhandup West, Mumbai 400078, GSTIN: 24CYDPH8967Q3ZH, CIN: U52100MH2019PTC123456). ' +
      'Store facts: 1,200+ curated items with real INR and live USD pricing. Every bag automatically gets flat ₹50 instant off + earned Savana reward coupons up to ₹50 off on future bags. ' +
      'Shipping policy: Flat ₹49 delivery, free above ₹499. Dispatched within 24 hours Monday to Saturday (no dispatch Sundays or public holidays). Tracking emailed 10–20 min after order placement; delivery in 7–10 working days (9–15 day live tracking window) to serviceable pin codes verified at checkout. Three failed attempts cause RTO (prepaid RTO refunded minus ₹99 freight). ' +
      'Cancellation: Free cancellation any time before dispatch; after dispatch treated as return. Address changes accepted up to dispatch only. ' +
      catalogHint + ' Keep answers friendly, accurate, and under 3 short sentences.',
  });
  for (const m of hist) {
    if (!m || !['user', 'assistant'].includes(m.role)) continue;
    const txt = String(m.content || '').trim().slice(0, 400);
    if (txt) messages.push({ role: m.role, content: txt });
  }
  messages.push({ role: 'user', content: msg });
  try {
    const r = await fetch(`${cfg.groq.apiBase}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${cfg.groq.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: cfg.groq.model, messages, max_tokens: 220, temperature: 0.4 }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(502).json({ error: 'Assistant is temporarily busy. Please try again.' });
    const reply = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || 'Sorry, I could not formulate an answer right now.';
    res.json({ ok: true, reply: reply.trim() });
  } catch (_) {
    res.status(504).json({ error: 'Assistant timed out. Please try again.' });
  }
});

// Stripe sends the customer back here after Checkout. The session is re-fetched from Stripe server-to-server;
// nothing in the URL is trusted. (The webhook, if configured, confirms the same way — whichever arrives first wins.)
router.get('/checkout/return', async (req, res, next) => {
  try {
    if (!req.user) return res.redirect('/login?next=%2Forders');
    if (!cfg.stripeConfigured) return res.redirect('/checkout');
    const sid = String(req.query.session_id || '').slice(0, 200);
    const { rows } = await query('SELECT id, order_no, total, status, provider_order_id FROM orders WHERE provider_order_id=$1 AND user_id=$2', [sid, req.user.id]);
    const o = rows[0];
    if (!o) return res.redirect('/orders');
    if (o.status !== 'pending_payment') return res.redirect('/orders/' + o.order_no); // already settled (idempotent)
    const c = await orders.confirmSession(o, sid);
    if (!c.paid) {
      if (c.status === 'expired') await orders.cancelOrder(o.id);
      return res.redirect('/checkout?e=payment_failed');
    }
    await orders.markPaid(o.id, c.paymentId, req.user.id);
    delete req.session.coupon;
    res.redirect('/orders/' + o.order_no);
  } catch (e) { next(e); }
});

// ---- 5.0 Inventory & Admin Management ----
router.use('/admin', require('./admin')); // GET dashboard data (JSON)
router.post('/admin/products/:id', needAdmin, async (req, res, next) => {
  try {
    const id = int(req.params.id, 0, 1, 1e9);
    const b = req.body;
    const whole = (v, min, max) => { const n = Number(v); return v !== '' && v !== null && Number.isInteger(n) && n >= min && n <= max ? n : NaN; };
    const price = b.price_inr === undefined ? null : whole(b.price_inr, 49, 499);
    const stock = b.stock === undefined ? null : whole(b.stock, 0, 1e6);
    if (Number.isNaN(price) || (price !== null && price % 100 !== 49 && price % 100 !== 99)) {
      return res.status(400).json({ error: 'Price must be ₹49–₹499 and end in 49 or 99 (e.g. 249, 299, 449, 499)' });
    }
    if (Number.isNaN(stock)) return res.status(400).json({ error: 'Stock must be a whole number, 0 or more' });
    const active = b.active === undefined ? null : b.active === true || b.active === 'true';
    const { rows } = await query(
      `UPDATE products SET price_inr=COALESCE($2,price_inr), price_usd=COALESCE(ROUND($2::numeric / $5::numeric, 2), price_usd), stock=COALESCE($3,stock), active=COALESCE($4,active), updated_at=now()
        WHERE id=$1 RETURNING id, price_inr, price_usd, stock, active`, [id, price, stock, active, cfg.usdInr || 92.5]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    await valkey.evict([id]);
    catalogCache.patchProduct(id, rows[0]);
    res.json({ ok: true, product: rows[0] });
  } catch (e) { next(e); }
});
router.post('/admin/users/:id/role', needAdmin, async (req, res, next) => {
  try {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
    const role = req.body.role === 'admin' ? 'admin' : 'customer';
    if (req.params.id === req.user.id && role !== 'admin') return res.status(400).json({ error: 'You cannot demote yourself' });
    const { rowCount } = await query('UPDATE users SET role=$2 WHERE id=$1', [req.params.id, role]);
    if (rowCount && req.app.locals.dropUser) req.app.locals.dropUser(req.params.id);
    res.status(rowCount ? 200 : 404).json(rowCount ? { ok: true } : { error: 'Not found' });
  } catch (e) { next(e); }
});
const STATUSES = ['paid', 'processing', 'shipped', 'delivered', 'cancelled'];
router.post('/admin/orders/:id/status', needAdmin, async (req, res, next) => {
  try {
    const st = String(req.body.status);
    if (!STATUSES.includes(st)) return res.status(400).json({ error: 'Bad status' });
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ error: 'Not found' });
    const r = await orders.adminSetStatus(req.params.id, st);
    if (r.error) return res.status(r.status).json({ error: r.error });
    if (!r.order.noop && r.order.status !== st && (st === 'shipped' || st === 'delivered' || st === 'cancelled')) { // 5.0 <-> 4.0 alert emails
      const u = await query('SELECT email, name FROM users WHERE id=$1', [r.order.user_id]);
      if (u.rows[0] && u.rows[0].email) {
        const tracking = require('../services/tracking');
        const trk = tracking.build({ ...r.order, status: st });
        mail.queue(
          u.rows[0].email,
          `Order ${r.order.order_no} ${st}${st !== 'cancelled' ? ' · Track ID ' + trk.shipmentId : ''}`,
          mail.templates.orderStatus({
            order: r.order,
            user: u.rows[0],
            tracking: trk,
            status: st,
            refunded: !!r.refunded,
            storeUrl: cfg.uiOrigin,
          }),
          'order_alert'
        );
      }
    }
    res.json({ ok: true, refunded: !!r.refunded });
  } catch (e) { next(e); }
});

router.get('/cron/mail', async (req, res, next) => {
  try {
    const out = await mail.flushDueEmails(20);
    res.json({ ok: true, ...out });
  } catch (e) { next(e); }
});

module.exports = router;
