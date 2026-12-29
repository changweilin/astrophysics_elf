/*
 * Universal ESM shim for the Rust/WASM geodesic ray-trace kernel
 * (`kn_wasm_trace.wasm`). Works in both Node.js and browser Web Workers.
 *
 * Strictly opt-in and fail-soft: if WebAssembly is unavailable or the .wasm
 * binary cannot be loaded (e.g., stripped from a dist/ build), `initWasmTrace()`
 * resolves to `false` and `lensing-worker.mjs` transparently falls back to the
 * reference JS integrator.
 */

let _wt = null;
let _initPromise = null;

async function fetchWasmBytes(url) {
  const isNode = typeof process !== "undefined" && !!process.versions?.node;
  if (isNode && url.protocol === "file:") {
    const { readFile } = await import("node:fs/promises");
    return await readFile(url);
  }
  if (typeof fetch === "function") {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error("No loader available for WASM binary");
}

function wrapInstance(instance) {
  const w = instance.exports;
  if (typeof w.wasm_alloc !== "function" || typeof w.trace_ray_batch !== "function") {
    throw new Error("kn_wasm_trace.wasm missing required exports");
  }
  const scratch = { n: 0, in: 0 };
  const ensureInputs = () => {
    if (scratch.in) return;
    scratch.params = w.wasm_alloc(3 * 8);
    scratch.camera = w.wasm_alloc(7 * 8);
    scratch.opts = w.wasm_alloc(16 * 8);
    scratch.in = 1;
  };
  const ensureOutputs = (n) => {
    ensureInputs();
    if (scratch.n >= n) return;
    scratch.n = n;
    scratch.status = w.wasm_alloc(n);
    scratch.peri = w.wasm_alloc(n * 4);
    scratch.skyTheta = w.wasm_alloc(n * 4);
    scratch.skyPhi = w.wasm_alloc(n * 4);
    scratch.discHit = w.wasm_alloc(n);
    scratch.discR = w.wasm_alloc(n * 4);
    scratch.discPhi = w.wasm_alloc(n * 4);
    scratch.discPr = w.wasm_alloc(n * 4);
    scratch.pt = w.wasm_alloc(n * 8);
    scratch.pphi = w.wasm_alloc(n * 8);
  };
  return { w, scratch, ensureInputs, ensureOutputs };
}

export function isWasmTraceReady() {
  return _wt !== null;
}

export async function initWasmTrace(customUrl = null) {
  if (_wt) return true;
  if (_initPromise) return _initPromise;
  _initPromise = (async () => {
    if (typeof WebAssembly !== "object") return false;
    const candidates = customUrl
      ? [new URL(customUrl, import.meta.url)]
      : [
          new URL("./wasm/kn_wasm_trace.wasm", import.meta.url),
          new URL("./wasm-poc/kn_wasm_trace.wasm", import.meta.url),
        ];
    for (const url of candidates) {
      try {
        const bytes = await fetchWasmBytes(url);
        const { instance } = await WebAssembly.instantiate(bytes, {});
        _wt = wrapInstance(instance);
        return true;
      } catch {
        // Try next candidate path; fail soft if none load.
      }
    }
    return false;
  })();
  const ok = await _initPromise;
  if (!ok) _initPromise = null;
  return ok;
}

/**
 * Run the full screen-grid geodesic trace in WASM.
 * Returns null if WASM is not initialized.
 */
export function traceBatchWasm(p, camera, traceOpts, width, height, geom, hasDisc) {
  if (!_wt) return null;
  const { w, scratch, ensureOutputs } = _wt;
  const n = width * height;
  ensureOutputs(n);
  const mem = () => w.memory.buffer;
  new Float64Array(mem(), scratch.params, 3).set([p.M, p.Q, p.a]);
  new Float64Array(mem(), scratch.camera, 7).set([
    camera.r ?? 24,
    camera.theta ?? Math.PI / 2,
    camera.phi ?? 0,
    traceOpts.fovY ?? camera.fovY ?? Math.PI / 6,
    camera.roll ?? 0,
    camera.radialSign ?? -1,
    camera.localEnergy ?? 1,
  ]);
  new Float64Array(mem(), scratch.opts, 16).set([
    traceOpts.targetAffine ?? 60,
    traceOpts.initialStep ?? 0.04,
    traceOpts.minStep ?? 1e-5,
    traceOpts.maxStep ?? 0.08,
    traceOpts.absoluteTolerance ?? 1e-9,
    traceOpts.relativeTolerance ?? 1e-8,
    traceOpts.recordEvery ?? 40,
    traceOpts.escapeRadius ?? 120,
    traceOpts.horizonBuffer ?? 1e-3,
    traceOpts.maxSteps ?? 200000,
    traceOpts.safety ?? 0.9,
    traceOpts.maxAttempts ?? 24,
    traceOpts.stopAtHorizon === false ? 0 : 1,
    hasDisc ? 1 : 0,
    geom?.innerR ?? 0,
    geom?.outerR ?? 0,
  ]);
  w.trace_ray_batch(
    scratch.params, scratch.camera, scratch.opts, width, height,
    scratch.status, scratch.peri, scratch.skyTheta, scratch.skyPhi,
    scratch.discHit, scratch.discR, scratch.discPhi, scratch.discPr,
    scratch.pt, scratch.pphi,
  );
  const buf = mem();
  return {
    status: new Uint8Array(buf, scratch.status, n),
    peri: new Float32Array(buf, scratch.peri, n),
    skyTheta: new Float32Array(buf, scratch.skyTheta, n),
    skyPhi: new Float32Array(buf, scratch.skyPhi, n),
    discHit: new Uint8Array(buf, scratch.discHit, n),
    discR: new Float32Array(buf, scratch.discR, n),
    discPhi: new Float32Array(buf, scratch.discPhi, n),
    discPr: new Float32Array(buf, scratch.discPr, n),
    pt: new Float64Array(buf, scratch.pt, n),
    pphi: new Float64Array(buf, scratch.pphi, n),
  };
}
