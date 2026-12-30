# hero renderer: frame layout and the interface a pass builds against

WebGPU, deferred, linear HDR. This file is the contract for passes added from outside (first: volumetric clouds
under `clouds/`). If code and this file disagree, the code is right and this file has a bug: say so.

## Frames and units

- **World frame W** (`data/frame.js`): x east, y metres above the WGS-84 ellipsoid, z = -north; a local tangent
  frame about HPN. Sea level (geoid) is `F.camPos.w` in W's y (about -30.7 m here).
- **Camera-relative, curved**: every vertex shader computes `rel = curve(world - F.camPos.xyz)` where `curve`
  drops y by d^2 / (2 R) (earth curvature, `shaders/common.js`). The terrain alone goes further: beyond 20 km it
  blends to the true WGS-84 ellipsoid (`globe.js` `geoRel`, "Far field" below); within 20 km the two agree. Positions reconstructed from depth are in this
  curved, camera-relative space; `uncurveY(rel)` gives back the true height difference. Use
  `worldY = F.camPos.y + uncurveY(rel)`, `xz = F.camPos.xz + rel.xz`.
- **Atmosphere units**: kilometres, planet radius `RG` 6371, top `RT` 6471 (`ATMOS_WGSL`). Altitude for LUT
  lookups: `altKm = max((y - F.camPos.w) * 0.001, 0.0005)`.
- **Radiometry**: LUTs hold values per unit sun illuminance. `F.sunE.rgb` (`E0`) is the sun's illuminance at the top
  of the atmosphere (128 klx, white); scene luminance in cd/m^2 is `lut * E0`. The HDR target stores **pre-exposed**
  luminance: multiply by `F.sunE.w` (`ex`) before writing; values are clamped to 400 after exposure.
  Sun illuminance at a point: `E0 * sunTrans(transT, lin, altKm, F.sunDir.y)`.
- **Sun**: `F.sunDir.xyz` unit vector toward the sun in W; `F.sunDir.w` = cos(angular radius). It is the frame's ONE
  light: by night `renderer.js` `lightOf` puts the Moon in it (its direction and illuminance; the disc drawn is then
  the Moon's), or the sky's glow (a light from high up with no disc: `F.sunDir.w` = 2). Nothing may assume it is the Sun.
- **Projection**: `F.proj.xy` are the tangents of the half field of view, but the boresight need not be the centre of
  the frame (`F.jitter.zw`, NDC). Rebuild positions with `F.invViewProj`; a pass that builds view rays from `F.proj`
  must subtract `F.jitter.zw` from its NDC first (`lighting.js` `viewPos`).

## The Frame uniform (`FRAME_WGSL` in `shaders/common.js`, 140 floats, group 0 binding 0 everywhere)

`viewProj` (jittered, camera-relative), `invViewProj`, `prevViewProj` (previous frame, unjittered, relative to
`prevCamPos`), `viewProjNJ` (this frame, unjittered), `view`, `camPos` (w = sea-level y), `prevCamPos`, `sunDir`,
`sunE` (w = exposure), `res` (internal width, height, 1/w, 1/h), `jitter` (xy this frame's jitter in uv; zw the
boresight in NDC, 0 unless the projection is off-centre: the flight page's cockpit view), `misc` (time s, frame index, near plane
m, mie scale), `proj` (tan half-fov x, tan half-fov y, render scale, TAA blend), `outRes`, `look` (tonemap, EV,
bloom, vignette), `dbg` (sharpen, debug, cloud amount, emissive dimmer), `craft` (aircraft x, z, canopy-shell clearing radius, spare).

## Depth and reprojection conventions

- **Depth**: `depth32float`, reversed-Z, infinite far plane: `depth = near / viewZ`, cleared to 0 = sky, compare
  `greater`. `viewZ = F.misc.z / depth`. Reconstruct: `p = F.invViewProj * vec4(ndc, depth, 1); rel = p.xyz / p.w`
  with `ndc = (uv.x * 2 - 1, 1 - uv.y * 2)`. For a sky ray use depth 0.5: `dir = normalize(rel)`.
- **Jitter**: Halton(2,3), 8-frame cycle, `jit` in pixels within +-0.5, applied to the projection as
  `(jit.x * 2 / W, jit.y * 2 / H)` in NDC; `F.jitter` carries it. The G-buffer, depth and HDR are jittered; TAA
  removes it.
- **Motion vectors** (G-buffer RT3, `rg16float`): `(cur.xy / cur.w - prev.xy / prev.w) * (0.5, -0.5)` with
  `cur = viewProjNJ * rel`, `prev = prevViewProj * curve(world - prevCamPos)` (the terrain: `geoRel(world, prevCamPos)`): UV-space displacement from the
  previous frame to this one, unjittered. History UV = `uv - motion`. Sky pixels have no motion written; TAA derives
  theirs from the camera rotation (`post.js`).
- **TAA** (`post.js`): resolves the internal-resolution HDR to output resolution (upsampling when render scale < 1),
  YCoCg variance clip, Catmull-Rom history. A pass that composites *before* TAA must be temporally stable to
  within what the clip tolerates, or must do its own reprojection and write a smooth result.

## Pass order per frame (`renderer.js` `render()`)

1. `atmo.update`: sky-view LUT, aerial-perspective froxels (compute), environment equirect + mips, irradiance.
   Then `clouds.encodeShadow` updates the shadow maps. `clouds.encodeMarch` starts a compute pass over
   the quarter-resolution ray grid. It can run concurrently with geometry and writes two `rgba16float` textures.
   Modules can start independent compute work here via `encodeBeforeGeometry(enc, st)`. Water uses this for its FFT.
2. Shadow: 4 cascades + the aircraft's layer, 2048^2 `depth32float` array. Cascades 1-3 hold static casters and are
   cached (re-rendered when the view leaves them, the light or the skip flags change, or by age; `?shcache=0` renders
   every frame); cascade 0 every frame; the aircraft only in layer 4 (frame buffer 6), every frame. A module's
   `drawShadow` is therefore called only for cascades being refreshed: do not animate casters there. Far heightfield shadow
   texture (`terrain.farShadowT`, r8, top-down over the region) is refreshed in tiles.
3. G-buffer at internal resolution: RT0 `rgba8unorm-srgb` albedo + roughness; RT1 `rgba16float` normal + material
   id; RT2 `rgba8unorm` metallic, AO, param; RT3 `rg16float` motion; depth.
4. `lighting.encode`: GTAO (half res) + blur, then one full-screen pass writing `lighting.hdr` (`rgba16float`,
   pre-exposed): sky (sky-view LUT + sun disc + glare) where depth = 0, lit surfaces with aerial perspective
   elsewhere.
5. Forward pass into `lighting.hdr` with the depth read-only: airport/aircraft light sprites, glass, prop disc.
6. `clouds.encode` reprojects the cloud history and composites the march result into `lighting.hdr`
   using scene depth. Water retains the completed sky for reflections on the next frame.
7. `post.encode`: TAA, depth of field when a lens is set (`dof.js`, photo mode; skipped otherwise), bloom, tonemap
   (AgX default), sharpen, vignette, sRGB, dither, to the canvas.

## Far field: the Earth to the horizon (`globe.js`, `data/farfield.js`, `bake/hero_far.py`)

The ground beyond the baked region is the same clipmap as the region, continued: 12 levels (`terrain.js`
`CLIP_LEVELS`), the last with 4,096 m posts reaching 524 km, past the horizon from 45,000 ft. One mesh and one height
function, so there is no seam between two systems to hide (no gap, no overlap, no double draw), and the levels meet
without cracks as before. A separate globe mesh outside the clipmap's footprint (layers/globe.js's CDLOD) was the
alternative; it would add a second boundary that moves with the camera, a blend band in two shaders, and double-drawn
pixels in it, for nothing the clipmap cannot already reach. What the clipmap lacked was data and geometry:

