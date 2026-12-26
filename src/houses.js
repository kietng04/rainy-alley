// Japanese residential houses lining both sides of the alley. Everything is generated procedurally
// and merged by the Batcher; only lights / glow sprites are separate scene objects.
import * as THREE from 'three/webgpu';
import { M, Frame, quadGeo, triGeo, mulberry32, randRange, pick, clamp } from './kit.js';
import { addPottedPlant, addShrub, leafCluster, addBroadleafTree, addPineTree, bone } from './nature.js';
import { centerX, alleyYaw, ALLEY } from './alley.js';

const PI = Math.PI;

// ----------------------------------------------------------------- windows
function addWindow(F, mats, world, o) {
  const { z, y, w, h } = o;
  const frame = o.frame || mats.frameAlum;
  const lit = o.lit || null;
  const x = 0.0;
  // dark reveal behind the glass
  F.box(mats.trimWoodDark, 0.025, h + 0.12, w + 0.12, x + 0.012, y, z);
  // glass / lit pane — crop the interior texture differently per window so curtains/rooms vary
  let u0 = 0, v0 = 0, u1 = 1, v1 = 1;
  if (lit) {
    const h1 = Math.abs(Math.sin(z * 12.9898 + y * 78.233 + w * 3.7)) % 1;
    const h2 = Math.abs(Math.sin(z * 4.13 + y * 31.71 + h * 1.9)) % 1;
    u0 = h1 * 0.26; u1 = 1 - h2 * 0.26; v0 = h2 * 0.12; v1 = 1 - h1 * 0.12;
  }
  F.wallQuad(lit || mats.glassDark, w, h, 0.034, y, z, u0, v0, u1, v1);
  // outer frame
  const fx = 0.055;
  F.box(frame, 0.075, 0.075, w + 0.16, fx, y + h / 2 + 0.035, z);
  F.box(frame, 0.075, 0.075, w + 0.16, fx, y - h / 2 - 0.035, z);
  F.box(frame, 0.075, h + 0.14, 0.075, fx, y, z + w / 2 + 0.035);
  F.box(frame, 0.075, h + 0.14, 0.075, fx, y, z - w / 2 - 0.035);

  const style = o.style || 'sliding';
  if (style === 'sliding' || style === 'awning') {
    // center mullion (double sliding sash) + thin inner frames
    F.box(frame, 0.045, h, 0.05, fx + 0.01, y, z);
    if (style === 'sliding') {
      F.box(frame, 0.04, h, 0.03, fx + 0.005, y, z - w * 0.24);
      F.box(frame, 0.04, h, 0.03, fx + 0.005, y, z + w * 0.24);
    }
  } else if (style === 'shoji') {
    // wooden grid (shoji / yukimi shoji)
    for (const dz of [-w / 4, 0, w / 4]) F.box(mats.trimWood, 0.04, h, 0.032, fx + 0.01, y, z + dz);
    for (const dy of [-h / 3, 0, h / 3]) F.box(mats.trimWood, 0.04, 0.034, w, fx + 0.012, y + dy, z);
  } else if (style === 'lattice') {
    // wooden lattice (koshi) in front of glass
    const n = Math.max(5, Math.round(w / 0.075));
    for (let i = 0; i < n; i++) {
      const zz = z - w * 0.46 + (i / (n - 1)) * w * 0.92;
      F.box(mats.trimWood, 0.034, h, 0.024, 0.095, y, zz);
    }
    F.box(mats.trimWood, 0.04, 0.045, w + 0.04, 0.098, y + h * 0.33, z);
    F.box(mats.trimWood, 0.04, 0.045, w + 0.04, 0.098, y - h * 0.33, z);
  }
  // optional security bars
  if (o.bars) {
    const n = Math.round(w / 0.14);
    for (let i = 0; i <= n; i++) {
      F.cyl(mats.metalGalv, 0.011, 0.011, h + 0.1, 6, 0.15, y, z - w / 2 + (i / n) * w);
    }
    F.cyl(mats.metalGalv, 0.013, 0.013, w + 0.06, 6, 0.15, y + h * 0.28, z, 0, 0, PI / 2);
    F.cyl(mats.metalGalv, 0.013, 0.013, w + 0.06, 6, 0.15, y - h * 0.28, z, 0, 0, PI / 2);
  }
  // sill
  F.box(o.sillMat || mats.concreteBase, 0.17, 0.055, w + 0.26, 0.075, y - h / 2 - 0.1, z);
  // storm-shutter box above
  if (o.shutter) {
    F.box(mats.metalDark, 0.14, 0.17, w + 0.24, 0.075, y + h / 2 + 0.2, z);
    F.box(mats.metalGalv, 0.02, 0.025, w + 0.22, 0.148, y + h / 2 + 0.145, z);
  }
  // small curtains visible? handled by texture emissive map
  if (lit && o.spill) {
    const p = F.pt(0.55, y, z);
    world.addPointLight({ x: p.x, y: p.y, z: p.z, color: o.spillColor || 0xffb066, intensity: o.spill, distance: o.spillDist || 6, decay: 2 });
  }
}

// ----------------------------------------------------------------- doors
function addDoor(F, mats, world, o) {
  const { z, w = 1.0, h = 2.02, style = 'panel' } = o;
  const frame = o.frame || mats.frameAlum;
  const woodMat = o.woodMat || mats.woodWarm;
  const y0 = 0.34, yc = y0 + h / 2;
  // reveal
  F.box(mats.trimWoodDark, 0.025, h + 0.1, w + 0.12, 0.01, yc, z);
  // outer frame
  F.box(frame, 0.085, 0.085, w + 0.2, 0.055, y0 + h + 0.045, z);
  F.box(frame, 0.085, h + 0.1, 0.085, 0.055, yc, z + w / 2 + 0.045);
  F.box(frame, 0.085, h + 0.1, 0.085, 0.055, yc, z - w / 2 - 0.045);

  if (style === 'sliding') {
    const pw = w / 2 - 0.03;
    // left pane lit frosted, right pane dark glass with reflection
    F.box(frame, 0.05, h, pw, 0.045, yc, z + pw / 2 + 0.008);
    F.box(frame, 0.05, h, pw, 0.06, yc, z - pw / 2 - 0.008);
    F.wallQuad(o.litMat || mats.windowWarm, pw - 0.09, h - 0.1, 0.074, yc, z + pw / 2 + 0.008);
    F.wallQuad(mats.glassDark, pw - 0.09, h - 0.1, 0.088, yc, z - pw / 2 - 0.008);
    // muntins on lit pane
    F.box(frame, 0.03, h - 0.08, 0.032, 0.082, yc, z + pw / 2 + 0.008);
    F.box(frame, 0.03, 0.032, pw - 0.08, 0.082, yc + 0.25, z + pw / 2 + 0.008);
    // handle
    F.box(mats.chrome, 0.035, 0.16, 0.035, 0.1, yc + 0.05, z - 0.08);
  } else if (style === 'steel') {
    F.box(o.doorMat || mats.metalDark, 0.055, h - 0.04, w - 0.04, 0.04, yc, z);
    for (let i = 0; i < 5; i++) F.box(mats.plasticDark, 0.015, 0.025, w - 0.2, 0.072, yc + 0.45 - i * 0.09, z);
    F.box(mats.chrome, 0.045, 0.18, 0.035, 0.085, yc, z - w * 0.34);
    F.box(mats.metalGalv, 0.012, 0.2, w - 0.06, 0.07, y0 + 0.14, z);
  } else {
    // wooden panel door with vertical boards, narrow glass slot and kick plate
    F.box(woodMat, 0.055, h - 0.04, w - 0.04, 0.04, yc, z);
    for (let i = 0; i < 4; i++) F.box(mats.trimWoodDark, 0.016, h - 0.2, 0.022, 0.072, yc, z - w * 0.33 + i * w * 0.2);
    F.wallQuad(mats.windowDim, 0.16, 0.72, 0.074, yc + 0.42, z + w * 0.3);
    F.box(frame, 0.03, 0.78, 0.03, 0.078, yc + 0.42, z + w * 0.3 + 0.095);
    F.box(frame, 0.03, 0.78, 0.03, 0.078, yc + 0.42, z + w * 0.3 - 0.095);
    F.box(mats.metalGalv, 0.014, 0.22, w - 0.05, 0.073, y0 + 0.14, z);
    F.box(mats.chrome, 0.045, 0.2, 0.04, 0.088, yc, z - w * 0.36);
    F.box(mats.metalDark, 0.02, 0.1, 0.09, 0.074, yc + 0.42, z - w * 0.34);
  }
  // step (raised genkan)
  F.box(mats.concreteBase, 0.38, 0.17, w + 0.42, 0.19, 0.085, z, 0, 0, 0, 1.2);
  F.box(mats.concreteBase, 0.2, 0.17, w + 0.42, 0.1, 0.255, z, 0, 0, 0, 1.2);
  F.box(mats.concreteDark, 0.34, 0.014, w + 0.3, 0.36, 0.175, z);

  // canopy with brackets
  const cy = y0 + h + 0.34;
  F.box(o.canopyMat || mats.fascia, 0.74, 0.06, w + 0.62, 0.34, cy, z, 0, 0, -0.13);
  F.box(mats.metalGalv, 0.75, 0.014, w + 0.63, 0.34, cy + 0.038, z, 0, 0, -0.13);
  for (const sz of [-1, 1]) {
    const zz = z + sz * (w / 2 + 0.22);
    F.tube(mats.metalDark, [[0.03, cy + 0.36, zz], [0.35, cy + 0.2, zz], [0.68, cy + 0.02, zz]], 0.017, 5, 6);
    F.box(mats.metalDark, 0.07, 0.2, 0.055, 0.035, cy + 0.25, zz);
  }

  // porch lamp
  const lz = z + (o.lampSide ?? 1) * (w / 2 + 0.38);
  const ly = y0 + h + 0.48;
  F.box(mats.metalDark, 0.09, 0.2, 0.11, 0.045, ly, lz);
  F.box(o.lampMat || mats.bulbWarm, 0.075, 0.12, 0.085, 0.075, ly - 0.04, lz);
  if (world) {
    const lp = F.pt(0.2, ly - 0.04, lz);
    world.addGlow(lp.x, lp.y, lp.z, 0.65, 0xffb060, 0.32);
    if (o.porchLight) world.addPointLight({ x: lp.x, y: lp.y, z: lp.z, color: 0xffb060, intensity: o.porchLight, distance: 5.5, decay: 2 });
  }

  // address plate + nameplate beside the door
  const signDz = o.signDz ?? (w / 2 + 0.34);
  const sz = z + signDz;
  const cell = mats.signCells[(o.signCell ?? 0) % mats.signCells.length];
  F.wallQuad(mats.signAtlas, 0.25, 0.14, 0.03, 1.72, sz, cell.u0, cell.v0, cell.u1, cell.v1);
  F.box(mats.metalDark, 0.02, 0.18, 0.29, 0.018, 1.72, sz);
  if (o.mailbox !== false) {
    const mz = z - (w / 2 + 0.36);
    F.box(o.mailMat || mats.plasticGray, 0.1, 0.3, 0.34, 0.06, 1.15, mz);
    F.box(mats.metalWhite, 0.03, 0.025, 0.24, 0.112, 1.22, mz);
    F.box(mats.chrome, 0.018, 0.05, 0.05, 0.118, 1.09, mz);
  }
}
const key0 = 0;

