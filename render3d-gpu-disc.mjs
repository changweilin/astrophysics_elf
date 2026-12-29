/**
 * Relativistic accretion disc — Phase 2 of GPU-RENDER-PLAN.md.
 *
 * A shader-driven annulus that takes over the *look* of the `disc` point pool
 * while the GPU layer is installed. The pool itself keeps running untouched:
 * it still owns accretion, capture, mDot and the reconnection flares, and it
 * comes straight back the moment the layer is turned off. Only the appearance
 * moves here, which is why `render3d.mjs` still has a zero diff.
 *
 * Redshift is the standard no-bending disc model, exact for equatorial
 * circular geodesics in Kerr:
 *
 *   Omega = s sqrt(M) / (r^3/2 + |a| sqrt(M))            prograde w.r.t. spin
 *   u^t   = (r^3/2 + |a| sqrt(M))
 *           / sqrt(r^3 - 3 M r^2 + 2 |a| sqrt(M) r^3/2)
 *   b     = x n_y - y n_x                   photon impact parameter L/E
 *   g     = 1 / (u^t (1 - Omega b))         nu_obs / nu_em
 *
 * Face-on (b = 0, a = 0) this collapses to g = sqrt(1 - 3M/r), the textbook
 * circular-orbit redshift, and edge-on it produces the one-sided Doppler
 * beaming. The u^t denominator vanishes at the *photon* orbit, which is always
 * inside the prograde ISCO, so the expression stays finite everywhere the disc
 * actually exists.
 *
 * Light bending is included in the vertex stage via the Bozza-Beloborodov
 * composite deflection (render3d-lensing-math.mjs): when the camera tilts off
 * the spin axis, the far side of the disc arches over the shadow and a muted
 * secondary under-ring wraps beneath it. At top-down (tilt = 0) the blend
 * factor is exactly 0 so the disc stays locked to the 2D map and ISCO ring.
 *
 * Emission is Novikov-Thorne: T(r) ~ r^-3/4 (1 - sqrt(r_in/r))^1/4, which
 * vanishes at the inner edge and peaks at (49/36) r_in. Colour and brightness
 * are both driven by the *observed* temperature g*T, so the approaching side
 * runs blue and bright and the receding side red and dim out of one quantity
 * rather than two tuned ones.
 */

import * as THREE from './vendor/three.module.js';
import { criticalImpactParam, lensingBlendFactor } from './render3d-lensing-math.mjs';

const RADIAL = 160;
const ANGULAR = 256;
const SEC_RADIAL = 80;
const SEC_ANGULAR = 128;
const TWO_PI = Math.PI * 2;

export const DISC = {
  enabled: true,
  // I_obs = g^gExp I_em. 4 is the bolometric Liouville result and the right
  // default for a blackbody disc; the monochromatic power-law form in the plan
  // doc, g^(3+alpha), is this knob set to 3 + alpha.
  gExp: 4.0,
  brightness: 0.45,
  turbulence: 0.55,
  // Scale height h = flare * r. Same constant the point pool uses for its own
  // flaring, so the two agree if both are drawn.
  flare: 0.055,
  // Palette mapping only, NOT physics: the LUT is indexed by
  // (T_obs/T_peak)^colorGamma. At 1.0 the whole surface collapses into the
  // blue end of the ramp, because a Novikov-Thorne disc really is near its
  // peak temperature over most of its area. 2.5 spreads the existing ramp
  // across the visible annulus instead.
  colorGamma: 2.5,
  // Display clamp on the final intensity, so a near-edge-on blueshift cannot
  // hand the bloom pass an arbitrarily large value. Physics is unclamped up
  // to here.
  maxIntensity: 6.0,
  // How fast the ramp gives up its chroma at the hot end. The shared ramp in
  // render3d.mjs runs to oklch(0.95 0.20 230) — a saturated cyan that the
  // point pool never actually reached, because its index is 1 - r/22 and tops
  // out near 0.73. Driving the index from real temperature does reach it, and
  // it reads as neon. A blackbody's chromaticity converges to blue-white as it
  // heats rather than saturating further, so the excess is carried as
  // desaturation. 0 keeps the raw ramp.
  hotDesat: 1.1,
  // Leave the point pool drawing on top of the surface.
  showPoints: false,
  // Main 3D view gravitational lensing (render3d-lensing-math.mjs).
  lensing: true,
  lensingStrength: 1.0,
  secondaryImage: true,
  secondaryBrightness: 0.36,
};

