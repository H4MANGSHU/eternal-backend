'use strict';
// Storefront page data (JSON). Mounted at /api. Served via warm in-memory catalogCache (<2ms) with DB fallback.
const express = require('express');
const { query } = require('../db/pool');
const cart = require('../services/cart');
const tracking = require('../services/tracking');
const pdfReceipt = require('../services/pdfReceipt');
const catalogCache = require('../cache/catalogCache');
const { page, HttpError, needUser } = require('../lib/respond');

const router = express.Router();

router.get('/me', page(async () => ({})));
router.get('/home', page(() => catalogCache.getHome()));
router.get('/shop', page((req) => catalogCache.getShop(req.query)));
router.get('/trial', page((req) => catalogCache.getTrial(req.query)));
router.get('/product/:slug', page(async (req) => {
  const out = await catalogCache.getProduct(req.params.slug);
  if (!out) throw new HttpError(404, 'Not found');
  catalogCache.recordView(out.p.id);
  return out;
}));
router.get('/lookbook', page(() => catalogCache.getLookbook()));

router.get('/coupons', needUser, page(async (req) => {
  const { rows } = await query(
    `WITH expired AS (
       UPDATE user_coupons SET status='expired'
        WHERE user_id=$1 AND status='active' AND expires_at <= now()
       RETURNING id
     )
     SELECT id, code, discount_rs, discount_pct,
            CASE WHEN expires_at <= now() THEN 'expired' ELSE status END AS status,
            expires_at, used_at, created_at
       FROM user_coupons
      WHERE user_id=$1
      ORDER BY (status='active' AND expires_at > now()) DESC, created_at DESC
      LIMIT 40`,
    [req.user.id]
  );
  return {
    coupons: rows,
    appliedCoupon: (req.session && req.session.coupon) || null,
    flatDiscount: cart.FLAT_DISCOUNT_RS,
  };
}));

router.get('/checkout', needUser, page(async (req) => {
  const items = await cart.list('u:' + req.user.id);
  let couponObj = null;
  if (req.session && req.session.coupon) {
    const chk = await cart.validateCouponForUser(req.user.id, req.session.coupon, { allowLegacyTest: !!require('../config/env').stripe.apiBase });
    if (chk.ok) couponObj = chk.coupon;
    else delete req.session.coupon;
  }
  return { items, totals: cart.totals(items, couponObj) };
}));

router.get('/orders', needUser, page(async (req) => {
  const { rows } = await query(
    `SELECT o.order_no, o.status, o.total, o.subtotal, o.discount, o.flat_discount, o.coupon_discount, o.coupon, o.created_at, o.paid_at, o.ship_to,
            (SELECT code FROM user_coupons uc WHERE uc.order_id=o.id LIMIT 1) AS earned_code,
            (SELECT discount_rs FROM user_coupons uc WHERE uc.order_id=o.id LIMIT 1) AS earned_rs,
            (SELECT discount_pct FROM user_coupons uc WHERE uc.order_id=o.id LIMIT 1) AS earned_pct
       FROM orders o WHERE o.user_id=$1 ORDER BY o.created_at DESC LIMIT 50`,
    [req.user.id]
  );
  const enriched = rows.map((o) => {
    const live = !['pending_payment', 'cancelled'].includes(o.status);
    const t = live ? tracking.build(o) : null;
    return {
      ...o,
      expectedDelivery: t ? t.expectedDelivery : null,
      totalDays: t ? t.totalDays : null,
      headline: t ? t.headline : null,
    };
  });
  return { orders: enriched };
}));

router.get('/orders/:no', needUser, page(async (req) => {
  const { rows } = await query('SELECT * FROM orders WHERE order_no=$1 AND user_id=$2', [req.params.no, req.user.id]);
  if (!rows[0]) throw new HttpError(404, 'Not found');
  const [items, earned, ordCount] = await Promise.all([
    query(`SELECT oi.*, p.slug, p.color, p.category, p.price_usd,
                  (SELECT url FROM product_media m WHERE m.product_id=p.id AND m.kind='image' ORDER BY position LIMIT 1) AS image
             FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE order_id=$1`, [rows[0].id]),
    query('SELECT code, discount_rs, discount_pct, status, expires_at FROM user_coupons WHERE order_id=$1 LIMIT 1', [rows[0].id]),
    query("SELECT count(*)::int AS n FROM orders WHERE user_id=$1 AND status <> 'cancelled'", [req.user.id]),
  ]);
  const live = !['pending_payment', 'cancelled'].includes(rows[0].status);
  return {
    o: rows[0],
    items: items.rows,
    tracking: live ? tracking.build(rows[0]) : null,
    earnedCoupon: earned.rows[0] || null,
    customerOrderCount: (ordCount.rows[0] && ordCount.rows[0].n) || 1,
  };
}));

router.get('/orders/:no/receipt.pdf', needUser, async (req, res, next) => {
  try {
    const orderNo = String(req.params.no || '').trim().slice(0, 48);
    const { rows } = await query('SELECT * FROM orders WHERE order_no=$1 AND user_id=$2', [orderNo, req.user.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    const [itemsRes, couponRes] = await Promise.all([
      query('SELECT name, brand, price_inr, qty FROM order_items WHERE order_id=$1', [rows[0].id]),
      query('SELECT code, discount_rs, discount_pct FROM user_coupons WHERE order_id=$1 LIMIT 1', [rows[0].id]),
    ]);
    const pdf = pdfReceipt.build({
      order: rows[0],
      items: itemsRes.rows,
      user: req.user,
      earnedCoupon: couponRes.rows[0] || null,
    });
    const safeName = orderNo.replace(/[^A-Za-z0-9_-]/g, '');
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="EternalHouse-Receipt-${safeName}.pdf"`,
      'Content-Length': String(pdf.length),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    }).send(pdf);
  } catch (e) { next(e); }
});

module.exports = router;
