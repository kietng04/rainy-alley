// Shared procedural wind model: JS field for the leaf simulation + TSL nodes for foliage / branch sway.
// Mean direction slowly wanders; gust envelope swells occasionally; turbulence forms local eddies/updrafts.
import * as THREE from 'three/webgpu';
import { uniform, positionLocal, vec3, float, sin, cos, clamp, dot } from 'three/tsl';

export function createWind() {
  const timeU = uniform(0.0);
  const dirU = uniform(new THREE.Vector3(0.22, 0.0, 0.975).normalize());
  const gustU = uniform(0.45);
  const state = {
    t: 0, gust: 0.45,
    dir: new THREE.Vector3(0.22, 0, 0.975).normalize(),
    meanDir: new THREE.Vector3(0.22, 0, 0.975).normalize()
  };

  // smooth gust envelope 0.12..1.15 with occasional swells (roughly every ~9-16 s)
  function gustAt(t) {
    let g = 0.50 + 0.24 * Math.sin(t * 0.39 + 0.5) + 0.17 * Math.sin(t * 0.83 + 1.7) + 0.10 * Math.sin(t * 1.57 + 0.2);
    let burst = 0;
    for (let k = 0; k < 3; k++) {
      const ph = ((t * 0.065 + k * 0.37) % 1 + 1) % 1;
      const c = Math.pow(Math.max(0, Math.sin(ph * Math.PI)), 7);
      if (c > burst) burst = c;
    }
    g = g * 0.72 + burst * 0.92 + 0.22;
    return Math.max(0.14, Math.min(1.18, g));
  }
  function dirAt(t, out) {
    const a = 0.20 + 0.30 * Math.sin(t * 0.10 + 0.3) + 0.15 * Math.sin(t * 0.23 + 1.1);
    out.set(Math.sin(a), 0, Math.cos(a));
    return out.normalize();
  }
  // local wind vector at world (x,y,z) — base flow + travelling turbulence + vertical eddies (cheap analytic field)
  function windAt(x, y, z, t, out) {
    const g = state.gust, dx = state.dir.x, dz = state.dir.z;
    const base = 0.55 + g * 2.65;
    // boundary-layer profile: calmer near the wet ground, full strength at roof / canopy height
    const hf = 0.42 + 0.58 * Math.min(1, Math.max(0, y / 5.2));
    const a1 = Math.sin(y * 2.0 + z * 1.25 + t * 1.65) * Math.cos(x * 1.5 - t * 1.05);
    const a2 = Math.sin(z * 2.35 - x * 1.7 + t * 2.15) * Math.cos(y * 1.35 + t * 0.85);
    const a3 = Math.sin(x * 3.1 + y * 1.9 - z * 2.4 + t * 2.7);
    const along = base * hf * (0.78 + 0.34 * Math.sin(z * 0.45 + t * 0.7) * Math.cos(x * 0.4 + 1.0));
    const vx = dx * along + a1 * 1.35 + a2 * 0.55 + a3 * 0.22;
    const vz = dz * along + a2 * 1.15 - a1 * 0.42 + a3 * 0.18;
    // updrafts inside eddies, gentle downdraught elsewhere
    const vy = Math.sin(x * 1.7 + z * 1.5 + t * 1.8) * 0.62 + Math.sin(y * 2.6 + t * 2.4 + a1 * 1.8) * 0.42 - 0.10;
    out.set(vx, vy, vz);
    return out;
  }
  function update(t) {
    state.t = t;
    state.gust = gustAt(t);
    dirAt(t, state.dir);
    timeU.value = t;
    dirU.value.copy(state.dir);
    gustU.value = state.gust;
  }
  return { timeU, dirU, gustU, state, update, windAt, gustAt, dirAt };
}

// Shared singleton: leaf materials (TSL sway) and the leaf simulation read the same wind.
export const wind = createWind();

// Inject vertex sway into a NodeMaterial's positionNode. Vertices are in world space (merged static foliage).
// opts.amp: sway amplitude (m), opts.trunk: scale by height above y=1m (bends trunks/branches progressively)
export function applyWindSway(material, w, opts = {}) {
  const amp = opts.amp ?? 0.035;
  const trunk = !!opts.trunk;
  const p = positionLocal;
  const t = w.timeU;
  // two travelling wave phases (long branch sway + shorter leaf shimmer)
  const ph = dot(p, vec3(0.85, 0.42, 0.72));
  const ph2 = dot(p, vec3(2.35, 1.15, 1.75));
  const wave = sin(t.mul(1.55).add(ph)).mul(0.55).add(sin(t.mul(2.85).add(ph2)).mul(0.28)).add(0.32);
  const cross = vec3(w.dirU.z.mul(-1.0), float(0.0), w.dirU.x);
  const sways = w.dirU.mul(wave).add(cross.mul(sin(t.mul(2.25).add(ph2)).mul(0.45)));
  const upAmt = cos(t.mul(2.05).add(ph)).mul(0.32);
  let k = w.gustU.mul(0.75).add(0.25);
  if (trunk) {
    // sway grows with height: still at the roots, bending up in the canopy
    const hf = clamp(p.y.sub(1.0).mul(0.235), 0.0, 1.0);
    k = k.mul(hf).mul(hf);
  }
  const g = float(amp).mul(k);
  material.positionNode = p.add(sways.mul(g)).add(vec3(float(0.0), upAmt.mul(g.mul(0.38)), float(0.0)));
  return material;
}
