'use strict';
// 3.0 Order & Checkout Processing: server-authoritative totals inside a deadlock-ordered FOR UPDATE tx.
// Supports Razorpay (primary) and Stripe Checkout. Issues an earned reward coupon (<= ₹50, <10 chars) once paid.
const crypto = require('crypto');
const cfg = require('../config/env');
const { query, tx } = require('../db/pool');
const cart = require('./cart');
const valkey = require('../cache/valkey');
const catalogCache = require('../cache/catalogCache');
const mail = require('./mail');
const tracking = require('./tracking');
const stripeSvc = require('./stripe');
const rzpSvc = require('./razorpay');

const orderNo = () => 'EH-' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-' + crypto.randomBytes(3).toString('hex').toUpperCase();
const paise = (rupees) => Math.round(Number(rupees) * 100);
const SESSION_MINUTES = 31;
const STALE_MINUTES = 40;

const COUPON_REWARDS_RS = [20, 25, 30, 35, 40, 45, 50];
function generateCouponCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const all = letters + digits;
  const pick = (s) => s[crypto.randomInt(0, s.length)];
  // 8 chars (< 10): guarantee mix of letters and numbers
  const chars = [pick(letters), pick(letters), pick(digits), pick(digits)];
  while (chars.length < 8) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function issueOrderCoupon(userId, orderId, baseTotal) {
  const existing = await query('SELECT id, code, discount_rs, discount_pct, status, expires_at FROM user_coupons WHERE order_id=$1 LIMIT 1', [orderId]);
  if (existing.rows[0]) return existing.rows[0];
  const discountRs = COUPON_REWARDS_RS[crypto.randomInt(0, COUPON_REWARDS_RS.length)];
  const discountPct = Math.max(1, Math.min(50, Math.round((discountRs / Math.max(1, Number(baseTotal) || 299)) * 100)));
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCouponCode();
    try {
      const { rows } = await query(
        `INSERT INTO user_coupons (user_id, order_id, code, discount_rs, discount_pct, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '30 days')
         RETURNING id, code, discount_rs, discount_pct, status, expires_at`,
        [userId, orderId, code, discountRs, discountPct]
      );
      return rows[0];
    } catch (e) {
      if (e.code !== '23505' || attempt === 4) throw e;
    }
  }
  return null;
}

async function stripeCreateSession(order, items, t, user) {
  const stripe = stripeSvc.get();
  const money = (name, rupees, qty, description) => ({
    quantity: qty,
    price_data: { currency: 'inr', unit_amount: paise(rupees), product_data: { name, ...(description ? { description } : {}) } },
  });
  let line_items;
  if (t.discount > 0) {
    const tag = t.coupon ? `FLAT50+${t.coupon}` : 'FLAT50';
    line_items = [money(`EternalHouse order ${order.order_no}`, t.total, 1,
      (items.map((i) => `${i.name} × ${i.qty}`).join(', ') + ` · ${tag} −₹${t.discount}${t.shipping ? ` · shipping ₹${t.shipping}` : ''}`).slice(0, 500))];
  } else {
    line_items = items.map((i) => money(`${i.brand} — ${i.name}`.slice(0, 200), i.price, i.qty));
    if (t.shipping > 0) line_items.push(money('Shipping', t.shipping, 1));
  }
  return stripe.checkout.sessions.create({
    mode: 'payment',
    client_reference_id: order.order_no,
    customer_email: user.email,
    line_items,
    metadata: { order_no: order.order_no, order_id: order.id },
    payment_intent_data: { description: `EternalHouse ${order.order_no}`, metadata: { order_no: order.order_no, order_id: order.id } },
    success_url: `${cfg.uiOrigin}/api/checkout/return?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${cfg.uiOrigin}/checkout?e=payment_cancelled`,
    expires_at: Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60,
  }, { idempotencyKey: 'eh-session-' + order.order_no });
}

function sessionIsPaidFor(session, order) {
  return !!session && session.payment_status === 'paid' && session.currency === 'inr'
    && session.amount_total === paise(order.total) && session.client_reference_id === order.order_no;
}
const paymentIntentId = (session) => (session.payment_intent && session.payment_intent.id) || session.payment_intent || session.id;

