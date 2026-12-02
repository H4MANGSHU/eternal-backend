'use strict';
require('dotenv').config();
const cfg = require('../src/config/env');
const { TIERS } = require('./pricing');
const { query, tx, pool } = require('../src/db/pool');
const valkey = require('../src/cache/valkey');

(async () => {
  const rate = Number(cfg.usdInr) || 92.5;
  const { rows } = await query('SELECT id, price_inr, rank FROM products ORDER BY price_inr ASC, rank ASC, id ASC');
  if (!rows.length) {
    console.log('[sync-prices] No products found.');
    await pool.end();
    return;
  }

  const ids = [];
  const inrs = [];
  const usds = [];
  const counts = Object.fromEntries(TIERS.map((t) => [t, 0]));

  for (let i = 0; i < rows.length; i++) {
    const tierIdx = Math.min(TIERS.length - 1, Math.floor((i * TIERS.length) / rows.length));
    const inr = TIERS[tierIdx];
    const usd = Number((inr / rate).toFixed(2));
    ids.push(rows[i].id);
    inrs.push(inr);
    usds.push(usd);
    counts[inr] += 1;
  }

  await tx(async (c) => {
    await c.query('ALTER TABLE products DROP CONSTRAINT IF EXISTS products_price_inr_check');
    await c.query(
      `UPDATE products p
          SET price_inr = u.price_inr,
              price_usd = u.price_usd,
              updated_at = now()
         FROM unnest($1::int[], $2::int[], $3::numeric[]) AS u(id, price_inr, price_usd)
        WHERE p.id = u.id`,
      [ids, inrs, usds]
    );
    await c.query('ALTER TABLE products ADD CONSTRAINT products_price_inr_check CHECK (price_inr BETWEEN 49 AND 499 AND (price_inr % 100 IN (49, 99)))');
  });

  const check = await query('SELECT count(*)::int AS bad, min(price_inr)::int AS lo, max(price_inr)::int AS hi FROM products WHERE price_inr > 499 OR (price_inr % 100 NOT IN (49, 99))');
  const summary = await query('SELECT count(*)::int AS total, min(price_inr)::int AS lo, max(price_inr)::int AS hi FROM products');
  await valkey.evict(ids).catch(() => {});
  console.log('[sync-prices] Updated products:', summary.rows[0], 'invalid:', check.rows[0].bad, 'distribution:', counts);
  await pool.end();
})();
