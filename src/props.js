// Utility poles, dense overhead wires, retro street lamps, vending machine, traffic cones, and the distant car.
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { M, Frame, quadGeo, sagPoints, mulberry32, pick, clamp } from './kit.js';
import { centerX, alleyYaw, ALLEY } from './alley.js';

const PI = Math.PI;

function wireBetween(b, mat, a, c, sag, radius, seg = 16) {
  const pts = sagPoints(a, c, sag, seg);
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = new THREE.TubeGeometry(curve, seg * 2, radius, 4, false);
  b.add(geo, mat);
  geo.dispose();
}

function addInsulator(F, mats, x, y, z = 0) {
  F.cyl(mats.insulator, 0.042, 0.058, 0.15, 8, x, y, z);
  F.torus(mats.insulator, 0.055, 0.021, x, y - 0.025, z, PI / 2, 0, 0, 6, 12);
  F.torus(mats.insulator, 0.049, 0.019, x, y + 0.018, z, PI / 2, 0, 0, 6, 12);
  F.sphere(mats.insulator, 0.03, x, y + 0.085, z, 1, 1, 1, 8, 6);
}

function addPole(b, mats, world, def) {
  const { z, side, lamp, transformer, shadow } = def;
  const px = centerX(z) + side * 2.44;
  const yaw = alleyYaw(z);
  const F = new Frame(b, M(px, 0, z, 0, yaw, 0));
  const H = 9.35;

  // tapered concrete pole
  F.cyl(mats.metalPole, 0.11, 0.19, H, 14, 0, H / 2, 0, 0, 0, 0, false, 1.6);
  F.cyl(mats.concreteBase, 0.23, 0.25, 0.34, 14, 0, 0.17, 0, 0, 0, 0, false, 1.2);
  // yellow/black hazard band
  F.cyl(mats.hazard, 0.181, 0.189, 0.92, 14, 0, 1.28, 0);
  // step bolts
  for (let i = 0; i < 14; i++) {
    const y = 2.25 + i * 0.46;
    const s = i % 2 ? 1 : -1;
    F.cyl(mats.metalGalv, 0.012, 0.012, 0.3, 5, s * 0.21, y, 0, 0, 0, PI / 2);
  }

  // crossarms (local X across the alley, wires run along Z)
  const topY = 8.85, lowY = 8.2, comY = 6.55;
  F.box(mats.metalGalv, 2.25, 0.085, 0.095, 0, topY, 0);
  F.box(mats.metalGalv, 1.65, 0.08, 0.085, 0, lowY, 0);
  F.box(mats.metalGalv, 1.0, 0.075, 0.075, 0, comY, 0);
  // diagonal braces
  for (const s of [-1, 1]) {
    F.tube(mats.metalGalv, [[0, topY - 0.55, 0.05], [s * 0.55, topY - 0.28, 0.06], [s * 1.02, topY - 0.02, 0.06]], 0.017, 5, 6);
    F.tube(mats.metalGalv, [[0, lowY - 0.45, -0.05], [s * 0.45, lowY - 0.22, -0.06], [s * 0.78, lowY - 0.02, -0.06]], 0.015, 5, 6);
  }
  // insulators
  const topIns = [-0.94, 0, 0.94], lowIns = [-0.62, 0.62];
  topIns.forEach((x) => addInsulator(F, mats, x, topY + 0.115));
  lowIns.forEach((x) => addInsulator(F, mats, x, lowY + 0.11));
  // pole clamp bands
  for (const y of [comY - 0.12, topY - 0.12, H - 0.45]) F.cyl(mats.metalDark, 0.132, 0.142, 0.06, 12, 0, y, 0);
  // pole number plate
  F.box(mats.plateWhite, 0.02, 0.24, 0.14, side * -0.163, 2.25, 0, PI / 2, 0, 0);
  F.box(mats.metalDark, 0.022, 0.03, 0.2, side * -0.163, 2.25, 0, PI / 2, 0, 0);

  // transformer + cutouts (pole-mounted)
  if (transformer) {
    const tx = 0.42, ty = 7.35;
    F.cyl(mats.transformer, 0.27, 0.27, 0.7, 16, tx, ty, 0);
    F.cyl(mats.transformer, 0.29, 0.29, 0.055, 16, tx, ty + 0.375, 0);
    F.cyl(mats.transformer, 0.29, 0.29, 0.055, 16, tx, ty - 0.375, 0);
    for (const yy of [ty - 0.18, ty + 0.02, ty + 0.22]) F.torus(mats.metalDark, 0.275, 0.016, tx, yy, 0, PI / 2, 0, 0, 5, 18);
    for (const sx of [-0.12, 0.12]) F.cyl(mats.insulator, 0.035, 0.05, 0.16, 8, tx + sx, ty + 0.48, 0);
    F.box(mats.metalGalv, 0.3, 0.07, 0.09, 0.26, ty - 0.12, 0);
    F.box(mats.metalGalv, 0.3, 0.07, 0.09, 0.26, ty + 0.22, 0);
    F.tube(mats.cable, [[tx, ty + 0.56, 0], [0.4, 8.55, 0.02], [0.2, topY - 0.05, 0.02]], 0.017, 4, 8);
    // fuse cutouts
    for (const dz of [-0.14, 0.14]) {
      F.cyl(mats.insulator, 0.05, 0.06, 0.26, 8, -0.25, 7.6, dz);
      F.cyl(mats.metalGalv, 0.065, 0.065, 0.04, 8, -0.25, 7.75, dz);
      F.tube(mats.cable, [[-0.25, 7.48, dz], [-0.18, 8.0, dz * 0.6], [-0.1, lowY, dz * 0.3]], 0.012, 4, 8);
    }
  }

  // leftover cable coils
  if (def.coil) {
    for (let i = 0; i < 2; i++) F.torus(mats.cableThick, 0.27 - i * 0.025, 0.027, 0.03 + i * 0.05, comY - 0.35 - i * 0.04, 0.16, 0.18, 0.1, 0, 6, 20);
  }

  // retro street lamp
  let lampInfo = null;
  if (lamp) {
    const dir = -side; // toward road centre
    const ly = 5.55, lx = dir * 1.18;
    F.tube(mats.metalDark, [[0, 4.95, 0], [dir * 0.18, 5.24, 0], [dir * 0.55, 5.5, 0], [dir * 0.95, ly, 0], [dir * 1.18, ly, 0]], 0.038, 7, 14);
    // scroll brace
    F.torus(mats.metalDark, 0.22, 0.02, dir * 0.3, 5.06, 0, 0, 0, 0.9 * dir, 6, 16, PI * 1.25);
    F.cyl(mats.metalDark, 0.075, 0.06, 0.1, 10, lx, ly + 0.07, 0);
    // enamel shade (flared down)
    F.cyl(mats.lampEnamel, 0.06, 0.34, 0.24, 18, lx, ly - 0.06, 0, 0, 0, 0, true);
    F.torus(mats.lampEnamel, 0.335, 0.022, lx, ly - 0.18, 0, PI / 2, 0, 0, 6, 20);
    F.sphere(mats.metalDark, 0.05, lx, ly + 0.14, 0, 1, 1, 1, 8, 6);
    // warm glass bulb
    F.sphere(mats.lampGlass, 0.125, lx, ly - 0.2, 0, 1, 0.95, 1, 12, 8);
    F.cyl(mats.bulbWarm, 0.085, 0.1, 0.07, 10, lx, ly - 0.32, 0);
    lampInfo = { local: [lx, ly - 0.24, 0], dir };
  }

  return {
    z, side, px, pz: z, yaw, F,
    topY, lowY, comY, topIns, lowIns, lampInfo,
    attach: {
      hv: topIns.map((x) => [px + x, topY + 0.22, z]),
      lv: lowIns.map((x) => [px + x, lowY + 0.21, z]),
      com: [[-0.42, 0.0, 0.42].map((x) => [px + x, comY - 0.06, z])[0], [px, comY - 0.06, z], [px + 0.42, comY - 0.06, z]],
      lowCom: [-0.24, 0.24].map((x) => [px + x, comY - 0.28, z])
    }
  };
}