async function expireSession(sessionId) {
  const stripe = stripeSvc.get();
  if (!stripe || !sessionId) return;
  try { await stripe.checkout.sessions.expire(sessionId); } catch (_) { /* already expired/completed */ }
}

async function create(user, ownerKey, ship, couponCode, { geoVerified = false } = {}) {
  const useRzp = cfg.paymentMode === 'razorpay';
  if (useRzp && !cfg.razorpayConfigured) return { error: 'Online payment is not available right now. Please try again later.', status: 503 };
  if (!useRzp && !cfg.stripeConfigured) return { error: 'Online payment is not available right now. Please try again later.', status: 503 };

  let couponObj = null;
  if (couponCode) {
    const chk = await cart.validateCouponForUser(user.id, couponCode, { allowLegacyTest: !!cfg.stripe.apiBase });
    if (!chk.ok) return { error: chk.reason || 'Coupon is no longer valid.', status: 400 };
    couponObj = chk.coupon;
  }

  await cancelPending(user.id);

  const out = await tx(async (c) => {
    const { rows: items } = await c.query(
      `SELECT ci.product_id AS id, ci.qty, p.name, p.brand, p.price_inr AS price, p.stock
         FROM cart_items ci JOIN products p ON p.id = ci.product_id AND p.active
        WHERE ci.owner_key=$1 ORDER BY p.id FOR UPDATE OF p`, [ownerKey]);
    if (!items.length) return { error: 'Your cart is empty', status: 400 };
    const short = items.find((i) => i.stock < i.qty);
    if (short) return { error: short.stock > 0 ? `Only ${short.stock} left of ${short.name}` : `${short.name} just sold out`, status: 409 };
    const t = cart.totals(items, couponObj);
    const no = orderNo();
    const { rows } = await c.query(
      `INSERT INTO orders (order_no, user_id, subtotal, discount, flat_discount, coupon_discount, shipping, total, coupon, geo_verified, payment_provider, ship_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, order_no, total`,
      [no, user.id, t.subtotal, t.discount, t.flatDiscount, t.couponDiscount, t.shipping, t.total, t.coupon, !!geoVerified, cfg.paymentMode, ship]);
    const order = rows[0];
    for (const i of items) {
      await c.query('INSERT INTO order_items (order_id, product_id, name, brand, price_inr, qty) VALUES ($1,$2,$3,$4,$5,$6)',
        [order.id, i.id, i.name, i.brand, i.price, i.qty]);
      await c.query('UPDATE products SET stock = stock - $2, updated_at = now() WHERE id=$1', [i.id, i.qty]);
    }
    return { order, items, t, ids: items.map((i) => i.id) };
  });
  if (out.error) return out;
  await valkey.evict(out.ids);
  catalogCache.invalidate();

  if (useRzp) {
    try {
      const rzpOrder = await rzpSvc.createOrder({
        amountPaise: paise(out.t.total),
        currency: 'INR',
        receipt: out.order.order_no,
        notes: { order_no: out.order.order_no, order_id: out.order.id },
      });
      await query('UPDATE orders SET provider_order_id=$2, payment_provider=$3 WHERE id=$1', [out.order.id, rzpOrder.id, 'razorpay']);
      return {
        order: out.order,
        provider: 'razorpay',
        razorpay: {
          key: cfg.razorpay.keyId,
          orderId: rzpOrder.id,
          amount: paise(out.t.total),
          currency: 'INR',
          name: 'EternalHouse',
          description: 'Order ' + out.order.order_no,
          prefill: { name: ship.name, email: user.email, contact: ship.phone },
        },
      };
    } catch (e) {
      console.error('[razorpay] could not create order:', e.message);
      await cancelOrder(out.order.id);
      return { error: 'Payment is temporarily unavailable. Please try again in a moment.', status: 502 };
    }
  }

  try {
    const session = await stripeCreateSession(out.order, out.items, out.t, user);
    if (!session || !session.url) throw new Error('Stripe returned no checkout URL');
    await query('UPDATE orders SET provider_order_id=$2, payment_provider=$3 WHERE id=$1', [out.order.id, session.id, 'stripe']);
    return { order: out.order, provider: 'stripe', checkoutUrl: session.url };
  } catch (e) {
    console.error('[stripe] could not create checkout session:', e.message);
    await cancelOrder(out.order.id);
    return { error: 'Payment is temporarily unavailable. Please try again in a moment.', status: 502 };
  }
}

