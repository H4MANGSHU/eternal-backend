'use strict';
// scrypt password hashing: "scrypt$<N>$<salt-hex>$<hash-hex>". No dependency.
const crypto = require('crypto');
const N = 16384;
function hash(password) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(password), salt, 64, { N });
  return `scrypt$${N}$${salt.toString('hex')}$${h.toString('hex')}`;
}
function verify(password, stored) {
  try {
    const raw = String(stored || '');
    if (!raw) return false;
    if (raw.startsWith('scrypt$')) {
      const [, n, salt, hex] = raw.split('$');
      const want = Buffer.from(hex, 'hex');
      const got = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), want.length, { N: parseInt(n, 10) });
      return got.length === want.length && crypto.timingSafeEqual(got, want);
    }
    // Also support non-hashed plain passwords / numeric PINs in ADMIN_PASSWORD_HASH or ADMIN_PASSWORD.
    const a = crypto.createHash('sha256').update(String(password)).digest();
    const b = crypto.createHash('sha256').update(raw).digest();
    return crypto.timingSafeEqual(a, b);
  } catch (_) { return false; }
}
module.exports = { hash, verify };
