// Unit tests for KG1 (relation-typed edge weights + stub-hub damping) and
// KG3 (astrophysics acronym/alias entity linking) in lib/graph-rank.mjs.
// Zero network, zero Ollama — runs in-memory on node:sqlite.
// Run: node lib/graph-rank.test.mjs

import assert from 'node:assert/strict';
import { openDb } from './db.mjs';
import { graphChannel, invalidateGraphCache } from './graph-rank.mjs';

const db = openDb(':memory:');

const insEnt = db.prepare(
  'INSERT INTO entities(qid, kind, label_en, label_zh) VALUES(?, ?, ?, ?)'
);
const insEdge = db.prepare(
  'INSERT INTO edges(src, rel, rel_label, dst) VALUES(?, ?, ?, ?)'
);

// Entities: Albert Einstein (Q937), advisor Alfred Kleiner (Q1234), generic class stub (Q99999),
// and an unrelated physicist also linked to the generic class stub (Q5555).
insEnt.run('Q937', 'person', 'Albert Einstein', '阿爾伯特·愛因斯坦');
insEnt.run('Q1234', 'person', 'Alfred Kleiner', '阿爾弗雷德·克萊納');
insEnt.run('Q99999', 'stub', 'human', '人類');
insEnt.run('Q5555', 'person', 'Unrelated Scientist', '無關科學家');
// Acronyms test entities: JWST and Sagittarius A*
insEnt.run('Q186447', 'topic', 'James Webb Space Telescope', '詹姆斯·韋伯太空望遠鏡');
insEnt.run('Q237284', 'topic', 'Sagittarius A*', '人馬座A*');
insEnt.run('Q202864', 'topic', 'Event Horizon Telescope', '事件視界望遠鏡');

// High-signal advisor edge vs noisy P31 -> stub hub edge.
insEdge.run('Q937', 'P184', 'doctoral advisor', 'Q1234');
insEdge.run('Q937', 'P31', 'instance of', 'Q99999');
insEdge.run('Q5555', 'P31', 'instance of', 'Q99999');
// Connect JWST and Sgr A* so they are non-isolated in the graph.
insEdge.run('Q237284', 'P361', 'part of', 'Q202864');
insEdge.run('Q186447', 'P361', 'part of', 'Q202864');

// KG1: weighted PPR must rank P184 advisor (Q1234) strictly above P31->stub hub (Q99999).
invalidateGraphCache();
const ch = graphChannel(db, { q: 'Albert Einstein', expandPages: 0 });
assert.ok(ch, 'graphChannel should return a result for Albert Einstein');
assert.ok(
  ch.score('Q1234') > ch.score('Q99999'),
  `KG1 failed: advisor Q1234 (${ch.score('Q1234')}) should outrank stub hub Q99999 (${ch.score('Q99999')})`
);

// KG3: acronym queries ("JWST", "Sgr A*") must seed PPR even without full label text.
const chJwst = graphChannel(db, { q: 'What has JWST observed?', expandPages: 0 });
assert.ok(chJwst, 'KG3 failed: JWST should link to James Webb Space Telescope');
assert.ok(chJwst.score('Q186447') > 0.5, `expected Q186447 seeded, got ${chJwst.score('Q186447')}`);

const chSgr = graphChannel(db, { q: 'Tell me about Sgr A* shadow', expandPages: 0 });
assert.ok(chSgr, 'KG3 failed: Sgr A* should link to Sagittarius A*');
assert.ok(chSgr.score('Q237284') > 0.5, `expected Q237284 seeded, got ${chSgr.score('Q237284')}`);

invalidateGraphCache();
db.close();
console.log('PASS  graph-rank.test.mjs (KG1 + KG3 assertions passed)');