async function confirmRazorpayPayment(order, { razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  if (!razorpay_order_id || razorpay_order_id !== order.provider_order_id) return { paid: false, reason: 'Order mismatch' };
  if (!rzpSvc.verifyCheckoutSignature({ orderId: razorpay_order_id, paymentId: razorpay_payment_id, signature: razorpay_signature })) {
    return { paid: false, reason: 'Invalid payment signature' };
  }
  const payment = await rzpSvc.fetchPayment(razorpay_payment_id);
  const okStatus = payment && ['captured', 'authorized'].includes(payment.status);
  if (!okStatus || payment.order_id !== order.provider_order_id || payment.currency !== 'INR' || payment.amount !== paise(order.total)) {
    return { paid: false, reason: 'Payment amount or status mismatch' };
  }
  return { paid: true, paymentId: payment.id };
}

async function paidFromRazorpayWebhook(rzpOrderId, payEntity) {
  const { rows } = await query('SELECT id, order_no, total, status, provider_order_id FROM orders WHERE provider_order_id=$1 AND payment_provider=$2', [rzpOrderId, 'razorpay']);
  const order = rows[0];
  if (!order) return { handled: false, reason: 'unknown order' };
  if (order.status !== 'pending_payment') return { handled: true, reason: 'already ' + order.status };
  if (!payEntity || !['captured', 'authorized'].includes(payEntity.status) || payEntity.currency !== 'INR' || payEntity.amount !== paise(order.total)) {
    return { handled: false, reason: 'amount/status mismatch' };
  }
  await markPaid(order.id, String(payEntity.id));
  return { handled: true, reason: 'paid' };
}

async function confirmSession(order, sessionId) {
  const stripe = stripeSvc.get();
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.id !== order.provider_order_id) return { paid: false, status: 'mismatch' };
  if (!sessionIsPaidFor(session, order)) return { paid: false, status: session.status === 'expired' ? 'expired' : 'unpaid' };
  return { paid: true, paymentId: String(paymentIntentId(session)) };
}

