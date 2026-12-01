'use strict';
const cfg = require('../config/env');
const { query } = require('../db/pool');

// Cache stores exactly 3 fields per product: name, price, stock. TTL 1h. Never blocks if Valkey is down.
// L1 memory fallback (15s TTL) ensures sub-ms summary reads when Valkey is across VPC/unreachable.
// Before any cached entry is evicted on TTL expiry, pending cached deltas flush to Postgres first.
let be = null;          // backend adapter
let healthy = false;
let lastFail = 0;       // when the cache last failed; probed again after 60s
const l1 = new Map();   // id -> { v, exp, dirtyViews }
const L1_TTL_MS = 15000;
const pendingFlush = new Map(); // id -> { likesDelta }

async function flushPendingToDb(entries) {
  if (!entries.length) return;
  const ids = entries.map(([id]) => id);
  const deltas = entries.map(([, d]) => d);
  await query(
    `UPDATE products p
        SET likes = p.likes + d.delta, updated_at = now()
       FROM unnest($1::int[], $2::int[]) AS d(id, delta)
      WHERE p.id = d.id AND d.delta > 0`,
    [ids, deltas]
  ).catch((e) => console.error('[cache/valkey] pre-evict flush error:', e.message));
}

function noteView(id) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid < 1) return;
  pendingFlush.set(pid, (pendingFlush.get(pid) || 0) + 1);
}

async function evictExpiredL1() {
  const now = Date.now();
  const expiredIds = [];
  for (const [id, entry] of l1.entries()) {
    if (entry.exp <= now) expiredIds.push(id);
  }
  if (!expiredIds.length && !pendingFlush.size) return;
  const toFlush = [];
  for (const id of (expiredIds.length ? expiredIds : [...pendingFlush.keys()])) {
    const delta = pendingFlush.get(id) || 0;
    if (delta > 0) {
      toFlush.push([id, delta]);
      pendingFlush.delete(id);
    }
  }
  // Persist cached changes to PostgreSQL BEFORE evicting expired cache entries
  if (toFlush.length) await flushPendingToDb(toFlush);
  for (const id of expiredIds) l1.delete(id);
}

setInterval(() => { evictExpiredL1().catch(() => {}); }, L1_TTL_MS).unref();

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('cache timeout')), ms))]);

function glideBackend() {
  const { GlideClusterClient } = require('@valkey/valkey-glide');
  let client = null;
  const ready = GlideClusterClient.createClient({
    addresses: [{ host: cfg.valkey.host, port: cfg.valkey.port }],
    useTLS: cfg.valkey.tls,
    requestTimeout: 300,
  }).then((c) => { client = c; healthy = true; return c; });
  ready.catch(() => { healthy = false; lastFail = Date.now(); });
  const call = async (fn) => {
    if (!client) throw new Error('valkey not connected');
    try { const r = await fn(client); healthy = true; return r; }
    catch (e) { healthy = false; lastFail = Date.now(); throw e; }
  };
  return {
    kind: 'glide',
    async getMany(keys) {
      return Promise.all(keys.map((k) => call((c) => c.hgetall(k)).then((arr) => {
        if (!arr || !arr.length) return null;
        const h = {}; arr.forEach((e) => { h[String(e.field)] = String(e.value); });
        return h;
      }, () => null)));
    },
    async setMany(entries, ttl) {
      await Promise.all(entries.map(([k, v]) => call(async (c) => {
        await c.hset(k, Object.fromEntries(Object.entries(v).map(([f, x]) => [f, String(x)])));
        await c.expire(k, ttl);
      })));
    },
    async del(keys) { await call((c) => c.del(keys)); },
    async ping() { return call((c) => c.ping()); },
    async close() { if (client) client.close(); },
    ready,
    raw: () => client,
  };
}

