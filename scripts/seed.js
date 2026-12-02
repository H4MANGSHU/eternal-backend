'use strict';
// Fast batched seeder for data/catalog.csv (idempotent; preserves existing lookbook & order history).
// Up to 4 images per product (/media/p/:id/1..4.svg or real files in MEDIA_DIR/<RECORD_ID>/).
const fs = require('fs');
const path = require('path');
const { makeMapper } = require('./pricing');
const { pool, query, tx } = require('../src/db/pool');

function parseCsv(text) {
  const rows = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i].trim()])));
}

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 72) || 'item';

function inferGender(r) {
  const txt = `${r.product_name || ''} ${r.description || ''} ${r.size_variant || ''}`.toLowerCase();
  if (/\bwomen'?s?\b|\bfor her\b|dress|heels|blouse/.test(txt) && !/\bmen'?s?\b/.test(txt)) return 'Women';
  if (/\bmen'?s?\b|\bfor him\b/.test(txt) && !/\bwomen'?s?\b/.test(txt)) return 'Men';
  return 'Unisex';
}

const crypto = require('crypto');
const realItemKey = (brand, baseName, color) =>
  crypto.createHash('md5').update(`${String(brand || '').trim().toLowerCase()}|${String(baseName || '').trim().toLowerCase()}|${String(color || '').trim().toLowerCase()}`).digest('hex').slice(0, 12);

function mediaFor(recordId, brand, cleanName, color) {
  const realRoot = path.join(__dirname, '..', 'data', 'real-media');
  if (brand && cleanName) {
    const rk = realItemKey(brand, cleanName, color);
    const rdir = path.join(realRoot, rk);
    if (fs.existsSync(rdir)) {
      const jpgs = [1, 2, 3, 4].filter((k) => {
        const fp = path.join(rdir, `${k}.jpg`);
        return fs.existsSync(fp) && fs.statSync(fp).size > 2000;
      });
      if (jpgs.length) {
        return { images: jpgs.map((k) => `/media/r/${rk}/${k}.jpg`), videos: [] };
      }
    }
  }
  const root = require('../src/config/paths').media;
  const dir = root && path.join(root, recordId);
  if (!dir || !fs.existsSync(dir)) return { images: [], videos: [] };
  const files = fs.readdirSync(dir).sort();
  return {
    images: files.filter((f) => /\.(jpe?g|png|webp|avif)$/i.test(f)).slice(0, 4).map((f) => `/media-files/${recordId}/${f}`),
    videos: files.filter((f) => /\.(mp4|webm)$/i.test(f)).slice(0, 1).map((f) => `/media-files/${recordId}/${f}`),
  };
}

