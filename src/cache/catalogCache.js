'use strict';
// Warm in-memory catalog read store (SWR + write-through patch) so storefront reads answer in <2ms
// even when Postgres is across WAN. Checkout & cart writes still hit Postgres directly.
const { query } = require('../db/pool');
const cfg = require('../config/env');
const toUsd = (inr) => Number((Number(inr || 0) / (cfg.usdInr || 92.5)).toFixed(2));

const CATS = [
  'Shoes', 'Skincare', 'Glasses & sunglasses', 'Shirts',
  'Belts', 'Outfits', 'Accessories', 'Pants',
  'Thrift / vintage', 'T-shirts', 'Watches', 'Rings',
];
const CAT_ALIASES = {
  Footwear: 'Shoes',
  Accessory: 'Accessories',
  Outfit: 'Outfits',
  Dress: 'Thrift / vintage',
};
const PER_PAGE = 24;
const REFRESH_MS = 30000;

let state = null;
let loadedAt = 0;
let inflight = null;
const viewDelta = new Map(); // productId -> pending engagement delta flushed to DB BEFORE cache eviction

function recordView(id) {
  const pid = Number(id);
  if (!Number.isInteger(pid) || pid < 1) return;
  viewDelta.set(pid, (viewDelta.get(pid) || 0) + 1);
  if (state) {
    const p = state.byId.get(pid);
    if (p) p.likes = (Number(p.likes) || 0) + 1;
  }
}

async function flushViewsToDb() {
  if (!viewDelta.size) return;
  const snapshot = [...viewDelta.entries()];
  viewDelta.clear();
  const ids = snapshot.map(([k]) => k);
  const inc = snapshot.map(([, v]) => v);
  await query(
    `UPDATE products p SET likes = p.likes + d.inc, updated_at = now()
       FROM unnest($1::int[], $2::int[]) AS d(id, inc)
      WHERE p.id = d.id AND d.inc > 0`,
    [ids, inc]
  ).catch((e) => {
    for (const [k, v] of snapshot) viewDelta.set(k, (viewDelta.get(k) || 0) + v);
    console.error('[catalogCache] pre-evict flush failed:', e.message);
  });
}

const cardSlim = (p) => ({
  id: p.id, slug: p.slug, name: p.name, brand: p.brand, category: p.category,
  gender: p.gender || 'Unisex', color: p.color || '', sizes: p.sizes || '',
  price_inr: p.price_inr, price_usd: toUsd(p.price_inr),
  stock: p.stock, evidence_type: p.evidence_type,
  rating: Number(p.rating) || 4.8, review_count: p.review_count || 0,
  units_sold_est: p.units_sold_est || 0, rank: p.rank,
  images: (p.images || []).slice(0, 4),
});
const slim = (p) => ({
  ...cardSlim(p),
  subcategory: p.subcategory,
  demand_signal: p.demand_signal,
});

function splitSizes(raw) {
  return String(raw || '').split(/[,|]+/).map((s) => s.trim()).filter(Boolean);
}

