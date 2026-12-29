# Project Operating Map

Single source of truth for every AI agent working in this repo (Claude Code,
Codex/ChatGPT, Gemini). `AGENTS.md` is a pointer to this file. Active unshipped
work is tracked in [`TODO.md`](TODO.md).

## What This Project Is

**Astro ELF — Kerr-Newman Black Hole Laboratory**: a zero-build browser physics
lab plus three cleanly isolated companion subsystems.

| Part | What it is | Contract with the rest |
|---|---|---|
| Root files | Browser demo + pages (`index.html` lab, `library.html`, `scientists.html`, `scientist.html`, `kb-admin.html`). Plain `.js`/`.jsx`, React 18 UMD + in-browser Babel, no bundler. | `window.*` globals |
| `full-physics/` | Benchmarked high-fidelity physics core (ES modules). | Facade `physics-engine.mjs` (`engine-contract.md`); reaches the demo only through `full-physics-bridge.mjs` as `window.KNFull` |
| `scientists-backend/` | Local Ollama persona LLM, port 5188; also serves the merged wiki-kb API. | REST/SSE HTTP API only — shares no code with the demo |
| `wiki-kb/` | Wikipedia knowledge graph + hybrid RAG (`node:sqlite`, Ollama `bge-m3`; standalone admin on 5189). | Small HTTP API (`lib/routes.mjs`) |

Root demo map: engine `physics.js` / `sim.js` / `disc.js`
(`window.KNphysics/KNSim/KNDisc`); renderers `render.js` (Canvas2D fallback +
mobile) and `render3d.mjs` + `render3d-gpu*.mjs` (WebGL 3D, `window.KNRender3D`,
vendored Three.js in `vendor/`); lensing bridge `lensing.js` + `lensing-gpu.js`
(`window.KNLensing`); desktop UI `app.jsx` (`window.App`) + `panel-*.jsx`;
mobile UI `mobile-app.jsx` (`window.MobileApp`) + `mobile-panels.jsx` chosen by
`window.__knIsMobile()`; i18n strings in `i18n-dict.js`.

## Durable Guardrails

1. **Isolation by contract.** Subsystems share no code. Crossings are `window.*`
   globals in the demo, `window.KNFull` from the bridge, and the two HTTP APIs.
2. **Additive first.** Prefer new standalone files / facade extensions over
   invasive edits to shared originals; SQLite migrations are add-only.
3. **Measure before tuning.** Physics changes are gated by
   `full-physics/run-benchmarks.mjs` (`CONSERVATION-LEDGER.md` — never widen
   tolerances to hide a regression). Retrieval/LLM changes are gated by
   `wiki-kb` `eval:gate` against `eval/baseline.json`.
4. **Zero-dependency bias.** Root demo stays bundler-free; `wiki-kb` and
   `scientists-backend` use Node >= 22.5 built-ins (`node:sqlite`) + local
   Ollama only. No new npm or cloud dependencies without explicit approval.
5. **ASCII code, zh-TW copy.** Identifiers, object IDs, API fields, paths: ASCII
   only. User-visible copy is Traditional Chinese (`zh-TW`) first with i18n in
   `i18n-dict.js`; keep canonical physics symbols untranslated (`M`, `Q`, `a`,
   `r+`, `r-`, `ISCO`, `MHD`, `Kerr-Newman`, `Kerr-Schild`).
6. **Muted visuals.** Clearly visible, gentle effects — never neon glare.
7. **Physics units & boundaries.** `full-physics/` uses `G = c = 4 pi epsilon_0 = 1`;
   Boyer-Lindquist outside horizon crossing, Kerr-Schild through it. Fixed-background
   test-particle simulator (not full numerical relativity or self-consistent GRMHD).
8. **Preserve public globals** unless intentionally migrating:
   `KNphysics`, `KNSim`, `KNDisc`, `KNRender3D`, `KNLensing`, `KNFull`,
   `App`, `MobileApp`.

## Gotchas Learned The Hard Way

- **Shared global lexical scope**: all `text/babel` root scripts share ONE global
  lexical scope (preserved by `build.mjs` in `dist/`). Duplicate top-level
  `const`/`let`/`class` across `.jsx` files is a SyntaxError in dev and build
  (caught by `npm run check`).
- **Live N-body motion is deliberately pseudo-Newtonian**: only displayed
  geometry/diagnostics use `KNFull`. Porting live motion to the adaptive
  integrator requires explicit approval.
- **3D pointer math**: while `sim.view.mode3d` is set, `KNSim.worldToScreen` /
  `screenToWorld` delegate to the 3D camera so pointer interaction stays
  renderer-agnostic.
- **GPU linear pipeline**: Three.js render targets output linear regardless of
  declared colorSpace — keep the HDR post stack linear end-to-end, do one manual
  sRGB encode in the composite, apply dither after encode, and key highlight
  desaturation on max-channel (not luminance).
- **Bridge fallback**: consumers use `knfull-ready` / `knfull-update` and keep
  an inline fallback when `window.KNFull` has not loaded.

## Run & Verify

```bash
npm run dev        # static demo -> http://127.0.0.1:5184/
npm run dev:all    # demo (5184) + scientists-backend / merged KB API (5188)
npm run kb:serve   # wiki-kb standalone admin server (5189)
npm run build      # precompile to dist/
npm run verify     # npm run check + parallel fast test suite (required gate)
npm run test:full  # fast + slow acceptance tier (~25-30s parallel)
```

- `npm run check` (`tools/check-syntax.mjs`) checks every `.js/.mjs/.cjs` via
  `node --check` and every `.jsx` via Babel + global-scope collision check.
- `npm test` (`test/run-all.mjs`) runs all fast suites in parallel (unit +
  render-smoke + 26 conservation benchmarks + consolidated facade smoke). Pass
  `--slow`, `--all`, `--bench`, or `--verbose` as needed.
- Wiki-KB / LLM changes: `npm test --prefix wiki-kb` (CI pure-logic) and local
  `npm run eval:gate` in `wiki-kb/` (needs corpus + Ollama).
- CI/CD: `.github/workflows/ci.yml` gates PRs and `deploy.yml` (which publishes
  `dist/` to GitHub Pages).

## Deeper Subsystem Docs

- `TODO.md` — active unshipped roadmap and loose ends.
- `full-physics/README.md` — module map and Phase 6 demo integration record.
- `full-physics/engine-contract.md` — stable facade contract.
- `full-physics/CONSERVATION-LEDGER.md` — benchmark acceptance thresholds.
- `full-physics/PHASE6-LENSING-PLAN.md` — lensing/shadow spec (cited by section
  from `lensing-worker.mjs` and `lensing.js`; keep headings stable).
- `OPTIMIZATION-PLAN.md` — wiki-kb & scientists-backend open roadmap and risks.
- `wiki-kb/README.md`, `scientists-backend/README.md`, `README.md` (user-facing).
