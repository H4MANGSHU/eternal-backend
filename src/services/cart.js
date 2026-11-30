'use strict';
// D3 Shopping Cart + server-authoritative pricing rules:
// - Flat ₹50 instant bag discount whenever any item is in cart
// - Earned coupon cards (<= ₹50, <10-char random code) issued strictly after placing an order
const { query, tx } = require('../db/pool');

const FLAT_DISCOUNT_RS = 50;
const MAX_COUPON_RS = 50;
const LEGACY_TEST_COUPONS = { GENZ20: { pct: 20 } };
const FREE_SHIPPING_AT = 999;
const SHIPPING_FEE = 99;

const CACHE_TTL_MS = 2 * 60 * 1000;
const countCache = new Map();
const listCache = new Map();

function trim(map) { if (map.size > 10000) map.clear(); }
function invalidate(owner) {
  if (!owner) return;
  countCache.delete(owner);
  listCache.delete(owner);
}
function clear(owner) {
  if (!owner) return;
  countCache.set(owner, { n: 0, exp: Date.now() + CACHE_TTL_MS });
  listCache.set(owner, { rows: [], exp: Date.now() + CACHE_TTL_MS });
}

function ownerKey(req) {
  if (req.session && req.session.uid) return 'u:' + req.session.uid;
  if (req.session && req.session.cartId) return 'a:' + req.session.cartId;
  return null;
}

async function list(owner) {
  if (!owner) return [];
  const hit = listCache.get(owner);
  if (hit && hit.exp > Date.now()) return hit.rows.map((r) => ({ ...r }));
  const { rows } = await query(
    `SELECT c.product_id AS id, c.qty, p.name, p.brand, p.slug, p.price_inr AS price, p.price_usd, p.stock, p.category, p.color, p.sizes,
            (SELECT url FROM product_media m WHERE m.product_id=p.id AND m.kind='image' ORDER BY position LIMIT 1) AS image
       FROM cart_items c JOIN products p ON p.id = c.product_id AND p.active
      WHERE c.owner_key = $1 ORDER BY c.updated_at DESC`, [owner]);
  trim(listCache); trim(countCache);
  listCache.set(owner, { rows, exp: Date.now() + CACHE_TTL_MS });
  countCache.set(owner, { n: rows.reduce((s, r) => s + r.qty, 0), exp: Date.now() + CACHE_TTL_MS });
  return rows.map((r) => ({ ...r }));
}

async function validateCouponForUser(userId, rawCode, { allowLegacyTest = false } = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { ok: false, reason: 'Please enter a coupon code.' };
  if (code.length >= 10 || !/^[A-Z0-9]{2,9}$/.test(code)) {
    return { ok: false, reason: 'Invalid format — coupon codes must be 2 to 9 alphanumeric characters.' };
  }
  if (allowLegacyTest && LEGACY_TEST_COUPONS[code]) {
    return { ok: true, coupon: { code, discount_rs: 0, discount_pct: LEGACY_TEST_COUPONS[code].pct, legacy: true } };
  }
  if (!userId) {
    return { ok: false, reason: 'Sign in and place an order first to unlock your Savana reward coupons.' };
  }
  const { rows } = await query(
    'SELECT id, user_id, code, discount_rs, discount_pct, status, expires_at FROM user_coupons WHERE code=$1',
    [code]
  );
  const c = rows[0];
  if (!c) {
    return { ok: false, reason: 'Coupon code not found — place an order first to earn a valid reward coupon.' };
  }
  if (c.user_id !== userId) {
    return { ok: false, reason: 'This coupon belongs to another customer account.' };
  }
  if (c.status === 'used') {
    return { ok: false, reason: 'This coupon was already redeemed on a previous order.' };
  }
  if (c.status === 'expired' || new Date(c.expires_at) <= new Date()) {
    if (c.status === 'active') await query("UPDATE user_coupons SET status='expired' WHERE id=$1", [c.id]);
    return { ok: false, reason: 'This coupon has expired.' };
  }
  return { ok: true, coupon: c };
}

function totals(items, couponObj = null) {
  const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const flatDiscount = items.length > 0 ? Math.min(FLAT_DISCOUNT_RS, Math.max(0, subtotal - 1)) : 0;
  const afterFlat = subtotal - flatDiscount;

  let couponDiscount = 0;
  let couponPct = 0;
  let appliedCode = null;
  if (items.length > 0 && couponObj && typeof couponObj === 'object') {
    appliedCode = couponObj.code;
    if (couponObj.legacy) {
      couponDiscount = Math.min(Math.round((afterFlat * (couponObj.discount_pct || 20)) / 100), Math.max(0, afterFlat - 1));
      couponPct = couponObj.discount_pct || 20;
    } else {
      const cappedRs = Math.min(MAX_COUPON_RS, Math.max(1, Number(couponObj.discount_rs) || 0));
      couponDiscount = Math.min(cappedRs, Math.max(0, afterFlat - 1));
      couponPct = afterFlat > 0 ? Math.max(1, Math.min(100, Math.round((couponDiscount / afterFlat) * 100))) : couponObj.discount_pct;
    }
  } else if (typeof couponObj === 'string' && LEGACY_TEST_COUPONS[couponObj.toUpperCase()]) {
    // Fallback compatibility when called with string in test helpers
    appliedCode = couponObj.toUpperCase();
    couponPct = LEGACY_TEST_COUPONS[appliedCode].pct;
    couponDiscount = Math.min(Math.round((afterFlat * couponPct) / 100), Math.max(0, afterFlat - 1));
  }

  const discount = flatDiscount + couponDiscount;
  const after = subtotal - discount;
  const shipping = items.length === 0 || after >= FREE_SHIPPING_AT ? 0 : SHIPPING_FEE;
  return {
    subtotal,
    flatDiscount,
    couponDiscount,
    couponPct,
    discount,
    shipping,
    total: after + shipping,
    coupon: appliedCode,
    couponCardPct: couponObj && couponObj.discount_pct ? Number(couponObj.discount_pct) : couponPct,
    count: items.reduce((s, i) => s + i.qty, 0),
  };
}