function ioredisBackend() {
  const Redis = require('ioredis');
  const client = new Redis(cfg.valkey.url, {
    lazyConnect: true,
    connectTimeout: cfg.valkey.connectTimeoutMs,
    commandTimeout: 300,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (n) => Math.min(n * 500, 5000),
  });
  client.on('ready', () => { healthy = true; });
  ['end', 'close', 'error'].forEach((e) => client.on(e, () => { healthy = false; lastFail = Date.now(); }));
  const ready = client.connect().catch(() => { healthy = false; lastFail = Date.now(); });
  return {
    kind: 'ioredis',
    async getMany(keys) {
      const pipe = client.pipeline();
      keys.forEach((k) => pipe.hgetall(k));
      const res = await pipe.exec();
      return res.map(([err, h]) => (!err && h && h.name !== undefined ? h : null));
    },
    async setMany(entries, ttl) {
      const pipe = client.pipeline();
      entries.forEach(([k, v]) => { pipe.hset(k, v); pipe.expire(k, ttl); });
      await pipe.exec();
    },
    async del(keys) { await client.del(keys); },
    async ping() { return client.ping(); },
    async close() { try { await client.quit(); } catch (_) { client.disconnect(); } },
    ready,
    raw: () => client,
  };
}

function init() {
  if (be) return;
  try {
    if (cfg.valkey.host && (!cfg.isVercel || process.env.VALKEY_ON_VERCEL === '1')) be = glideBackend();
    else if (cfg.valkey.url) be = ioredisBackend();
  } catch (e) {
    console.warn('[valkey] disabled cleanly:', e.message);
    be = null;
    healthy = false;
  }
}

const key = (id) => `rs:prod:${id}`;
const usable = () => !!be && (healthy || Date.now() - lastFail > 60000);

async function getSummaries(ids) {
  const out = new Map();
  if (!ids.length) return out;
  const now = Date.now();
  let missing = [];
  for (const id of ids) {
    const h = l1.get(id);
    if (h && h.exp > now) out.set(id, h.v);
    else {
      if (h) {
        const delta = pendingFlush.get(id) || 0;
        if (delta > 0) {
          pendingFlush.delete(id);
          await flushPendingToDb([[id, delta]]);
        }
        l1.delete(id); // flush to DB completed before eviction
      }
      missing.push(id);
    }
  }
  if (!missing.length) return out;

  if (usable()) {
    try {
      const res = await withTimeout(be.getMany(missing.map(key)), 400);
      const still = [];
      res.forEach((h, i) => {
        const id = missing[i];
        if (h && h.name !== undefined) {
          const v = { name: h.name, price: Number(h.price), stock: Number(h.stock) };
          out.set(id, v);
          l1.set(id, { v, exp: now + L1_TTL_MS });
        } else still.push(id);
      });
      missing = still;
    } catch (_) { healthy = false; lastFail = Date.now(); }
  }
  if (missing.length) {
    const { rows } = await query(
      'SELECT id, name, price_inr AS price, stock FROM products WHERE id = ANY($1::int[]) AND active', [missing]);
    const entries = [];
    if (l1.size > 5000) l1.clear();
    rows.forEach((r) => {
      const v = { name: r.name, price: r.price, stock: r.stock };
      out.set(r.id, v);
      l1.set(r.id, { v, exp: Date.now() + L1_TTL_MS });
      entries.push([key(r.id), v]);
    });
    if (usable() && entries.length) withTimeout(be.setMany(entries, cfg.valkey.ttlSeconds), 400).catch(() => {});
  }
  return out;
}

async function evict(ids) {
  if (!ids || !ids.length) return;
  const toFlush = [];
  ids.forEach((id) => {
    const d = pendingFlush.get(id) || 0;
    if (d > 0) { toFlush.push([id, d]); pendingFlush.delete(id); }
  });
  if (toFlush.length) await flushPendingToDb(toFlush);
  ids.forEach((id) => l1.delete(id));
  if (!usable()) return;
  try { await withTimeout(be.del(ids.map(key)), 400); } catch (_) { /* degrade silently */ }
}

async function flushAll() {
  const entries = [...pendingFlush.entries()].filter(([, d]) => d > 0);
  pendingFlush.clear();
  if (entries.length) await flushPendingToDb(entries);
}

async function ping() {
  if (!be) return { ok: false, reason: 'not configured' };
  try {
    const t = Date.now();
    const r = await withTimeout(be.ping(), 1500);
    return { ok: String(r).toUpperCase() === 'PONG', ms: Date.now() - t, backend: be.kind };
  } catch (e) { return { ok: false, reason: e.message }; }
}

async function close() { await flushAll().catch(() => {}); if (be) { try { await be.close(); } catch (_) { /* ignore */ } } }

module.exports = { init, getSummaries, evict, noteView, flushAll, ping, close, key, isHealthy: () => healthy, raw: () => be && be.raw(), ready: () => be && be.ready };
