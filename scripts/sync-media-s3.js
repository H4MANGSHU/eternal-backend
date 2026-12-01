'use strict';
require('dns').setDefaultResultOrder('ipv4first');
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { S3Client, ListObjectsV2Command, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const bucket = (process.env.S3_BUCKET || '').trim();
const region = (process.env.S3_REGION || process.env.AWS_REGION || 'eu-north-1').trim();
const root = path.join(__dirname, '..', 'data', 'real-media');
const primaryOnly = process.argv.includes('--primary-only');
const concurrency = parseInt(process.argv.find((a) => a.startsWith('--concurrency='))?.split('=')[1] || '6', 10);

if (!bucket) { console.error('Missing S3_BUCKET'); process.exit(1); }

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const s3 = new S3Client({ region, maxAttempts: 5 });
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: 'health-check-probe.txt' })).catch(() => {});

  const existing = new Set();
  let token;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'media/r/', ContinuationToken: token }));
    (r.Contents || []).forEach((o) => existing.add(o.Key));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);

  const tasks = [];
  for (const dir of fs.readdirSync(root)) {
    const fullDir = path.join(root, dir);
    if (!fs.statSync(fullDir).isDirectory()) continue;
    for (const file of fs.readdirSync(fullDir)) {
      if (primaryOnly && !/^1\./i.test(file)) continue;
      const ext = path.extname(file).toLowerCase();
      if (!MIME[ext]) continue;
      const key = `media/r/${dir}/${file}`;
      if (!existing.has(key)) tasks.push({ key, filePath: path.join(fullDir, file), mime: MIME[ext] });
    }
  }

  console.log(`S3 bucket=${bucket} existing=${existing.size} toUpload=${tasks.length} concurrency=${concurrency} primaryOnly=${primaryOnly}`);
  let idx = 0, done = 0, fail = 0;
  const t0 = Date.now();
  async function uploadWithRetry(item) {
    const body = fs.readFileSync(item.filePath);
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket,
          Key: item.key,
          Body: body,
          ContentType: item.mime,
          CacheControl: 'public, max-age=31536000, immutable',
        }));
        return;
      } catch (e) {
        if (attempt === 4) throw e;
        await sleep(300 * attempt);
      }
    }
  }
  async function worker() {
    while (idx < tasks.length) {
      const item = tasks[idx++];
      try {
        await uploadWithRetry(item);
        done++;
        if (done % 50 === 0 || done === tasks.length) {
          console.log(`  uploaded ${done}/${tasks.length} (${Math.round((Date.now() - t0) / 1000)}s)`);
        }
      } catch (e) {
        fail++;
        console.error('  upload failed:', item.key, e.message);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, tasks.length)) }, worker));
  console.log(`Done: uploaded=${done} failed=${fail} elapsed=${Math.round((Date.now() - t0) / 1000)}s`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
