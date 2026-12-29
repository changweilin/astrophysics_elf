/*
 * Adaptive Hamiltonian integrator for Kerr-Newman trajectories.
 *
 * The base physics core exposes a fixed-step RK4 method. This module adds a
 * Dormand-Prince RK45 stepper with local error control and invariant tracking.
 */

import {
  clamp,
  derivatives,
  hamiltonian,
  horizons,
  wrapAngle,
} from "./kn-full-physics.mjs";

const STATE_KEYS = ["t", "r", "theta", "phi", "Pt", "Pr", "Ptheta", "Pphi"];
const EPS = 1e-14;
const POLE_EPS = 1e-7;
const PI_MINUS_POLE = Math.PI - POLE_EPS;

function cloneState(state) {
  return { ...state };
}

function sanitizeDynamicState(state) {
  const next = { ...state };
  next.theta = clamp(next.theta, POLE_EPS, PI_MINUS_POLE);
  next.phi = wrapAngle(next.phi);
  return next;
}

// Reusable scratch state for intermediate Dormand-Prince stages so rk45Pair
// avoids allocating ~20 intermediate state objects & term arrays per step.
const _stage = {
  chargeToMass: 0,
  t: 0, r: 0, theta: 0, phi: 0,
  Pt: 0, Pr: 0, Ptheta: 0, Pphi: 0,
};

function interpolateState(left, right, fraction) {
  const f = clamp(fraction, 0, 1);
  const next = { ...left };
  for (const key of STATE_KEYS) next[key] = left[key] + (right[key] - left[key]) * f;
  next.theta = clamp(next.theta, POLE_EPS, PI_MINUS_POLE);
  next.phi = wrapAngle(next.phi);
  return next;
}

function maxScaledError(base, high, low, absoluteTolerance, relativeTolerance) {
  let worst = 0;
  for (let i = 0; i < 8; i++) {
    const key = STATE_KEYS[i];
    const b = base[key];
    const hi = high[key];
    const scale = absoluteTolerance + relativeTolerance * (Math.abs(b) > Math.abs(hi) ? Math.abs(b) : Math.abs(hi));
    const err = Math.abs(hi - low[key]) / (scale > EPS ? scale : EPS);
    if (err > worst) worst = err;
  }
  return worst;
}

