'use strict';
// Thin, lazily-created Stripe client. The secret key only ever lives in the environment (STRIPE_SECRET_KEY).
const Stripe = require('stripe');
const cfg = require('../config/env');

let client = null;
function get() {
  if (!cfg.stripeConfigured) return null;
  if (!client) {
    const opts = { maxNetworkRetries: 2, timeout: 15000, appInfo: { name: 'EternalHouse', version: '1.0.0' } };
    if (cfg.stripe.apiBase) { // tests only: talk to a local fake Stripe instead of api.stripe.com
      const u = new URL(cfg.stripe.apiBase);
      Object.assign(opts, { protocol: u.protocol.replace(':', ''), host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) });
    }
    client = new Stripe(cfg.stripe.secretKey, opts);
  }
  return client;
}

module.exports = { get };
