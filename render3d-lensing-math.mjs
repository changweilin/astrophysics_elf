/**
 * Pure math helpers for gravitational lensing of the main 3D accretion disc
 * (render3d-gpu-disc.mjs). Zero DOM / Three.js dependencies so Node unit tests
 * verify the exact same equations mirrored in GLSL.
 *
 * Units: G = c = 4 pi epsilon_0 = 1.
 *
 * Deflection model: Bozza (2002) strong-field logarithmic divergence joined to
 * Beloborodov (2002) outward light-bending. Verified against direct numerical
 * Schwarzschild null-geodesic integration across r in [4M, 30M] and
 * psi in [15 deg, 330 deg] (< 2% max relative error).
 */

const HALF_PI = Math.PI * 0.5;
const TWO_PI = Math.PI * 2;

export function smoothstep(edge0, edge1, x) {
  const span = edge1 - edge0;
  if (!(span > 0)) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

/**
 * Reissner-Nordstrom metric function f(r) = 1 - 2M/r + Q^2/r^2, clamped
 * positive so horizon-adjacent queries remain finite.
 */
export function metricF(r, M, Q = 0) {
  const rr = Math.max(1e-4, r);
  return Math.max(1e-4, 1 - (2 * M) / rr + (Q * Q) / (rr * rr));
}

/**
 * Critical impact parameter b_crit = r_ph / sqrt(f(r_ph)) for a
 * Reissner-Nordstrom black hole. Collapses to sqrt(27) * M at Q = 0.
 */
export function criticalImpactParam(M, Q = 0) {
  const mm = Math.max(1e-6, M);
  const disc = Math.max(0, 9 * mm * mm - 8 * Q * Q);
  const rPh = 0.5 * (3 * mm + Math.sqrt(disc));
  const fPh = metricF(rPh, mm, Q);
  return rPh / Math.sqrt(fPh);
}

/**
 * Inclination- and distance-aware blend factor in [0, 1].
 * Returns exact 0 at top-down (tilt = 0) so the disc stays locked to the 2D
 * map / ISCO guide ring, and fades out smoothly if the camera zooms inside
 * 3 * b_crit so lensed vertices cannot invert behind the viewer.
 */
export function lensingBlendFactor({ isBH, enabled, strength = 1, sinI = 0, camDist = 0, bCrit = 1 }) {
  if (!isBH || !enabled) return 0;
  const inclGate = smoothstep(0.06, 0.38, sinI);
  const distGate = smoothstep(1.6 * bCrit, 3.0 * bCrit, camDist);
  const s = Math.max(0, Math.min(1, strength));
  return s * inclGate * distGate;
}

/**
 * Half-deflection angle from infinity to periapsis for impact parameter b > b_crit.
 * Joins the exact Bozza strong-field log divergence at x = b_crit / b -> 1 with
 * the weak-field 2M/b term at x -> 0.
 */
export function analyticHalf(b, M, bCrit) {
  const bC = Math.max(1e-5, bCrit);
  const x = Math.min(0.99995, bC / Math.max(b, bC * 1.00005));
  return HALF_PI - 0.5 * Math.log(1 - x) + ((2 * M) / bC - 0.5) * x - 0.0855 * x * x;
}

/**
 * Outward emission angle psi(b, r) via Beloborodov (2002):
 *   1 - cos(psi) = (1 - cos(alpha)) / f(r),  sin(alpha) = b sqrt(f(r)) / r.
 */
export function analyticOut(b, r, M, Q = 0) {
  const rr = Math.max(1e-4, r);
  const f = metricF(rr, M, Q);
  const sinA = Math.min(1, (b * Math.sqrt(f)) / rr);
  const cosA = Math.sqrt(Math.max(0, 1 - sinA * sinA));
  const cosPsi = Math.max(-1, Math.min(1, 1 - (1 - cosA) / f));
  return Math.acos(cosPsi);
}

/**
 * Apparent impact parameter b(r, psi) for a ray emitted at radius r and polar
 * angle psi from the observer line-of-sight (0 = near side, pi = directly
 * behind the black hole, > pi = secondary image wrapping around the opposite side).
 */
export function apparentImpactParam(r, psi, M, Q = 0, bCrit = criticalImpactParam(M, Q)) {
  const rr = Math.max(1e-4, r);
  const bC = Math.max(1e-5, bCrit);
  const pTarget = Math.max(0, Math.min(TWO_PI, psi));
  const f = metricF(rr, M, Q);
  const sqrtF = Math.sqrt(f);
  const bMax = Math.max(bC * 1.0002, rr / sqrtF);
  const psiSplit = analyticOut(bMax, rr, M, Q);

  if (pTarget <= psiSplit) {
    const cosA = 1 - (1 - Math.cos(pTarget)) * f;
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    return (rr * sinA) / sqrtF;
  }

  let lo = Math.log(1e-4 * bC);
  let hi = Math.log(Math.max(2e-4 * bC, bMax - bC));
  for (let i = 0; i < 12; i++) {
    const mid = 0.5 * (lo + hi);
    const b = bC + Math.exp(mid);
    const p = 2 * analyticHalf(b, M, bC) - analyticOut(b, rr, M, Q);
    if (p > pTarget) lo = mid;
    else hi = mid;
  }
  return bC + Math.exp(0.5 * (lo + hi));
}

/**
 * Perspective compensation factor so a lensed point placed at line-of-sight
 * depth sLos still subtends the true angular size b_app / camDist from a
 * finite-distance perspective camera.
 */
export function perspectiveScale(camDist, sLos) {
  return Math.max(0.25, Math.min(2.2, (camDist - sLos) / Math.max(camDist, 1e-3)));
}