export function rk45Pair(params, state, h) {
  const st = _stage;
  const t0 = state.t, r0 = state.r, th0 = state.theta, ph0 = state.phi;
  const Pt0 = state.Pt, Pr0 = state.Pr, Pth0 = state.Ptheta, Pph0 = state.Pphi;
  st.chargeToMass = state.chargeToMass ?? 0;

  const k1 = derivatives(params, state);

  // Stage 2
  const a21 = h * (1 / 5);
  st.t = t0 + a21 * k1.t;
  st.r = r0 + a21 * k1.r;
  st.theta = clamp(th0 + a21 * k1.theta, POLE_EPS, PI_MINUS_POLE);
  st.phi = wrapAngle(ph0 + a21 * k1.phi);
  st.Pt = Pt0 + a21 * k1.Pt;
  st.Pr = Pr0 + a21 * k1.Pr;
  st.Ptheta = Pth0 + a21 * k1.Ptheta;
  st.Pphi = Pph0 + a21 * k1.Pphi;
  const k2 = derivatives(params, st);

  // Stage 3
  const a31 = h * (3 / 40), a32 = h * (9 / 40);
  st.t = t0 + a31 * k1.t + a32 * k2.t;
  st.r = r0 + a31 * k1.r + a32 * k2.r;
  st.theta = clamp(th0 + a31 * k1.theta + a32 * k2.theta, POLE_EPS, PI_MINUS_POLE);
  st.phi = wrapAngle(ph0 + a31 * k1.phi + a32 * k2.phi);
  st.Pt = Pt0 + a31 * k1.Pt + a32 * k2.Pt;
  st.Pr = Pr0 + a31 * k1.Pr + a32 * k2.Pr;
  st.Ptheta = Pth0 + a31 * k1.Ptheta + a32 * k2.Ptheta;
  st.Pphi = Pph0 + a31 * k1.Pphi + a32 * k2.Pphi;
  const k3 = derivatives(params, st);

  // Stage 4
  const a41 = h * (44 / 45), a42 = h * (-56 / 15), a43 = h * (32 / 9);
  st.t = t0 + a41 * k1.t + a42 * k2.t + a43 * k3.t;
  st.r = r0 + a41 * k1.r + a42 * k2.r + a43 * k3.r;
  st.theta = clamp(th0 + a41 * k1.theta + a42 * k2.theta + a43 * k3.theta, POLE_EPS, PI_MINUS_POLE);
  st.phi = wrapAngle(ph0 + a41 * k1.phi + a42 * k2.phi + a43 * k3.phi);
  st.Pt = Pt0 + a41 * k1.Pt + a42 * k2.Pt + a43 * k3.Pt;
  st.Pr = Pr0 + a41 * k1.Pr + a42 * k2.Pr + a43 * k3.Pr;
  st.Ptheta = Pth0 + a41 * k1.Ptheta + a42 * k2.Ptheta + a43 * k3.Ptheta;
  st.Pphi = Pph0 + a41 * k1.Pphi + a42 * k2.Pphi + a43 * k3.Pphi;
  const k4 = derivatives(params, st);

  // Stage 5
  const a51 = h * (19372 / 6561), a52 = h * (-25360 / 2187), a53 = h * (64448 / 6561), a54 = h * (-212 / 729);
  st.t = t0 + a51 * k1.t + a52 * k2.t + a53 * k3.t + a54 * k4.t;
  st.r = r0 + a51 * k1.r + a52 * k2.r + a53 * k3.r + a54 * k4.r;
  st.theta = clamp(th0 + a51 * k1.theta + a52 * k2.theta + a53 * k3.theta + a54 * k4.theta, POLE_EPS, PI_MINUS_POLE);
  st.phi = wrapAngle(ph0 + a51 * k1.phi + a52 * k2.phi + a53 * k3.phi + a54 * k4.phi);
  st.Pt = Pt0 + a51 * k1.Pt + a52 * k2.Pt + a53 * k3.Pt + a54 * k4.Pt;
  st.Pr = Pr0 + a51 * k1.Pr + a52 * k2.Pr + a53 * k3.Pr + a54 * k4.Pr;
  st.Ptheta = Pth0 + a51 * k1.Ptheta + a52 * k2.Ptheta + a53 * k3.Ptheta + a54 * k4.Ptheta;
  st.Pphi = Pph0 + a51 * k1.Pphi + a52 * k2.Pphi + a53 * k3.Pphi + a54 * k4.Pphi;
  const k5 = derivatives(params, st);

  // Stage 6
  const a61 = h * (9017 / 3168), a62 = h * (-355 / 33), a63 = h * (46732 / 5247), a64 = h * (49 / 176), a65 = h * (-5103 / 18656);
  st.t = t0 + a61 * k1.t + a62 * k2.t + a63 * k3.t + a64 * k4.t + a65 * k5.t;
  st.r = r0 + a61 * k1.r + a62 * k2.r + a63 * k3.r + a64 * k4.r + a65 * k5.r;
  st.theta = clamp(th0 + a61 * k1.theta + a62 * k2.theta + a63 * k3.theta + a64 * k4.theta + a65 * k5.theta, POLE_EPS, PI_MINUS_POLE);
  st.phi = wrapAngle(ph0 + a61 * k1.phi + a62 * k2.phi + a63 * k3.phi + a64 * k4.phi + a65 * k5.phi);
  st.Pt = Pt0 + a61 * k1.Pt + a62 * k2.Pt + a63 * k3.Pt + a64 * k4.Pt + a65 * k5.Pt;
  st.Pr = Pr0 + a61 * k1.Pr + a62 * k2.Pr + a63 * k3.Pr + a64 * k4.Pr + a65 * k5.Pr;
  st.Ptheta = Pth0 + a61 * k1.Ptheta + a62 * k2.Ptheta + a63 * k3.Ptheta + a64 * k4.Ptheta + a65 * k5.Ptheta;
  st.Pphi = Pph0 + a61 * k1.Pphi + a62 * k2.Pphi + a63 * k3.Pphi + a64 * k4.Pphi + a65 * k5.Pphi;
  const k6 = derivatives(params, st);

  // 5th-order solution (high)
  const b1 = h * (35 / 384), b3 = h * (500 / 1113), b4 = h * (125 / 192), b5 = h * (-2187 / 6784), b6 = h * (11 / 84);
  const high = {
    ...state,
    t: t0 + b1 * k1.t + b3 * k3.t + b4 * k4.t + b5 * k5.t + b6 * k6.t,
    r: r0 + b1 * k1.r + b3 * k3.r + b4 * k4.r + b5 * k5.r + b6 * k6.r,
    theta: clamp(th0 + b1 * k1.theta + b3 * k3.theta + b4 * k4.theta + b5 * k5.theta + b6 * k6.theta, POLE_EPS, PI_MINUS_POLE),
    phi: wrapAngle(ph0 + b1 * k1.phi + b3 * k3.phi + b4 * k4.phi + b5 * k5.phi + b6 * k6.phi),
    Pt: Pt0 + b1 * k1.Pt + b3 * k3.Pt + b4 * k4.Pt + b5 * k5.Pt + b6 * k6.Pt,
    Pr: Pr0 + b1 * k1.Pr + b3 * k3.Pr + b4 * k4.Pr + b5 * k5.Pr + b6 * k6.Pr,
    Ptheta: Pth0 + b1 * k1.Ptheta + b3 * k3.Ptheta + b4 * k4.Ptheta + b5 * k5.Ptheta + b6 * k6.Ptheta,
    Pphi: Pph0 + b1 * k1.Pphi + b3 * k3.Pphi + b4 * k4.Pphi + b5 * k5.Pphi + b6 * k6.Pphi,
  };

  const k7 = derivatives(params, high);

  // 4th-order embedded solution (low)
  const e1 = h * (5179 / 57600), e3 = h * (7571 / 16695), e4 = h * (393 / 640), e5 = h * (-92097 / 339200), e6 = h * (187 / 2100), e7 = h * (1 / 40);
  const low = {
    ...state,
    t: t0 + e1 * k1.t + e3 * k3.t + e4 * k4.t + e5 * k5.t + e6 * k6.t + e7 * k7.t,
    r: r0 + e1 * k1.r + e3 * k3.r + e4 * k4.r + e5 * k5.r + e6 * k6.r + e7 * k7.r,
    theta: clamp(th0 + e1 * k1.theta + e3 * k3.theta + e4 * k4.theta + e5 * k5.theta + e6 * k6.theta + e7 * k7.theta, POLE_EPS, PI_MINUS_POLE),
    phi: wrapAngle(ph0 + e1 * k1.phi + e3 * k3.phi + e4 * k4.phi + e5 * k5.phi + e6 * k6.phi + e7 * k7.phi),
    Pt: Pt0 + e1 * k1.Pt + e3 * k3.Pt + e4 * k4.Pt + e5 * k5.Pt + e6 * k6.Pt + e7 * k7.Pt,
    Pr: Pr0 + e1 * k1.Pr + e3 * k3.Pr + e4 * k4.Pr + e5 * k5.Pr + e6 * k6.Pr + e7 * k7.Pr,
    Ptheta: Pth0 + e1 * k1.Ptheta + e3 * k3.Ptheta + e4 * k4.Ptheta + e5 * k5.Ptheta + e6 * k6.Ptheta + e7 * k7.Ptheta,
    Pphi: Pph0 + e1 * k1.Pphi + e3 * k3.Pphi + e4 * k4.Pphi + e5 * k5.Pphi + e6 * k6.Pphi + e7 * k7.Pphi,
  };

  return { high, low, stages: [k1, k2, k3, k4, k5, k6, k7] };
}