const SHOE_STAGE_MEDIA_FIX = {
  a78484ca1c6e: { color: 'crimson red', hex: '#c81e2b', sortWeight: 8 },
  '2a850b4a90aa': { color: 'charcoal slate', hex: '#474340', sortWeight: 4 },
  '8bc797588ea0': { sortWeight: 0 },
  '1f2743c8603f': { sortWeight: 1 },
  a665970ae1ad: { sortWeight: 5 },
  ba1523d6bca0: { sortWeight: 0 },
  d3b5a9c0e67a: { sortWeight: 1 },
  ad033fcaecfb: { sortWeight: 0 },
  '733b677bc275': { sortWeight: 4 },
};
const HERO_EDITORIAL_HASHES = ['bf5074fbebec', 'c68c85f46253', 'bb88a63e6345', '32473396bdea'];
const SHOE_STAGE_SKIP_HASHES = new Set(['98d7f1e79c0d', 'e1f46258b86a']);
const SHOE_STAGE_SKIP_BRANDS = new Set(['converse']);
const SHOE_STAGE_PREFERRED = [
  'Nike|Nike Dunk Low Retro',
  'New Balance|New Balance 2002R',
  'Adidas|Adidas Gazelle Indoor',
  'New Balance|New Balance 530',
];
function shoeMediaHash(imgs) {
  const m = String((imgs && imgs[0]) || '').match(/\/media\/r\/([a-f0-9]+)\//i);
  return m ? m[1].toLowerCase() : '';
}

const SHOE_COLOR_HEX = {
  'university red': '#c81e2b',
  'crimson red': '#c81e2b',
  'triple black': '#18181b',
  'charcoal slate': '#474340',
  navy: '#1d3557',
  'brown suede': '#7c4d34',
  'bone white': '#eae6de',
  cream: '#efe6d4',
  'cream sail': '#efe6d4',
  'sail/sand': '#ded3bf',
  'wolf grey': '#7a828c',
  silver: '#b8c0c8',
  olive: '#556241',
  pink: '#df8ea5',
  volt: '#c8eb2c',
};
function shoeColorHex(raw) {
  const k = String(raw || '').trim().toLowerCase();
  return SHOE_COLOR_HEX[k] || '#2b2b30';
}
function shortShoeWatermark(brand, name) {
  const n = String(name || '').replace(new RegExp('^' + String(brand || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'i'), '').trim();
  const words = n.split(/\s+/).filter(Boolean);
  return (words.slice(0, 2).join(' ') || brand || 'SNEAKER').toUpperCase();
}

const withMedia = (alias = 'p') =>
  `(SELECT array_agg(url ORDER BY position) FROM product_media m WHERE m.product_id=${alias}.id AND m.kind='image') AS images`;
const withVideo = (alias = 'p') =>
  `(SELECT url FROM product_media v WHERE v.product_id=${alias}.id AND v.kind='video' LIMIT 1) AS video`;

function buildState(prodRows, lookRows) {
  const byId = new Map();
  const bySlug = new Map();
  const active = [];
  const brandMap = new Map();
  const catMap = new Map();

  for (const p of prodRows) {
    p.images = Array.isArray(p.images) ? p.images.slice(0, 4) : [];
    p.price_usd = toUsd(p.price_inr);
    byId.set(p.id, p);
    if (!p.active) continue;
    active.push(p);
    bySlug.set(p.slug, p);
    brandMap.set(p.brand, (brandMap.get(p.brand) || 0) + 1);
    catMap.set(p.category, (catMap.get(p.category) || 0) + 1);
  }

  const brands = [...brandMap.entries()]
    .map(([brand, n]) => ({ brand, n }))
    .sort((a, b) => a.brand.localeCompare(b.brand));
  const cats = CATS.map((c) => ({ category: c, n: catMap.get(c) || 0 })).filter((x) => x.n > 0);
  for (const [c, n] of catMap.entries()) {
    if (!CATS.includes(c)) cats.push({ category: c, n });
  }

  const byRank = [...active].sort((a, b) => {
    const aa = a.record_id && a.record_id.startsWith('ADM-') ? 1 : 0;
    const ba = b.record_id && b.record_id.startsWith('ADM-') ? 1 : 0;
    return ba - aa || a.rank - b.rank || new Date(b.created_at) - new Date(a.created_at);
  });
  const top = byRank.slice(0, 8);
  const spot = active.filter((p) => p.stock > 0).sort((a, b) => a.price_inr - b.price_inr || a.rank - b.rank).slice(0, 4);

  const showcase = {};
  for (const c of CATS) {
    // Strictly 3-4 items (not >4) per separate category section on the storefront home page
    showcase[c] = byRank.filter((p) => p.category === c && p.images.length).slice(0, 4);
  }

  // Group high-contrast multi-colorway studio silhouettes for the front-page 360° 3D Sneaker Showcase
  const shoeGroups = new Map();
  for (const p of byRank) {
    if (p.category !== 'Shoes' || !p.images.length) continue;
    if (SHOE_STAGE_SKIP_BRANDS.has(String(p.brand || '').trim().toLowerCase())) continue;
    const mHash = shoeMediaHash(p.images);
    if (SHOE_STAGE_SKIP_HASHES.has(mHash)) continue;
    const key = `${p.brand}|${p.name}`;
    if (!shoeGroups.has(key)) shoeGroups.set(key, []);
    const arr = shoeGroups.get(key);
    const fix = SHOE_STAGE_MEDIA_FIX[mHash];
    const ck = String((fix && fix.color) || p.color || 'default').trim().toLowerCase();
    if (!arr.some((v) => String((SHOE_STAGE_MEDIA_FIX[shoeMediaHash(v.images)] && SHOE_STAGE_MEDIA_FIX[shoeMediaHash(v.images)].color) || v.color || 'default').trim().toLowerCase() === ck) && arr.length < 4) {
      arr.push(p);
    }
  }
  const stageGroups = [];
  for (const prefKey of SHOE_STAGE_PREFERRED) {
    const g = shoeGroups.get(prefKey);
    if (g && g.length) stageGroups.push(g);
  }
  const sortedGroups = [...shoeGroups.values()].sort((a, b) => (b.length - a.length) || (a[0].rank - b[0].rank));
  for (const g of sortedGroups) {
    if (stageGroups.length >= 4) break;
    if (g.length < 2) continue;
    if (!stageGroups.includes(g)) stageGroups.push(g);
  }
  const mapShoeVariant = (v) => {
    const fix = SHOE_STAGE_MEDIA_FIX[shoeMediaHash(v.images)];
    const color = (fix && fix.color) || v.color || 'Classic';
    const hex = (fix && fix.hex) || shoeColorHex(color);
    const imgs = (fix && fix.imgs) || (v.images || []).slice(0, 4);
    return {
      id: v.id,
      slug: v.slug,
      color,
      hex,
      price_inr: v.price_inr,
      price_usd: toUsd(v.price_inr),
      imgs,
    };
  };
  const shoeStage = stageGroups.map((g) => {
    const orderedG = [...g].sort((a, b) => {
      const fa = SHOE_STAGE_MEDIA_FIX[shoeMediaHash(a.images)];
      const fb = SHOE_STAGE_MEDIA_FIX[shoeMediaHash(b.images)];
      const wa = fa && typeof fa.sortWeight === 'number' ? fa.sortWeight : 2;
      const wb = fb && typeof fb.sortWeight === 'number' ? fb.sortWeight : 2;
      return wa - wb || a.rank - b.rank;
    });
    const lead = orderedG[0];
    const leadVar = mapShoeVariant(lead);
    return {
      id: lead.id,
      slug: lead.slug,
      brand: lead.brand,
      name: lead.name,
      watermark: shortShoeWatermark(lead.brand, lead.name),
      color: leadVar.color,
      hex: leadVar.hex,
      price_inr: lead.price_inr,
      price_usd: toUsd(lead.price_inr),
      images: leadVar.imgs,
      variants: orderedG.map(mapShoeVariant),
    };
  });

  // Hero carousel: crystal-clear editorial women-in-clothes portraits in front 3+ slots
  const heroEditorial = [];
  const heroSeenIds = new Set();
  for (const hh of HERO_EDITORIAL_HASHES) {
    const hit = active.find((p) => p.images.length && shoeMediaHash(p.images) === hh && !heroSeenIds.has(p.id));
    if (hit) { heroSeenIds.add(hit.id); heroEditorial.push(hit); }
  }
  for (const p of byRank) {
    if (heroEditorial.length >= 4) break;
    if (p.gender === 'Women' && p.category === 'Outfits' && p.images.length && !heroSeenIds.has(p.id)) {
      heroSeenIds.add(p.id); heroEditorial.push(p);
    }
  }

  const brandMinRank = new Map();
  for (const p of active) {
    const cur = brandMinRank.get(p.brand);
    if (cur === undefined || p.rank < cur) brandMinRank.set(p.brand, p.rank);
  }
  const homeBrands = [...brandMinRank.entries()]
    .sort((a, b) => a[1] - b[1])
    .slice(0, 24)
    .map(([b]) => b);

  const trialItems = [];
  const brandPickSeen = new Map();
  // Seed balanced Clothes, Jeans, Shoes, Bags & Glasses first so Trial immediately showcases key try-on categories
  const seedPredicates = [
    (p) => p.category === 'Shirts',
    (p) => p.category === 'Pants' && /jean|denim|501|550|cowboy|weekday/i.test(`${p.name} ${p.brand} ${p.subcategory}`),
    (p) => p.category === 'Shoes',
    (p) => p.category === 'T-shirts',
    (p) => p.category === 'Outfits',
    (p) => p.category === 'Pants',
    (p) => p.category === 'Glasses & sunglasses',
    (p) => p.category === 'Accessories' && /bag|tote|crossbody|clutch|satchel|backpack/i.test(p.name),
  ];
  const pickedIds = new Set();
  for (const pred of seedPredicates) {
    const hit = byRank.find((p) => p.images.length && pred(p) && !pickedIds.has(p.id));
    if (hit) {
      pickedIds.add(hit.id);
      brandPickSeen.set(`${hit.brand}|${hit.category}`, 1);
      trialItems.push(cardSlim(hit));
    }
  }
  for (const p of byRank) {
    if (!p.images.length || p.category === 'Skincare' || pickedIds.has(p.id)) continue;
    const k = `${p.brand}|${p.category}`;
    const c = brandPickSeen.get(k) || 0;
    if (c < 1 && trialItems.length < 16) {
      brandPickSeen.set(k, c + 1);
      pickedIds.add(p.id);
      trialItems.push(cardSlim(p));
    }
  }

  const looksAsc = [...lookRows].sort((a, b) => {
    if (a.year == null && b.year == null) return a.id - b.id;
    if (a.year == null) return 1;
    if (b.year == null) return -1;
    return a.year - b.year || a.id - b.id;
  });

  const stats = { products: active.length, brands: brandMap.size, looks: lookRows.length };
  const home = {
    top,
    cats,
    stats,
    looks: looksAsc.slice(0, 6),
    brands: homeBrands,
    spot,
    showcase,
  };
  const homeRes = {
    top: top.map(cardSlim),
    heroEditorial: heroEditorial.map(cardSlim),
    cats,
    stats,
    looks: home.looks.map((l) => ({ id: l.id, title: l.title, designer: l.designer, year: l.year })),
    brands: homeBrands,
    spot: spot.map(cardSlim),
    showcase: Object.fromEntries(Object.entries(showcase).map(([k, arr]) => [k, arr.map(cardSlim)])),
    shoeStage,
    trial: { items: trialItems.slice(0, 8), total: active.length, brands: brands.slice(0, 18).map((b) => b.brand) },
  };
  const lookRes = { looks: lookRows };

  return { products: prodRows, active, bySlug, byId, lookbook: lookRows, brands, cats, stats, home, homeRes, lookRes, shopMemo: new Map(), prodMemo: new Map() };
}

async function warm(force = false) {
  if (inflight) {
    if (!force) return inflight;
    await inflight.catch(() => {});
  }
  inflight = (async () => {
    try {
      // Flush pending cached changes to DB BEFORE evicting/replacing the expiring cache generation
      await flushViewsToDb();
      const [pRes, lRes] = await Promise.all([
        query(`SELECT p.*,
                      COALESCE(pm.images, ARRAY[]::text[]) AS images,
                      pm.video
                 FROM products p
                 LEFT JOIN (
                   SELECT product_id,
                          array_agg(url ORDER BY position) FILTER (WHERE kind='image') AS images,
                          max(url) FILTER (WHERE kind='video') AS video
                     FROM product_media
                    GROUP BY product_id
                 ) pm ON pm.product_id = p.id
                ORDER BY p.rank, p.created_at DESC`),
        query('SELECT id, title, designer, category, year, note, source, link FROM lookbook ORDER BY year DESC NULLS LAST, id'),
      ]);
      // Swap new fresh snapshot into state BEFORE evicting old references
      state = buildState(pRes.rows, lRes.rows);
      loadedAt = Date.now();
      return state;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function ensure() {
  if (!state) return warm();
  if (Date.now() - loadedAt >= REFRESH_MS && !inflight) {
    // TTL hit: sync DB & refresh snapshot before evicting current cache, never blocking caller
    warm().catch(() => {});
  }
  return state;
}

function patchProduct(id, fields) {
  if (!state) return;
  const p = state.byId.get(id);
  if (p) {
    Object.assign(p, fields);
    state = buildState(state.products, state.lookbook);
  }
  loadedAt = 0; // schedule fresh background reload on next read
}

function invalidate() {
  loadedAt = 0;
  if (state && !inflight) warm().catch(() => {});
}

// Background refresh so the cache never goes cold
setInterval(() => { if (state && !inflight) warm().catch(() => {}); }, REFRESH_MS).unref();

async function getHome() {
  return (await ensure()).homeRes;
}

async function getShop(reqQuery) {
  const s = await ensure();
  const q = String(reqQuery.q || '').trim().slice(0, 60);
  const ql = q.toLowerCase();
  const rawCat = String(reqQuery.cat || '').trim();
  const mappedCat = CAT_ALIASES[rawCat] || rawCat;
  const cat = CATS.includes(mappedCat) ? mappedCat : s.cats.some((c) => c.category === rawCat) ? rawCat : '';
  const gender = ['Women', 'Men', 'Unisex'].includes(reqQuery.gender) ? reqQuery.gender : '';
  const sort = ['price_asc', 'price_desc', 'new', 'name', 'rating_desc', 'popular'].includes(reqQuery.sort) ? reqQuery.sort : 'featured';
  const preset = { p1: [199, 299], p2: [300, 399], p3: [400, 499], p4: [500, 1000000] }[reqQuery.price] || null;
  const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(1000000, Math.max(1, n)) : null; };
  const typedMin = num(reqQuery.min), typedMax = num(reqQuery.max);
  let min = typedMin, max = typedMax;
  if (min === null && max === null && preset) [min, max] = preset;
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  const brand = s.brands.some((b) => b.brand === reqQuery.brand) ? reqQuery.brand : '';
  const sizeFilter = String(reqQuery.size || '').trim().slice(0, 32);
  const sizeLower = sizeFilter.toLowerCase();
  const colorFilter = String(reqQuery.color || '').trim().slice(0, 32);
  const colorLower = colorFilter.toLowerCase();
  const stock = reqQuery.stock === '1' ? '1' : '';
  const limit = [4, 8, 12, 24, 48].includes(parseInt(reqQuery.limit, 10)) ? parseInt(reqQuery.limit, 10) : PER_PAGE;
  const pg = Math.max(1, parseInt(reqQuery.page, 10) || 1);

  const memoKey = `${ql}|${cat}|${gender}|${sort}|${min ?? ''}|${max ?? ''}|${brand}|${sizeLower}|${colorLower}|${stock}|${limit}|${pg}|${reqQuery.price || ''}`;
  const memoHit = s.shopMemo.get(memoKey);
  if (memoHit) return memoHit;

  // Build scoped facet counts cleanly for the active category
  const catScope = cat ? s.active.filter((p) => p.category === cat) : s.active;
  const brandCounts = new Map();
  const sizeCounts = new Map();
  const colorCounts = new Map();
  for (const p of catScope) {
    brandCounts.set(p.brand, (brandCounts.get(p.brand) || 0) + 1);
    for (const sz of splitSizes(p.sizes)) sizeCounts.set(sz, (sizeCounts.get(sz) || 0) + 1);
    if (p.color) colorCounts.set(p.color.trim(), (colorCounts.get(p.color.trim()) || 0) + 1);
  }
  const brands = [...brandCounts.entries()].map(([brandName, n]) => ({ brand: brandName, n })).sort((a, b) => a.brand.localeCompare(b.brand));
  const sizes = [...sizeCounts.entries()].map(([size, n]) => ({ size, n })).sort((a, b) => b.n - a.n || a.size.localeCompare(b.size)).slice(0, 28);
  const colors = [...colorCounts.entries()].map(([color, n]) => ({ color, n })).sort((a, b) => b.n - a.n || a.color.localeCompare(b.color)).slice(0, 28);

  const filtered = catScope.filter((p) => {
    if (ql && !(p.name.toLowerCase().includes(ql) || p.brand.toLowerCase().includes(ql) || (p.subcategory || '').toLowerCase().includes(ql) || (p.color || '').toLowerCase().includes(ql))) return false;
    if (gender && p.gender !== gender && p.gender !== 'Unisex') return false;
    if (min !== null && p.price_inr < min) return false;
    if (max !== null && p.price_inr > max) return false;
    if (brand && p.brand !== brand) return false;
    if (sizeLower && !splitSizes(p.sizes).some((sz) => sz.toLowerCase() === sizeLower)) return false;
    if (colorLower && (p.color || '').trim().toLowerCase() !== colorLower) return false;
    if (stock && p.stock <= 0) return false;
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'price_asc') return a.price_inr - b.price_inr || a.rank - b.rank;
    if (sort === 'price_desc') return b.price_inr - a.price_inr || a.rank - b.rank;
    if (sort === 'popular') return (b.units_sold_est || 0) - (a.units_sold_est || 0) || (b.likes || 0) - (a.likes || 0) || a.rank - b.rank;
    if (sort === 'rating_desc') return (Number(b.rating) || 0) - (Number(a.rating) || 0) || (b.review_count || 0) - (a.review_count || 0) || a.rank - b.rank;
    if (sort === 'new') return (b.year || -1) - (a.year || -1) || new Date(b.created_at) - new Date(a.created_at) || a.rank - b.rank;
    if (sort === 'name') return a.name.localeCompare(b.name);
    return a.rank - b.rank || new Date(b.created_at) - new Date(a.created_at);
  });

  const total = sorted.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const safePg = ((pg - 1) % pages) + 1;
  const items = sorted.slice((safePg - 1) * limit, safePg * limit).map(slim);
  const out = {
    items, total, page: safePg, pages, limit, brands, sizes, colors,
    f: {
      q, cat, gender, sort,
      price: preset && !reqQuery.min && !reqQuery.max ? reqQuery.price : '',
      min: typedMin === null ? '' : typedMin,
      max: typedMax === null ? '' : typedMax,
      brand, size: sizeFilter, color: colorFilter, stock, limit,
    },
  };
  if (s.shopMemo.size > 200) s.shopMemo.clear();
  s.shopMemo.set(memoKey, out);
  return out;
}

async function getTrial(reqQuery = {}) {
  const s = await ensure();
  const brand = String(reqQuery.brand || '').trim();
  const cat = String(reqQuery.cat || '').trim();
  const q = String(reqQuery.q || '').trim().toLowerCase().slice(0, 50);
  const limit = Math.min(48, Math.max(8, parseInt(reqQuery.limit, 10) || 24));
  const isJeans = cat === 'Jeans';
  const isClothes = cat === 'Clothes';
  const clothesCats = new Set(['Shirts', 'T-shirts', 'Outfits', 'Thrift / vintage', 'Dress']);
  const isJeanItem = (p) => /jean|denim|501|550|cowboy|wide-leg|carpenter|trouser|pant/i.test(`${p.name} ${p.subcategory} ${p.brand}`);

  let pool = s.active.filter((p) => {
    if (!p.images.length || p.category === 'Skincare') return false;
    if (brand && p.brand !== brand) return false;
    if (isClothes && !clothesCats.has(p.category)) return false;
    else if (isJeans && !(p.category === 'Pants' || /jean|denim/i.test(`${p.name} ${p.subcategory}`))) return false;
    else if (cat && !isClothes && !isJeans && p.category !== cat) return false;
    if (q && !(p.name.toLowerCase().includes(q) || p.brand.toLowerCase().includes(q) || (p.color || '').toLowerCase().includes(q))) return false;
    return true;
  });

  if (isJeans) {
    pool = [...pool].sort((a, b) => {
      const ad = /jean|denim|501|550|cowboy/i.test(`${a.name} ${a.subcategory}`) ? 0 : 1;
      const bd = /jean|denim|501|550|cowboy/i.test(`${b.name} ${b.subcategory}`) ? 0 : 1;
      return ad - bd || a.rank - b.rank;
    });
  } else if (!cat && !brand && !q) {
    // Interleave Clothes, Jeans, Shoes, Bags & Accessories cleanly across initial All view so Clothes/Jeans/Shoes always shine upfront
    const clothesList = pool.filter((p) => clothesCats.has(p.category));
    const jeansList = pool.filter((p) => p.category === 'Pants' && isJeanItem(p));
    const shoesList = pool.filter((p) => p.category === 'Shoes');
    const restList = pool.filter((p) => !clothesCats.has(p.category) && p.category !== 'Pants' && p.category !== 'Shoes');
    const mixed = [];
    const seen = new Set();
    const pushItem = (p) => { if (p && !seen.has(p.id)) { seen.add(p.id); mixed.push(p); } };
    for (let i = 0; i < limit; i++) {
      pushItem(clothesList[i]);
      pushItem(jeansList[i]);
      pushItem(shoesList[i]);
      pushItem(restList[i]);
      if (mixed.length >= limit) break;
    }
    pool = mixed.concat(pool.filter((p) => !seen.has(p.id)));
  }

  return {
    items: pool.slice(0, limit).map(cardSlim),
    total: pool.length,
    brands: s.brands.map((b) => b.brand),
  };
}

async function getProduct(slug) {
  const s = await ensure();
  const cached = s.prodMemo.get(slug);
  if (cached) return cached;
  const p = s.bySlug.get(slug);
  if (!p) return null;
  const related = s.active
    .filter((x) => x.id !== p.id && (x.category === p.category || x.brand === p.brand))
    .sort((a, b) => {
      const ba = a.brand === p.brand ? 1 : 0, bb = b.brand === p.brand ? 1 : 0;
      if (ba !== bb) return bb - ba;
      return Math.abs(a.price_inr - p.price_inr) - Math.abs(b.price_inr - p.price_inr) || a.rank - b.rank;
    })
    .slice(0, 4)
    .map(slim);
  const out = { p, related };
  if (s.prodMemo.size > 400) s.prodMemo.clear();
  s.prodMemo.set(slug, out);
  return out;
}

async function getLookbook() {
  return (await ensure()).lookRes;
}

module.exports = { warm, ensure, patchProduct, invalidate, recordView, flushViewsToDb, getHome, getShop, getProduct, getLookbook, getTrial };