- **Data** (`web/world/farfield.json`, 6.3 MB): two latitude-longitude tiers about the region, inner 4 x 3 degrees
  and outer 16 x 12, each 3DEP heights (164 m / 655 m posts; ETOPO 2022 where 3DEP has none), Blue Marble October
  500 m colour with the MODIS 250 m water fraction in alpha, plus a detail texture cut from the region's own NAIP
  photograph (log2 of the photo over its 360 m mean). Sources, terms and hashes in the manifest; `data/WORLD.md`.
  Another month is October x (month / October) of the continental base's 5 km Blue Marble.
- **Heights per vertex at the right mip**: r16float arrays with mips; a vertex samples the mip of its clipmap
  spacing, taken from its distance to the clip centre (`farLog2Spacing`), not from its level, so two levels sharing
  an edge read the same height there. The region's 1" tile and fine DEM take over within 1.2 km of the region's edge.
- **Geometry**: `geoRel(p, cam)` is W's parabola (`curve`) within 20 km and the true place on the WGS-84 ellipsoid
  beyond 80 km, blended between. `ellRel` works in differences (N - Nc, cos phi - cos phi_c, 1 - cos dlambda by
  half-angle forms): no 6,378 km numbers reach f32, centimetres at 1,000 km. W is affine in latitude and longitude,
  so geodetic coordinates come from W exactly. Normals turn by the local vertical (`geoFrame`: 2.7 degrees at 300 km)
  and the slopes are in true metres (W's east scale is 4 % off 300 km north). Motion vectors use `geoRel` with the
  previous camera. The near scene (trees, buildings, the cascades' 9 km) is untouched.
- **Depth**: reversed-Z with an infinite far plane into depth32float (`depth = near / viewZ`): relative precision
  2^-24 at every distance, 5 cm at 500 km. Nothing to change.
- **Colour** (`farSurface`): Blue Marble linear x the albedo gain x 2^(detail); the detail is hex-tiled (each
  lattice vertex of a 1.8 km simplex lattice takes the photo's high-pass at its own random offset and rotation,
  blended variance-preserving), contrast x2 in luminance only. Water (fraction > 0.5) is `MAT.water`. The hand-off to
  the photo is a 2.5 km band inside the region whose inner line wanders +-900 m (4 km noise): no rectangle from
  altitude.
- **Seam, MEASURED** (`seam_measure.py` windows either side of the hand-off; nadir over the region's west edge from
  4,500 m, `?veg=0&ae=0`): the world materials (merged after E07) also run over the far field, adding their season
  re-tint and their detail (x1.5 where there is no photo). Measured through them (rounds E12-E15): photo / far in
  display-linear colour went from (1.21, 1.05, 1.01) to (1.010, 1.015, 1.014) with `SEAM_MATCH` (1.56, 0.88, 1.07) on
  the bake's gain (NAIP band mean / Blue Marble October: 4.09, 4.58, 17.9). The log2-luma spread went from 0.54 to
  0.353, against the photo's 0.349, with `DETAIL_STRENGTH` 1.1. 1:1 crops: rounds/E16/crop1to1-seamV.jpg (veg off) and
  crop1to1-seam.jpg (veg on). Look-dev knobs on the lab page: `?fds=` detail strength, `?fg=r,g,b` replaces
  `SEAM_MATCH`. Re-measure if the materials' season or detail changes.
- **Cost, MEASURED** (hero.bench 200 frames, 2560 x 1600, under the lock; rounds E10before/E10after, the same tree
  but for the far field): G-buffer median 5.76 -> 6.58 ms (10,000 ft toward the sun), 7.52 -> 8.32 (3,000 ft away),
  18.82 -> 18.91 (chase). That is +0.8 ms where the far field fills half the screen, +0.1 at the chase camera. Shadow
  passes are unchanged (5.34 / 8.04 / 9.19 -> 5.25 / 8.07 / 9.02).

Not done: the far field casts no shadows (the far shadow map covers the region only; lighting.js would need a second
map); aerial perspective is clamped at the froxels' 120 km (lighting.js), so ground at 300 km keeps the 120 km
transmittance; the tiers end 6-8 degrees out (a flight beyond sees their edge texels stretched); veg/'s trees stop at
the region's canopy data, a straight line from altitude where the autumn crowns end (rounds/E16/seam.jpg; veg owns
that boundary: fading its density with terrain.js's `wA` band would hide it). The far field has no autumn crowns of its
own either: the same view with `?veg=0` shows red-speckled photo against an even green-and-tan far side.

## Atmosphere textures (`createAtmosphere` returns them; helpers in `ATMOS_WGSL`)

| Name | Format, size | Content | Lookup |
|---|---|---|---|
| `atmo.trans` | rgba16float 256x64 | transmittance to the top of the atmosphere | `transLut(t, s, altKm, cosZenith)`, `sunTrans(...)` (with the planet's shadow) |
| `atmo.ms` | rgba16float 32x32 | multiple-scattering factor | `msLut` |
| `atmo.sky` | rgba16float 256x128 | sky radiance per unit illuminance from the camera's altitude, no sun disc | `skyLut(t, linWrapU sampler, dir, altKm)` |
| `atmo.ap` | rgba16float 3D 64x36x48 | rgb in-scatter per unit illuminance, a = mean transmittance, camera to slice; slices distributed as sqrt(distance / 120 km) | `apLut(t, s, uv, distMetres)` -> rgb in-scatter (x E0), a transmittance |
| `atmo.env` | rgba16float 256x128 + mips | equirect environment (sky above, lit ground estimate below), per unit illuminance | `envUv(dir)` |
| `atmo.irr` | rgba16float 32x16 | diffuse irradiance per unit illuminance | `envUv(n)` |

Samplers: `atmo.lin` (clamp), `atmo.linWrapU` (wrap in u, for sky/env). Mie scale (haze) is `F.misc.w`.

## What a volumetric cloud pass should do

- **Inputs**: Frame uniform; `g.depthView` (scene depth, internal resolution); `atmo.trans`, `atmo.sky`, `atmo.ap`
  and samplers, and its own history. The march runs to the cloud shell exit independently of scene depth.
  Only the composite reads depth. Keep the ray, jitter phase and off-centre projection consistent across passes.
- **Resolution and reprojection**: render at half or quarter of `F.res` into its own `rgba16float` target holding
  pre-multiplied in-scattered luminance (pre-exposed, x `ex`) in rgb and transmittance in a. Reproject its own
  history with the camera matrices (`prevViewProj`, `prevCamPos`; clouds have no per-pixel motion in RT3) plus wind.
  Output must be TAA-stable (no per-frame noise left in it).
- **Composite** (step 6): depth-aware upsample to internal resolution, then
  `hdr = hdr * T + L` with a blend state or a full-screen pass over `lighting.hdr`. Apply aerial perspective to the
  cloud itself inside the march (`apLut` at the sample distance), not afterwards.
- **Lighting the cloud**: sun = `E0 * sunTrans(transT, lin, sampleAltKm, sunDir.y)` times its own shadow march;
  ambient from `skyLut` / `atmo.irr`. Keep energy in the same units so exposure and tonemap need no special case.
- **Cloud shadows for the scene**: output a top-down sun-transmittance map: `r16float` or `r8unorm`, world-aligned
  (north up, like `terrain.farShadowT`), covering a square centred on the camera snapped to its texel grid, value =
  transmittance of sunlight through the whole cloud layer along the sun direction *arriving at the ground plane
  y = sea level* (so a lookup is `uv = ((xz - sunDir.xz / sunDir.y * (worldY - seaY)) - origin) / size`). Give the
  lead `{ view, origin: [x0, z0], size: metres }`; `lighting.js` multiplies sun light by it (terrain, trees,
  aircraft) and the atmosphere can use it later for shafts.
- **Sky lighting change under cloud**: also expose a scalar mean cover (0..1) so ambient can be reduced under an
  overcast; optional.
- **API shape**: `createClouds(gpu, frameBuffer, atmo, { depthView, hdrView, width, height })` ->
  `{ update(state), encode(enc, prof), shadow: { view, origin, size }, cover }`, with `encode` running at step 6 and
  a `WGSL = { name: code }` export per module so `validate.mjs` (naga) can check the shaders offline.
- **Budget**: the whole frame must hold 60 fps at 2560x1600 on an Apple laptop GPU; plan on 2.5 ms or less.

The thin procedural cirrus in `CLOUD_WGSL` (`skyWithCloud`, `F.dbg.z`) is a placeholder and goes away when the
volumetric pass lands.

## The bar

The owner's standing instruction for every decision in this renderer: "always think: what is the most ambitious
version? that's what we're doing." Between a hack and the real technique, build the real technique, then make it fast
without removing anything visible (temporal upscaling, culling, GPU-driven draws, caching). The reference is a
photograph or a film plate of the same subject, judged in 1:1 crops, and, once it lands, the photo camera's
progressive path tracer over the same scene data: every module should be able to say how far its real-time frame is
from that ground truth. Ultra is the tier that is judged; `?q=high` exists to hold 60 fps and is derived from ultra,
never the other way round. Licence rule, absolute: own code or public-domain / permissively open data with
provenance. No GPL, no CC-BY-SA, no stock assets.

## Team rules: grounded in the literature, and a lab page per module

1. **Implement from the papers.** Each technique starts from its published source (the paper, the course notes, the
   measured data set), not from memory of how such effects usually look. Cite the source where the code implements
   it (authors, year, title, the equation or section number next to the line that implements it) and list the
   sources in the module's notes.
2. **Say what you approximated.** Wherever the code departs from the reference solution (a fitted lobe instead of
   the integral, a truncated scattering order, a lower resolution, a temporal reuse), a comment states what the
   reference would give and how large the difference is, measured where it can be and marked as inferred where not.
3. **Validate against the path-traced reference.** The lead's reference mode in the photo camera (a progressive path
   tracer over the same scene data) is the ground truth. A module is done when its real-time frame has been
   compared with the reference for the same camera and sun, and the remaining differences are named.
4. **Ship a lab page.** Every module has `web/lab/hero/<dir>/lab.html`: an interactive inspector for its technique,
   with stage-by-stage views of the pipeline (each intermediate buffer or term on its own), sliders for the
   parameters that matter, a way to cut the data open where it is volumetric or layered, and a real-time versus
   reference compare. It is the module's debugging tool and the page the owner judges the work on. It must run on
   its own (no flight page, no wasm core) and load in a few seconds. `clouds/lab.html` is the first; follow its
   conventions for layout and URL state once it lands.

## Reference mode: the path tracer (`pt.js`, `?pt=1`, `S.pt`)

The ground truth of team rule 3. `?pt=1` (or `hero.set({ pt: true })`) replaces the lighting pass with a progressive
path tracer; the picture converges while the camera, the light and the aircraft hold still, and restarts when any of
them changes. `?spp=` samples to accumulate (default 512), `?bounces=` (default 4), `?ptv=` view: 0 everything, 1 the
sun's direct light only, 2 everything but the sun's direct light at the first hit (sky and bounce light), 3 irradiance
(white first hit, grey beyond), 4 irradiance with the first hit traced too. `hero.renderer.ptStats()` gives its state, the sample count and scene sizes. It is built the first time it is asked
for, and a failure to build only turns it off (a warning in the console). Compare the same URL
with and without `pt=1`: the cameras, the air along the view ray, the forward pass and the post chain are identical,
so what differs is surface light transport (shadows, sky occlusion, bounce light, reflections).

What it traces, and what it approximates, is stated at the top of `pt.js` and must be repeated wherever a reference
frame is shown: the first hit is the rasteriser's G-buffer; the aircraft is traced exactly (BVH over its triangles);
trees and buildings in a 4 km box about the aircraft (`?ptR=` half side, m) are traced as triangles: a TLAS over the
tree instances, one BLAS per tree form over its finest mesh (trunk, limbs, every card) with the cards alpha-tested by
the rasteriser's own cut-out, one BVH over the buildings' triangles, each hit shaded by the G-buffer shaders' own
material code (`TREE_MATERIAL_WGSL`, `BLD_MATERIAL_WGSL`: change the look there and the reference follows). The
terrain is two top-down height fields captured from the G-buffer draws: the box itself with the terrain alone (2 m
texels), and 8 m over 16 km with trees and buildings as height, used only outside the box (there a tree is still a
solid column under its crown). Not traced: the crown cores and hulls the rasteriser draws (stand-ins for the cards),
clouds, glass, the propeller disc. `?ptv=4` is the irradiance view with the first hit traced as well: beside `ptv=3`
it shows the traced geometry standing where the rasterised one does. Cost at 1280 x 800, 4 bounces, Apple GPU: about
160 ms a sample (noisy, not under the lock); building the box: about 0.2 to 1 s and 6 to 10 MB, again each time the
aircraft moves an eighth of the half side.
**A module's geometry in the reference: `trace()`.** A module whose objects the tracer must see (veg's trees, world's
buildings, anything that stands up) returns `trace()` from its factory. It is called once when the reference mode is
built and returns:

- `forms`: `[{ positions (Float32Array, xyz per vertex), normals? (xyz per vertex; face normals if absent), uvs? (uv
  per vertex, 0..1), indices (Uint32Array), triAttr? (Float32Array, one per triangle: the module's own code, e.g. bark
  vs card + atlas layer) }]`, each in its own frame; one BLAS is built per form.
- `instances` (Float32Array, 16 per instance: a 3x4 row-major affine map form -> W, then four attributes of the
  module's choosing, e.g. tint and albedo scale) and `instanceForm` (Uint32Array, one per instance); or, for a module
  that streams, `instancesIn(box)` -> `{ instances, instanceForm }` for `box` = `{ x0, z0, x1, z1 }` in W. Instances
  whose origin lies in the traced box (plus `margin` m, default 30) are taken; a TLAS is built over them.
- `data` (Uint32Array, optional): the module's read-only data on the GPU as `modData` (a cut-out atlas, tables).
- `wgsl`: two functions, compiled into the tracer: `fn mod_opaque(attr: f32, uv: vec2f) -> bool` (the any-hit
  test: cut-out cards) and `fn mod_surface(m: ModHit) -> Surf` (the material at a hit: return the same albedo,
  roughness, material id and parameter as your G-buffer shader writes; `ModHit` and `Surf` are declared in `pt.js`:
  form, triangle, attribute, uv, barycentrics, form-frame point and normal, W shading and geometric normals, the
  instance's attributes, W position, V). Leaves: set `mat` to `MAT.foliage` (two-sided, transmission `param`).

When a module traces its objects, its `drawGBuffer` must leave them out of the near field's top-down capture
(`st.terrainOnly` true), as scenery.js does for its trees. Tested: `?ptmod=trees` routes the scenery trees through this
interface instead of the native tree path; irradiance views (`ptv=3`, 100 samples) agree to FLIP 0.029, the noise
floor at that sample count (rounds/P02).

**Measuring the distance to the reference: FLIP.** `tools/flip.py ref.png test.png [map.jpg] [--crop x0,y0,x1,y1]`
(LDR-FLIP, Andersson et al. 2020, implemented here from the paper; numpy + pillow) prints the mean, median, weighted
median and 99th percentile error and writes the error map. Take both frames lossless at the same size, the reference
converged (`?pt=1&spp=256` or more), the same URL otherwise, `wx=off` while clouds are not traced. Each module reports
its FLIP over a crop that holds its subject (and the whole frame) in its notes and on its lab page. First measurement
(rounds/P01, 1280 x 800, chase, 6.6 deg sun, scenery.js trees, generated aircraft, 263 samples): whole frame mean 0.127,
p99 0.434; the largest errors are the water's sun-side reflection, the aircraft's underside and the sunlit tops of crowns
(the rasteriser lights them brighter than the reference).
A module's G-buffer draw feeds the reference automatically (its `draw` is called a second time with a top-down frame
buffer when the fields are recaptured: do not assume a perspective camera in a G-buffer shader, and take the frame
buffer you are given; `st.terrainOnly` is true for the near field, where trees and buildings are traced as triangles:
a module drawing objects that the tracer does not have should still draw them there). Wanted from the owners, in
order: the cloud volume as a traced medium (clouds), glass as a traced dielectric (aircraft), the leaf material
without its baked crown terms (veg: `crownAo` in the albedo and `crownBeam` in the transmission are counted twice in
the reference, where the crown itself shades its leaves).

## Open findings for the module owners (lead, 2026-12-12 night; evidence in the lead's notebook, NOTES.md)

- **clouds**: `wx=scattered` costs ~90 ms a frame at 2560 x 1600 (locked bench, rounds/T02: 110 ms vs 18 ms without);
  the budget is 2.5 ms. Toward the sun the cumulus show dark heart-shaped cores with glowing rims, and the old
  procedural cirrus (`CLOUD_WGSL`) still streaks over them (rounds/U01/sheet-default.jpg). Water reflections should
  see the clouds: offer the world owner the reflected-ray lookup.
- **veg**: crowns lit almost fully and saturated where the reference leaves most of the canopy in crown-to-crown
  shadow at a 6.6 deg sun (rounds/L03-veg/cmp.jpg); ~7 ms over scenery.js's trees. Implement `trace()` (above) and
  measure against `?pt=1`. Not yet registered on the flight page.
- **world**: lookdev-world @91dc366 is not merged: reservoirs draw flat grey, `world/data/ground.json`,
  `world/baked/roofs.bin`, `world/life.js` are missing (404), and on the flight page the solar field and shorelines degrade.
  The texture-array limit is raised on the lead's side (gpu.js). Water: reservoirs mirror the bright horizon as a
  flat white slab with no wave roughness at range and no clouds in the reflection (rounds/H01/after.jpg).
- **aircraft**: `aircraft/data/c172p-ao-d1.bin` is fetched but not in the tree (404 on every load). The aircraft no
  longer draws into the cascades: `drawShadow(pass, 6)` renders its own layer every frame (renderer.js AC_FRAME).

## World interface: nothing may assume the HPN box

The ground is moving to the whole planet on open data with showcase regions (mountains, canyons, islands, a city
bridge). The renderer and every module are written against this contract, not against Westchester:

- **Frame.** W is a local frame about an origin that belongs to the loaded world: `ctx.frame` =
  `{ lat0, lon0, mNorth, mEast, earthR, toW(lat, lon, h), toGeo(x, z) }` (`data/frame.js` `makeFrame`). Do not import
  `LAT0` / `LON0` / `M_EAST` / `M_NORTH`; they are the HPN frame and will go. The affine map is exact at the origin
  and wrong by tens of metres 15 km out, so a world re-origins as the aircraft travels (planned: every ~8 km, to the
  nearest point of a fixed lattice so tiles agree). A module holding W-space buffers gets `rebase(frame, delta)` with
  the W offset to subtract, and may instead keep data per tile in tile-local coordinates plus a per-tile origin
  uniform, which never needs rebasing. Shaders already work camera-relative in float32; keep it that way.
- **No extent.** No constant for the region size, its corners, or its centre. Everything is "what is loaded near
  the camera": ask `groundAt(x, z)` (returns `NaN`-free height everywhere; coarse relief where no fine data is
  loaded), iterate tiles the world hands over, and stream by distance. A fixed-size array sized to the 28 km box is
  a bug.
- **Relief is unbounded.** Elevation ranges from below sea level to 6 km in one view, with cliffs steeper than the
  heightfield sampling: no hard-coded height ranges for fog, shadow depth bounds, cascade near/far, far-shadow
  horizon tiles, canopy shells, or tree lines. Derive bounds from the loaded tiles' min/max.
- **Sea level, latitude and biome vary.** Water is not only inland reservoirs (open ocean, surf, rivers in canyons);
  sun paths, snow line, vegetation species and ground albedo come from data (landcover, climate, latitude), not from
  what looks right for New York in October. Sun and moon come from the page's date and the frame's lat/lon.
- **Curvature and atmosphere.** `curve()` is the parabolic approximation about the camera (drop error d^4 / 8R^3:
  under 1 m to ~200 km); the atmosphere LUTs already assume a sphere of `RG` = 6371 km and need the camera's
  altitude only. Views past ~200 km (high altitude, mountain ranges on the horizon) need true spherical
  placement of far geometry: done for the terrain (`globe.js` `geoRel`, "Far field"); flagged here so nobody bakes
  the parabola in.
- **Data volume.** Per-region bakes stay under ~50 MB each and are streamed; say what a bake weighs.

Where the code still breaks this contract today (to be removed, do not copy): `renderer.js` converts object
positions with the imported HPN constants; `data/world.js` and `data/objects.js` load one fixed region and use the
constants throughout; `terrain.js` clipmaps are camera-centred but their source grids are the fixed region plus one
far relief; `photo.js` / `main.js` carry sun positions precomputed for HPN; the shot presets and `fly-sim.js`
autopilot are written for HPN runway 16.

## G-buffer encodings and the material model (what a geometry module writes)

`GBUF_WGSL` (`terrain.js`) declares `GOut` and `motionOf`; include it and write all four targets.

| Target | Channels |
|---|---|
| RT0 `rgba8unorm-srgb` | rgb base colour (linear in the shader; albedo, or specular colour for metals), a = perceptual roughness (alpha = roughness^2; floor 0.03) |
| RT1 `rgba16float` | xyz world-space shading normal (unit, not encoded), w = material id as a float |
| RT2 `rgba8unorm` | r metallic; g baked occlusion (1 = open; multiplied with GTAO, multi-bounce by albedo); b `param` (per material, below); a dielectric-reflectance cut (0 = the usual 4 %, 1 = none; for matte blacks) |
| RT3 `rg16float` | motion (see conventions above); moving parts must pass their own previous transform |
| depth | reversed-Z; alpha-tested geometry discards, no alpha-to-coverage |

Material ids (`MAT` in `lighting.js`) and what `param` means:

| id | Material | param |
|---|---|---|
| 0 | default: GGX + Lambert, F90 capped by roughness `(1 - r)^2` | unused |
| 1 | foliage: two-sided, transmission toward the sun (yellow-green tinted), not cut by the crown's own leaves | transmission amount 0..1 (write ~0.75 x how much sun reaches this leaf through the crown) |
| 2 | clearcoat: base layer + a smooth dielectric coat (roughness 0.06) | coat strength 0..1 |
| 3 | water: shaded entirely in the lighting pass (analytic waves, Fresnel sky-view reflection, shore march, glitter); write the body colour as albedo | shore factor 0..1 (1 at the edge) |
| 4 | emissive: base colour x luminance | sqrt(luminance / 4000 cd/m^2); all emissives dim with eye adaptation (`F.dbg.w`) |
| 5 | leaf (veg/): a thin two-sided scatterer, the normal toward the eye; RT2 r = the sun's beam share through the tree's own crown (`crownBeam`, not metalness), g = sky share (own crown x the stand about it, veg/stand.js), a = 1 - the sky share reaching the leaf's back through the crown behind it (not the reflectance cut) | thinness 0..1 (light through the blade) |

Units: albedo is physical (grass ~0.08-0.12, asphalt ~0.06-0.10, white paint ~0.8). The NAIP imagery is normalised
to a mean luminance of 0.10. Lights that are sources (lamps, beacons) are not g-buffer: use the photometric sprite
path (`lights.js`, candela in, `setDynamic` for moving ones).

A new material model (anisotropy, sheen, a second specular lobe, subsurface) is the lead's to add in `lighting.js`:
ask with the BRDF and the bits you need; ids 5..15 are free.

## Modules: how a directory registers draws (`renderer.js`, `opts.modules`)

A module is a factory `async (ctx) => module` listed in `createHeroRenderer(canvas, { modules: [...] })` (the lab
page passes them from `main.js`). `ctx` = `{ gpu, frameBuffer, shadowFrames,
GB, atmo, world, objects, model, groundAt, frame, Q }`:
`gpu` (`gpu.js`: device, `shader()`, `tex()`), `frameBuffer` (the Frame uniform, bind at group 0 binding 0),
`shadowFrames[k]` (a Frame-shaped uniform per cascade whose `viewProj` is the cascade's light matrix: bind it instead
of `frameBuffer` in the shadow pipeline and reuse the same vertex shader), `GB` (the four colour formats),
`atmo`, the loaded `world` / `objects` / aircraft `model`, `groundAt(x, z)` (bare-earth height in W), `frame` (the
world frame, see "World interface"), `Q` (URL params).

The flight page registers independent scenery through `opts.sceneryModules`. Each entry has a
`name`, a `prepare({ world, frame, Q })` function and a `create(ctx, prepared)` factory.
Preparation can start a worker as soon as the world loads. If it returns null, the factory
generates the data locally. These factories run alongside the aircraft and each other, so
their context omits `model`. Draw order follows registration order. Keep interdependent
parts such as water and roads together in the world module.

The module returns any of:

- `update(st)`: once per frame before any pass. `st` = `{ cam, eye, sun, vpNJ, planes, fs }`: camera (`cam.eye`,
  basis, fov), sun direction, unjittered view-projection, six frustum planes in world space (`a x + b y + c z + d >= 0`
  inside; see `planesOf`), and the aircraft state `fs` (posW, bodyToW, surfaces, lights...).
- `drawShadow(pass, k, cascade, st)`: into cascade k (`depth32float`, reversed, `depthCompare: "greater"`,
  `unclippedDepth`); `cascade` = `{ centre, r, ... }` (a sphere in W: cull against it), texel size = `2 r / 2048`.
  Choose the caster detail from the texel size, not from k. Alpha-test in the shadow shader if the surface does.
- `drawGBuffer(pass, st, alt)`: into the g-buffer pass (four targets + depth, `depthCompare: "greater"`, write on).
  `alt` undefined: the camera's view, bind `frameBuffer`. `alt` a number: bind `shadowFrames[alt]` instead (a
  top-down orthographic frame for the reference mode's height fields; `st.planes` are then that box's four sides and
  `st.topDown` is true). Skip the aircraft-like things that the path tracer traces as triangles.
