// HDR render pipeline: MRT prepass -> SSGI (bounce light + AO) + SSR (wet reflections) -> beauty -> TRAA -> bloom -> filmic output -> lens/grain grade.
// Plus a real auto-exposure meter: a tiny low-res render is read back asynchronously and drives renderer.toneMappingExposure.
import * as THREE from 'three/webgpu';
import {
  pass, mrt, normalView, metalness, roughness, velocity, velocityViewZ, screenUV,
  vec3, vec2, vec4, float, packNormalToRGB, unpackRGBToNormal, sample, rtt,
  builtinIndirectDiffuseContext, builtinIndirectSpecularContext, uniform, mix, Fn, rand, time, uv, length, dot, smoothstep, clamp, renderOutput, convertToTexture
} from 'three/tsl';
import { ssgi } from 'three/addons/tsl/display/SSGINode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { reprojectedBeauty } from 'three/addons/tsl/display/ReprojectedBeautyNode.js';
import { clamp as clampNum } from './kit.js';

function halfToFloat(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -1 : 1) * Infinity;
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

export function createPipeline({ renderer, scene, camera, skyWind }) {
  const params = {
    ssgiEnabled: true, ssrEnabled: true, bloomEnabled: true, autoExposure: true,
    exposureBias: 1.0, exposureOverride: null,
    lensDistortion: 0.045, chromatic: 0.0022, vignette: 0.36, grain: 0.048,
    autoKey: 0.054, autoSpeedUp: 2.0, autoSpeedDown: 2.8, autoMin: 0.8, autoMax: 1.55
  };

  const renderPipeline = new THREE.RenderPipeline(renderer);

  // ---------------- Prepass (view-space normals, metal/rough, velocity) ----------------
  const prePass = pass(scene, camera, { type: THREE.UnsignedByteType });
  prePass.transparent = false;
  prePass.name = 'PrePass';
  prePass.setMRT(mrt({
    output: packNormalToRGB(normalView),
    metalrough: vec2(metalness, roughness),
    velocity: vec3(velocity, velocityViewZ)
  }));
  const prePassNormalTex = prePass.getTextureNode();
  const prePassMetalRough = prePass.getTextureNode('metalrough');
  const prePassDepth = prePass.getTextureNode('depth');
  const velTex = prePass.getTexture('velocity');
  velTex.type = THREE.HalfFloatType;
  velTex.format = THREE.RGFormat;
  const prePassVelocity = prePass.getTextureNode('velocity');
  const sceneNormal = sample((uvn) => unpackRGBToNormal(prePassNormalTex.sample(uvn)));

  // ---------------- Beauty pass ----------------
  const beautyPass = pass(scene, camera);
  beautyPass.name = 'Beauty';
  const beautyColor = beautyPass.getTextureNode('output');

  // ---------------- SSGI: indirect diffuse + sun/sky bounce + AO ----------------
  const giPass = ssgi(rtt(reprojectedBeauty(beautyPass, prePass)), prePassDepth, sceneNormal, camera);
  giPass.resolutionScale = 0.5;
  giPass.sliceCount.value = 2;
  giPass.stepCount.value = 8;
  giPass.giIntensity.value = 8.0;
  giPass.radius.value = 10.0;
  giPass.thickness.value = 0.9;
  giPass.aoIntensity.value = 1.0;
  const aoTex = giPass.getAONode();
  const giTex = giPass.getGINode();
  const giSample = vec4(giTex.sample(screenUV).rgb.mul(Math.PI), aoTex.sample(screenUV).r.oneMinus());
  const giCtx = builtinIndirectDiffuseContext(giSample);

  // ---------------- SSR: mirror trace + roughness-dependent blur ----------------
  const reflection = ssr(reprojectedBeauty(beautyPass, prePass), prePassDepth, sceneNormal, {
    camera, metalnessNode: prePassMetalRough.r, roughnessNode: prePassMetalRough.g, stochastic: false, binaryRefine: true, reflectNonMetals: true
  });
  reflection.resolutionScale = 0.5;
  reflection.maxDistance.value = 46.0;
  reflection.thickness.value = 0.42;
  reflection.quality.value = 0.7;
  reflection.intensity.value = 1.0;
  reflection.screenEdgeFade.value = 0.16;
  reflection.maxLuminance.value = 7.5;
  const rawSSR = reflection.getTextureNode();
  const blurredSSR = reflection.getBlurredTextureNode(roughness);
  const blurMix = uniform(1.0);
  const ssrSample = mix(rawSSR.sample(screenUV), blurredSSR.sample(screenUV), blurMix);
  const ssrCtx = builtinIndirectSpecularContext(ssrSample);

  beautyPass.contextNode = builtinIndirectSpecularContext(ssrSample, giCtx);

  // ---------------- TRAA (temporal resolve for jitter, SSGI noise, SSR edges) ----------------
  const traaPass = traa(beautyColor, prePassDepth, prePassVelocity, camera);
  const traaTex = traaPass.getTextureNode();

  // ---------------- Bloom ----------------
  const bloomPass = bloom(traaTex, 0.27, 0.52, 1.05);
  const hdrNode = traaTex.rgb.add(bloomPass);

  // ---------------- Tonemap + sRGB (manual) then lens/grade/grain in display space ----------------
  const tonemapped = renderOutput(hdrNode, renderer.toneMapping, THREE.SRGBColorSpace);
  const tonemappedTex = convertToTexture(tonemapped);
  renderPipeline.outputColorTransform = false;

  const lensGrade = Fn(() => {
    const c = uv().sub(0.5);
    const r2 = dot(c, c);
    // barrel lens distortion (subtle)
    const base = c.mul(float(1.0).add(r2.mul(params.lensDistortion)));
    const uvG = base.add(0.5);
    // radial chromatic aberration (red pushes out, blue pulls in)
    const ca = r2.mul(params.chromatic);
    const uvR = base.mul(float(1.0).add(ca)).add(0.5);
    const uvB = base.mul(float(1.0).sub(ca)).add(0.5);
    const colR = tonemappedTex.sample(uvR).r;
    const colG = tonemappedTex.sample(uvG).g;
    const colB = tonemappedTex.sample(uvB).b;
    let col = vec3(colR, colG, colB);

    // natural vignette
    const vr = length(c.mul(vec2(1.0, 0.86)));
    const vig = float(1.0).sub(smoothstep(0.34, 0.82, vr).mul(params.vignette));
    col = col.mul(vig);

    // colour grade: gentle S-curve, cooler blue-hour shadows / warm highlights, slight desaturation
    const luma = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(vec3(luma), col, float(0.93)); // -7% saturation to tame the orange wash
    col = mix(col, col.mul(col).mul(float(3.0).sub(col.mul(2.0))), float(0.17)); // soft filmic contrast
    col = mix(col, col.mul(vec3(0.88, 0.97, 1.13)), smoothstep(0.44, 0.0, luma).mul(0.66));
    col = mix(col, col.mul(vec3(1.04, 1.0, 0.95)), smoothstep(0.55, 1.0, luma).mul(0.42));
    col = col.add(vec3(0.002, 0.005, 0.012));

    // animated film grain (luminance-weighted, slightly clumped)
    const gseed = fract2(vec2(dot(c, vec2(37.1, 59.3)).add(time.mul(0.731)), time.mul(0.377)));
    const grain = rand(gseed).sub(0.5);
    const grainAmt = float(params.grain).mul(float(0.5).add(luma.mul(0.9))).mul(float(1.0).sub(luma.mul(0.35)));
    col = col.add(vec3(grain.mul(grainAmt)));

    return vec4(clamp(col, 0.0, 1.0), 1.0);
  })();

  function fract2(v) { return v.sub(v.floor()); }

  // debug outputs
  const debugNodes = {
    final: lensGrade,
    tonemap: tonemapped,
    beauty: null,
    gi: renderOutput(vec4(giTex.sample(screenUV).rgb, 1.0), renderer.toneMapping, THREE.SRGBColorSpace),
    ao: renderOutput(vec4(vec3(aoTex.sample(screenUV).r), 1.0), renderer.toneMapping, THREE.SRGBColorSpace),
    ssr: renderOutput(vec4(rawSSR.sample(screenUV).rgb, 1.0), renderer.toneMapping, THREE.SRGBColorSpace),
    ssrRaw: renderOutput(vec4(vec3(rawSSR.sample(screenUV).a), 1.0), renderer.toneMapping, THREE.SRGBColorSpace)
  };
  renderPipeline.outputNode = lensGrade;

  let debugMode = 'final';
  function setDebug(mode) {
    debugMode = mode;
    if (mode === 'final') {
      renderPipeline.outputColorTransform = false;
      renderPipeline.outputNode = lensGrade;
    } else if (mode === 'tonemap') {
      renderPipeline.outputColorTransform = false;
      renderPipeline.outputNode = tonemapped;
    } else {
      renderPipeline.outputColorTransform = true;
      renderPipeline.outputNode = debugNodes[mode] || lensGrade;
      // debug node was pre-wrapped with renderOutput; bypass double transform by outputting raw node
      if (mode === 'gi') renderPipeline.outputNode = vec4(giTex.sample(screenUV).rgb, 1.0);
      else if (mode === 'ao') renderPipeline.outputNode = vec4(vec3(aoTex.sample(screenUV).r), 1.0);
      else if (mode === 'ssr') renderPipeline.outputNode = vec4(rawSSR.sample(screenUV).rgb, 1.0);
      else if (mode === 'ssrRaw') renderPipeline.outputNode = vec4(vec3(rawSSR.sample(screenUV).a), 1.0);
      else if (mode === 'beauty') { renderPipeline.outputColorTransform = false; renderPipeline.outputNode = lensGrade; }
    }
    renderPipeline.needsUpdate = true;
  }

  function setSSGI(on) {
    params.ssgiEnabled = on;
    if (on) renderPipeline.outputNode = lensGrade;
    beautyPass.contextNode = on ? builtinIndirectSpecularContext(ssrSample, giCtx) : (params.ssrEnabled ? ssrCtx : null);
    beautyPass.needsUpdate = true;
    renderPipeline.needsUpdate = true;
  }
  function setSSR(on) {
    params.ssrEnabled = on;
    beautyPass.contextNode = builtinIndirectSpecularContext(ssrSample, params.ssgiEnabled ? giCtx : null);
    // rebuild if disabled: simply pass zero-coverage context (alpha = 0)
    beautyPass.contextNode = params.ssgiEnabled
      ? (on ? builtinIndirectSpecularContext(ssrSample, giCtx) : giCtx)
      : (on ? ssrCtx : null);
    beautyPass.needsUpdate = true;
    renderPipeline.needsUpdate = true;
  }

  // ---------------- Auto exposure meter ----------------
  const meterW = 32, meterH = 20;
  const meterRT = new THREE.RenderTarget(meterW, meterH, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true });
  const meter = {
    current: 1.0, target: 1.0, avgLuma: 0.15, pending: false, acc: 0, interval: 0.42, errors: 0, bufType: null,
    startCount: 0, snapNext: false, snapAfter: -1
  };
  function requestSnap() { meter.snapNext = true; meter.snapAfter = meter.startCount; meter.acc = 999; }
  let meterFailures = 0;
  async function sampleMeter() {
    if (meter.pending) return;
    meter.pending = true;
    const myEpoch = ++meter.startCount;
    try {
      const prevTarget = renderer.getRenderTarget();
      const prevTM = renderer.toneMapping;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setRenderTarget(meterRT);
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevTarget);
      renderer.toneMapping = prevTM;
      const buf = await renderer.readRenderTargetPixelsAsync(meterRT, 0, 0, meterW, meterH);
      meter.bufType = buf && buf.constructor ? buf.constructor.name : 'none';
      meter.debugRaw = buf ? Array.from(buf.slice(0, 12)) : null;
      if (buf && buf.length >= meterW * meterH * 4) {
        const isFloat = buf instanceof Float32Array;
        let logSum = 0, wsum = 0, valid = 0;
        meter.sampleRGB = [];
        for (let y = 0; y < meterH; y++) {
          for (let x = 0; x < meterW; x++) {
            const i = (y * meterW + x) * 4;
            let r, g, b;
            if (isFloat) { r = buf[i]; g = buf[i + 1]; b = buf[i + 2]; }
            else {
              // half float RGBA (Uint16) or byte RGBA fallback
              if (buf instanceof Uint16Array || buf.BYTES_PER_ELEMENT === 2) {
                r = halfToFloat(buf[i]); g = halfToFloat(buf[i + 1]); b = halfToFloat(buf[i + 2]);
              } else {
                r = buf[i] / 255; g = buf[i + 1] / 255; b = buf[i + 2] / 255;
              }
            }
            if (x === meterW >> 1 && y === meterH >> 1 && meter.sampleRGB.length === 0) meter.sampleRGB = [r, g, b];
            if (!isFinite(r) || !isFinite(g) || !isFinite(b)) continue;
            r = Math.max(0, Math.min(r, 200)); g = Math.max(0, Math.min(g, 200)); b = Math.max(0, Math.min(b, 200));
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            // center-weighted log average (avoid edges dominating)
            const cx = (x + 0.5) / meterW - 0.5, cy = (y + 0.5) / meterH - 0.5;
            const w = 1.0 - 0.55 * Math.min(1, (cx * cx + cy * cy) * 3.2);
            logSum += Math.log(lum + 0.0025) * w;
            wsum += w; valid++;
          }
        }
        if (valid > 0) {
          const avgLum = Math.exp(logSum / wsum);
          meter.avgLuma = avgLum;
          let target = params.autoKey / Math.max(avgLum, 1e-4);
          target = clampNum(target, params.autoMin, params.autoMax);
          meter.target = target;
          if (meter.snapNext && myEpoch > meter.snapAfter) { meter.current = target; meter.target = target; meter.snapNext = false; }
        }
      }
    } catch (e) {
      meterFailures++;
      if (meterFailures < 4) console.warn('[auto-exposure] meter failed:', e && e.message ? e.message : e);
      if (meterFailures >= 4) { params.autoExposure = false; }
    } finally {
      meter.pending = false;
    }
  }
  sampleMeter();

  function update(dt) {
    // smooth cloud drift
    if (skyWind) skyWind.value.x += dt * 0.0009;
    if (skyWind) skyWind.value.z += dt * 0.00035;

    meter.acc += dt;
    if (params.autoExposure && meter.acc >= meter.interval) {
      meter.acc = 0;
      sampleMeter();
    }
    if (params.exposureOverride !== null && params.exposureOverride !== undefined) {
      renderer.toneMappingExposure = params.exposureOverride;
      meter.current = params.exposureOverride;
      return;
    }
    if (params.autoExposure) {
      const rate = meter.target > meter.current ? params.autoSpeedUp : params.autoSpeedDown;
      const k = 1 - Math.exp(-dt * rate);
      meter.current += (meter.target - meter.current) * k;
    } else {
      // decay to bias value
      meter.current += (1.0 - meter.current) * (1 - Math.exp(-dt * 2.0));
    }
    renderer.toneMappingExposure = clampNum(meter.current * params.exposureBias, 0.05, 8.0);
  }

  return {
    renderPipeline, params, meter, update, setDebug, setSSGI, setSSR, requestSnap,
    passes: { prePass, beautyPass, giPass, reflection, traaPass, bloomPass }
  };
}
