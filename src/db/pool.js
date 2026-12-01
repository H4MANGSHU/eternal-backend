'use strict';
require('dns').setDefaultResultOrder('ipv4first');
const { Pool } = require('pg');
const cfg = require('../config/env');

// Cloud RDS: connect by host with TLS. With DB_IAM_AUTH=1 an IAM token is used as the password.
// FIX: the token is cached (valid 15 min, refreshed after 10) instead of being re-signed for every new
// connection, which removes a slow step from every cold connect and a common cause of "Database busy".
let tokenCache = { value: null, at: 0, pending: null };
async function iamToken(signer) {
  const fresh = tokenCache.value && Date.now() - tokenCache.at < 10 * 60 * 1000;
  if (fresh) return tokenCache.value;
  if (!tokenCache.pending) {
    tokenCache.pending = signer.getAuthToken()
      .then((t) => { tokenCache = { value: t, at: Date.now(), pending: null }; return t; })
      .catch((e) => { tokenCache.pending = null; throw e; });
  }
  return tokenCache.pending;
}

function cloudOptions() {
  if (!cfg.db.host) {
    const o = { connectionString: cfg.db.url };
    if (process.env.DB_SSL === '1' || /sslmode=(require|verify-full|verify-ca)/i.test(String(cfg.db.url || ''))) {
      o.ssl = { rejectUnauthorized: false };
    }
    return o;
  }
  const o = { host: cfg.db.host, port: cfg.db.port, database: cfg.db.name, user: cfg.db.user };
  if (cfg.db.ssl) o.ssl = { rejectUnauthorized: false };
  if (cfg.db.iamToken) {
    o.password = cfg.db.iamToken;
  } else if (cfg.db.iamAuth) {
    const { Signer } = require('@aws-sdk/rds-signer');
    const signer = new Signer({ hostname: cfg.db.host, port: cfg.db.port, username: cfg.db.user, region: cfg.db.region });
    o.password = () => iamToken(signer);
  } else {
    o.password = cfg.db.password;
  }
  return o;
}

const pool = new Pool({
  ...cloudOptions(),
  max: cfg.db.poolMax,
  min: 0,
  connectionTimeoutMillis: cfg.isVercel ? Math.min(cfg.db.acquireTimeoutMs, 10000) : cfg.db.acquireTimeoutMs,
  // FIX: keep connections warm. 30s idle eviction forced a full TLS + IAM reconnect on nearly every burst.
  idleTimeoutMillis: 10 * 60 * 1000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  statement_timeout: cfg.db.statementTimeoutMs,
  query_timeout: cfg.db.statementTimeoutMs + 2000,
  application_name: 'eternalhouse',
  allowExitOnIdle: false,
});

// Never let a dropped idle connection crash the process or poison the pool.
pool.on('error', (err) => console.error('[pg] idle client error:', err.message));
pool.on('connect', (client) => client.on('error', (err) => console.error('[pg] client error:', err.message)));

class DbBusyError extends Error {
  constructor(cause) { super('Database busy'); this.status = 503; this.cause = cause; }
}

// Pool exhausted / connect timeout / connection dropped by the server or network.
const isTransient = (e) => !!e && (
  /timeout exceeded when trying to connect|Connection terminated|connection timeout|ECONNRESET|EPIPE|ETIMEDOUT|ECONNREFUSED|server closed the connection/i.test(e.message || '')
  || ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ECONNREFUSED', '57P01', '57P02', '57P03', '08006', '08003', '08000'].includes(e.code));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Reads are retried (idempotent). Writes are only retried when we never got a connection (nothing was sent).
async function query(text, params) {
  const isRead = /^\s*(select|with)\b/i.test(text);
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await pool.query(text, params);
    } catch (e) {
      lastErr = e;
      const neverConnected = /timeout exceeded when trying to connect|Connection terminated due to connection timeout|timeout expired/i.test(e.message || '');
      if (!isTransient(e) || !(isRead || neverConnected)) break;
      if (neverConnected && attempt >= 1) break; // a 2nd full acquire timeout means the DB really is saturated/unreachable: stop waiting
      await sleep(150 * (attempt + 1) + Math.random() * 100);
    }
  }
  if (isTransient(lastErr)) throw new DbBusyError(lastErr);
  throw lastErr;
}

async function tx(fn) {
  let client;
  for (let attempt = 0; attempt < 3 && !client; attempt++) {
    try { client = await pool.connect(); } catch (e) {
      if (!isTransient(e)) throw e;
      if (attempt === 2) throw new DbBusyError(e);
      await sleep(150 * (attempt + 1));
    }
  }
  let broken = false;
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (_) { broken = true; }
    if (isTransient(e)) throw new DbBusyError(e);
    throw e;
  } finally {
    client.release(broken ? true : undefined); // destroy a broken connection instead of returning it to the pool
  }
}

// Open a few connections at boot so the first visitors don't pay the TLS/IAM handshake.
async function warm(n = 2) {
  try { await Promise.all(Array.from({ length: Math.min(n, cfg.db.poolMax) }, () => pool.query('SELECT 1'))); console.log('[pg] pool warmed'); }
  catch (e) { console.error('[pg] warm-up failed:', e.message); }
}

module.exports = { pool, query, tx, warm, DbBusyError, isTransient };
