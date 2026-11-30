'use strict';
// Razorpay REST API v1 client + HMAC-SHA256 verification. Uses Node built-in fetch (no extra dependency).
const crypto = require('crypto');
const cfg = require('../config/env');

function authHeader() {
  return 'Basic ' + Buffer.from(`${cfg.razorpay.keyId}:${cfg.razorpay.keySecret}`).toString('base64');
}

async function request(method, path, body) {
  if (!cfg.razorpayConfigured) throw new Error('Razorpay is not configured');
  const r = await fetch(cfg.razorpay.apiBase + path, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: authHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const desc = (j && j.error && (j.error.description || j.error.reason)) || j.message || `Razorpay HTTP ${r.status}`;
    throw new Error(desc);
  }
  return j;
}

function createOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
  return request('POST', '/orders', {
    amount: amountPaise,
    currency,
    receipt: String(receipt).slice(0, 40),
    payment_capture: 1,
    notes,
  });
}

function fetchOrder(orderId) {
  return request('GET', '/orders/' + encodeURIComponent(orderId));
}

function fetchPayment(paymentId) {
  return request('GET', '/payments/' + encodeURIComponent(paymentId));
}

function refundPayment(paymentId, amountPaise) {
  return request('POST', '/payments/' + encodeURIComponent(paymentId) + '/refund', amountPaise ? { amount: amountPaise } : {});
}

function safeEq(aHex, bHex) {
  if (!aHex || !bHex) return false;
  const a = Buffer.from(String(aHex).toLowerCase(), 'utf8');
  const b = Buffer.from(String(bHex).toLowerCase(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyCheckoutSignature({ orderId, paymentId, signature }) {
  if (!cfg.razorpay.keySecret || !orderId || !paymentId || !signature) return false;
  const expected = crypto.createHmac('sha256', cfg.razorpay.keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEq(expected, signature);
}

function verifyWebhookSignature(rawBody, signature, secret = cfg.razorpay.webhookSecret) {
  if (!secret || !signature || !rawBody) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEq(expected, signature);
}

module.exports = { createOrder, fetchOrder, fetchPayment, refundPayment, verifyCheckoutSignature, verifyWebhookSignature };