async function markPaid(orderId, paymentId, userId) {
  const { rows } = await query(
    `UPDATE orders SET status='paid', paid_at=now(), provider_payment_id=$2
      WHERE id=$1 AND status='pending_payment' AND ($3::uuid IS NULL OR user_id=$3::uuid)
      RETURNING id, order_no, subtotal, discount, flat_discount, coupon_discount, shipping, total, user_id, coupon, payment_provider, provider_payment_id, ship_to, created_at, paid_at`,
    [orderId, paymentId, userId || null]);
  if (!rows[0]) return null;
  const o = rows[0];
  cart.clear('u:' + o.user_id);
  const ops = [
    query('DELETE FROM cart_items WHERE owner_key=$1', ['u:' + o.user_id]),
    issueOrderCoupon(o.user_id, o.id, o.total),
    query('SELECT name, brand, price_inr, qty FROM order_items WHERE order_id=$1', [o.id]),
    query('SELECT email, name FROM users WHERE id=$1', [o.user_id]),
  ];
  if (o.coupon && o.coupon !== 'GENZ20') {
    ops.push(query("UPDATE user_coupons SET status='used', used_at=now() WHERE code=$1 AND user_id=$2 AND status='active'", [o.coupon, o.user_id]));
  }
  const [, earnedCoupon, { rows: items }, { rows: u }] = await Promise.all(ops);
  const trk = tracking.build(o);
  const note = earnedCoupon ? `Unlocked reward coupon ${earnedCoupon.code} (Save ₹${earnedCoupon.discount_rs} / ${earnedCoupon.discount_pct}% Off)` : '';
  if (u[0] && u[0].email) {
    const customerName = u[0].name || (o.ship_to && o.ship_to.name) || '';
    mail.queue(
      u[0].email,
      `Order ${o.order_no} Placed · Track ID ${trk.shipmentId}`,
      mail.templates.orderReceipt(o, items, earnedCoupon || note, {
        user: { email: u[0].email, name: customerName },
        tracking: trk,
        storeUrl: cfg.uiOrigin,
      }),
      'order_receipt'
    );
    // Queue Order Dispatch & Confirmation 10–20 mins after order placement
    const dispatchDelayMins = 10 + crypto.randomInt(0, 11);
    mail.scheduleDelayed(
      u[0].email,
      `Order ${o.order_no} Dispatch Confirmed · Track ID ${trk.shipmentId}`,
      mail.templates.orderDispatchConfirm({
        user: { email: u[0].email, name: customerName },
        order: o,
        items,
        tracking: trk,
        storeUrl: cfg.uiOrigin,
      }),
      'order_dispatch',
      dispatchDelayMins
    ).catch((e) => console.error('[mail] schedule dispatch failed:', e.message));
    // Schedule unique per-user Out for Delivery notification within their 9–15 day window (no exact delivery date inside)
    mail.scheduleDelayed(
      u[0].email,
      `Out for Delivery: Order ${o.order_no} (${trk.shipmentId})`,
      mail.templates.outForDelivery({
        user: { email: u[0].email, name: customerName },
        order: o,
        tracking: trk,
        storeUrl: cfg.uiOrigin,
      }),
      'out_for_delivery',
      trk.outForDeliveryDate
    ).catch((e) => console.error('[mail] schedule outForDelivery failed:', e.message));
    // Schedule automatic daily Delhivery reattempts (Days 1–4, randomly next day before 7–8 PM; user cannot manually reschedule)
    for (const att of tracking.reattemptSchedule(o)) {
      mail.scheduleDelayed(
        u[0].email,
        `Delhivery Reattempt ${att.attemptNo}/4: Order ${o.order_no} (${trk.shipmentId})`,
        mail.templates.deliveryAttempt({
          user: { email: u[0].email, name: customerName },
          order: o,
          tracking: trk,
          attemptNo: att.attemptNo,
          expectedTime: att.expectedTime,
          storeUrl: cfg.uiOrigin,
        }),
        'delivery_attempt',
        att.sendAt
      ).catch((e) => console.error('[mail] schedule deliveryAttempt failed:', e.message));
    }
  }
  o.earnedCoupon = earnedCoupon;
  o.tracking = trk;
  return o;
}

async function paidFromWebhook(session) {
  const { rows } = await query('SELECT id, order_no, total, status, provider_order_id FROM orders WHERE order_no=$1', [String(session.client_reference_id || (session.metadata && session.metadata.order_no) || '')]);
  const order = rows[0];
  if (!order || order.provider_order_id !== session.id) return { handled: false, reason: 'unknown order' };
  if (order.status !== 'pending_payment') {
    if (order.status === 'cancelled') console.error(`[stripe] ATTENTION: ${order.order_no} was paid (session ${session.id}) but the order is cancelled`);
    return { handled: true, reason: 'already ' + order.status };
  }
  if (!sessionIsPaidFor(session, order)) return { handled: false, reason: 'not paid / amount mismatch' };
  await markPaid(order.id, String(paymentIntentId(session)));
  return { handled: true, reason: 'paid' };
}

async function cancelOrder(orderId, c) {
  const run = async (cl) => {
    const { rows } = await cl.query(`UPDATE orders SET status='cancelled' WHERE id=$1 AND status='pending_payment' RETURNING id, provider_order_id, payment_provider`, [orderId]);
    if (!rows[0]) return { ids: [], sessions: [] };
    const { rows: its } = await cl.query('SELECT product_id, qty FROM order_items WHERE order_id=$1 ORDER BY product_id', [orderId]);
    for (const i of its) if (i.product_id) await cl.query('UPDATE products SET stock = stock + $2, updated_at = now() WHERE id=$1', [i.product_id, i.qty]);
    return { ids: its.map((i) => i.product_id).filter(Boolean), sessions: rows[0].payment_provider === 'stripe' ? [rows[0].provider_order_id] : [] };
  };
  const r = c ? await run(c) : await tx(run);
  if (!c) { await valkey.evict(r.ids); if (r.ids.length) catalogCache.invalidate(); for (const s of r.sessions) await expireSession(s); }
  return r;
}

