# 夕暮れの路地 — After the Rain

A fully procedural, real-time first-person walk through a narrow Japanese residential alley at dusk, right after the rain — built with **Three.js r188 (WebGPURenderer + TSL)**.

Everything you see is generated in code at load time (no downloaded models, no external textures): 38 houses, tiled roofs, wooden siding, block walls, gates, address plates, AC units, potted plants, pines & broadleaf trees, concrete utility poles, a dense web of overhead wires, retro street lamps, a glowing vending machine, parked bicycles and a car with its headlights on at the far end of the alley. All static geometry is merged into ~100 draw batches by material.

## Run

```bash
cd rainy-alley
npm install
npm run dev          # http://127.0.0.1:5173/   (Chrome / Edge with WebGPU, tested on Chrome 159 / Apple M4 / Metal)
# production build
npm run build && npm run preview   # http://127.0.0.1:4173/
```

- Click the canvas to capture the mouse (pointer lock). Drag also works without pointer lock.
- **WASD / arrows** walk · **Shift** run · **mouse** look · **H** hide/show HUD.
- Optional query params: `?clean=1` (no HUD), `?dpr=1` (pixel ratio cap), `?webgl=1` (force the WebGL2 fallback of `WebGPURenderer`).
- Console API for lookdev / screenshots: `window.__alley.applyPreset('start'|'mid'|'puddle'|'vending'|'pine'|'bike'|'lookback'|'sky'|'wall'|'roof'|'car'|'carClose'|'bluehour')`, `applyView({ z, dx, along, pitchDeg, yawDeg, ... })`, `setDebug('gi'|'ao'|'ssr'|'ssrRaw'|'tonemap')`, `setExposure(v)`, `setAutoExposure(false)`, `snapExposure()`, `getInfo()`.

## What is in the scene

| Brief | Implementation |
|---|---|
| Narrow curving alley after rain | Curved centre-line (`alley.js`), closed at both ends with real houses so looking back never shows a void. Asphalt ribbon with repair patches, tar-sealed cracks, faded paint, stop line, 止まれ marking, 3 manhole covers. |
| Old two-story Japanese houses | Procedural house generator (`houses.js`): mortar / stucco / weathered wood siding, 5 wall palettes; gabled *kawara* tile roofs (slate, brown, orange accent), front-gable roofs, shed corrugated-metal roofs, flat roofs with parapets, water tanks, roof AC units and TV antennas. Deep eaves with exposed rafters, ridge caps & onigawara, eave gutters and downspouts on every house. |
| Everyday-life detail | Windows: sliding sash, wooden lattices (*koshi*), shoji grids, storm-shutter boxes, window bars, sills. Doors: sliding glass, wooden panel with glass slot, steel; canopies with brackets, porch lamps, address plates on every door (Japanese name + address from a canvas atlas), mailboxes, electric meters, gas water heaters, vertical pipes. Wall-mounted and ground-standing AC units with fan grilles, blades, louvres and refrigerant pipes. |
| Walls, fences, gates, plants | Concrete-block walls (auto-generated CMU texture) with caps, pilasters, moss & damp patches; weathered horizontal-board fences; gateposts with nameplates and metal gates; potted plants at almost every entrance; shrubs; garden trees (broadleaf using alpha-cutout sprigs + pines with needle tufts and twisted trunks) leaning over the alley; weeds along the gutter seams. |
| Drainage channels | U-shaped gutter on both sides: inner & outer curbs, dark concrete channel, wet open-channel water, concrete slab lids with lifting notches, steel-grate lids, moss/weed tufts; puddle water inside open runs. |
| Utility poles & wires | 8 tapered concrete poles with crossarms, braces, ceramic insulators, step bolts, yellow/black hazard sleeves, pole number plates, transformers with fuse cutouts, leftover cable coils; 80+ wires generated as tube geometry along sagging curves: HV lines, lower lines, bundled comm lines, loose extra lines, long diagonals and ~25 service drops to house facades. |
| Retro street lights | 5 pole-mounted Showa-style enamel shade lamps with warm glass bulbs, additive glow sprites, warm SpotLights (2 casting PCF shadows) + small warm PointLights for local spill. |
| Car with headlights | Procedural sedan at the far end of the curve: body/hood/trunk, sloped glass greenhouse, pillars, wheels with chrome hubs, grille, mirrors, license plate, tail lights, emissive headlight lenses, two warm SpotLights facing the player, glow sprites. |
| Sky & clouds | `sky.js`: TSL sky-dome shader — golden horizon → mauve → deep blue zenith, low HDR sun disc with glow layers, faint stars, and **raymarched 3D cumulus clouds** sampled from a generated 64³ tileable Perlin-Worley noise texture (`Data3DTexture`), self-shadowed toward the sun, with orange bases, pink/magenta crowns and violet shadows. Focused clusters are placed above the far end of the alley. Slow wind drift. The dome is also baked to a PMREM environment map used for image-based lighting. |
| Wet / dry contrast | The asphalt is a custom `MeshStandardNodeMaterial` with a 320×4096 world-aligned wetness mask (`refs/puddle_mask_preview.png`): drying patches stay matte (roughness ≈0.8), damp film ≈0.34, and standing water in irregular feathered pools drops to roughness 0.04 with darkened albedo — sharp SSR reflections grow directly out of the road surface with no cut-out puddle meshes or hard edges. A darkened wet film connects the pools, while mortar, wood and block walls stay matte. |
| Wear & grime | Generated tileable albedo/normal/roughness PBR sets for asphalt, concrete, plaster, wood, roof tiles, cinder blocks and corrugated metal; plus canvas-generated rain-streak and moss decals placed under eaves, at corners and along wall bases. |

## Rendering pipeline (`src/post.js`) — HDR, GI & lens

