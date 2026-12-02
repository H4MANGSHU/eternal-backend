'use strict';
// Storefront price band: every product is priced <= ₹499, distributed across clean tiers whose last two digits are strictly 49 or 99.
const MIN = 149, MAX = 499;
const TIERS = [149, 199, 249, 299, 349, 399, 449, 499];

function isValidStorePrice(p) {
  return Number.isInteger(p) && p >= 49 && p <= 499 && (p % 100 === 49 || p % 100 === 99);
}

function makeMapper(usdList) {
  const v = usdList.filter((n) => Number.isFinite(n) && n > 0).map(Math.log);
  const lo = Math.min(...v), hi = Math.max(...v);
  return (usd) => {
    const t = hi > lo ? Math.min(1, Math.max(0, (Math.log(Math.max(usd, 1)) - lo) / (hi - lo))) : 0.5;
    const idx = Math.min(TIERS.length - 1, Math.max(0, Math.round(t * (TIERS.length - 1))));
    return TIERS[idx];
  };
}

module.exports = { MIN, MAX, TIERS, isValidStorePrice, makeMapper };