// ----------------------------------------------------------------- addCar
// Procedural retro Japanese sedan (boxy 1990s four-door, beveled panels, detailed front/rear, interior, wheels).
function addCar({ b, mats, world, x, z, yaw = alleyYaw(z) }) {
  const F = new Frame(b, M(x, 0, z, 0, yaw, 0));
  const R = (w, h, d, r, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, r);
  const box = (mat, w, h, d, r, x, y, z, rx = 0, ry = 0, rz = 0, seg = 2) => F.add(R(w, h, d, r, seg), mat, M(x, y, z, rx, ry, rz));
  const _up = new THREE.Vector3(0, 1, 0);
  // rounded box segment running from p0 (bottom) to p1 (top) — used for accurately placed pillars
  const segBox = (mat, w, d, p0, p1, bevel = 0.016) => {
    const a = new THREE.Vector3(...p0), c = new THREE.Vector3(...p1);
    const dir = c.clone().sub(a); const len = dir.length(); dir.normalize();
    const mid = a.clone().add(c).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(_up, dir);
    const mm = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
    F.add(R(w, len, d, bevel, 2), mat, mm);
  };

  // ---------------- wheels (with sidewalls, rim, spokes, hub), slightly steered at the front
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const steer = sz > 0 ? 0.10 : 0;
    const W = F.child(sx * 0.80, 0.325, sz * 1.335, steer, 0, 0);
    W.cyl(mats.tire, 0.325, 0.325, 0.225, 24, 0, 0, 0, 0, 0, PI / 2);
    W.torus(mats.tire, 0.262, 0.046, sx * 0.088, 0, 0, 0, PI / 2, 0, 8, 26);
    W.torus(mats.tire, 0.262, 0.04, -sx * 0.088, 0, 0, 0, PI / 2, 0, 8, 26);
    W.cyl(mats.metalGalv, 0.212, 0.212, 0.016, 24, sx * 0.100, 0, 0, 0, 0, PI / 2);
    W.cyl(mats.plasticDark, 0.178, 0.178, 0.02, 22, sx * 0.110, 0, 0, 0, 0, PI / 2);
    W.cyl(mats.carDirt, 0.092, 0.092, 0.024, 14, sx * 0.118, 0, 0, 0, 0, PI / 2);
    W.cyl(mats.chrome, 0.052, 0.064, 0.04, 12, sx * 0.124, 0, 0, 0, 0, PI / 2);
    for (let k = 0; k < 5; k++) {
      W.box(mats.metalGalv, 0.014, 0.026, 0.29, sx * 0.118, 0, 0, 0, k * 1.2566, 0);
      W.cyl(mats.chrome, 0.012, 0.012, 0.03, 6, sx * 0.128, Math.sin(k * 1.2566 + 0.63) * 0.105, Math.cos(k * 1.2566 + 0.63) * 0.105, 0, 0, PI / 2);
    }
    // mud flap behind each wheel
    F.box(mats.carDirt, 0.24, 0.17, 0.025, sx * 0.80, 0.19, sz * 1.335 - 0.36);
  }
  // painted wheel-arch flares
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    F.torus(mats.carBody, 0.365, 0.04, sx * 0.858, 0.325, sz * 1.335, 0, PI / 2, 0, 7, 22, PI);
  }

  // ---------------- body masses
  box(mats.carBody, 1.72, 0.59, 3.95, 0.07, 0, 0.705, 0, 0, 0, 0, 2);               // lower hull / full-height door skins (top at beltline y=1.0)
  box(mats.carBodyDark, 1.77, 0.13, 2.42, 0.035, 0, 0.365, -0.02, 0, 0, 0, 2);       // side sills
  box(mats.carDirt, 1.745, 0.05, 3.1, 0.02, 0, 0.30, 0, 0, 0, 0, 1);                 // grimy underside edge
  box(mats.carBody, 1.67, 0.16, 1.27, 0.055, 0, 0.88, 1.395, 0.024, 0, 0, 2);        // hood
  box(mats.carBody, 1.67, 0.34, 0.40, 0.065, 0, 0.675, 1.925, 0, 0, 0, 2);           // nose panel
  box(mats.carBody, 1.67, 0.17, 0.92, 0.055, 0, 0.885, -1.635, -0.022, 0, 0, 2);     // trunk
  box(mats.carBody, 1.67, 0.37, 0.26, 0.065, 0, 0.665, -1.985, 0, 0, 0, 2);          // rear panel
  box(mats.carBody, 1.40, 0.078, 1.66, 0.036, 0, 1.438, -0.16, 0, 0, 0, 3);          // roof
  // bumpers
  box(mats.carBody, 1.75, 0.165, 0.23, 0.06, 0, 0.54, 2.045, 0, 0, 0, 2);
  box(mats.carBodyDark, 1.70, 0.12, 0.17, 0.038, 0, 0.435, 2.078, 0, 0, 0, 2);
  box(mats.carBody, 1.75, 0.165, 0.23, 0.06, 0, 0.54, -2.025, 0, 0, 0, 2);
  box(mats.carBodyDark, 1.70, 0.11, 0.17, 0.038, 0, 0.435, -2.05, 0, 0, 0, 2);
  // chrome bumper strips
  F.box(mats.chrome, 1.62, 0.022, 0.03, 0, 0.615, 2.155);
  F.box(mats.chrome, 1.62, 0.022, 0.03, 0, 0.615, -2.135);

  // ---------------- greenhouse: interior core, glass, pillars
  box(mats.carInterior, 1.42, 0.40, 1.72, 0.03, 0, 1.17, -0.12, 0, 0, 0, 1);
  box(mats.carInterior, 1.34, 0.10, 0.34, 0.03, 0, 1.035, 0.80, 0, 0, 0, 1);        // dashboard
  for (const sx of [-1, 1]) {
    box(mats.carSeat, 0.40, 0.30, 0.18, 0.05, sx * 0.36, 1.105, -0.26, 0.14, 0, 0, 2);
    box(mats.carSeat, 0.22, 0.14, 0.10, 0.035, sx * 0.36, 1.315, -0.32, 0.1, 0, 0, 2);
    // A / B / C pillars as exact segments from the beltline up to the roof rail
    segBox(mats.carBody, 0.06, 0.082, [sx * 0.842, 0.975, 1.045], [sx * 0.664, 1.448, 0.615], 0.018);
    segBox(mats.carBody, 0.052, 0.092, [sx * 0.856, 0.975, -0.112], [sx * 0.678, 1.448, -0.112], 0.016);
    segBox(mats.carBody, 0.072, 0.155, [sx * 0.856, 0.975, -1.16], [sx * 0.668, 1.448, -0.83], 0.022);
    // roof side rail (ties roof to the pillars) + drip molding + beltline chrome
    box(mats.carBody, 0.05, 0.055, 1.64, 0.02, sx * 0.676, 1.452, -0.16, 0, 0, 0, 2);
    F.box(mats.chrome, 0.016, 0.018, 1.58, sx * 0.698, 1.452, -0.16);
    F.box(mats.chrome, 0.018, 0.026, 1.96, sx * 0.861, 0.992, -0.10);
    // black rubber weather strip along the beltline
    F.box(mats.carInterior, 0.024, 0.024, 1.96, sx * 0.851, 1.004, -0.10);
  }
  // steering wheel (RHD) + column
  F.torus(mats.carInterior, 0.145, 0.019, -0.37, 1.12, 0.70, -1.02, 0, 0, 6, 18);
  F.cyl(mats.carInterior, 0.025, 0.03, 0.26, 8, -0.37, 1.055, 0.80, -0.9, 0, 0);
  // wipers resting on the cowl
  F.tube(mats.carInterior, [[-0.52, 1.01, 1.045], [-0.24, 1.08, 1.0], [-0.02, 1.145, 0.94]], 0.011, 4, 6);
  F.tube(mats.carInterior, [[0.14, 1.01, 1.045], [0.36, 1.075, 1.0], [0.55, 1.135, 0.95]], 0.011, 4, 6);
  F.box(mats.carBodyDark, 1.50, 0.035, 0.11, 0.012, 0, 0.992, 1.058);                // cowl
  // glass
  F.quad(mats.carGlass, [-0.735, 0.995, 1.03], [0.735, 0.995, 1.03], [0.642, 1.425, 0.635], [-0.642, 1.425, 0.635], [0, 0], [1, 0], [1, 1], [0, 1]);  // windshield
  F.quad(mats.carGlass, [0.72, 0.995, -1.15], [-0.72, 0.995, -1.15], [-0.628, 1.43, -0.83], [0.628, 1.43, -0.83], [0, 0], [1, 0], [1, 1], [0, 1]);    // rear glass
  // side glass: front door + rear door, per side
  const sideQuad = (sx, zb0, zb1, zt0, zt1) => {
    // flush with the door skin at the beltline and tucked under the roof rail at the top
    const xb = 0.856, xt = 0.682, yb = 0.998, yt = 1.438;
    if (sx > 0) F.quad(mats.carGlass, [xb, yb, zb0], [xb, yb, zb1], [xt, yt, zt1], [xt, yt, zt0], [0, 0], [1, 0], [1, 1], [0, 1]);
    else F.quad(mats.carGlass, [-xb, yb, zb1], [-xb, yb, zb0], [-xt, yt, zt0], [-xt, yt, zt1], [0, 0], [1, 0], [1, 1], [0, 1]);
  };
  for (const sx of [-1, 1]) {
    sideQuad(sx, 0.95, -0.10, 0.60, -0.10);   // front door window
    sideQuad(sx, -0.165, -0.98, -0.165, -0.80); // rear door window
  }

  // ---------------- side details
  for (const sx of [-1, 1]) {
    // door handles
    box(mats.chrome, 0.035, 0.03, 0.15, 0.012, sx * 0.872, 0.855, 0.28, 0, 0, 0, 1);
    box(mats.chrome, 0.035, 0.03, 0.15, 0.012, sx * 0.872, 0.855, -0.66, 0, 0, 0, 1);
    // door seams (thin dark lines)
    for (const zz of [0.735, -0.115, -1.065]) F.box(mats.carInterior, 0.012, 0.52, 0.012, sx * 0.862, 0.705, zz);
    // chrome side moulding
    F.box(mats.chrome, 0.016, 0.026, 3.82, sx * 0.868, 0.595, -0.04);
    // mirrors
    box(mats.carBody, 0.17, 0.095, 0.10, 0.035, sx * 0.945, 1.04, 0.70, 0, 0, sx * -0.08, 2);
    box(mats.carBodyDark, 0.09, 0.035, 0.05, 0.012, sx * 0.855, 1.025, 0.70, 0, 0, 0, 1);
    F.box(mats.chrome, 0.012, 0.07, 0.085, sx * 1.032, 1.04, 0.70);
    // front fender side marker (amber)
    F.box(mats.signalAmber, 0.022, 0.035, 0.09, sx * 0.862, 0.74, 1.62);
  }
  // fuel filler lid
  F.cyl(mats.carBody, 0.072, 0.072, 0.014, 14, 0.867, 0.73, -1.42, 0, 0, PI / 2);
  F.torus(mats.carInterior, 0.074, 0.007, 0.874, 0.73, -1.42, 0, PI / 2, 0, 5, 16);

  // ---------------- front fascia
  // grille
  box(mats.carBodyDark, 0.94, 0.19, 0.06, 0.02, 0, 0.705, 2.132, 0, 0, 0, 1);
  F.box(mats.chrome, 0.97, 0.022, 0.045, 0, 0.806, 2.142);
  F.box(mats.chrome, 0.97, 0.022, 0.045, 0, 0.604, 2.142);
  for (let i = 0; i < 4; i++) F.box(mats.chrome, 0.90, 0.011, 0.032, 0, 0.648 + i * 0.038, 2.152);
  F.add(new THREE.SphereGeometry(1, 10, 8), mats.chrome, M(0, 0.706, 2.16, 0, 0, 0, 0.052, 0.038, 0.018));
  // headlights
  for (const sx of [-1, 1]) {
    box(mats.carBodyDark, 0.385, 0.185, 0.055, 0.022, sx * 0.575, 0.715, 2.118, 0, 0, 0, 2);
    F.box(mats.chrome, 0.40, 0.02, 0.04, sx * 0.575, 0.812, 2.146);
    F.box(mats.chrome, 0.40, 0.02, 0.04, sx * 0.575, 0.618, 2.146);
    box(mats.headBulb, 0.315, 0.118, 0.035, 0.015, sx * 0.565, 0.715, 2.158, 0, 0, 0, 2);
    F.add(new THREE.SphereGeometry(1, 10, 8), mats.headBulb, M(sx * 0.665, 0.715, 2.166, 0, 0, 0, 0.05, 0.05, 0.03));
    // amber corner lamp wrapping around the fender
    box(mats.signalAmber, 0.06, 0.095, 0.11, 0.02, sx * 0.795, 0.715, 2.085, 0, 0, 0, 1);
    // fog lamp
    F.cyl(mats.carBodyDark, 0.07, 0.07, 0.04, 14, sx * 0.635, 0.43, 2.14, PI / 2, 0, 0);
    F.sphere(mats.headBulb, 0.043, sx * 0.635, 0.43, 2.165, 1, 1, 0.5, 10, 6);
  }
  // lower air intake + slats
  box(mats.carBodyDark, 0.64, 0.09, 0.05, 0.018, 0, 0.425, 2.135, 0, 0, 0, 1);
  for (let i = 0; i < 3; i++) F.box(mats.plasticGray, 0.56, 0.011, 0.04, 0, 0.402 + i * 0.024, 2.158);
  // number plate (front)
  F.box(mats.carBodyDark, 0.39, 0.205, 0.02, 0, 0.535, 2.158);
  F.quad(mats.carPlate, [-0.18, 0.445, 2.171], [0.18, 0.445, 2.171], [0.18, 0.625, 2.171], [-0.18, 0.625, 2.171], [0, 0], [1, 0], [1, 1], [0, 1]);
  // tow hook cap
  F.box(mats.plasticDark, 0.07, 0.035, 0.02, -0.72, 0.50, 2.165);

  // ---------------- rear fascia
  for (const sx of [-1, 1]) {
    box(mats.tailRed, 0.42, 0.115, 0.04, 0.015, sx * 0.565, 0.80, -2.118, 0, 0, 0, 2);
    box(mats.carBodyDark, 0.46, 0.15, 0.045, 0.02, sx * 0.565, 0.80, -2.10, 0, 0, 0, 1);
    box(mats.signalAmber, 0.085, 0.10, 0.04, 0.015, sx * 0.80, 0.80, -2.088, 0, 0, 0, 1);
    box(mats.plateWhite, 0.10, 0.055, 0.035, 0.012, sx * 0.43, 0.80, -2.135, 0, 0, 0, 1);
  }
  F.box(mats.chrome, 0.82, 0.02, 0.035, 0, 0.70, -2.115);
  F.box(mats.carBodyDark, 0.39, 0.205, 0.02, 0, 0.535, -2.150);
  F.quad(mats.carPlate, [0.18, 0.445, -2.164], [-0.18, 0.445, -2.164], [-0.18, 0.625, -2.164], [0.18, 0.625, -2.164], [0, 0], [1, 0], [1, 1], [0, 1]);
  // exhaust
  F.cyl(mats.chrome, 0.032, 0.032, 0.20, 10, -0.52, 0.275, -2.10, PI / 2, 0, 0);
  // antenna
  F.cyl(mats.metalDark, 0.006, 0.012, 0.72, 5, 0.42, 1.84, -1.26, 0.24, 0, 0);
  // rear mud/grime band
  F.box(mats.carDirt, 1.50, 0.05, 0.04, 0, 0.345, -2.10);

  // ---------------- rain droplets / run-off streaks, road dirt and contact shadows
  {
    const W = mats.carWaterDecal, RW = mats.carGlassRain;
    // soft ground shadow under the whole car + darker wheel contact patches
    F.quad(mats.carShadow, [-1.04, 0.011, 2.34], [1.04, 0.011, 2.34], [1.04, 0.011, -2.34], [-1.04, 0.011, -2.34], [0, 0], [1, 0], [1, 1], [0, 1]);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      F.quad(mats.carShadowWheel, [sx * 0.80 - 0.26, 0.0135, sz * 1.335 + 0.44], [sx * 0.80 + 0.26, 0.0135, sz * 1.335 + 0.44], [sx * 0.80 + 0.26, 0.0135, sz * 1.335 - 0.44], [sx * 0.80 - 0.26, 0.0135, sz * 1.335 - 0.44], [0, 0], [1, 0], [1, 1], [0, 1]);
    }
    // muddy splashes along the lower body sides, rear bumper and front valence
    for (const sx of [-1, 1]) {
      const x = sx * 0.868;
      if (sx > 0) F.quad(mats.carDirtDecal, [x, 0.36, 0.90], [x, 0.36, -1.02], [x, 0.69, -1.02], [x, 0.69, 0.90], [0, 1], [1, 1], [1, 0], [0, 0]);
      else F.quad(mats.carDirtDecal, [x, 0.36, -1.02], [x, 0.36, 0.90], [x, 0.69, 0.90], [x, 0.69, -1.02], [0, 1], [1, 1], [1, 0], [0, 0]);
    }
    F.quad(mats.carDirtDecal, [0.80, 0.39, -2.153], [-0.80, 0.39, -2.153], [-0.80, 0.64, -2.153], [0.80, 0.64, -2.153], [0, 1], [1, 1], [1, 0], [0, 0]);
    F.quad(mats.carDirtDecal, [-0.78, 0.37, 2.169], [0.78, 0.37, 2.169], [0.78, 0.48, 2.169], [-0.78, 0.48, 2.169], [0, 1], [1, 1], [1, 0], [0, 0]);
    // rain beads + trickles on windshield, rear glass, front side windows
    F.quad(RW, [-0.735, 1.002, 1.036], [0.735, 1.002, 1.036], [0.642, 1.432, 0.641], [-0.642, 1.432, 0.641], [0, 0], [1, 0], [1, 1], [0, 1]);
    F.quad(RW, [0.72, 1.002, -1.156], [-0.72, 1.002, -1.156], [-0.628, 1.436, -0.836], [0.628, 1.436, -0.836], [0, 0], [1, 0], [1, 1], [0, 1]);
    for (const sx of [-1, 1]) {
      const xb = 0.861, xt = 0.688, yb = 1.004, yt = 1.444;
      if (sx > 0) F.quad(RW, [xb, yb, 0.95], [xb, yb, -0.10], [xt, yt, -0.10], [xt, yt, 0.60], [0, 0], [0.85, 0], [0.85, 0.6], [0, 0.6]);
      else F.quad(RW, [-xb, yb, -0.10], [-xb, yb, 0.95], [-xt, yt, 0.60], [-xt, yt, -0.10], [0, 0], [0.85, 0], [0.85, 0.6], [0, 0.6]);
    }
    // wet beads & streaks on hood, roof and trunk lid
    F.quad(W, [-0.68, 0.982, 1.84], [0.68, 0.982, 1.84], [0.68, 0.962, 0.94], [-0.68, 0.962, 0.94], [0, 0], [1, 0], [1, 1], [0, 1]);
    F.quad(W, [-0.60, 1.484, 0.56], [0.60, 1.484, 0.56], [0.60, 1.484, -0.90], [-0.60, 1.484, -0.90], [0, 0], [1, 0], [1, 1], [0, 1]);
    F.quad(W, [-0.64, 0.980, -1.30], [0.64, 0.980, -1.30], [0.64, 0.978, -1.98], [-0.64, 0.978, -1.98], [0, 0], [1, 0], [1, 1], [0, 1]);
  }

  // ---------------- headlight beams + glow
  for (const sx of [-1, 1]) {
    const hp = F.pt(sx * 0.575, 0.715, 2.19);
    const tp = F.pt(sx * 0.95, 0.08, 13.5);
    world.addSpotLight({ x: hp.x, y: hp.y, z: hp.z, tx: tp.x, ty: tp.y, tz: tp.z, color: 0xfff0d0, intensity: 56, distance: 32, decay: 2, angle: 0.36, penumbra: 0.88, castShadow: false, priority: 9 });
    world.addGlow(hp.x, hp.y, hp.z, 0.58, 0xfff2da, 0.5);
    world.addGlow(hp.x, hp.y, hp.z, 1.55, 0xffe8c2, 0.07);
  }
}

