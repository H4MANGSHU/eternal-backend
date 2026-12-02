'use strict';
// Admin dashboard data (JSON, admins only). Mounted at /api/admin. The mutating admin endpoints live in routes/api.js.
const express = require('express');
const cfg = require('../config/env');
const { query, tx } = require('../db/pool');
const { page, needAdmin } = require('../lib/respond');

const router = express.Router();
router.use(needAdmin);

const liveOnly = (alias = 'u') => (cfg.stripe.apiBase ? 'true' : `${alias}.email NOT LIKE '%@stripetest.local' AND ${alias}.email NOT LIKE '%.test' AND ${alias}.email NOT IN ('dev@eternalhouse.local','admin@eternalhouse.local','admin-verify@eternalhouse.local','bench@eternalhouse.local')`);

router.get('/reports', page(async (req) => {
  const days = [7, 30, 90].includes(parseInt(req.query.days, 10)) ? parseInt(req.query.days, 10) : 30;
  const REAL_U = liveOnly('u');
  const SOLD = `o.status NOT IN ('pending_payment','cancelled') AND EXISTS (SELECT 1 FROM users u WHERE u.id=o.user_id AND ${REAL_U})`;
  const cur = "o.created_at >= now() - ($1::int * interval '1 day')";
  const prev = "o.created_at >= now() - (($1::int * 2) * interval '1 day') AND o.created_at < now() - ($1::int * interval '1 day')";
  const kpi = (w) => query(`SELECT COALESCE(sum(o.total),0)::int AS revenue, count(*)::int AS orders,
      COALESCE(sum((SELECT sum(qty) FROM order_items WHERE order_id=o.id)),0)::int AS units
      FROM orders o WHERE ${SOLD} AND ${w}`, [days]);
  const [kc, kp, allT, st, top, cats, states, low, daily, recent, cust, custNew, prods, todo, mails] = await Promise.all([
    kpi(cur), kpi(prev),
    query(`SELECT COALESCE(sum(total),0)::int AS revenue, count(*)::int AS orders FROM orders o WHERE ${SOLD}`),
    query(`SELECT o.status, count(*)::int AS n FROM orders o JOIN users u ON u.id=o.user_id WHERE ${REAL_U} GROUP BY o.status ORDER BY o.status`),
    query(`SELECT oi.product_id AS id, oi.name, oi.brand, p.stock,
                  (SELECT url FROM product_media m WHERE m.product_id=oi.product_id AND m.kind='image' ORDER BY position LIMIT 1) AS thumb,
                  sum(oi.qty)::int AS units, sum(oi.qty*oi.price_inr)::int AS revenue
             FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN products p ON p.id=oi.product_id
            WHERE ${SOLD} AND ${cur}
            GROUP BY oi.product_id, oi.name, oi.brand, p.stock ORDER BY revenue DESC, units DESC LIMIT 8`, [days]),
    query(`SELECT COALESCE(p.category, 'Archive') AS category, sum(oi.qty)::int AS units, sum(oi.qty*oi.price_inr)::int AS revenue
             FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN products p ON p.id=oi.product_id
            WHERE ${SOLD} AND ${cur} GROUP BY COALESCE(p.category, 'Archive') ORDER BY revenue DESC`, [days]),
    query(`SELECT COALESCE(NULLIF(o.ship_to->>'state',''),'Unknown') AS state, count(*)::int AS orders, sum(o.total)::int AS revenue
             FROM orders o WHERE ${SOLD} AND ${cur} GROUP BY 1 ORDER BY revenue DESC LIMIT 6`, [days]),
    query(`SELECT id, name, brand, stock,
                  COALESCE((SELECT url FROM product_media m WHERE m.product_id=products.id AND m.kind='image' ORDER BY position LIMIT 1), '/media/p/' || id || '/1.svg') AS thumb
             FROM products WHERE active AND stock <= 5 ORDER BY (record_id LIKE 'ADM-%') DESC, stock, rank LIMIT 8`),
    query(`SELECT d::date AS day, COALESCE(sum(o.total),0)::int AS revenue, count(o.id)::int AS orders
             FROM generate_series(current_date - ($1::int - 1), current_date, interval '1 day') d
             LEFT JOIN orders o ON o.created_at::date = d::date AND ${SOLD}
            GROUP BY d ORDER BY d`, [days]),
    query(`SELECT o.order_no, o.status, o.total, o.payment_provider, o.created_at, u.email,
                  (SELECT oi.name FROM order_items oi WHERE oi.order_id=o.id LIMIT 1) AS item_name,
                  (SELECT COALESCE((SELECT url FROM product_media m WHERE m.product_id=oi.product_id AND m.kind='image' ORDER BY position LIMIT 1), '/media/p/' || oi.product_id || '/1.svg') FROM order_items oi WHERE oi.order_id=o.id AND oi.product_id IS NOT NULL LIMIT 1) AS item_thumb
             FROM orders o JOIN users u ON u.id=o.user_id WHERE ${REAL_U} ORDER BY o.created_at DESC LIMIT 6`),
    query(`SELECT count(*)::int AS n FROM users u WHERE u.role='customer' AND ${REAL_U}`),
    query(`SELECT count(*)::int AS n FROM users u WHERE u.role='customer' AND ${REAL_U} AND u.created_at >= now() - ($1::int * interval '1 day')`, [days]),
    query('SELECT count(*)::int AS n, count(*) FILTER (WHERE stock=0)::int AS sold_out FROM products WHERE active'),
    query(`SELECT count(*) FILTER (WHERE o.status='paid')::int AS to_pack, count(*) FILTER (WHERE o.status='pending_payment')::int AS awaiting_payment FROM orders o JOIN users u ON u.id=o.user_id WHERE ${REAL_U}`),
    query(`SELECT status, count(*)::int AS n FROM email_outbox WHERE ${cfg.stripe.apiBase ? 'true' : "to_email NOT LIKE '%@stripetest.local' AND to_email NOT LIKE '%.test' AND to_email NOT IN ('dev@eternalhouse.local','admin@eternalhouse.local','admin-verify@eternalhouse.local','bench@eternalhouse.local')"} GROUP BY status`),
  ]);
  const c = kc.rows[0], p = kp.rows[0];
  const delta = (a, b) => (b ? Math.round(((a - b) / b) * 100) : (a ? 100 : 0));
  return { days, cur: { ...c, aov: c.orders ? Math.round(c.revenue / c.orders) : 0 }, prev: p,
    delta: { revenue: delta(c.revenue, p.revenue), orders: delta(c.orders, p.orders), units: delta(c.units, p.units) },
    all: allT.rows[0], st: st.rows, top: top.rows, cats: cats.rows, states: states.rows, low: low.rows, daily: daily.rows, recent: recent.rows,
    customers: cust.rows[0].n, newCustomers: custNew.rows[0].n, products: prods.rows[0], todo: todo.rows[0], mails: mails.rows };
}));

