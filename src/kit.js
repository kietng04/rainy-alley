// Geometry kit: deterministic RNG, matrix/frames, static batching (merge by material -> few draw calls).
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const randRange = (rng, a, b) => a + (b - a) * rng();
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length) % arr.length];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

export function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _p.set(x, y, z);
  _e.set(rx, ry, rz, 'YXZ');
  _q.setFromEuler(_e);
  _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

const geoCache = new Map();
function cached(key, make) {
  let g = geoCache.get(key);
  if (!g) { g = make(); geoCache.set(key, g); }
  return g;
}

export function boxGeo(w, h, d) {
  return cached(`b:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
}
export function cylGeo(rt, rb, h, seg = 12, open = false, thetaStart = 0, thetaLength = Math.PI * 2) {
  return cached(`c:${rt}:${rb}:${h}:${seg}:${open}:${thetaStart}:${thetaLength}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open, thetaStart, thetaLength));
}
export function sphereGeo(r, ws = 12, hs = 8) {
  return cached(`s:${r}:${ws}:${hs}`, () => new THREE.SphereGeometry(r, ws, hs));
}
export function planeGeo(w, h) {
  return cached(`p:${w}:${h}`, () => new THREE.PlaneGeometry(w, h));
}
export function torusGeo(r, tube, rs = 8, ts = 20, arc = Math.PI * 2) {
  return cached(`t:${r}:${tube}:${rs}:${ts}:${arc}`, () => new THREE.TorusGeometry(r, tube, rs, ts, arc));
}
export function coneGeo(r, h, seg = 12, open = false) {
  return cached(`k:${r}:${h}:${seg}:${open}`, () => new THREE.ConeGeometry(r, h, seg, 1, open));
}

// Scale / fit UVs to real-world sizes so a single tiling texture can be shared.
export function fitBoxUV(geo, w, h, d, tile = 1) {
  const uv = geo.attributes.uv;
  const n = geo.attributes.normal;
  if (!uv || !n) return geo;
  for (let i = 0; i < uv.count; i++) {
    const nx = Math.abs(n.getX(i)), ny = Math.abs(n.getY(i)), nz = Math.abs(n.getZ(i));
    let su, sv;
    if (ny > 0.5) { su = w / tile; sv = d / tile; }
    else if (nx > 0.5) { su = d / tile; sv = h / tile; }
    else { su = w / tile; sv = h / tile; }
    uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  }
  uv.needsUpdate = true;
  return geo;
}

export function fitUV(geo, su, sv) {
  const uv = geo.attributes.uv;
  if (!uv) return geo;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  uv.needsUpdate = true;
  return geo;
}

// Build a quad geometry from 4 corners (p0,p1,p2,p3 in order around perimeter) with explicit UVs.
export function quadGeo(p0, p1, p2, p3, uv0 = [0, 0], uv1 = [1, 0], uv2 = [1, 1], uv3 = [0, 1]) {
  const a = new THREE.Vector3(...p0), b = new THREE.Vector3(...p1), c = new THREE.Vector3(...p2), d = new THREE.Vector3(...p3);
  const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a)).normalize();
  const pos = new Float32Array([
    a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
    a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z
  ]);
  const nor = new Float32Array(18);
  for (let i = 0; i < 6; i++) { nor[i * 3] = n.x; nor[i * 3 + 1] = n.y; nor[i * 3 + 2] = n.z; }
  const uvs = new Float32Array([
    ...uv0, ...uv1, ...uv2,
    ...uv0, ...uv2, ...uv3
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return g;
}

export function triGeo(a, b, c, uvA = [0, 0], uvB = [1, 0], uvC = [0.5, 1]) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), C = new THREE.Vector3(...c);
  const n = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A)).normalize();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute([n.x, n.y, n.z, n.x, n.y, n.z, n.x, n.y, n.z], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([...uvA, ...uvB, ...uvC], 2));
  return g;
}

export function ribbonGeo(samples) {
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    pos.push(s.xL, s.yL, s.z, s.xR, s.yR, s.z);
    nor.push(0, 1, 0, 0, 1, 0);
    uv.push(s.uL, s.v, s.uR, s.v);
  }
  for (let i = 0; i < samples.length - 1; i++) {
    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

// Clean a geometry down to [position, normal, uv] and make it non-indexed for merging.
function normalizeForMerge(src) {
  let g = src.index ? src.toNonIndexed() : src.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal' && name !== 'uv') g.deleteAttribute(name);
  }
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const n = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  }
  g.morphAttributes = {};
  return g;
}

const _mat4 = new THREE.Matrix4();
const _mat4b = new THREE.Matrix4();