async function main() {
  const t0 = Date.now();
  await query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  const data = parseCsv(fs.readFileSync(path.join(__dirname, '..', 'data', 'catalog.csv'), 'utf8'));
  const isNewCsv = data.length > 0 && 'product_name' in data[0];

  if (!isNewCsv) {
    console.log('Legacy CSV format detected; running lookbook + products upsert...');
  }

  const productRows = data.filter((r) => isNewCsv || !String(r.record_id || '').startsWith('F'));
  const lookRows = isNewCsv ? [] : data.filter((r) => String(r.record_id || '').startsWith('F'));
  const priceOf = makeMapper(productRows.map((r) => Number(r.price_usd)).filter(Number.isFinite));

  const slugs = new Set();
  const recIds = [];
  const prepared = [];

  for (let idx = 0; idx < productRows.length; idx++) {
    const r = productRows[idx];
    const usd = Number(r.price_usd);
    if (!Number.isFinite(usd)) continue;
    const rid = isNewCsv ? `CSV-${r.id}` : r.record_id;
    const n = parseInt(isNewCsv ? r.id : String(r.record_id).slice(1), 10) || idx + 1;
    const rawName = isNewCsv ? r.product_name : r.item;
    const cleanName = String(rawName || '').split('—')[0].trim().slice(0, 120) || String(rawName).slice(0, 120);
    let slug = slugify(`${r.brand} ${cleanName}`);
    if (slugs.has(slug)) slug += '-' + rid.toLowerCase();
    slugs.add(slug);
    recIds.push(rid);

    const rating = isNewCsv ? Math.min(5, Math.max(1, Number(r.rating) || 4.8)) : 4.8;
    const reviews = isNewCsv ? (parseInt(r.review_count, 10) || 0) : 0;
    const soldEst = isNewCsv ? (parseInt(r.units_sold_est, 10) || 0) : 0;
    const likes = isNewCsv ? (parseInt(r.likes, 10) || 0) : 0;
    const mentions = isNewCsv ? (parseInt(r.social_mentions_30d, 10) || 0) : 0;
    const badge = isNewCsv ? (r.badge || 'top rated') : (r.evidence_type || '');
    const demandSignal = isNewCsv
      ? `${rating.toFixed(1)}★ (${reviews.toLocaleString('en-US')}) · ${soldEst.toLocaleString('en-US')} sold`
      : (r.demand_signal || '');
    const section = isNewCsv ? (badge === 'viral' ? 'Viral Drop' : 'Top Rated') : (r.section || '');
    const stock = 8 + ((n * 7) % 24);
    const yr = isNewCsv ? (parseInt(String(r.last_updated || '2026').slice(0, 4), 10) || 2026) : (parseInt(r.year, 10) || 2026);

    const mappedInr = priceOf(usd);
    prepared.push({
      record_id: rid, slug, name: cleanName, brand: r.brand, category: r.category,
      subcategory: isNewCsv ? r.platform : (r.subcategory || ''),
      gender: isNewCsv ? inferGender(r) : (r.gender || 'Unisex'),
      price_usd: +(mappedInr / 92.5).toFixed(2), price_inr: mappedInr, stock, section,
      demand_signal: demandSignal, evidence_type: badge,
      source: isNewCsv ? r.platform : (r.source || ''),
      source_link: isNewCsv ? r.link : (r.link || ''),
      year: yr, rank: n,
      description: isNewCsv ? (r.description || '') : '',
      sizes: isNewCsv ? (r.size_variant || '') : '',
      color: isNewCsv ? (r.colorway || '') : '',
      material: isNewCsv ? (r.platform || '') : '',
      audience: isNewCsv ? (r.audience || 'All ages') : '',
      rating, review_count: reviews, units_sold_est: soldEst, likes, social_mentions_30d: mentions,
      brand_site: isNewCsv ? (r.brand_site || '') : '',
    });
  }

  for (const r of lookRows) {
    await query(
      `INSERT INTO lookbook (record_id, title, designer, category, gender, year, note, source, link)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (record_id) DO UPDATE SET title=EXCLUDED.title, designer=EXCLUDED.designer, category=EXCLUDED.category,
         gender=EXCLUDED.gender, year=EXCLUDED.year, note=EXCLUDED.note, source=EXCLUDED.source, link=EXCLUDED.link`,
      [r.record_id, r.item, r.brand, r.subcategory || r.category, r.gender, parseInt(r.year, 10) || null, r.demand_signal, r.source, r.link]);
  }

  await tx(async (c) => {
    // Deactivate prior seed entries not in this CSV (delete unused old seed rows cleanly, preserve order-linked rows as inactive)
    await c.query(
      `DELETE FROM products WHERE record_id NOT LIKE 'ADM-%' AND NOT (record_id = ANY($1::text[]))
       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.product_id = products.id)`,
      [recIds]
    );
    await c.query(
      `UPDATE products SET active = false WHERE record_id NOT LIKE 'ADM-%' AND NOT (record_id = ANY($1::text[]))`,
      [recIds]
    );

    const col = (k) => prepared.map((x) => x[k]);
    const upserted = await c.query(
      `INSERT INTO products (
         record_id, slug, name, brand, category, subcategory, gender, price_usd, price_inr, stock,
         section, demand_signal, evidence_type, source, source_link, year, rank, active,
         description, sizes, color, material, audience, rating, review_count, units_sold_est, likes, social_mentions_30d, brand_site
       )
       SELECT * FROM unnest(
         $1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::numeric[], $9::int[], $10::int[],
         $11::text[], $12::text[], $13::text[], $14::text[], $15::text[], $16::int[], $17::int[], $18::boolean[],
         $19::text[], $20::text[], $21::text[], $22::text[], $23::text[], $24::numeric[], $25::int[], $26::int[], $27::int[], $28::int[], $29::text[]
       )
       ON CONFLICT (record_id) DO UPDATE SET
         slug=EXCLUDED.slug, name=EXCLUDED.name, brand=EXCLUDED.brand, category=EXCLUDED.category,
         subcategory=EXCLUDED.subcategory, gender=EXCLUDED.gender, price_usd=EXCLUDED.price_usd, price_inr=EXCLUDED.price_inr,
         section=EXCLUDED.section, demand_signal=EXCLUDED.demand_signal, evidence_type=EXCLUDED.evidence_type,
         source=EXCLUDED.source, source_link=EXCLUDED.source_link, year=EXCLUDED.year, rank=EXCLUDED.rank, active=true,
         description=EXCLUDED.description, sizes=EXCLUDED.sizes, color=EXCLUDED.color, material=EXCLUDED.material,
         audience=EXCLUDED.audience, rating=EXCLUDED.rating, review_count=EXCLUDED.review_count,
         units_sold_est=EXCLUDED.units_sold_est, likes=EXCLUDED.likes, social_mentions_30d=EXCLUDED.social_mentions_30d,
         brand_site=EXCLUDED.brand_site, updated_at=now()
       RETURNING id, record_id, name, brand, color`,
      [
        col('record_id'), col('slug'), col('name'), col('brand'), col('category'), col('subcategory'), col('gender'),
        col('price_usd'), col('price_inr'), col('stock'), col('section'), col('demand_signal'), col('evidence_type'),
        col('source'), col('source_link'), col('year'), col('rank'), prepared.map(() => true),
        col('description'), col('sizes'), col('color'), col('material'), col('audience'), col('rating'),
        col('review_count'), col('units_sold_est'), col('likes'), col('social_mentions_30d'), col('brand_site'),
      ]
    );

    const seededIds = upserted.rows.map((r) => r.id);
    await c.query('DELETE FROM product_media WHERE product_id = ANY($1::int[])', [seededIds]);

    const mPid = [], mKind = [], mUrl = [], mPos = [], mAlt = [];
    for (const row of upserted.rows) {
      const real = mediaFor(row.record_id, row.brand, row.name, row.color);
      const maxViews = real.images.length ? Math.min(4, Math.max(3, real.images.length)) : 4;
      for (let k = 1; k <= maxViews; k++) { // Strictly 3-4 views per product, preferring real product photos
        mPid.push(row.id);
        mKind.push('image');
        mUrl.push(real.images[k - 1] || real.images[0] || `/media/p/${row.id}/${k}.svg`);
        mPos.push(k);
        mAlt.push(`${row.name} — view ${k}`);
      }
      if (real.videos[0]) {
        mPid.push(row.id); mKind.push('video'); mUrl.push(real.videos[0]); mPos.push(1); mAlt.push(`${row.name} — film`);
      }
    }
    await c.query(
      `INSERT INTO product_media (product_id, kind, url, position, alt)
       SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::int[], $5::text[])`,
      [mPid, mKind, mUrl, mPos, mAlt]
    );
  });

  console.log(`Seeded ${prepared.length} products and ${lookRows.length} lookbook entries in ${Date.now() - t0}ms (4 views/product max).`);
  await pool.end();
}

main().catch((e) => { console.error(e); process.exit(1); });
