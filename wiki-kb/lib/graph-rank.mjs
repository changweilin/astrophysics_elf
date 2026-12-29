// Graph-augmented retrieval channel (HippoRAG-style): seed the query into the
// existing Wikidata knowledge graph (entities/edges) and run Personalized
// PageRank, so pages that are graph-connected to what the query mentions get
// boosted — including multi-hop neighbors the lexical/vector channels miss.
//
// Why this and not GraphRAG/LightRAG: both of those require an LLM extraction
// pass over the whole corpus at index time (infeasible on the local 8B setup);
// HippoRAG's offline graph is exactly what syncEntities() already built from
// Wikidata for free. See docs/rag-architecture-decision.md.
//
// Zero LLM calls at query time: entity linking is label matching (query
// n-grams + curated astrophysics aliases against entity labels) plus the qids
// of the top hybrid hits, and PPR is a bounded power iteration over an
// in-memory weighted adjacency cache.

import { config } from '../config.mjs';

// ---- KG1: relation-typed edge weights --------------------------------------
// Scientific / biographical relations carry far stronger semantic signal than
// taxonomic P31/P279 edges into high-degree class stubs (e.g. "infrared source"
// with 10k+ in-edges). Controlled by config.retrieve.graphEdgeWeights ('on'|'off').
const HIGH_SIGNAL_RELS = new Set([
  'P184', // doctoral advisor
  'P185', // doctoral student
  'P737', // influenced by
  'P61',  // discoverer or inventor
  'P361', // part of
  'P527', // has part
  'P138', // named after
]);
const TAXONOMY_RELS = new Set([
  'P31',  // instance of
  'P279', // subclass of
]);

function edgeWeight(rel, touchesStub, weighted) {
  if (!weighted) return 1;
  if (HIGH_SIGNAL_RELS.has(rel)) return 1.8;
  if (TAXONOMY_RELS.has(rel)) return touchesStub ? 0.15 : 0.45;
  return touchesStub ? 0.6 : 1.0;
}

// ---- KG3: curated astrophysics acronyms / aliases --------------------------
// Maps common abbreviations (that exact Wikidata labels miss) to canonical
// lowercase labels present in `index.labels`.
const ASTRO_ALIASES = new Map([
  ['jwst', 'james webb space telescope'],
  ['hst', 'hubble space telescope'],
  ['eht', 'event horizon telescope'],
  ['ligo', 'laser interferometer gravitational-wave observatory'],
  ['sgr a*', 'sagittarius a*'],
  ['sgr a', 'sagittarius a*'],
  ['m87*', 'messier 87'],
  ['cmb', 'cosmic microwave background'],
  ['agn', 'active galactic nucleus'],
  ['smbh', 'supermassive black hole'],
  ['isco', 'innermost stable circular orbit'],
  ['gr', 'general relativity'],
  ['qcd', 'quantum chromodynamics'],
  ['qed', 'quantum electrodynamics'],
  ['bns', 'binary neutron star'],
  ['bbh', 'binary black hole'],
]);

// ---- adjacency + label index cache -----------------------------------------
// Rebuilt when the edge count or weighting mode changes or after a TTL; costs
// one full edges scan (~a few hundred ms on the 110k-entity graph), amortized
// across queries.
const CACHE_TTL_MS = 10 * 60 * 1000;
let cache = null;

