// RET3: IVF coarse-quantization vector index in node:sqlite (zero dependencies).
//
// Solves B1 (the 453k-chunk corpus exceeds scanMaxChunks=60000, leaving vector
// search in BM25-rerank-only mode with zero independent semantic recall).
//
// Offline (`buildIvfIndex`): samples embedded chunks, runs deterministic
// spherical k-means++ (seeded mulberry32), stores unit-normalized centroids in
// `ivf_centroids`, and assigns `chunks.centroid_id` for every embedded chunk.
//
// Online (`searchIvf`): scores the query vector against cached centroids (~0.5ms
// for 2k centroids), probes the nearest `nprobe` partitions via `idx_chunks_centroid`,
// and returns the top-K `{ id, cos }` candidates to UNION with BM25.

import { fromBlob, toBlob, dot } from './embed.mjs';

const CENTROID_CACHE_TTL_MS = 60 * 1000;
let centroidCache = null; // { db, at, centroids: [{ id, vec }] }

export function invalidateIvfCache() {
  centroidCache = null;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeInPlace(vec) {
  let s = 0;
  for (let i = 0; i < vec.length; i++) s += vec[i] * vec[i];
  const inv = 1 / (Math.sqrt(s) || 1);
  for (let i = 0; i < vec.length; i++) vec[i] *= inv;
  return vec;
}

function loadCentroids(db) {
  const now = Date.now();
  if (centroidCache && centroidCache.db === db && now - centroidCache.at < CENTROID_CACHE_TTL_MS) {
    return centroidCache.centroids;
  }
  let rows = [];
  try {
    rows = db.prepare('SELECT id, vector FROM ivf_centroids ORDER BY id').all();
  } catch {
    rows = [];
  }
  const centroids = rows.map((r) => ({ id: r.id, vec: fromBlob(r.vector) }));
  centroidCache = { db, at: now, centroids };
  return centroids;
}

export function hasIvfIndex(db) {
  return loadCentroids(db).length > 0;
}

function nearestCentroidIndex(vec, centroids) {
  let bestIdx = 0;
  let bestSim = -Infinity;
  for (let c = 0; c < centroids.length; c++) {
    const sim = dot(vec, centroids[c]);
    if (sim > bestSim) {
      bestSim = sim;
      bestIdx = c;
    }
  }
  return bestIdx;
}

/**
 * Build (or rebuild) the IVF coarse-quantization index in-place.
 * Expects `ivf_centroids` table and `chunks.centroid_id` column (created by db.mjs).
 */
export function buildIvfIndex(db, opts = {}) {
  const iters = Math.max(1, opts.iters ?? 10);
  const seed = opts.seed ?? 42;
  const maxSample = Math.max(100, opts.sampleSize ?? 60000);
  const rand = mulberry32(seed);

  // 1) Collect embedded chunk IDs and reservoir-sample training vectors.
  const totalRow = db.prepare('SELECT COUNT(*) n FROM chunks WHERE embedding IS NOT NULL').get();
  const total = totalRow?.n ?? 0;
  if (total === 0) {
    db.exec('DELETE FROM ivf_centroids');
    invalidateIvfCache();
    return { total: 0, clusters: 0, assigned: 0 };
  }

  const targetK = Math.min(
    total,
    Math.max(1, opts.clusters ?? Math.round(Math.sqrt(total) * 3))
  );

  // Reservoir sample up to maxSample vectors for k-means training.
  const sample = [];
  let seen = 0;
  const scanStmt = db.prepare('SELECT id, embedding FROM chunks WHERE embedding IS NOT NULL');
  const iter = scanStmt.iterate ? scanStmt.iterate() : scanStmt.all();
  for (const row of iter) {
    seen++;
    if (sample.length < maxSample) {
      sample.push(fromBlob(row.embedding));
    } else {
      const j = Math.floor(rand() * seen);
      if (j < maxSample) sample[j] = fromBlob(row.embedding);
    }
  }

  const dim = sample[0].length;
  const k = Math.min(targetK, sample.length);

  // 2) k-means++ seeding (using 1 - cosine distance on unit vectors).
  const centroids = [];
  centroids.push(new Float32Array(sample[Math.floor(rand() * sample.length)]));
  const minDist = new Float64Array(sample.length).fill(Infinity);

  for (let c = 1; c < k; c++) {
    const last = centroids[c - 1];
    let distSum = 0;
    for (let i = 0; i < sample.length; i++) {
      const d = Math.max(0, 1 - dot(sample[i], last));
      if (d < minDist[i]) minDist[i] = d;
      distSum += minDist[i];
    }
    if (distSum <= 0) {
      centroids.push(new Float32Array(sample[Math.floor(rand() * sample.length)]));
      continue;
    }
    let pick = rand() * distSum;
    let chosen = sample.length - 1;
    for (let i = 0; i < sample.length; i++) {
      pick -= minDist[i];
      if (pick <= 0) { chosen = i; break; }
    }
    centroids.push(new Float32Array(sample[chosen]));
  }

  // 3) Spherical Lloyd iterations.
  const sums = Array.from({ length: k }, () => new Float64Array(dim));
  const counts = new Int32Array(k);

  for (let it = 0; it < iters; it++) {
    for (let c = 0; c < k; c++) sums[c].fill(0);
    counts.fill(0);

    for (let i = 0; i < sample.length; i++) {
      const v = sample[i];
      const ci = nearestCentroidIndex(v, centroids);
      counts[ci]++;
      const acc = sums[ci];
      for (let d = 0; d < dim; d++) acc[d] += v[d];
    }

    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        const dst = centroids[c];
        const acc = sums[c];
        for (let d = 0; d < dim; d++) dst[d] = acc[d];
        normalizeInPlace(dst);
      } else {
        // Re-seed empty cluster from a random sample vector.
        centroids[c] = new Float32Array(sample[Math.floor(rand() * sample.length)]);
      }
    }
    opts.onProgress?.({ phase: 'kmeans', iter: it + 1, iters, clusters: k });
  }

  // 4) Assign every embedded chunk to its nearest centroid and persist.
  const clusterCounts = new Int32Array(k);
  const updateChunk = db.prepare('UPDATE chunks SET centroid_id=? WHERE id=?');
  const assignBatchSize = 2000;
  let assigned = 0;

  db.exec('BEGIN');
  try {
    const allStmt = db.prepare('SELECT id, embedding FROM chunks WHERE embedding IS NOT NULL');
    const allIter = allStmt.iterate ? allStmt.iterate() : allStmt.all();
    for (const row of allIter) {
      const ci = nearestCentroidIndex(fromBlob(row.embedding), centroids);
      updateChunk.run(ci, row.id);
      clusterCounts[ci]++;
      assigned++;
      if (assigned % assignBatchSize === 0) {
        db.exec('COMMIT');
        opts.onProgress?.({ phase: 'assign', assigned, total });
        db.exec('BEGIN');
      }
    }
    db.exec('DELETE FROM ivf_centroids');
    const insCentroid = db.prepare(
      'INSERT INTO ivf_centroids(id, dim, vector, count) VALUES(?, ?, ?, ?)'
    );
    for (let c = 0; c < k; c++) {
      insCentroid.run(c, dim, toBlob(centroids[c]), clusterCounts[c]);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  invalidateIvfCache();
  return { total, clusters: k, assigned, dim };
}

/**
 * Probe the nearest `nprobe` IVF partitions and return top `limit` `{ id, cos }`.
 */
export function searchIvf(db, qv, opts = {}) {
  const centroids = loadCentroids(db);
  if (!centroids.length) return [];

  const nprobe = Math.min(centroids.length, Math.max(1, opts.nprobe ?? 16));
  const limit = Math.max(1, opts.limit ?? 400);

  // Score all centroids and pick top nprobe.
  const scored = centroids.map((c) => ({ id: c.id, sim: dot(qv, c.vec) }));
  scored.sort((a, b) => b.sim - a.sim);
  const probeIds = scored.slice(0, nprobe).map((s) => s.id);

  const stmt = db.prepare(
    `SELECT c.id, c.embedding FROM chunks c
     JOIN pages p ON p.id = c.page_id
     WHERE c.centroid_id IN (${probeIds.map(() => '?').join(',')})
       AND c.embedding IS NOT NULL AND p.status = 'active'`
  );
  const iter = stmt.iterate ? stmt.iterate(...probeIds) : stmt.all(...probeIds);

  const hits = [];
  let n = 0;
  for (const row of iter) {
    if (opts.signal && (++n & 1023) === 0 && opts.signal.aborted) break;
    hits.push({ id: row.id, cos: dot(qv, fromBlob(row.embedding)) });
  }
  hits.sort((a, b) => b.cos - a.cos);
  return hits.slice(0, limit);
}
