/* Consolidated fast-tier facade smoke suite for full-physics/.
 *
 * Replaces 8 separate child-process sample runners in test/run-all.mjs with one
 * in-process node:test file carrying real finite-number and contract assertions.
 * Individual run-*-sample.mjs scripts remain runnable for manual demos.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { KerrNewmanSimulator, geometrySummary, horizons, makeMassiveState } from "./kn-full-physics.mjs";
import { PhysicsEngine } from "./physics-engine.mjs";
import { findISCO, findPhotonCircularOrbit, solveCircularMassiveOrbit } from "./orbit-diagnostics.mjs";
import { integrateAdaptive } from "./adaptive-integrator.mjs";
import { tidalTensorDiagnostics } from "./tidal-tensor.mjs";
import { binaryInspiralProfile } from "./binary-inspiral.mjs";
import {
  boyerLindquistLikeFromCartesian,
  cartesianFromBoyerLindquist,
  equatorialCoordinateVelocity,
  integrateKerrSchildAdaptive,
  kerrSchildMetric,
  makeKerrSchildTimelikeState,
} from "./kerr-schild-geodesics.mjs";
import { listObjectTypes, seedObjectScenario } from "./object-library.mjs";
import { MHDJetEngine } from "./mhd-jet-engine.mjs";
import { photonRingSamples, redshiftFactor, traceCameraRays } from "./ray-tracing.mjs";
import { composeFalseColor, renderRayRadiance, sampleDiskBrightnessProfile, synchrotronEmissivity } from "./radiation-models.mjs";
import {
  createUnitScale,
  physicalizeGeometrySummary,
  physicalizeJetSnapshot,
  physicalizeObjectSpec,
  physicalizeTrajectoryResult,
} from "./units.mjs";

const PARAMS = { M: 1.5, Q: 0.25, a: 1.05, B: 0.45 };

test("simulator + geometry summary produce finite states", () => {
  const geom = geometrySummary(PARAMS);
  assert.ok(Number.isFinite(geom.horizons.rPlus) && geom.horizons.rPlus > PARAMS.M);

  const sim = new KerrNewmanSimulator(PARAMS, { stepSize: 0.02, escapeRadius: 90 });
  sim.addCircularOrbit({ name: "ship", kind: "ship", r: 8.5, prograde: true, radius: 0.015, binding: 8 });
  sim.addPhoton({ name: "photon", r: 18, theta: Math.PI / 2, phi: -0.4, direction: [-0.18, 0, 0.984] });
  const frames = sim.run({ steps: 200, stepSize: 0.02, recordEvery: 100 });
  const snap = sim.snapshot();

  assert.ok(frames.length >= 2);
  assert.ok(Number.isFinite(snap.lambda) && snap.lambda > 0);
  for (const p of snap.particles) {
    assert.ok(Number.isFinite(p.hamiltonianDrift), `${p.name} drift finite`);
  }
});

test("orbit diagnostics, adaptive integrator, and tidal tensor", () => {
  const p = { M: 1.5, Q: 0.35, a: 1.02, B: 0.5 };
  const iscoPro = findISCO(p, { prograde: true, samples: 120, rMax: 40 });
  const iscoRet = findISCO(p, { prograde: false, samples: 120, rMax: 40 });
  const phPro = findPhotonCircularOrbit(p, { prograde: true, samples: 120, rMax: 30 });
  const circ = solveCircularMassiveOrbit(p, { r: 8.2, prograde: true, chargeToMass: 0.12 });

  assert.ok(Number.isFinite(iscoPro.rISCO) && Number.isFinite(iscoRet.rISCO) && iscoPro.rISCO < iscoRet.rISCO);
  assert.ok(Number.isFinite(phPro.rPhoton) && phPro.rPhoton < iscoPro.rISCO);
  assert.ok(Number.isFinite(circ.energy) && Number.isFinite(circ.angularMomentumZ));

  const probe = makeMassiveState(p, { r: 7.2, theta: Math.PI / 2, velocity: [-0.03, 0, 0.42], chargeToMass: 0.12 });
  const run = integrateAdaptive(p, probe, { targetAffine: 8, initialStep: 0.04, maxStep: 0.08, recordEvery: 20 });
  assert.ok(run.acceptedSteps > 0 && Math.abs(run.hamiltonianDrift) < 1e-6);

  const tidal = tidalTensorDiagnostics(p, { r: 6.4, theta: Math.PI / 2, phi: 0 }, { radius: 0.58, binding: 0.85 });
  assert.ok(Number.isFinite(tidal.normalizedStress) && tidal.normalizedStress > 0);
});

test("binary inspiral Peters/PN profile scaling", () => {
  const eq = binaryInspiralProfile({ m1: 30, m2: 30, separationRg: 10, bandLowHz: 35, sweepSamples: 4 });
  const hi = binaryInspiralProfile({ m1: 60, m2: 0.6, separationRg: 10 });
  assert.ok(Number.isFinite(eq.atSeparation.orbitsToMerge) && eq.atSeparation.orbitsToMerge > 0);
  assert.ok(hi.atSeparation.orbitsToMerge > eq.atSeparation.orbitsToMerge * 5);
});

test("Kerr-Schild horizon-penetrating trajectory crosses r+", () => {
  const p = { M: 1.5, Q: 0.2, a: 0.82, B: 0.35 };
  const pos = cartesianFromBoyerLindquist(p, 7.2, Math.PI / 2, 0.35);
  const vel = equatorialCoordinateVelocity(0.35, -0.34, 0.18);
  const state = makeKerrSchildTimelikeState(p, { position: pos, velocity: vel, chargeToMass: 0.04 });
  const run = integrateKerrSchildAdaptive(p, state, {
    targetAffine: 10.1, initialStep: 0.035, minStep: 2e-5, maxStep: 0.06,
    absoluteTolerance: 1e-9, relativeTolerance: 1e-8, recordEvery: 60, singularityCutoff: 0.22,
  });
  const finalBL = boyerLindquistLikeFromCartesian(p, run.finalState.x, run.finalState.y, run.finalState.z);
  const h = horizons(p);
  const g = kerrSchildMetric(p, run.finalState.x, run.finalState.y, run.finalState.z);

  assert.equal(run.crossedOuterHorizon, true);
  assert.ok(finalBL.r < h.rPlus && Number.isFinite(g.H));
});

test("object library + dynamic MHD jet engine", () => {
  const p = { M: 1.5, Q: 0.3, a: 1.1, B: 0.62 };
  assert.ok(listObjectTypes().length >= 8);
  const sim = new KerrNewmanSimulator(p, { stepSize: 0.02, escapeRadius: 95 });
  seedObjectScenario(sim, "baselineLab");
  const jet = new MHDJetEngine(p, { zoneCount: 24, zMax: 120, dt: 0.04, seed: 424242 });
  for (let i = 0; i < 60; i++) {
    sim.step(0.02);
    jet.step({ accretionRate: 0.1, magneticField: p.B, massLoading: 0.01 }, 0.04);
  }
  const jSnap = jet.snapshot();
  assert.ok(Number.isFinite(jSnap.global.lorentzFactor) && jSnap.global.lorentzFactor >= 1);
  assert.ok(Number.isFinite(jSnap.global.openingAngleDeg) && jSnap.global.openingAngleDeg > 0);
});

test("rendering prep: camera rays, disc profile, redshift, synchrotron", () => {
  const p = { M: 1.5, Q: 0.22, a: 1.02, B: 0.48 };
  const camera = { r: 24, theta: Math.PI / 2 + 0.28, phi: 0.15, fovY: Math.PI / 6, localEnergy: 1 };
  const traced = traceCameraRays(p, camera, {
    width: 3, height: 3, targetAffine: 24, initialStep: 0.05, maxStep: 0.1, recordEvery: 6, escapeRadius: 70,
  });
  assert.equal(traced.traced.length, 9);
  const disc = { accretionRate: 0.08, outerR: 32, spectralIndex: 0.72, frequency: 1.4 };
  const rendered = renderRayRadiance(p, traced.traced[4], { disc, inclination: camera.theta });
  const rgb = composeFalseColor(rendered.observedIntensity, { exposure: 160, temperatureTint: 0.5 });
  assert.ok(Number.isFinite(rgb.r) && Number.isFinite(rgb.g) && Number.isFinite(rgb.b));

  const profile = sampleDiskBrightnessProfile(p, { ...disc, count: 8 });
  const ring = photonRingSamples(p, { cameraR: camera.r, count: 8 });
  const em = synchrotronEmissivity({ density: 0.001, poloidalB: 0.18, toroidalB: 0.32, gamma: 4.5, temperature: 0.9, opticalDepth: 0.35 }, { frequency: 2.2 });
  const center = traced.traced[4].result.finalState;
  const z = redshiftFactor(p, center, { position: { r: Math.max(center.r, 3.2), theta: center.theta }, localVelocity: [0, 0, 0.25] }, { position: { r: camera.r, theta: camera.theta } });
  assert.ok(profile.samples.length === 8 && Number.isFinite(ring.angularRadius));
  assert.ok(Number.isFinite(em.emissivity) && Number.isFinite(z.g));
});

test("PhysicsEngine facade + geometric-to-SI unit conversions", () => {
  const scale = createUnitScale({ params: PARAMS, physicalMassSolarMasses: 4.1e6 });
  const engine = new PhysicsEngine(PARAMS, { jetOptions: { zoneCount: 12, zMax: 60, dt: 0.04, seed: 515151 } });
  const geomSI = physicalizeGeometrySummary(scale, engine.geometry({ position: { r: 8.5, theta: Math.PI / 2 } }));
  const specSI = physicalizeObjectSpec(scale, "gasGiant");
  const traj = engine.integrateTrajectory(
    { name: "unit-traj", kind: "probe", r: 9.5, theta: Math.PI / 2, phi: 0.25, velocity: [-0.025, 0, 0.31] },
    { targetAffine: 4, initialStep: 0.04, maxStep: 0.08, recordEvery: 20 },
  );
  const trajSI = physicalizeTrajectoryResult(scale, traj);
  const jetSI = physicalizeJetSnapshot(scale, engine.updateJet({ accretionRate: 0.06, magneticField: PARAMS.B, massLoading: 0.008 }, { dt: 0.04 }));

  assert.ok(Number.isFinite(geomSI.horizonsSI.rPlusKilometers) && geomSI.horizonsSI.rPlusKilometers > 0);
  assert.ok(Number.isFinite(specSI.physical.radiusKilometers) && Number.isFinite(trajSI.result.affineSeconds));
  assert.ok(Number.isFinite(jetSI.globalSI.totalPowerWatts));
});
