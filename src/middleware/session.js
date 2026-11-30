'use strict';
const session = require('express-session');
const { query } = require('../db/pool');
const cfg = require('../config/env');

// D1 session persistence in PostgreSQL with an L1 in-memory read cache so returning requests don't pay a WAN RTT.
// TTL (2 min) is preserved; touched/dirty cached sessions flush to PostgreSQL BEFORE eviction when TTL hits.
const touched = new Map();
const sessCache = new Map();
const SESS_TTL_MS = 2 * 60 * 1000;

function cacheSet(sid, sess, { dirty = false } = {}) {
  if (sessCache.size > 10000) sessCache.clear();
  sessCache.set(sid, { json: JSON.stringify(sess), exp: Date.now() + SESS_TTL_MS, dirty });
}

async function flushAndEvictSession(sid, hit) {
  if (hit && hit.dirty) {
    try {
      const s = JSON.parse(hit.json);
      const exp = s.cookie && s.cookie.expires ? new Date(s.cookie.expires) : new Date(Date.now() + 864e5);
      await query(
        `INSERT INTO sessions (sid, sess, expire) VALUES ($1,$2,$3)
         ON CONFLICT (sid) DO UPDATE SET sess=EXCLUDED.sess, expire=EXCLUDED.expire`,
        [sid, s, exp]
      );
    } catch (_) { /* ignore transient flush err */ }
  }
  sessCache.delete(sid);
}

class PgStore extends session.Store {
  get(sid, cb) {
    const hit = sessCache.get(sid);
    if (hit && hit.exp > Date.now()) {
      try {
        const s = JSON.parse(hit.json);
        const exp = s.cookie && s.cookie.expires ? new Date(s.cookie.expires).getTime() : Infinity;
        if (exp > Date.now()) return cb(null, s);
        flushAndEvictSession(sid, hit).finally(() => cb(null, null));
        return;
      } catch (_) { sessCache.delete(sid); }
    } else if (hit) {
      // TTL expired: persist dirty cached session to DB BEFORE evicting it from cache, then load fresh row
      flushAndEvictSession(sid, hit).then(() =>
        query('SELECT sess FROM sessions WHERE sid=$1 AND expire > now()', [sid])
      ).then((r) => {
        const s = r.rows[0] ? r.rows[0].sess : null;
        if (s) cacheSet(sid, s);
        cb(null, s);
      }).catch(cb);
      return;
    }
    query('SELECT sess FROM sessions WHERE sid=$1 AND expire > now()', [sid])
      .then((r) => {
        const s = r.rows[0] ? r.rows[0].sess : null;
        if (s) cacheSet(sid, s);
        cb(null, s);
      }).catch(cb);
  }
  set(sid, sess, cb) {
    cacheSet(sid, sess, { dirty: false });
    const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires) : new Date(Date.now() + 864e5);
    query(`INSERT INTO sessions (sid, sess, expire) VALUES ($1,$2,$3)
           ON CONFLICT (sid) DO UPDATE SET sess=EXCLUDED.sess, expire=EXCLUDED.expire`, [sid, sess, exp])
      .then(() => cb && cb(null)).catch((e) => cb && cb(e));
  }
  touch(sid, sess, cb) {
    // Keep fast zero-RTT L1 hit while marking dirty so expiry sweep syncs latest session to Postgres BEFORE eviction
    cacheSet(sid, sess, { dirty: true });
    const last = touched.get(sid) || 0;
    if (Date.now() - last < 30 * 60 * 1000) return cb && cb(null);
    touched.set(sid, Date.now());
    if (touched.size > 20000) touched.clear();
    const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires) : new Date(Date.now() + 864e5);
    query('UPDATE sessions SET expire=$2 WHERE sid=$1', [sid, exp]).then(() => cb && cb(null)).catch(() => cb && cb(null));
  }
  destroy(sid, cb) {
    touched.delete(sid);
    sessCache.delete(sid);
    query('DELETE FROM sessions WHERE sid=$1', [sid]).then(() => cb && cb(null)).catch((e) => cb && cb(e));
  }
}

const store = new PgStore();

async function flushExpiredSessions() {
  const now = Date.now();
  for (const [sid, hit] of [...sessCache.entries()]) {
    if (hit.exp <= now) await flushAndEvictSession(sid, hit);
  }
}
async function flushAllSessions() {
  for (const [sid, hit] of [...sessCache.entries()]) {
    if (hit.dirty) await flushAndEvictSession(sid, hit);
  }
}
setInterval(() => { flushExpiredSessions().catch(() => {}); }, 30 * 1000).unref();

const sessionMw = session({
  name: 'rs.sid',
  secret: cfg.sessionSecret,
  store,
  resave: false,
  saveUninitialized: false,
  rolling: false,
  cookie: { httpOnly: true, sameSite: cfg.cookie.sameSite, secure: cfg.isProd || cfg.cookie.sameSite === 'none', maxAge: 7 * 864e5,
    ...(cfg.cookie.domain ? { domain: cfg.cookie.domain } : {}) },
});

setInterval(() => query('DELETE FROM sessions WHERE expire < now()').catch(() => {}), 15 * 60 * 1000).unref();

module.exports = { sessionMw, store, flushAllSessions };
