// 夕暮れの路地 — After the Rain
// Real-time first-person walk through a narrow Japanese residential alley at dusk, after rain.
// Three.js r188 WebGPU renderer + TSL: SSGI bounce light, SSR wet reflections, TRAA, bloom, auto exposure.
import * as THREE from 'three/webgpu';
import { Batcher, clamp } from './kit.js';
import { createMaterials } from './materials.js';
import { createSky, buildSkyEnvironment, SUN_DIR } from './sky.js';
import { buildAlley, centerX, centerDX, ALLEY } from './alley.js';
import { buildHouses } from './houses.js';
import { buildProps } from './props.js';
import { createPipeline } from './post.js';
import { createLeaves } from './leaves.js';
import { wind } from './wind.js';
import { createAudio } from './audio.js';

const boot = document.getElementById('boot');
const app = document.getElementById('app');
const audioBtn = document.getElementById('audioBtn');
const DEG = Math.PI / 180;
const params = new URLSearchParams(location.search);

function fatal(err) {
  console.error(err);
  if (boot) {
    boot.classList.remove('hidden');
    boot.innerHTML = `<div class="boot-inner"><div class="boot-jp">夕暮れの路地</div><div class="boot-sub" style="color:#e8a58a;max-width:70vw;white-space:pre-wrap;letter-spacing:.05em">${String(err && err.stack || err)}</div></div>`;
  }
}