// ----------------------------------------------------------------- AC unit
function addAC(F, mats, o) {
  // o: { x, y, z, ry, ground, scale }
  const A = F.child(o.x, o.y, o.z, o.ry || 0, 0, 0, o.scale || 1, o.scale || 1, o.scale || 1);
  const bx = 0.21; // center depth
  const bodyMat = (Math.abs(Math.sin((o.z || 0) * 12.9898 + (o.x || 0) * 78.233 + (o.y || 0) * 3.7)) > 0.56) ? mats.metalBeige : mats.metalWhite;
  A.box(bodyMat, 0.31, 0.56, 0.80, bx, 0, 0, 0, 0, 0, 0);
  A.box(mats.plasticGray, 0.014, 0.49, 0.73, bx + 0.16, 0, 0);
  // fan housing
  const fz = -0.09, fx = bx + 0.172;
  A.add(new THREE.TorusGeometry(0.205, 0.018, 6, 22), mats.plasticDark, M(fx, 0, fz, 0, PI / 2, 0));
  A.cyl(mats.plasticDark, 0.19, 0.19, 0.012, 20, fx - 0.004, 0, fz, 0, 0, PI / 2);
  // fan blades + two thin guard rings (no cross-hatch, reads clearly as an AC fan)
  for (let i = 0; i < 4; i++) {
    A.box(mats.plasticGray, 0.012, 0.30, 0.06, fx + 0.008, 0, fz, 0, i * 1.57 + 0.35, 0);
  }
  A.torus(mats.plasticGray, 0.11, 0.009, fx + 0.02, 0, fz, 0, PI / 2, 0, 5, 18);
  A.torus(mats.plasticGray, 0.158, 0.007, fx + 0.02, 0, fz, 0, PI / 2, 0, 5, 20);
  A.cyl(mats.chrome, 0.032, 0.032, 0.02, 10, fx + 0.022, 0, fz, 0, 0, PI / 2);
  // louvre panel (right hand side)
  for (let i = 0; i < 6; i++) A.box(mats.plasticGray, 0.016, 0.02, 0.18, bx + 0.17, -0.15 + i * 0.06, 0.26);
  // feet / mounting brackets
  A.box(mats.plasticDark, 0.3, 0.035, 0.07, bx, -0.3, -0.28);
  A.box(mats.plasticDark, 0.3, 0.035, 0.07, bx, -0.3, 0.28);
  if (!o.ground) {
    A.box(mats.metalDark, 0.44, 0.035, 0.04, bx + 0.02, -0.335, -0.27);
    A.box(mats.metalDark, 0.44, 0.035, 0.04, bx + 0.02, -0.335, 0.27);
    A.box(mats.metalDark, 0.035, 0.4, 0.035, bx - 0.16, -0.5, -0.27, 0, 0, -0.5);
    A.box(mats.metalDark, 0.035, 0.4, 0.035, bx - 0.16, -0.5, 0.27, 0, 0, -0.5);
  } else {
    A.box(mats.concreteBase, 0.46, 0.08, 0.95, bx + 0.02, -0.36, 0);
  }
  // refrigerant pipes
  A.tube(mats.copperPipe, [[0.02, 0.14, 0.42], [0.1, 0.22, 0.47], [0.13, 0.5, 0.46], [0.05, 0.62, 0.42]], 0.02, 5, 8);
  A.tube(mats.plasticDark, [[0.02, 0.06, 0.42], [0.08, 0.14, 0.45], [0.09, 0.4, 0.44], [0.04, 0.5, 0.42]], 0.014, 5, 8);
}

// ----------------------------------------------------------------- balconies
function addBalcony(F, mats, rng, o) {
  const { z, y, w, depth = 0.62, style = 'bars' } = o;
  // slab
  F.box(mats.concreteBase, depth, 0.13, w, depth / 2, y + 0.065, z, 0, 0, 0, 1.3);
  F.box(mats.concreteDark, depth - 0.02, 0.03, w - 0.02, depth / 2, y - 0.012, z);
  const topY = y + 1.1;
  const frontX = depth - 0.035;
  // top rail + bottom rail
  F.box(mats.metalDark, 0.055, 0.045, w, frontX, topY, z);
  F.box(mats.metalDark, 0.04, 0.035, w, frontX, y + 0.22, z);
  // corner posts
  for (const sz of [-1, 1]) {
    F.box(mats.metalDark, 0.05, 1.0, 0.05, frontX, y + 0.62, z + sz * (w / 2 - 0.025));
    F.box(mats.metalDark, depth - 0.06, 0.045, 0.05, depth / 2, topY, z + sz * (w / 2 - 0.025));
    // side railing bars
    if (style === 'bars') {
      for (let i = 1; i <= 3; i++) F.box(mats.metalDark, 0.02, 0.88, 0.02, 0.03 + (i / 4) * (depth - 0.09), y + 0.64, z + sz * (w / 2 - 0.025));
    } else if (style === 'wood') {
      for (let i = 0; i < 3; i++) F.box(mats.woodWeathered, depth - 0.08, 0.11, 0.03, depth / 2, y + 0.36 + i * 0.27, z + sz * (w / 2 - 0.025));
    }
  }
  if (style === 'bars') {
    const n = Math.max(6, Math.floor(w / 0.115));
    for (let i = 1; i < n; i++) {
      F.box(mats.metalDark, 0.02, 0.92, 0.02, frontX, y + 0.65, z - w / 2 + (i / n) * w);
    }
  } else if (style === 'panel') {
    F.box(o.panelMat || mats.plasterGray, 0.035, 0.84, w - 0.08, frontX - 0.005, y + 0.64, z);
    for (let i = 0; i < 3; i++) F.box(mats.metalDark, 0.04, 0.018, w - 0.08, frontX + 0.014, y + 0.35 + i * 0.28, z);
  } else if (style === 'wood') {
    for (let i = 0; i < 4; i++) F.box(mats.woodWeathered, 0.035, 0.13, w - 0.06, frontX, y + 0.3 + i * 0.23, z);
  }
  if (style !== 'wood') {
    // vertical mid post
    F.box(mats.metalDark, 0.045, 0.95, 0.045, frontX, y + 0.62, z + w / 2 - 0.02);
  }
  // laundry pole brackets + pole
  if (o.pole !== false) {
    const py = y + 1.78, px = depth - 0.16;
    F.cyl(mats.metalGalv, 0.022, 0.022, w - 0.12, 7, px, py, z, PI / 2, 0, 0);
    for (const sz of [-1, 1]) {
      const zz = z + sz * (w / 2 - 0.12);
      F.tube(mats.metalGalv, [[0.02, py - 0.06, zz], [0.16, py - 0.06, zz], [0.16, py + 0.1, zz], [px, py, zz]], 0.016, 5, 8);
    }
  }
  // optional items on balcony
  if (o.ac) addAC(F, mats, { x: 0.02 + (o.acX ?? 0.12), y: y + 0.13 + 0.3, z: z + (o.acZ ?? w * 0.24), ground: false });
  if (o.pots) {
    for (let i = 0; i < o.pots; i++) {
      addPottedPlant(F, mats, rng, { x: 0.15 + rng() * 0.25, y: y + 0.13, z: z - w / 2 + 0.25 + rng() * (w - 0.5), potR: 0.11 + rng() * 0.05, potH: 0.18 + rng() * 0.08, kind: rng() < 0.5 ? 'bush' : 'grass' });
    }
  }
}

