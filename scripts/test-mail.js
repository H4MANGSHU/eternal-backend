'use strict';
require('dotenv').config();
const cfg = require('../src/config/env');
const mail = require('../src/services/mail');
const tracking = require('../src/services/tracking');
const { query, pool } = require('../src/db/pool');

async function sendAndLog({ to, subject, html, kind }) {
  const { rows } = await query(
    'INSERT INTO email_outbox (to_email, subject, body, kind) VALUES ($1,$2,$3,$4) RETURNING id',
    [to, subject, html, kind]
  );
  const oid = rows[0].id;
  try {
    const mid = await mail.smtpSend(to, subject, html);
    await query("UPDATE email_outbox SET status='sent', sent_at=now(), error=$2 WHERE id=$1", [
      oid, mid ? 'smtp:' + String(mid).slice(0, 120) : null,
    ]);
    console.log(`[test-mail] SENT OK (${kind}) -> id=${oid} to=${to} messageId=${mid}`);
    return { ok: true, id: oid, messageId: mid };
  } catch (e) {
    await query("UPDATE email_outbox SET status='failed', error=$2 WHERE id=$1", [
      oid, String(e.message || 'SMTP send failed').slice(0, 300),
    ]).catch(() => {});
    throw e;
  }
}

(async () => {
  const posArgs = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  const to = (posArgs[0] || 'eternalhouse66@gmail.com').trim();
  const nameArg = (posArgs[1] || '').trim();
  console.log('[test-mail] Host:', cfg.mail.smtp.host, 'Port:', cfg.mail.smtp.port, 'User:', cfg.mail.smtp.user, 'From:', cfg.mail.from);
  const v = await mail.verifySmtp();
  if (!v.ok) {
    console.error('[test-mail] SMTP verify FAILED:', v.error);
    if (/525|Unauthorized IP/i.test(v.error)) {
      console.error('[test-mail] Action needed: authorize this server outbound IP in Brevo -> Security -> Authorised IPs (or disable IP restriction).');
    }
    await pool.end();
    process.exit(1);
  }

  // Pull real user profile from DB if present so test showcases live dynamic fields
  const uRes = await query('SELECT id, email, name, created_at FROM users WHERE lower(email)=lower($1) LIMIT 1', [to]);
  const userRow = uRes.rows[0] || { email: to, name: nameArg || to.split('@')[0], created_at: new Date() };
  if (nameArg) userRow.name = nameArg;

  const onlyOtp = process.argv.includes('--otp');
  const onlyDispatch = process.argv.includes('--dispatch');
  const onlyDpdp = process.argv.includes('--dpdp');
  const onlyAttempt = process.argv.includes('--attempt');
  const onlyOfd = process.argv.includes('--ofd');
  const onlyWelcome = process.argv.includes('--welcome');
  const targeted = onlyOtp || onlyDispatch || onlyDpdp || onlyAttempt || onlyOfd || onlyWelcome;
  if (onlyWelcome && !userRow.phone) userRow.phone = '+91 98765 43210';
  if (!targeted || onlyWelcome) {
    const welcomeHtml = mail.templates.welcome(userRow, { storeUrl: cfg.uiOrigin });
    const first = (userRow.name && !userRow.name.includes('@')) ? userRow.name.split(/\s+/)[0] : '';
    await sendAndLog({
      to,
      subject: first ? `Welcome to EternalHouse, ${first}` : 'Welcome to EternalHouse',
      html: welcomeHtml,
      kind: 'registration',
    });
  }

  // Build realistic dynamic Order Placed / Dispatch / Out-for-Delivery payloads (real product from DB if available)
  const pRes = await query("SELECT id, name, brand, price_inr FROM products WHERE active ORDER BY rank LIMIT 2");
  const items = pRes.rows.length
    ? pRes.rows.map((p, idx) => ({ name: p.name, brand: p.brand, price_inr: p.price_inr, qty: idx === 0 ? 1 : 2 }))
    : [{ name: 'Nike Dunk Low Retro', brand: 'Nike', price_inr: 499, qty: 1 }];
  const subtotal = items.reduce((s, it) => s + Number(it.price_inr) * it.qty, 0);
  const flatDiscount = 50;
  const couponDiscount = 35;
  const shipping = (subtotal - flatDiscount - couponDiscount) > 499 ? 0 : 49;
  const total = subtotal - flatDiscount - couponDiscount + shipping;
  const sampleOrder = {
    order_no: 'EH-' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + '-TEST01',
    user_id: userRow.id || '00000000-0000-4000-8000-000000000001',
    subtotal,
    discount: flatDiscount + couponDiscount,
    flat_discount: flatDiscount,
    coupon_discount: couponDiscount,
    shipping,
    total,
    coupon: 'SAVANA35',
    payment_provider: cfg.paymentMode || 'razorpay',
    provider_payment_id: 'pay_test_liveverify01',
    created_at: new Date(),
    paid_at: new Date(),
    ship_to: {
      name: userRow.name || 'Valued Customer',
      phone: '+91 98765 43210',
      line1: '402 Sunrise Industrial Estate, LBS Marg, Bhandup West',
      city: 'Mumbai',
      state: 'Maharashtra',
      pin: '400078',
    },
  };
  const trk = tracking.build(sampleOrder);
  const earnedCoupon = { code: 'EH9K4M2P', discount_rs: 45, discount_pct: 12 };

  if (!targeted) {
    const orderHtml = mail.templates.orderReceipt(sampleOrder, items, earnedCoupon, {
      user: userRow,
      tracking: trk,
      storeUrl: cfg.uiOrigin,
    });

    await sendAndLog({
      to,
      subject: `Order ${sampleOrder.order_no} Placed · Track ID ${trk.shipmentId}`,
      html: orderHtml,
      kind: 'order_receipt',
    });
  }

  if (!targeted || onlyDispatch) {
    const dispatchHtml = mail.templates.orderDispatchConfirm({
      user: userRow,
      order: sampleOrder,
      items,
      tracking: trk,
      storeUrl: cfg.uiOrigin,
    });
    await sendAndLog({
      to,
      subject: `Order ${sampleOrder.order_no} Dispatch Confirmed · Track ID ${trk.shipmentId}`,
      html: dispatchHtml,
      kind: 'order_dispatch',
    });
  }

  if (!targeted || onlyDispatch || onlyOfd) {
    const ofdHtml = mail.templates.outForDelivery({
      user: userRow,
      order: sampleOrder,
      tracking: trk,
      storeUrl: cfg.uiOrigin,
    });
    await sendAndLog({
      to,
      subject: `Out for Delivery: Order ${sampleOrder.order_no} (${trk.shipmentId})`,
      html: ofdHtml,
      kind: 'out_for_delivery',
    });
  }

  if (!targeted || onlyAttempt) {
    const attemptHtml = mail.templates.deliveryAttempt({
      user: userRow,
      order: sampleOrder,
      tracking: trk,
      attemptNo: 1,
      storeUrl: cfg.uiOrigin,
    });
    await sendAndLog({
      to,
      subject: `Delhivery Reattempt 1/4: Order ${sampleOrder.order_no} (${trk.shipmentId})`,
      html: attemptHtml,
      kind: 'delivery_attempt',
    });
  }

  if (!targeted || onlyDpdp) {
    const dpdpHtml = mail.templates.privacyNoticeTest({
      user: userRow,
      storeUrl: cfg.uiOrigin,
    });
    await sendAndLog({
      to,
      subject: 'DPDP Act, 2023 Privacy Notice & Grievance Mailbox Verification — EternalHouse',
      html: dpdpHtml,
      kind: 'privacy_rights',
    });
  }

  if (!targeted || onlyOtp) {
    const testOtp = String(Math.floor(100000 + Math.random() * 900000));
    const otpHtml = mail.templates.passwordOtp({
      user: userRow,
      otp: testOtp,
      expiresMinutes: 10,
      storeUrl: cfg.uiOrigin,
    });
    await sendAndLog({
      to,
      subject: `Your EternalHouse 6-digit verification code: ${testOtp}`,
      html: otpHtml,
      kind: 'password_otp',
    });
  }

  await pool.end();
})();