`WebGPURenderer` (WebGPU backend, Metal), `ACESFilmicToneMapping`, sRGB output, PCF shadow maps with 4096² low-sun directional shadow (frozen after warm-up).

1. **MRT pre-pass** — view-space packed normals, metalness/roughness, half-float velocity + depth.
2. **SSGI** — `SSGINode` at half resolution (`sliceCount 2`, `stepCount 8`, radius 10, giIntensity 8, temporal filtering). It feeds `builtinIndirectDiffuseContext`: multi-bounce indirect diffuse + AO from a horizon search → HDR bounce light from the sun, sky, lamps and lit windows.
3. **SSR** — `SSRNode` mirror trace at half resolution (`maxDistance 46m`, `reflectNonMetals: true`, `binaryRefine`, quality 0.7, reflection `maxLuminance 7.5` to keep headlight reflections from clipping) with roughness-driven blur via `getBlurredTextureNode(roughness)`. Feeds `builtinIndirectSpecularContext`, so dielectrics (the wet/dry road mask, glass, metal) reflect the screen beauty pass and fall back to the environment map. On the road, `material.roughness` is kept low so the SSR blur mip stays sharp while `roughnessNode` drives the real per-pixel wet/dry lighting response.
4. Both contexts are chained on the beauty pass. Debug views: GI, AO, SSR radiance, coverage (`setDebug`).
5. **TRAA** (`TRAANode`) — temporal AA + sub-pixel jitter, resolves SSGI/SSR noise and softens edges.
6. **Bloom** — threshold 1.05, strength 0.27, radius 0.52.
7. **Manual tone-map + sRGB** (`renderOutput`), then a custom TSL lens/grade pass (`convertToTexture`): subtle barrel distortion, radial chromatic aberration, natural vignette, −7% saturation, soft filmic S-curve, cooler blue-hour shadows / warm highlights, lifted blue blacks, animated luminance-weighted film grain (hash driven by `time`).
8. **Auto exposure** — a real meter: every 0.42 s the scene is rendered into a 32×20 half-float target, read back asynchronously (`readRenderTargetPixelsAsync`), converted from half-floats, centre-weighted log-average luminance is computed and drives `renderer.toneMappingExposure` through `key / avgLuma` (`autoKey 0.054`, clamped 0.8–1.55, brighten/darken rates 2.0/2.8, snap helper for stills). `post.update()` writes `toneMappingExposure` every frame.

**First-person camera** (`main.js`): eye height 1.58 m, vertical FOV 62° (wide-angle), head bob (vertical 2.6 cm, lateral 1.5 cm, slight roll/pitch), breathing sway when idle, smoothed acceleration (walk 1.55 m/s, run 3.2 m/s), corridor bounds, collision circles for cones and a 3-circle capsule for the car. No particle rain (the rain has stopped; wet surfaces carry the mood); clouds drift slowly with wind.

## Textures (original, generated)

`tools/gen_textures.py` (Python + NumPy + Pillow) produces every texture deterministically into `public/textures/` (2×2 tiled previews in `refs/tex_previews/`, details in `public/textures/README.md`):

- `asphalt`, `concrete`, `plaster`, `wood`, `roof_tile`, `cinder_block`, `corrugated` — each with albedo (sRGB), OpenGL tangent-space normal and grayscale roughness maps (512²–1024², seamless, verified by wrap-around edge diff and 2×2 previews).
- Decals/atlases: `grime_streak.png`, `moss_patch.png`, `leaf_atlas.png`, `pine_atlas.png`, `window_lit.png`.
- Canvas-generated in `src/materials.js`: address/nameplate atlas (24 Japanese plates), license plate, vending machine panel, manhole covers, hazard stripes, roll-up shutter slats, 止まれ road marking, glow falloff sprite.

## Reference images

Gathered for lookdev (stored in `refs/`): Tokyo residential alley (Pexels 18098146), rainy Japanese alley (Pexels 31359811), tranquil Japanese street at sunset (Pexels 39335408), wet Tokyo twilight reflection (Pexels 38105376), quiet street with power lines at sunset (Pexels 33163072). They informed composition (vanishing-point canyon, wires overhead), palette (warm lamps vs blue dusk), gutter/pole placement and the wet-road reflections. No reference pixels are used in the app.

## Verification & evidence

See `EVIDENCE.md` for the full log and screenshot index. Scripts:

```bash
node tools/tour.mjs --out shots/final --wait 3400   # 13 viewpoints in one browser session
node tools/walktest.mjs                             # walks, drags, runs, toggles HUD, samples FPS/auto-exposure
node tools/shot.mjs --out shots/x.jpg --eval "..."  # single screenshot / debug view
```

Tested headless Chrome 159 on Apple M4 (Metal): WebGPU backend active, no console errors, production build (`dist/`) verified via `vite preview`.

## Known limitations

- The car, bicycles and some props are stylised procedural geometry (close-up they read as clean CG models rather than scanned assets).
- Clouds are a single-scattering raymarch (20 steps) with a 3D noise texture; they are deliberately soft and drift slowly. Not a full volumetric simulation.
- The lighting pipeline relies on WebGPU + TSL display nodes. The WebGL2 fallback of `WebGPURenderer` (`?webgl=1`) was tested and also renders the scene with SSGI/SSR/auto-exposure intact (slower first compile, different shader backend).
- Performance measured in headless Chrome on Apple M4 at 1440×900: ~40–55 fps across gameplay views (SSGI + SSR + TRAA + bloom + lens + auto-exposure), static geometry build ≈0.3 s. Pixel ratio is capped at 1.25 by default (`?dpr=` to override); lower `reflection.resolutionScale` / `giPass.resolutionScale` via `window.__alley.post` for slower GPUs.
