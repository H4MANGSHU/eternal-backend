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
    const [, n, salt, hex] = String(stored).split('$');
    const want = Buffer.from(hex, 'hex');
    const got = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), want.length, { N: parseInt(n, 10) });
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch (_) { return false; }
}
module.exports = { hash, verify };