- `encodeAfterClouds(enc, st)`: after the clouds are composited into the HDR target, before post: reading the finished
  sky (world/water.js keeps a half-resolution copy of the sky pixels for the next frame's reflections, so the water
  mirrors the volumetric clouds). Drawing here is drawing over the clouds: read, do not draw.
- `drawForward(pass, st)`: into the HDR target after lighting, depth read-only: transparent and emissive-sprite
  work only; output pre-exposed luminance (x `F.sunE.w`) and apply aerial perspective yourself (`apLut`).

Culling is the module's own (per chunk against `st.planes`, per instance in the vertex shader, or GPU-driven); the
renderer does none for it. Every vertex shader applies `curve()` to camera-relative positions and writes motion.
Each JS file exports `WGSL = { name: code }` for `validate.mjs` (naga). Quality tiers: `Q.get("q")` is `"high"` for
the 60 fps tier; anything else is ultra, where nothing visible may be removed. A module that needs a new full-screen
input (a height map for far occlusion, a wetness mask, a cloud shadow map) hands the lead `{ view, origin, size }`
and the lighting pass samples it.

Device limits a module depends on (the lead's `gpu.js` requests them; a module must not assume more than is granted):
`maxTextureArrayLayers` up to 2048 (`world/ground-tiles.js` pages photo, material and detail tiles into arrays of
320-448 layers; at the WebGPU default of 256 the texture is invalid and every frame is black; dbc5a5e requests it, and
the cache shrinks with a console warning on a device that grants fewer). Ask here, by editing this list, before
depending on any other raised limit.

Ownership (branches cut from `lookdev-hero`, merged back by the lead): `aircraft/` (both airplanes, exterior
and cockpit), `veg/` (trees, forest, grass; today `trees.js` and the tree half of
`scenery.js`), `world/` (water body data, terrain materials and displacement, buildings, roads, airport; today
`terrain.js`, the building half of `scenery.js`, `lights.js`, `data/world.js`, `data/objects.js`), `clouds/`. The lead
owns `renderer.js`, `lighting.js`, `post.js`, `dof.js`, `photo.js`, `atmosphere.js`, `shaders/common.js`, `gpu.js`
and this file. Moving the existing files into the owner's directory is the owner's first commit; keep the exported
names so `renderer.js` needs only an import-path change.

## The start: a first picture, then the rest (`opts.late`, `r.finish()`)

A flight page is shown as soon as it can be a true picture: the sky, the land to the horizon, the airport and the aircraft,
from the renderer itself and never a stand-in image. What comes in behind it, a part at a time with frames drawn between:

1. the aircraft's baked occlusion (beside 2) and the clouds' shapes: made on the graphics chip on every visit;
2. the objects (trees, buildings, roads as data), then the surface's other parts (`world/index.js`: water, ground materials,
   buildings, roads; `FIRST` names the two that are not late), then the vegetation. The occlusion is done before these two.

