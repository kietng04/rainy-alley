// The alley: curved road ribbon, U-shaped drainage gutters, puddles, cracks, markings.
import * as THREE from 'three/webgpu';
import { uv, texture, float, vec2, vec3, mix, smoothstep, max } from 'three/tsl';
import { M, Frame, quadGeo, ribbonGeo, mulberry32, randRange, clamp } from './kit.js';

export const ALLEY = {
  zStart: 66,
  zEnd: -74,
  walkZMax: 39.5,
  walkZMin: -55,
  roadHalf: 1.92,
  gutterInner: 1.92,
  channelIn: 2.02,
  channelOut: 2.34,
  gutterOuter: 2.50,
  facadeBase: 2.64,
  curveA: 5.0,
  curveK: 0.031,
  curveShift: 9
};

export function centerX(z) {
  return ALLEY.curveA * Math.sin((z + ALLEY.curveShift) * ALLEY.curveK);
}
export function centerDX(z) {
  return ALLEY.curveA * ALLEY.curveK * Math.cos((z + ALLEY.curveShift) * ALLEY.curveK);
}
// yaw so local +Z follows the alley tangent (toward +Z), local +X stays across the alley.
export function alleyYaw(z) { return Math.atan(centerDX(z)); }
// Convenience transform: position offset across alley (dx from center) and along it, upright.
export function alleyMatrix(z, dx = 0, y = 0, extraYaw = 0, rx = 0, rz = 0) {
  return M(centerX(z) + dx, y, z, rx, alleyYaw(z) + extraYaw, rz);
}

// Puddles live inside the asphalt material as a roughness/albedo mask (no cut-out meshes).
// z, dx (from alley centre), rx (across), rz (along)
const PUDDLES = [
  { z: 31.8, dx: -0.95, rx: 0.54, rz: 1.14 },
  { z: 27.3, dx: 1.10, rx: 0.36, rz: 0.88 },
  { z: 22.8, dx: 0.42, rx: 0.66, rz: 1.36 },
  { z: 16.3, dx: -1.12, rx: 0.40, rz: 1.10 },
  { z: 11.0, dx: -0.18, rx: 0.74, rz: 1.34 },
  { z: 5.6, dx: 1.22, rx: 0.32, rz: 0.80 },
  { z: 1.2, dx: -0.55, rx: 0.64, rz: 1.36 },
  { z: -5.0, dx: 0.88, rx: 0.46, rz: 1.08 },
  { z: -11.5, dx: -0.2, rx: 0.70, rz: 1.42 },
  { z: -17.5, dx: -1.12, rx: 0.38, rz: 1.00 },
  { z: -23.0, dx: 0.58, rx: 0.72, rz: 1.38 },
  { z: -29.5, dx: -0.74, rx: 0.50, rz: 1.18 },
  { z: -35.5, dx: 0.25, rx: 0.74, rz: 1.42 },
  { z: -41.3, dx: 0.25, rx: 0.56, rz: 1.55 },
  { z: -40.7, dx: 1.10, rx: 0.25, rz: 1.10 },
  { z: -41.0, dx: -1.12, rx: 0.34, rz: 0.90 },
  { z: -46.5, dx: -0.2, rx: 0.64, rz: 1.18 },
  { z: 37.9, dx: -1.02, rx: 0.40, rz: 0.94 },
  { z: 35.2, dx: 1.0, rx: 0.32, rz: 0.68 },
  { z: 20.0, dx: -1.64, rx: 0.17, rz: 2.1 },
  { z: 6.8, dx: 1.64, rx: 0.16, rz: 1.8 },
  { z: -14.8, dx: 1.62, rx: 0.17, rz: 2.2 },
  { z: -33.3, dx: -1.62, rx: 0.17, rz: 1.9 }
];

