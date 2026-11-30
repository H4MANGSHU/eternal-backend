'use strict';
/**
 * npm run check:cloud — checks that the AWS pieces are reachable: RDS PostgreSQL, ElastiCache (Valkey), S3.
 * Reads .env. Exits non-zero if anything configured is down. Run it from a machine/VPC that can reach them.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const cfg = require('../src/config/env');
const { pool } = require('../src/db/pool');
const valkey = require('../src/cache/valkey');

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, r) => setTimeout(() => r(new Error(label + ' timed out after ' + ms + 'ms')), ms))]);
const results = [];
const rec = (name, ok, detail) => { results.push(ok); console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ' — ' + detail : ''}`); };

async function checkDb() {
  try {
    const t = Date.now();
    const waitMs = Math.max(15000, cfg.db.acquireTimeoutMs || 8000);
    const { rows } = await withTimeout(pool.query('SELECT current_user u, version() v'), waitMs, 'db');
    rec('RDS PostgreSQL', true, `${rows[0].u}, ${rows[0].v.split(' ').slice(0, 2).join(' ')}, ${Date.now() - t}ms${cfg.db.iamAuth ? ', IAM auth' : ''}`);
  } catch (e) { rec('RDS PostgreSQL', false, e.message); }
}

async function checkCache() {
  if (!cfg.valkey.host && !cfg.valkey.url) return console.log('- Valkey: not configured (skipped)');
  try {
    valkey.init();
    await withTimeout(Promise.resolve(valkey.ready && valkey.ready()), 8000, 'valkey connect');
    const r = await valkey.ping();
    rec('ElastiCache Valkey', r.ok, r.ok ? `${r.backend}, PONG ${r.ms}ms` : r.reason);
  } catch (e) { rec('ElastiCache Valkey', false, e.message); }
}

async function checkS3() {
  if (!cfg.s3.bucket) return console.log('- S3: S3_BUCKET not set (skipped)');
  try {
    const { S3Client, HeadBucketCommand } = require('@aws-sdk/client-s3');
    await withTimeout(new S3Client({ region: cfg.s3.region }).send(new HeadBucketCommand({ Bucket: cfg.s3.bucket })), 8000, 's3');
    rec(`S3 bucket ${cfg.s3.bucket}`, true, 'HeadBucket ok');
  } catch (e) { rec(`S3 bucket ${cfg.s3.bucket}`, false, e.name + ': ' + e.message); }
}

(async () => {
  await checkDb();
  await checkS3();
  await checkCache();
  await valkey.close().catch(() => {}); await pool.end().catch(() => {});
  process.exit(results.every(Boolean) ? 0 : 1);
})();