router.get('/products', page(async (req) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const like = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
  const lim = 150;
  const [rows, cnt] = await Promise.all([
    query(`SELECT id, name, brand, category, price_inr, stock, active,
                  COALESCE((SELECT url FROM product_media m WHERE m.product_id=products.id AND m.kind='image' ORDER BY position LIMIT 1), '/media/p/' || products.id || '/1.svg') AS thumb
             FROM products
            WHERE ($1='' OR name ILIKE $2 OR brand ILIKE $2) ORDER BY (record_id LIKE 'ADM-%') DESC, created_at DESC, rank LIMIT ${lim}`, [q, like]),
    query('SELECT count(*)::int AS n FROM products WHERE ($1=\'\' OR name ILIKE $2 OR brand ILIKE $2)', [q, like]),
  ]);
  return { rows: rows.rows, q, total: cnt.rows[0].n, lim };
}));

router.get('/orders', page(async () => ({
  rows: (await query(`SELECT o.id, o.order_no, o.status, o.total, o.created_at, o.payment_provider, o.provider_payment_id, o.ship_to, u.email,
                             (SELECT COALESCE(sum(qty),0)::int FROM order_items WHERE order_id=o.id) AS units,
                             (SELECT oi.name FROM order_items oi WHERE oi.order_id=o.id LIMIT 1) AS item_name,
                             (SELECT COALESCE((SELECT url FROM product_media m WHERE m.product_id=oi.product_id AND m.kind='image' ORDER BY position LIMIT 1), '/media/p/' || oi.product_id || '/1.svg') FROM order_items oi WHERE oi.order_id=o.id AND oi.product_id IS NOT NULL LIMIT 1) AS item_thumb
                        FROM orders o JOIN users u ON u.id=o.user_id WHERE ${liveOnly('u')} ORDER BY o.created_at DESC LIMIT 100`)).rows,
})));

