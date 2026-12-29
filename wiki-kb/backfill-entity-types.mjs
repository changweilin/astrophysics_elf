#!/usr/bin/env node
// Offline CLI script to materialize entities.entity_type (KG2) in data/kb.sqlite.
// Usage: node backfill-entity-types.mjs

import { openDb } from './lib/db.mjs';
import { backfillEntityTypes } from './lib/entity-type.mjs';

const db = openDb();
const t0 = Date.now();
const res = backfillEntityTypes(db);
const secs = ((Date.now() - t0) / 1000).toFixed(2);
console.log(`Materialized entity_type for ${res.total} entities in ${secs}s:`);
for (const [k, v] of Object.entries(res.counts).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(20)} ${v}`);
}
db.close();