`join()` brings a module in: it is bound to the targets in use, no resize can happen meanwhile, and the cached shadows are
drawn again. The finished frame has the same passes, pipelines and memory as with `?late=0`, which draws nothing until
everything is ready.

A flight from the runway, or from above 900 m, does not wait for any of it. The core flies on its own copy of the ground, the weather and the start, all in before
the first picture; no tree, house or other object is known to it, so nothing a pilot could hit is missing, and the same hands fly
the same flight whenever the rest comes in (`test/flight-page-arriving.test.mjs`: 900 frames of three flights, state for state, and
their replays). A flight that begins low over the land does wait, for the look of it: on an approach bare ground turned to forest
all round the airplane (`waiting` in `flight-page.js`). `window.sim` and `sim:ready` come when all of it is in, so that no check measures a loading page; a page a script
drives (`navigator.webdriver`) waits at its first tick until then.

Because somebody may be flying, what comes in must not hold up a frame. What only needs the processor is made in workers
(`gfx/jobkinds.js`; at most `FIT.workers` at once, `gfx/jobs.js`); what has to happen on the page is cut into pieces of 5 ms, 24 ms
in a pause (`gfx/turns.js`, `slice`); and pipelines compile beside the frames (`gpu.js` `compileBehind`).

The files are asked for together (`web/files.js`) and not each when its reader gets there. What the first picture may cost
is a budget, `web/gfx/load-budget.data.js`, held by `test/load-budget.test.mjs`. A new part goes behind the picture unless a
visitor would see that it is missing in the first second.

