// Wind-driven 3D leaf simulation: curved real-geometry leaves (broadleaf, Japanese maple, pine needle tufts),
// PBR materials with translucency hint, instanced rendering with hi/lo LOD, landing pools and soft contact shadows.
import * as THREE from 'three/webgpu';
import { mulberry32, clamp } from './kit.js';
import { centerX, ALLEY } from './alley.js';
import { wind } from './wind.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _c = new THREE.Color(), _scale = new THREE.Vector3();

// ============================================================ procedural detail textures (veins / mottling)
function makeCanvasTexture(draw, size = 256) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const ctx = c.getContext('2d'); draw(ctx, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}
function leafDetailTexture(kind) {
  return makeCanvasTexture((ctx, S) => {
    const rng = mulberry32(kind === 'broad' ? 911 : kind === 'maple' ? 922 : 933);
    ctx.fillStyle = 'rgb(226,228,220)'; ctx.fillRect(0, 0, S, S);
    // mottling / blotches
    for (let i = 0; i < 220; i++) {
      const x = rng() * S, y = rng() * S, r = 3 + rng() * 22;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      const v = rng() < 0.5 ? 255 : 120 + rng() * 60;
      g.addColorStop(0, `rgba(${v},${v},${v * 0.9},${0.05 + rng() * 0.12})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill();
    }
    ctx.lineCap = 'round';
    if (kind === 'broad') {
      // midrib + pinnate side veins + small blemishes
      const grad = ctx.createLinearGradient(0, 0, 0, S); grad.addColorStop(0, '#7f8c72'); grad.addColorStop(0.5, '#a3b091'); grad.addColorStop(1, '#75816a');
      ctx.strokeStyle = grad; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(S * 0.5, S * 0.98); ctx.quadraticCurveTo(S * 0.52, S * 0.5, S * 0.5, S * 0.03); ctx.stroke();
      ctx.lineWidth = 2.4; ctx.strokeStyle = 'rgba(122,136,106,0.85)';
      for (let i = 0; i < 9; i++) {
        const y0 = S * (0.12 + i * 0.095);
        for (const s of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(S * 0.5, y0);
          ctx.quadraticCurveTo(S * (0.5 + s * 0.18), y0 - S * 0.07, S * (0.5 + s * 0.36), y0 - S * 0.15);
          ctx.stroke();
          // secondary veinlets
          ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.moveTo(S * (0.5 + s * 0.15), y0 - S * 0.05); ctx.lineTo(S * (0.5 + s * 0.25), y0 + S * 0.01); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(S * (0.5 + s * 0.24), y0 - S * 0.095); ctx.lineTo(S * (0.5 + s * 0.34), y0 - S * 0.06); ctx.stroke();
          ctx.lineWidth = 2.4;
        }
      }
      // brown blemishes / hint of decay
      for (let i = 0; i < 8; i++) {
        const x = S * (0.2 + rng() * 0.6), y = S * (0.15 + rng() * 0.75), r = 2 + rng() * 6;
        ctx.fillStyle = `rgba(150,110,62,${0.25 + rng() * 0.3})`; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill();
      }
    } else if (kind === 'maple') {
      // palmately radiating veins from bottom-centre
      const bx = S * 0.5, by = S * 0.93;
      const tips = [[0.5, 0.04], [0.12, 0.24], [0.88, 0.24], [0.06, 0.60], [0.94, 0.60], [0.28, 0.86], [0.72, 0.86]];
      tips.forEach(([tx, ty], i) => {
        ctx.strokeStyle = i === 0 ? 'rgba(168,138,104,0.9)' : 'rgba(165,140,108,0.7)';
        ctx.lineWidth = i === 0 ? 3.6 : 2.2;
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.quadraticCurveTo((bx + tx * S) * 0.5, (by + ty * S) * 0.5 + 10, tx * S, ty * S); ctx.stroke();
        ctx.lineWidth = 1;
        for (let k = 1; k < 5; k++) {
          const t = k / 5, px = bx + (tx * S - bx) * t, py = by + (ty * S - by) * t;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + (tx < 0.5 ? -16 : 16) * (0.5 + t), py - 12); ctx.stroke();
        }
      });
      for (let i = 0; i < 10; i++) { ctx.fillStyle = `rgba(140,100,56,${0.15 + rng() * 0.25})`; ctx.beginPath(); ctx.arc(rng() * S, rng() * S, 2 + rng() * 5, 0, 6.3); ctx.fill(); }
    } else {
      // pine: longitudinal streaks
      for (let i = 0; i < 26; i++) {
        const x = (i + rng() * 0.6) / 26 * S;
        ctx.strokeStyle = `rgba(${rng() < 0.5 ? '110,128,96' : '250,255,240'},${0.18 + rng() * 0.25})`;
        ctx.lineWidth = 1 + rng() * 1.6; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (rng() - 0.5) * 4, S); ctx.stroke();
      }
    }
    // wet glints (tiny bright specks)
    for (let i = 0; i < 90; i++) { ctx.fillStyle = `rgba(255,255,255,${0.25 + rng() * 0.45})`; const x = rng() * S, y = rng() * S, r = 0.7 + rng() * 1.3; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.3); ctx.fill(); }
  });
}

// ============================================================ 3D leaf geometries (curved, with vein ridges)
function finalizeGeo(pos, uv, col, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function makeBroadleafGeo(nu, nv, twistAmt = 0.52) {
  const L = 0.125, W = 0.072;
  const pos = [], uv = [], col = [], idx = [];
  for (let j = 0; j <= nv; j++) {
    const t = j / nv;
    const shape = Math.pow(Math.sin(Math.PI * Math.pow(t, 0.74)), 0.72);
    const w = Math.max(shape, (1 - t) * 0.055) * W * 0.5;
    for (let i = 0; i <= nu; i++) {
      const u = (i / nu) * 2 - 1;
      let x = u * w;
      const y = t * L - L * 0.09;
      // central vein ridge, V-fold across the blade, arch along length, plus a natural twist
      const arch = Math.sin(Math.PI * t) * L * 0.115;
      const fold = Math.pow(Math.abs(u), 1.15) * w * 0.34 * (0.45 + 0.55 * Math.sin(Math.PI * t));
      const ridge = (1 - Math.abs(u)) * w * 0.085;
      let z = arch + fold - ridge;
      const ang = twistAmt * Math.sin(Math.PI * t) * 0.8 - twistAmt * 0.22;
      const xr = x * Math.cos(ang) - z * Math.sin(ang);
      const zr = x * Math.sin(ang) + z * Math.cos(ang);
      // gentle lengthwise curl at the tip
      const yr = y - Math.pow(Math.max(0, t - 0.72) / 0.28, 2) * L * 0.16;
      pos.push(xr, yr, zr);
      uv.push(u * 0.5 + 0.5, t);
      // vertex colours: lighter central vein, deeper green margins, slightly yellow tip
      const edge = Math.abs(u);
      const tip = Math.max(0, (t - 0.74) / 0.26);
      const vein = Math.pow(1 - edge, 3) * 0.09;
      const r = 0.20 - edge * 0.10 + tip * 0.15 + vein;
      const gch = 0.33 - edge * 0.13 - tip * 0.05 + vein * 1.2;
      const b = 0.10 - edge * 0.045 - tip * 0.02;
      col.push(r, gch, b);
    }
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  return finalizeGeo(pos, uv, col, idx);
}

function makeMapleGeo(N) {
  const L = 0.079;
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.36 * L);
  shape.lineTo(-0.028 * L, -0.30 * L);
  shape.lineTo(-0.022 * L, -0.13 * L);
  for (let i = 0; i <= N; i++) {
    const th = -1.32 + (2.64 * i) / N;
    let r = 0.50 + 0.50 * Math.pow(Math.abs(Math.cos(th * 2.5)), 0.55);
    r *= 1.0 - 0.20 * Math.abs(th) / 1.32;
    r *= 1.0 - 0.085 * (0.5 + 0.5 * Math.sin(th * 23.0));
    shape.lineTo(Math.sin(th) * r * 0.5 * L, Math.cos(th) * r * 0.5 * L + 0.02 * L);
  }
  shape.lineTo(0.022 * L, -0.13 * L);
  shape.lineTo(0.028 * L, -0.30 * L);
  shape.closePath();
  const geo = new THREE.ShapeGeometry(shape, 1);
  const p = geo.attributes.position;
  const pos = [], uv = [], col = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    const rr = Math.hypot(x, y) / (L * 0.52);
    const tc = clamp(rr, 0, 1.2);
    // cup upward along each lobe, mild twist + ripples on the serrated margin
    let z = Math.sin(Math.PI * Math.min(1, tc)) * L * 0.16 + Math.abs(x) * 0.42 + 0.035 * L * Math.sin(x * 38 + y * 22);
    z -= tc * tc * L * 0.05;
    const ang = 0.22 * Math.sin(y * 20);
    const xr = x * Math.cos(ang) - z * Math.sin(ang), zr = x * Math.sin(ang) + z * Math.cos(ang);
    pos.push(xr, y, zr);
    uv.push(clamp(x / (L * 0.6) + 0.5, 0, 1), clamp(y / (L * 0.62) + 0.5, 0, 1));
    // warm gradient: instanceColor provides the actual red/orange/yellow hue
    const k = clamp(1 - rr * 0.5, 0.45, 1);
    col.push(0.92 * k + 0.06, 0.84 * k + 0.05, 0.72 * k + 0.04);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.deleteAttribute('normal');
  geo.computeVertexNormals();
  return geo;
}

function makePineGeo(needleCount, segs) {
  const rng = mulberry32(needleCount * 13 + segs);
  const pos = [], uv = [], col = [], idx = [];
  let vBase = 0;
  const sides = 4;
  for (let n = 0; n < needleCount; n++) {
    const az = -1.25 + (2.5 * n) / Math.max(1, needleCount - 1) + (rng() - 0.5) * 0.2;
    const el = -0.1 + rng() * 0.35;
    const len = 0.060 + rng() * 0.026;
    const dx = Math.sin(az) * Math.cos(el), dy = Math.sin(el), dz = Math.cos(az) * Math.cos(el);
    // perpendicular frame
    const ux = dz, uz = -dx; const ul = Math.hypot(ux, uz) || 1; const ex = ux / ul, ez = uz / ul;
    const fx = -dz * 0 + 0, fy = 1, fz = 0; // secondary axis approx up
    const ringPts = [];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const r = (0.00115 * (1 - 0.78 * t) + 0.00018) * (n === 0 ? 1.1 : 0.8 + 0.4 * rng());
      // curved needle: arches up slightly then droops at the tip
      const arch = Math.sin(Math.PI * t) * 0.0075 - t * t * 0.004;
      const px = dx * len * t + ex * Math.sin(t * 2.2 + n) * 0.003;
      const py = dy * len * t + arch;
      const pz = dz * len * t + ez * Math.sin(t * 2.0 + n) * 0.003;
      for (let k = 0; k < sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const ox = Math.cos(a) * r, oy = Math.sin(a) * r;
        // cross-section axes: e (horizontal perpendicular) and up-ish
        const tx = ex * ox + (fy * dz - fz * dy) * 0 + 0;
        // build tangent frame properly: axis A = (ex,0,ez), axis B = cross(dir, A)
        const bx = dy * ez - dz * 0, by = dz * ex - dx * ez, bz = dx * 0 - dy * ex; // dir x A
        const bl = Math.hypot(bx, by, bz) || 1;
        pos.push(px + ex * ox + (bx / bl) * oy, py + (by / bl) * oy, pz + ez * ox + (bz / bl) * oy);
        uv.push(k / sides, t);
        const shade = 0.62 + 0.38 * t;
        col.push(0.10 * shade + 0.03, 0.20 * shade + 0.03, 0.075 * shade + 0.02);
      }
      ringPts.push(t);
    }
    for (let s = 0; s < segs; s++) for (let k = 0; k < sides; k++) {
      const a = vBase + s * sides + k, b = vBase + s * sides + ((k + 1) % sides), c = a + sides, d = b + sides;
      idx.push(a, c, b, b, c, d);
    }
    vBase += (segs + 1) * sides;
  }
  // small brown sheath at the base
  return finalizeGeo(pos, uv, col, idx);
}

// ============================================================ leaf simulation
export function createLeaves({ scene, camera, mats, houses }) {
  const rng = mulberry32(424242);
  const simRng = mulberry32(987654);

  // ---------------- sample trees (canopy centres derived from house registration data)
  const trees = [];
  for (const h of houses) {
    if (!h.tree) continue;
    const tz = Math.sin(h.zc * 1.7 + h.side * 2.1) * 1.35;
    const center = new THREE.Vector3(centerX(h.zc) + h.side * 2.18, (h.height || 6.4) * 0.83, h.zc + tz * 0.75);
    trees.push({ type: h.tree, center, rx: 1.55, ry: 0.92, rz: 1.6, side: h.side });
  }

  // ---------------- materials (PBR + a hint of backlit translucency)
  const detailBroad = leafDetailTexture('broad');
  const detailMaple = leafDetailTexture('maple');
  const detailPine = leafDetailTexture('pine');
  const matBroad = new THREE.MeshPhysicalMaterial({
    map: detailBroad, vertexColors: true, side: THREE.DoubleSide, roughness: 0.44, metalness: 0.0,
    clearcoat: 0.55, clearcoatRoughness: 0.22, envMapIntensity: 0.95,
    emissive: new THREE.Color(0x1a240b), emissiveIntensity: 0.4
  });
  const matMaple = new THREE.MeshPhysicalMaterial({
    map: detailMaple, vertexColors: true, side: THREE.DoubleSide, roughness: 0.48, metalness: 0.0,
    clearcoat: 0.45, clearcoatRoughness: 0.26, envMapIntensity: 0.9,
    emissive: new THREE.Color(0x2b1608), emissiveIntensity: 0.42
  });
  const matPine = new THREE.MeshPhysicalMaterial({
    map: detailPine, vertexColors: true, side: THREE.DoubleSide, roughness: 0.52, metalness: 0.0,
    clearcoat: 0.36, clearcoatRoughness: 0.3, envMapIntensity: 0.8,
    emissive: new THREE.Color(0x08140a), emissiveIntensity: 0.35
  });
  const types = [
    { name: 'broadleaf', mat: matBroad, cap: 78, hi: makeBroadleafGeo(5, 9), lo: makeBroadleafGeo(2, 4, 0.4), size: [0.82, 1.18], drag: [2.1, 3.0], grav: [1.95, 2.45], tumble: [0.75, 1.5], emis: 1.0 },
    { name: 'maple', mat: matMaple, cap: 54, hi: makeMapleGeo(44), lo: makeMapleGeo(18), size: [0.86, 1.28], drag: [2.6, 3.6], grav: [1.65, 2.1], tumble: [1.1, 2.1], emis: 1.0 },
    { name: 'pine', mat: matPine, cap: 34, hi: makePineGeo(7, 5), lo: makePineGeo(4, 3), size: [0.92, 1.4], drag: [3.0, 4.1], grav: [2.4, 3.0], tumble: [0.9, 1.9], emis: 0.8 }
  ];

  // ---------------- instanced meshes (hi + lo LOD per type) + soft contact shadow instances
  const dummy = new THREE.Object3D();
  types.forEach((t) => {
    t.hiMesh = new THREE.InstancedMesh(t.hi, t.mat, t.cap);
    t.loMesh = new THREE.InstancedMesh(t.lo, t.mat, t.cap);
    for (const m of [t.hiMesh, t.loMesh]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = true;
      m.count = 0;
      // prime instanceColor attribute
      const c0 = new THREE.Color(1, 1, 1);
      for (let i = 0; i < t.cap; i++) m.setColorAt(i, c0);
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.renderOrder = 1;
      scene.add(m);
    }
  });

  const SHADOW_CAP = 140;
  const shadowMat = new THREE.MeshBasicMaterial({
    map: mats.carShadow.map, color: 0x000000, transparent: true, opacity: 0.27, depthWrite: false, fog: false,
    toneMapped: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
  });
  const shadowMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), shadowMat, SHADOW_CAP);
  shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shadowMesh.frustumCulled = false; shadowMesh.count = 0; shadowMesh.renderOrder = 3;
  shadowMesh.name = 'leafContactShadows';
  scene.add(shadowMesh);

  // ---------------- leaf pools
  const pools = types.map((t, typeIdx) => {
    const arr = [];
    for (let i = 0; i < t.cap; i++) {
      const d = {
        type: typeIdx, idx: i, active: false, mode: 'fly',
        pos: new THREE.Vector3(), vel: new THREE.Vector3(), quat: new THREE.Quaternion(), angVel: new THREE.Vector3(),
        scale: 1, baseColor: new THREE.Color(), wetted: 0, age: 0, landedAt: -100, restT: 0,
        phase: rng() * 6.283, f1: 0.8 + rng() * 0.7, f2: 1.3 + rng() * 0.9, f3: 1.6 + rng() * 1.1,
        dragK: 2 + rng() * 1.1, grav: 2 + rng() * 0.5, flutter: 0.35 + rng() * 0.4, tumble: 0.8 + rng() * 1.1,
        swirl: 0.35 + rng() * 0.9, seed: rng() * 100, liftThresh: 1.35 + rng() * 0.55, hero: false, drift: 0
      };
      arr.push(d);
    }
    return arr;
  });
  const all = pools.flat();
  const stats = { flying: 0, landed: 0, hero: 0, nearCam: 0, byType: [0, 0, 0], spawned: 0, relifts: 0, lodHi: 0, lodLo: 0, shadows: 0 };

  function setLeafColor(leaf) {
    const r = simRng;
    let c = leaf.baseColor;
    if (leaf.type === 0) {
      // broadleaf: greens, olive, occasional yellowing leaf
      const k = r();
      if (k < 0.12) c.setRGB(0.50, 0.39, 0.10);
      else if (k < 0.32) c.setRGB(0.36, 0.38, 0.13);
      else if (k < 0.68) c.setRGB(0.22, 0.34, 0.11);
      else c.setRGB(0.28, 0.40, 0.14);
      const b = 0.82 + r() * 0.3; c.multiplyScalar(b);
    } else if (leaf.type === 1) {
      // Japanese maple: crimson, vermilion, amber, gold, with some still-green leaves
      const k = r();
      if (k < 0.24) c.setRGB(0.62, 0.11, 0.045);
      else if (k < 0.50) c.setRGB(0.72, 0.24, 0.055);
      else if (k < 0.72) c.setRGB(0.75, 0.46, 0.09);
      else if (k < 0.87) c.setRGB(0.52, 0.50, 0.12);
      else c.setRGB(0.30, 0.42, 0.12);
      const b = 0.82 + r() * 0.28; c.multiplyScalar(b);
    } else {
      c.setRGB(0.20 + r() * 0.06, 0.34 + r() * 0.07, 0.16 + r() * 0.04);
    }
    leaf.baseColor.copy(c);
  }

  function allocLeaf(type, preferNear) {
    const pool = pools[type];
    const cam = camera.position;
    // 1) inactive slot
    for (const l of pool) if (!l.active) return l;
    // 2) oldest landed leaf
    let best = null, bestT = Infinity;
    for (const l of pool) if (l.active && l.mode === 'landed' && l.landedAt < bestT) { bestT = l.landedAt; best = l; }
    if (best) return best;
    // 3) flying leaf farthest from the camera
    let far = null, farD = -1;
    for (const l of pool) if (l.active && l.mode === 'fly') { const d = l.pos.distanceToSquared(cam); if (d > farD) { farD = d; far = l; } }
    return far;
  }

  function pickTree(camPos, allowFar = true) {
    let best = null, bestScore = -1e9;
    for (const t of trees) {
      const dx = t.center.x - camPos.x, dz = t.center.z - camPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 36 && !allowFar) continue;
      const score = 1 / (d * 0.16 + 3.2) + simRng() * 0.22 + (d < 26 ? 0.22 : 0);
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  function typeForTree(tt) {
    const r = simRng();
    if (tt.type === 'pine') return r < 0.62 ? 2 : (r < 0.84 ? 0 : 1);
    return r < 0.62 ? 0 : 1;
  }

  function launchFromTree(leaf, tree, hero = false) {
    const T = types[leaf.type];
    // random point inside the canopy ellipsoid, biased toward outer / lower edge
    const a = simRng() * Math.PI * 2, rr = Math.pow(simRng(), 0.55) * 0.96;
    const ox = Math.cos(a) * rr * tree.rx, oz = Math.sin(a) * rr * tree.rz;
    const oy = (simRng() - 0.45) * rr * tree.ry * 1.6;
    leaf.pos.set(tree.center.x + ox, Math.max(2.6, tree.center.y + oy), tree.center.z + oz);
    leaf.hero = !!hero;
    if (hero) {
      // send this one across the camera's path with the wind
      _v1.copy(camera.position).sub(leaf.pos); _v1.y = 0; const l = _v1.length() || 1; _v1.normalize();
      wind.windAt(leaf.pos.x, leaf.pos.y, leaf.pos.z, wind.state.t, _v2);
      leaf.vel.copy(_v2).multiplyScalar(0.5).addScaledVector(_v1, 0.85 + simRng() * 0.5);
      leaf.vel.y = 0.25 + simRng() * 0.35;
    } else {
      wind.windAt(leaf.pos.x, leaf.pos.y, leaf.pos.z, wind.state.t, _v2);
      leaf.vel.copy(_v2).multiplyScalar(0.42 + simRng() * 0.2);
      leaf.vel.x += (simRng() - 0.5) * 0.6; leaf.vel.z += (simRng() - 0.5) * 0.5; leaf.vel.y = (simRng() - 0.25) * 0.45;
    }
    leaf.angVel.set((simRng() - 0.5) * 4.5, (simRng() - 0.5) * 3.5, (simRng() - 0.5) * 4.5);
    _e.set(simRng() * 6.28, simRng() * 6.28, simRng() * 6.28);
    leaf.quat.setFromEuler(_e);
    leaf.scale = T.size[0] + simRng() * (T.size[1] - T.size[0]);
    leaf.mode = 'fly'; leaf.active = true; leaf.age = 0; leaf.restT = 0; leaf.landedAt = -100;
    leaf.wetted = simRng() < 0.72 ? 1 : 0.35;
    leaf.dragK = T.drag[0] + simRng() * (T.drag[1] - T.drag[0]);
    leaf.grav = T.grav[0] + simRng() * (T.grav[1] - T.grav[0]);
    leaf.tumble = T.tumble[0] + simRng() * (T.tumble[1] - T.tumble[0]);
    leaf.phase = simRng() * 6.283; leaf.seed = simRng() * 100;
    leaf.liftThresh = 1.35 + simRng() * 0.55; leaf.swirl = 0.35 + simRng() * 0.95;
    leaf.hero = !!hero;
    setLeafColor(leaf);
    stats.spawned++;
  }

  function trimLanded(maxLanded) {
    let n = 0; for (const l of all) if (l.active && l.mode === 'landed') n++;
    while (n > maxLanded) {
      let oldest = null, tmin = Infinity;
      for (const l of all) if (l.active && l.mode === 'landed' && l.landedAt < tmin) { tmin = l.landedAt; oldest = l; }
      if (!oldest) break;
      oldest.active = false; oldest.mode = 'fly'; n--;
    }
  }

  function landLeaf(leaf) {
    leaf.mode = 'landed'; leaf.landedAt = wind.state.t; leaf.restT = 0; leaf.hero = false;
    const yaw = simRng() * 6.283, tilt = (simRng() - 0.5) * 0.26, roll = (simRng() - 0.5) * 0.22;
    leaf.quat.setFromEuler(_e.set(-Math.PI / 2 + tilt, yaw, roll, 'YXZ'));
    leaf.pos.y = 0.014 + simRng() * 0.004 + leaf.scale * 0.004;
    leaf.vel.set(0, 0, 0); leaf.angVel.set(0, 0, 0);
    leaf.wetted = 1;
    trimLanded(26);
  }

  function spawnFromBestTree(hero = false) {
    const cam = camera.position;
    const tree = pickTree(cam, !hero);
    if (!tree) return null;
    let type = typeForTree(tree);
    let leaf = allocLeaf(type, true);
    if (!leaf) { type = (type + 1) % 3; leaf = allocLeaf(type, true); }
    if (!leaf) return null;
    launchFromTree(leaf, tree, hero);
    return leaf;
  }

  function spawnDriftIn() {
    // fallback close-to-camera source when no tree canopy is near (e.g. down by the car)
    const type = simRng() < 0.68 ? 0 : 1;
    const leaf = allocLeaf(type, true); if (!leaf) return null;
    const fwd = _v1.set(Math.sin(camYaw()), 0, -Math.cos(camYaw()));
    leaf.pos.copy(camera.position).addScaledVector(fwd, 9 + simRng() * 5);
    leaf.pos.x += (simRng() - 0.5) * 4.2; leaf.pos.y = 2.8 + simRng() * 2.4;
    // clamp inside corridor
    const z = leaf.pos.z, lim = 2.4, c = centerX(z);
    leaf.pos.x = clamp(leaf.pos.x, c - lim, c + lim);
    wind.windAt(leaf.pos.x, leaf.pos.y, leaf.pos.z, wind.state.t, _v2);
    leaf.vel.copy(_v2).multiplyScalar(0.55); leaf.vel.x -= fwd.x * 0.55 + (simRng() - 0.5) * 0.4; leaf.vel.z -= fwd.z * 0.55; leaf.vel.y = 0.1;
    leaf.angVel.set((simRng() - 0.5) * 4, (simRng() - 0.5) * 3, (simRng() - 0.5) * 4);
    _e.set(simRng() * 6.28, simRng() * 6.28, simRng() * 6.28); leaf.quat.setFromEuler(_e);
    const T = types[type]; leaf.scale = T.size[0] + simRng() * (T.size[1] - T.size[0]);
    leaf.mode = 'fly'; leaf.active = true; leaf.age = 0; leaf.restT = 0; leaf.hero = true; leaf.wetted = 0.8 + simRng() * 0.2;
    leaf.phase = simRng() * 6.28; leaf.seed = simRng() * 100;
    leaf.dragK = T.drag[0] + simRng() * (T.drag[1] - T.drag[0]); leaf.grav = T.grav[0] + simRng() * (T.grav[1] - T.grav[0]); leaf.tumble = T.tumble[0] + simRng() * (T.tumble[1] - T.tumble[0]);
    setLeafColor(leaf);
    stats.spawned++;
    return leaf;
  }

  let camYawVal = 0;
  function camYaw() { return camYawVal; }

  // ---------------- flight physics (dt seconds, time seconds)
  function stepFlight(leaf, dt, time) {
    const pos = leaf.pos, vel = leaf.vel;
    wind.windAt(pos.x, pos.y, pos.z, time, _v1);
    // relative air velocity
    _v2.copy(_v1).sub(vel);
    const relLen = _v2.length();
    const flut = Math.sin(time * leaf.f1 * 2.55 + leaf.phase);
    const flut2 = Math.sin(time * leaf.f3 * 2.1 + leaf.phase * 1.9);
    const dragK = leaf.dragK * (0.8 + 0.28 * flut);
    _v3.copy(_v2).multiplyScalar(relLen * dragK);
    // gravity + flutter lift + vertical gusts
    _v3.y += -leaf.grav + flut * leaf.flutter * (0.55 + relLen * 0.42) + Math.max(0, _v1.y) * 1.35;
    // sideways gliding / tumbling sway perpendicular to mean flow
    _v4.set(_v1.z, 0, -_v1.x);
    _v3.addScaledVector(_v4, Math.sin(time * leaf.f2 * 2.05 + leaf.phase * 1.7) * (0.55 + relLen * 0.32) * leaf.swirl);
    // occasional updraft spiral: rotate relative flow around Y (vortex)
    const spiral = Math.sin(time * 0.63 + leaf.seed * 1.7 + leaf.swirl);
    if (spiral > 0.45) {
      const k = leaf.swirl * (spiral - 0.45) * 2.2;
      _v3.x += -_v2.z * k; _v3.z += _v2.x * k; _v3.y += relLen * k * 0.36;
    }
    vel.addScaledVector(_v3, dt);
    vel.multiplyScalar(Math.max(0, 1 - 0.2 * dt));
    // gentle speed limiter
    const sp = vel.length(); if (sp > 7.5) vel.multiplyScalar(7.5 / sp);
    pos.addScaledVector(vel, dt);
    // keep close fly-bys at a cinematic distance: never let a leaf clip into the lens / fill the frame
    _v4.copy(pos).sub(camera.position);
    const dCam = _v4.length();
    if (dCam < 0.72) {
      if (dCam > 1e-4) _v4.multiplyScalar(1 / dCam); else _v4.set(0, 0.2, -1).normalize();
      pos.addScaledVector(_v4, 0.72 - dCam);
      const vn = vel.dot(_v4);
      if (vn < 0.22) vel.addScaledVector(_v4, 0.22 - vn);
    }

    // rotational dynamics: tumbling / flutter / slow yaw
    const targetX = (0.55 + flut * 0.95) * (0.5 + relLen * 0.55) * leaf.tumble;
    const targetZ = (0.48 + flut2 * 0.85) * (0.45 + relLen * 0.5) * leaf.tumble;
    const targetY = Math.sin(time * leaf.f2 * 1.85 + leaf.phase * 2.1 + leaf.seed) * 1.25 * leaf.swirl;
    const kA = 1 - Math.exp(-dt * 2.4);
    leaf.angVel.x += (targetX - leaf.angVel.x) * kA;
    leaf.angVel.y += (targetY - leaf.angVel.y) * kA;
    leaf.angVel.z += (targetZ - leaf.angVel.z) * kA;
    _e.set(leaf.angVel.x * dt, leaf.angVel.y * dt, leaf.angVel.z * dt, 'XYZ');
    _q2.setFromEuler(_e);
    leaf.quat.multiply(_q2).normalize();

    leaf.wetted = Math.max(0.25, leaf.wetted - dt * 0.012);
    leaf.age += dt;

    // ground contact
    const ground = 0.018;
    if (pos.y <= ground + 0.012 && vel.y < 0.15) { landLeaf(leaf); return; }
    // recycle leaves that leave the alley box or lag far behind the camera
    const c = centerX(pos.z);
    const cam = camera.position;
    const farBehind = (pos.z - cam.z) > 34 || (cam.z - pos.z) > 46;
    if (pos.z < -64 || pos.z > 46 || Math.abs(pos.x - c) > 3.4 || farBehind || pos.y > 15) {
      leaf.active = false;
    }
  }

  function stepLanded(leaf, dt, time) {
    leaf.restT += dt;
    wind.windAt(leaf.pos.x, Math.max(0.4, leaf.pos.y), leaf.pos.z, time, _v1);
    const sp = Math.hypot(_v1.x, _v1.z);
    // drying a little; a wet leaf stays glossy for a while
    leaf.wetted = Math.max(0.55, leaf.wetted - dt * 0.004);
    if (leaf.restT > 0.75 && sp > leaf.liftThresh && wind.state.gust > 0.42) {
      const chance = clamp((sp - leaf.liftThresh + 0.25) * 2.3 * dt, 0, 0.75);
      if (simRng() < chance) {
        // gust picks the leaf up again: tumbling low over the asphalt before rising
        leaf.mode = 'fly'; leaf.hero = false; leaf.age = 0;
        leaf.pos.y += 0.025;
        leaf.vel.copy(_v1).multiplyScalar(0.5 + simRng() * 0.2);
        leaf.vel.x += (simRng() - 0.5) * 0.7; leaf.vel.z += (simRng() - 0.5) * 0.5;
        leaf.vel.y = 0.55 + simRng() * 0.75;
        leaf.angVel.set((simRng() - 0.5) * 8, (simRng() - 0.5) * 5, (simRng() - 0.5) * 8);
        stats.relifts++;
        return;
      }
    }
    // tiny rustle/creep on the ground during stronger gusts (no lift yet)
    if (sp > 1.1) {
      const creep = Math.min(0.12, (sp - 1.1) * 0.035) * dt;
      leaf.pos.x += _v1.x * creep; leaf.pos.z += _v1.z * creep;
      leaf.quat.multiply(_q2.setFromEuler(_e.set(0, Math.sin(time * 2.2 + leaf.seed) * 0.6 * dt, 0)));
    }
    const cam = camera.position;
    const c = centerX(leaf.pos.z);
    if (leaf.pos.z < -66 || leaf.pos.z > 48 || Math.abs(leaf.pos.x - c) > 2.55 || (leaf.pos.z - cam.z) > 30) leaf.active = false;
  }

  // ---------------- spawning scheduler + prewarm
  let spawnTimer = 0, heroTimer = 2.2, camTmp = new THREE.Vector3();
  function tickSpawn(dt, time, allowHero = true) {
    const gust = wind.state.gust;
    let flying = 0, landed = 0, near = 0;
    const cam = camera.position;
    for (const l of all) if (l.active) {
      if (l.mode === 'fly') { flying++; if (l.pos.distanceToSquared(cam) < 2.9 * 2.9) near++; } else landed++;
    }
    const targetFly = 24 + gust * 34;       // ~29..65 in the air
    const targetLanded = 24;
    spawnTimer -= dt;
    if (spawnTimer <= 0) {
      spawnTimer = 0.13 + simRng() * 0.34 - gust * 0.07;
      if (flying < targetFly) {
        const n = gust > 0.72 ? 1 + (simRng() < 0.55 ? 1 : 0) + (simRng() < 0.22 ? 1 : 0) : 1;
        for (let i = 0; i < n; i++) spawnFromBestTree(false);
      } else if (landed < targetLanded) {
        // nudge extra leaves loose so pools refill
        spawnFromBestTree(false);
      }
    }
    // hero leaf: make sure one drifts close past the camera every few seconds (never a screen-filling swarm)
    heroTimer -= dt;
    let heroes = 0; for (const l of all) if (l.active && l.hero) heroes++;
    if (allowHero && heroTimer <= 0 && near < 1 && heroes === 0) {
      heroTimer = 3.8 + simRng() * 3.4;
      let spawned = null;
      let nearest = null, nd = 1e9;
      for (const t of trees) { const d = Math.hypot(t.center.x - cam.x, t.center.z - cam.z); if (d < nd) { nd = d; nearest = t; } }
      if (nearest && nd < 18 && simRng() < 0.6) spawned = spawnFromBestTree(true);
      if (!spawned) spawned = spawnDriftIn();
    }
  }

  // initial prewarm (simulate ~13 s so the alley already has drifting and landed leaves on frame 1)
  camYawVal = 0;
  const preT0 = 8.0;
  for (let i = 0; i < 390; i++) {
    const tt = preT0 + i * (1 / 30);
    wind.update(tt);
    const dt = 1 / 30;
    for (const l of all) if (l.active) {
      if (l.mode === 'fly') stepFlight(l, dt, tt); else stepLanded(l, dt, tt);
    }
    tickSpawn(dt, tt, true);
  }
  // extra starter landed leaves along the visible stretch so the first frames already feel lush
  for (let i = 0; i < 24; i++) {
    const z = 36.5 - i * 2.55 + (simRng() - 0.5) * 1.4;
    const c = centerX(z);
    const edge = simRng() < 0.45;
    const dx = edge ? (simRng() < 0.5 ? -1 : 1) * (1.15 + simRng() * 0.55) : (simRng() - 0.5) * 2.4;
    const type = i % 3 === 0 ? 1 : 0;
    const leaf = allocLeaf(type, true); if (!leaf) break;
    leaf.pos.set(c + dx, 0.016, z); leaf.active = true; leaf.mode = 'landed'; leaf.landedAt = -10 + simRng(); leaf.restT = 1 + simRng() * 5;
    leaf.quat.setFromEuler(_e.set(-Math.PI / 2 + (simRng() - 0.5) * 0.28, simRng() * 6.28, (simRng() - 0.5) * 0.22, 'YXZ'));
    const T = types[type]; leaf.scale = (T.size[0] + simRng() * (T.size[1] - T.size[0])) * 1.1;
    leaf.wetted = 1; setLeafColor(leaf); leaf.hero = false;
  }
  heroTimer = 1.4;

  // ---------------- per-frame update + instancing
  function update(dt, time, cam) {
    dt = Math.min(Math.max(dt, 0.0005), 0.045);
    wind.update(time);
    // camera forward yaw for drift-in spawns
    _v1.set(0, 0, -1).applyQuaternion(cam.quaternion); camYawVal = Math.atan2(_v1.x, -_v1.z);

    // physics integration
    for (const l of all) if (l.active) {
      if (l.mode === 'fly') stepFlight(l, dt, time); else stepLanded(l, dt, time);
    }
    tickSpawn(dt, time, true);

    // gather + LOD buckets + instance matrices/colors
    const camPos = cam.position;
    const LOD2 = 8.5 * 8.5;
    let nShadow = 0;
    let flying = 0, landed = 0, nearCam = 0, heroCount = 0;
    const byType = [0, 0, 0];
    let lodHi = 0, lodLo = 0;
    for (const t of types) { t._hiN = 0; t._loN = 0; t._hiC = 0; t._loC = 0; }
    for (const l of all) {
      if (!l.active) continue;
      const T = types[l.type];
      const d2 = l.pos.distanceToSquared(camPos);
      const isHi = d2 < LOD2;
      if (isHi) lodHi++; else lodLo++;
      const slot = isHi ? T._hiC++ : T._loC++;
      const mesh = isHi ? T.hiMesh : T.loMesh;
      dummy.position.copy(l.pos);
      dummy.quaternion.copy(l.quat);
      _scale.setScalar(l.scale); dummy.scale.copy(_scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);
      // wet / landed darkening, subtle brightness variation
      const wet = l.wetted;
      const shade = (1 - 0.34 * wet) * (l.mode === 'landed' ? 0.78 : 1.0);
      _c.copy(l.baseColor).multiplyScalar(shade);
      mesh.setColorAt(slot, _c);

      if (l.mode === 'fly') {
        flying++;
        if (d2 < 2.9 * 2.9) nearCam++;
      } else landed++;
      if (l.hero) heroCount++;
      byType[l.type]++;

      // soft contact shadow on the wet ground: only low / landed leaves, fades out within 0.9 m of the road
      if (nShadow < SHADOW_CAP && l.pos.y < 0.9 && d2 < 22 * 22) {
        const hN = clamp(l.pos.y / 0.9, 0, 1);
        const s = (l.type === 2 ? 0.2 : 0.115) * l.scale * (0.95 + hN * 0.75) * (l.mode === 'landed' ? 1.0 : 0.86);
        dummy.position.set(l.pos.x, 0.0116 + nShadow * 0.000012, l.pos.z);
        dummy.quaternion.setFromEuler(_e.set(-Math.PI / 2, 0, 0));
        dummy.scale.set(s * 1.2, s * 1.2, s * 1.2);
        dummy.updateMatrix();
        shadowMesh.setMatrixAt(nShadow, dummy.matrix);
        nShadow++;
      }
    }
    for (const t of types) {
      t.hiMesh.count = t._hiC; t.loMesh.count = t._loC;
      if (t._hiC > 0) { t.hiMesh.instanceMatrix.needsUpdate = true; t.hiMesh.instanceColor.needsUpdate = true; }
      if (t._loC > 0) { t.loMesh.instanceMatrix.needsUpdate = true; t.loMesh.instanceColor.needsUpdate = true; }
    }
    shadowMesh.count = nShadow;
    if (nShadow > 0) shadowMesh.instanceMatrix.needsUpdate = true;

    stats.flying = flying; stats.landed = landed; stats.nearCam = nearCam; stats.hero = heroCount; stats.byType = byType;
    stats.lodHi = lodHi; stats.lodLo = lodLo; stats.shadows = nShadow;
  }

  // ---------------- QA helpers
  function burst(n = 6, nearCam = true) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const l = nearCam ? spawnDriftIn() : spawnFromBestTree(false);
      if (l) out.push({ type: types[l.type].name, x: l.pos.x, y: l.pos.y, z: l.pos.z });
    }
    return out;
  }
  // QA helper: stage leaves right in the camera's path (some close, some mid-distance, a few landed)
  function burstClose(n = 5) {
    const out = [];
    const fwd = _v1.set(0, 0, -1).applyQuaternion(camera.quaternion).clone(); fwd.y = 0; fwd.normalize();
    const right = _v4.set(-fwd.z, 0, fwd.x);
    for (let i = 0; i < n; i++) {
      const type = [0, 1, 0, 1, 2][i % 5];
      const leaf = allocLeaf(type, true); if (!leaf) continue;
      const T = types[type];
      const dist = 1.75 + (i % 3) * 0.95 + simRng() * 0.45;
      const side = (i - (n - 1) / 2) * 0.42 + (simRng() - 0.5) * 0.3;
      leaf.pos.copy(camera.position).addScaledVector(fwd, dist).addScaledVector(right, side);
      leaf.pos.y = 1.18 + simRng() * 0.55 + ((i + 1) % 2) * 0.28;
      // drift across the view, gently descending, lingering in frame for a beat
      const cross = (i % 2 === 0 ? 1 : -1) * (0.42 + simRng() * 0.35);
      leaf.vel.copy(fwd).multiplyScalar(-0.05 + simRng() * 0.22).addScaledVector(right, cross);
      leaf.vel.y = 0.02 + simRng() * 0.14;
      leaf.angVel.set((simRng() - 0.5) * 5, (simRng() - 0.5) * 3, (simRng() - 0.5) * 5);
      _e.set(simRng() * 6.28, simRng() * 6.28, simRng() * 6.28); leaf.quat.setFromEuler(_e);
      leaf.scale = (T.size[0] + simRng() * (T.size[1] - T.size[0])) * 1.12;
      leaf.mode = 'fly'; leaf.active = true; leaf.age = 0; leaf.restT = 0; leaf.landedAt = -100;
      leaf.wetted = simRng() < 0.6 ? 1 : 0.4; leaf.hero = i < 2;
      leaf.dragK = T.drag[0] + simRng() * (T.drag[1] - T.drag[0]); leaf.grav = T.grav[0] + simRng() * (T.grav[1] - T.grav[0]);
      leaf.tumble = T.tumble[0] + simRng() * (T.tumble[1] - T.tumble[0]); leaf.phase = simRng() * 6.28; leaf.seed = simRng() * 100;
      setLeafColor(leaf);
      out.push({ type: T.name, dist: +dist.toFixed(2), y: +leaf.pos.y.toFixed(2) });
    }
    return out;
  }
  function list() {
    return all.filter((l) => l.active).map((l) => ({
      type: types[l.type].name, mode: l.mode, pos: [+l.pos.x.toFixed(2), +l.pos.y.toFixed(2), +l.pos.z.toFixed(2)],
      vel: [+l.vel.x.toFixed(2), +l.vel.y.toFixed(2), +l.vel.z.toFixed(2)], spin: +l.angVel.length().toFixed(2),
      q: [+l.quat.x.toFixed(3), +l.quat.y.toFixed(3), +l.quat.z.toFixed(3), +l.quat.w.toFixed(3)], hero: l.hero,
      dist: +l.pos.distanceTo(camera.position).toFixed(2)
    }));
  }

  return { update, burst, burstClose, list, stats, trees, types, shadowMesh, pools };
}
