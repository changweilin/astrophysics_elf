#!/usr/bin/env node
// Offline CLI builder for the RET3 IVF coarse-quantization vector index.
//
// Usage:
//   node build-ivf.mjs [--clusters 2048] [--iters 12] [--sample 60000]
//
// Clusters the embedded chunks in `data/kb.sqlite` (or WKB_DB) into unit
// centroids in `ivf_centroids` and populates `chunks.centroid_id`.

import { openDb } from './lib/db.mjs';
import { buildIvfIndex } from './lib/ivf.mjs';

function argNum(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= process.argv.length) return fallback;
  const n = Number(process.argv[idx + 1]);
  return Number.isFinite(n) ? n : fallback;
}

const clusters = argNum('--clusters', 2048);
const iters = argNum('--iters', 12);
const sampleSize = argNum('--sample', 60000);
const seed = argNum('--seed', 42);

const db = openDb();
const t0 = Date.now();
console.log(`Building IVF index (clusters=${clusters}, iters=${iters}, sample=${sampleSize})...`);

const res = buildIvfIndex(db, {
  clusters,
  iters,
  sampleSize,
  seed,
  onProgress: (p) => {
    if (p.phase === 'kmeans') {
      process.stdout.write(`\r  k-means iter ${p.iter}/${p.iters} (k=${p.clusters})`);
    } else if (p.phase === 'assign') {
      process.stdout.write(`\r  assigned ${p.assigned}/${p.total} chunks`);
    }
  },
});

const secs = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nDone in ${secs}s: ${res.assigned} chunks indexed into ${res.clusters} centroids (dim=${res.dim ?? 0}).`);
db.close();
