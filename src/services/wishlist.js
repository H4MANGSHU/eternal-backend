'use strict';
// D5 Wishlist / Saved Favorites (Zara & H&M "Save for Later") with bounded L1 cache.
const { query } = require('../db/pool');

const CACHE_TTL_MS = 2 * 60 * 1000;
const listCache = new Map();

function trim(map) { if (map.size > 10000) map.clear(); }
function invalidate(owner) { if (owner) listCache.delete(owner); }

function ownerKey(req) {
  if (req.session && req.session.uid) return 'u:' + req.session.uid;
  if (req.session && req.session.cartId) return 'a:' + req.session.cartId;
  return null;
}

async function list(owner) {
  if (!owner) return [];
  const hit = listCache.get(owner);
  if (hit && hit.exp > Date.now()) return hit.rows.map((r) => ({ ...r }));
  const { rows } = await query(
    `SELECT p.id, p.slug, p.name, p.brand, p.category, p.subcategory, p.gender,
            p.price_inr, p.price_usd, p.stock, p.color, p.sizes, p.rating,
            (SELECT url FROM product_media m WHERE m.product_id=p.id AND m.kind='image' ORDER BY position LIMIT 1) AS image,
            w.created_at AS saved_at
       FROM wishlist_items w
       JOIN products p ON p.id = w.product_id AND p.active
      WHERE w.owner_key = $1
      ORDER BY w.created_at DESC`,
    [owner]
  );
  trim(listCache);
  listCache.set(owner, { rows, exp: Date.now() + CACHE_TTL_MS });
  return rows.map((r) => ({ ...r }));
}

async function ids(owner) {
  const rows = await list(owner);
  return rows.map((r) => r.id);
}

async function count(owner) {
  const rows = await list(owner);
  return rows.length;
}

async function toggle(owner, productId) {
  if (!owner || !Number.isInteger(productId) || productId < 1) return { error: 'Invalid request', status: 400 };
  const p = (await query('SELECT id FROM products WHERE id=$1 AND active', [productId])).rows[0];
  if (!p) return { error: 'Product not found', status: 404 };

  const del = await query('DELETE FROM wishlist_items WHERE owner_key=$1 AND product_id=$2 RETURNING id', [owner, productId]);
  let liked = false;
  if (!del.rowCount) {
    await query('INSERT INTO wishlist_items (owner_key, product_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [owner, productId]);
    liked = true;
  }
  invalidate(owner);
  const all = await list(owner);
  return { ok: true, liked, count: all.length, ids: all.map((r) => r.id) };
}

async function remove(owner, productId) {
  if (!owner || !Number.isInteger(productId) || productId < 1) return { count: 0, ids: [] };
  await query('DELETE FROM wishlist_items WHERE owner_key=$1 AND product_id=$2', [owner, productId]);
  invalidate(owner);
  const all = await list(owner);
  return { count: all.length, ids: all.map((r) => r.id) };
}

async function merge(fromOwner, toOwner) {
  if (!fromOwner || !toOwner || fromOwner === toOwner) return;
  await query(
    `INSERT INTO wishlist_items (owner_key, product_id)
     SELECT $2, product_id FROM wishlist_items WHERE owner_key=$1
     ON CONFLICT (owner_key, product_id) DO NOTHING`,
    [fromOwner, toOwner]
  );
  await query('DELETE FROM wishlist_items WHERE owner_key=$1', [fromOwner]);
  invalidate(fromOwner);
  invalidate(toOwner);
}

module.exports = { ownerKey, list, ids, count, toggle, remove, merge, invalidate };
