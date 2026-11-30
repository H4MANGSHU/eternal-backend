'use strict';
/**
 * npm run check:db — focused database connection test (RDS / Aurora PostgreSQL, or any Postgres).
 *
 *   • Reads .env (DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_IAM_AUTH, AWS_* …) or DATABASE_URL.
 *   • Auth modes, first match wins:
 *       DB_IAM_TOKEN=<pre-signed token>   a token you generated yourself (valid 15 min), e.g.
 *                                         DB_IAM_TOKEN="$(aws rds generate-db-auth-token --hostname $DB_HOST --port 5432 --region eu-north-1 --username postgres)" npm run check:db
 *       DB_IAM_AUTH=1                     the app signs a fresh token with your AWS credentials (rds-db:connect)
 *       DB_PASSWORD / DATABASE_URL        normal password auth
 *   • Never prints the token or password. Exit code 0 = connected, 1 = failed (with a hint for the common causes).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const cfg = require('../src/config/env');
const { pool } = require('../src/db/pool');

const mode = cfg.db.url && !cfg.db.host ? 'DATABASE_URL' : cfg.db.iamToken ? 'IAM token (pre-generated)' : cfg.db.iamAuth ? 'IAM token (signed by the SDK)' : 'password';
const target = cfg.db.host ? `${cfg.db.host}:${cfg.db.port}/${cfg.db.name} as ${cfg.db.user}` : cfg.db.url.replace(/\/\/[^@]*@/, '//***@');
console.log(`Target : ${target}`);
console.log(`Auth   : ${mode}${cfg.db.host ? ` | TLS ${cfg.db.ssl ? 'on' : 'off'} | region ${cfg.db.region}` : ''}`);

const hint = (e) => {
  const m = `${e.code || ''} ${e.message}`;
  if (/ETIMEDOUT|timeout/i.test(m)) return 'Network timeout: the cluster is not reachable from here. Check it is "Publicly accessible", the security group allows inbound 5432 from this IP, and the subnet has an internet gateway route.';
  if (/ENOTFOUND/.test(m)) return 'DNS lookup failed: check DB_HOST (use the cluster/writer endpoint).';
  if (/ECONNREFUSED/.test(m)) return 'Connection refused: wrong port, or the instance is not accepting connections.';
  if (/PAM authentication failed|password authentication failed/i.test(m)) return 'Auth failed: the IAM token is expired (15 min) or for a different user/host/region, or the DB user lacks "GRANT rds_iam TO <user>" / the IAM policy lacks rds-db:connect.';
  if (/no pg_hba.conf entry|SSL/i.test(m)) return 'TLS is required by RDS — keep DB_SSL on (default).';
  if (/credentials|Could not load credentials/i.test(m)) return 'AWS credentials not found: set AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY (and AWS_SESSION_TOKEN for temporary keys) or use DB_IAM_TOKEN.';
  return '';
};

(async () => {
  const t = Date.now();
  try {
    const timer = new Promise((_, r) => setTimeout(() => r(new Error('connect timed out after 15000ms')), 15000));
    const { rows } = await Promise.race([pool.query(
      `SELECT current_user AS usr, current_database() AS db, version() AS v, inet_server_addr()::text AS addr,
              (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl,
              (SELECT count(*)::int FROM information_schema.tables WHERE table_schema='public') AS tables`), timer]);
    const r = rows[0];
    console.log(`✓ Connected in ${Date.now() - t}ms — user ${r.usr}, db ${r.db}, ${r.v.split(' ').slice(0, 2).join(' ')}, TLS ${r.ssl ? 'yes' : 'no'}, ${r.tables} public tables`);
    if (!r.tables) console.log('  (no tables yet — run: psql … -f db/schema.sql && npm run seed)');
    await pool.end(); process.exit(0);
  } catch (e) {
    console.log(`✗ Connection failed — ${e.code ? e.code + ': ' : ''}${e.message}`);
    const h = hint(e); if (h) console.log('  → ' + h);
    await pool.end().catch(() => {}); process.exit(1);
  }
})();