export function adaptiveStep(params, state, options = {}) {
  const absoluteTolerance = options.absoluteTolerance ?? 1e-9;
  const relativeTolerance = options.relativeTolerance ?? 1e-8;
  const minStep = options.minStep ?? 1e-6;
  const maxStep = options.maxStep ?? 0.1;
  const safety = options.safety ?? 0.9;
  const maxAttempts = options.maxAttempts ?? 24;
  const stopAtHorizon = options.stopAtHorizon ?? true;
  const horizonBuffer = options.horizonBuffer ?? 1e-3;
  const horizon = horizons(params);
  const horizonStop = !horizon.naked ? horizon.rPlus + horizonBuffer : 1e-3;
  let h = clamp(Math.abs(options.stepSize ?? 0.02), minStep, maxStep);
  let attempts = 0;

  while (attempts < maxAttempts) {
    attempts += 1;
    try {
      const pair = rk45Pair(params, state, h);
      if (stopAtHorizon && state.r > horizonStop && pair.high.r <= horizonStop) {
        const fraction = (state.r - horizonStop) / Math.max(state.r - pair.high.r, EPS);
        const terminal = interpolateState(state, pair.high, fraction);
        terminal.r = horizonStop;
        const initialHamiltonian = state.initialHamiltonian ?? hamiltonian(params, state);
        const finalHamiltonian = state.lastHamiltonian ?? hamiltonian(params, state);
        return {
          accepted: true,
          terminalStatus: horizon.naked ? "singularity" : "captured",
          coordinateGuard: horizon.naked ? "singularity-cutoff" : "outer-horizon",
          state: {
            ...terminal,
            initialHamiltonian,
            lastHamiltonian: finalHamiltonian,
            hamiltonianDrift: finalHamiltonian - initialHamiltonian,
            hamiltonianReliable: false,
          },
          errorNorm: 0,
          usedStep: h * clamp(fraction, 0, 1),
          suggestedStep: minStep,
          attempts,
          rejectedSteps: attempts - 1,
        };
      }
      const errorNorm = maxScaledError(state, pair.high, pair.low, absoluteTolerance, relativeTolerance);
      const accepted = errorNorm <= 1;
      const factor = errorNorm <= EPS
        ? 4
        : clamp(safety * errorNorm ** (-1 / 5), 0.2, 4);
      const suggestedStep = clamp(h * factor, minStep, maxStep);

      if (accepted) {
        const initialHamiltonian = state.initialHamiltonian ?? hamiltonian(params, state);
        const finalHamiltonian = hamiltonian(params, pair.high);
        return {
          accepted: true,
          state: {
            ...pair.high,
            initialHamiltonian,
            lastHamiltonian: finalHamiltonian,
            hamiltonianDrift: finalHamiltonian - initialHamiltonian,
          },
          errorNorm,
          usedStep: h,
          suggestedStep,
          attempts,
          rejectedSteps: attempts - 1,
        };
      }

      h = suggestedStep;
    } catch (error) {
      if (h <= minStep * (1 + 1e-9)) {
        return {
          accepted: false,
          state,
          errorNorm: Infinity,
          usedStep: h,
          suggestedStep: h,
          attempts,
          rejectedSteps: attempts,
          error,
        };
      }
      h = Math.max(minStep, h * 0.25);
    }
  }

  return {
    accepted: false,
    state,
    errorNorm: Infinity,
    usedStep: h,
    suggestedStep: h,
    attempts,
    rejectedSteps: attempts,
    error: new Error("Adaptive step failed to converge."),
  };
}