// ----------------------------------------------------------------- vending machine
function addVending({ b, mats, world, z, xBack, yaw }) {
  const F = new Frame(b, M(xBack, 0, z, 0, yaw, 0));
  // local +X points toward the alley; body sits from x=0 (back) to 0.72 (front)
  F.box(mats.vendingBody, 0.70, 1.86, 0.98, 0.35, 0.96, 0, 0, 0, 0, 1.4);
  F.box(mats.concreteDark, 0.72, 0.08, 1.0, 0.35, 0.04, 0);
  F.box(mats.vendingBody, 0.76, 0.07, 1.05, 0.36, 1.9, 0);
  F.wallQuad(mats.vendingFront, 0.86, 1.72, 0.708, 0.98, 0);
  // dark trim around the front glass
  F.box(mats.plasticDark, 0.025, 1.78, 0.055, 0.72, 0.99, 0.463);
  F.box(mats.plasticDark, 0.025, 1.78, 0.055, 0.72, 0.99, -0.463);
  F.box(mats.plasticDark, 0.025, 0.055, 0.98, 0.72, 1.86, 0);
  F.box(mats.plasticDark, 0.025, 0.055, 0.98, 0.72, 0.12, 0);
  // delivery flap
  F.box(mats.plasticDark, 0.035, 0.17, 0.6, 0.72, 0.36, 0);
  // side vents
  for (let i = 0; i < 5; i++) F.box(mats.plasticDark, 0.02, 0.022, 0.42, 0.6, 1.35 + i * 0.06, 0.5);
  const fp = F.pt(1.1, 1.15, 0);
  world.addGlow(fp.x, fp.y, fp.z, 1.7, 0xcfe4ff, 0.20);
  world.addPointLight({ x: fp.x, y: 1.25, z: fp.z, color: 0xcfe2ff, intensity: 4.6, distance: 7.5, decay: 2, priority: 8 });
  // recycle bin beside it
  const R = F.child(0.58, 0, 0.82);
  R.box(mats.potBlue, 0.42, 0.74, 0.4, 0, 0.37, 0, 0, 0, 0, 0.9);
  R.box(mats.plasticDark, 0.04, 0.24, 0.26, 0.215, 0.52, 0);
  R.box(mats.plasticDark, 0.44, 0.055, 0.42, 0, 0.76, 0);
}

