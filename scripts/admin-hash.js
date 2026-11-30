'use strict';
// Usage: npm run admin:hash -- "my password"   -> prints the ADMIN_PASSWORD_HASH line for backend/.env
const { hash } = require('../src/auth/password');
const pw = process.argv[2];
if (!pw || pw.length < 8) { console.error('Usage: npm run admin:hash -- "password (min 8 chars)"'); process.exit(1); }
console.log('ADMIN_PASSWORD_HASH=' + hash(pw));
