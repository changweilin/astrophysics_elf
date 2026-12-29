/* One entry point for every suite in the repo, so `npm test` and CI run the
 * same list and nothing can be orphaned by forgetting to extend a shell chain.
 *
 *   node test/run-all.mjs            fast tier in parallel (the gate; ~2-3 s)
 *   node test/run-all.mjs --all      fast + slow acceptance tier
 *   node test/run-all.mjs --slow     slow tier only
 *   node test/run-all.mjs --bench    manual performance benchmark tier
 *   node test/run-all.mjs --verbose  print full stdout even for passing suites
 *   node test/run-all.mjs --list     print the plan without running it
 *
 * Must-Keep Invariants preserved:
 *   - All 6 root demo suites (physics, interaction, pace-fit, render-smoke,
 *     transient, structure-nbody)
 *   - All 26 CONSERVATION-LEDGER physics benchmarks
 *   - Consolidated facade smoke assertions (full-physics/facade-smoke.test.mjs)
 *   - Lensing sky-heading (<= 0.16 deg) and LUT byte-parity gates
 */
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const SUITES = [
  // Root demo suites.
  { tier: 'fast', name: 'physics (KNphysics unit)', file: 'test/physics.test.mjs' },
  { tier: 'fast', name: 'interaction (pointer helpers)', file: 'test/interaction.test.mjs' },
  { tier: 'fast', name: 'pace-fit (demo pacing + auto-fit)', file: 'test/pace-fit.test.mjs' },
  { tier: 'fast', name: 'render-smoke (Canvas2D branches)', file: 'test/render-smoke.test.mjs' },
  { tier: 'fast', name: 'transient (binary-event render)', file: 'test/transient.test.mjs' },
  { tier: 'slow', name: 'structure N-body acceptance', file: 'test/structure-nbody.test.mjs' },

  // High-fidelity core: conservation gate + consolidated facade smoke + sky gate.
  { tier: 'fast', name: 'full-physics benchmarks (CONSERVATION-LEDGER)', file: 'full-physics/run-benchmarks.mjs' },
  { tier: 'fast', name: 'full-physics facade smoke (consolidated)', file: 'full-physics/facade-smoke.test.mjs', args: ['--test'] },
  { tier: 'fast', name: 'lensing sky heading gate', file: 'full-physics/run-lensing-sky-sample.mjs' },
  { tier: 'fast', name: 'WASM lensing parity gate', file: 'full-physics/run-wasm-parity-sample.mjs' },
  { tier: 'fast', name: '3D disc lensing math gate', file: 'test/lensing-3d.test.mjs' },

  // Slow tier: real-resolution ray tracing + LUT byte-parity / ISCO gates.
  { tier: 'slow', name: 'sample: lensing (ray trace)', file: 'full-physics/run-lensing-sample.mjs' },
  { tier: 'slow', name: 'sample: deflection LUT (parity + ISCO)', file: 'full-physics/run-lensing-lut-sample.mjs' },

  // Manual benchmark tier (kept out of fast PR gate to avoid shared-runner jitter).
  { tier: 'bench', name: 'performance layer benchmark', file: 'full-physics/run-performance-benchmark.mjs' },
];

const argv = process.argv.slice(2);
const verbose = argv.includes('--verbose');
const tiers = argv.includes('--all') ? ['fast', 'slow']
  : argv.includes('--slow') ? ['slow']
  : argv.includes('--bench') ? ['bench']
  : ['fast'];
const plan = SUITES.filter((s) => tiers.includes(s.tier));

if (argv.includes('--list')) {
  for (const s of plan) console.log(`${s.tier}\t${s.file}\t${s.name}`);
  process.exit(0);
}

function runSuite(suite) {
  return new Promise((resolve) => {
    const started = Date.now();
    const nodeArgs = [...(suite.args || []), join(ROOT, suite.file)];
    const child = spawn(process.execPath, nodeArgs, { cwd: ROOT });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (code, signal) => {
      resolve({
        suite,
        code,
        signal,
        ok: code === 0,
        secs: ((Date.now() - started) / 1000).toFixed(1),
        out,
      });
    });
  });
}

const t0 = Date.now();
const concurrency = Math.min(plan.length, Math.max(2, availableParallelism() - 1));
const queue = plan.slice();
const results = [];

const workers = Array.from({ length: concurrency }, async () => {
  for (let suite = queue.shift(); suite; suite = queue.shift()) {
    const res = await runSuite(suite);
    results.push(res);
    const tag = res.ok ? 'PASS' : 'FAIL';
    console.log(`[${tag}] (${res.secs}s) [${suite.tier}] ${suite.name} — ${suite.file}`);
    if (!res.ok || verbose) {
      if (res.out.trim()) console.log(res.out.trimEnd());
    }
  }
});
await Promise.all(workers);

const failures = results.filter((r) => !r.ok);
const total = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\n${'='.repeat(60)}`);
if (failures.length) {
  console.log(`FAIL — ${failures.length}/${plan.length} suites failed in ${total}s (concurrency=${concurrency}):`);
  for (const f of failures) console.log(`  - ${f.suite.file} (exit ${f.code ?? f.signal})`);
  process.exit(1);
}
console.log(`PASS — ${plan.length}/${plan.length} suites passed in ${total}s (tiers: ${tiers.join(', ')}, concurrency=${concurrency})`);
