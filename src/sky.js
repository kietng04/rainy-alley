// Procedural dusk sky: gradient + low sun, plus raymarched 3D cumulus clouds lit by the setting sun.
// Also bakes the sky into a PMREM environment map for image-based lighting (IBL).
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, If, Break, float, vec2, vec3, vec4, mix, smoothstep, saturate, normalize, dot, max, min, pow, exp, abs, sin, cos, fract, floor, clamp, length, positionLocal, texture3D, uniform, uv
} from 'three/tsl';

export const SUN_DIR = new THREE.Vector3(-0.36, 0.075, -1.0).normalize();

// ----------------------------------------------------------------- 3D noise texture (tileable) for clouds
function makeCloudNoise3D(size = 64) {
  const data = new Uint8Array(size * size * size);
  const s = size;

  function hashI(x, y, z, seed) {
    let h = Math.imul(x & 1023, 374761393) ^ Math.imul(y & 1023, 668265263) ^ Math.imul(z & 1023, 2147483647) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  function vnoise(x, y, z, period, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = fade(x - xi), fy = fade(y - yi), fz = fade(z - zi);
    const w = (v) => ((v % period) + period) % period;
    const x0 = w(xi), x1 = w(xi + 1), y0 = w(yi), y1 = w(yi + 1), z0 = w(zi), z1 = w(zi + 1);
    const c000 = hashI(x0, y0, z0, seed), c100 = hashI(x1, y0, z0, seed), c010 = hashI(x0, y1, z0, seed), c110 = hashI(x1, y1, z0, seed);
    const c001 = hashI(x0, y0, z1, seed), c101 = hashI(x1, y0, z1, seed), c011 = hashI(x0, y1, z1, seed), c111 = hashI(x1, y1, z1, seed);
    const c00 = c000 + (c100 - c000) * fx, c10 = c010 + (c110 - c010) * fx;
    const c01 = c001 + (c101 - c001) * fx, c11 = c011 + (c111 - c011) * fx;
    const c0 = c00 + (c10 - c00) * fy, c1 = c01 + (c11 - c01) * fy;
    return c0 + (c1 - c0) * fz;
  }
  function worley(x, y, z, cells, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let dmin = 9;
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx, cy = yi + dy, cz = zi + dz;
      const wx = ((cx % cells) + cells) % cells, wy = ((cy % cells) + cells) % cells, wz = ((cz % cells) + cells) % cells;
      const px = cx + hashI(wx, wy, wz, seed), py = cy + hashI(wx, wy, wz, seed + 1), pz = cz + hashI(wx, wy, wz, seed + 2);
      const ddx = px - x, ddy = py - y, ddz = pz - z;
      const d = ddx * ddx + ddy * ddy + ddz * ddz;
      if (d < dmin) dmin = d;
    }
    return Math.min(1, Math.sqrt(dmin));
  }

  let i = 0;
  for (let z = 0; z < s; z++) for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const u = x / s, v = y / s, w = z / s;
    // 5 octaves of periodic value noise
    let perlin = 0, amp = 0.5, f = 4, norm = 0;
    for (let o = 0; o < 5; o++) {
      perlin += amp * vnoise(u * f, v * f, w * f, f, 11 + o * 7);
      norm += amp; amp *= 0.5; f *= 2;
    }
    perlin /= norm;
    const wl = 1 - worley(u * 5, v * 5, w * 5, 5, 31);
    const wl2 = 1 - worley(u * 10, v * 10, w * 10, 10, 67);
    // Perlin-Worley style cloud billow
    let val = 0.62 * perlin + 0.28 * wl + 0.10 * wl2;
    val = Math.max(0, Math.min(1, (val - 0.28) * 1.72));
    data[i++] = Math.round(val * 255);
  }
  const tex = new THREE.Data3DTexture(data, s, s, s);
  tex.format = THREE.RedFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

