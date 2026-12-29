// Unit tests for RET3 IVF coarse-quantization vector index (lib/ivf.mjs).
// Zero network, zero Ollama — runs in-memory on node:sqlite.
// Run: node lib/ivf.test.mjs

import assert from 'node:assert/strict';
import { openDb, upsertPage } from './db.mjs';
import { toBlob } from './embed.mjs';
import { buildIvfIndex, hasIvfIndex, searchIvf, invalidateIvfCache } from './ivf.mjs';

function unitVec(arr) {
  const v = Float32Array.from(arr);
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const inv = 1 / Math.sqrt(s || 1);
  for (let i = 0; i < v.length; i++) v[i] *= inv;
  return v;
}

const db = openDb(':memory:');

// Empty DB has no IVF index.
assert.equal(hasIvfIndex(db), false, 'fresh DB should not report an IVF index');

// Seed 3 distinct semantic clusters (12 chunks total, 4-D toy embeddings).
const clusters = [
  { topic: 'BlackHole', base: [1, 0, 0, 0] },
  { topic: 'NeutronStar', base: [0, 1, 0, 0] },
  { topic: 'Cosmology', base: [0, 0, 1, 0] },
];

const insChunk = db.prepare(
  `INSERT INTO chunks(page_id, seq, section, text, text_hash, embedding, embed_model, embed_dim, updated_at)
   VALUES(?, ?, ?, ?, ?, ?, 'test-embed', 4, '2026-01-01T00:00:00Z')`
);

const targetIds = new Map();
for (let c = 0; c < clusters.length; c++) {
  const cl = clusters[c];
  for (let i = 0; i < 4; i++) {
    const pid = upsertPage(db, {
      lang: 'en',
      title: `${cl.topic}_${i}`,
      qid: `Q${c * 10 + i}`,
      kind: 'topic',
      url: `https://example.org/${cl.topic}_${i}`,
      revTime: '2026-01-01T00:00:00Z',
    });
    const v = unitVec([
      cl.base[0] + (i === 0 ? 0.01 : 0.05 * i),
      cl.base[1] + 0.02 * ((i + 1) % 3),
      cl.base[2] + 0.02 * ((i + 2) % 3),
      0.01 * i,
    ]);
    const r = insChunk.run(pid, 0, 'Lead', `Article about ${cl.topic} variant ${i}`, `h_${c}_${i}`, toBlob(v));
    if (i === 0) targetIds.set(cl.topic, Number(r.lastInsertRowid));
  }
}

const built = buildIvfIndex(db, { clusters: 3, iters: 8, seed: 7 });
assert.equal(built.total, 12);
assert.equal(built.clusters, 3);
assert.equal(built.assigned, 12);
assert.equal(hasIvfIndex(db), true, 'IVF index should be detected after build');

// Probe near the Cosmology cluster with nprobe=1 -> must recall Cosmology_0 at rank 1.
const qCosmo = unitVec([0.01, 0.02, 1.0, 0.0]);
const hits = searchIvf(db, qCosmo, { nprobe: 1, limit: 4 });
assert.ok(hits.length > 0, 'searchIvf should return hits from probed partition');
assert.equal(hits[0].id, targetIds.get('Cosmology'), `expected Cosmology_0 at rank 1, got ${hits[0].id}`);
assert.ok(hits[0].cos > 0.99, `expected high cosine similarity, got ${hits[0].cos}`);

// Probe near BlackHole with nprobe=2 -> BlackHole_0 must be rank 1.
const qBh = unitVec([1.0, 0.02, 0.02, 0.0]);
const bhHits = searchIvf(db, qBh, { nprobe: 2, limit: 5 });
assert.equal(bhHits[0].id, targetIds.get('BlackHole'), `expected BlackHole_0 at rank 1, got ${bhHits[0].id}`);

invalidateIvfCache();
db.close();
console.log('PASS  ivf.test.mjs (all assertions passed)');