// ----------------------------------------------------------------- traffic cones
function addCone(b, mats, z, dx, rng, tilt = 0) {
  const F = new Frame(b, M(centerX(z) + dx, 0, z, 0, rng() * 6, tilt));
  F.box(mats.coneOrange, 0.36, 0.035, 0.36, 0, 0.018, 0);
  F.cyl(mats.coneOrange, 0.125, 0.15, 0.22, 12, 0, 0.135, 0);
  F.cyl(mats.coneWhite, 0.098, 0.125, 0.115, 12, 0, 0.3, 0);
  F.cyl(mats.coneOrange, 0.05, 0.098, 0.14, 12, 0, 0.428, 0);
  F.cyl(mats.coneOrange, 0.012, 0.05, 0.12, 10, 0, 0.56, 0);
}

// ----------------------------------------------------------------- parked bicycle
function addBicycle(b, mats, { z, dx, yaw = 0, side = -1, frameMat = null }) {
  const px = centerX(z) + dx;
  const F = new Frame(b, M(px, 0, z, 0, alleyYaw(z) + yaw, -side * 0.13));
  const fm = frameMat || mats.metalDark;
  // wheels
  for (const wz of [0.55, -0.55]) {
    F.torus(mats.tire, 0.335, 0.026, 0, 0.335, wz, 0, PI / 2, 0, 7, 26);
    F.torus(mats.chrome, 0.302, 0.009, 0, 0.335, wz, 0, PI / 2, 0, 5, 24);
    F.cyl(mats.metalGalv, 0.03, 0.03, 0.11, 8, 0, 0.335, wz, 0, 0, PI / 2);
    // a few spokes (reads well against the light)
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 4;
      F.box(mats.chrome, 0.008, 0.6, 0.008, 0, 0.335, wz, 0, a, 0);
    }
  }
  // frame
  F.tube(fm, [[0, 0.31, -0.04], [0, 0.88, -0.22]], 0.022, 6, 6);
  F.tube(fm, [[0, 0.82, -0.2], [0, 0.885, 0.40]], 0.024, 6, 8);
  F.tube(fm, [[0, 0.32, -0.03], [0, 0.78, 0.44]], 0.027, 6, 8);
  F.tube(fm, [[0, 0.75, 0.47], [0, 0.93, 0.39]], 0.028, 6, 5);
  F.tube(fm, [[0, 0.8, 0.46], [0, 0.335, 0.55]], 0.022, 6, 8);
  for (const sx of [-1, 1]) {
    F.tube(fm, [[sx * 0.045, 0.31, -0.04], [sx * 0.05, 0.335, -0.55]], 0.014, 5, 6);
    F.tube(fm, [[sx * 0.03, 0.82, -0.22], [sx * 0.05, 0.335, -0.55]], 0.013, 5, 6);
  }
  // seat post + saddle
  F.cyl(mats.metalGalv, 0.015, 0.015, 0.16, 6, 0, 0.93, -0.235, 0.22, 0, 0);
  F.box(mats.plasticDark, 0.16, 0.05, 0.26, 0, 1.0, -0.265, 0, 0.03, 0);
  // handlebar + grips + bell
  F.cyl(mats.metalGalv, 0.016, 0.016, 0.56, 7, 0, 0.985, 0.39, 0, 0, PI / 2);
  F.cyl(mats.metalGalv, 0.016, 0.016, 0.12, 6, 0, 0.95, 0.42, 0, 0, 0.5);
  for (const sx of [-1, 1]) F.cyl(mats.plasticDark, 0.021, 0.021, 0.11, 6, sx * 0.255, 0.985, 0.39, 0, 0, PI / 2);
  F.sphere(mats.chrome, 0.035, 0.13, 1.01, 0.39, 1, 0.7, 1, 8, 6);
  // front basket (wire frame)
  {
    const bx = 0, by = 0.82, bz = 0.63, bw = 0.34, bh = 0.23, bd = 0.28;
    for (const sx of [-1, 1]) {
      F.box(mats.metalDark, 0.012, bh, bd, bx + sx * bw / 2, by, bz);
      F.box(mats.metalDark, 0.012, 0.012, bd, bx + sx * bw / 2, by - bh / 2, bz);
      for (let i = 0; i < 3; i++) F.box(mats.metalDark, 0.01, 0.01, 0.01, bx + sx * bw / 2, by - bh / 2 + 0.04 + i * 0.075, bz + bd / 2);
    }
    for (const sz of [-1, 1]) {
      F.box(mats.metalDark, bw, bh, 0.012, bx, by, bz + sz * bd / 2);
      F.box(mats.metalDark, bw, 0.012, 0.012, bx, by - bh / 2, bz + sz * bd / 2);
    }
    F.box(mats.metalDark, bw, 0.012, bd, bx, by - bh / 2, bz);
    F.box(mats.plasticDark, bw - 0.04, 0.01, bd - 0.04, bx, by - bh / 2 + 0.07, bz);
  }
  // rear rack + kickstand + pedals
  F.box(mats.metalDark, 0.16, 0.018, 0.42, 0, 0.70, -0.62);
  for (const sx of [-1, 1]) F.tube(mats.metalDark, [[sx * 0.075, 0.69, -0.62], [sx * 0.05, 0.335, -0.55]], 0.011, 5, 4);
  F.tube(mats.metalDark, [[0, 0.31, -0.05], [0.05, 0.22, -0.14], [0.17, 0.015, -0.2]], 0.016, 5, 6);
  F.cyl(mats.metalDark, 0.085, 0.085, 0.02, 12, 0.075, 0.31, -0.04, 0, 0, PI / 2);
  F.box(mats.metalDark, 0.1, 0.03, 0.055, 0.13, 0.24, -0.04);
  F.box(mats.metalDark, 0.1, 0.03, 0.055, -0.13, 0.38, 0.04);
}