## Frame budget (lead owns it; `tools/budget.py`, `hero.budget(n)` in `main.js`)

Measure the moving C172 from the repository root with
`.venv/bin/python gpu_trace.py --pace --output out/hero/flight.json --min-fps 59`.
It flies a ten-second KHPN final in Chrome at 1440×900 after streaming settles, checking actual
renderer frames against `sim.shown()` and checking native resolution on every refresh. Omit `--pace`
to isolate rendering throughput. Use `--width 2560 --height 1600` for the larger reference view.
The GPU samples include pass intervals relative to the first timestamp. Use the span for frame time.
The cloud march and geometry can overlap for most of their duration.

**The budgets are in one file, `web/gfx/frame-budget.data.js`**, by feature, tier and rate (60 and 120), for the GPU, the
main thread and memory; `tools/budget.py`, the game's recorder and the tests all read it. The reasoning, the service level
and burn rates are in [docs/frame-slo.md](../../../docs/frame-slo.md). A pass, drawer or module that is new must be named
there, or `test/frame-budget.test.mjs` fails. A feature over its line owns the overrun. The lines of 2026-12-12 added up to
17.7 ms against a 16.7 ms frame; the ones there now fit, and "core" is divided into sky, water, lighting, lights and post.

- One answer for this Mac (60 or not, 120 or not, what is over): `.venv/bin/python tools/baseline.py` (about four minutes,
  in a Chrome window; `--against <old.json>` compares two builds).