// ----------------------------------------------------------------- roofs
function roofQuadUV(F, mat, ridgeA, ridgeB, eaveA, eaveB, tile = 1.7) {
  // ridgeA -> eaveA is the slope direction; width runs ridgeA->ridgeB
  const wLen = Math.hypot(ridgeB[0] - ridgeA[0], ridgeB[1] - ridgeA[1], ridgeB[2] - ridgeA[2]);
  const sLen = Math.hypot(eaveA[0] - ridgeA[0], eaveA[1] - ridgeA[1], eaveA[2] - ridgeA[2]);
  const uW = wLen / tile, vS = sLen / tile;
  // corners: ridgeA (u=0,v=0), eaveA (0,vS), eaveB (uW,vS), ridgeB (uW,0)
  F.quad(mat, ridgeA, eaveA, eaveB, ridgeB, [0, 0], [0, vS], [uW, vS], [uW, 0]);
}

function gutterAndSpout(F, mats, rng, { ex, ey, W, w, h, zEnds, downZ }) {
  // half-round eave gutter approximated with cylinder along Z
  F.cyl(mats.gutterPipe, 0.062, 0.062, W, 8, ex, ey, 0, PI / 2, 0, 0);
  // end caps
  for (const s of [-1, 1]) F.sphere(mats.gutterPipe, 0.065, ex, ey, s * (W / 2), 1, 1, 0.4, 8, 6);
  // downspout on the facade
  const dz = downZ ?? (w / 2 - 0.16);
  const topX = Math.min(ex - 0.02, 0.35);
  F.tube(mats.gutterPipe, [
    [ex, ey, dz], [ex - 0.06, ey - 0.2, dz], [0.11, ey - 0.38, dz], [0.075, ey - 0.7, dz],
    [0.075, 1.6, dz], [0.075, 0.42, dz], [0.16, 0.16, dz], [0.28, 0.1, dz]
  ], 0.038, 6, 22);
  // straps
  for (const yy of [1.0, 2.3, 3.6, h - 0.6]) {
    if (yy < ey) F.box(mats.metalDark, 0.05, 0.035, 0.11, 0.07, yy, dz);
  }
}

function addGableRoof(F, mats, rng, o) {
  // Ridge runs along Z (parallel to the street). Roof slopes toward the alley (+X) and back (-X).
  const { depth, w, h, rise, eaveX = 0.62, eaveZ = 0.12, roofMat, tile = 1.75 } = o;
  const W = w + eaveZ * 2;
  const xR = -depth / 2, yR = h + rise;
  const xF = eaveX, yF = h - 0.08;
  const xB = -depth - eaveX, yB = h - 0.08;
  // front (alley) slope
  roofQuadUV(F, roofMat, [xR, yR, W / 2], [xR, yR, -W / 2], [xF, yF, W / 2], [xF, yF, -W / 2], tile);
  // back slope (reverse winding to face up/back)
  roofQuadUV(F, roofMat, [xR, yR, -W / 2], [xR, yR, W / 2], [xB, yB, -W / 2], [xB, yB, W / 2], tile);
  // underside (soffit) — slightly lowered, reversed winding
  const dy = -0.09;
  const underMat = mats.trimWoodDark;
  F.quad(underMat, [xF - 0.02, yF + dy, -W / 2], [xF - 0.02, yF + dy, W / 2], [xR, yR + dy, W / 2], [xR, yR + dy, -W / 2], [0, 0], [1, 0], [1, 1], [0, 1]);
  // fascia along the eave
  F.box(mats.fascia, 0.065, 0.15, W + 0.03, xF + 0.02, yF - 0.055, 0);
  F.box(mats.trimWoodDark, 0.05, 0.1, W + 0.03, xB - 0.02, yB - 0.04, 0);
  // exposed rafters under the front eave
  const nR = Math.max(5, Math.round(W / 0.42));
  const slopeAng = Math.atan2(yR - yF, xF - xR);
  const rLen = Math.hypot(xF - xR, yR - yF) * 0.94;
  const rcx = (xF + xR) / 2 - 0.02, rcy = (yF + yR) / 2 - 0.13;
  for (let i = 0; i < nR; i++) {
    const zz = -W / 2 + 0.12 + (i / (nR - 1)) * (W - 0.24);
    // box along local X, tilted by -slopeAng? slope rises toward -X: from eave (+X,low) to ridge (-X,high) => angle = PI - slopeAng around Z gives dir (-cos, +sin)
    F.box(mats.trimWood, rLen, 0.075, 0.055, rcx, rcy, zz, 0, 0, PI - slopeAng);
  }
  // ridge cap (segmented round tiles) + end ornaments
  F.cyl(roofMat === mats.metalRoof || roofMat === mats.metalRoofDark || roofMat === mats.metalRoofBlue ? roofMat : mats.roofDark, 0.12, 0.12, W + 0.06, 10, xR, yR + 0.04, 0, PI / 2, 0, 0);
  for (const s of [-1, 1]) {
    F.box(mats.roofDark, 0.26, 0.34, 0.11, xR, yR + 0.12, s * (W / 2 + 0.04), 0, 0, 0);
    F.sphere(mats.roofDark, 0.12, xR + 0.1, yR + 0.2, s * (W / 2 + 0.09), 0.6, 1, 0.5, 8, 6);
  }
  // gable end triangles (wall infill at body width)
  for (const s of [-1, 1]) {
    const zz = s * (w / 2 + 0.001);
    const A = [0, h, zz], B = [-depth, h, zz], C = [xR, yR, zz];
    const uv = [[0, 0], [depth / 2, 0], [depth / 4, rise / 2]];
    if (s > 0) F.add(triGeo(A, C, B, uv[0], uv[2], uv[1]), o.gableMat || mats.trimWoodDark);
    else F.add(triGeo(B, C, A, uv[1], uv[2], uv[0]), o.gableMat || mats.trimWoodDark);
    // barge boards on gable overhang
    const ang = slopeAng;
    F.box(mats.fascia, Math.hypot(depth / 2 + eaveX, rise + 0.08), 0.13, 0.055, (xF + xR) / 2, (yF + yR) / 2 - 0.01, zz + s * 0.04, 0, 0, PI - ang);
  }
  // gutter + downspout
  gutterAndSpout(F, mats, rng, { ex: xF + 0.07, ey: yF - 0.08, W, w, h, downZ: (o.downSide ?? 1) * (w / 2 - 0.18) });
}

function addFlatRoof(F, mats, rng, o) {
  const { depth, w, h } = o;
  // parapet ring
  const ph = 0.42, pt = 0.2;
  F.box(o.parapetMat || mats.concreteBase, pt, ph, w + 0.08, 0.0, h + ph / 2, 0, 0, 0, 0, 1.3);
  F.box(o.parapetMat || mats.concreteBase, pt, ph, w + 0.08, -depth, h + ph / 2, 0, 0, 0, 0, 1.3);
  F.box(o.parapetMat || mats.concreteBase, depth + pt, ph, pt, -depth / 2, h + ph / 2, w / 2 + 0.04, 0, 0, 0, 1.3);
  F.box(o.parapetMat || mats.concreteBase, depth + pt, ph, pt, -depth / 2, h + ph / 2, -w / 2 - 0.04, 0, 0, 0, 1.3);
  // coping
  F.box(mats.concreteBase, 0.3, 0.055, w + 0.16, 0.0, h + ph + 0.02, 0, 0, 0, 0, 1.3);
  F.box(mats.concreteBase, 0.3, 0.055, w + 0.16, -depth, h + ph + 0.02, 0, 0, 0, 0, 1.3);
  F.box(mats.concreteBase, depth + 0.22, 0.055, 0.3, -depth / 2, h + ph + 0.02, w / 2 + 0.04, 0, 0, 0, 1.3);
  F.box(mats.concreteBase, depth + 0.22, 0.055, 0.3, -depth / 2, h + ph + 0.02, -w / 2 - 0.04, 0, 0, 0, 1.3);
  // roof floor
  F.box(mats.concreteDark, depth - 0.1, 0.04, w - 0.1, -depth / 2, h + 0.03, 0);
  // rooftop water tank / AC / antenna (vary with rng)
  if (o.tank) {
    const tx = -depth * 0.55, tz = w * 0.18, ty = h + 0.55;
    F.cyl(mats.metalWhite, 0.72, 0.72, 1.25, 16, tx, ty + 0.62, tz);
    F.sphere(mats.metalWhite, 0.72, tx, ty + 1.25, tz, 1, 0.32, 1, 16, 8);
    for (const sx of [-1, 0, 1]) for (const szz of [-1, 1]) F.box(mats.metalGalv, 0.08, 1.1, 0.08, tx + sx * 0.5, h + 0.56, tz + szz * 0.45);
    F.box(mats.metalGalv, 1.5, 0.08, 1.2, tx, h + 1.1, tz);
  }
  if (o.roofAc) {
    addAC(F, mats, { x: -depth * 0.35, y: h + 0.42, z: -w * 0.2, ground: true });
  }
  // TV antenna
  if (o.antenna) {
    const ax = -depth * 0.3, az = -w * 0.28;
    F.cyl(mats.metalGalv, 0.022, 0.026, 2.6, 6, ax, h + 1.7, az);
    F.cyl(mats.metalGalv, 0.016, 0.016, 1.5, 5, ax, h + 2.65, az, 0, 0, PI / 2);
    for (let i = 0; i < 7; i++) F.cyl(mats.metalGalv, 0.012, 0.012, 0.62 - Math.abs(i - 3) * 0.06, 4, ax - 0.65 + i * 0.22, h + 2.65, az, PI / 2, 0, 0);
    F.cyl(mats.metalGalv, 0.012, 0.012, 1.5, 5, ax, h + 2.2, az, PI / 2, 0, 0);
  }
  // drain scupper + downspout on back corner
  F.tube(mats.gutterPipe, [[-depth + 0.15, h + 0.12, -w / 2 + 0.2], [-depth + 0.07, h - 0.2, -w / 2 + 0.2], [-depth + 0.07, 0.3, -w / 2 + 0.2]], 0.035, 6, 10);
}