// ----------------------------------------------------------------- main
export function buildProps({ b, mats, world, houses }) {
  const rng = mulberry32(555);
  const poleDefs = [
    { z: 52.0, side: 1, lamp: false, transformer: false },
    { z: 36.0, side: 1, lamp: true, transformer: true, shadow: true, coil: true },
    { z: 18.5, side: -1, lamp: true, transformer: false, shadow: true },
    { z: 1.0, side: 1, lamp: true, transformer: true, shadow: true, coil: true },
    { z: -16.5, side: -1, lamp: true, transformer: false, shadow: false },
    { z: -34.0, side: 1, lamp: true, transformer: false, shadow: false, coil: true },
    { z: -52.0, side: -1, lamp: false, transformer: false },
    { z: -72.0, side: 1, lamp: false, transformer: false }
  ];
  const poles = poleDefs.map((def) => addPole(b, mats, world, def));

  // ---- street lamp lights + glow ----
  for (const p of poles) {
    if (!p.lampInfo) continue;
    const lp = p.F.pt(...p.lampInfo.local);
    world.addGlow(lp.x, lp.y, lp.z, 1.7, 0xffb55f, 0.46);
    world.addGlow(lp.x, lp.y, lp.z, 0.85, 0xffd6a0, 0.62);
    world.addGlow(lp.x, lp.y, lp.z, 4.2, 0xffa550, 0.10);
    const ground = p.F.pt(p.lampInfo.local[0] * 0.92, 0, 0);
    const def = poleDefs[poles.indexOf(p)];
    world.addSpotLight({
      x: lp.x, y: lp.y - 0.12, z: lp.z, tx: ground.x, ty: 0, tz: ground.z,
      color: 0xffb45c, intensity: def.shadow ? 150 : 125, distance: 26, decay: 2,
      angle: 1.05, penumbra: 0.92, castShadow: !!def.shadow, shadowMapSize: 1024, priority: 9
    });
    // warm local spill onto pole/wires/facade
    world.addPointLight({ x: lp.x, y: lp.y - 0.2, z: lp.z, color: 0xffb45c, intensity: 5.5, distance: 11, decay: 2, priority: 6 });
  }

  // ---- wires along consecutive poles ----
  const wireSegs = [];
  for (let i = 0; i < poles.length - 1; i++) {
    const a = poles[i], c = poles[i + 1];
    const span = Math.abs(a.z - c.z);
    // high voltage
    a.attach.hv.forEach((pa, k) => {
      const pc = c.attach.hv[k];
      wireBetween(b, mats.cable, pa, pc, 0.34 + rng() * 0.28 + span * 0.004, 0.012, 18);
    });
    // lower lines
    a.attach.lv.forEach((pa, k) => {
      const pc = c.attach.lv[k];
      wireBetween(b, mats.cable, pa, pc, 0.42 + rng() * 0.3 + span * 0.005, 0.013, 18);
    });
    // communication bundles (three thicker, slightly different sags)
    for (let k = 0; k < 3; k++) {
      const pa = a.attach.com[k], pc = c.attach.com[k];
      wireBetween(b, mats.cableThick, pa, pc, 0.5 + rng() * 0.36 + span * 0.006, 0.019, 18);
    }
    for (let k = 0; k < 2; k++) {
      wireBetween(b, mats.cableThick, a.attach.lowCom[k], c.attach.lowCom[k], 0.62 + rng() * 0.35, 0.024, 18);
    }
    // a couple of loose extra lines
    for (let k = 0; k < 2; k++) {
      const off = (rng() - 0.5) * 0.8;
      const pa = [a.px + off, 7.3 + rng() * 0.8, a.z], pc = [c.px + off * 0.8, 7.2 + rng() * 0.8, c.z];
      wireBetween(b, mats.cable, pa, pc, 0.5 + rng() * 0.5, 0.01, 18);
    }
  }

  // ---- long diagonal crossing wires (spanning two poles) ----
  for (const [i, j] of [[1, 3], [2, 4], [3, 5], [4, 6]]) {
    const a = poles[i], c = poles[j];
    for (let k = 0; k < 2; k++) {
      const pa = [a.px + (k ? 0.25 : -0.25), 6.9 + k * 0.25, a.z];
      const pc = [c.px + (k ? -0.2 : 0.2), 6.8 + k * 0.3, c.z];
      wireBetween(b, mats.cableThick, pa, pc, 0.8 + rng() * 0.5, 0.016, 26);
    }
  }

  // ---- service drops from poles to houses (diagonal web overhead) ----
  const dropRng = mulberry32(9001);
  for (const p of poles.slice(1, 7)) {
    const n = 3 + Math.floor(dropRng() * 3);
    for (let k = 0; k < n; k++) {
      const sideT = dropRng() < 0.62 ? p.side : -p.side;
      const zt = p.z + (dropRng() - 0.5) * 19;
      const xt = centerX(zt) + sideT * (2.82 + dropRng() * 0.25);
      const yt = 4.2 + dropRng() * 1.3;
      const pa = [p.px + (dropRng() - 0.5) * 0.5, 6.35 + dropRng() * 0.7, p.z];
      wireBetween(b, mats.cable, pa, [xt, yt, zt], 0.25 + dropRng() * 0.5, 0.008 + dropRng() * 0.004, 16);
      // tiny insulator / bracket at the house end
      if (k === 0) {
        const Fd = new Frame(b, M(xt - sideT * 0.02, yt, zt, 0, sideT > 0 ? PI : 0, 0));
        Fd.box(mats.metalDark, 0.08, 0.12, 0.08, 0.02, 0, 0);
      }
    }
  }
  // a few drops crossing from the pole to the opposite side right above the camera path
  for (const p of poles.slice(1, 6)) {
    const zt = p.z - 3 - rng() * 6;
    const sideT = -p.side;
    const pa = [p.px, 6.9 + rng() * 0.4, p.z];
    const pt = [centerX(zt) + sideT * 2.9, 4.5 + rng() * 0.9, zt];
    wireBetween(b, mats.cable, pa, pt, 0.35 + rng() * 0.35, 0.011, 18);
  }

  // ---- vending machine: choose a right-side house with an open frontage ----
  const vh = houses.find((h) => h.side === 1 && h.idx === 5);
  if (vh) {
    const vz = vh.zc + 0.4;
    const xBack = centerX(vz) + ALLEY.facadeBase + (vh.setback || 0.9) + 0.02;
    addVending({ b, mats, world, z: vz, xBack, yaw: PI + alleyYaw(vz) });
  }

  // ---- traffic cones near start (left edge) ----
  addCone(b, mats, 36.6, -1.42, rng, 0.02);
  addCone(b, mats, 35.9, -1.58, rng, -0.04);
  addCone(b, mats, 35.3, -1.45, rng, 0.05);

  // ---- parked bicycles leaning by the walls ----
  addBicycle(b, mats, { z: 12.6, dx: -2.16, side: -1, yaw: 0.06 });
  addBicycle(b, mats, { z: -12.4, dx: 2.16, side: 1, yaw: -0.04, frameMat: mats.potBlue });
  addBicycle(b, mats, { z: -27.6, dx: -2.18, side: -1, yaw: 0.02 });

  // ---- car at the far end, headlights on, facing the player ----
  {
    const cz = -45.8;
    const cx = centerX(cz) + 0.42;
    addCar({ b, mats, world, x: cx, z: cz, yaw: alleyYaw(cz) });
  }
}
