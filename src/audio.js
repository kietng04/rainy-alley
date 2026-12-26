// High-quality procedural soundscape (Web Audio API, 100% synthesized in the browser).
// Layers: gust-driven wind bed + leaf rustle (shared wind state with the leaf sim & TSL foliage sway),
// sparse eave/gutter water drips, distant city hum & traffic swells, idling car engine & vending hum (HRTF spatial),
// wet-asphalt footsteps synced to the head-bob cycle, occasional wind chimes, convolution reverb + master bus compressor.
import * as THREE from 'three/webgpu';
import { mulberry32, clamp } from './kit.js';
import { centerX } from './alley.js';

export function createAudio({ camera, houses, wind }) {
  const A = {
    ctx: null, ready: false, unlocked: false, muted: false, supported: typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext),
    stats: { footsteps: 0, drips: 0, chimes: 0, reliftCues: 0 },
    levels: {}, _err: null
  };
  let ctx, master, comp, sfx, amb, wetGain, convolver, analysers = {}, buses = {};
  let windGain, windFilter, windPan, rustleGain, rustleFilter, rustlePan, rustleFlutter, rustleFlutterGain;
  let cityGain, cityFilter, cityPan, waterBedGain, waterBedFilter;
  let carPanner, carGain, vendingPanner, vendingGain;
  const state = { gust: 0.45, gustSm: 0.45, panTarget: 0, panCur: 0, stepPhase: 0, dripTimer: 0.3, chimeTimer: 5, trafficTimer: 0, waterT: 0 };
  const rng = mulberry32(20261226);
  const carPos = new THREE.Vector3(centerX(-45.8) + 0.42, 0.55, -45.8);
  const vendingHouse = (houses || []).find((h) => h.side === 1 && h.idx === 5);
  const vendZ = vendingHouse ? vendingHouse.zc + 0.4 : 24.7;
  const vendingPos = new THREE.Vector3(centerX(vendZ) + 2.85, 1.15, vendZ);

  const sr = () => ctx.sampleRate;
  function makeNoiseBuffer(seconds, channels, kind = 'white') {
    const len = Math.floor(sr() * seconds);
    const buf = ctx.createBuffer(channels, len, sr());
    for (let ch = 0; ch < channels; ch++) {
      const d = buf.getChannelData(ch);
      let b0 = 0, b1 = 0, b2 = 0, last = 0;
      for (let i = 0; i < len; i++) {
        const w = rng() * 2 - 1;
        if (kind === 'pink') {
          b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.96300 * b1 + w * 0.2965164; b2 = 0.57000 * b2 + w * 1.0526913;
          d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.18;
        } else if (kind === 'brown') {
          last = (last + 0.02 * w) / 1.02; d[i] = last * 3.4;
        } else d[i] = w * 0.6;
      }
      // crossfade ends to make a seamless loop (10 ms)
      const fade = Math.floor(sr() * 0.01);
      for (let i = 0; i < fade; i++) {
        const a = i / fade;
        d[i] = d[i] * a + d[len - fade + i] * (1 - a);
      }
    }
    return buf;
  }
  function makeReverbIR(seconds = 1.5) {
    const len = Math.floor(sr() * seconds);
    const buf = ctx.createBuffer(2, len, sr());
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const w = rng() * 2 - 1;
        lp = lp * 0.72 + w * 0.28; // soften highs in the tail (wet alley reflections)
        let env = Math.pow(1 - t, 3.2) * Math.exp(-t * 2.2);
        if (i < sr() * 0.015) env *= i / (sr() * 0.015);
        d[i] = lp * env;
      }
      // sparse early reflections
      [0.014, 0.026, 0.041, 0.059, 0.083].forEach((t, k) => {
        const idx = Math.floor((t + ch * 0.0043) * sr());
        if (idx < len) d[idx] += (k % 2 ? -1 : 1) * (0.42 - k * 0.06);
      });
    }
    return buf;
  }
  function makeLoop(buf, dest, gain = 1) {
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.connect(dest);
    const g = ctx.createGain(); g.gain.value = gain;
    s.start(0);
    return s;
  }
  function makeAnalyser(name, node) {
    const an = ctx.createAnalyser(); an.fftSize = 512; an.smoothingTimeConstant = 0.55;
    node.connect(an); analysers[name] = an;
  }
  // connect a node to both a dry bus and the reverb send
  function dryWet(node, dryGain, wetGainNode) {
    node.connect(dryGain);
    const send = ctx.createGain(); send.gain.value = wetGainNode ?? 1;
    node.connect(send); send.connect(convolver); // convolver -> wetGain -> master
    return send;
  }

  function buildGraph() {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    master = ctx.createGain(); master.gain.value = A.muted ? 0 : 0.9;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 18; comp.ratio.value = 3.0; comp.attack.value = 0.006; comp.release.value = 0.24;
    master.connect(comp); comp.connect(ctx.destination);
    convolver = ctx.createConvolver(); convolver.buffer = makeReverbIR(1.5);
    wetGain = ctx.createGain(); wetGain.gain.value = 0.42;
    convolver.connect(wetGain); wetGain.connect(master);

    amb = ctx.createGain(); amb.gain.value = 0.95; amb.connect(master);
    sfx = ctx.createGain(); sfx.gain.value = 1.0; sfx.connect(master);
    buses.steps = ctx.createGain(); buses.steps.gain.value = 1.0; buses.steps.connect(sfx);

    // ---------------- wind bed (two decorrelated layers panned slightly, filtered & gust-modulated)
    windFilter = ctx.createBiquadFilter(); windFilter.type = 'lowpass'; windFilter.frequency.value = 520; windFilter.Q.value = 0.5;
    windGain = ctx.createGain(); windGain.gain.value = 0.1;
    windPan = ctx.createStereoPanner(); windPan.pan.value = 0;
    makeLoop(makeNoiseBuffer(7.0, 2, 'pink'), windFilter, 1.0); windFilter.connect(windGain); windGain.connect(windPan); windPan.connect(amb);
    // stereo width layer: high-passed airy stream
    const windHi = ctx.createBiquadFilter(); windHi.type = 'bandpass'; windHi.frequency.value = 1250; windHi.Q.value = 0.35;
    const windHiGain = ctx.createGain(); windHiGain.gain.value = 0.055;
    makeLoop(makeNoiseBuffer(6.0, 2, 'pink'), windHi, 1.0); windHi.connect(windHiGain); windHiGain.connect(windPan); windPan.connect(amb);
    buses.windHiGain = windHiGain;

    // ---------------- foliage rustle (high band noise, strongly gust-driven + flutter modulation)
    rustleFilter = ctx.createBiquadFilter(); rustleFilter.type = 'highpass'; rustleFilter.frequency.value = 1800; rustleFilter.Q.value = 0.4;
    const rustleShape = ctx.createBiquadFilter(); rustleShape.type = 'peaking'; rustleShape.frequency.value = 4200; rustleShape.gain.value = 5; rustleShape.Q.value = 0.7;
    rustleGain = ctx.createGain(); rustleGain.gain.value = 0.02;
    rustleFlutter = ctx.createGain(); rustleFlutter.gain.value = 1.0;
    rustlePan = ctx.createStereoPanner(); rustlePan.pan.value = 0;
    makeLoop(makeNoiseBuffer(6.5, 2, 'white'), rustleFilter, 0.5); rustleFilter.connect(rustleShape); rustleShape.connect(rustleFlutter); rustleFlutter.connect(rustleGain); rustleGain.connect(rustlePan); rustlePan.connect(amb);
    // ~7 Hz flutter oscillator on the rustle gain (leaves shimmering)
    const flut = ctx.createOscillator(); flut.type = 'sine'; flut.frequency.value = 6.4;
    const flutDepth = ctx.createGain(); flutDepth.gain.value = 0.22;
    flut.connect(flutDepth); flutDepth.connect(rustleFlutter.gain); flut.start();
    const flut2 = ctx.createOscillator(); flut2.type = 'sine'; flut2.frequency.value = 11.1;
    const flut2Depth = ctx.createGain(); flut2Depth.gain.value = 0.12;
    flut2.connect(flut2Depth); flut2Depth.connect(rustleFlutter.gain); flut2.start();

    // ---------------- distant city / traffic bed
    cityFilter = ctx.createBiquadFilter(); cityFilter.type = 'lowpass'; cityFilter.frequency.value = 260; cityFilter.Q.value = 0.4;
    cityGain = ctx.createGain(); cityGain.gain.value = 0.09;
    cityPan = ctx.createStereoPanner(); cityPan.pan.value = 0.1;
    makeLoop(makeNoiseBuffer(8.0, 2, 'brown'), cityFilter, 1.0); cityFilter.connect(cityGain); cityGain.connect(cityPan); cityPan.connect(amb);
    // faint traffic band that swells over time
    const trafficFilter = ctx.createBiquadFilter(); trafficFilter.type = 'bandpass'; trafficFilter.frequency.value = 340; trafficFilter.Q.value = 0.8;
    trafficFilter.connect(wetGain); // tiny reverb sheen
    const trafficGain = ctx.createGain(); trafficGain.gain.value = 0.0;
    makeLoop(makeNoiseBuffer(5.5, 1, 'pink'), trafficFilter, 1.0); trafficFilter.connect(trafficGain); const tpan = ctx.createStereoPanner(); tpan.pan.value = -0.3; trafficGain.connect(tpan); tpan.connect(amb);
    buses.trafficGain = trafficGain; buses.trafficPan = tpan; buses.trafficFilter = trafficFilter;

    // ---------------- subtle gutter trickle bed
    waterBedFilter = ctx.createBiquadFilter(); waterBedFilter.type = 'bandpass'; waterBedFilter.frequency.value = 1500; waterBedFilter.Q.value = 1.6;
    waterBedGain = ctx.createGain(); waterBedGain.gain.value = 0.018;
    makeLoop(makeNoiseBuffer(5.0, 1, 'white'), waterBedFilter, 0.5); waterBedFilter.connect(waterBedGain); waterBedGain.connect(amb);

    // ---------------- continuous spatial sources via HRTF panners
    const mkPanner = (pos, ref, maxD, roll) => {
      const p = ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = ref; p.maxDistance = maxD; p.rolloffFactor = roll;
      if (p.positionX) { p.positionX.value = pos.x; p.positionY.value = pos.y; p.positionZ.value = pos.z; } else p.setPosition(pos.x, pos.y, pos.z);
      return p;
    };
    // car idle engine: two low oscillators + lowpassed noise rumble
    carPanner = mkPanner(carPos, 2.2, 55, 1.35);
    carGain = ctx.createGain(); carGain.gain.value = 0.5;
    const carLP = ctx.createBiquadFilter(); carLP.type = 'lowpass'; carLP.frequency.value = 240; carLP.Q.value = 0.6;
    const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 46;
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = 69.5;
    const o1g = ctx.createGain(); o1g.gain.value = 0.12; const o2g = ctx.createGain(); o2g.gain.value = 0.07;
    o1.connect(o1g); o2.connect(o2g); o1g.connect(carLP); o2g.connect(carLP); o1.start(); o2.start();
    makeLoop(makeNoiseBuffer(4.0, 1, 'brown'), carLP, 0.55);
    // slow idle wobble
    const wob = ctx.createOscillator(); wob.type = 'sine'; wob.frequency.value = 5.3; const wobG = ctx.createGain(); wobG.gain.value = 0.07; wob.connect(wobG); wobG.connect(carGain.gain); wob.start();
    carLP.connect(carGain); carGain.connect(carPanner); carPanner.connect(sfx); dryWet(carPanner, sfx, 0.35);
    // vending machine hum (60 Hz + air)
    vendingPanner = mkPanner(vendingPos, 1.4, 16, 1.4);
    vendingGain = ctx.createGain(); vendingGain.gain.value = 0.35;
    const vLP = ctx.createBiquadFilter(); vLP.type = 'lowpass'; vLP.frequency.value = 420;
    const v1 = ctx.createOscillator(); v1.type = 'sine'; v1.frequency.value = 60; const v1g = ctx.createGain(); v1g.gain.value = 0.10; v1.connect(v1g); v1g.connect(vLP); v1.start();
    const v2 = ctx.createOscillator(); v2.type = 'triangle'; v2.frequency.value = 120; const v2g = ctx.createGain(); v2g.gain.value = 0.04; v2.connect(v2g); v2g.connect(vLP); v2.start();
    makeLoop(makeNoiseBuffer(3.0, 1, 'pink'), vLP, 0.25);
    vLP.connect(vendingGain); vendingGain.connect(vendingPanner); vendingPanner.connect(sfx); dryWet(vendingPanner, sfx, 0.2);

    // ---------------- analysers for QA / levels
    makeAnalyser('master', comp);
    makeAnalyser('amb', amb);
    makeAnalyser('wind', windGain);
    makeAnalyser('leaves', rustleGain);
    makeAnalyser('car', carPanner);
    makeAnalyser('vending', vendingPanner);
    makeAnalyser('steps', buses.steps);
    makeAnalyser('fx', sfx);

    // listener init
    updateListener(0);
    state.chimeTimer = 6 + rng() * 6; state.dripTimer = 0.05;
    A.ready = true;
  }

  function updateListener(dt) {
    if (!ctx) return;
    const L = ctx.listener;
    const p = camera.position;
    const fwd = _fwd.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const up = _up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    if (L.positionX) {
      L.positionX.value = p.x; L.positionY.value = p.y; L.positionZ.value = p.z;
      L.forwardX.value = fwd.x; L.forwardY.value = fwd.y; L.forwardZ.value = fwd.z;
      L.upX.value = up.x; L.upY.value = up.y; L.upZ.value = up.z;
    } else { L.setPosition(p.x, p.y, p.z); L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z); }
  }
  const _fwd = new THREE.Vector3(), _up = new THREE.Vector3(), _right = new THREE.Vector3();

  // ---------------- transient voices
  function playFootstep(running, footSide) {
    if (!ctx || ctx.state !== 'running') return;
    const t0 = ctx.currentTime + 0.012;
    const stepBus = buses.steps;
    // heel thump
    const thump = ctx.createOscillator(); thump.type = 'sine';
    const f0 = 82 + rng() * 22; thump.frequency.setValueAtTime(f0, t0); thump.frequency.exponentialRampToValueAtTime(46, t0 + 0.07);
    const tg = ctx.createGain(); tg.gain.setValueAtTime(0.0001, t0); tg.gain.exponentialRampToValueAtTime((running ? 0.26 : 0.18) + rng() * 0.04, t0 + 0.006); tg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
    thump.connect(tg); dryWet(tg, stepBus, 0.18); thump.start(t0); thump.stop(t0 + 0.13);
    // wet asphalt slap/squelch: filtered noise burst
    const len = Math.floor(sr() * 0.16);
    const nb = ctx.createBuffer(1, len, sr()); const nd = nb.getChannelData(0);
    for (let i = 0; i < len; i++) { const t = i / sr(); nd[i] = (rng() * 2 - 1) * Math.exp(-t * (34 + rng() * 8)) * (1 - Math.exp(-t * 900)); }
    const src = ctx.createBufferSource(); src.buffer = nb;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
    const cf = 1500 + rng() * 900 - (running ? 250 : 0); bp.frequency.setValueAtTime(cf, t0); bp.frequency.exponentialRampToValueAtTime(cf * 0.55, t0 + 0.12);
    const g = ctx.createGain(); g.gain.value = running ? 0.34 : 0.24;
    const pan = ctx.createStereoPanner(); pan.pan.value = footSide * 0.14;
    src.connect(bp); bp.connect(g); g.connect(pan); dryWet(pan, stepBus, 0.22); src.start(t0);
    // tiny wet sparkle splash
    const sb = ctx.createBuffer(1, Math.floor(sr() * 0.07), sr()); const sd = sb.getChannelData(0);
    for (let i = 0; i < sd.length; i++) { const t = i / sr(); sd[i] = (rng() * 2 - 1) * Math.exp(-t * 85); }
    const s2 = ctx.createBufferSource(); s2.buffer = sb;
    const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 3600 + rng() * 1200; hp.Q.value = 1.2;
    const g2 = ctx.createGain(); g2.gain.value = 0.055 + rng() * 0.03;
    s2.connect(hp); hp.connect(g2); g2.connect(pan); dryWet(g2, stepBus, 0.2); s2.start(t0 + 0.012);
    A.stats.footsteps++;
  }

  function playDrip(low = false) {
    if (!ctx || ctx.state !== 'running') return;
    const t0 = ctx.currentTime + 0.015;
    // random position along the alley near the camera: left/right gutter or eave heights
    const camZ = camera.position.z;
    const z = clamp(camZ + (rng() * 2 - 1) * 13, -62, 44);
    const side = rng() < 0.5 ? -1 : 1;
    const x = centerX(z) + side * (1.9 + rng() * 0.6);
    const y = low ? 0.25 + rng() * 0.5 : 1.4 + rng() * 2.6;
    const p = ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.4; p.maxDistance = 22; p.rolloffFactor = 1.6;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
    const osc = ctx.createOscillator(); osc.type = 'sine';
    const f0 = (low ? 380 : 780) + rng() * 950, f1 = f0 * (0.42 + rng() * 0.22);
    osc.frequency.setValueAtTime(f0, t0); osc.frequency.exponentialRampToValueAtTime(f1, t0 + 0.045 + rng() * 0.03);
    const g = ctx.createGain(); const amp = (low ? 0.16 : 0.085) * (0.6 + rng() * 0.8);
    g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(amp, t0 + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.07 + rng() * 0.07);
    osc.connect(g); g.connect(p); p.connect(sfx); dryWet(p, sfx, 0.75);
    osc.start(t0); osc.stop(t0 + 0.18);
    // tiny tick of the drop hitting water
    const tb = ctx.createBuffer(1, Math.floor(sr() * 0.03), sr()); const td = tb.getChannelData(0);
    for (let i = 0; i < td.length; i++) { const t = i / sr(); td[i] = (rng() * 2 - 1) * Math.exp(-t * 160); }
    const ts = ctx.createBufferSource(); ts.buffer = tb; const tf = ctx.createBiquadFilter(); tf.type = 'bandpass'; tf.frequency.value = 2400 + rng() * 1800; tf.Q.value = 1.5;
    const tg2 = ctx.createGain(); tg2.gain.value = amp * 0.45; ts.connect(tf); tf.connect(tg2); tg2.connect(p); dryWet(p, sfx, 0.8); ts.start(t0);
    A.stats.drips++;
  }

  function playChime() {
    if (!ctx || ctx.state !== 'running') return;
    const t0 = ctx.currentTime + 0.02;
    const camZ = camera.position.z;
    const z = clamp(camZ + (rng() * 2 - 1) * 9, -58, 42);
    const side = rng() < 0.5 ? -1 : 1;
    const x = centerX(z) + side * (2.3 + rng() * 0.3), y = 2.6 + rng() * 0.9;
    const p = ctx.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.6; p.maxDistance = 26; p.rolloffFactor = 1.4;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
    p.connect(sfx); dryWet(p, sfx, 0.85);
    const base = 1650 + rng() * 850; // glass furin pitch
    const partials = [[1, 0.10, 0.9], [2.76, 0.05, 0.55], [5.4, 0.024, 0.35], [8.9, 0.012, 0.22]];
    const hits = 2 + Math.floor(rng() * 3);
    for (let h = 0; h < hits; h++) {
      const ts = t0 + h * (0.06 + rng() * 0.12);
      partials.forEach(([ratio, amp, dec]) => {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = base * ratio * (0.996 + rng() * 0.008);
        const g = ctx.createGain(); const a = amp * (0.45 + rng() * 0.5) * (1 / (1 + h * 0.35));
        g.gain.setValueAtTime(0.0001, ts); g.gain.exponentialRampToValueAtTime(a, ts + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, ts + dec * (0.8 + rng() * 0.4));
        o.connect(g); g.connect(p); o.start(ts); o.stop(ts + dec * 1.3);
      });
    }
    A.stats.chimes++;
  }

  // ---------------- public API
  function unlock() {
    if (!A.supported) return false;
    try {
      if (!A.ready) buildGraph();
      A.unlocked = true;
      if (ctx.state === 'suspended') ctx.resume();
      return true;
    } catch (e) { A._err = String(e && e.stack || e); console.warn('audio init failed', e); return false; }
  }
  function setMuted(m) {
    A.muted = !!m;
    if (master) master.gain.setTargetAtTime(A.muted ? 0 : 0.9, ctx.currentTime, 0.06);
    return A.muted;
  }
  function toggleMute() { return setMuted(!A.muted); }

  function update(dt, t, cam, player) {
    if (!A.ready || !ctx) return;
    // sync listener to the camera every frame (HRTF spatialisation)
    updateListener(dt);
    const running = ctx.state === 'running';
    if (!running) return;
    const gust = wind && wind.state ? wind.state.gust : 0.45;
    const gustSm = state.gustSm += (gust - state.gustSm) * (1 - Math.exp(-dt * 2.0));
    // wind bed: gain & filter follow the same gust envelope that sways the trees and lifts leaves
    const now = ctx.currentTime;
    windGain.gain.setTargetAtTime(0.055 + gustSm * 0.19, now, 0.12);
    windFilter.frequency.setTargetAtTime(380 + gustSm * 560, now, 0.18);
    buses.windHiGain.gain.setTargetAtTime(0.028 + gustSm * 0.075, now, 0.15);
    // rustle swells non-linearly with gusts
    const rG = clamp(Math.pow(gustSm, 2.3), 0, 1.4);
    rustleGain.gain.setTargetAtTime(0.008 + rG * 0.105, now, 0.11);
    rustleFilter.frequency.setTargetAtTime(1500 + gustSm * 900, now, 0.2);
    // wind direction moves the stereo image slowly
    if (cam && wind) {
      _right.set(1, 0, 0).applyQuaternion(cam.quaternion);
      const p = clamp((wind.state.dir.x * _right.x + wind.state.dir.z * _right.z) * 0.55, -0.55, 0.55);
      state.panCur += (p - state.panCur) * (1 - Math.exp(-dt * 0.9));
      windPan.pan.setTargetAtTime(state.panCur, now, 0.25);
      rustlePan.pan.setTargetAtTime(state.panCur * 0.85, now, 0.25);
    }
    cityGain.gain.setTargetAtTime(0.075 + 0.02 * Math.sin(t * 0.13), now, 0.5);
    waterBedGain.gain.setTargetAtTime(0.014 + 0.008 * Math.sin(t * 0.7) + gustSm * 0.008, now, 0.3);

    // distant traffic swell
    state.trafficTimer -= dt;
    if (state.trafficTimer <= 0) {
      state.trafficTimer = 0.22;
      const sw = Math.max(0, Math.sin(t * 0.21 + 1.3) * Math.sin(t * 0.083 + 0.4));
      buses.trafficGain.gain.setTargetAtTime(sw * 0.055, now, 0.35);
      buses.trafficFilter.frequency.setTargetAtTime(240 + sw * 220, now, 0.4);
      buses.trafficPan.pan.setTargetAtTime(-0.45 + 0.9 * (0.5 + 0.5 * Math.sin(t * 0.047)), now, 0.6);
    }

    // footsteps: one per half-cycle of the head-bob when walking / running
    if (player) {
      const sp = player.speed || 0;
      const phase = player.bob * 2.0;
      const stepIdx = Math.floor(phase / Math.PI);
      if (stepIdx !== state.stepPhase) {
        state.stepPhase = stepIdx;
        if (sp > 0.35) playFootstep(sp > 2.2, stepIdx % 2 === 0 ? -1 : 1);
      }
    }

    // water drips from eaves & gutters: denser during gusts, sparse otherwise
    state.dripTimer -= dt;
    if (state.dripTimer <= 0) {
      state.dripTimer = 0.10 + rng() * 0.42 / (0.55 + gustSm * 0.9);
      playDrip(rng() < 0.45);
      if (rng() < 0.2 + gustSm * 0.22) { state.dripTimer = 0.07 + rng() * 0.12; }
    }
    // wind chimes: only when the gusts are strong
    state.chimeTimer -= dt;
    if (state.chimeTimer <= 0) {
      if (gustSm > 0.62 && rng() < 0.75) playChime();
      state.chimeTimer = 6.5 + rng() * 8.5;
    }
    // periodic level meters for QA
    state.waterT -= dt;
    if (state.waterT <= 0) { state.waterT = 0.2; readLevels(); }
  }

  const _buf = new Float32Array(512);
  function readAnalyser(name) {
    const an = analysers[name]; if (!an) return 0;
    an.getFloatTimeDomainData(_buf);
    let s = 0; for (let i = 0; i < _buf.length; i++) s += _buf[i] * _buf[i];
    return Math.sqrt(s / _buf.length);
  }
  function readLevels() {
    for (const k of Object.keys(analysers)) A.levels[k] = +readAnalyser(k).toFixed(4);
  }
  function getState() {
    return {
      supported: A.supported, ready: A.ready, unlocked: A.unlocked, muted: A.muted,
      state: ctx ? ctx.state : 'uninitialised', sampleRate: ctx ? ctx.sampleRate : 0,
      currentTime: ctx ? +ctx.currentTime.toFixed(2) : 0,
      stats: { ...A.stats }, gusts: +state.gustSm.toFixed(2), levels: { ...A.levels }, error: A._err
    };
  }

  return { unlock, setMuted, toggleMute, update, getState, readLevels, stats: A.stats, get levels() { return A.levels; }, get ctx() { return ctx; }, _state: state };
}