function drawMaskBlob(ctx, cx, cy, rx, rz, alpha, rng) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, rz / Math.max(rx, 0.5));
  const r = rx;
  const g = ctx.createRadialGradient(0, 0, r * 0.12, 0, 0, r);
  g.addColorStop(0, `rgba(255,255,255,${alpha})`);
  g.addColorStop(0.58, `rgba(255,255,255,${alpha * 0.96})`);
  g.addColorStop(0.80, `rgba(255,255,255,${alpha * 0.52})`);
  g.addColorStop(0.93, `rgba(255,255,255,${alpha * 0.12})`);
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, 6.3); ctx.fill();
  const ox = (rng() * 2 - 1) * r * 0.32, oy = (rng() * 2 - 1) * r * 0.32, r2 = r * (0.55 + rng() * 0.35);
  const g2 = ctx.createRadialGradient(ox, oy, r2 * 0.12, ox, oy, r2);
  g2.addColorStop(0, `rgba(255,255,255,${alpha * 0.82})`);
  g2.addColorStop(0.68, `rgba(255,255,255,${alpha * 0.48})`);
  g2.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g2;
  ctx.beginPath(); ctx.arc(ox, oy, r2, 0, 6.3); ctx.fill();
  ctx.restore();
}

function makePuddleMask() {
  const W = 320, H = 4096;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'lighter';
  const rng = mulberry32(8021);
  const span = ALLEY.zStart - ALLEY.zEnd;
  const zToY = (z) => (1 - (z - ALLEY.zEnd) / span) * H;
  const dxToX = (dx) => ((dx + ALLEY.roadHalf) / (ALLEY.roadHalf * 2)) * W;
  const sx = W / (ALLEY.roadHalf * 2), sy = H / span;
  // broad, faint films of moisture where the asphalt is still wetter
  for (let i = 0; i < 90; i++) {
    const z = ALLEY.zEnd + rng() * span, dx = (rng() * 2 - 1) * 1.55;
    drawMaskBlob(ctx, dxToX(dx), zToY(z), (0.3 + rng() * 0.55) * sx, (0.6 + rng() * 1.6) * sy, 0.07 + rng() * 0.12, rng);
  }
  // standing water pools with soft feathered edges + small satellites
  for (const p of PUDDLES) {
    const cx = dxToX(p.dx), cy = zToY(p.z), rx = p.rx * sx, rz = p.rz * sy;
    drawMaskBlob(ctx, cx, cy, rx, rz, 1.0, rng);
    drawMaskBlob(ctx, cx + (rng() * 2 - 1) * rx * 0.45, cy + (rng() * 2 - 1) * rz * 0.45, rx * (0.55 + rng() * 0.3), rz * (0.55 + rng() * 0.3), 0.95, rng);
    for (let s = 0; s < 4; s++) {
      drawMaskBlob(ctx, cx + (rng() * 2 - 1) * rx * 1.15, cy + (rng() * 2 - 1) * rz * 1.18, rx * (0.10 + rng() * 0.2), rz * (0.08 + rng() * 0.18), 0.85, rng);
    }
  }
  // small irregular dark bites in the big pools so they do not read as perfect ovals
  ctx.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 900; i++) {
    const z = ALLEY.zEnd + rng() * span, dx = (rng() * 2 - 1) * 1.85;
    ctx.fillStyle = `rgba(0,0,0,${0.05 + rng() * 0.12})`;
    ctx.beginPath(); ctx.ellipse(dxToX(dx), zToY(z), (0.01 + rng() * 0.06) * sx, (0.02 + rng() * 0.16) * sy, rng() * 3, 0, 6.3); ctx.fill();
  }
  // soften the whole mask
  const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
  const ctx2 = c2.getContext('2d');
  ctx2.filter = 'blur(2.2px)';
  ctx2.drawImage(c, 0, 0);
  const tex = new THREE.CanvasTexture(c2);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  if (typeof window !== 'undefined') window.__maskCanvas = c2;
  return tex;
}

function makeRoadMaterial(mats) {
  const s = mats._sets && mats._sets.asphalt;
  if (!s || !s.a || !s.r) return null;
  const maskTex = makePuddleMask();
  const mat = new THREE.MeshStandardNodeMaterial();
  mat.name = 'roadWetDry';
  const tint = new THREE.Color(0x6b727b);
  const uv0 = uv();
  const albedo = texture(s.a, uv0).rgb.mul(vec3(tint.r, tint.g, tint.b));
  const zWorld = uv0.y.mul(1.9);
  const mask = texture(maskTex, vec2(uv0.x.div(2.02), zWorld.add(74.0).div(140.0))).r;
  const water = smoothstep(0.20, 0.80, mask);          // standing pools
  const film = smoothstep(0.015, 0.56, mask);           // general wetness film / damp asphalt
  // drying asphalt: 0.82 rough -> damp film 0.34 -> standing water: mirror-like 0.04
  const rDry = mix(float(0.82), float(0.34), film);
  mat.colorNode = albedo.mul(mix(float(1.0), float(0.26), water)).mul(mix(float(1.0), float(0.80), film));
  mat.roughnessNode = mix(rDry, float(0.04), water);
  mat.metalnessNode = float(0.0);
  // The SSR context selects its blur mip from material.roughness (not roughnessNode); keep it low so pool reflections stay crisp.
  mat.roughness = 0.06;
  mat.metalness = 0.0;
  if (s.n) {
    mat.normalMap = s.n;
    mat.normalScale = new THREE.Vector2(0.62, 0.62);
  }
  mat.envMapIntensity = 0.8;
  return mat;
}