export class Batcher {
  constructor() {
    this.buckets = new Map();
    this.stats = { added: 0, materials: 0, triangles: 0 };
  }
  add(geo, material, localMatrix = null, baseMatrix = null) {
    if (!geo || !material) return;
    let g = geo.clone();
    if (baseMatrix) {
      if (localMatrix) { _mat4b.multiplyMatrices(baseMatrix, localMatrix); g.applyMatrix4(_mat4b); }
      else g.applyMatrix4(baseMatrix);
    } else if (localMatrix) {
      g.applyMatrix4(localMatrix);
    }
    g = normalizeForMerge(g);
    let bucket = this.buckets.get(material);
    if (!bucket) { bucket = []; this.buckets.set(material, bucket); }
    bucket.push(g);
    this.stats.added++;
    return g;
  }
  finalize(parent) {
    const meshes = [];
    for (const [material, geos] of this.buckets) {
      if (!geos.length) continue;
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (!merged) { console.warn('merge failed for', material.name); continue; }
      merged.computeBoundingSphere();
      merged.computeBoundingBox();
      const mesh = new THREE.Mesh(merged, material);
      mesh.name = material.name || 'merged';
      const ud = material.userData || {};
      mesh.castShadow = ud.castShadow !== false && !material.transparent;
      mesh.receiveShadow = ud.receiveShadow !== false;
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      parent.add(mesh);
      meshes.push(mesh);
      this.stats.triangles += (merged.attributes.position.count / 3) | 0;
      for (const g of geos) g.dispose?.();
    }
    this.stats.materials = meshes.length;
    this.buckets.clear();
    return meshes;
  }
}

// A Frame is a coordinate system attached to a Batcher. All primitives are placed in local coords.
export class Frame {
  constructor(batcher, matrix = null) {
    this.b = batcher;
    this.m = matrix;
  }
  child(x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    const lm = M(x, y, z, rx, ry, rz, sx, sy, sz);
    const mm = this.m ? new THREE.Matrix4().multiplyMatrices(this.m, lm) : lm;
    return new Frame(this.b, mm);
  }
  add(geo, mat, local = null) { this.b.add(geo, mat, local, this.m); }
  // Transform a local point to world coordinates (for placing lights / sprites).
  pt(x = 0, y = 0, z = 0) {
    const v = new THREE.Vector3(x, y, z);
    if (this.m) v.applyMatrix4(this.m);
    return v;
  }
  // Facade-mounted rectangular decal/plane facing local +X (reads left-to-right for a viewer in front).
  wallQuad(mat, w, h, x, y, z, u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
    const p0 = [x, y - h / 2, z + w / 2], p1 = [x, y - h / 2, z - w / 2], p2 = [x, y + h / 2, z - w / 2], p3 = [x, y + h / 2, z + w / 2];
    this.add(quadGeo(p0, p1, p2, p3, [u0, v0], [u1, v0], [u1, v1], [u0, v1]), mat, null);
  }

  // Axis-aligned (or rotated) box, UVs fitted to world size / uvTile.
  box(mat, w, h, d, x = 0, y = 0, z = 0, ry = 0, rx = 0, rz = 0, uvTile = 0) {
    const g = boxGeo(w, h, d).clone();
    if (uvTile > 0) fitBoxUV(g, w, h, d, uvTile);
    this.add(g, mat, M(x, y, z, rx, ry, rz));
  }
  cyl(mat, rt, rb, h, seg, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, open = false, uvTile = 0) {
    const g = cylGeo(rt, rb, h, seg, open).clone();
    if (uvTile > 0) fitUV(g, (Math.PI * (rt + rb) * 2) / uvTile * 0.5, h / uvTile);
    this.add(g, mat, M(x, y, z, rx, ry, rz));
  }
  sphere(mat, r, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, ws = 12, hs = 8, rx = 0, ry = 0, rz = 0) {
    this.add(sphereGeo(r, ws, hs), mat, M(x, y, z, rx, ry, rz, sx, sy, sz));
  }
  plane(mat, w, h, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, uvTile = 0) {
    const g = planeGeo(w, h).clone();
    if (uvTile > 0) fitUV(g, w / uvTile, h / uvTile);
    this.add(g, mat, M(x, y, z, rx, ry, rz));
  }
  quad(mat, p0, p1, p2, p3, uv0, uv1, uv2, uv3) {
    this.add(quadGeo(p0, p1, p2, p3, uv0, uv1, uv2, uv3), mat, null);
  }
  torus(mat, r, tube, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, rs = 8, ts = 22, arc = Math.PI * 2) {
    this.add(torusGeo(r, tube, rs, ts, arc), mat, M(x, y, z, rx, ry, rz));
  }
  tube(mat, points, radius, radialSeg = 5, tubularSeg = 14, closed = false) {
    // points: array of [x,y,z] in local coords
    if (points.length < 2) return;
    const curve = new THREE.CatmullRomCurve3(points.map((p) => Array.isArray(p) ? new THREE.Vector3(...p) : p), closed, 'catmullrom', 0.35);
    const geo = new THREE.TubeGeometry(curve, Math.max(2, tubularSeg), radius, radialSeg, closed);
    this.add(geo, mat, null);
    geo.dispose();
  }
}

// Catenary-ish sag curve between two world points (arrays or Vector3).
export function sagPoints(a, b, sag, n = 14) {
  const A = Array.isArray(a) ? new THREE.Vector3(...a) : a;
  const B = Array.isArray(b) ? new THREE.Vector3(...b) : b;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const p = new THREE.Vector3().lerpVectors(A, B, t);
    p.y -= sag * 4 * t * (1 - t);
    pts.push(p);
  }
  return pts;
}