- What each feature allocates, with no GPU: `node --expose-gc tools/webgpu/check.mjs` (needs `npm i webgpu @napi-rs/canvas` in a
  directory named by `GRADSIM_WEBGPU_MODULES`). It fails on a pass or a byte without an owner.
- Give a module's allocations and spans their owner by using the `gpu` it is handed: `renderer.js` `own(feature)`.

Measuring without a quiet machine: `hero.budget(n)` settles a frozen frame (`loop=0`, nothing moves), then renders it n
times with a 40 ms gap, each alone on the GPU, and keeps the MINIMUM of every pass's GPU timestamps. Other clients'
work only ever adds time, and each pass needs only one of its n repeats to land between their bursts, so the sum of
per-pass minima is the frame's own cost. The span (first pass start to last pass end) minimum is its upper bound: when
sum/span is 0.9-1.1 the table adds up; under a client that renders continuously the span still holds others' work
(the script says CONTENDED) and the per-pass sum is the number. Passes that run only in some frames (cached cascades)
are amortised. Module costs are ablations on the same view and tier: cost = sum(full) - sum(without it), with
`?veg=0`, `?world=0`, `?skip=terrain|scenery|aircraft`, `?wx=off` for clouds. The aircraft ablation is meaningless in
the cockpit (it uncovers the world). Run it yourself:

    python3 -m http.server 8000 --directory web &
    nice uv run -q --with playwright python web/lab/hero/tools/budget.py --base http://127.0.0.1:8000 \
        --split --views chase,cockpit,alt3k,clouds --tiers ultra,high --out budget.json

`--split` (`?split=1`) is the per-module mode and the one to use: each drawer (terrain, scenery, aircraft, every
module) gets its own G-buffer pass and its own pass per shadow cascade, each with GPU timestamps (the
`timestamp-query` feature is on in Chrome on Metal without flags), and every cascade is redrawn every frame (the
moving-camera cost). Apple's tiler starts a pass's vertex work early and runs the independent cascades side by side, so
raw pass intervals overlap (their sum ran to 1.6x the frame). A pass is therefore charged how far it moves the frame's
end (`end - max(begin, previous end)`), and the charges are the median over the quietest quarter of the n frames. They
partition the frame's GPU busy time by construction: the script prints sum/busy and flags anything outside 0.9-1.1
(two contended runs did, and their re-runs read 0.99). Without `--split`, the script ablates (`?veg=0` and so on);
under load that resolves only modules above about 3 ms.

Measured at lead d20037b, 2560x1600, every cascade redrawn (ms; the budget of that day in brackets; under load averages of 20-27,
every run adding up to within 0.9-1.1):

| view | tier | frame | veg | terrain | world | aircraft | scenery | clouds | core |
|---|---|---|---|---|---|---|---|---|---|
| chase | ultra | 26.4 (33.3) | **16.3** (7) | 2.9 | 0.7 | 1.0 | 0.0 | - | 5.4 |
| chase | high | 25.5 (16.7) | **15.4** (3.5) | **2.7** (2) | ~1 | 1.1 | 0.1 | - | 5.5 |
| cockpit | ultra | 26.6 | **17.9**: G-buffer 7.5 behind the panel, cascade 1 7.3 | 1.5 | 0.8 | 0.7 | 0.0 | - | 5.7 |
| cockpit | high | 23.4 | **15.2** | 1.5 | 0.7 | 0.6 | 0.0 | - | 5.4 |
| 3,000 ft | ultra | 19.1 | **8.8** | 3.0 | 1.0 | - | 0.1 | - | 6.2 |
| 3,000 ft | high | 16.4 | **6.6** | **2.5** | ~1.6 | 0.9 | 0.2 | - | 5.5 |
| clouds (chase) | ultra | 76.3 | **18.8** | 4.2 | 0.4 | - | 0.0 | **46.5** (5) | 6.4 |
| clouds (chase) | high | 91.1 (contended) | **20.3** | 2.8 | 0.5 | 1.0 | 0.4 | **58.0** (2.5) | 8.1 |