export function buildAlley({ scene, b, mats }) {
  const rng = mulberry32(1337);
  const root = new Frame(b, null);
  const roadMat = makeRoadMaterial(mats) || mats.asphalt;

  // ---------- Asphalt ribbon ----------
  {
    const samples = [];
    for (let z = ALLEY.zStart; z >= ALLEY.zEnd; z -= 1.0) {
      const c = centerX(z);
      samples.push({ xL: c - ALLEY.roadHalf, xR: c + ALLEY.roadHalf, yL: 0, yR: 0, z, uL: 0, uR: (ALLEY.roadHalf * 2) / 1.9, v: z / 1.9 });
    }
    b.add(ribbonGeo(samples), roadMat);

    // Large scale tonal repair patches (dark fresh asphalt strips across the lane, slightly raised to avoid z-fighting)
    const patches = [{ z: 26.0, len: 0.6, dx: 0.55, w: 1.8 }, { z: 8.2, len: 1.0, dx: -0.35, w: 2.6 }, { z: -8.1, len: 1.2, dx: 0.25, w: 3.0 }, { z: -31.6, len: 0.85, dx: -0.3, w: 2.2 }];
    for (const p of patches) {
      const s2 = [];
      for (let dz = p.len / 2; dz >= -p.len / 2; dz -= p.len / 2) {
        const z = p.z + dz, c = centerX(z) + p.dx;
        s2.push({ xL: c - p.w / 2, xR: c + p.w / 2, yL: 0.0025, yR: 0.0025, z, uL: 0, uR: p.w / 1.9, v: (z + 7) / 1.9 });
      }
      b.add(ribbonGeo(s2), mats.asphaltPatch);
    }
  }

  // ---------- Gutters (both sides) ----------
  for (const side of [-1, 1]) {
    // channel floor (dark wet concrete, mostly covered by lids)
    {
      const samples = [];
      for (let z = ALLEY.zStart; z >= ALLEY.zEnd; z -= 1.0) {
        const c = centerX(z) + side * (ALLEY.channelIn + ALLEY.channelOut) / 2;
        samples.push({ xL: c - 0.16, xR: c + 0.16, yL: -0.055, yR: -0.055, z, uL: 0, uR: 0.32 / 1.2, v: z / 1.2 });
      }
      b.add(ribbonGeo(samples), mats.gutterDark);
    }
    // open channel water strip at y ~ 0 (only visible in open sections; cheap)
    {
      const samples = [];
      for (let z = ALLEY.zStart; z >= ALLEY.zEnd; z -= 1.0) {
        const c = centerX(z) + side * (ALLEY.channelIn + ALLEY.channelOut) / 2;
        samples.push({ xL: c - 0.155, xR: c + 0.155, yL: 0.004, yR: 0.004, z, uL: 0, uR: 0.3, v: z / 0.3 });
      }
      b.add(ribbonGeo(samples), mats.gutterWater);
    }
    // inner curb (between asphalt and channel)
    {
      const samples = [];
      for (let z = ALLEY.zStart; z >= ALLEY.zEnd; z -= 1.0) {
        const c = centerX(z) + side * ((ALLEY.roadHalf + ALLEY.channelIn) / 2);
        samples.push({ xL: c - 0.052, xR: c + 0.052, yL: 0.028, yR: 0.028, z, uL: 0, uR: 0.11 / 1.1, v: z / 1.1 });
      }
      b.add(ribbonGeo(samples), mats.curbConcrete);
    }
    // outer curb
    {
      const samples = [];
      for (let z = ALLEY.zStart; z >= ALLEY.zEnd; z -= 1.0) {
        const c = centerX(z) + side * ((ALLEY.channelOut + ALLEY.gutterOuter) / 2);
        samples.push({ xL: c - 0.085, xR: c + 0.085, yL: 0.045, yR: 0.045, z, uL: 0, uR: 0.17 / 1.1, v: z / 1.1 });
      }
      b.add(ribbonGeo(samples), mats.curbConcrete);
    }
    // concrete lids & steel grates following the curve
    const step = 0.63;
    let id = 0;
    for (let z = ALLEY.zStart - 0.3; z >= ALLEY.zEnd; z -= step) {
      const c = centerX(z);
      const dx = side * (ALLEY.channelIn + ALLEY.channelOut) / 2;
      const yaw = alleyYaw(z);
      const mid = (ALLEY.channelIn + ALLEY.channelOut) / 2;
      const m = M(c + dx, 0, z, 0, yaw, 0);
      const open = (id % 7 === 5);
      const grate = (id % 8 === 2);
      if (!open) {
        if (grate) {
          b.add(new THREE.BoxGeometry(0.325, 0.028, step - 0.014), mats.grateMetal, m);
          // dark slots across the grate
          for (let s = -2; s <= 2; s++) {
            b.add(new THREE.BoxGeometry(0.26, 0.006, 0.035), mats.gutterHole, M(c + dx, 0.016, z + s * 0.105, 0, yaw, 0));
          }
        } else {
          b.add(new THREE.BoxGeometry(0.325, 0.038, step - 0.014), mats.gutterConcrete, m);
          // two little lifting notches
          b.add(new THREE.BoxGeometry(0.024, 0.006, 0.06), mats.gutterHole, M(c + dx - side * 0.09, 0.0205, z, 0, yaw, 0));
        }
      }
      // moss/weed at lid seams occasionally
      if (rng() < 0.28 && side < 0) {
        const wm = M(c + side * (ALLEY.roadHalf + 0.01), 0.03, z + (rng() - 0.5) * 0.3, 0, rng() * 6, 0, 0.6 + rng() * 0.6, 0.4 + rng() * 0.6, 1);
        b.add(weedGeo(seedRand(rng)), mats.weed, wm);
      } else if (rng() < 0.22 && side > 0) {
        const wm = M(c + (ALLEY.channelOut + 0.06), 0.05, z + (rng() - 0.5) * 0.3, 0, rng() * 6, 0, 0.5 + rng() * 0.6, 0.35 + rng() * 0.55, 1);
        b.add(weedGeo(seedRand(rng)), mats.weed, wm);
      }
      id++;
    }
  }

  // ---------- Tar-sealed cracks ----------
  const crackRng = mulberry32(4242);
  function addCrack(z0, dx0, len, drift) {
    const pts = [];
    let z = z0, dx = dx0;
    for (let i = 0; i <= 16; i++) {
      const zw = z - (i / 16) * len;
      dx += (crackRng() - 0.5) * drift;
      dx = clamp(dx, -1.82, 1.82);
      pts.push([centerX(zw) + dx, 0.0036, zw]);
    }
    root.tube(mats.tar, pts, 0.006 + crackRng() * 0.004, 4, 24);
    // branch
    if (crackRng() < 0.6) {
      const bi = 5 + Math.floor(crackRng() * 6);
      const bp = pts[bi]; const bpts = [[bp[0], bp[1], bp[2]]];
      let bdx = crackRng() < 0.5 ? 1 : -1;
      for (let j = 1; j < 5; j++) bpts.push([bp[0] + bdx * j * 0.12 + (crackRng() - 0.5) * 0.1, 0.0036, bp[2] - j * 0.3 - crackRng() * 0.2]);
      root.tube(mats.tar, bpts, 0.004, 4, 10);
    }
  }
  const cracks = [
    [33, -0.6, 6, 0.5], [25, 0.8, 7, 0.6], [18, -0.2, 5, 0.5], [9, 1.2, 4, 0.4], [2, -1.0, 6, 0.7],
    [-6, 0.4, 8, 0.6], [-15, -0.8, 5, 0.5], [-24, 1.0, 5, 0.5], [-33, -0.3, 6, 0.6], [39, 0.5, 4, 0.5],
    [-39, 0.9, 6, 0.5]
  ];
  for (const c of cracks) addCrack(...c);

  // ---------- Faded paint: edge lines, stop line, 止まれ ----------
  {
    // edge lines (broken, worn)
    for (const side of [-1, 1]) {
      for (let z = 42; z > -58; z -= 3.0) {
        if (crackRng() < 0.18) continue;
        const len = 1.9 + crackRng() * 0.7;
        const s = [];
        for (let k = 0; k <= 3; k++) {
          const zz = z - (k / 3) * len; const c = centerX(zz) + side * 1.74;
          s.push({ xL: c - 0.06, xR: c + 0.06, yL: 0.0035, yR: 0.0035, z: zz, uL: 0, uR: 0.12, v: zz });
        }
        b.add(ribbonGeo(s), crackRng() < 0.5 ? mats.paintWhite : mats.paintWorn);
      }
    }
    // stop line
    {
      const z = 30.4, c = centerX(z);
      b.add(ribbonGeo([
        { xL: c - 1.62, xR: c + 1.62, yL: 0.004, yR: 0.004, z: z + 0.16, uL: 0, uR: 1, v: 0 },
        { xL: c - 1.62, xR: c + 1.62, yL: 0.004, yR: 0.004, z: z - 0.16, uL: 0, uR: 1, v: 1 }
      ]), mats.paintWorn);
    }
    // faint center dashes
    for (let z = 24; z > -50; z -= 7.5) {
      const s = [];
      for (let k = 0; k <= 2; k++) {
        const zz = z - k * 0.9; const c = centerX(zz);
        s.push({ xL: c - 0.055, xR: c + 0.055, yL: 0.0032, yR: 0.0032, z: zz, uL: 0, uR: 0.11, v: zz });
      }
      b.add(ribbonGeo(s), mats.paintWorn);
    }
  }

  // ---------- Manhole covers (flat, flush iron discs) ----------
  for (const mh of [{ z: 30.2, dx: 0.72 }, { z: -3.2, dx: -0.75 }, { z: -25.4, dx: 0.55 }]) {
    // upright cylinder (axis Y): circular iron lid sits flush with the asphalt
    const m = M(centerX(mh.z) + mh.dx, 0.008, mh.z, 0, 0, mh.z * 0.7);
    b.add(new THREE.CylinderGeometry(0.335, 0.335, 0.016, 32), mats.manhole, m);
  }

  // ---------- Painted 止まれ decal (separate transparent mesh) ----------
  if (mats.stopText) {
    const z = 32.9, x = centerX(z) + 0.55;
    const geo = new THREE.PlaneGeometry(0.9, 1.55);
    const mesh = new THREE.Mesh(geo, mats.stopText);
    mesh.rotation.set(-Math.PI / 2, 0, alleyYaw(z));
    mesh.position.set(x, 0.0075, z);
    mesh.renderOrder = 2;
    mesh.receiveShadow = false;
    scene.add(mesh);
  }

  // dark shoulder / ground under walls (prevents seeing through gaps)
  {
    const samples = [];
    for (let z = ALLEY.zStart + 8; z >= ALLEY.zEnd - 8; z -= 4) {
      const c = centerX(z);
      samples.push({ xL: c - 18, xR: c + 18, yL: -0.03, yR: -0.03, z, uL: 0, uR: 8, v: z / 4 });
    }
    b.add(ribbonGeo(samples), mats.groundDark);
  }
}

// small tuft of weeds geometry (a few tapered blades) for gutters / wall bases
export function weedGeo(seed) {
  const rng = mulberry32(seed);
  const pos = [], nor = [], uv = [], idx = [];
  const blades = 5 + Math.floor(rng() * 5);
  for (let i = 0; i < blades; i++) {
    const ang = rng() * Math.PI * 2, len = 0.09 + rng() * 0.16, wdt = 0.014 + rng() * 0.018;
    const bx = (rng() - 0.5) * 0.06, bz = (rng() - 0.5) * 0.06;
    const lean = (rng() - 0.5) * 0.14;
    const dx = Math.cos(ang), dz = Math.sin(ang);
    const base = pos.length / 3;
    pos.push(bx - dz * wdt, 0, bz + dx * wdt, bx + dz * wdt, 0, bz - dx * wdt, bx + dx * lean, len, bz + dz * lean);
    for (let k = 0; k < 3; k++) { nor.push(0, 0.5, 0.8); }
    uv.push(0, 0, 1, 0, 0.5, 1);
    idx.push(base, base + 1, base + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

function seedRand(rng) { return Math.floor(rng() * 100000); }