router.get('/users', page(async () => ({
  rows: (await query(`SELECT id, email, name, role, created_at, last_login FROM users u WHERE ${liveOnly('u')} ORDER BY created_at DESC LIMIT 200`)).rows,
})));

router.get('/emails', page(async () => ({
  rows: (await query(`SELECT id, to_email, subject, kind, status, error, created_at FROM email_outbox WHERE ${cfg.stripe.apiBase ? 'true' : "to_email NOT LIKE '%@stripetest.local' AND to_email NOT LIKE '%.test' AND to_email NOT IN ('dev@eternalhouse.local','admin@eternalhouse.local','admin-verify@eternalhouse.local','bench@eternalhouse.local')"} ORDER BY id DESC LIMIT 100`)).rows,
})));

const mailSvc = require('../services/mail');
router.post('/emails/test', async (req, res) => {
  const to = String((req.body && req.body.to) || 'eternalhouse66@gmail.com').trim().slice(0, 120);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return res.status(400).json({ ok: false, error: 'Enter a valid email address.' });
  const subj = 'EternalHouse Brevo SMTP Test';
  const html = mailSvc.templates.alert('SMTP Test Verified', 'Live HTML transactional email verification from EternalHouse admin dashboard.', { storeUrl: cfg.uiOrigin });
  const ins = await query('INSERT INTO email_outbox (to_email, subject, body, kind) VALUES ($1,$2,$3,$4) RETURNING id', [to, subj, html, 'smtp_test']);
  const oid = ins.rows[0].id;
  try {
    const mid = await mailSvc.smtpSend(to, subj, html);
    await query("UPDATE email_outbox SET status='sent', sent_at=now(), error=$2 WHERE id=$1", [oid, mid ? 'smtp:' + String(mid).slice(0, 120) : null]);
    return res.json({ ok: true, sent: true, id: oid, messageId: mid });
  } catch (e) {
    const errText = String(e.message || 'SMTP send failed').slice(0, 300);
    await query("UPDATE email_outbox SET status='failed', error=$2 WHERE id=$1", [oid, errText]).catch(() => {});
    return res.status(502).json({
      ok: false,
      sent: false,
      id: oid,
      error: errText,
      hint: /525|Unauthorized IP/i.test(errText) ? 'Authorize this server IP in Brevo -> Security -> Authorised IPs.' : '',
    });
  }
});

// ---- product create / edit (description, price, stock, photos) ----
const valkey = require('../cache/valkey');
const catalogCache = require('../cache/catalogCache');
const crypto = require('crypto');
const CATS = [
  'Shoes', 'Skincare', 'Glasses & sunglasses', 'Shirts', 'Belts', 'Outfits',
  'Accessories', 'Pants', 'Thrift / vintage', 'T-shirts', 'Watches', 'Rings',
  'Dress', 'Outfit', 'Footwear', 'Accessory',
];
const GENDERS = ['Women', 'Men', 'Unisex'];
const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';

// Upload ONE photo as raw bytes (Content-Type image/jpeg|png|webp). Returns its URL; the product form then lists the URLs.
router.post('/images', async (req, res, next) => {
  try {
    const b = req.body;
    if (!Buffer.isBuffer(b) || !b.length) return res.status(400).json({ error: 'Send a JPG, PNG or WebP image (max 4 MB)' });
    const isJpg = b[0] === 0xff && b[1] === 0xd8, isPng = b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
      isWebp = b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP';
    const mime = isJpg ? 'image/jpeg' : isPng ? 'image/png' : isWebp ? 'image/webp' : null; // trust the bytes, not the header
    if (!mime) return res.status(400).json({ error: 'That file is not a valid JPG, PNG or WebP image' });
    const { rows } = await q2('INSERT INTO product_images (mime, data, bytes) VALUES ($1,$2,$3) RETURNING id', [mime, b, b.length]);
    res.json({ ok: true, url: '/media/u/' + rows[0].id });
  } catch (e) { next(e); }
});