function buildIndex(db, edgeCount, weighted) {
  const idOf = new Map(); // qid -> dense int
  const qids = [];
  const intern = (qid) => {
    let i = idOf.get(qid);
    if (i === undefined) {
      i = qids.length;
      idOf.set(qid, i);
      qids.push(qid);
    }
    return i;
  };

  // Identify stub entities so taxonomic P31/P279-into-stub edges can be damped.
  const stubSet = new Set();
  if (weighted) {
    for (const r of db.prepare("SELECT qid FROM entities WHERE kind = 'stub'").all()) {
      stubSet.add(r.qid);
    }
  }

  const pairs = db.prepare('SELECT src, rel, dst FROM edges').all();
  const adj = [];
  const wSum = [];
  for (const { src, rel, dst } of pairs) {
    const a = intern(src);
    const b = intern(dst);
    if (a === b) continue;
    const touchesStub = weighted && (stubSet.has(src) || stubSet.has(dst));
    const w = edgeWeight(rel, touchesStub, weighted);
    (adj[a] ??= []).push({ v: b, w });
    wSum[a] = (wSum[a] ?? 0) + w;
    (adj[b] ??= []).push({ v: a, w }); // undirected walk: influence flows both ways
    wSum[b] = (wSum[b] ?? 0) + w;
  }

  // Label -> qid for query entity linking. Non-stub entities only (stubs have
  // no corpus pages and would double the map for little linking value; they
  // still participate in the walk as connector nodes via `adj`).
  const labels = new Map();
  const rows = db
    .prepare("SELECT qid, label_en, label_zh FROM entities WHERE kind != 'stub'")
    .all();
  for (const r of rows) {
    if (!idOf.has(r.qid)) continue; // isolated entity: PPR can't reach it anyway
    for (const label of [r.label_en, r.label_zh]) {
      if (!label) continue;
      const key = label.toLowerCase();
      // Latin labels shorter than 3 chars and CJK shorter than 2 are too
      // ambiguous to link ("He", "H", "力").
      const min = /[぀-ヿ㐀-䶿一-鿿가-힯]/.test(key) ? 2 : 3;
      if (key.length < min) continue;
      if (!labels.has(key)) labels.set(key, r.qid);
    }
  }
  return { builtAt: Date.now(), edgeCount, weighted, idOf, qids, adj, wSum, labels };
}

function getIndex(db) {
  const edgeCount = db.prepare('SELECT COUNT(*) n FROM edges').get().n;
  if (!edgeCount) return null;
  const weighted = (config.retrieve.graphEdgeWeights || 'on') !== 'off';
  if (
    !cache ||
    cache.edgeCount !== edgeCount ||
    cache.weighted !== weighted ||
    Date.now() - cache.builtAt > CACHE_TTL_MS
  ) {
    cache = buildIndex(db, edgeCount, weighted);
  }
  return cache;
}

// ---- entity linking ---------------------------------------------------------
// Candidate mentions = latin word n-grams (1..4 words, preserving '*' for
// "Sgr A*" / "M87*") + curated alias expansions + CJK substrings of length 2..8,
// looked up in the label map. Bounded by query length, so O(query).
function linkQueryEntities(index, q) {
  const found = new Set();
  const lower = q.toLowerCase();
  const words = lower.match(/[a-z0-9][a-z0-9+.\-*]*/g) ?? [];
  for (let n = 1; n <= 4; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const phrase = words.slice(i, i + n).join(' ');
      const direct = index.labels.get(phrase);
      if (direct) found.add(direct);
      const aliasTarget = ASTRO_ALIASES.get(phrase);
      if (aliasTarget) {
        const aliased = index.labels.get(aliasTarget);
        if (aliased) found.add(aliased);
      }
    }
  }
  const runs = lower.match(/[぀-ヿ㐀-䶿一-鿿가-힯]+/g) ?? [];
  for (const run of runs) {
    for (let len = 2; len <= Math.min(8, run.length); len++) {
      for (let i = 0; i + len <= run.length; i++) {
        const qid = index.labels.get(run.slice(i, i + len));
        if (qid) found.add(qid);
      }
    }
  }
  return found;
}

// ---- personalized pagerank --------------------------------------------------
// p_{t+1} = alpha * s + (1 - alpha) * W p_t, dangling mass returned to the
// seed distribution. W is row-normalized by relation-typed edge weights (KG1),
// so high-signal scientific edges carry more mass than noisy P31->stub hubs.
function personalizedPageRank(index, seedIdxs, { alpha, iters }) {
  const N = index.qids.length;
  const seedShare = 1 / seedIdxs.length;
  let p = new Float64Array(N);
  for (const i of seedIdxs) p[i] += seedShare;

  for (let it = 0; it < iters; it++) {
    const next = new Float64Array(N);
    let dangling = 0;
    for (let u = 0; u < N; u++) {
      const pu = p[u];
      if (pu === 0) continue;
      const nbrs = index.adj[u];
      const totalW = index.wSum[u] ?? 0;
      if (!nbrs || !nbrs.length || totalW <= 0) {
        dangling += pu;
        continue;
      }
      const scale = ((1 - alpha) * pu) / totalW;
      for (let j = 0; j < nbrs.length; j++) {
        const e = nbrs[j];
        next[e.v] += scale * e.w;
      }
    }
    const teleport = alpha + (1 - alpha) * dangling;
    for (const i of seedIdxs) next[i] += teleport * seedShare;
    p = next;
  }
  return p;
}