// ── Shared GLSL ──────────────────────────────────────────────────────────────
// 3D value noise: the disc has to tile seamlessly in azimuth, so the field is
// sampled on a cylinder — (cos psi, sin psi) around, log r along — which a 2D
// noise cannot do without a visible seam at phi = 0.
export const NOISE_GLSL = `
  float hash13(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
  }
  float vnoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i),                  n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0,1.0,0.0)), n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0,0.0,1.0)), n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0,1.0,1.0)), n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
               mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }
  float fbm3(vec3 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 3; i++) { s += a * vnoise(p); p *= 2.07; a *= 0.5; }
    return s;
  }
  // Domain warp: sampling the field at a position pushed around by a lower
  // frequency copy of itself is what turns bland fbm into filaments and
  // reconnection sheets. One octave for the warp keeps this at six noise
  // lookups per fragment instead of twenty-four.
  float turb(vec3 p) {
    vec3 w = vec3(vnoise(p * 0.7 + 11.3),
                  vnoise(p * 0.7 + 47.9),
                  vnoise(p * 0.7 + 93.1)) - 0.5;
    return fbm3(p + w * 1.5);
  }
`;

// Keplerian geometry, shared by both stages so the vertex displacement and the
// fragment shading agree on where a given patch of gas is.
const ORBIT_GLSL = `
  uniform float uRin, uRout, uM, uAabs, uSpin, uTime;
  float omegaAt(float r) {
    return uSpin * sqrt(uM) / (pow(r, 1.5) + uAabs * sqrt(uM));
  }
  // Noise sample point for radius r and azimuth phi, sheared by the orbit.
  // Because Omega falls with r, the same pattern winds itself into trailing
  // spirals with no explicit spiral term anywhere.
  vec3 gasPoint(float r, float phi) {
    float psi = phi - omegaAt(r) * uTime;
    return vec3(cos(psi), sin(psi), 0.0) * 2.4
         + vec3(0.0, 0.0, log(r / uRin) * 3.1);
  }
`;

// Mirrors render3d-lensing-math.mjs (Bozza strong-field + Beloborodov outward).
const LENSING_GLSL = `
  float metricF(float r, float M, float Q) {
    float rr = max(r, 1e-4);
    return max(1e-4, 1.0 - (2.0 * M) / rr + (Q * Q) / (rr * rr));
  }
  float analyticHalf(float b, float M, float bC) {
    float safeBc = max(bC, 1e-5);
    float x = min(0.99995, safeBc / max(b, safeBc * 1.00005));
    return 1.5707963267948966 - 0.5 * log(1.0 - x) + ((2.0 * M) / safeBc - 0.5) * x - 0.0855 * x * x;
  }
  float analyticOut(float b, float r, float M, float Q) {
    float rr = max(r, 1e-4);
    float f = metricF(rr, M, Q);
    float sinA = min(1.0, b * sqrt(f) / rr);
    float cosA = sqrt(max(0.0, 1.0 - sinA * sinA));
    float cosPsi = clamp(1.0 - (1.0 - cosA) / f, -1.0, 1.0);
    return acos(cosPsi);
  }
  float lensingImpactParam(float r, float psi, float M, float Q, float bC) {
    float rr = max(r, 1e-4);
    float safeBc = max(bC, 1e-5);
    float pTarget = clamp(psi, 0.0, 6.283185307179586);
    float f = metricF(rr, M, Q);
    float sqrtF = sqrt(f);
    float bMax = max(safeBc * 1.0002, rr / sqrtF);
    float psiSplit = analyticOut(bMax, rr, M, Q);
    if (pTarget <= psiSplit) {
      float cosA = 1.0 - (1.0 - cos(pTarget)) * f;
      float sinA = sqrt(max(0.0, 1.0 - cosA * cosA));
      return rr * sinA / sqrtF;
    }
    float lo = log(1e-4 * safeBc);
    float hi = log(max(2e-4 * safeBc, bMax - safeBc));
    for (int i = 0; i < 12; i++) {
      float mid = 0.5 * (lo + hi);
      float b = safeBc + exp(mid);
      float p = 2.0 * analyticHalf(b, M, safeBc) - analyticOut(b, rr, M, Q);
      if (p > pTarget) lo = mid;
      else hi = mid;
    }
    return safeBc + exp(0.5 * (lo + hi));
  }
`;

