import assert from 'node:assert/strict';
import {
  criticalImpactParam,
  lensingBlendFactor,
  analyticOut,
  apparentImpactParam,
  metricF,
  perspectiveScale,
} from '../render3d-lensing-math.mjs';

// Numerical Schwarzschild null-geodesic reference (M = 1, Q = 0).
function integrate(u0, u1, invB2, N = 1200) {
  let s = 0;
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const u = u1 - t * t * (u1 - u0);
    const f = invB2 - u * u * (1 - 2 * u);
    if (f <= 0) continue;
    s += (2 * t * (u1 - u0)) / Math.sqrt(f);
  }
  return s / N;
}

function turningU(b) {
  let lo = 0;
  let hi = 1 / 3;
  const target = 1 / (b * b);
  for (let i = 0; i < 50; i++) {
    const m = 0.5 * (lo + hi);
    if (m * m * (1 - 2 * m) < target) lo = m;
    else hi = m;
  }
  return 0.5 * (lo + hi);
}

function exactSchwarzschildB(r, psi) {
  const bCrit = Math.sqrt(27);
  const bMax = r / Math.sqrt(1 - 2 / r);
  const halfAtR = integrate(0, 1 / r, 1 / (bMax * bMax), 400);
  if (psi <= halfAtR) {
    let lo = 1e-5;
    let hi = bMax;
    for (let i = 0; i < 36; i++) {
      const m = 0.5 * (lo + hi);
      if (integrate(0, 1 / r, 1 / (m * m), 300) < psi) lo = m;
      else hi = m;
    }
    return 0.5 * (lo + hi);
  }
  let lo = bCrit + 1e-6;
  let hi = bMax;
  for (let i = 0; i < 36; i++) {
    const m = 0.5 * (lo + hi);
    const uP = turningU(m);
    const p = 2 * integrate(0, uP, 1 / (m * m), 300) - integrate(0, 1 / r, 1 / (m * m), 300);
    if (p > psi) lo = m;
    else hi = m;
  }
  return 0.5 * (lo + hi);
}

// 1. Accuracy vs numerical Schwarzschild geodesics (< 2.5% relative error).
const bCrit0 = criticalImpactParam(1, 0);
let maxRelErr = 0;
let worst = '';
for (const r of [6, 10, 20, 30]) {
  for (const deg of [30, 60, 90, 120, 150, 170, 180, 190, 210, 240, 270, 330]) {
    const psi = (deg * Math.PI) / 180;
    const ex = exactSchwarzschildB(r, psi);
    const fa = apparentImpactParam(r, psi, 1, 0, bCrit0);
    const rel = Math.abs(fa - ex) / ex;
    if (rel > maxRelErr) {
      maxRelErr = rel;
      worst = `r=${r} psi=${deg} ex=${ex.toFixed(3)} fa=${fa.toFixed(3)}`;
    }
  }
}
assert.ok(maxRelErr < 0.025, `max relative error ${(maxRelErr * 100).toFixed(2)}% >= 2.5% at ${worst}`);

// 2. Seam continuity across psiSplit (< 0.15 M jump).
for (const r of [6, 10, 20, 30]) {
  const f = metricF(r, 1, 0);
  const bMax = Math.max(bCrit0 * 1.0002, r / Math.sqrt(f));
  const psiSplit = analyticOut(bMax, r, 1, 0);
  const bLeft = apparentImpactParam(r, psiSplit - 1e-4, 1, 0, bCrit0);
  const bRight = apparentImpactParam(r, psiSplit + 1e-4, 1, 0, bCrit0);
  const jump = Math.abs(bRight - bLeft);
  assert.ok(jump < 0.15, `seam jump at r=${r} psiSplit=${psiSplit.toFixed(3)} was ${jump.toFixed(4)} M`);
}

// 3. Critical impact parameter: Schwarzschild value and monotonic decrease with Q.
assert.ok(Math.abs(bCrit0 - Math.sqrt(27)) < 1e-10, `expected sqrt(27), got ${bCrit0}`);
const bCrit04 = criticalImpactParam(1, 0.4);
const bCrit08 = criticalImpactParam(1, 0.8);
assert.ok(bCrit0 > bCrit04 && bCrit04 > bCrit08, `expected monotonic decrease with Q: ${bCrit0}, ${bCrit04}, ${bCrit08}`);

// 4. Inclination and distance blend factor.
assert.equal(lensingBlendFactor({ isBH: true, enabled: true, strength: 1, sinI: 0, camDist: 60, bCrit: bCrit0 }), 0);
assert.equal(lensingBlendFactor({ isBH: false, enabled: true, strength: 1, sinI: 0.9, camDist: 60, bCrit: bCrit0 }), 0);
assert.equal(lensingBlendFactor({ isBH: true, enabled: false, strength: 1, sinI: 0.9, camDist: 60, bCrit: bCrit0 }), 0);
const tiltedBlend = lensingBlendFactor({ isBH: true, enabled: true, strength: 1, sinI: Math.sin(1.35), camDist: 60, bCrit: bCrit0 });
assert.ok(tiltedBlend > 0.99, `expected tilted blend near 1, got ${tiltedBlend}`);
const closeBlend = lensingBlendFactor({ isBH: true, enabled: true, strength: 1, sinI: 0.95, camDist: 1.8 * bCrit0, bCrit: bCrit0 });
assert.ok(closeBlend > 0 && closeBlend < 0.25, `expected attenuated close blend, got ${closeBlend}`);

// 5. Far-side lift at tilt = 1.35 (psi = pi/2 + 1.35) clears the critical shadow radius.
const psiFar = Math.PI * 0.5 + 1.35;
for (const r of [6, 10, 20]) {
  const bFar = apparentImpactParam(r, psiFar, 1, 0, bCrit0);
  assert.ok(bFar > bCrit0, `expected far-side bApp > bCrit at r=${r}, got ${bFar} <= ${bCrit0}`);
}

// 6. Secondary image matches primary at psi = pi and stays outside bCrit for all physical psi in (0, pi].
for (const r of [6, 10, 20]) {
  const bPrimPi = apparentImpactParam(r, Math.PI, 1, 0, bCrit0);
  const bSecPi = apparentImpactParam(r, 2 * Math.PI - Math.PI, 1, 0, bCrit0);
  assert.ok(Math.abs(bPrimPi - bSecPi) < 1e-10, `expected exact match at psi=pi for r=${r}`);
  for (const deg of [15, 45, 90, 120, 135, 165, 180]) {
    const psi = (deg * Math.PI) / 180;
    const bSec = apparentImpactParam(r, 2 * Math.PI - psi, 1, 0, bCrit0);
    assert.ok(Number.isFinite(bSec) && bSec > bCrit0, `secondary image invalid at r=${r} psi=${deg}: ${bSec}`);
  }
}

// 7. Perspective compensation preserves apparent angular size bApp / d.
const bSample = 8.5;
const sLos = -10;
for (const d of [40, 80, 200]) {
  const p = perspectiveScale(d, sLos);
  const apparentAngle = (bSample * p) / (d - sLos);
  const exactAngle = bSample / d;
  assert.ok(Math.abs(apparentAngle - exactAngle) < 1e-10, `perspective mismatch at d=${d}: ${apparentAngle} vs ${exactAngle}`);
}

console.log(`PASS — lensing-3d.test.mjs (maxRelErr=${(maxRelErr * 100).toFixed(2)}% at ${worst})`);