// ---- public channel ----------------------------------------------------------
// Returns null when the graph contributes nothing (no seeds / empty graph),
// otherwise { score(qid) -> [0,1], expand: [chunk-shaped rows] }.
export function graphChannel(db, { q, seedQids = [], excludePageIds = new Set(), langs, qv, fromBlob, dot, expandPages } = {}) {
  const { pprAlpha, pprIters } = config.retrieve;
  const graphExpandPages = expandPages ?? config.retrieve.graphExpandPages;
  const index = getIndex(db);
  if (!index) return null;

  const seeds = new Set(seedQids.filter((s) => s && index.idOf.has(s)));
  for (const qid of linkQueryEntities(index, q)) seeds.add(qid);
  if (!seeds.size) return null;

  const seedIdxs = [...seeds].map((s) => index.idOf.get(s));
  const p = personalizedPageRank(index, seedIdxs, { alpha: pprAlpha, iters: pprIters });

  let max = 0;
  for (let i = 0; i < p.length; i++) if (p[i] > max) max = p[i];
  if (max <= 0) return null;
  const score = (qid) => {
    const i = index.idOf.get(qid);
    return i === undefined ? 0 : p[i] / max;
  };

  // Multi-hop expansion: highest-PPR entities whose pages are NOT already
  // candidates get one representative chunk pulled in.
  const expand = [];
  if (graphExpandPages > 0) {
    const ranked = [];
    for (let i = 0; i < p.length; i++) if (p[i] > 0) ranked.push(i);
    ranked.sort((a, b) => p[b] - p[a]);
    const langFilter = langs?.length
      ? ` AND p.lang IN (${langs.map(() => '?').join(',')})`
      : '';
    const pageStmt = db.prepare(
      `SELECT p.id, p.title, p.lang, p.kind, p.url, p.rev_time AS revTime, p.qid
       FROM pages p WHERE p.qid = ? AND p.status='active'${langFilter} LIMIT 3`
    );
    const chunkStmt = db.prepare(
      'SELECT id, section, text, embedding FROM chunks WHERE page_id = ? ORDER BY seq LIMIT 8'
    );
    for (const i of ranked.slice(0, 60)) {
      if (expand.length >= graphExpandPages) break;
      const qid = index.qids[i];
      const pages = pageStmt.all(...(langs?.length ? [qid, ...langs] : [qid]));
      for (const page of pages) {
        if (expand.length >= graphExpandPages) break;
        if (excludePageIds.has(page.id)) continue;
        const chunks = chunkStmt.all(page.id);
        if (!chunks.length) continue;
        let best = chunks[0];
        if (qv && fromBlob && dot) {
          let bestCos = -Infinity;
          for (const c of chunks) {
            if (!c.embedding) continue;
            const cos = dot(qv, fromBlob(c.embedding));
            if (cos > bestCos) { bestCos = cos; best = c; }
          }
        }
        expand.push({
          chunkId: best.id,
          pageId: page.id,
          section: best.section,
          text: best.text,
          title: page.title,
          lang: page.lang,
          kind: page.kind,
          url: page.url,
          revTime: page.revTime,
          qid: page.qid,
          g: p[i] / max,
        });
      }
    }
  }

  return { score, expand, seedCount: seeds.size };
}

// Test/diagnostic seam: drop the cache so the next call rebuilds.
export function resetGraphRankCache() {
  cache = null;
}
export const invalidateGraphCache = resetGraphRankCache;
