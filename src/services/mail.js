'use strict';
/**
 * 4.0 Email Notification Service. Every message is written to email_outbox (audit trail), then sent
 * through the OAuth email provider (Gmail API using a stored refresh token) when GMAIL_REFRESH_TOKEN
 * is configured; otherwise it is marked "logged" (dev) so flows are testable without credentials.
 */
const dns = require('dns');
if (typeof dns.setDefaultResultOrder === 'function') dns.setDefaultResultOrder('ipv4first');
const cfg = require('../config/env');
const { query } = require('../db/pool');
const { welcomeHtml, orderReceiptHtml, orderStatusHtml, alertHtml, passwordOtpHtml } = require('../templates/emailTemplates');

const templates = {
  welcome: (userOrName, opts) => welcomeHtml(userOrName, opts),
  orderReceipt: (o, items, couponOrNote = null, opts) => orderReceiptHtml(o, items, couponOrNote, opts),
  orderStatus: (opts) => orderStatusHtml(opts),
  alert: (title, msg, opts) => alertHtml(title, msg, opts),
  passwordOtp: (opts) => passwordOtpHtml(opts),
};

let tokenCache = { t: 0, v: '' };
async function gmailAccessToken() {
  if (Date.now() < tokenCache.t) return tokenCache.v;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.google.clientId, client_secret: cfg.google.clientSecret,
      refresh_token: cfg.mail.refreshToken, grant_type: 'refresh_token' }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('gmail token: ' + (j.error || r.status));
  tokenCache = { v: j.access_token, t: Date.now() + (j.expires_in - 60) * 1000 };
  return tokenCache.v;
}

async function gmailSend(to, subject, html) {
  const raw = [`To: ${to}`, cfg.mail.from ? `From: ${cfg.mail.from}` : null,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', '', html].filter((x) => x !== null).join('\r\n');
  const r = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST', headers: { authorization: 'Bearer ' + (await gmailAccessToken()), 'content-type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(raw).toString('base64url') }),
  });
  if (!r.ok) throw new Error('gmail send ' + r.status);
}

// Brevo transactional API (api-key auth). Sender must be a verified sender/domain in the Brevo account.
function parseFrom(s) {
  const m = String(s || '').match(/^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/);
  return m ? { name: (m[1] || '').trim() || 'EternalHouse', email: m[2].trim() } : { name: 'EternalHouse', email: String(s || '').trim() };
}
async function brevoSend(to, subject, html) {
  const r = await fetch(cfg.mail.brevoBase + '/v3/smtp/email', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'api-key': cfg.mail.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: parseFrom(cfg.mail.from), to: [{ email: to }], subject, htmlContent: html }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`brevo ${r.status}: ${j.message || j.code || ''}`);
  return j.messageId;
}

// Brevo SMTP relay (login = the SMTP login shown in Brevo, password = the xsmtpsib- SMTP key).
let smtpTx = null;
function makeTransport() {
  return require('nodemailer').createTransport({
    host: cfg.mail.smtp.host,
    port: cfg.mail.smtp.port,
    secure: cfg.mail.smtp.port === 465,
    auth: { user: cfg.mail.smtp.user, pass: cfg.mail.smtp.pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}
async function smtpSend(to, subject, html) {
  const fromAddr = cfg.mail.from || 'EternalHouse <eternalhouse66@gmail.com>';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!smtpTx) smtpTx = makeTransport();
      const info = await smtpTx.sendMail({ from: fromAddr, to, subject, html });
      return info.messageId;
    } catch (e) {
      const transient = /timeout|greeting|ECONNRESET|ETIMEDOUT|EPIPE|socket close/i.test(String(e && e.message));
      if (transient && attempt === 0) {
        try { smtpTx.close(); } catch (_) {}
        smtpTx = null;
        continue;
      }
      throw e;
    }
  }
}

async function verifySmtp() {
  if (!(cfg.mail.smtp.user && cfg.mail.smtp.pass && cfg.mail.from)) {
    return { configured: false, ok: false, error: 'SMTP credentials or EMAIL_FROM not configured' };
  }
  try {
    if (!smtpTx) smtpTx = makeTransport();
    await smtpTx.verify();
    return { configured: true, ok: true };
  } catch (e) {
    try { if (smtpTx) smtpTx.close(); } catch (_) {}
    smtpTx = null;
    return { configured: true, ok: false, error: String(e.message || 'SMTP verification failed') };
  }
}

async function deliver(id, to, subject, html) {
  try {
    const isSyntheticLocal = /(@(stripetest|eternalhouse|admin\.eternalhouse)\.local|\.test|\.example)$/i.test(String(to || '').trim());
    if (!isSyntheticLocal && cfg.mail.smtp.user && cfg.mail.smtp.pass && cfg.mail.from) {
      const mid = await smtpSend(to, subject, html);
      await query("UPDATE email_outbox SET status='sent', sent_at=now(), error=$2 WHERE id=$1", [id, mid ? 'smtp:' + String(mid).slice(0, 120) : null]);
      return { ok: true, status: 'sent', messageId: mid || null };
    } else if (!isSyntheticLocal && cfg.mail.brevoKey && cfg.mail.from) {
      const mid = await brevoSend(to, subject, html);
      await query("UPDATE email_outbox SET status='sent', sent_at=now(), error=$2 WHERE id=$1", [id, mid ? 'brevo:' + mid : null]);
      return { ok: true, status: 'sent', messageId: mid || null };
    } else if (!isSyntheticLocal && cfg.mail.refreshToken && cfg.googleConfigured) {
      await gmailSend(to, subject, html);
      await query("UPDATE email_outbox SET status='sent', sent_at=now() WHERE id=$1", [id]);
      return { ok: true, status: 'sent', messageId: null };
    } else {
      await query("UPDATE email_outbox SET status='logged', sent_at=now() WHERE id=$1", [id]);
      return { ok: true, status: 'logged', messageId: null };
    }
  } catch (e) {
    console.error('[mail] delivery failed:', id, to, e.message);
    await query("UPDATE email_outbox SET status='failed', error=$2 WHERE id=$1", [id, String(e.message).slice(0, 300)]).catch(() => {});
    return { ok: false, status: 'failed', error: String(e.message || 'Delivery failed') };
  }
}

async function sendNow(to, subject, html, kind) {
  const ins = await query('INSERT INTO email_outbox (to_email, subject, body, kind) VALUES ($1,$2,$3,$4) RETURNING id', [to, subject, html, kind]);
  const id = ins.rows[0].id;
  const res = await deliver(id, to, subject, html);
  return { id, ...res };
}

// Fire-and-forget: never delays or fails a customer request.
function queue(to, subject, html, kind) {
  query('INSERT INTO email_outbox (to_email, subject, body, kind) VALUES ($1,$2,$3,$4) RETURNING id', [to, subject, html, kind])
    .then((r) => deliver(r.rows[0].id, to, subject, html))
    .catch((e) => console.error('[mail] queue failed:', e.message));
}

module.exports = { queue, sendNow, templates, brevoSend, smtpSend, verifySmtp };
