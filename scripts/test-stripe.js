'use strict';
/**
 * npm run test:stripe — end-to-end test of the Stripe Checkout integration against a LOCAL FAKE Stripe API
 * (no network, no real key needed). The real Stripe SDK talks to the fake over HTTP, so request shapes, amounts,
 * the return-URL verification, webhook signature checks, refunds and stock handling are all exercised.
 */
const http = require('http');
const { spawn } = require('child_process');
const path = require('path');
process.env.NODE_ENV = 'development';
const { query, pool } = require('../src/db/pool');
const Stripe = require('stripe');

const PORT = 3112, FAKE = 12111, ORIGIN = `http://localhost:${PORT}`, UI = 'http://localhost:3000', WHSEC = 'whsec_test_secret_for_local_tests';
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) { pass++; console.log('  ✓', n, x ? `(${x})` : ''); } else { fail++; console.log('  ✗', n, x ? `— ${x}` : ''); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- fake Stripe
const sessions = new Map(); const refunds = []; let seq = 0; const calls = [];
const fake = http.createServer((req, res) => {
  let raw = ''; req.on('data', (d) => (raw += d)); req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    calls.push(`${req.method} ${req.url}`);
    if (!/^Bearer (sk|rk)_test_/.test(req.headers.authorization || '')) return send(401, { error: { message: 'bad key' } });
    const p = new URLSearchParams(raw); const u = req.url.split('?')[0];
    if (req.method === 'POST' && u === '/v1/checkout/sessions') {
      let total = 0; const names = [];
      for (let i = 0; p.has(`line_items[${i}][quantity]`); i++) {
        total += Number(p.get(`line_items[${i}][price_data][unit_amount]`)) * Number(p.get(`line_items[${i}][quantity]`));
        names.push(p.get(`line_items[${i}][price_data][product_data][name]`));
      }
      const id = 'cs_test_' + (++seq) + Date.now();
      const s = { id, object: 'checkout.session', url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open', payment_status: 'unpaid', currency: p.get('line_items[0][price_data][currency]'),
        amount_total: total, client_reference_id: p.get('client_reference_id'), customer_email: p.get('customer_email'), metadata: { order_no: p.get('metadata[order_no]') },
        success_url: p.get('success_url'), expires_at: Number(p.get('expires_at')), payment_intent: null, names, idem: req.headers['idempotency-key'] };
      sessions.set(id, s); return send(200, s);
    }
    let m = u.match(/^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/);
    if (m && sessions.has(m[1])) {
      const s = sessions.get(m[1]);
      if (req.method === 'POST' && m[2]) { if (s.status === 'complete') return send(400, { error: { message: 'cannot expire a complete session' } }); s.status = 'expired'; return send(200, s); }
      if (req.method === 'GET') return send(200, s);
    }
    if (req.method === 'POST' && u === '/v1/refunds') {
      const pi = p.get('payment_intent');
      if ([...sessions.values()].every((s) => s.payment_intent !== pi)) return send(404, { error: { message: 'No such payment_intent' } });
      refunds.push(pi); return send(200, { id: 're_test_' + refunds.length, object: 'refund', status: 'succeeded', payment_intent: pi });
    }
    send(404, { error: { message: 'not found ' + u } });
  });
});
const payFake = (id, amount) => { const s = sessions.get(id); s.status = 'complete'; s.payment_status = 'paid'; s.payment_intent = 'pi_test_' + id.slice(8); if (amount) s.amount_total = amount; return s; };

// ---------------------------------------------------------------- tiny http client
class Client {
  constructor() { this.jar = {}; }
  async req(p, o = {}) {
    const headers = { ...(o.headers || {}) };
    const ck = Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); if (ck) headers.cookie = ck;
    if (o.json) { headers['content-type'] = 'application/json'; headers['x-csrf-token'] = this.jar['rs.csrf'] || ''; }
    if (o.form) headers['content-type'] = 'application/x-www-form-urlencoded';
    if (o.raw !== undefined) headers['content-type'] = 'application/json';
    const r = await fetch(ORIGIN + p, { method: o.method || (o.json || o.form || o.raw !== undefined ? 'POST' : 'GET'), redirect: 'manual', headers,
      body: o.json ? JSON.stringify(o.json) : o.form ? new URLSearchParams({ ...o.form, _csrf: this.jar['rs.csrf'] || '' }).toString() : o.raw });
    (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach((c) => { const [kv] = c.split(';'); const i = kv.indexOf('='); this.jar[kv.slice(0, i)] = kv.slice(i + 1); });
    const text = await r.text(); let json; try { json = JSON.parse(text); } catch (_) { /* html */ }
    return { status: r.status, headers: r.headers, text, json, loc: r.headers.get('location') };
  }
  async login(email) { await this.req('/api/me'); return this.req('/auth/dev', { form: { email, name: email.split('@')[0], next: '/' } }); }
}
const SHIP = { name: 'Test Buyer', phone: '9876543210', line1: '1 Test Street', city: 'Guwahati', state: 'Assam', pin: '781001' };
const stockOf = async (id) => (await query('SELECT stock FROM products WHERE id=$1', [id])).rows[0].stock;