function statusAfterStep(params, state, escapeRadius) {
  const h = horizons(params);
  if (!h.naked && state.r <= h.rPlus) return "captured";
  if (h.naked && state.r <= 1e-3) return "singularity";
  if (state.r >= escapeRadius) return "escaped";
  return "active";
}

export function integrateAdaptive(params, initialState, options = {}) {
  let state = sanitizeDynamicState(cloneState(initialState));
  state.initialHamiltonian = state.initialHamiltonian ?? hamiltonian(params, state);
  state.lastHamiltonian = state.initialHamiltonian;
  state.hamiltonianDrift = 0;

  const targetAffine = options.targetAffine ?? 20;
  const escapeRadius = options.escapeRadius ?? 100;
  const recordEvery = Math.max(1, options.recordEvery ?? 20);
  const maxSteps = options.maxSteps ?? 200000;
  let affine = 0;
  let stepSize = options.initialStep ?? options.stepSize ?? 0.02;
  let acceptedSteps = 0;
  let rejectedSteps = 0;
  const frames = [];
  const events = [];

  for (let i = 0; i < maxSteps && affine < targetAffine; i++) {
    const remaining = targetAffine - affine;
    const result = adaptiveStep(params, state, {
      ...options,
      stepSize: Math.min(stepSize, remaining),
    });
    rejectedSteps += result.rejectedSteps;
    if (!result.accepted) {
      events.push({
        affine,
        type: "integration-failed",
        message: result.error?.message ?? "Adaptive step failed.",
      });
      break;
    }

    state = result.state;
    affine += result.usedStep;
    stepSize = result.suggestedStep;
    acceptedSteps += 1;

    const status = result.terminalStatus ?? statusAfterStep(params, state, escapeRadius);
    if (acceptedSteps % recordEvery === 0 || status !== "active" || affine >= targetAffine) {
      frames.push({
        affine,
        status,
        r: state.r,
        theta: state.theta,
        phi: state.phi,
        t: state.t,
        energy: -state.Pt,
        angularMomentumZ: state.Pphi,
        // Non-conserved momenta, recorded so downstream consumers can reconstruct
        // the local 4-momentum at an interpolated crossing (e.g. the lensing disc
        // plunging-region redshift, which needs P_r where u^r != 0).
        Pr: state.Pr,
        Ptheta: state.Ptheta,
        hamiltonian: state.lastHamiltonian,
        hamiltonianDrift: state.hamiltonianDrift,
        errorNorm: result.errorNorm,
        usedStep: result.usedStep,
        coordinateGuard: result.coordinateGuard,
      });
    }

    if (status !== "active") {
      events.push({
        affine,
        type: status,
        message: `Trajectory became ${status}.`,
      });
      break;
    }
  }

  return {
    finalState: state,
    affine,
    acceptedSteps,
    rejectedSteps,
    frames,
    events,
    finalHamiltonian: state.lastHamiltonian,
    hamiltonianDrift: state.hamiltonianDrift,
  };
}

export function advanceParticleAdaptive(params, particle, targetAffine, options = {}) {
  const result = integrateAdaptive(params, particle, {
    ...options,
    targetAffine,
  });
  for (const key of STATE_KEYS) particle[key] = result.finalState[key];
  particle.initialHamiltonian = result.finalState.initialHamiltonian;
  particle.lastHamiltonian = result.finalState.lastHamiltonian;
  particle.hamiltonianDrift = result.finalState.hamiltonianDrift;
  return result;
}
