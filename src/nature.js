// Vegetation: alpha-cutout leaf cards, dark cores, bone/trunk helper, potted plants, shrubs, trees.
import * as THREE from 'three/webgpu';
import { M, cylGeo, sphereGeo, triGeo } from './kit.js';

const UP = new THREE.Vector3(0, 1, 0);
const _v0 = new THREE.Vector3(), _v1 = new THREE.Vector3(), _dir = new THREE.Vector3(), _mid = new THREE.Vector3();
const _q = new THREE.Quaternion();

// Tapered cylinder between two points (local coords of frame).
export function bone(F, mat, p0, p1, r0, r1, seg = 7) {
  _v0.set(...p0); _v1.set(...p1);
  _dir.subVectors(_v1, _v0);
  const len = _dir.length();
  if (len < 1e-4) return;
  _dir.normalize();
  _mid.addVectors(_v0, _v1).multiplyScalar(0.5);
  _q.setFromUnitVectors(UP, _dir);
  const m = new THREE.Matrix4().compose(_mid, _q, new THREE.Vector3(1, len, 1));
  F.add(cylGeo(r1, r0, 1, seg, false), mat, m);
}

// Add a single leaf card (two-sided) at p with random orientation.
export function leafCard(F, mat, p, w, h, rng, flat = 0) {
  // two orthonormal vectors around a random normal
  const nx = (rng() - 0.5) * 2, ny = flat > 0 ? (rng() * 2 - 1) * flat + 0.9 : (rng() - 0.5) * 2, nz = (rng() - 0.5) * 2;
  const n = new THREE.Vector3(nx, ny, nz).normalize();
  const a = Math.abs(n.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(n, a).normalize();
  const v = new THREE.Vector3().crossVectors(n, u).normalize();
  // random spin around normal
  const ang = rng() * Math.PI * 2;
  const u2 = u.clone().multiplyScalar(Math.cos(ang)).addScaledVector(v, Math.sin(ang));
  const v2 = u.clone().multiplyScalar(-Math.sin(ang)).addScaledVector(v, Math.cos(ang));
  const hw = w * 0.5, hh = h * 0.5;
  const c = (su, sv) => [p[0] + u2.x * hw * su + v2.x * hh * sv, p[1] + u2.y * hw * su + v2.y * hh * sv, p[2] + u2.z * hw * su + v2.z * hh * sv];
  F.quad(mat, c(-1, -1), c(1, -1), c(1, 1), c(-1, 1), [0, 0], [1, 0], [1, 1], [0, 1]);
}

// Spherical-ish cluster of alpha cards, optionally with dark low-poly core blobs for mass/shadow.
export function leafCluster(F, mats, rng, cx, cy, cz, radius, count, opts = {}) {
  const mat = opts.mat || mats.leaf;
  const coreMat = opts.coreMat || mats.shrubCore;
  const smin = opts.smin ?? 0.65, smax = opts.smax ?? 1.15;
  const squashY = opts.squashY ?? 0.72;
  if (opts.core !== false) {
    const nc = opts.cores ?? 2;
    for (let i = 0; i < nc; i++) {
      const a = rng() * 6.28, rr = radius * (0.04 + rng() * 0.17);
      const ox = Math.cos(a) * rr, oz = Math.sin(a) * rr, oy = (rng() - 0.5) * radius * 0.25 * squashY;
      const s = radius * (0.27 + rng() * 0.11);
      F.add(sphereGeo(1, 8, 6), coreMat, M(cx + ox, cy + oy, cz + oz, rng() * 3, rng() * 3, 0, s, s * squashY, s * 0.92));
    }
  }
  for (let i = 0; i < count; i++) {
    // random point in ellipsoid, biased outward
    const u = rng() * 2 - 1, th = rng() * Math.PI * 2, r = Math.cbrt(0.25 + 0.75 * rng());
    const sr = Math.sqrt(Math.max(0, 1 - u * u));
    const dx = sr * Math.cos(th) * r * radius, dz = sr * Math.sin(th) * r * radius, dy = u * r * radius * squashY;
    const p = [cx + dx, cy + dy, cz + dz];
    const sz = smin + rng() * (smax - smin);
    leafCard(F, mat, p, sz, sz * (0.82 + rng() * 0.3), rng, opts.flat ?? 0);
  }
}

export function addShrub(F, mats, rng, x, y, z, radius = 0.5, count = 16, opts = {}) {
  leafCluster(F, mats, rng, x, y + radius * 0.62, z, radius, count, { ...opts, smin: opts.smin ?? radius * 0.7, smax: opts.smax ?? radius * 1.25 });
}

// Potted plant standing on a surface at (x, y, z) in the frame's local coordinates.
export function addPottedPlant(F, mats, rng, opts) {
  const { x, y = 0, z, potR = 0.16, potH = 0.28, kind = 'shrub' } = opts;
  const potMat = opts.potMat || [mats.potTerracotta, mats.potCeramic, mats.potWhite, mats.potBlue][Math.floor(rng() * 4)];
  // saucer
  F.cyl(potMat, potR * 0.9, potR * 1.0, 0.03, 14, x, y + 0.015, z);
  // pot body (slightly tapered) + lip + soil
  F.cyl(potMat, potR, potR * 0.74, potH, 14, x, y + 0.03 + potH / 2, z);
  F.cyl(potMat, potR * 1.07, potR * 1.02, 0.055, 14, x, y + 0.03 + potH, z);
  F.cyl(mats.soil, potR * 0.9, potR * 0.9, 0.03, 12, x, y + 0.03 + potH + 0.018, z);
  const baseY = y + 0.03 + potH + 0.02;
  if (kind === 'tall') {
    const th = 0.55 + rng() * 0.7;
    const lx = (rng() - 0.5) * 0.18, lz = (rng() - 0.5) * 0.18;
    bone(F, mats.bark, [x, baseY, z], [x + lx * 0.5, baseY + th * 0.55, z + lz * 0.5], 0.022, 0.016, 5);
    bone(F, mats.bark, [x + lx * 0.5, baseY + th * 0.55, z + lz * 0.5], [x + lx, baseY + th, z + lz], 0.016, 0.01, 5);
    leafCluster(F, mats, rng, x + lx, baseY + th + 0.1, z + lz, potR * 1.55, 14, { smin: 0.32, smax: 0.52, squashY: 0.85, cores: 1 });
    if (rng() < 0.7) leafCluster(F, mats, rng, x + lx * 0.5, baseY + th * 0.62, z + lz * 0.5, potR * 1.2, 8, { smin: 0.26, smax: 0.4, cores: 0 });
  } else if (kind === 'bush') {
    leafCluster(F, mats, rng, x, baseY + potR * 1.0, z, potR * 1.6, 16, { smin: 0.32, smax: 0.55, squashY: 0.85, cores: 1 });
  } else if (kind === 'grass') {
    for (let i = 0; i < 10; i++) {
      const a = rng() * 6.28, rr = rng() * potR * 0.6;
      leafCard(F, mats.leaf, [x + Math.cos(a) * rr, baseY + 0.16, z + Math.sin(a) * rr], 0.16, 0.42 + rng() * 0.25, rng);
    }
  } else {
    leafCluster(F, mats, rng, x, baseY + potR * 0.75, z, potR * 1.35, 13, { smin: 0.3, smax: 0.5, squashY: 0.85, cores: 1 });
  }
}

// Broadleaf garden tree, base at local (x, 0, z); canopy drifts toward (leanX, leanZ) to overhang the alley.
export function addBroadleafTree(F, mats, rng, opts) {
  const { x, z, height = 6.2, canopyR = 1.9, leanX = 0.8, leanZ = 0.2 } = opts;
  // trunk curve
  const p = [
    [x, 0, z],
    [x + leanX * 0.18 + (rng() - 0.5) * 0.15, height * 0.28, z + leanZ * 0.15 + (rng() - 0.5) * 0.15],
    [x + leanX * 0.45 + (rng() - 0.5) * 0.2, height * 0.5, z + leanZ * 0.45],
    [x + leanX * 0.78, height * 0.68, z + leanZ * 0.78],
    [x + leanX, height * 0.8, z + leanZ]
  ];
  const radii = [0.24, 0.19, 0.15, 0.11, 0.07];
  for (let i = 0; i < p.length - 1; i++) bone(F, mats.bark, p[i], p[i + 1], radii[i], radii[i + 1], 8);
  // root flare
  bone(F, mats.bark, [x, 0, z], [x, 0.35, z], 0.32, 0.22, 8);
  // branch tips & leaf clusters
  const top = p[p.length - 1];
  const anchors = [];
  const nBranches = 6 + Math.floor(rng() * 3);
  for (let i = 0; i < nBranches; i++) {
    const a = (i / nBranches) * Math.PI * 2 + rng() * 0.7;
    const rr = canopyR * (0.45 + rng() * 0.45);
    const cx = top[0] + Math.cos(a) * rr;
    const cz = top[2] + Math.sin(a) * rr * 0.85;
    const cy = height * (0.7 + rng() * 0.24);
    anchors.push([cx, cy, cz]);
    const from = p[3 + Math.floor(rng() * 2)];
    bone(F, mats.bark, from, [cx, cy - 0.15, cz], 0.07, 0.025, 6);
  }
  // central crown cluster (no solid cores: pure alpha-cutout foliage against the sky)
  leafCluster(F, mats, rng, top[0], height * 0.9 + 0.1, top[2], canopyR * 0.86, 40, { smin: 0.68, smax: 1.12, squashY: 0.8, core: false });
  anchors.forEach((c, i) => {
    leafCluster(F, mats, rng, c[0], c[1], c[2], canopyR * (0.42 + rng() * 0.13), 28, {
      mat: i % 3 === 1 ? mats.leafDark : mats.leaf,
      smin: 0.6, smax: 1.02, squashY: 0.78, core: false
    });
  });
}

// Japanese black pine: twisted trunk, horizontal layered needle pads.
export function addPineTree(F, mats, rng, opts) {
  const { x, z, height = 5.2, leanX = 0.7, leanZ = 0.1 } = opts;
  const pts = [[x, 0, z]];
  let cx = x, cz = z, cy = 0;
  const segs = 5;
  for (let i = 1; i <= segs; i++) {
    cy = (height * 0.82) * (i / segs);
    cx = x + leanX * (i / segs) + Math.sin(i * 1.7 + rng()) * 0.22;
    cz = z + leanZ * (i / segs) + Math.cos(i * 1.3 + rng()) * 0.2;
    pts.push([cx, cy, cz]);
  }
  for (let i = 0; i < pts.length - 1; i++) bone(F, mats.barkPine, pts[i], pts[i + 1], 0.21 - i * 0.03, 0.18 - i * 0.03, 8);
  bone(F, mats.barkPine, [x, 0, z], [x, 0.3, z], 0.29, 0.2, 8);
  // needle pads along upper trunk
  const pads = 7 + Math.floor(rng() * 2);
  for (let i = 0; i < pads; i++) {
    const t = 0.42 + (i / (pads - 1)) * 0.55;
    const bi = Math.min(pts.length - 2, Math.floor(t * (pts.length - 1)));
    const bt = t * (pts.length - 1) - bi;
    const bx = pts[bi][0] + (pts[bi + 1][0] - pts[bi][0]) * bt;
    const by = pts[bi][1] + (pts[bi + 1][1] - pts[bi][1]) * bt;
    const bz = pts[bi][2] + (pts[bi + 1][2] - pts[bi][2]) * bt;
    const a = i * 2.4 + rng() * 1.2;
    const rr = (0.65 + rng() * 0.65) * (1.25 - t * 0.45);
    const px = bx + Math.cos(a) * rr, pz = bz + Math.sin(a) * rr, py = by + 0.1 + rng() * 0.12;
    bone(F, mats.barkPine, [bx, by, bz], [px, py, pz], 0.05, 0.02, 5);
    // flat-ish pad of small needle tuft cards (no solid blobs)
    const n = 22;
    for (let k = 0; k < n; k++) {
      const pa = rng() * Math.PI * 2, pr = Math.sqrt(rng()) * 0.72;
      const p = [px + Math.cos(pa) * pr, py + (rng() - 0.45) * 0.3 + 0.1, pz + Math.sin(pa) * pr];
      const sz = 0.48 + rng() * 0.34;
      leafCard(F, mats.pine, p, sz, sz, rng, 0.55);
    }
  }
  // crown tuft
  const c = pts[pts.length - 1];
  for (let k = 0; k < 24; k++) {
    const pa = rng() * Math.PI * 2, pr = Math.sqrt(rng()) * 0.95;
    const sz = 0.52 + rng() * 0.38;
    leafCard(F, mats.pine, [c[0] + Math.cos(pa) * pr, c[1] + 0.24 + (rng() - 0.5) * 0.32, c[2] + Math.sin(pa) * pr], sz, sz, rng, 0.55);
  }
}