async function start() {
  // ------------------------------------------------ renderer
  const renderer = new THREE.WebGPURenderer({ antialias: false, alpha: false, powerPreference: 'high-performance', forceWebGL: params.get('webgl') === '1' });
  let lastT = performance.now();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Number(params.get('dpr') || 1.25)));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  app.appendChild(renderer.domElement);
  await renderer.init();
  const backendName = renderer.backend?.isWebGPUBackend ? 'WebGPUBackend' : (renderer.backend?.isWebGLBackend ? 'WebGLBackend (WebGPU fallback)' : (renderer.backend?.constructor?.name || 'unknown'));

  // ------------------------------------------------ scene & camera
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(new THREE.Color().setRGB(0.058, 0.064, 0.116), 0.0066);

  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.06, 1400);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  // ------------------------------------------------ materials
  const { mats, status: texStatus } = await createMaterials(renderer);

  // ------------------------------------------------ sky & environment (IBL)
  const sky = createSky(renderer);
  scene.add(sky.dome);
  scene.environment = buildSkyEnvironment(renderer, sky);
  scene.environmentIntensity = 1.72;

  // ------------------------------------------------ world light registry
  const world = {
    pointLights: [], spotLights: [], glows: [],
    addPointLight(d) { this.pointLights.push(d); },
    addSpotLight(d) { this.spotLights.push(d); },
    addGlow(x, y, z, size, color, opacity) { this.glows.push({ x, y, z, size, color, opacity }); },
    finalize(scene, mats) {
      const created = { spots: [], points: [], sprites: [] };
      // spot lights (street lamps, car headlights)
      this.spotLights.sort((a, b) => (b.priority || 0) - (a.priority || 0)).slice(0, 9).forEach((d) => {
        const l = new THREE.SpotLight(d.color ?? 0xffffff, (d.intensity ?? 100) * 1.35, d.distance ?? 25, d.angle ?? 1.0, d.penumbra ?? 0.8, d.decay ?? 2);
        l.position.set(d.x, d.y, d.z);
        l.target.position.set(d.tx, d.ty, d.tz);
        if (d.castShadow) {
          l.castShadow = true;
          l.shadow.mapSize.set(d.shadowMapSize || 1024, d.shadowMapSize || 1024);
          l.shadow.bias = -0.0008;
          l.shadow.normalBias = 0.035;
          l.shadow.radius = 3;
          l.shadow.camera.near = 0.3;
          l.shadow.camera.far = (d.distance ?? 25) + 2;
        }
        scene.add(l); scene.add(l.target);
        created.spots.push(l);
      });
      // point lights (window spill, porch lights, lamp spill, vending machine)
      this.pointLights.sort((a, b) => ((b.priority || 0) * 100 + (b.intensity || 0)) - ((a.priority || 0) * 100 + (a.intensity || 0)));
      this.pointLights.slice(0, 11).forEach((d) => {
        const l = new THREE.PointLight(d.color ?? 0xffffff, (d.intensity ?? 3) * 1.55, d.distance ?? 6, d.decay ?? 2);
        l.position.set(d.x, d.y, d.z);
        scene.add(l);
        created.points.push(l);
      });
      // additive glow sprites
      this.glows.forEach((g) => {
        const m = new THREE.SpriteMaterial({ map: mats.glowTex, color: g.color, blending: THREE.AdditiveBlending, transparent: true, opacity: g.opacity, depthWrite: false, fog: false, toneMapped: false });
        const s = new THREE.Sprite(m);
        s.position.set(g.x, g.y, g.z);
        s.scale.set(g.size, g.size, 1);
        s.renderOrder = 6;
        scene.add(s);
        created.sprites.push(s);
      });
      return created;
    }
  };

  // ------------------------------------------------ static world geometry
  const tBuild = performance.now();
  const b = new Batcher();
  buildAlley({ scene, b, mats });
  const houses = buildHouses({ b, mats, world });
  buildProps({ b, mats, world, houses });
  const meshes = b.finalize(scene);
  const buildMs = Math.round(performance.now() - tBuild);

  // ------------------------------------------------ lights
  world.finalize(scene, mats);
  // Warm low sun (last light of golden hour), raking down the alley from the far end.
  const sunTarget = new THREE.Object3D(); sunTarget.position.set(-2, 0, -14); scene.add(sunTarget);
  const sun = new THREE.DirectionalLight(0xffa25e, 3.4);
  sun.position.copy(sunTarget.position).addScaledVector(SUN_DIR, 150);
  sun.target = sunTarget;
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.camera.left = -48; sun.shadow.camera.right = 48;
  sun.shadow.camera.top = 66; sun.shadow.camera.bottom = -66;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 390;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.055;
  sun.shadow.radius = 2.2;
  scene.add(sun);
  // cool sky fill
  const hemi = new THREE.HemisphereLight(0x83a1e2, 0x241d1c, 0.62);
  scene.add(hemi);

  // ------------------------------------------------ HDR post pipeline
  const post = createPipeline({ renderer, scene, camera, skyWind: sky.wind });

  // ------------------------------------------------ first-person walker
  const player = {
    x: centerX(37.2) + 0.28, z: 37.2, yaw: 0, pitch: 0.02, eye: 1.58,
    vx: 0, vz: 0, speed: 0, bob: 0, fov: 62
  };
  function lookYaw(z, dir = -1) {
    const a = Math.atan(centerDX(z));
    return dir < 0 ? -a : Math.PI - a;
  }
  player.yaw = lookYaw(player.z, -1);

  const keys = new Set();
  let locked = false, dragging = false, dragX = 0, dragY = 0, uiVisible = true;
  const canvas = renderer.domElement;

  function setUI(v) {
    uiVisible = v;
    document.getElementById('hud')?.classList.toggle('hidden', !v);
  }
  window.addEventListener('keydown', (e) => {
    keys.add(e.code);
    ensureAudio();
    if (e.code === 'KeyH') setUI(!uiVisible);
    if (e.code === 'KeyM') { audio.toggleMute(); refreshAudioBtn(); }
    if (e.code === 'Space') e.preventDefault?.();
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  canvas.addEventListener('click', () => {
    ensureAudio();
    if (!locked && canvas.requestPointerLock) {
      try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
    }
  });
  audioBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!audio.getState().unlocked) ensureAudio(); else { audio.toggleMute(); refreshAudioBtn(); }
  });
  document.addEventListener('pointerlockchange', () => {
    locked = document.pointerLockElement === canvas;
    document.body.classList.toggle('locked', locked);
  });
  document.addEventListener('mousemove', (e) => {
    if (locked) {
      player.yaw += e.movementX * 0.0021;
      player.pitch = clamp(player.pitch - e.movementY * 0.0021, -1.05, 1.0);
    }
  });
  // drag look fallback (when pointer lock is unavailable)
  canvas.addEventListener('pointerdown', (e) => { if (!locked) { dragging = true; dragX = e.clientX; dragY = e.clientY; } });
  window.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('pointermove', (e) => {
    if (!dragging || locked) return;
    player.yaw += (e.clientX - dragX) * 0.003;
    player.pitch = clamp(player.pitch - (e.clientY - dragY) * 0.003, -1.05, 1.0);
    dragX = e.clientX; dragY = e.clientY;
  });

  // obstacle circles / capsule for simple collisions
  const carZ = -45.8, carX = centerX(carZ) + 0.42;
  const coneObstacles = [[36.6, -1.42], [35.9, -1.58], [35.3, -1.45]];
  function resolveCollisions(nx, nz) {
    // car capsule (approximate as two circles)
    for (const oz of [-1.25, 0, 1.25]) {
      const cx = carX, cz = carZ + oz;
      const dx = nx - cx, dz = nz - cz;
      const rr = 1.45, d2 = dx * dx + dz * dz;
      if (d2 < rr * rr) { const d = Math.sqrt(d2) || 1e-3; nx = cx + (dx / d) * rr; nz = cz + (dz / d) * rr; }
    }
    for (const [cz, cdx] of coneObstacles) {
      const cx = centerX(cz) + cdx; const dx = nx - cx, dz = nz - cz; const rr = 0.34, d2 = dx * dx + dz * dz;
      if (d2 < rr * rr) { const d = Math.sqrt(d2) || 1e-3; nx = cx + (dx / d) * rr; nz = cz + (dz / d) * rr; }
    }
    return [nx, nz];
  }

  let photoView = null; // when set: free camera pose for lookdev / QA (player controls suspended)
  function updatePlayer(dt, t) {
    if (photoView) {
      camera.position.set(photoView.pos[0], photoView.pos[1], photoView.pos[2]);
      camera.lookAt(photoView.look[0], photoView.look[1], photoView.look[2]);
      if (photoView.fov && Math.abs(camera.fov - photoView.fov) > 0.01) { camera.fov = photoView.fov; camera.updateProjectionMatrix(); }
      sky.dome.position.set(camera.position.x, 0, camera.position.z);
      return;
    }
    let f = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    let s = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    if (window.__freeze) { f = 0; s = 0; }
    const len = Math.hypot(f, s); if (len > 1) { f /= len; s /= len; }
    const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const maxSpeed = run ? 3.2 : 1.55;
    const fwX = Math.sin(player.yaw), fwZ = -Math.cos(player.yaw);
    const rtX = Math.cos(player.yaw), rtZ = Math.sin(player.yaw);
    const tx = (fwX * f + rtX * s) * maxSpeed, tz = (fwZ * f + rtZ * s) * maxSpeed;
    const acc = 1 - Math.exp(-dt * 8.5);
    player.vx += (tx - player.vx) * acc; player.vz += (tz - player.vz) * acc;
    let nx = player.x + player.vx * dt, nz = player.z + player.vz * dt;
    nz = clamp(nz, ALLEY.walkZMin, ALLEY.walkZMax);
    const lim = 1.78, c = centerX(nz);
    nx = clamp(nx, c - lim, c + lim);
    [nx, nz] = resolveCollisions(nx, nz);
    const cc = centerX(nz); nx = clamp(nx, cc - lim, cc + lim);
    player.x = nx; player.z = nz;
    const moving = Math.hypot(player.vx, player.vz);
    player.speed = moving;
    if (moving > 0.12) player.bob += dt * (4.4 + moving * 1.35);
    const amp = Math.min(1, moving / 1.5);
    const bobY = Math.sin(player.bob * 2.0) * 0.026 * amp + Math.sin(t * 0.85) * 0.0038;
    const bobX = Math.cos(player.bob) * 0.015 * amp;
    const bobRoll = Math.cos(player.bob) * 0.006 * amp + Math.sin(t * 0.5) * 0.0012;
    const bobPitch = Math.sin(player.bob * 2.0 + 0.55) * 0.0045 * amp + Math.sin(t * 0.7) * 0.0012;

    if (Math.abs(camera.fov - player.fov) > 0.01) { camera.fov = player.fov; camera.updateProjectionMatrix(); }
    camera.position.set(player.x + rtX * bobX, player.eye + bobY, player.z + rtZ * bobX);
    camera.rotation.set(player.pitch + bobPitch, -player.yaw + bobX * 0.045, -bobRoll);
    sky.dome.position.set(camera.position.x, 0, camera.position.z);
  }

  // ------------------------------------------------ view helpers (also used by the headless test harness)
  function applyView(v = {}) {
    photoView = null;
    if (v.z !== undefined) { player.z = clamp(v.z, ALLEY.walkZMin + 0.1, ALLEY.walkZMax); player.x = centerX(player.z) + (v.dx ?? 0); }
    if (v.x !== undefined) player.x = v.x;
    if (v.yawDeg !== undefined) player.yaw = v.yawDeg * DEG;
    else if (v.yaw !== undefined) player.yaw = v.yaw;
    else if (v.along !== undefined) player.yaw = lookYaw(player.z, v.along);
    if (v.pitchDeg !== undefined) player.pitch = v.pitchDeg * DEG;
    if (v.pitch !== undefined) player.pitch = v.pitch;
    if (v.eye !== undefined) player.eye = v.eye;
    if (v.fov !== undefined) player.fov = v.fov;
    player.vx = 0; player.vz = 0;
    if (v.snapExposure !== false) post.requestSnap();
    if (v.hud !== undefined) setUI(!!v.hud);
  }

  const initial = { z: 37.2, dx: 0.22, along: -1, pitchDeg: 1.2, hud: params.get('clean') !== '1' };
  if (params.get('view')) {
    try { Object.assign(initial, JSON.parse(params.get('view'))); } catch { /* ignore */ }
  }
  applyView(initial);
  if (params.get('clean') === '1') { setUI(false); document.getElementById('clickhint')?.remove(); }
  // place the camera once so the leaf prewarm / tree-canopy sources know the starting viewpoint
  updatePlayer(0, 0);
  // ------------------------------------------------ wind-driven 3D leaves + contact shadows
  const leaves = createLeaves({ scene, camera, mats, houses });
  // ------------------------------------------------ procedural high-quality soundscape (unlocked on first gesture)
  const audio = createAudio({ camera, houses, wind });
  function refreshAudioBtn() {
    if (!audioBtn) return;
    const st = audio.getState();
    audioBtn.textContent = !st.unlocked ? '♪ Âm thanh' : (st.muted ? '♪ Đã tắt (M)' : '♪ Đang phát (M)');
    audioBtn.classList.toggle('off', !!st.muted || !st.unlocked);
    audioBtn.classList.toggle('on', st.unlocked && !st.muted);
  }
  function ensureAudio() { audio.unlock(); refreshAudioBtn(); }
  refreshAudioBtn();

  // ------------------------------------------------ resize
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // ------------------------------------------------ expose API for harness / debugging
  const stats = { fps: 0, frameMs: 0, frames: 0, maxFps: 0 };
  let frames = 0;
  const presets = {
    start: { z: 37.2, dx: 0.22, along: -1, pitchDeg: 1.5 },
    puddle: { z: 26.0, dx: 0.1, along: -1, pitchDeg: -9 },
    mid: { z: 16.0, dx: -0.5, along: -1, pitchDeg: 2.5 },
    lamp: { z: 21.5, dx: 0.85, along: -1, pitchDeg: 8, yawOffsetDeg: 0 },
    vending: { z: 27.9, dx: -0.55, along: -1, pitchDeg: 2, yawOffsetDeg: 7 },
    bluehour: { z: 2.5, dx: 0.5, along: -1, pitchDeg: 2.5 },
    car: { z: -31.5, dx: 0.2, along: -1, pitchDeg: 1.5 },
    carClose: { z: -39.5, dx: 0.5, along: -1, pitchDeg: 1 },
    lookback: { z: 10.5, dx: 0.2, along: 1, pitchDeg: 6 },
    sky: { z: 12.0, dx: 0.60, along: -1, pitchDeg: 27 },
    wall: { z: 23.0, dx: -0.55, along: -1, yawDeg: -66, pitchDeg: 4 },
    roof: { z: 30.0, dx: 0.3, along: -1, yawDeg: -22, pitchDeg: 22 },
    pine: { z: 25.2, dx: 0.55, along: -1, pitchDeg: 7.5 },
    bike: { z: 15.6, dx: 0.8, yawDeg: -24, pitchDeg: -1 }
  };
  function applyPreset(name, overrides = {}) {
    const base = presets[name] || presets.start;
    const p = { pitchDeg: 1.5, fov: 62, eye: 1.58, along: -1, ...base, ...overrides, hud: false };
    if (p.yawOffsetDeg !== undefined) {
      p.yawDeg = (-Math.atan(centerDX(p.z)) / DEG) + p.yawOffsetDeg;
      delete p.along;
    }
    applyView(p);
    return getInfo();
  }
  function getInfo() {
    return {
      backend: backendName, fps: Math.round(stats.fps * 10) / 10, frameMs: Math.round(stats.frameMs * 100) / 100,
      exposure: Math.round(renderer.toneMappingExposure * 1000) / 1000,
      meter: { current: Math.round(post.meter.current * 1000) / 1000, target: Math.round(post.meter.target * 1000) / 1000, avgLuma: Math.round(post.meter.avgLuma * 10000) / 10000 },
      player: { x: +player.x.toFixed(3), z: +player.z.toFixed(3), yawDeg: +(player.yaw / DEG).toFixed(2), pitchDeg: +(player.pitch / DEG).toFixed(2), eye: player.eye, fov: player.fov },
      houses: houses.length, mergedMeshes: meshes.length, batchStats: b.stats, buildMs,
      lights: { spots: post ? world.spotLights.length : 0, glows: world.glows.length },
      textures: texStatus,
      draws: renderer.info?.render?.drawCalls ?? null, tris: renderer.info?.render?.triangles ?? null,
      audio: { ...audio.getState(), levels: undefined },
      rendererInfo: safeRendererInfo(renderer)
    };
  }
  function safeRendererInfo(r) {
    try { return { drawCalls: r.info.render.drawCalls, triangles: r.info.render.triangles }; } catch { return null; }
  }

  window.__alley = {
    getInfo, applyView, applyPreset, presets, post, player, camera, scene, renderer, world, sky, mats, houses, leaves, wind, audio,
    setUI, setDebug: (m) => post.setDebug(m),
    setAutoExposure: (on) => { post.params.autoExposure = !!on; },
    setExposure: (v) => { post.params.exposureOverride = v; },
    snapExposure: () => post.requestSnap(),
    setFreeze: (v) => { window.__freeze = !!v; },
    setPhotoCamera: (pos, look, fov = 42) => { photoView = { pos, look, fov }; post.requestSnap(); return photoView; },
    clearPhotoCamera: () => { photoView = null; return true; }
  };

  // ------------------------------------------------ main loop
  renderer.setAnimationLoop(() => {
    try {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.0001, (now - lastT) / 1000));
      lastT = now;
      const t = now * 0.001;
      updatePlayer(dt, t);
      leaves.update(dt, t, camera);
      audio.update(dt, t, camera, player);
      post.update(dt, t);
      post.renderPipeline.render();
      frames++;
      // performance stats
      stats.frameMs = stats.frameMs ? stats.frameMs * 0.92 + dt * 1000 * 0.08 : dt * 1000;
      if (frames % 15 === 0) stats.fps = 1 / Math.max(dt, 1e-4);

      // static shadows: render them for the first few frames, then freeze for performance
      if (frames === 6) {
        try { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = false; } catch { /* ignore */ }
      }

      if (frames === 3) {
        boot?.classList.add('hidden');
        setTimeout(() => boot?.remove(), 1300);
      }
      if (frames === 5) {
        window.__READY__ = true;
      }
    } catch (e) {
      console.error('[loop]', e);
      if (!window.__loopErr) { window.__loopErr = String(e && e.stack || e); }
    }
  });
}

start().catch(fatal);
