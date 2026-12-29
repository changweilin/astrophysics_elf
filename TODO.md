# Active TODOs (SSOT)

Only open, unshipped work lives here. Completed milestones are tracked in git history.

## 1. Physics & GPU Rendering
- [ ] **Main 3D view gravitational lensing** (`render3d-lensing-math.mjs`, `render3d-gpu-disc.mjs`, `test/lensing-3d.test.mjs`): implemented Bozza-Beloborodov vertex-stage lensing (inclination/distance-gated, primary arch + muted secondary under-ring, Kerr spin shift, per-host observer vector) and math gate passes in `npm run verify`; remaining: visual screenshot check in browser (Chrome remote debugging was not active).
- [x] **Adopt Rust/WASM ray-trace kernel** (`full-physics/wasm-trace.mjs`, `lensing-worker.mjs`, `run-wasm-parity-sample.mjs`): opt-in `useWasm` fast path with JS fallback and parity gate wired into `test/run-all.mjs`.
- [ ] **Mini-view GPU coverage & integrated-GPU 60fps check**: `render3d-gpu.mjs` upgrades `createMHDView` (`mini.pools.disc`) with the GPU point-sprite shader (with clean WebGL1/`quality:'off'` fallback); remaining: verify `quality: 'medium'` holds 60fps on integrated graphics (Chrome remote debugging was not active).
- [ ] **Approval-gated: exact live N-body integrator**: decide whether to port `sim.js` live N-body motion from pseudo-Newtonian `phys.acceleration` to `full-physics/adaptive-integrator.mjs` (do not start without explicit approval).

## 2. Wiki-KB & Scientists Backend (from `OPTIMIZATION-PLAN.md`)
- [ ] **Re-freeze `wiki-kb/eval/baseline.json` with CI block**: run `npm run eval:baseline` in `wiki-kb/` with live `kb.sqlite` + Ollama `bge-m3` (blocked: `bge-m3` is not currently pulled in local Ollama).
- [ ] **Decide QROUTE & MMR defaults via A/B**: run `npm run eval:ab -- qroute` and `npm run eval:ab -- mmr=0.7`; flip `WKB_QROUTE=on` or `WKB_MMR_LAMBDA` only if every scope reads `improved`/`no-effect` (blocked: `bge-m3` not pulled in local Ollama).
- [x] **Fix B1 / RET3 (vector independent recall)**: implemented `wiki-kb/lib/ivf.mjs`, `build-ivf.mjs`, `ivf.test.mjs`, and `retrieve.mjs` IVF+BM25 UNION; live `kb.sqlite` populated (`ivf_centroids`: 2048, `centroid_id`: 453434/453434).
- [x] **Grow golden eval slices**: added 6 two-hop relational cases (`2-hop`) and 4 acronym cases (`kg3`) to `wiki-kb/eval/golden.jsonl` (69 -> 79 cases); multi-turn anaphora runner path and full LLM-judged eval baseline still open.
- [x] **KG depth & persona grounding (KG1, KG2, KG3, KG4, KG7, PERS1, PERSANA, ORCH3, ORCH4)**: implemented weighted PPR + acronym linking (`graph-rank.mjs`), `entities.entity_type` materialization (`entity-type.mjs`, `backfill-entity-types.mjs` — backfilled 58,146/58,146 entities in live `kb.sqlite`), `staleDays` TTL re-sync + scoped `wikidata` edge reconciliation + `P571`/`P575` temporal claims (`graph.mjs`, `db.mjs`), vetted Herschel/Cannon bios + grounded persona prompts + anti-anachronism policy (`scientists.mjs`), tiered memory auto-summarization (`context.mjs`, `sessions.mjs`, `server.mjs`), and streaming `<think>` filter (`ollama.mjs`).
- [x] **Local pre-push hook**: added `tools/git-hooks/pre-push` (LF), `tools/install-hooks.mjs`, and `npm run hooks:install`; installed to `.git/hooks/pre-push` (verified `SKIP_EVAL_GATE=1` exits `0`, missing `bge-m3` exits `2`).
