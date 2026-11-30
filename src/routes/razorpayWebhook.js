'use strict';
// POST /api/razorpay/webhook — mounted before express.json() & CSRF so the raw body HMAC can be verified.
const cfg = require('../config/env');
const rzpSvc = require('../services/razorpay');
const orders = require('../services/orders');
const { query } = require('../db/pool');

module.exports = async function razorpayWebhook(req, res) {
  if (!cfg.razorpayConfigured || !cfg.razorpay.webhookSecret) {
    return res.status(503).json({ error: 'Webhook not configured' });
  }
  const sig = req.headers['x-razorpay-signature'] || '';
  if (!rzpSvc.verifyWebhookSignature(req.body, sig)) {
    return res.status(400).json({ error: 'Invalid signature' });
  }
  try {
    const evt = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body || '{}'));
    const pay = evt.payload && evt.payload.payment && evt.payload.payment.entity;
    const ord = evt.payload && evt.payload.order && evt.payload.order.entity;
    if ((evt.event === 'payment.captured' || evt.event === 'order.paid') && pay) {
      const rzpOrderId = pay.order_id || (ord && ord.id);
      if (rzpOrderId) await orders.paidFromRazorpayWebhook(rzpOrderId, pay);
    } else if (evt.event === 'payment.failed' && pay && pay.order_id) {
      const { rows } = await query('SELECT id FROM orders WHERE provider_order_id=$1 AND payment_provider=$2', [pay.order_id, 'razorpay']);
      if (rows[0]) await orders.cancelOrder(rows[0].id);
    }
    res.json({ received: true });
  } catch (e) {
    console.error('[razorpay] webhook handling failed:', e.message);
    res.status(500).json({ error: 'Webhook handler failed' });
  }
};