// ----------------------------------------------------------------- sky + clouds material
export function createSky(renderer) {
  const noise3D = makeCloudNoise3D(64);
  const cloudTex = texture3D(noise3D, null, 0);
  const wind = uniform(new THREE.Vector3(0, 0, 0));

  const skyFn = Fn(() => {
    const dir = normalize(positionLocal);
    const dy = dir.y;
    const elev = max(dy, 0.0);
    const sunDot = dot(dir, vec3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z));
    const az2 = normalize(vec2(dir.x, dir.z).add(vec2(1e-5, 1e-5)));
    const sunAz2 = normalize(vec2(SUN_DIR.x, SUN_DIR.z));
    const az = max(dot(az2, sunAz2), 0.0);

    // --- clear-sky gradient: golden horizon -> mauve -> violet -> deep blue zenith
    const tElev = pow(saturate(elev), 0.5);
    let sky = mix(vec3(0.225, 0.102, 0.185), vec3(0.046, 0.052, 0.155), smoothstep(0.0, 0.38, tElev));
    sky = mix(sky, vec3(0.012, 0.028, 0.096), smoothstep(0.34, 0.95, tElev));
    sky = mix(sky, vec3(0.006, 0.014, 0.056), smoothstep(0.85, 1.0, tElev));
    // low warm band around the sun azimuth
    const warmW = pow(az, 2.2).mul(float(1.0).sub(smoothstep(0.0, 0.52, elev)));
    sky = mix(sky, vec3(0.72, 0.285, 0.095), warmW.mul(0.74));
    // opposite horizon: cooler dusty rose
    const coolBand = float(1.0).sub(az).mul(float(1.0).sub(smoothstep(0.0, 0.22, elev)));
    sky = mix(sky, vec3(0.17, 0.10, 0.215), coolBand.mul(0.4));

    // sun glow layers
    const sdPos = max(sunDot, 0.0);
    const glow1 = pow(sdPos, 7.0).mul(0.28);
    const glow2 = pow(sdPos, 55.0).mul(0.72);
    const glow3 = pow(sdPos, 650.0).mul(2.5);
    const aboveH = smoothstep(-0.02, 0.03, dy);
    sky = sky.add(vec3(1.0, 0.44, 0.19).mul(glow1).mul(aboveH));
    sky = sky.add(vec3(1.3, 0.58, 0.24).mul(glow2).mul(aboveH));
    sky = sky.add(vec3(2.0, 1.1, 0.55).mul(glow3).mul(aboveH));
    // sun disc
    const disc = smoothstep(0.99972, 0.99989, sunDot).mul(smoothstep(-0.005, 0.015, dy));
    sky = sky.add(vec3(34.0, 15.0, 5.5).mul(disc));

    // faint stars in the upper sky
    const starCell = fract(sin(dot(floor(dir.xz.mul(260.0).add(dir.y.mul(97.0))), vec2(12.9898, 78.233))).mul(43758.5453));
    const star = smoothstep(0.9975, 1.0, starCell).mul(smoothstep(0.22, 0.6, elev));
    sky = sky.add(vec3(0.5, 0.6, 0.9).mul(star).mul(0.1));

    // ground hemisphere (dark warm-grey bounce for IBL)
    sky = mix(vec3(0.032, 0.027, 0.036), sky, smoothstep(-0.14, -0.005, dy));

    // ------------------------------------------------------------ volumetric-ish 3D cumulus
    const acc = vec3(0.0).toVar();
    const alpha = float(0.0).toVar();

    If(dy.greaterThan(0.012), () => {
      const invY = float(1.0).div(max(dy, 0.022));
      const t0 = float(150.0).mul(invY);
      const t1 = min(float(560.0).mul(invY), float(5200.0));
      const steps = 20;
      const dt = t1.sub(t0).div(float(steps));
      // per-pixel dither from screen uv
      const jit = fract(sin(dot(uv(), vec2(12.9898, 78.233))).mul(43758.5453));

      Loop(steps, ({ i }) => {
        const t = t0.add(dt.mul(float(i).add(jit)));
        const p = dir.mul(t);
        // low-frequency layout
        const pLow = vec3(p.x.mul(0.00055), 0.37, p.z.mul(0.00055)).add(wind.mul(0.6));
        const lowN = cloudTex.sample(pLow).r;
        const lowN2 = cloudTex.sample(vec3(p.x.mul(0.00125).add(0.4), 0.71, p.z.mul(0.00125).add(0.2)).add(wind)).r;
        // bias: a big thunderhead cluster above the far end of the alley (around az -0.15, elev ~18deg) + clouds toward the sun
        const focusA = exp(dir.x.add(0.14).mul(dir.x.add(0.14)).div(-0.085).add(dy.sub(0.30).mul(dy.sub(0.30)).div(-0.055)));
        const focusB = exp(dir.x.add(0.42).mul(dir.x.add(0.42)).div(-0.05).add(dy.sub(0.16).mul(dy.sub(0.16)).div(-0.02)));
        const focusC = exp(dir.x.sub(0.34).mul(dir.x.sub(0.34)).div(-0.06).add(dy.sub(0.36).mul(dy.sub(0.36)).div(-0.03)));
        const focus = focusA.mul(0.28).add(focusB.mul(0.16)).add(focusC.mul(0.11));
        const covField = lowN.mul(0.62).add(lowN2.mul(0.38)).add(focus).sub(0.015);
        const cov = smoothstep(0.408, 0.548, covField);
        // altitude 150..560m normalized by inverse-y (p.y = t*dir.y)
        const hN = p.y.sub(150.0).div(410.0);
        const topLimit = mix(0.15, 1.0, cov);
        const hProf = smoothstep(0.0, 0.055, hN).mul(float(1.0).sub(smoothstep(topLimit.mul(0.66), topLimit, hN))).mul(cov);
        // main 3D billow (tileable texture sampled in world space)
        const base = vec3(p.x, p.y, p.z).mul(0.0021).add(wind);
        const n1 = cloudTex.sample(base).r;
        const n2 = cloudTex.sample(base.mul(2.63).add(vec3(0.37, 0.11, 0.53))).r;
        const n = n1.mul(0.69).add(n2.mul(0.31));
        const th = float(0.432).sub(cov.mul(0.135));
        const dens = smoothstep(th, th.add(0.10), n).mul(hProf).mul(1.7);

        // self shadowing toward sun (two taps): compare density to a point closer to the sun
        const ldir = vec3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z).mul(0.3);
        const s1 = cloudTex.sample(base.add(ldir)).r;
        const s2 = cloudTex.sample(base.add(ldir.mul(0.35)).mul(2.63).add(vec3(0.37, 0.11, 0.53))).r;
        const shadow = s1.mul(0.62).add(s2.mul(0.38));
        const lightAmt = clamp(n.sub(shadow).mul(3.2).add(0.24).add(hN.sub(0.4).mul(0.5)), 0.0, 1.0);

        // sun scattering: golden/orange bases, pink/magenta crowns, pinker away from the sun
        const phase = pow(sdPos, 2.2).mul(0.9).add(0.32);
        const warmHigh = vec3(0.84, 0.40, 0.44);
        const warmLow = vec3(1.52, 0.64, 0.27);
        const warmBase = mix(warmLow, warmHigh, smoothstep(0.12, 0.72, hN));
        const warm = mix(warmBase.mul(vec3(0.94, 0.92, 0.99)), warmBase.mul(vec3(1.02, 1.0, 0.94)), pow(az, 1.3));
        const warmSun = mix(warm, vec3(1.72, 0.76, 0.30), pow(az, 2.4).mul(0.58).mul(float(1.0).sub(smoothstep(0.3, 0.8, hN))));
        const litCol = warmSun.mul(lightAmt.mul(phase.mul(0.98).add(0.22)));
        const shadowCol = mix(vec3(0.035, 0.040, 0.096), vec3(0.060, 0.046, 0.084), hN); // cool violet-blue shadow
        let cCol = mix(shadowCol, litCol, saturate(lightAmt.mul(1.32)));
        // glowing crown / rim
        cCol = cCol.add(vec3(0.28, 0.12, 0.08).mul(pow(saturate(hProf), 2.0)).mul(phase).mul(lightAmt));

        const a = float(1.0).sub(exp(dens.mul(dt).mul(-0.0048)));
        acc.addAssign(cCol.mul(a).mul(float(1.0).sub(alpha)));
        alpha.addAssign(a.mul(float(1.0).sub(alpha)));
      });

      // fade clouds into horizon haze
      const fade = smoothstep(0.012, 0.07, dy);
      alpha.mulAssign(fade);
      acc.mulAssign(fade);
    });

    // composite: premultiplied clouds over sky
    const col = sky.mul(float(1.0).sub(alpha)).add(acc);
    return vec4(col, 1.0);
  });

  const material = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false
  });
  material.colorNode = skyFn();
  material.name = 'sky';
  material.userData.castShadow = false;
  material.userData.receiveShadow = false;

  const geometry = new THREE.SphereGeometry(820, 48, 24);
  const dome = new THREE.Mesh(geometry, material);
  dome.name = 'skyDome';
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  return { dome, material, wind, noise3D };
}

// Build PMREM environment from the sky dome.
export function buildSkyEnvironment(renderer, sky) {
  const envScene = new THREE.Scene();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), sky.material);
  envScene.add(dome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  dome.geometry.dispose();
  return rt.texture;
}