router.get('/meta', page(async () => {
  const [b, c] = await Promise.all([q2('SELECT DISTINCT brand FROM products ORDER BY brand LIMIT 200'), q2('SELECT DISTINCT subcategory FROM products WHERE subcategory<>\'\' ORDER BY 1 LIMIT 100')]);
  return { brands: b.rows.map((r) => r.brand), subcats: c.rows.map((r) => r.subcategory), cats: CATS, genders: GENDERS };
}));

router.get('/product/:id', page(async (req) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await q2(`SELECT p.id, p.name, p.brand, p.category, p.subcategory, p.gender, p.price_inr, p.stock, p.active, p.description, p.sizes, p.color, p.material, p.section,
      (SELECT array_agg(url ORDER BY position) FROM product_media m WHERE m.product_id=p.id AND m.kind='image') AS images FROM products p WHERE p.id=$1`, [id || 0]);
  if (!rows[0]) { const e = new Error('Product not found'); e.status = 404; throw e; }
  const [b, c] = await Promise.all([q2('SELECT DISTINCT brand FROM products ORDER BY brand LIMIT 200'), q2('SELECT DISTINCT subcategory FROM products WHERE subcategory<>\'\' ORDER BY 1 LIMIT 100')]);
  return { p: rows[0], brands: b.rows.map((r) => r.brand), subcats: c.rows.map((r) => r.subcategory), cats: CATS, genders: GENDERS };
}));

function validate(b, partial) {
  const t = (v, n) => String(v === undefined || v === null ? '' : v).trim().slice(0, n);
  const out = {}; const err = (m) => ({ error: m });
  out.name = t(b.name, 120); if (out.name.length < 2) return err('Give the product a name (at least 2 characters)');
  out.brand = t(b.brand, 60) || 'EternalHouse';
  out.category = CATS.includes(b.category) ? b.category : 'Dress';
  out.subcategory = t(b.subcategory, 60);
  out.gender = GENDERS.includes(b.gender) ? b.gender : 'Women';
  const price = Number(b.price_inr);
  if (!Number.isInteger(price) || price < 49 || price > 499 || (price % 100 !== 49 && price % 100 !== 99)) {
    return err('Price must be between ₹49 and ₹499 and end in 49 or 99 (e.g. 199, 249, 299, 449, 499)');
  }
  out.price_inr = price;
  const stock = Number(b.stock === '' || b.stock === undefined ? 0 : b.stock); if (!Number.isInteger(stock) || stock < 0 || stock > 1e6) return err('Stock must be a whole number, 0 or more');
  out.stock = stock;
  out.description = t(b.description, 3000); out.sizes = t(b.sizes, 80); out.color = t(b.color, 40); out.material = t(b.material, 80); out.section = t(b.section, 40);
  out.active = b.active === undefined ? true : b.active === true || b.active === 'true';
  const imgs = Array.isArray(b.images) ? b.images : [];
  out.images = [...new Set(imgs.map((u) => String(u)).filter((u) => /^\/media\/u\/[0-9]{1,9}$/.test(u)))].slice(0, 4);
  return { v: out };
}
// photos: uploaded ones (validated /media/u/<id>) or, when none, the generated illustrative views
async function writeMedia(c, id, name, images) {
  await c.query("DELETE FROM product_media WHERE product_id=$1 AND kind='image'", [id]);
  const list = images.length ? images : [1, 2, 3].map((k) => `/media/p/${id}/${k}.svg`);
  for (let k = 0; k < list.length; k++) await c.query("INSERT INTO product_media (product_id, kind, url, position, alt) VALUES ($1,'image',$2,$3,$4)", [id, list[k], k + 1, name]);
}
async function dropUnusedUploads(ids) { // remove uploaded photos no product references any more
  if (ids.length) await q2("DELETE FROM product_images WHERE id = ANY($1::int[]) AND NOT EXISTS (SELECT 1 FROM product_media m WHERE m.url = '/media/u/' || product_images.id)", [ids]);
}