async function main() {
  await new Promise((r) => fake.listen(FAKE, r));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), UI_ORIGIN: UI, DASHBOARD_ORIGIN: 'http://localhost:3001', ALLOWED_HOSTS: `localhost:${PORT}`, GOOGLE_REDIRECT_URI: '', DEV_LOGIN: '1', ADMIN_EMAILS: 'admin@stripetest.local',
      STRIPE_SECRET_KEY: 'rk_test_' + 'FAKE'.repeat(4) + '1234', STRIPE_API_BASE: `http://localhost:${FAKE}`, STRIPE_WEBHOOK_SECRET: WHSEC },
    stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 40 && !/listening/.test(log); i++) await sleep(150);
  const stripe = new Stripe('sk_test_local');
  const webhook = (event) => { const payload = JSON.stringify(event); return { payload, sig: stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC }) }; };
  const sid = Date.now().toString(36);

  try {
    console.log('\nStripe mode boot');
    ok('server started in Stripe mode', /\[pay\] mode: stripe \(Stripe TEST\)/.test(log), (log.match(/\[pay\].*/) || [''])[0]);
    ok('secret key is never printed in logs', !/FAKEFAKE/.test(log));

    const prods = (await query('SELECT id, price_inr, stock FROM products WHERE stock >= 8 AND active ORDER BY id DESC LIMIT 4')).rows;
    const [A, B, C, D] = prods;

    // ---------------------------------------------------------------- happy path (no coupon, itemised)
    console.log('\nCheckout → Stripe → return URL');
    const u = new Client(); await u.login(`buyer1-${sid}@stripetest.local`);
    await u.req('/api/cart/add', { json: { id: A.id, qty: 2 } });
    const s0 = await stockOf(A.id);
    const bad = await u.req('/api/checkout', { json: { ...SHIP, pin: '12' } });
    ok('invalid shipping rejected before touching Stripe', bad.status === 400 && !calls.some((c) => c.includes('/v1/checkout/sessions')));
    const chk = await u.req('/api/checkout', { json: SHIP });
    ok('checkout returns a Stripe Checkout URL', chk.status === 200 && chk.json.provider === 'stripe' && /^https:\/\/checkout\.stripe\.com\//.test(chk.json.checkoutUrl), chk.json && chk.json.checkoutUrl);
    const ord = (await query('SELECT * FROM orders WHERE order_no=$1', [chk.json.orderNo])).rows[0];
    const fs1 = sessions.get(ord.provider_order_id);
    ok('order stored with provider=stripe and the session id', ord.payment_provider === 'stripe' && !!fs1 && ord.status === 'pending_payment');
    ok('Stripe charged amount = server total in paise, INR', fs1.amount_total === ord.total * 100 && fs1.currency === 'inr', `${fs1.amount_total} paise`);
    ok('client_reference_id = order number; idempotency key sent', fs1.client_reference_id === ord.order_no && /^eh-session-/.test(fs1.idem || ''));
    ok('success_url points back (via the storefront origin) to our verified return route', fs1.success_url.startsWith(UI + '/') && /\/api\/checkout\/return\?session_id=\{CHECKOUT_SESSION_ID\}$/.test(fs1.success_url));
    ok('stock reserved', (await stockOf(A.id)) === s0 - 2);
    ok('mock-pay endpoint is disabled in Stripe mode', (await u.req('/api/checkout/mock-pay', { json: { orderId: ord.id } })).status === 404);
    ok('checkout data exposes the payment mode to the front-end', (await u.req('/api/checkout')).json.ctx.cfg.paymentMode === 'stripe');

    const early = await u.req(`/api/checkout/return?session_id=${fs1.id}`);
    ok('returning WITHOUT paying does not mark paid', early.status === 302 && /payment_failed/.test(early.loc) && (await query('SELECT status FROM orders WHERE id=$1', [ord.id])).rows[0].status === 'pending_payment');
    const stranger = new Client(); await stranger.login(`stranger-${sid}@stripetest.local`);
    payFake(fs1.id);
    const sr = await stranger.req(`/api/checkout/return?session_id=${fs1.id}`);
    ok("another customer can't confirm someone else's session", sr.status === 302 && /\/orders$/.test(sr.loc) && (await query('SELECT status FROM orders WHERE id=$1', [ord.id])).rows[0].status === 'pending_payment');
    const ret = await u.req(`/api/checkout/return?session_id=${fs1.id}`);
    const paid = (await query('SELECT status, provider_payment_id, paid_at FROM orders WHERE id=$1', [ord.id])).rows[0];
    ok('paid session → order paid, redirect to order page', ret.status === 302 && ret.loc === `/orders/${ord.order_no}` && paid.status === 'paid' && !!paid.paid_at);
    ok('payment intent id recorded', /^pi_test_/.test(paid.provider_payment_id), paid.provider_payment_id);
    ok('cart cleared after payment', (await u.req('/api/cart')).json.items.length === 0);
    const again = await u.req(`/api/checkout/return?session_id=${fs1.id}`);
    ok('replaying the return URL is idempotent', again.status === 302 && again.loc === `/orders/${ord.order_no}`);
    ok('order endpoint shows paid', (await u.req(`/api/orders/${ord.order_no}`)).json.o.status === 'paid');
    await sleep(300);
    ok('receipt email queued', (await query("SELECT 1 FROM email_outbox WHERE kind='order_receipt' AND subject LIKE $1", [`%${ord.order_no}%`])).rowCount === 1);

    // ---------------------------------------------------------------- amount tampering / discount path
    console.log('\nDiscount, tampering, retries');
    const t = new Client(); await t.login(`buyer2-${sid}@stripetest.local`);
    await t.req('/api/cart/add', { json: { id: B.id, qty: 3 } }); await t.req('/api/cart/coupon', { json: { code: 'GENZ20' } });
    const c2 = await t.req('/api/checkout', { json: SHIP });
    const o2 = (await query('SELECT * FROM orders WHERE order_no=$1', [c2.json.orderNo])).rows[0]; const f2 = sessions.get(o2.provider_order_id);
    ok('discounted order charges the exact discounted total', o2.discount > 0 && f2.amount_total === o2.total * 100, `₹${o2.total} (−₹${o2.discount})`);
    payFake(f2.id, 100); // pretend Stripe reports a wrong amount
    const tr = await t.req(`/api/checkout/return?session_id=${f2.id}`);
    ok('amount mismatch is NOT accepted as paid', /payment_failed/.test(tr.loc) && (await query('SELECT status FROM orders WHERE id=$1', [o2.id])).rows[0].status === 'pending_payment');
    Object.assign(f2, { status: 'open', payment_status: 'unpaid', amount_total: o2.total * 100 }); // customer abandons the Stripe page
    const sB = await stockOf(B.id);
    const retry = await t.req('/api/checkout', { json: SHIP });
    const o2b = (await query('SELECT status FROM orders WHERE id=$1', [o2.id])).rows[0];
    ok('retrying checkout cancels the earlier unpaid order', o2b.status === 'cancelled' && retry.status === 200, o2b.status);
    ok('…and expires its Stripe session so it can no longer be paid', sessions.get(f2.id).status === 'expired');
    ok('stock is reserved once, not twice', (await stockOf(B.id)) === sB, `stock ${await stockOf(B.id)}`);

    // ---------------------------------------------------------------- webhook
    console.log('\nWebhook');
    const o3 = (await query('SELECT * FROM orders WHERE order_no=$1', [retry.json.orderNo])).rows[0]; const f3 = sessions.get(o3.provider_order_id);
    const evt = (type, s) => ({ id: 'evt_' + Math.random().toString(36).slice(2), object: 'event', type, data: { object: s } });
    ok('webhook without a signature is rejected', (await new Client().req('/api/stripe/webhook', { raw: '{}' })).status === 400);
    const forged = webhook(evt('checkout.session.completed', { ...f3, payment_status: 'paid' }));
    ok('webhook with a forged signature is rejected', (await new Client().req('/api/stripe/webhook', { raw: forged.payload, headers: { 'stripe-signature': 't=1,v1=deadbeef' } })).status === 400);
    ok('unpaid order untouched by rejected webhooks', (await query('SELECT status FROM orders WHERE id=$1', [o3.id])).rows[0].status === 'pending_payment');
    payFake(f3.id);
    const good = webhook(evt('checkout.session.completed', f3));
    const wr = await new Client().req('/api/stripe/webhook', { raw: good.payload, headers: { 'stripe-signature': good.sig } });
    ok('signed checkout.session.completed → 200', wr.status === 200 && wr.json.received === true);
    ok('webhook marks the order paid (no browser needed)', (await query('SELECT status, provider_payment_id FROM orders WHERE id=$1', [o3.id])).rows[0].status === 'paid');
    const wr2 = await new Client().req('/api/stripe/webhook', { raw: good.payload, headers: { 'stripe-signature': good.sig } });
    ok('duplicate delivery is harmless', wr2.status === 200 && (await query("SELECT count(*)::int n FROM email_outbox WHERE kind='order_receipt' AND subject LIKE $1", [`%${o3.order_no}%`])).rows[0].n === 1);

    const e = new Client(); await e.login(`buyer3-${sid}@stripetest.local`);
    await e.req('/api/cart/add', { json: { id: C.id, qty: 2 } }); const sC = await stockOf(C.id);
    const c4 = await e.req('/api/checkout', { json: SHIP });
    const o4 = (await query('SELECT * FROM orders WHERE order_no=$1', [c4.json.orderNo])).rows[0]; const f4 = sessions.get(o4.provider_order_id);
    const ex = webhook(evt('checkout.session.expired', { ...f4, status: 'expired' }));
    await new Client().req('/api/stripe/webhook', { raw: ex.payload, headers: { 'stripe-signature': ex.sig } });
    ok('checkout.session.expired cancels the order and releases stock', (await query('SELECT status FROM orders WHERE id=$1', [o4.id])).rows[0].status === 'cancelled' && (await stockOf(C.id)) === sC, `stock ${await stockOf(C.id)} vs ${sC}`);

    // ---------------------------------------------------------------- admin cancel → refund + restock
    console.log('\nAdmin dashboard');
    const adm = new Client(); await adm.login('admin@stripetest.local');
    for (const tab of ['reports', 'products', 'orders', 'users', 'emails']) { const r = await adm.req('/api/admin/' + tab); ok(`admin data "${tab}" served`, r.status === 200); }
    const rep = (await adm.req('/api/admin/reports')).json;
    ok('reports: 30-day series (default), counters present', rep.days === 30 && rep.daily.length === 30 && typeof rep.todo.to_pack === 'number' && typeof rep.cur.aov === 'number');
    ok('reports: ?days=7 gives a 7-day series', (await adm.req('/api/admin/reports?days=7')).json.daily.length === 7);
    const ordersTab = (await adm.req('/api/admin/orders')).text;
    ok('orders data shows ship-to and the Stripe payment intent', /Guwahati/.test(ordersTab) && /pi_test_/.test(ordersTab));
    ok('price outside ₹1–₹1,000,000 is rejected (not silently clamped)', (await adm.req(`/api/admin/products/${D.id}`, { json: { price_inr: '0' } })).status === 400 && (await adm.req(`/api/admin/products/${D.id}`, { json: { price_inr: '1000001' } })).status === 400);
    ok('non-numeric stock is rejected', (await adm.req(`/api/admin/products/${D.id}`, { json: { stock: '' } })).status === 400);
    ok('valid price saves', (await adm.req(`/api/admin/products/${D.id}`, { json: { price_inr: 250 } })).status === 200);
    ok('non-admin cannot use admin API', (await u.req(`/api/admin/orders/${ord.id}/status`, { json: { status: 'shipped' } })).status === 403);
    const sA = await stockOf(A.id);
    const cancel = await adm.req(`/api/admin/orders/${ord.id}/status`, { json: { status: 'cancelled' } });
    ok('cancelling a paid Stripe order refunds the payment intent', cancel.status === 200 && cancel.json.refunded === true && refunds.includes(paid.provider_payment_id), refunds.join(','));
    ok('…and returns the stock', (await stockOf(A.id)) === sA + 2);
    const reopen = await adm.req(`/api/admin/orders/${ord.id}/status`, { json: { status: 'shipped' } });
    ok('a cancelled order cannot be reopened', reopen.status === 409);
    const ship3 = await adm.req(`/api/admin/orders/${o3.id}/status`, { json: { status: 'shipped' } });
    ok('shipping a paid order works', ship3.status === 200);

    // ---------------------------------------------------------------- failure handling
    console.log('\nFailure handling');
    const g = new Client(); await g.login(`buyer4-${sid}@stripetest.local`);
    await g.req('/api/cart/add', { json: { id: D.id, qty: 1 } }); const sD = await stockOf(D.id);
    fake.close(); await sleep(200); fake.closeAllConnections && fake.closeAllConnections();
    const down = await g.req('/api/checkout', { json: SHIP });
    ok('Stripe outage → friendly 502, no order left holding stock', down.status === 502 && (await stockOf(D.id)) === sD && (await query("SELECT count(*)::int n FROM orders o JOIN users u ON u.id=o.user_id WHERE u.email=$1 AND o.status='pending_payment'", [`buyer4-${sid}@stripetest.local`])).rows[0].n === 0, `${down.status} ${down.json && down.json.error}`);
  } catch (err) { fail++; console.log('  ✗ test crashed:', err.stack); }

  child.kill('SIGTERM'); await sleep(300); await pool.end();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
