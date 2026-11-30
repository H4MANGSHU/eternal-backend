'use strict';
// Applies db/schema.sql (idempotent). The server also does this at boot.
const fs = require('fs'); const path = require('path');
const { query, pool } = require('../src/db/pool');
query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'))
  .then(() => { console.log('schema OK'); return pool.end(); })
  .catch((e) => { console.error(e.message); process.exit(1); });