async function cancelPending(userId) {
  const { rows } = await query(`SELECT id FROM orders WHERE user_id=$1 AND status='pending_payment'`, [userId]);
  for (const o of rows) await cancelOrder(o.id);
}

async function cancelStale() {
  const { rows } = await query(`SELECT id FROM orders WHERE status='pending_payment' AND created_at < now() - ($1 || ' minutes')::interval`, [String(STALE_MINUTES)]);
  for (const o of rows) await cancelOrder(o.id);
}
setInterval(() => cancelStale().catch((e) => console.error('[orders] stale sweep failed:', e.message)), 5 * 60 * 1000).unref();

async function adminSetStatus(orderId, status) {
  const stripe = stripeSvc.get();
  const cur = (await query('SELECT id, order_no, user_id, status, total, payment_provider, provider_payment_id, ship_to, created_at, paid_at FROM orders WHERE id=$1', [orderId])).rows[0];
  if (!cur || cur.status === 'pending_payment') return { error: 'Not found', status: 404 };
  if (cur.status === status) return { ok: true, order: cur };
  if (cur.status === 'cancelled') return { error: 'A cancelled order cannot be reopened', status: 409 };
  const releasing = status === 'cancelled' && (cur.status === 'paid' || cur.status === 'processing');
  let refunded = false;
  if (status === 'cancelled' && cur.payment_provider === 'razorpay' && cur.provider_payment_id && cfg.razorpayConfigured) {
    try { await rzpSvc.refundPayment(cur.provider_payment_id, paise(cur.total)); refunded = true; }
    catch (e) {
      if (!/already been fully refunded|already refunded/i.test(e.message)) {
        console.error('[razorpay] refund failed:', e.message);
        return { error: 'Razorpay refund failed, so the order was not cancelled: ' + e.message.slice(0, 120), status: 502 };
      }
      refunded = true;
    }
  } else if (status === 'cancelled' && cur.payment_provider === 'stripe' && cur.provider_payment_id && stripe) {
    try { await stripe.refunds.create({ payment_intent: cur.provider_payment_id }, { idempotencyKey: 'eh-refund-' + cur.order_no }); refunded = true; }
    catch (e) {
      if (!/already been refunded/i.test(e.message)) { console.error('[stripe] refund failed:', e.message); return { error: 'Stripe refund failed, so the order was not cancelled: ' + e.message.slice(0, 120), status: 502 }; }
      refunded = true;
    }
  }
  const ids = await tx(async (c) => {
    const { rows } = await c.query('UPDATE orders SET status=$2 WHERE id=$1 AND status=$3 RETURNING id', [orderId, status, cur.status]);
    if (!rows[0]) return null;
    const touched = [];
    if (releasing) {
      const { rows: its } = await c.query('SELECT product_id, qty FROM order_items WHERE order_id=$1 ORDER BY product_id', [orderId]);
      for (const i of its) if (i.product_id) { await c.query('UPDATE products SET stock = stock + $2, updated_at = now() WHERE id=$1', [i.product_id, i.qty]); touched.push(i.product_id); }
    }
    return touched;
  });
  await valkey.evict(ids);
  if (ids.length) catalogCache.invalidate();
  if (status === 'delivered' || status === 'cancelled') {
    await query(
      `UPDATE email_outbox SET status='cancelled'
        WHERE status='queued' AND kind IN ('out_for_delivery', 'delivery_attempt') AND subject LIKE $1`,
      ['%' + cur.order_no + '%']
    ).catch(() => {});
  }
  return { ok: true, refunded, order: { ...cur, noop: false } };
}

module.exports = {
  create, confirmSession, confirmRazorpayPayment, paidFromRazorpayWebhook,
  markPaid, paidFromWebhook, cancelOrder, adminSetStatus, issueOrderCoupon,
};