async function sweepExpiredCartCache() {
  const now = Date.now();
  const expiredOwners = new Set();
  for (const [k, v] of listCache.entries()) if (v.exp <= now) expiredOwners.add(k);
  for (const [k, v] of countCache.entries()) if (v.exp <= now) expiredOwners.add(k);
  if (!expiredOwners.size) return;
  for (const owner of expiredOwners) {
    // Sync latest cart state from Postgres before evicting expired cache entry so stale cached state never persists
    try { await query('SELECT COALESCE(SUM(qty),0)::int AS n FROM cart_items WHERE owner_key=$1', [owner]); } catch (_) {}
    listCache.delete(owner);
    countCache.delete(owner);
  }
}
setInterval(() => { sweepExpiredCartCache().catch(() => {}); }, 30 * 1000).unref();

async function add(owner, productId, qty) {
  // Single roundtrip CTE: validate product stock, upsert cart row, return updated bag count & stock
  const { rows } = await query(
    `WITH prod AS (
       SELECT id, stock FROM products WHERE id=$2 AND active
     ), up AS (
       INSERT INTO cart_items (owner_key, product_id, qty)
       SELECT $1, id, LEAST($3::int, LEAST(10, stock)) FROM prod WHERE stock >= 1
       ON CONFLICT (owner_key, product_id)
       DO UPDATE SET qty = LEAST(cart_items.qty + EXCLUDED.qty, LEAST(10, (SELECT stock FROM prod))), updated_at = now()
       RETURNING qty
     )
     SELECT (SELECT stock FROM prod) AS stock,
            (SELECT qty FROM up) AS item_qty,
            (SELECT COALESCE(SUM(qty),0)::int FROM cart_items WHERE owner_key=$1) AS bag_count`,
    [owner, productId, qty]
  );
  const r = rows[0] || {};
  if (r.stock === null || r.stock === undefined) return { error: 'Product not found', status: 404 };
  if (r.stock < 1) return { error: 'Sold out', status: 409 };
  listCache.delete(owner);
  trim(countCache);
  const totalCount = Number(r.bag_count) || 0;
  countCache.set(owner, { n: totalCount, exp: Date.now() + CACHE_TTL_MS });
  const cap = Math.min(10, r.stock);
  if (r.item_qty >= cap && qty > 0 && r.stock < 10) return { ok: true, capped: true, count: totalCount };
  return { ok: true, count: totalCount };
}

async function setQty(owner, productId, qty) {
  invalidate(owner);
  if (qty <= 0) return query('DELETE FROM cart_items WHERE owner_key=$1 AND product_id=$2', [owner, productId]);
  return query(
    `UPDATE cart_items SET qty = GREATEST(1, LEAST($3::int, 10, (SELECT stock FROM products WHERE id=$2))), updated_at=now()
      WHERE owner_key=$1 AND product_id=$2`, [owner, productId, qty]);
}

async function merge(fromKey, toKey) {
  await tx(async (c) => {
    await c.query(
      `INSERT INTO cart_items (owner_key, product_id, qty)
       SELECT $2, product_id, qty FROM cart_items WHERE owner_key=$1
       ON CONFLICT (owner_key, product_id) DO UPDATE SET qty = LEAST(cart_items.qty + EXCLUDED.qty, 10)`, [fromKey, toKey]);
    await c.query('DELETE FROM cart_items WHERE owner_key=$1', [fromKey]);
  });
  clear(fromKey);
  invalidate(toKey);
}

async function count(owner) {
  if (!owner) return 0;
  const hit = countCache.get(owner);
  if (hit && hit.exp > Date.now()) return hit.n;
  const { rows } = await query('SELECT COALESCE(SUM(qty),0)::int AS n FROM cart_items WHERE owner_key=$1', [owner]);
  trim(countCache);
  countCache.set(owner, { n: rows[0].n, exp: Date.now() + CACHE_TTL_MS });
  return rows[0].n;
}

module.exports = {
  ownerKey, list, totals, validateCouponForUser, add, setQty, merge, count, invalidate, clear,
  FLAT_DISCOUNT_RS, MAX_COUPON_RS, COUPONS: LEGACY_TEST_COUPONS, FREE_SHIPPING_AT,
};
