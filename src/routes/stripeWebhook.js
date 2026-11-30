'use strict';
// POST /api/stripe/webhook — mounted in server.js BEFORE the JSON body parser and CSRF check (Stripe signs the raw body).
const cfg = require('../config/env');
const stripeSvc = require('../services/stripe');
const orders = require('../services/orders');
const { query } = require('../db/pool');

module.exports = async function stripeWebhook(req, res) {
  const stripe = stripeSvc.get();
  if (!stripe || !cfg.stripe.webhookSecret) return res.status(503).json({ error: 'Webhook not configured' });
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'] || '', cfg.stripe.webhookSecret);
  } catch (e) {
    return res.status(400).json({ error: 'Invalid signature' });
  }
  try {
    const s = event.data.object;
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      if (s.payment_status === 'paid') await orders.paidFromWebhook(s);
    } else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
      const { rows } = await query('SELECT id FROM orders WHERE provider_order_id=$1', [s.id]);
      if (rows[0]) await orders.cancelOrder(rows[0].id);
    }
    res.json({ received: true });
  } catch (e) {
    console.error('[stripe] webhook handling failed:', e.message);
    res.status(500).json({ error: 'Webhook handler failed' }); // Stripe will retry
  }
};