// ── Geometry ─────────────────────────────────────────────────────────────────
// `position` carries (u, v) parameters, not coordinates: the vertex shader
// places every vertex from uRin/uRout, so the mesh survives any change of
// mass, spin or charge without a rebuild.
function annulusGeometry(radial, angular) {
  const rows = radial + 1, cols = angular + 1;
  const pos = new Float32Array(rows * cols * 3);
  let k = 0;
  for (let i = 0; i < rows; i++) {
    const u = i / radial;
    for (let j = 0; j < cols; j++) { pos[k++] = u; pos[k++] = j / angular; pos[k++] = 0; }
  }
  const idx = new Uint32Array(radial * angular * 6);
  let m = 0;
  for (let i = 0; i < radial; i++) {
    for (let j = 0; j < angular; j++) {
      const a = i * cols + j, b = a + 1, c = a + cols, d = c + 1;
      idx[m++] = a; idx[m++] = c; idx[m++] = b;
      idx[m++] = b; idx[m++] = c; idx[m++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// ── Colour ramp ──────────────────────────────────────────────────────────────
let _lut = null;
function lutTexture() {
  if (_lut) return _lut;
  const c = document.createElement('canvas');
  c.width = 64; c.height = 1;
  const g = c.getContext('2d');
  for (let i = 0; i < 64; i++) {
    const t = i / 63;
    // Same ramp as discLUT() in render3d.mjs, so the surface and the point
    // pool agree on what a given temperature looks like.
    g.fillStyle = `oklch(${0.55 + t * 0.4} ${0.12 + t * 0.08} ${30 + t * 200})`;
    g.fillRect(i, 0, 1, 1);
  }
  _lut = new THREE.CanvasTexture(c);
  // 8-bit RGBA plus SRGBColorSpace gets an SRGB8_ALPHA8 internal format, so the
  // sampler decodes to linear in hardware — which is the space this whole layer
  // works in. A render *target*'s colorSpace is ignored in r169; an ordinary
  // texture's is honoured. See GPU-RENDER-PLAN.md.
  _lut.colorSpace = THREE.SRGBColorSpace;
  _lut.minFilter = _lut.magFilter = THREE.LinearFilter;
  _lut.wrapS = _lut.wrapT = THREE.ClampToEdgeWrapping;
  _lut.generateMipmaps = false;
  return _lut;
}

// ── Material ─────────────────────────────────────────────────────────────────
function discMaterial(isSecondary) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uRin: { value: 6 }, uRout: { value: 26 },
      uM: { value: 1 }, uQ: { value: 0 }, uAabs: { value: 0 }, uSpin: { value: 1 },
      uTime: { value: 0 },
      uObs: { value: new THREE.Vector3(0, 0, 1) },
      uBcrit: { value: Math.sqrt(27) },
      uCamDist: { value: 80 },
      uLensBlend: { value: 0 },
      uImageSign: { value: isSecondary ? -1.0 : 1.0 },
      uSecGain: { value: DISC.secondaryBrightness },
      uTnorm: { value: 1 },
      uRel: { value: 1 },
      uGExp: { value: DISC.gExp },
      uBright: { value: DISC.brightness },
      uTurb: { value: DISC.turbulence },
      uFlare: { value: DISC.flare },
      uGamma: { value: DISC.colorGamma },
      uMaxI: { value: DISC.maxIntensity },
      uDesat: { value: DISC.hotDesat },
      uLUT: { value: lutTexture() },
    },
    vertexShader: `
      ${NOISE_GLSL}
      ${ORBIT_GLSL}
      ${LENSING_GLSL}
      uniform vec3 uObs;
      uniform float uQ, uBcrit, uCamDist, uLensBlend, uImageSign;
      uniform float uFlare, uTurb;
      varying float vU;
      varying float vR;
      varying vec2 vXY;
      varying float vLensedBScale;
      varying float vBApp;
      void main() {
        vU = position.x;
        float phi = position.y * 6.283185307179586;
        // Logarithmic radial spacing: constant resolution per e-fold, which
        // puts the tessellation where the gradients are — the inner edge.
        float r = uRin * pow(uRout / uRin, vU);
        vR = r;
        vXY = vec2(cos(phi), sin(phi)) * r;
        // Flared scale height h = uFlare * r, corrugated by the same field the
        // fragment stage shades with so the warp and the filaments line up.
        float z = uFlare * r * (turb(gasPoint(r, phi) * 0.6) - 0.5) * 2.0 * uTurb;
        vec3 pFlat = vec3(vXY, z);
        float sLos = dot(pFlat, uObs);
        vec3 pPerp = pFlat - sLos * uObs;
        float bFlat = length(pPerp);
        vec3 pFinal = pFlat;
        vLensedBScale = 1.0;
        vBApp = bFlat;
        if (uLensBlend > 0.001) {
          vec3 skyUpRaw = vec3(0.0, 0.0, 1.0) - uObs.z * uObs;
          float skyUpLen = length(skyUpRaw);
          vec3 skyUp = skyUpLen > 1e-4 ? skyUpRaw / skyUpLen : vec3(0.0, 1.0, 0.0);
          vec3 uPerp = bFlat > 1e-4 ? pPerp / bFlat : skyUp;
          float cosPsi = clamp(sLos / max(length(pFlat), 1e-4), -1.0, 1.0);
          float psi = acos(cosPsi);
          float sinI = length(uObs.xy);
          vec3 spinRaw = cross(vec3(0.0, 0.0, 1.0), uObs);
          float spinLen = length(spinRaw);
          vec3 eSpin = spinLen > 1e-3 ? spinRaw / spinLen : vec3(1.0, 0.0, 0.0);
          if (uImageSign > 0.0) {
            float bApp = lensingImpactParam(r, psi, uM, uQ, uBcrit);
            float persp = clamp((uCamDist - sLos) / max(uCamDist, 1e-3), 0.25, 2.2);
            float bWorld = mix(bFlat, bApp * persp, uLensBlend);
            float spinShift = -uSpin * uAabs * 1.4 * sinI * (uBcrit / max(bApp, uBcrit)) * uLensBlend * persp;
            pFinal = sLos * uObs + uPerp * bWorld + eSpin * spinShift;
            vLensedBScale = mix(1.0, bApp / max(bFlat, 0.05 * r), uLensBlend);
            vBApp = bApp;
          } else {
            float psiSec = 6.283185307179586 - psi;
            float bSec = lensingImpactParam(r, psiSec, uM, uQ, uBcrit);
            float sLosSec = min(sLos, -0.5 * uRin);
            float perspSec = clamp((uCamDist - sLosSec) / max(uCamDist, 1e-3), 0.25, 2.2);
            float spinShiftSec = -uSpin * uAabs * 1.4 * sinI * (uBcrit / max(bSec, uBcrit)) * uLensBlend * perspSec;
            pFinal = sLosSec * uObs - uPerp * (bSec * perspSec) + eSpin * spinShiftSec;
            vLensedBScale = -(bSec / max(bFlat, 0.05 * r));
            vBApp = bSec;
          }
        }
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pFinal, 1.0);
      }
    `,
    fragmentShader: `
      ${NOISE_GLSL}
      ${ORBIT_GLSL}
      uniform vec3 uObs;
      uniform float uBcrit, uLensBlend, uImageSign, uSecGain;
      uniform float uTnorm, uRel, uGExp, uBright, uTurb, uGamma, uMaxI, uDesat;
      uniform sampler2D uLUT;
      varying float vU;
      varying float vR;
      varying vec2 vXY;
      varying float vLensedBScale;
      varying float vBApp;

      void main() {
        float r = vR;

        // Novikov-Thorne temperature, normalised by its own peak on the CPU.
        // The (1 - sqrt(rin/r))^1/4 factor is the zero-torque inner boundary:
        // it is why a real disc has a dark rim rather than a bright one.
        float Tem = pow(r, -0.75) * pow(max(1.0 - sqrt(uRin / r), 0.0), 0.25) / uTnorm;

        // Exact Kerr equatorial circular geodesic (see the file header).
        float sqM = sqrt(uM);
        float r15 = pow(r, 1.5);
        float den = r * r * r - 3.0 * uM * r * r + 2.0 * uAabs * sqM * r15;
        float ut = (r15 + uAabs * sqM) / sqrt(max(den, 1e-5));
        float om = omegaAt(r);
        // b = (x n_y - y n_x) scaled by the lensed impact-parameter ratio
        // (negative on the secondary image wrapping around the opposite side).
        float b = (vXY.x * uObs.y - vXY.y * uObs.x) * vLensedBScale;
        float g = 1.0 / max(ut * (1.0 - om * b), 1e-3);
        g = mix(1.0, g, uRel);

        float Tobs = g * Tem;

        // Turbulence, advected with the orbit.
        float n = turb(gasPoint(r, atan(vXY.y, vXY.x)));
        float dens = mix(1.0, 0.35 + 1.3 * n, uTurb);

        // Stefan-Boltzmann in the observed frame: one quantity sets both how
        // bright and how blue a patch is.
        float I = pow(max(Tobs, 0.0), uGExp) * dens * uBright;
        if (uImageSign < 0.0) {
          I *= uSecGain * uLensBlend * smoothstep(uBcrit * 1.002, uBcrit * 1.08, vBApp);
        }
        // Fade both rims so the annulus has no cut edge.
        I *= smoothstep(0.0, 0.05, vU) * (1.0 - smoothstep(0.88, 1.0, vU));
        I = min(I, uMaxI);

        float ci = pow(max(Tobs, 0.0), uGamma);
        vec3 col = texture2D(uLUT, vec2(clamp(ci, 0.0, 1.0), 0.5)).rgb;
        // Past the warm half of the ramp, bleed chroma out toward a neutral of
        // the same luminance (see DISC.hotDesat). This is the only reason the
        // approaching side reads as hot blue-white instead of neon cyan.
        float desat = clamp((ci - 0.55) * uDesat, 0.0, 0.75);
        col = mix(col, vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), desat);
        gl_FragColor = vec4(col, I);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

// ── One disc (primary or companion) ──────────────────────────────────────────
const _camRel = new THREE.Vector3();

class DiscSurface {
  constructor(scene) {
    this.mat = discMaterial(false);
    this.mesh = new THREE.Mesh(annulusGeometry(RADIAL, ANGULAR), this.mat);
    // Every vertex is placed in the shader, so the CPU-side bounds are
    // meaningless and Three would cull the disc from most camera angles.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.visible = false;
    scene.add(this.mesh);

    this.secMat = discMaterial(true);
    this.secMesh = new THREE.Mesh(annulusGeometry(SEC_RADIAL, SEC_ANGULAR), this.secMat);
    this.secMesh.frustumCulled = false;
    this.secMesh.renderOrder = 5;
    this.secMesh.visible = false;
    scene.add(this.secMesh);
  }

  hide() {
    this.mesh.visible = false;
    this.secMesh.visible = false;
  }

  _syncUniforms(mat, rIn, rOut, host, sim, obs, bCrit, camDist, lensBlend, tNorm, isBH) {
    const u = mat.uniforms;
    u.uRin.value = rIn;
    u.uRout.value = rOut;
    u.uM.value = Math.max(1e-6, host.M);
    u.uQ.value = Math.abs(host.Q || 0);
    u.uAabs.value = Math.abs(host.a || 0);
    u.uSpin.value = (host.a || 0) >= 0 ? 1 : -1;   // matches spawnParticle()
    u.uRel.value = isBH ? 1 : 0;
    u.uTime.value = sim.t;
    u.uObs.value.copy(obs);
    u.uBcrit.value = bCrit;
    u.uCamDist.value = camDist;
    u.uLensBlend.value = lensBlend;
    u.uSecGain.value = DISC.secondaryBrightness;
    u.uTnorm.value = tNorm;
    u.uGExp.value = DISC.gExp;
    u.uBright.value = DISC.brightness;
    u.uTurb.value = DISC.turbulence;
    u.uFlare.value = DISC.flare;
    u.uGamma.value = DISC.colorGamma;
    u.uMaxI.value = DISC.maxIntensity;
    u.uDesat.value = DISC.hotDesat;
  }

  update(sim, host, disc, camPos) {
    const phys = window.KNphysics;
    if (!phys || !disc || !disc.enabled || !host) { this.hide(); return false; }

    const isBH = host.type === 'bh';
    let rIn;
    if (isBH) {
      const h = phys.horizons(host.M, host.Q, host.a);
      if (h.naked) { this.hide(); return false; }
      // The emitting surface ends at the ISCO; the point pool keeps plunging
      // inside it, which is where the capture radius (0.85 * ISCO) applies.
      rIn = Math.max(h.rplus * 1.05, phys.isco(host.M, host.a, host.Q));
    } else {
      rIn = Math.max(0.4, host.R_star || 3);
    }
    const rOut = disc.outerR;
    if (!(rOut > rIn * 1.08)) { this.hide(); return false; }

    _camRel.set(camPos.x - host.cx, camPos.y - host.cy, camPos.z);
    let camDist = _camRel.length();
    if (camDist < 1e-6) {
      _obs.set(0, 0, 1);
      camDist = 1;
    } else {
      _obs.copy(_camRel).divideScalar(camDist);
    }
    const sinI = Math.hypot(_obs.x, _obs.y);
    const bCrit = isBH ? criticalImpactParam(host.M, host.Q || 0) : 1;
    const lensBlend = lensingBlendFactor({
      isBH,
      enabled: DISC.lensing,
      strength: DISC.lensingStrength,
      sinI,
      camDist,
      bCrit,
    });
    const tNorm = ntPeak(rIn);

    this._syncUniforms(this.mat, rIn, rOut, host, sim, _obs, bCrit, camDist, lensBlend, tNorm, isBH);
    this.mesh.position.set(host.cx, host.cy, 0);
    this.mesh.visible = true;

    const showSec = lensBlend > 0.01 && DISC.secondaryImage && isBH;
    if (showSec) {
      this._syncUniforms(this.secMat, rIn, rOut, host, sim, _obs, bCrit, camDist, lensBlend, tNorm, isBH);
      this.secMesh.position.set(host.cx, host.cy, 0);
      this.secMesh.visible = true;
    } else {
      this.secMesh.visible = false;
    }
    return true;
  }

  dispose() {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mat.dispose();
    if (this.secMesh.parent) this.secMesh.parent.remove(this.secMesh);
    this.secMesh.geometry.dispose();
    this.secMat.dispose();
  }
}

// Peak of r^-3/4 (1 - sqrt(rin/r))^1/4, which sits at (49/36) rin.
function ntPeak(rIn) {
  const rp = rIn * 49 / 36;
  return Math.pow(rp, -0.75) * Math.pow(Math.max(1 - Math.sqrt(rIn / rp), 0), 0.25) || 1;
}

// ── Host description (mirrors primaryHost / companionHost in disc.js) ────────
function primaryHost(sim) {
  const bin = sim.binary, useBin = !!(bin && bin.enabled);
  const p = sim.primary;
  return {
    cx: useBin ? bin.x1 : p.x, cy: useBin ? bin.y1 : p.y,
    M: sim.params.M, Q: sim.params.Q, a: sim.params.a,
    type: sim.params.type || 'bh', R_star: sim.params.R_star || 3,
  };
}
function companionHost(sim) {
  const bin = sim.binary;
  if (!bin || !bin.enabled) return null;
  return {
    cx: bin.x2, cy: bin.y2,
    M: bin.M2, Q: bin.Q2 || 0, a: bin.a2 || 0,
    type: bin.type || 'bh', R_star: bin.R_star2 || 3,
  };
}

// ── Public surface ───────────────────────────────────────────────────────────
const _obs = new THREE.Vector3();

export class GpuDiscLayer {
  constructor(R) {
    this.primary = new DiscSurface(R.scene);
    this.companion = new DiscSurface(R.scene);
  }

  update(R) {
    const sim = R.sim;
    const pool = R.pools && R.pools.disc;
    const on = DISC.enabled && sim && sim.view && sim.view.mode3d && window.KNDisc;
    if (!on) {
      this.primary.hide(); this.companion.hide();
      if (pool && pool.obj) pool.obj.visible = true;
      return;
    }
    // Pass world-space camera position so each host (primary or binary
    // companion) computes its own inclination and distance.
    const a = this.primary.update(sim, primaryHost(sim), sim.disc, R.camera.position);
    const b = this.companion.update(sim, companionHost(sim), sim.disc2, R.camera.position);
    // The pool draws the same gas; leaving both on doubles the emission.
    if (pool && pool.obj) pool.obj.visible = DISC.showPoints || !(a || b);
  }

  dispose(R) {
    this.primary.dispose();
    this.companion.dispose();
    const pool = R && R.pools && R.pools.disc;
    if (pool && pool.obj) pool.obj.visible = true;
  }
}
