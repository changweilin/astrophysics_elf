// Unit tests for KG2 entity_type materialization (lib/entity-type.mjs).
// Zero network, zero Ollama — runs in-memory on node:sqlite.
// Run: node lib/entity-type.test.mjs

import assert from 'node:assert/strict';
import { openDb } from './db.mjs';
import { classifyEntityType, backfillEntityTypes } from './entity-type.mjs';

assert.equal(classifyEntityType({ kind: 'topic', p31Ids: ['Q589'] }), 'compact_object');
assert.equal(classifyEntityType({ kind: 'topic', p31Ids: ['Q148578'] }), 'instrument_mission');
assert.equal(classifyEntityType({ kind: 'topic', labelEn: 'Kerr metric', description: 'exact solution' }), 'theory_concept');

const db = openDb(':memory:');
const insEnt = db.prepare('INSERT INTO entities(qid, kind, label_en, description) VALUES(?, ?, ?, ?)');
const insEdge = db.prepare('INSERT INTO edges(src, rel, rel_label, dst) VALUES(?, ?, ?, ?)');

insEnt.run('Q937', 'person', 'Albert Einstein', 'theoretical physicist');
insEnt.run('Q237284', 'topic', 'Sagittarius A*', 'supermassive black hole');
insEnt.run('Q186447', 'topic', 'James Webb Space Telescope', 'infrared space telescope');
insEnt.run('Q318', 'topic', 'Milky Way', 'barred spiral galaxy');
insEdge.run('Q237284', 'P31', 'instance of', 'Q40392');
insEdge.run('Q186447', 'P31', 'instance of', 'Q148578');
insEdge.run('Q318', 'P31', 'instance of', 'Q2488');

const res = backfillEntityTypes(db);
assert.equal(res.total, 4);
const typeOf = (qid) => db.prepare('SELECT entity_type FROM entities WHERE qid=?').get(qid).entity_type;
assert.equal(typeOf('Q937'), 'person');
assert.equal(typeOf('Q237284'), 'compact_object');
assert.equal(typeOf('Q186447'), 'instrument_mission');
assert.equal(typeOf('Q318'), 'galaxy_structure');

db.close();
console.log('PASS  entity-type.test.mjs (KG2 assertions passed)');