function addShedRoof(F, mats, rng, o) {
  // single metal slope: high at the back, low at the alley eave
  const { depth, w, h, rise = 0.72, eaveX = 0.52, eaveZ = 0.16, roofMat } = o;
  const W = w + eaveZ * 2, tile = 1.35;
  const xR = -depth, xE = eaveX;
  const yR = h + rise, yE = h - 0.06;
  roofQuadUV(F, roofMat || mats.metalRoof, [xR, yR, W / 2], [xR, yR, -W / 2], [xE, yE, W / 2], [xE, yE, -W / 2], tile);
  // soffit + fascia
  F.quad(mats.trimWoodDark, [xE - 0.02, yE - 0.09, -W / 2], [xE - 0.02, yE - 0.09, W / 2], [xR - 0.02, yR - 0.09, W / 2], [xR - 0.02, yR - 0.09, -W / 2], [0, 0], [1, 0], [1, 1], [0, 1]);
  F.box(mats.fascia, 0.065, 0.16, W, xE + 0.02, yE - 0.05, 0);
  // rafters
  const slopeAng = Math.atan2(yR - yE, xE - xR);
  const rLen = Math.hypot(xE - xR, yR - yE);
  const nR = Math.max(5, Math.round(W / 0.5));
  for (let i = 0; i < nR; i++) {
    const zz = -W / 2 + 0.14 + (i / (nR - 1)) * (W - 0.28);
    F.box(mats.trimWood, rLen * 0.96, 0.07, 0.05, (xE + xR) / 2, (yE + yR) / 2 - 0.14, zz, 0, 0, PI - slopeAng);
  }
  // standing seams are in the texture; add a few raised seam strips for silhouette
  for (let i = 0; i <= Math.floor(W / 0.6); i++) {
    const zz = -W / 2 + i * 0.6;
    F.box(mats.metalDark, rLen, 0.035, 0.028, (xE + xR) / 2, (yE + yR) / 2 + 0.035, zz, 0, 0, PI - slopeAng);
  }
  // side triangles filling the gap
  for (const s of [-1, 1]) {
    const zz = s * (w / 2 + 0.001);
    const A = [0, h, zz], B = [-depth, h + rise, zz], C = [-depth, h, zz];
    if (s > 0) F.add(triGeo(A, B, C, [0, 0], [depth / 2, 0], [depth / 2, 0.5]), o.gableMat || mats.trimWoodDark);
    else F.add(triGeo(A, C, B, [0, 0], [depth / 2, 0.5], [depth / 2, 0]), o.gableMat || mats.trimWoodDark);
  }
  gutterAndSpout(F, mats, rng, { ex: xE + 0.06, ey: yE - 0.075, W, w, h, downZ: (o.downSide ?? -1) * (w / 2 - 0.16) });
}

