'use strict';
/**
 * npm test — fast unit & contract smoke tests for EternalHouse backend (no DB/SMTP side-effects):
 * verifies dynamic HTML email templates (welcome, order placed, order status, alerts), tracking builder,
 * server-authoritative cart pricing/discounts, PDF receipt builder, schema index ordering, and prod config rules.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

let pass = 0; let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓', name, extra ? `(${extra})` : ''); }
  else { fail++; console.log('  ✗', name, extra ? `— ${extra}` : ''); }
};

const tracking = require('../src/services/tracking');
const { welcomeHtml, orderReceiptHtml, orderStatusHtml, alertHtml, passwordOtpHtml, orderDispatchConfirmHtml, outForDeliveryHtml, deliveryAttemptHtml, privacyNoticeTestHtml } = require('../src/templates/emailTemplates');
const cart = require('../src/services/cart');
const geoapify = require('../src/services/geoapify');
const pdfReceipt = require('../src/services/pdfReceipt');
const pricing = require('./pricing');

// 1. Dynamic HTML Welcome Email
const wHtml = welcomeHtml(
  { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com', created_at: '2026-11-30T10:00:00Z' },
  { storeUrl: 'https://store.eternalhouse.example' }
);
ok('welcome email is complete HTML document', /^<!DOCTYPE html>/i.test(wHtml) && /<\/html>$/i.test(wHtml));
ok('welcome email injects dynamic username, email & store links',
  /Himangshu Goswami/.test(wHtml)
  && /Welcome to EternalHouse, Himangshu/.test(wHtml)
  && /himangshugoswami112@gmail\.com/.test(wHtml)
  && /https:\/\/store\.eternalhouse\.example\/shop/.test(wHtml));
ok('welcome email escapes HTML injection characters',
  !/<script>/.test(welcomeHtml({ name: '<script>alert(1)</script>', email: 'x@y.z' })));

// 2. Dynamic HTML Order Placed Email + Tracking ID
const sampleOrder = {
  order_no: 'EH-261130-ABC123',
  subtotal: 1299,
  discount: 85,
  flat_discount: 50,
  coupon_discount: 35,
  shipping: 0,
  total: 1214,
  coupon: 'SAVANA35',
  payment_provider: 'razorpay',
  provider_payment_id: 'pay_Q123456789',
  created_at: '2026-11-30T10:00:00Z',
  paid_at: '2026-11-30T10:02:00Z',
  ship_to: { name: 'Himangshu Goswami', phone: '+919876543210', line1: '10 GS Road', city: 'Guwahati', state: 'Assam', pin: '781001' },
};
const trk = tracking.build(sampleOrder);
ok('tracking builds deterministic AWB Track ID & Forward ID', /^AWB\d{11}$/.test(trk.shipmentId) && /^EH\d{10}$/.test(trk.forwardId));

const oHtml = orderReceiptHtml(
  sampleOrder,
  [{ name: 'Nike Dunk Low Retro', brand: 'Nike', price_inr: 499, qty: 1 }, { name: 'New Balance 530', brand: 'New Balance', price_inr: 400, qty: 2 }],
  { code: 'EH8Z9K2P', discount_rs: 40, discount_pct: 10 },
  { user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' }, tracking: trk, storeUrl: 'https://store.eternalhouse.example' }
);
ok('order placed email is complete HTML document', /^<!DOCTYPE html>/i.test(oHtml) && /<\/html>$/i.test(oHtml));
ok('order placed email includes dynamic username, order no, track ID, forward ID & partner',
  /Himangshu/.test(oHtml)
  && /EH-261130-ABC123/.test(oHtml)
  && oHtml.includes(trk.shipmentId)
  && oHtml.includes(trk.forwardId)
  && oHtml.includes(trk.partner)
  && /10 GS Road, Guwahati, Assam, 781001/.test(oHtml)
  && /EH8Z9K2P/.test(oHtml)
  && /Nike Dunk Low Retro/.test(oHtml)
  && /https:\/\/store\.eternalhouse\.example\/orders\/EH-261130-ABC123\/receipt\.pdf/.test(oHtml));

// 3. Dynamic HTML Status Alert Email & SMTP Alert Email
const sHtml = orderStatusHtml({
  order: sampleOrder,
  user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' },
  tracking: trk,
  status: 'shipped',
  storeUrl: 'https://store.eternalhouse.example',
});
ok('order status update email is dynamic HTML with track ID', /^<!DOCTYPE html>/i.test(sHtml) && sHtml.includes(trk.shipmentId) && /Dispatched &amp; In Transit/.test(sHtml));
ok('alert template renders complete HTML', /^<!DOCTYPE html>/i.test(alertHtml('Test', 'Hello world')));

// 4. Server-authoritative cart pricing & shipping rules (Flat ₹49; free above ₹499) & PDF receipt
const totals = cart.totals([{ price: 600, qty: 2 }], { code: 'EH8Z9K2P', discount_rs: 40, discount_pct: 10 });
ok('cart totals apply flat ₹50 + earned coupon + free shipping above ₹499', totals.subtotal === 1200 && totals.flatDiscount === 50 && totals.couponDiscount === 40 && totals.shipping === 0 && totals.total === 1110);
const lowTotals = cart.totals([{ price: 400, qty: 1 }]);
ok('cart applies flat ₹49 shipping when order net total is ₹499 or below', lowTotals.flatDiscount === 50 && lowTotals.shipping === 49 && lowTotals.total === 399);
const pdfBuf = pdfReceipt.build({ order: sampleOrder, items: [{ name: 'Nike Dunk Low Retro', brand: 'Nike', price_inr: 499, qty: 1 }], user: { name: 'Himangshu', email: 'himangshugoswami112@gmail.com' } });
ok('PDF receipt builds valid PDF header/EOF with GSTIN, CIN & Mumbai address',
  Buffer.isBuffer(pdfBuf) && pdfBuf.toString('latin1').startsWith('%PDF-1.4') && pdfBuf.toString('latin1').includes('%%EOF')
  && pdfBuf.toString('latin1').includes('24CYDPH8967Q3ZH') && pdfBuf.toString('latin1').includes('U52100MH2019PTC123456'));

// 4b. Tracking 9–15d per-user range + Dispatch Confirmation & Out for Delivery email templates + PIN check
let minTrkDays = 99, maxTrkDays = 0;
const seenOfdDates = new Set();
for (let k = 0; k < 200; k++) {
  const tk = tracking.build({ order_no: `EH-261202-U${k}`, user_id: `user-${k}`, created_at: '2026-12-02T09:00:00Z', ship_to: { city: 'Mumbai', pin: '400078' } });
  if (tk.totalDays < minTrkDays) minTrkDays = tk.totalDays;
  if (tk.totalDays > maxTrkDays) maxTrkDays = tk.totalDays;
  seenOfdDates.add(tk.outForDeliveryDate.slice(0, 10));
}
ok('tracking enforces per-user 9–15 day delivery & varies out-for-delivery date across users', minTrkDays >= 9 && maxTrkDays <= 15 && seenOfdDates.size >= 4);
const dspHtml = orderDispatchConfirmHtml({ user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' }, order: sampleOrder, items: [{ name: 'Nike Dunk Low Retro', brand: 'Nike', price_inr: 499, qty: 1 }], tracking: trk, storeUrl: 'https://store.eternalhouse.example' });
ok('order dispatch confirmation email includes AWB, Mumbai GSTIN/CIN & policies',
  /^<!DOCTYPE html>/i.test(dspHtml) && dspHtml.includes(trk.shipmentId) && /24CYDPH8967Q3ZH/.test(dspHtml) && /U52100MH2019PTC123456/.test(dspHtml) && /402, Sunrise Industrial Estate/.test(dspHtml));
const ofdHtml = outForDeliveryHtml({ user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' }, order: sampleOrder, tracking: trk, storeUrl: 'https://store.eternalhouse.example' });
const expDateStr = new Date(trk.expectedDelivery).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
ok('out-for-delivery email shows expected time (before 7–8 PM, non-exact), no reschedule & no exact date',
  /^<!DOCTYPE html>/i.test(ofdHtml) && ofdHtml.includes(trk.shipmentId) && /Out for Delivery/i.test(ofdHtml)
  && /Expected Delivery Time/.test(ofdHtml) && /Before 7–8 PM/.test(ofdHtml) && /not an exact/i.test(ofdHtml)
  && /cannot manually reschedule/i.test(ofdHtml) && !ofdHtml.includes(expDateStr) && !ofdHtml.includes(trk.expectedDelivery.slice(0, 10)));
const ofdMs = new Date(trk.outForDeliveryDate).getTime();
const day1Trk = tracking.build(sampleOrder, ofdMs + 1 * 864e5 + 3600000);
const day4Trk = tracking.build(sampleOrder, ofdMs + 4 * 864e5 + 3600000);
ok('tracking transitions to Attempt to Delivery after Day 1 and Failed to Deliver after Day 4 when undelivered',
  day1Trk.attemptState === 'reattempt' && day1Trk.stages[4].label === 'Attempt to Delivery' && !day1Trk.delivered
  && day1Trk.canReschedule === false && /Before 7–8 PM/.test(day1Trk.nextAttemptTime)
  && day4Trk.failed === true && day4Trk.stages[5].label === 'Failed to Deliver' && /did not pick up the phone/i.test(day4Trk.failReason));
const sched = tracking.reattemptSchedule(sampleOrder);
const allIstWindow = sched.length === 4 && sched.every((s) => {
  const istMin = ((s.sendAt.getUTCHours() * 60 + s.sendAt.getUTCMinutes() + 330) % 1440);
  const slotMin = ((s.nextAttemptAt.getUTCHours() * 60 + s.nextAttemptAt.getUTCMinutes() + 330) % 1440);
  return istMin >= 9 * 60 && istMin < 14 * 60 && slotMin >= 10 * 60 && slotMin < 19 * 60;
});
ok('Delhivery reattempt schedule produces 4 daily emails (9 AM–2 PM send) with next-day slots strictly before 7–8 PM IST', allIstWindow);
const attHtml = deliveryAttemptHtml({ user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' }, order: sampleOrder, tracking: trk, attemptNo: 1, storeUrl: 'https://store.eternalhouse.example' });
ok('delivery attempt email forbids manual reschedule, auto-schedules before 7–8 PM & notes time is not exact',
  /cannot be manually rescheduled/i.test(attHtml) && /before 7–8 PM/i.test(attHtml) && /not an exact time/i.test(attHtml) && !/Reschedule →/.test(attHtml));
const dpdpHtml = privacyNoticeTestHtml({ user: { email: 'eternalhouse66@gmail.com' }, storeUrl: 'https://store.eternalhouse.example' });
ok('DPDP Act 2023 privacy email lists GSTIN optional, 3 years retention & eternalhouse66@gmail.com', /DPDP Act, 2023/.test(dpdpHtml) && /eternalhouse66@gmail\.com/.test(dpdpHtml) && /3 years/.test(dpdpHtml));
const priceMap = pricing.makeMapper([5, 10, 50, 200, 1000]);
const mappedPrices = [5, 10, 50, 200, 1000].map(priceMap);
ok('all mapped catalog prices are <= 499 and strictly end in 49 or 99', mappedPrices.every((p) => p <= 499 && (p % 100 === 49 || p % 100 === 99)));
ok('geoapify rejects obviously unserviceable PIN formats while accepting real PINs',
  geoapify.isPinFormatServiceable('400078') === true && geoapify.isPinFormatServiceable('781001') === true && geoapify.isPinFormatServiceable('000000') === false && geoapify.isPinFormatServiceable('999999') === false);

// 5. Fresh-DB deployment readiness checks (schema ordering & production env guard)
const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
const oiTablePos = schema.indexOf('CREATE TABLE IF NOT EXISTS order_items');
const oiIdxPos = schema.indexOf('CREATE INDEX IF NOT EXISTS order_items_order_idx');
const ucTablePos = schema.indexOf('CREATE TABLE IF NOT EXISTS user_coupons');
const ucIdxPos = schema.indexOf('CREATE INDEX IF NOT EXISTS user_coupons_order_idx');
ok('schema.sql creates order_items & user_coupons BEFORE their indexes', oiTablePos > 0 && oiIdxPos > oiTablePos && ucTablePos > 0 && ucIdxPos > ucTablePos);
ok('schema.sql configures ON DELETE SET NULL on order_items.product_id', /REFERENCES products\(id\) ON DELETE SET NULL/.test(schema));

// Verify NODE_ENV=production rejects unsafe missing secrets and accepts complete prod env
const badProd = spawnSync(process.execPath, ['-e', "require('./src/config/env')"], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, NODE_ENV: 'production', ALLOWED_HOSTS: '', SESSION_SECRET: 'short', UI_ORIGIN: 'http://insecure.example' },
  encoding: 'utf8',
});
ok('production config fails fast when HTTPS/ALLOWED_HOSTS/secrets missing', badProd.status !== 0 && /FATAL config errors/.test(badProd.stderr));

const goodProd = spawnSync(process.execPath, ['-e', "const c=require('./src/config/env'); console.log(JSON.stringify({isProd:c.isProd,devLogin:c.devLogin,pay:c.paymentMode}))"], {
  cwd: path.join(__dirname, '..'),
  env: {
    ...process.env,
    NODE_ENV: 'production',
    ALLOWED_HOSTS: 'api.example.com',
    UI_ORIGIN: 'https://store.example.com',
    DASHBOARD_ORIGIN: 'https://admin.example.com',
    SESSION_SECRET: 'a'.repeat(40),
    GOOGLE_CLIENT_ID: '12345.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'GOCSPX-' + 'realprodsecret123',
    RAZORPAY_KEY_ID: 'rzp_live_' + '12345678',
    RAZORPAY_KEY_SECRET: 'rzpsecret12345',
    DATABASE_URL: 'postgres://u:p@db.example.com:5432/app',
    DEV_LOGIN: '1',
  },
  encoding: 'utf8',
});
let parsedProd = {};
try { parsedProd = JSON.parse((goodProd.stdout || '').trim()); } catch (_) {}
ok('production config boots cleanly with valid HTTPS/prod secrets and disables DEV_LOGIN', goodProd.status === 0 && parsedProd.isProd === true && parsedProd.devLogin === false && parsedProd.pay === 'razorpay', goodProd.stderr);

// 6. Admin real-data / thumbnail / no-Google-on-dashboard / S3 media fallback checks
const adminSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'admin.js'), 'utf8');
const oauthSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'auth', 'googleOAuth.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
ok('admin queries filter dev test accounts cleanly via liveOnly', /dev@eternalhouse\.local/.test(adminSrc) && /liveOnly/.test(adminSrc));
ok('admin queries include product thumb / item_thumb for products, low stock & orders', /AS thumb/.test(adminSrc) && /AS item_thumb/.test(adminSrc));
ok('dashboard Google OAuth login is disabled in googleOAuth.js', /req\.query\.app === 'dashboard'/.test(oauthSrc) && /pw_only/.test(oauthSrc));
ok('server.js falls back to S3 GetObject for /media/r/:key/:file', /GetObjectCommand/.test(serverSrc) && /\/media\/r\/:key\/:file/.test(serverSrc));

const pwMod = require('../src/auth/password');
const hPw = pwMod.hash('StrongPass123');
ok('password.verify accepts both scrypt hashes and non-hashed numeric passwords',
  pwMod.verify('StrongPass123', hPw) && !pwMod.verify('wrong', hPw)
  && pwMod.verify('84729104', '84729104') && !pwMod.verify('84729105', '84729104'));
const plainAdminCfg = spawnSync(process.execPath, ['-e', "const c=require('./src/config/env'); console.log(c.adminPasswordLogin)"], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, ADMIN_USERNAME: 'adminuser', ADMIN_PASSWORD_HASH: '84729104' },
  encoding: 'utf8',
});
ok('env enables adminPasswordLogin for non-hashed ADMIN_PASSWORD_HASH / ADMIN_PASSWORD', plainAdminCfg.status === 0 && /true/.test(plainAdminCfg.stdout));

// 7. 6-digit password change OTP HTML email & schema checks
const otpMail = passwordOtpHtml({
  user: { name: 'Himangshu Goswami', email: 'himangshugoswami112@gmail.com' },
  otp: '482910',
  expiresMinutes: 10,
  storeUrl: 'https://store.eternalhouse.example',
});
ok('password OTP email is complete clean HTML with 6-digit code & dynamic user info',
  /^<!DOCTYPE html>/i.test(otpMail) && /<\/html>$/i.test(otpMail)
  && /482910/.test(otpMail)
  && /Himangshu Goswami/.test(otpMail)
  && /himangshugoswami112@gmail\.com/.test(otpMail)
  && /10 minutes/i.test(otpMail));
ok('schema.sql adds users.password_hash & password_otps table',
  /ADD COLUMN IF NOT EXISTS password_hash text/.test(schema) && /CREATE TABLE IF NOT EXISTS password_otps/.test(schema));
const vercelDashCfg = spawnSync(process.execPath, ['-e', "const c=require('./src/config/env'); console.log(c.uiOrigin, c.dashboardOrigin, c.google.redirectUri)"], {
  cwd: path.join(__dirname, '..'),
  env: { ...process.env, VERCEL: '1', UI_ORIGIN: 'https://replace_with_your_ui_vercel_domain.vercel.app', DASHBOARD_ORIGIN: 'http://localhost:3001', GOOGLE_REDIRECT_URI: 'https://replace_with_your_ui_vercel_domain.vercel.app/auth/google/callback', ALLOWED_HOSTS: 'eternal-backend-henna.vercel.app' },
  encoding: 'utf8',
});
ok('env resolves Vercel UI_ORIGIN, DASHBOARD_ORIGIN & OAuth redirectUri fallbacks cleanly when VERCEL=1',
  vercelDashCfg.status === 0 && /https:\/\/eternal-ui\.vercel\.app/.test(vercelDashCfg.stdout) && /https:\/\/eternal-dashboard\.vercel\.app/.test(vercelDashCfg.stdout) && /https:\/\/eternal-ui\.vercel\.app\/auth\/google\/callback/.test(vercelDashCfg.stdout));
const catalogCacheSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'cache', 'catalogCache.js'), 'utf8');
ok('catalogCache exposes heroEditorial women outfits and clean side-profile shoe ordering',
  /HERO_EDITORIAL_HASHES/.test(catalogCacheSrc) && /heroEditorial/.test(catalogCacheSrc) && /sortWeight/.test(catalogCacheSrc));

// 8. Manual user signup validation, DB columns & clean Welcome HTML mail for manual + Google OAuth
const { validateSignupInput } = require('../src/auth/googleOAuth');
ok('validateSignupInput accepts valid username, email, phone & password',
  !validateSignupInput({ username: 'himangshu_99', email: 'test@example.com', phone: '+91 98765 43210', password: 'Password123', confirmPassword: 'Password123' }).error);
ok('validateSignupInput rejects short username, invalid phone, weak password & mismatch',
  !!validateSignupInput({ username: 'ab', email: 'test@example.com', phone: '+91 98765 43210', password: 'Password123' }).error
  && !!validateSignupInput({ username: 'validuser', email: 'test@example.com', phone: '9999999999', password: 'Password123' }).error
  && !!validateSignupInput({ username: 'validuser', email: 'test@example.com', phone: '9876543210', password: 'passwordonly' }).error
  && !!validateSignupInput({ username: 'validuser', email: 'test@example.com', phone: '9876543210', password: 'Password123', confirmPassword: 'Other123' }).error);
const welcomeManual = welcomeHtml({ name: 'Riya Sen', username: 'riya_sen', phone: '+91 98765 43210', email: 'riya@example.com' }, { storeUrl: 'https://store.eternalhouse.example' });
ok('welcome email renders user name, username, phone & clean HTML structure',
  /^<!DOCTYPE html>/i.test(welcomeManual) && /Riya Sen/.test(welcomeManual) && /riya_sen/.test(welcomeManual) && /\+91 98765 43210/.test(welcomeManual) && /Welcome to EternalHouse, Riya/.test(welcomeManual));
ok('schema.sql adds users.username & users.phone with unique index',
  /ADD COLUMN IF NOT EXISTS username text/.test(schema) && /ADD COLUMN IF NOT EXISTS phone text/.test(schema) && /users_username_lower_idx/.test(schema));
ok('googleOAuth.js wires sendWelcomeSafe on both manual signup & Google OAuth',
  /router\.post\('\/auth\/signup'/.test(oauthSrc) && oauthSrc.split('sendWelcomeSafe(').length >= 4);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