const q2 = query;
router.post('/product', async (req, res, next) => {
  try {
    const r = validate(req.body || {}); if (r.error) return res.status(400).json(r);
    const v = r.v;
    for (let attempt = 0; attempt < 3; attempt++) {
      const rid = 'ADM-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      try {
        const id = await tx(async (c) => {
          const ins = await c.query(
            `INSERT INTO products (record_id, slug, name, brand, category, subcategory, gender, price_usd, price_inr, stock, section, year, rank, active, description, sizes, color, material)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0,$13,$14,$15,$16,$17) RETURNING id`,
            [rid, slugify(v.name) + '-' + rid.slice(4).toLowerCase(), v.name, v.brand, v.category, v.subcategory, v.gender, +(v.price_inr / cfg.usdInr).toFixed(2), v.price_inr,
             v.stock, v.section || 'New arrival', new Date().getFullYear(), v.active, v.description, v.sizes, v.color, v.material]);
          await writeMedia(c, ins.rows[0].id, v.name, v.images);
          return ins.rows[0].id;
        });
        const slug = (await q2('SELECT slug FROM products WHERE id=$1', [id])).rows[0].slug;
        await catalogCache.warm(true);
        return res.json({ ok: true, id, slug });
      } catch (e) { if (e.code !== '23505' || attempt === 2) throw e; }
    }
  } catch (e) { next(e); }
});

router.post('/product/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10) || 0;
    const r = validate(req.body || {}); if (r.error) return res.status(400).json(r);
    const v = r.v;
    const old = await q2("SELECT array_agg(url) AS urls FROM product_media WHERE product_id=$1 AND kind='image'", [id]);
    const found = await tx(async (c) => {
      const u = await c.query(
        `UPDATE products SET name=$2, brand=$3, category=$4, subcategory=$5, gender=$6, price_inr=$7, price_usd=$8, stock=$9, active=$10,
                description=$11, sizes=$12, color=$13, material=$14, section=COALESCE(NULLIF($15,''),section), updated_at=now() WHERE id=$1 RETURNING id`,
        [id, v.name, v.brand, v.category, v.subcategory, v.gender, v.price_inr, +(v.price_inr / cfg.usdInr).toFixed(2), v.stock, v.active, v.description, v.sizes, v.color, v.material, v.section]);
      if (!u.rows[0]) return false;
      if (Array.isArray(req.body.images)) await writeMedia(c, id, v.name, v.images);
      return true;
    });
    if (!found) return res.status(404).json({ error: 'Not found' });
    await valkey.evict([id]);
    await catalogCache.warm(true);
    const gone = ((old.rows[0] && old.rows[0].urls) || []).filter((u) => /^\/media\/u\//.test(u) && !v.images.includes(u)).map((u) => parseInt(u.split('/').pop(), 10));
    await dropUnusedUploads(gone);
    res.json({ ok: true, id });
  } catch (e) { next(e); }
});

router.post('/product/:id/delete', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10) || 0;
    const permanent = !!(req.body && req.body.permanent) || req.query.permanent === '1';
    if (!id) return res.status(404).json({ error: 'Not found' });
    if (permanent) {
      const old = await q2("SELECT array_agg(url) AS urls FROM product_media WHERE product_id=$1 AND kind='image'", [id]);
      const { rowCount } = await q2('DELETE FROM products WHERE id=$1', [id]);
      if (!rowCount) return res.status(404).json({ error: 'Not found' });
      const gone = ((old.rows[0] && old.rows[0].urls) || [])
        .filter((u) => /^\/media\/u\//.test(u))
        .map((u) => parseInt(u.split('/').pop(), 10))
        .filter(Number.isFinite);
      await dropUnusedUploads(gone);
      await valkey.evict([id]);
      await catalogCache.warm(true);
      return res.json({ ok: true, mode: 'deleted' });
    }
    const { rowCount } = await q2('UPDATE products SET active=false, updated_at=now() WHERE id=$1', [id]);
    await valkey.evict([id]);
    await catalogCache.warm(true);
    res.status(rowCount ? 200 : 404).json(rowCount ? { ok: true, mode: 'hidden' } : { error: 'Not found' });
  } catch (e) { next(e); }
});

module.exports = router;