function addGableFrontRoof(F, mats, rng, o) {
  // Gable end faces the alley (ridge runs perpendicular to the street, along X).
  const { depth, w, h, rise = 1.35, frontOver = 0.42, eaveZ = 0.5 } = o;
  const zE = w / 2 + eaveZ;
  const x0 = frontOver, x1 = -depth - 0.35;
  const yR = h + rise, yE = h - 0.12;
  const xm = (x0 + x1) / 2, xLen = x0 - x1;
  // right slope (z from 0 to +zE): normal up/+z
  {
    const sl = Math.hypot(yR - yE, zE);
    F.quad(o.roofMat, [x0, yR, 0], [x1, yR, 0], [x1, yE, zE], [x0, yE, zE], [0, 0], [xLen / 1.75, 0], [xLen / 1.75, sl / 1.75], [0, sl / 1.75]);
    // left slope (z from 0 to -zE)
    F.quad(o.roofMat, [x1, yR, 0], [x0, yR, 0], [x0, yE, -zE], [x1, yE, -zE], [0, 0], [xLen / 1.75, 0], [xLen / 1.75, sl / 1.75], [0, sl / 1.75]);
    // soffit undersides
    F.quad(mats.trimWoodDark, [x1, yR - 0.08, zE - 0.06], [x0, yE - 0.08, zE - 0.06], [x0, yR - 0.08, 0], [x1, yR - 0.08, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
    F.quad(mats.trimWoodDark, [x0, yR - 0.08, 0], [x0, yE - 0.08, -zE + 0.06], [x1, yE - 0.08, -zE + 0.06], [x1, yR - 0.08, 0], [0, 0], [1, 0], [1, 1], [0, 1]);
  }
  // ridge cap along X
  F.cyl(o.ridgeMat || mats.roofDark, 0.115, 0.115, xLen + 0.12, 10, xm, yR + 0.045, 0, 0, 0, PI / 2);
  // gable ornaments at the front end
  F.box(mats.roofDark, 0.16, 0.3, 0.3, x0 + 0.04, yR + 0.12, 0);
  // fascia/bargeboards along the front gable
  const bLen = Math.hypot(x0 - x1, 0) ; // not needed; bargeboards run down slopes:
  const sl = Math.hypot(zE, yR - yE);
  const angZ = Math.atan2(yR - yE, zE);
  for (const s of [-1, 1]) {
    // sloped bargeboard from ridge (x0, yR) to eave corner (x0, yE, s*zE)
    F.box(mats.fascia, 0.08, 0.15, sl, x0 + 0.02, (yR + yE) / 2, s * zE / 2, 0, s * angZ, 0);
  }
  // gable wall triangle facing +X
  {
    const A = [0.012, h, w / 2], B = [0.012, h, -w / 2], C = [0.012, h + rise - 0.05, 0];
    F.add(triGeo(A, B, C, [0, 0], [w / 1.8, 0], [w / 3.6, rise / 1.8]), o.gableMat || mats.woodDark);
    // decorative ventilation slats in the gable
    for (let i = 0; i < 5; i++) F.box(mats.trimWoodDark, 0.03, 0.055, w * 0.34, 0.035, h + 0.35 + i * 0.11, 0);
    F.box(mats.trimWoodDark, 0.035, 0.5, 0.07, 0.035, h + 0.52, w * 0.17);
    F.box(mats.trimWoodDark, 0.035, 0.5, 0.07, 0.035, h + 0.52, -w * 0.17);
  }
  // gutter along the front eave? Eaves are on the sides; add downspout on the front corner
  F.tube(mats.gutterPipe, [[zE - 0.05, yE - 0.02, 0.25], [zE - 0.05, yE - 0.3, 0.1], [0.09, yE - 0.44, 0.09], [0.075, 1.4, 0.09], [0.075, 0.38, 0.09], [0.2, 0.14, 0.09]], 0.038, 6, 18);
  for (const s of [-1, 1]) {
    // side eave gutters (rough)
    F.cyl(mats.gutterPipe, 0.06, 0.06, xLen, 8, xm, yE - 0.065, s * (zE + 0.04), 0, 0, PI / 2);
  }
}

// ----------------------------------------------------------------- facade extras
function addFacadeServices(F, mats, rng, o) {
  const { w, h, zDoor } = o;
  // electric meter box
  {
    const mz = pick(rng, [-w / 2 + 0.45, w / 2 - 0.45, zDoor + 1.25]);
    const my = 1.7 + rng() * 0.25;
    F.box(mats.plasticGray, 0.12, 0.3, 0.22, 0.06, my, mz);
    F.cyl(mats.plasticDark, 0.065, 0.065, 0.02, 12, 0.128, my + 0.03, mz, 0, 0, PI / 2);
    F.tube(mats.metalGalv, [[0.05, my + 0.15, mz], [0.05, my + 0.7, mz], [0.04, h - 0.9, mz], [0.04, h - 0.25, mz]], 0.018, 5, 8);
  }
  // gas water heater (gasterm) on wall for some houses
  if (o.heater) {
    const hz = o.heaterZ, hy = 1.65;
    F.box(mats.plasticWhite, 0.23, 0.62, 0.46, 0.12, hy, hz, 0, 0, 0, 1.3);
    F.box(mats.plasticGray, 0.02, 0.4, 0.3, 0.242, hy - 0.03, hz);
    for (let i = 0; i < 5; i++) F.box(mats.plasticDark, 0.014, 0.025, 0.26, 0.252, hy - 0.16 + i * 0.07, hz);
    F.tube(mats.metalGalv, [[0.1, hy - 0.31, hz + 0.1], [0.08, hy - 0.75, hz + 0.12], [0.06, 0.7, hz + 0.12]], 0.02, 5, 8);
    F.tube(mats.copperPipe, [[0.1, hy - 0.31, hz - 0.1], [0.07, hy - 0.65, hz - 0.12], [0.06, 0.7, hz - 0.12]], 0.018, 5, 8);
  }
  // exposed vertical drain pipe on the other corner
  {
    const pz = (o.pipeSide ?? 1) * (w / 2 - 0.1);
    F.cyl(mats.metalGalv, 0.024, 0.024, h - 0.5, 6, 0.06, (h - 0.5) / 2 + 0.25, pz);
    for (const yy of [0.9, 2.4, 4.0]) if (yy < h - 0.2) F.box(mats.metalDark, 0.06, 0.03, 0.1, 0.055, yy, pz);
  }
}

function addDecals(F, mats, rng, o) {
  const { w, h, zDoor } = o;
  if (mats._hasGrime) {
    const xs = [0.006];
    // streaks from under the eaves and at corners
    const spots = [
      { z: w / 2 - 0.45, y: h - 2.0, sw: 0.55, sh: 3.4, op: 1 },
      { z: -w / 2 + 0.6, y: h - 1.8, sw: 0.5, sh: 3.0, op: 0.9 },
      { z: pick(rng, [-w * 0.22, w * 0.12, w * 0.32]), y: h - 1.5, sw: 0.38 + rng() * 0.25, sh: 2.3 + rng() * 0.8, op: 0.8 },
      { z: zDoor + pick(rng, [-0.8, 0.8]), y: 1.9, sw: 0.35, sh: 2.5, op: 0.65 }
    ];
    for (const s of spots) {
      // texture canvas covers whole 0..1
      F.wallQuad(mats.grimeDecal, s.sw, s.sh, 0.008, clamp(s.y, 1.5, h - 1.2), s.z);
    }
    // darker damp band at the base
    F.box(mats.concreteDark, 0.012, 0.22 + rng() * 0.12, w - 0.1, 0.006, 0.55, 0);
  }
  if (mats._hasMoss) {
    const spots = [
      { z: -w / 2 + 0.55, y: 0.42, sw: 0.9 }, { z: w / 2 - 0.7, y: 0.36, sw: 0.7 },
      { z: pick(rng, [-w * 0.3, w * 0.2]), y: 0.3, sw: 0.5 }
    ];
    for (const s of spots) F.wallQuad(mats.mossDecal, s.sw * (1 + rng() * 0.4), s.sw * 0.55, 0.01, s.y, s.z);
  }
}

// ----------------------------------------------------------------- main house builder
function buildHouse({ b, mats, world, rng, side, zc, w, setback, style, index, openFront = false }) {
  const depth = 6.3 + rng() * 1.9;
  const h1 = 2.8 + rng() * 0.22;
  const h2 = 2.5 + rng() * 0.32;
  const h = h1 + h2;
  const rise = 1.15 + rng() * 0.55;

  const x0 = centerX(zc) + side * (ALLEY.facadeBase + setback);
  const yaw = (side === 1 ? PI : 0) + alleyYaw(zc);
  const H = new Frame(b, M(x0, 0, zc, 0, yaw, 0));

  // style configuration
  let wallLow, wallHigh, roof = 'gable', roofMat = mats.roofSlate, gableMat = mats.trimWoodDark;
  let frameMat = mats.frameAlum, trim = mats.trimWood, hasBalcony = false, balconyStyle = 'bars', balconyY = h1 + 0.08;
  let doorStyle = 'panel', doorWood = mats.woodWarm, doorW = 1.0, doorZ = 0, doorLit = mats.windowWarm;
  let doorPorch = 0, doorLamp = mats.bulbWarm;
  let win2Style = 'sliding', win2Shutter = false, win1Style = 'sliding';
  let fence = 'block', fenceH = 1.2;
  let shutterShop = false, shopSign = false;
  let treeSpecies = null;

  switch (style) {
    case 'mortarKawara':
      wallLow = pick(rng, [mats.mortarCream, mats.mortarGray, mats.mortarWhite, mats.mortarWarm]);
      wallHigh = rng() < 0.55 ? wallLow : pick(rng, [mats.mortarCream, mats.woodWeathered]);
      roof = 'gable'; roofMat = pick(rng, [mats.roofSlate, mats.roofDark]);
      hasBalcony = rng() < 0.6; balconyStyle = rng() < 0.5 ? 'bars' : 'panel';
      win2Style = 'sliding'; win2Shutter = rng() < 0.4;
      doorStyle = rng() < 0.45 ? 'sliding' : 'panel'; doorWood = mats.woodWarm;
      doorPorch = rng() < 0.5 ? 4.0 : 0;
      break;
    case 'woodKawara':
      wallLow = pick(rng, [mats.mortarCream, mats.mortarGray]);
      wallHigh = pick(rng, [mats.woodDark, mats.woodWeathered, mats.woodWarm]);
      roof = 'gable'; roofMat = pick(rng, [mats.roofBrown, mats.roofDark, mats.roofSlate]);
      frameMat = mats.frameDark; trim = mats.trimWoodDark;
      hasBalcony = rng() < 0.7; balconyStyle = 'wood';
      win2Style = 'lattice'; win1Style = 'lattice';
      doorStyle = 'panel'; doorWood = mats.woodDark;
      doorPorch = rng() < 0.6 ? 4.5 : 0;
      fence = 'wood'; fenceH = 1.15;
      break;
    case 'modernFlat':
      wallLow = pick(rng, [mats.plasterWhite, mats.plasterGray, mats.plasterBeige]);
      wallHigh = wallLow;
      roof = 'flat'; frameMat = mats.frameDark;
      hasBalcony = rng() < 0.7; balconyStyle = 'panel';
      win2Style = rng() < 0.5 ? 'sliding' : 'awning'; win1Style = 'awning';
      doorStyle = rng() < 0.5 ? 'steel' : 'panel'; doorWood = mats.woodDark;
      doorPorch = rng() < 0.55 ? 4.0 : 0; doorLamp = rng() < 0.4 ? mats.bulbCool : mats.bulbWarm;
      fence = 'block'; fenceH = 1.05;
      break;
    case 'plasterKawara':
      wallLow = pick(rng, [mats.mortarPink, mats.mortarCream, mats.plasterBeige, mats.mortarWarm]);
      wallHigh = wallLow;
      roof = 'gable'; roofMat = rng() < 0.65 ? mats.roofOrange : mats.roofBrown;
      hasBalcony = rng() < 0.4; balconyStyle = 'bars';
      win2Style = pick(rng, ['sliding', 'lattice', 'sliding']); win2Shutter = rng() < 0.5;
      doorStyle = pick(rng, ['panel', 'sliding']); doorWood = mats.woodRed;
      doorPorch = rng() < 0.6 ? 4.2 : 0;
      break;
    case 'woodMetal':
      wallLow = pick(rng, [mats.woodDark, mats.woodWeathered, mats.mortarGray]);
      wallHigh = pick(rng, [mats.woodDark, mats.woodWeathered, mats.woodBlack]);
      roof = 'shed'; roofMat = pick(rng, [mats.metalRoof, mats.metalRoofDark, mats.metalRoofBlue]);
      frameMat = mats.frameDark; trim = mats.trimWoodDark; gableMat = mats.woodDark;
      hasBalcony = rng() < 0.45; balconyStyle = 'wood';
      win2Style = 'sliding'; win1Style = 'sliding';
      doorStyle = rng() < 0.5 ? 'steel' : 'panel'; doorWood = mats.woodDark;
      doorPorch = rng() < 0.45 ? 3.8 : 0;
      fence = rng() < 0.6 ? 'wood' : 'block'; fenceH = 1.0;
      break;
    case 'gableFrontWood':
      wallLow = pick(rng, [mats.woodDark, mats.mortarCream, mats.woodWeathered]);
      wallHigh = pick(rng, [mats.woodDark, mats.woodWarm, mats.woodWeathered]);
      roof = 'gableFront'; roofMat = pick(rng, [mats.roofDark, mats.roofSlate, mats.roofBrown]);
      frameMat = mats.frameDark; trim = mats.trimWoodDark; gableMat = mats.woodDark;
      win2Style = 'shoji';
      win1Style = 'lattice';
      doorStyle = 'sliding'; doorLit = mats.windowShoji;
      doorPorch = 5.0; doorLamp = mats.bulbDim;
      fence = 'wood'; fenceH = 1.2;
      break;
    case 'shopRow':
      wallLow = pick(rng, [mats.mortarGray, mats.mortarCream, mats.mortarBlue]);
      wallHigh = pick(rng, [mats.woodDark, mats.woodWeathered, mats.mortarCream]);
      roof = 'gable'; roofMat = pick(rng, [mats.roofDark, mats.metalRoofDark]);
      frameMat = mats.frameDark; gableMat = mats.woodDark;
      shutterShop = true; shopSign = true;
      hasBalcony = rng() < 0.5; balconyStyle = 'bars';
      win2Style = 'sliding';
      doorPorch = 0;
      fence = 'none';
      break;
  }

  // ---------- Body ----------
  H.box(mats.concreteBase, depth + 0.06, 0.36, w + 0.06, -depth / 2 + 0.01, 0.18, 0, 0, 0, 0, 1.4);
  if (shutterShop) {
    H.box(wallLow, depth, h1, w, -depth / 2, h1 / 2, 0, 0, 0, 0, 2.4);
    H.box(wallHigh, depth - 0.04, h2, w, -depth / 2 - 0.01, h1 + h2 / 2, 0, 0, 0, 0, 2.4);
  } else {
    H.box(wallLow, depth, h1, w, -depth / 2, h1 / 2, 0, 0, 0, 0, 2.4);
    if (wallHigh === wallLow) {
      H.box(wallHigh, depth, h2, w, -depth / 2, h1 + h2 / 2, 0, 0, 0, 0, 2.4);
    } else {
      // slightly recessed upper cladding for a shadow line
      H.box(wallHigh, depth - 0.035, h2, w, -depth / 2 - 0.015, h1 + h2 / 2, 0, 0, 0, 0, wallHigh === mats.woodDark || wallHigh === mats.woodWeathered || wallHigh === mats.woodWarm || wallHigh === mats.woodBlack ? 1.15 : 2.4);
    }
  }
  // floor band trim
  if (style !== 'modernFlat') {
    H.box(trim, 0.1, 0.13, w + 0.04, 0.01, h1 + 0.02, 0);
    // corner boards
    H.box(trim, 0.1, h, 0.11, 0.005, h / 2, w / 2 - 0.055);
    H.box(trim, 0.1, h, 0.11, 0.005, h / 2, -w / 2 + 0.055);
  }
  // eave shadow line / cornice band for flat roofs
  if (roof === 'flat') H.box(mats.concreteBase, 0.08, 0.1, w + 0.06, 0.02, h - 0.12, 0);

  // ---------- Roof ----------
  if (roof === 'gable') {
    addGableRoof(H, mats, rng, { depth, w, h, rise, eaveX: 0.62 + rng() * 0.14, roofMat, gableMat, downSide: rng() < 0.5 ? 1 : -1 });
  } else if (roof === 'flat') {
    addFlatRoof(H, mats, rng, { depth, w, h, tank: rng() < 0.6, roofAc: rng() < 0.7, antenna: rng() < 0.7, parapetMat: wallLow === mats.plasterWhite ? mats.plasterWhite : mats.concreteBase });
  } else if (roof === 'shed') {
    addShedRoof(H, mats, rng, { depth, w, h, rise: 0.62 + rng() * 0.35, roofMat, gableMat, downSide: rng() < 0.5 ? 1 : -1 });
  } else if (roof === 'gableFront') {
    addGableFrontRoof(H, mats, rng, { depth, w, h, rise: 1.35 + rng() * 0.35, roofMat, gableMat });
  }

  // ---------- Layout ground floor ----------
  // Door sits toward one side, big ground window on the other, leaving room for AC & plants
  const doorSideZ = (rng() < 0.5 ? 1 : -1);
  doorZ = doorSideZ * (w * 0.24);
  const win1Z = -doorSideZ * (w * 0.24);
  const win1W = Math.min(1.8, w * 0.3), win1H = 1.35;
  const win1Y = 1.55;

  if (shutterShop) {
    // closed roll-up shutter shopfront
    const sw = Math.min(3.0, w * 0.52), sh = 2.35, sz = -w * 0.06;
    H.box(mats.trimWoodDark, 0.06, sh + 0.2, sw + 0.22, 0.02, 0.36 + sh / 2, sz);
    H.wallQuad(mats.shutter, sw, sh, 0.055, 0.36 + sh / 2, sz);
    // remove extra slat lines (the slat texture already carries the relief)
    H.box(mats.metalGalv, 0.14, 0.22, sw + 0.3, 0.08, 0.36 + sh + 0.2, sz);
    // small side door + shop sign
    addDoor(H, mats, world, { z: doorSideZ * (w * 0.36), w: 0.86, h: 1.95, style: 'steel', frame: mats.frameDark, lampMat: mats.bulbCool, mailbox: false, porchLight: 0, signCell: index + 3, signDz: doorSideZ * (w * 0.36) + doorSideZ * 0.62 });
    // shop sign board (canvas-like: use sign atlas cell enlarged)
    const cell = mats.signCells[(index * 5 + 2) % mats.signCells.length];
    H.box(mats.trimWoodDark, 0.08, 0.62, sw + 0.3, 0.03, 3.15, sz);
    H.wallQuad(mats.signAtlas, sw * 0.8, 0.48, 0.075, 3.15, sz, cell.u0, cell.v0, cell.u1, cell.v1);
    H.box(mats.bulbDim, 0.05, 0.04, 0.2, 0.2, 3.44, sz); // little lamp above sign
    const gp = H.pt(0.4, 3.42, sz);
    world.addGlow(gp.x, gp.y, gp.z, 1.2, 0xffb060, 0.4);
    world.addPointLight({ x: gp.x, y: gp.y, z: gp.z, color: 0xffb060, intensity: 3.2, distance: 7, decay: 2 });
  } else {
    addDoor(H, mats, world, {
      z: doorZ, w: doorW, style: doorStyle, frame: frameMat, woodMat: doorWood, litMat: doorLit, lampMat: doorLamp,
      canopyMat: style === 'modernFlat' ? mats.metalDark : mats.fascia,
      porchLight: doorPorch, signCell: index * 3 + (side > 0 ? 1 : 0), signDz: (doorZ > 0 ? -1 : 1) * (doorW / 2 + 0.38)
    });
    addWindow(H, mats, world, {
      z: win1Z, y: win1Y, w: win1W, h: win1H, style: win1Style, frame: frameMat,
      lit: rng() < 0.62 ? pick(rng, mats.litWindows) : null,
      sillMat: style === 'modernFlat' ? mats.concreteBase : mats.trimWoodDark,
      bars: style === 'mortarKawara' && rng() < 0.4,
      spill: rng() < 0.55 ? 2.6 + rng() * 1.8 : 0, spillDist: 5.5
    });
  }

  // ---------- Layout second floor ----------
  const win2Y = h1 + 1.55;
  const win2W = Math.min(1.85, w * 0.3), win2H = 1.22;
  const hasBalconyHere = hasBalcony && !shutterShop;
  if (hasBalconyHere) {
    const bw = Math.min(w * 0.62, win2W + 1.35);
    const bz = doorSideZ * w * 0.12;
    addBalcony(H, mats, rng, { z: bz, y: balconyY - 0.02, w: bw, depth: 0.66, style: balconyStyle, ac: rng() < 0.7, acZ: -bw * 0.26, pots: rng() < 0.45 ? 2 : 0, panelMat: wallLow === mats.plasterWhite ? mats.plasterWhite : mats.plasterGray });
    // sliding glass door behind balcony
    const litBal = rng() < 0.72 ? pick(rng, mats.litWindows) : null;
    addWindow(H, mats, world, {
      z: bz, y: win2Y + 0.15, w: win2W, h: 1.75, style: win2Style === 'shoji' ? 'shoji' : 'sliding', frame: frameMat, lit: litBal,
      sillMat: mats.concreteBase, spill: litBal ? 2.0 : 0, spillDist: 5.5
    });
    // extra narrow window beside balcony if width allows
    const sideZ = bz - Math.sign(bz || 1) * (bw * 0.5 + 0.85);
    if (Math.abs(sideZ) + 0.55 < w / 2) {
      const lit2 = rng() < 0.4 ? pick(rng, [mats.windowSoft, mats.windowDim, mats.windowAmber, mats.windowBlinds]) : null;
      addWindow(H, mats, world, { z: sideZ, y: win2Y + 0.1, w: 0.8, h: 1.05, style: rng() < 0.5 ? 'awning' : 'lattice', frame: frameMat, lit: lit2 });
    }
  } else {
    // two upper windows
    const litA = rng() < 0.55 ? pick(rng, mats.litWindows) : null;
    const litB = rng() < 0.4 ? pick(rng, [...mats.litWindows, mats.windowCool]) : null;
    addWindow(H, mats, world, {
      z: win1Z * 0.95, y: win2Y, w: win2W, h: win2H, style: win2Style, frame: frameMat, lit: litA,
      shutter: win2Shutter, sillMat: style === 'modernFlat' ? mats.concreteBase : mats.trimWoodDark,
      spill: litA ? 1.8 : 0, spillDist: 5.5
    });
    if (w > 6.0) {
      addWindow(H, mats, world, { z: doorZ * 0.9, y: win2Y, w: 0.95, h: 1.05, style: pick(rng, ['awning', 'sliding', 'lattice']), frame: frameMat, lit: litB, sillMat: mats.trimWoodDark });
    }
  }

  // ---------- Facade services & decals ----------
  addFacadeServices(H, mats, rng, {
    w, h, zDoor: doorZ,
    heater: rng() < 0.55, heaterZ: (doorZ > 0 ? -1 : 1) * (w / 2 - 0.55),
    pipeSide: rng() < 0.5 ? 1 : -1
  });
  addDecals(H, mats, rng, { w, h, zDoor: doorZ });

  // Wall-mounted AC near ground (not where the door is) + drain hose
  if (!shutterShop && rng() < 0.75) {
    const acZ = (doorZ > 0 ? 1 : -1) * (w / 2 - 0.72);
    const acY = 2.5 + rng() * 0.25;
    addAC(H, mats, { x: 0.02, y: acY, z: acZ, ground: false });
  }
  // Ground-standing AC + propane cylinders / buckets near the wall
  if (rng() < 0.55) {
    const acZ = clamp(win1Z + (rng() - 0.5) * 1.4, -w / 2 + 0.9, w / 2 - 0.9);
    addAC(H, mats, { x: 0.06, y: 0.36 + 0.36, z: acZ, ground: true });
  }

  // ---------- Boundary wall / fence + gate ----------
  const front = setback; // local X of the plot boundary (toward alley)
  const zDoorGate = doorZ;
  let gateOpenZ = zDoorGate;
  if (setback > 0.32) {
    const gateHalf = 0.62;
    const wallH = fenceH + (rng() * 0.15);
    const fenceMat = fence === 'block' ? (rng() < 0.5 ? mats.blockWall : mats.blockWallMossy) : mats.woodWeathered;
    const segs = [[-w / 2, gateOpenZ - gateHalf], [gateOpenZ + gateHalf, w / 2]];
    if (fence !== 'none' && !openFront) {
      for (const [zA, zB] of segs) {
        const len = zB - zA; if (len < 0.35) continue;
        const zc2 = (zA + zB) / 2;
        if (fence === 'block') {
          H.box(fenceMat, 0.13, wallH, len, front, wallH / 2 + 0.04, zc2, 0, 0, 0, 1.55);
          H.box(mats.blockCap, 0.2, 0.07, len + 0.02, front, wallH + 0.08, zc2, 0, 0, 0, 1.3);
          // pilasters
          const np = Math.max(1, Math.round(len / 1.9));
          for (let i = 0; i <= np; i++) {
            const pz = zA + (i / np) * len;
            if (i === 0 && Math.abs(pz - (gateOpenZ - gateHalf)) < 0.1) continue;
            if (i === np && Math.abs(pz - (gateOpenZ + gateHalf)) < 0.1) continue;
            H.box(fenceMat, 0.24, wallH + 0.14, 0.24, front, (wallH + 0.14) / 2 + 0.03, pz, 0, 0, 0, 1.55);
            H.box(mats.blockCap, 0.3, 0.07, 0.3, front, wallH + 0.18, pz);
          }
          // moss decals on wall base
          if (mats._hasMoss) H.wallQuad(mats.mossDecal, 0.55, 0.32, front + 0.075, 0.3, zc2 + (rng() - 0.5) * len * 0.5);
        } else {
          // wooden fence: horizontal boards + posts
          const nb = Math.max(2, Math.round(len / 1.6));
          for (let i = 0; i <= nb; i++) H.box(mats.trimWood, 0.09, wallH + 0.08, 0.09, front, (wallH + 0.08) / 2, zA + (i / nb) * len);
          const nPl = Math.floor(wallH / 0.17);
          for (let i = 0; i < nPl; i++) H.box(mats.woodWeathered, 0.032, 0.145, len, front + 0.035, 0.12 + i * 0.17, zc2, 0, 0, 0, 1.0);
          H.box(mats.trimWood, 0.07, 0.06, len, front + 0.01, wallH + 0.03, zc2);
        }
      }
      // gate posts
      if (fence === 'block') {
        for (const s of [-1, 1]) {
          const pz = gateOpenZ + s * gateHalf;
          H.box(fenceMat, 0.34, wallH + 0.32, 0.34, front, (wallH + 0.32) / 2 + 0.03, pz, 0, 0, 0, 1.55);
          H.box(mats.blockCap, 0.42, 0.075, 0.42, front, wallH + 0.38, pz);
        }
        // nameplate + address on gate post facing the alley
        const cell = mats.signCells[(index * 7 + 5) % mats.signCells.length];
        H.wallQuad(mats.signAtlas, 0.27, 0.15, front + 0.182, 1.35, gateOpenZ + gateHalf, cell.u0, cell.v0, cell.u1, cell.v1);
        H.box(mats.metalDark, 0.02, 0.19, 0.31, front + 0.168, 1.35, gateOpenZ + gateHalf);
      } else if (fence === 'wood') {
        for (const s of [-1, 1]) {
          const pz = gateOpenZ + s * gateHalf;
          H.box(mats.trimWood, 0.14, wallH + 0.24, 0.14, front, (wallH + 0.24) / 2, pz);
          H.box(mats.blockCap, 0.22, 0.06, 0.22, front, wallH + 0.27, pz);
        }
        const cell = mats.signCells[(index * 7 + 5) % mats.signCells.length];
        H.box(mats.trimWoodDark, 0.035, 0.2, 0.3, front + 0.075, 1.3, gateOpenZ + gateHalf);
        H.wallQuad(mats.signAtlas, 0.26, 0.145, front + 0.095, 1.3, gateOpenZ + gateHalf, cell.u0, cell.v0, cell.u1, cell.v1);
      }
      // metal gate (closed) in the opening
      {
        const gw = gateHalf * 2 - 0.08, gh = fenceH - 0.08, gx = front - 0.01;
        const gMat = fence === 'wood' ? mats.metalDark : mats.metalDark;
        H.box(gMat, 0.035, 0.045, gw, gx, gh + 0.12, gateOpenZ);
        H.box(gMat, 0.035, 0.045, gw, gx, 0.18, gateOpenZ);
        const n = 7;
        for (let i = 0; i <= n; i++) H.box(gMat, 0.025, gh, 0.028, gx, gh / 2 + 0.15, gateOpenZ - gw / 2 + (i / n) * gw);
        H.box(mats.chrome, 0.05, 0.12, 0.04, gx + 0.04, gh * 0.55 + 0.12, gateOpenZ - gw / 2 + 0.18);
        // little roof cap over gate posts? skip
      }
    }
  } else {
    // tiny setback: narrow concrete apron + step
    H.box(mats.concreteBase, 0.42, 0.05, w * 0.7, 0.2, 0.025, -doorSideZ * 0.05, 0, 0, 0, 1.3);
  }

  // ---------- Plants ----------
  // potted plants: near the door, along the wall, or on the front apron
  const potBaseX = setback > 0.32 ? front - 0.1 : 0.3;
  const nPots = 2 + Math.floor(rng() * 3);
  for (let i = 0; i < nPots; i++) {
    let pz;
    if (i === 0) pz = doorZ + (doorZ > 0 ? -1 : 1) * (doorW / 2 + 0.5);
    else pz = -w / 2 + 0.55 + rng() * (w - 1.1);
    const px = setback > 0.32 ? Math.min(front - 0.2 - rng() * 0.25, front - 0.12) : 0.26 + rng() * 0.1;
    if (Math.abs(pz - doorZ) < 0.5 && setback <= 0.32) continue;
    const potR = 0.14 + rng() * 0.1, potH = 0.24 + rng() * 0.14;
    addPottedPlant(H, mats, rng, { x: px, y: 0, z: pz, potR, potH, kind: pick(rng, ['shrub', 'bush', 'tall', 'grass', 'shrub']) });
  }
  // garden shrub & tree in the setback strip / behind boundary wall
  if (setback > 0.5) {
    for (let i = 0; i < 2; i++) {
      const sz = -w / 2 + 0.8 + rng() * (w - 1.6);
      if (Math.abs(sz - doorZ) < 1.0) continue;
      addShrub(H, mats, rng, front - 0.55 - rng() * 0.2, 0.05, sz, 0.42 + rng() * 0.28, 14, { mat: rng() < 0.5 ? mats.leaf : mats.leafDark });
    }
    if (index >= 2 && index <= 14 && zc < 31 && zc > -52 && rng() < 0.78) {
      const tz = (rng() < 0.5 ? 1 : -1) * (w / 2 - 1.0);
      const lean = 1.2 + rng() * 0.7;
      const wantPine = ((index + (side > 0 ? 2 : 0)) % 4) === 2;
      treeSpecies = wantPine ? 'pine' : 'broadleaf';
      if (wantPine) addPineTree(H, mats, rng, { x: front - 0.85, z: tz, height: 5.6 + rng() * 0.9, leanX: lean, leanZ: -tz * 0.22 });
      else addBroadleafTree(H, mats, rng, { x: front - 0.9, z: tz, height: 6.1 + rng() * 1.1, canopyR: 1.65 + rng() * 0.45, leanX: lean + 0.35, leanZ: -tz * 0.3 });
    }
  }
  return { x0, zc, w, side, style, height: h + rise, tree: treeSpecies };
}

// ----------------------------------------------------------------- generate both rows
export function buildHouses({ b, mats, world }) {
  const rng = mulberry32(20261226);
  const stylesL = ['mortarKawara', 'woodKawara', 'modernFlat', 'plasterKawara', 'woodMetal', 'mortarKawara', 'gableFrontWood', 'modernFlat', 'woodKawara', 'woodMetal', 'shopRow', 'mortarKawara', 'plasterKawara', 'woodKawara', 'modernFlat', 'mortarKawara'];
  const stylesR = ['woodMetal', 'mortarKawara', 'shopRow', 'woodKawara', 'modernFlat', 'plasterKawara', 'woodMetal', 'mortarKawara', 'gableFrontWood', 'woodKawara', 'modernFlat', 'mortarKawara', 'woodMetal', 'shopRow', 'plasterKawara', 'mortarKawara'];
  const houses = [];
  for (const side of [-1, 1]) {
    const styles = side < 0 ? stylesL : stylesR;
    let zTop = 62.0;
    let idx = 0;
    while (zTop > -66) {
      const style = styles[idx % styles.length];
      let w = 5.9 + rng() * 1.5;
      if (style === 'gableFrontWood' || style === 'shopRow') w = 6.2 + rng() * 0.7;
      if (style === 'modernFlat') w = 6.0 + rng() * 1.0;
      const zc = zTop - w / 2;
      if (zc < -67) break;
      // narrower setbacks near camera start for canyon feel, a little more space around mid-alley
      let setback;
      const r = rng();
      if (style === 'gableFrontWood') setback = 0.75 + rng() * 0.25;
      else if (style === 'shopRow') setback = 0.04 + rng() * 0.06;
      else if (r < 0.28) setback = 0.04 + rng() * 0.1;
      else if (r < 0.66) setback = 0.2 + rng() * 0.3;
      else setback = 0.55 + rng() * 0.5;
      const isVendingHouse = side === 1 && idx === 5;
      if (isVendingHouse) setback = 0.95; // open frontage kept clear for the vending machine
      const h = buildHouse({ b, mats, world, rng, side, zc, w, setback, style, index: idx, openFront: isVendingHouse });
      houses.push({ ...h, setback, idx });
      const gap = setback < 0.15 ? 0.03 + rng() * 0.12 : 0.05 + rng() * 0.22;
      zTop -= w + gap;
      idx++;
    }
  }
  // start-end closure behind the player: a row of dim house fronts facing back down the alley
  {
    const zRow = 65.0, cx = centerX(64.5);
    const fronts = [
      { dx: -6.6, w: 6.4, h: 6.4, mat: mats.mortarGray, z: 65.2 },
      { dx: 0.0, w: 6.9, h: 7.3, mat: mats.mortarWarm, z: 66.2 },
      { dx: 6.7, w: 6.3, h: 6.1, mat: mats.mortarCream, z: 65.4 }
    ];
    for (const f of fronts) {
      // faces -Z (toward the walker looking back), body extends away toward +Z
      const F = new Frame(b, M(cx + f.dx, 0, f.z, 0, 0, 0));
      F.box(f.mat, f.w, f.h, 7.6, 0, f.h / 2, 3.8, 0, 0, 0, 2.4);
      F.box(mats.concreteBase, f.w + 0.1, 0.4, 0.14, 0, 0.2, -0.03, 0, 0, 0, 1.3);
      // roof slab & eave overhanging toward the player
      F.box(mats.roofDark, f.w + 0.8, 0.16, 8.5, 0, f.h + 0.22, 3.7, 0, 0, 0, 1.7);
      F.box(mats.fascia, f.w + 0.8, 0.16, 0.08, 0, f.h + 0.1, -0.5);
      F.box(mats.roofDark, f.w + 0.5, 0.32, 0.25, 0, f.h + 0.44, -0.35);
      // lit windows on the face turned toward the player (-Z)
      const litMats = [mats.windowAmber, mats.windowSoft, mats.windowDim, mats.windowWarm, mats.windowBlinds, mats.windowFrost];
      for (let k = 0; k < 3; k++) {
        const wx = -f.w * 0.32 + k * f.w * 0.32 + (rng() - 0.5) * 0.35;
        const wy = 1.65 + (k === 1 ? 2.65 : 0.0) + rng() * 0.35;
        const ww = 0.82 + rng() * 0.3, wh = 0.9 + rng() * 0.25;
        const lit = rng() < 0.7;
        F.box(lit ? pick(rng, litMats) : mats.glassDark, ww, wh, 0.05, wx, wy, -0.035);
        F.box(mats.frameDark, ww + 0.14, 0.06, 0.08, wx, wy + wh / 2 + 0.03, -0.06);
        F.box(mats.frameDark, ww + 0.14, 0.06, 0.08, wx, wy - wh / 2 - 0.03, -0.06);
        F.box(mats.frameDark, 0.055, wh, 0.08, wx, wy, -0.06);
      }
      // door + small lamp
      const dz = f.w * 0.3;
      F.box(mats.woodDark, 0.95, 2.0, 0.07, dz, 1.36, -0.04);
      F.box(mats.bulbDim, 0.12, 0.16, 0.09, dz + 0.7, 2.55, -0.08);
      const lp = F.pt(dz + 0.7, 2.55, -0.25);
      world.addGlow(lp.x, lp.y, lp.z, 1.2, 0xffb060, 0.35);
    }
  }

  // distant backdrop: a cluster of real houses closing the far end of the alley (after the bend)
  const backdropHouses = [
    { z: -71.5, dx: -6.6, w: 7.8, h: 6.1, rise: 1.3, depth: 6.4, mat: mats.mortarGray, roofMat: mats.roofDark },
    { z: -74.5, dx: 0.8, w: 8.4, h: 6.9, rise: 1.45, depth: 6.8, mat: mats.mortarWarm, roofMat: mats.roofSlate },
    { z: -69.5, dx: 7.4, w: 6.8, h: 5.8, rise: 1.15, depth: 6.0, mat: mats.plasterWhite, roofMat: mats.roofBrown },
    { z: -77.5, dx: -11.0, w: 6.4, h: 7.8, rise: 1.2, depth: 6.2, mat: mats.plasterGray, roofMat: mats.roofDark }
  ];
  for (const bd of backdropHouses) {
    // local +X points toward the player (+Z world), so the gable end faces the alley
    const F = new Frame(b, M(centerX(bd.z) + bd.dx, 0, bd.z, 0, -PI / 2 + alleyYaw(bd.z), 0));
    F.box(bd.mat, bd.depth, bd.h, bd.w, -bd.depth / 2, bd.h / 2, 0, 0, 0, 0, 2.4);
    F.box(mats.concreteBase, bd.depth + 0.06, 0.36, bd.w + 0.06, -bd.depth / 2, 0.18, 0, 0, 0, 0, 1.4);
    F.box(mats.trimWood, 0.1, 0.13, bd.w + 0.04, 0.01, 2.86, 0);
    addGableFrontRoof(F, mats, rng, { depth: bd.depth, w: bd.w, h: bd.h, rise: bd.rise, roofMat: bd.roofMat, gableMat: mats.woodDark, frontOver: 0.36, eaveZ: 0.46 });
    const litMats = mats.litWindows;
    for (let k = 0; k < 3; k++) {
      const wz = -bd.w * 0.3 + k * bd.w * 0.3 + (rng() - 0.5) * 0.3;
      addWindow(F, mats, null, { z: wz, y: bd.h - 1.55, w: 1.05 + rng() * 0.2, h: 1.05, style: rng() < 0.5 ? 'sliding' : 'lattice', frame: mats.frameDark, lit: rng() < 0.62 ? pick(rng, litMats) : null });
    }
    addWindow(F, mats, null, { z: -bd.w * 0.24, y: 1.65, w: 1.35, h: 1.2, style: pick(rng, ['sliding', 'shoji', 'lattice']), frame: mats.frameDark, lit: rng() < 0.72 ? pick(rng, litMats) : null });
    addDoor(F, mats, null, { z: bd.w * 0.26, w: 0.95, style: rng() < 0.4 ? 'steel' : 'panel', frame: mats.frameDark, woodMat: mats.woodDark, signCell: bd.w * 7 | 0, porchLight: 0 });
  }
  return houses;
}
