# Evidence & QA log — 夕暮れの路地 (After the Rain)

Environment: macOS 25.x, Apple M4 (10-core GPU, Metal 3), 16 GB RAM, Google Chrome 159.0.8154.113 (headless, `--enable-unsafe-webgpu --ignore-gpu-blocklist --use-angle=metal`), Node 26.15, Three.js r188 (`three@0.188.0`).

All screenshots below were rendered by the app itself in a real browser session; no image post-processing outside the app's own HDR pipeline.

## 1. Production build

```
$ npm run build
vite v8.4.6 building client environment for production...
✓ 30 modules transformed.
dist/index.html                     1.33 kB │ gzip:   0.73 kB
dist/assets/index-i3EOCHmv.css      2.46 kB │ gzip:   1.08 kB
dist/assets/index-5smAjDB1.js   1,010.22 kB │ gzip: 282.91 kB
✓ built in 134ms
dist/textures/  (27 PNGs copied)
```

Served with `npm run preview` (http://127.0.0.1:4173/) and opened in headless Chrome:

- `shots/final_hero_start.jpg` — 1600×1000, production bundle, WebGPU backend, 0 console errors, boot ≈3.2 s (scene build 299 ms), auto exposure settled at **1.292** (meter current 1.292 / target 1.270, log-average luma 0.0425), 708 draw calls reported by `renderer.info` across all passes, 2.23 M triangles across passes; 35.5 fps at 1600×1000 (≈40–55 fps at 1440×900, see below).

## 2. Runtime facts (from `window.__alley.getInfo()`)

| Metric | Value |
|---|---|
| Backend | `WebGPUBackend` (WebGPU) |
| Houses / props | 38 procedural houses along the alley (19 per side) + 3 start-end closure facades + 4 far backdrop houses; garden trees (broadleaf + pine), 3 bicycles, 1 car, 8 utility poles, 80+ wires |
| Static geometry | 14,575 placed primitives merged into **100 meshes** (Batcher, merge-by-material), 319,587 static triangles, build **~300 ms** |
| Materials | 100 merged material buckets; 26 generated textures (`asphalt`, `concrete`, `plaster`, `wood`, `roof_tile`, `cinder_block`, `corrugated` × albedo/normal/rough + 5 decal/atlas textures) |
| Lights | 7 shadowed/unshadowed spots (5 street lamps + 2 car headlights), 11 point lights (window spill / porch / lamp spill / vending), 1 shadow-casting low sun (4096² map), hemisphere fill, PMREM sky IBL |
| HDR pipeline | 4×-chain: MRT prepass → SSGI (0.5 res, 2 slices × 8 steps, radius 10, giIntensity 8) + SSR (0.5 res, maxDistance 46 m, reflectNonMetals, quality 0.7, maxLuminance 7.5) → beauty → TRAA → bloom (0.27/0.52/1.05) → ACES + sRGB → lens/grade pass |
| FPS (1440×900 viewport, DPR 1) | **39.8 – 59.9 fps** across 13 viewpoints (`shots/gallery2` run), steady ~45–50 fps in main views; moving walkthrough sample 40.2–45.2 fps |
| Auto exposure | Real meter: 32×20 half-float render + async readback every 0.42 s, log-average luma → `key/avgLuma` (key 0.054, clamp 0.8–1.55) |
| Console | `[]` errors/warnings in final walk test (favicon 404 also fixed with inline data URI favicon) |

## 3. Functional verification (`node tools/walktest.mjs`)

```
moved forward (2.4 s of W)       : 3.74 m  (start z 37.2 → 33.46, x follows corridor)
drag-look (mouse drag 200 px)    : yaw −1.84° → −35.6°, pitch 1.5° → 4.94° (also works without pointer lock)
run (W + Shift 1.5 s)            : z 33.46 → 29.49, x 4.14 → 2.87 (camera follows alley tangent)
auto exposure                    : 1.431 → 1.305 (walking) → 1.55 (turned toward bright sky; meter target 1.55, avgLuma 0.0299)
HUD toggle (H)                   : hidden=true → false
FPS samples while moving         : [42.7, 40.2, 42.7, 43.1, 45.2, 42.9]
console errors                   : []
```

Other controls implemented in `src/main.js`: pointer-lock click-to-capture, WASD + arrows, Shift run, collision capsule for car, collision circles for cones, corridor clamp, head-bob (vertical/lateral/roll/pitch), idle breathing sway, drag-look fallback, resize handler, `?clean=1` (hide HUD), `?dpr=`.

WebGL2 fallback (`?webgl=1`, production preview):

```
backend: "WebGLBackend (WebGPU fallback)"  fps 47.4  exposure 1.30  scene identical  → shots/final_webgl_fallback.jpg
```

## 4. HDR GI / SSR verification

Debug views rendered with `window.__alley.setDebug(...)` at 960×600 (all from production preview):

- `shots/final_debug_gi.jpg` — raw SSGI irradiance buffer: noisy, multi-bounce HDR indirect light on walls, road and facades (warm lamp bounce + cool sky). Proves the SSGI pass computes non-zero HDR bounce light.
- `shots/final_debug_ssr.jpg` — raw SSR radiance buffer: mirrored buildings, lamps, windows and wet ground.
- `shots/final_debug_ssr_coverage.jpg` — SSR coverage mask: white = screen-space hit (road, wet surfaces, glass, metal).
- A/B test at the `mid` viewpoint with SSGI toggled through `post.setSSGI(false)` (shots/16_gi_on.jpg vs 16_gi_off.jpg, 1100×700): GI-enabled frame adds indirect fill in the shadowed ground/walls; exposure auto-adjusts slightly (meter kept ≈1.40–1.41). 
- Puddle mask (`refs/puddle_mask_preview.png`): generated 320×4096 world-aligned wetness mask with feathered pools + damp films, sampled in the road `MeshStandardNodeMaterial` to drive `roughnessNode` (0.82 drying → 0.34 damp film → 0.04 standing water) and darkened albedo. The normal road `roughness` property is 0.06 so SSR's roughness-selected blur mip stays sharp.

## 5. Screenshot gallery (final look — `shots/gallery2/`, 1440×900, clean HUD, auto exposure on)

| Shot | What it shows / verifies |
|---|---|
| `start.jpg` | Opening view: canyon of wooden + plaster houses, overhanging broadleaf trees, wet road with integrated mirror pools, 止まれ marking, utility poles & wire web, street lamp, glow of vending machine ahead, car headlights in distance, warm clouds / deep blue upper sky. Exposure 1.295. |
| `puddle.jpg` | Looking down at the road: drying matte asphalt vs damp film vs glossy pools, thin tar cracks, gutter lids, block wall + address plate, air-con unit, potted plants. |
| `mid.jpg` | Mid-alley: trees + street lamp, balconies, signage, windows, car headlight, road reflections; exposure 1.55. |
| `vending.jpg` | Vending machine & recycle bin (emissive cans panel, cool-white spill), nearby AC unit and plants; right-side shutter shop house; wet lane. |
| `pine.jpg` | Pine tree with needle-tuft pads lit by street lamp, bicycle silhouette, power lines, cumulus clouds, wall backdrop. |
| `bike.jpg` | Parked bicycle (spoked wheels, basket, frame, kickstand) beside a wooden fence, glossy pool reflecting houses, balconies, AC units. |
| `bluehour.jpg` | Deeper blue-hour stretch: shutter shopfront, balcony, potted plants, warm windows vs deep sky and clouds. |
| `car.jpg` | 14 m from car: twin headlights, wet-road light pools and reflections (no clipped bloom after calibration), both house rows, far backdrop houses. |
| `carClose.jpg` | ~6 m from car: headlights, grille, plate, bumper, wet-road reflections, neighbour windows/plates; auto exposure 1.197. |
| `lookback.jpg` | Looking back up the alley (+Z): closed far end with gabled backdrop house, deep blue/purple clouds, broadleaf canopy, warm windows, integrated wet pools, address plates. |
| `sky.jpg` | Looking up: raymarched 3D cumulus clouds lit orange/pink/purple against deep blue zenith with faint stars, wire silhouettes, pine needles, AC units, lamp glow. |
| `wall.jpg` | Facade close-up: stucco texture, block wall with cap/pilasters, gatepost address plate, lit window with curtains, porch lamp with halo, AC fan/blades, downspout, moss patch. |
| `roof.jpg` | Upward diagonal: canopy silhouettes, wires crossing sky, balconies, eaves/rafters, lit windows, AC units, street lamp, wet lane below. |

Additional final captures:

- `shots/final_hero_start.jpg` (1600×1000, production build)
- `shots/final_webgl_fallback.jpg` (WebGL2 fallback, production build)
- `shots/final_debug_gi.jpg`, `final_debug_ssr.jpg`, `final_debug_ssr_coverage.jpg` (HDR GI / SSR buffers)
- `shots/13_vending.png` (1600×1000 pre-final framing), `shots/14_pine.jpg`, `shots/14_bike.jpg` (1600×1000)
- Reference photos in `refs/ref_*.jpg` gathered for lookdev; texture contact sheets in `refs/tex_previews/` (incl. 2×2 tiling checks from `tools/gen_textures.py`).

## 6. Look-dev iteration log (what changed based on visual review)

1. **Pipeline bring-up** (`shots/00_probe.png` → `02_skyfix.png`): fixed nested TSL context composition (`builtinIndirectSpecularContext(ssr, builtinIndirectDiffuseContext(gi))`), `convertToTexture` for the lens pass, Vite alias to a single Three build, `PCFShadowMap` (r188 removed PCFSoft).
2. **SSR was only on metals** (`03_meter.png`): puddles looked like flat env-map colour because `reflectNonMetals` defaults to false → enabled, reflections of facades/lights appeared (`08_ssr.png`).
- **Sky/cloud calibration** (`04_sky_debug.png` → `06_clouds2.png`): 3D noise threshold recalibrated to the measured Perlin-Worley histogram (clouds were invisible/opaque), added focused thunderhead clusters above the far end, elevation-based warm→pink scattering, reduced star field, cooled cloud shadows.
4. **Auto exposure**: replaced too-dark exposure equilibrium; meter now reads real HDR half-float values, `requestSnap()` targets only samples started after a view change; clamps 0.8–1.55; verified across 13 viewpoints (`shots/gallery2`).
5. **Car / headlight bloom**: headlight emitters 17→3.6 HDR, glow sprites & spots reduced, bloom 0.34→0.27 / threshold 1.05, SSR maxLuminance 32→7.5; eliminated the clipped white mass in `car.jpg`.
6. **Trees**: fallback pine blobs removed, solid cores removed from tree clusters (black “fruit” blobs against sky), smaller pine needle cards, tree placement restricted to mid-alley, bark now uses concrete normal/albedo maps; pine placement forced for every 4th eligible plot.
7. **Integrated puddles** (reviewer’s #1 issue): replaced separate puddle meshes with the world-aligned wetness mask on a custom road `MeshStandardNodeMaterial` (0.82 dry → 0.34 film → 0.04 mirror) — no more paper-cutout edges/blocky reflections. Also flattened cracks (radius 6–10 mm at y=0.0036, dark asphalt tar), fixed manhole covers that had been rotated upright (the “black bowler hat”), shrunk pool sizes, raised SSR to 0.5 res quality 0.7 for fps.
8. **Weathering & repeated assets**: denser grime decals (opacity 0.86) + moss at bases; window lit materials expanded to 8 variants (warm, amber, soft, dim, shoji, cool, venetian blinds, frosted glass) with cropped interior UVs per window; AC units alternate white/beige bodies with redesigned fan grille (blades + two rings, no glyph-like grid); roll-up shutter now uses a dedicated slatted canvas texture (was vertical corrugation + bars = grid); address plate backing/sign depth fixed on gateposts.
9. **Color grade & lighting**: −7% saturation, cooler blue-hour shadows (0.88, 0.97, 1.13), warmer highlights scaled back, fog shifted bluer, hemisphere sky fill bluer & stronger, environment intensity 1.72, brighter roof tile mats; street spot intensity reduced 190→150, point lights 1.55×, ACES + bloom tuned.
10. **Architecture closure**: added 4 extra houses at each end (houses now generated z≈62 → −66), far-end backdrop rebuilt from black slabs into 4 real gabled houses with windows/doors, start-end gets 3 lit facades; stronger alley curvature (`curveA 5.0`, `curveK 0.031`); vending machine anchored to an open frontage plot (`idx 5`) with clear wet road; 3 parked bicycles added.
11. **Clean-up**: removed rain-line particles (they read as snow specks), fixed `applyPreset` state leakage, auto-exposure snap race, favicon 404, backend label, package versions.

## 7. Subagents used

- **Texture artist subagent** (`tools/gen_textures.py`, NumPy+Pillow+SciPy): generated all 26 texture PNGs + `public/textures/README.md` + 9 contact sheets in `refs/tex_previews/`; verified seam wrap ratios, roughness ranges and alpha borders (report in conversation; script deterministic, ~22–32 s full run).
- **Visual QA reviewer subagent**: inspected 14 screenshots against the brief & references; returned prioritized critique (puddle cut-outs, car/bloom clipping, snow-like rain specks, repeated curtains/AC, manhole “hat”, weak crack geometry, muted cool sky, etc.). Items 5–9 above directly address its highest-impact findings.
- All other work (scene code, pipeline, lookdev, harness, docs) done by the lead agent.

## 8. Known limitations (honest)

- Stylised geometry: car is boxy/low-detail at 1–2 m, bicycles are thin tube models, foliage uses alpha cards; close-ups read as real-time CG rather than scanned assets.
- Clouds are a single-scattering 20-step raymarch of a 3D Perlin-Worley texture, soft rather than crisp high-frequency cumulus; no volumetric shadows/light shafts.
- Wetness is a shading mask on the road (no geometric water depth, ripples are static normal-map detail).
- WebGL2 fallback works but is less tuned; full quality targets WebGPU desktops.
- 40–55 fps at 1440×900 (M4); drop `reflection.resolutionScale`/`giPass.resolutionScale` or use `?dpr=1` on slower GPUs.
