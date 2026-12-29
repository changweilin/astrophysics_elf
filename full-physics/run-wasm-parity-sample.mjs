/*
 * Parity gate for the opt-in Rust/WASM ray-trace fast path inside
 * `lensing-worker.mjs`. Compares `buildDeflectionLUT(..., { useWasm: false })`
 * against `buildDeflectionLUT(..., { useWasm: true })` on a Kerr-Newman +
 * accretion disc grid and exits non-zero on any classification or numerical
 * drift beyond conservation-ledger thresholds.
 */
import assert from "node:assert/strict";
import { buildDeflectionLUT } from "./lensing-worker.mjs";
import { initWasmTrace } from "./wasm-trace.mjs";

const ready = await initWasmTrace();
assert.equal(ready, true, "Expected kn_wasm_trace.wasm to load cleanly");

const params = { M: 1, Q: 0.35, a: 0.72 };
const camera = { r: 22, theta: 1.32, phi: 0.4, fovY: Math.PI / 5 };
const baseOpts = {
  width: 24,
  height: 16,
  disc: { innerR: 3.4, outerR: 18 },
  absoluteTolerance: 1e-6,
  relativeTolerance: 1e-5,
};

const tJs0 = performance.now();
const lutJs = buildDeflectionLUT(params, camera, { ...baseOpts, useWasm: false });
const msJs = performance.now() - tJs0;

const tWasm0 = performance.now();
const lutWasm = buildDeflectionLUT(params, camera, { ...baseOpts, useWasm: true });
const msWasm = performance.now() - tWasm0;

assert.equal(lutJs.backend, "js", "JS baseline should report backend='js'");
assert.equal(lutWasm.backend, "wasm", "WASM fast path should report backend='wasm'");

const n = baseOpts.width * baseOpts.height;
let capMismatches = 0;
let discMismatches = 0;
let maxSkyAng = 0;
let maxDiscRRel = 0;
let maxDiscGRel = 0;

for (let i = 0; i < n; i++) {
  if (lutJs.base.capture[i] !== lutWasm.base.capture[i]) {
    capMismatches++;
    continue;
  }
  if (lutJs.base.capture[i]) continue;

  // Great-circle angular difference between escaped sky headings.
  const t1 = lutJs.base.skyTheta[i], p1 = lutJs.base.skyPhi[i];
  const t2 = lutWasm.base.skyTheta[i], p2 = lutWasm.base.skyPhi[i];
  const dot = Math.sin(t1) * Math.sin(t2) * Math.cos(p1 - p2) + Math.cos(t1) * Math.cos(t2);
  const ang = Math.acos(Math.min(1, Math.max(-1, dot)));
  if (ang > maxSkyAng) maxSkyAng = ang;

  if (lutJs.base.discHit[i] !== lutWasm.base.discHit[i]) {
    discMismatches++;
  } else if (lutJs.base.discHit[i]) {
    const r1 = lutJs.base.discR[i], r2 = lutWasm.base.discR[i];
    const rRel = Math.abs(r1 - r2) / Math.max(1e-9, Math.abs(r1));
    if (rRel > maxDiscRRel) maxDiscRRel = rRel;

    const g1 = lutJs.base.discG[i], g2 = lutWasm.base.discG[i];
    const gRel = Math.abs(g1 - g2) / Math.max(1e-9, Math.abs(g1));
    if (gRel > maxDiscGRel) maxDiscGRel = gRel;
  }
}

assert.equal(capMismatches, 0, `capture classification mismatches: ${capMismatches}`);
assert.equal(discMismatches, 0, `disc-hit classification mismatches: ${discMismatches}`);
assert.ok(maxSkyAng < 1e-3, `max sky angle diff ${maxSkyAng} rad exceeds 1e-3`);
assert.ok(maxDiscRRel < 1e-4, `max discR rel diff ${maxDiscRRel} exceeds 1e-4`);
assert.ok(maxDiscGRel < 1e-4, `max discG rel diff ${maxDiscGRel} exceeds 1e-4`);

console.log(
  `WASM parity OK (${n} rays): JS ${msJs.toFixed(1)} ms vs WASM ${msWasm.toFixed(1)} ms ` +
  `(${(msJs / Math.max(0.01, msWasm)).toFixed(1)}x) | ` +
  `maxSkyAng=${maxSkyAng.toExponential(2)} rad, maxDiscRRel=${maxDiscRRel.toExponential(2)}, maxDiscGRel=${maxDiscGRel.toExponential(2)}`
);