**Before merging into lookdev-hero (every module owner):** `tools/budget.py --check` (it implies `--split`, all views
and tiers; `--fps 120` holds high to the 120 budget). It exits 1 when a module is more than 10 % over its budget AND more than 10 % over its line in
`tools/budget-baseline.json` (known overruns are grandfathered but may not grow), and 2 when a run stayed contended
through three tries (re-run later; don't merge on a 2). The lead refreshes the baseline (`--write-baseline`) after a
module brings an overrun down, so the line ratchets toward the budget. Since 08a54fa veg/ is drawn before the terrain
(G-buffer front to back, `occluder`): terrain's G-buffer at the default tier went 2.23 -> 1.03 ms in chase.

### Shared Hi-Z for occlusion culling (`hiz.js`, `ctx.hiz`)

The flight page starts building Hi-Z when a module first requests `ctx.hiz.view`. The lab always builds it.
After the G-buffer the renderer reduces the frame's depth into a max-distance pyramid (r32float, level 0 = half the
render size, the minimum of reversed-Z per texel: Greene et al. 1993; the sphere test of Hill and Collin 2011). It
costs 0.03 ms of frame (0.32 raw, overlapped). A module's cull for the NEXT frame binds `ctx.hiz.view` (every mip,
`texture_2d<f32>`, textureLoad only) and `ctx.hiz.ubuf` (uniform: the pyramid's own unjittered matrix, eye, near, size),
pastes `HIZ_WGSL(group, tBinding, uBinding)` and calls `hizVisible(centreW, radius)`. That returns false only when the
sphere lies wholly behind what last frame saw. Rebind on `setTargets`: the view changes with the render size. Built
after `drawGBuffer`, so a cull submitted from `drawGBuffer` (veg/'s) reads the previous frame's pyramid with that
frame's matrix. Anything outside last frame's view, at the near plane, or past 20 km is visible. Test (lab, 1280x800,
96 ground spots): spheres 150 m above the ground all visible unless the aircraft covers them; spheres 40 m under the
ground hidden in 72-84 of 96 (the rest straddle the horizon, conservatively visible). For veg/: test each instance's
bounding sphere in the cull, and for the shadow cascades only the camera's frustum applies (the pyramid is the
camera's). For clouds/: `hizT` at a coarse level bounds the scene depth of a march tile.

### Shadow cascades: time-sliced refresh (`renderer.js` planCascades / buildSteps; `?shslice=0` off, `?shdbg=1` per slice)

Cascades 1-3 are cached. Once the view has used 30 % of a cascade's slack (or it is 90 frames old), the renderer
rebuilds it in a back layer, one step a frame, centred where the view's slice will be when the build is done (the
centre's motion per frame times the step count); the last step copies it into place. Steps: terrain + scenery, then
each module's slices. **Module interface:** `m.shadowSlices = n` and `drawShadow(pass, k, cascade, st, slice)`, with
`slice = { i, n }` during a build: draw your i-th share of cascade k's casters (cull against `cascade` as usual). An
absent slice means draw everything (the whole-cascade fallback when the view outruns a build, and cascade 0 every
frame). A module without `shadowSlices` is one step. In world/ only the
city is sliced (4 shares of about equal weight, world/city.js shareOut); the other parts draw in the first. Each step should cost under 1.5 ms.

30 s cockpit flight, default tier, 2560x1600, contended machine (bench 1800 frames). Before: cascade 1 redrawn whole 32
times, median 12.4 ms, max 21.7; frame p99 156 ms. After: no whole redraws, 119 builds; frame p99 66 ms. Chase: whole
cascade-1 redraws (median 3.1 ms, max 10.2) gone; p99 325 -> 158 ms. After 600 flight steps the frames are identical
(mean diff 0.02/255; lead notebook rounds/T07-fly-full-vs-sliced.jpg). veg/'s slices were
not even (cascade 1's six cost 3.4 to 0.5 ms, by form). Its cull now lists every n-th tree of the cascade a slice
(`shadowSlices` 4), impostors included, so the slices are equal shares: the renderer hands the slice to `encodeCull` as
`st.shadowSlice = { k, i, n }` (null when nothing is built), and every cascade carries `far`, how far from the eye it
lights.

## Trees: what a frame does (veg/)

- **Which trees are looked at.** The instances (827,061 with the pools) lie in blocks of 64, the measured trees in Morton
  order; `blocks.js` tests the blocks' boxes on the CPU against the view and the cascades and the cull runs on what is left.
- **Which buckets are drawn.** `live.js` repeats the cull's tests on the same blocks' bounds, and tree by tree where a block could
  light a bucket no other has, and the draws of buckets no tree can reach are left out (`?vegLive=0` draws them all, and so does a phone, which lets the measured trees go). It must
  follow any change to `shaders.js` cull(); test/veg-lod.test.mjs holds the two together.
- **Meshes.** L0 is the grown tree and L1 its first reduction, as before. L2 has every leaf card of L1 as two triangles in
  place of four, on a plainer trunk and limbs (2.4 times fewer triangles, the same cover); it draws from `treeL2` (90 m at
  high, 150 m at ultra) to the impostors. L3 and L4 cast shadows and are never seen: every 3rd and 9th card, enlarged so
  that the crown covers the same share of the sky (stochastic simplification: Cook, Halstead, Planck and Ryu 2007). Tried
  in the picture from 90 m, L3 read as bigger leaves. A cascade draws L1 or L3 where its texel resolves a spray (< 0.15 m),
  L4 to 1.2 m, and an impostor for every crown that is not itself lit through that cascade.
- **Impostors.** The quad is cut to an 8-cornered outline of the views it blends (E. Persson's particle trimming): under
  55 % of the square, checked by `test/veg-lod.test.mjs`. The views are read heaviest first and the later ones only
  where they can still change the answer.
- **Every pixel is shaded once.** Meshes and impostors draw depth first, with the cut-out alone, then colour where the
  depth is equal. Impostors go near to far in 12 bins, and in a cascade from the sun outward, so that what is hidden fails
  the depth test before its texture is read.

## Clouds: what a frame does (clouds/)

- **Shadow maps.** They lie in the field's own frame, which drifts with the wind, so a map stays right as the clouds move
  and the lookup shifts it. Each frame draws one of 64 strips of the pair not in use, and copies what the finished pair
  already holds; only new weather, a new sun, a new shell or a kilometre of travel (the small clouds thin out with distance
  from the eye) draws a texel again. The sun ray skips clear air by the weather map's distance, by the field's, and by
  the tallest cloud of the block of sky it is in (`aboveTops`, a maximum pyramid: Tevs, Ihrke and Seidel 2008).
- **The march** uses the same three distances. `otherCap` (the distance to the nearest cloud a texel does not list) is on.
- **Tiers** (`CLOUD_TIERS`, `clouds.setTier`): medium and low march fewer steps and keep a light look for three lit steps.

`R.setTier(name)` passes the quality step to every module that has `setTier`: `ultra`, `high`, `medium`, `low`. The page's
`setTier` calls it with its render scale (1, 0.8, 0.55); in the lab, `?tier=low&scale=0.55`.

## High-altitude far field: what the SR-71 has now (2026-12-23)

- **Ground beyond the outer tier** (`data/fartravel.js`, `globe.js` `travel`): when the horizon comes within 60 km of the
  outer tier's edge, a worker builds the next 20 x 15 degree box from what the repository already serves
  (`web/world/conus`: Blue Marble at 650 m, ETOPO at 2.4 km posts), writes it to a third texture layer (48 MB, 12 on a phone: fit.js farTravel; only when
  the page starts with the SR-71) 128 rows a frame, and cross-fades over 3 s. After a jump it goes in whole. The colour
  goes from the north-eastern calibration to the continental one between 500 and 1,300 km from the airport.
- **Haze at altitude**: the froxels' far plane is 120 km up to 3 km of altitude and grows by 23.5 km per km above
  (`shaders/common.js` `apReachKm`); past it `airLight` closes the integral to the surface.
- **Geometry**: the clipmap starts at a coarser level with height and gains one when the horizon passes 480 km; the
  aircraft's matrices are relative to the eye in double precision (it shook by centimetres 1,000 km out).
- **Not there**: imagery finer than 500 m (item 1 below, needs hosting), city lights by night outside the region, relief
  finer than 2.4 km outside the region, a cloud layer past the volumetric range (item 3).

## High-altitude far field: the plan for the SR-71's view (lead, 2026-12-12; for the owner's call)

At 85,000 ft (25.9 km) the horizon is 575 km out and the ground fills the lower half of every view. Measured on the
flight page (`?vehicle=sr71`, lead notebook rounds/H03-H07): a pixel of a 1600 px, 70-degree view covers about
30 m at nadir (25 km), 120 m at 100 km and 600 m at 400 km. Today the far field has Blue Marble at 500 m (one texel is
18 pixels at nadir: the soft look in fl850) in two tiers centred on the region, 4 x 3 and 16 x 12 degrees, and a 5 km
continental base past them. At Mach 3.2 (about 1 km/s) the outer tier is left in about 10 minutes. There are no
clouds above the volumetric range. Fixed today: the water stripes (658d07e), the water's haze past 90 km (7a7e804),
the magenta twilight (f8faed9).

1. **Imagery: a streamed geodetic clipmap (Landsat/Sentinel-2 at 30 m, CONUS) replacing Blue Marble wherever there is
   data.** Source: NASA HLS v2.0 (Harmonized Landsat 8/9 + Sentinel-2, 30 m surface reflectance; NASA lists it as
   open, U.S. government work; Copernicus Sentinel data are free with attribution). We make our own cloud-free
   seasonal median composite in `bake/`, about 8 M km^2, with the same de-lighting the region's NAIP gets. The
   alternative, EOX Sentinel-2 cloudless (10 m, ready-made), is CC BY 4.0 only for the 2016 mosaic; 2018 onwards
   is CC BY-NC-SA, which is excluded. So 2016-only if at all. Format: KTX2/BC7 tiles in a quadtree, 1 byte per
   texel. CONUS at 30 m is about 9 GB, plus 120 m and 480 m pyramids (+33 %), so it must be hosted (R2-style; a
   new Cloudflare resource, so Ivar's approval). Streaming at 1 km/s: the 30 m ring (100 km wide) needs about
   0.1 MB/s, trivial. GPU: one more 2D-array page table in `farSurface`, about +0.3 ms at 2560x1600. Work: bake 2-3
   days (compute bound: about 2 TB of HLS granules read from AWS Open Data for one season; or start with the
   flight-plan corridor), streaming and page table 1.5 days (the region's `ground-tiles.js` page table already does
   this for NAIP; it would be generalised to geodetic tiles), lookdev 1 day.
2. **Relief at that scale.** Copernicus GLO-30 or SRTM 1" (30 m; public domain) heights in the same tiles (r16
   float). Normals from them in the fragment shader, and the outer far-shadow map (400 km, 195 m texels) extended to
   follow the aircraft. Sky visibility from the same heights (skyvis.js's horizon method at 4 km texels). At 30 m, 3DEP
   already covers CONUS in the inner tier. +0.2 ms. 1.5 days.
3. **Clouds from above.** The clouds module's volumetric range ends tens of km out. From 85,000 ft the deck is the
   main subject: a far-field cloud layer (the clouds agent's far layer) as a 2.5D slab (coverage, base, top,
   optical depth per 2 km texel) ray-marched in a few steps per pixel beyond the volumetric range. It is lit with the
   same atmosphere and casts shadows on the ground (the outer far-shadow map takes its optical depth). Weather from
   our own synthetic fields. A real day's cloud is possible from GOES-16/18 ABI (NOAA, public domain), 2 km
   cloud-top height and optical depth: a bake, later. GPU target about 1.5 ms at the high tier. Owner: clouds; 3-4
   days.
4. **Atmosphere at 26 km.** Already physical (the camera's altitude is in the LUTs; the transmittance-LUT AP past
   90 km and the per-channel spectral fit hold at any height). The sky's limb and the stars (sky-almanac) by night
   are separate. 0.5 day of lookdev with references (U-2 and SR-71 photographs of known date and place, for
   comparison only, not shipped).

Total: about 9-11 agent-days, of which hosting (1) needs approval. Without hosting, a corridor bake (a 200 km-wide
strip along a fixed SR-71 route, about 1 GB in git-lfs or the static assets' limits) is the fallback.

## The sky page: an eye that stands still (`web/observer-page.js`)

`createHeroRenderer(canvas, { aircraft: null, observer: { hide: { lat, lon } }, page, … })` draws a place with nothing flying: no airframe
is built, and the vehicle given to `draw` is null. What is different from a flight:

- **The Earth's curve holds the light's bending.** `EARTH_R` (`data/frame.js`) is R / (1 - k) with k = 0.13 (Young 2006), read from
  `globalThis.gradsimRefraction` when the shaders are written, so the sea horizon and a far tower's foot stand where they are seen.
- **A city** (`world/city.js`, from the manifest's `skyline`): 560,000 outlines round New York, each drawn once it is taller than 1.2 pixels.
  A 1 km cell's parts are stored tallest first, so a cell shows the start of its list; the meshes are made as the view asks for them (6 ms a
  frame) and the longest unseen go at `FIT.city` MB. They wear the buildings' own shader (`buildings-wgsl.js`, style `NEW_YORK`).
- **The Moon** (`stars.js`; flights have it too): Clementine's map turned by the IAU's orientation, flattened by refraction, its light from
  Krisciunas and Schaefer. Checked in the drawn picture at 1.5 degrees of field: the centre within 2 pixels (0.004 degrees) of the ephemeris.
- **What can't be seen from where the eye stands is not kept**: street furniture past its draw distance (`world/roads.js` `kept`), an
  airport's paint maps at a runway's detail when it is more than 5 km off (`renderer.js` `airportDetail`). New York: about 1.5 GB on a
  computer, 0.8 to 0.9 GB with a phone's sizes.

Not drawn yet: places with no region of their own (`place=conus`), and an eclipsed Sun.

## Capturing frames (rule for every visual agent)

Stills do not wait for the shared Chrome lock. Capture in your own headless Chrome: one browser at a time per agent,
short bursts, closed when the burst is done, nothing left running in the background. Never use or stop the shared
Chrome. Only frame-time measurements and ship gates take the lock (`lock.sh`, 20 s retry); timing numbers taken in this
phase are understood to be noisy and are re-taken later on a quiet machine, so mark them as such.

## Running

The render core is `renderer.js` (`createHeroRenderer`; the interface is written at its top). Two pages use it: this
lab page (`main.js`: URL parameters, cameras, `window.hero`) and the flight page (`flight-page.js`). Night: `renderer.js` `NIGHT`; `?el=-30&moon=140,40,1` on this page.

Serve `web/` (`python3 -m http.server 18417 --directory web`), open `/lab/hero/index.html`. `?cam=chase|cockpit`,
`?fly=1` to fly (flight page key bindings; C camera, P pause, H HUD, Q approach autopilot, R reset), `?loop=0` for
captures through `window.hero` (`capture`, `bench`, `stepCapture`, `autofly`, `pacing`).

Photo mode (`photo.js`, its head has the camera state and the keys): `V` or `?photo=1`; `?shot=approach|cockpit|
reservoir|above` (placement, time and camera; `reservoir` and `above` are kinematic photo poses, not flown);
`?pc=<state>` a framed camera, `?pp=<pose>` a moved pose, `?mm= &fn= &focus= &dof= &hex= &pev=` single fields.
`hero.photo`: `get()`, `set(o)`, `shot(name)`, `pose(o)`, `encode()`, `query()`, `url()`, `focusAt(u, v)`, `save()`.
