# Render buffers: depth, occlusion, and ground truth for capture

The scene is forward-shaded into a multisampled target, so nothing could read the frame's depth. Since 6 December 2026
the pipeline resolves that depth to a texture after every frame (`web/gfx/pipeline.js`). Three things use it:

1. Screen-space ambient occlusion and contact shadows (`web/gfx/occlusion.js`), read by the next frame's surfaces.
2. Any pass that wants last frame's depth or occlusion at a scene point (the interface below).
3. Dataset capture: linear depth, world normals and a class id per pixel.

Everything here is on the **high** tier only. The low and medium tiers have no depth texture and no occlusion unless a
debug view or a capture asks for the depth (see "Cost").

## What a pass can read

All of it comes with `COMMON_GLSL` (`web/gfx/shading.js`); `render.js` binds the textures once a frame.

| Name | What it is |
|---|---|
| `uniform sampler2D u_occlusion` | Unit 17. Last frame, half the scene's resolution, RGBA8: r ambient visibility, g contact visibility, b and a the pixel's view depth (16-bit log; `occlDepth()` gives metres). A 1 x 1 white texture when there is none. |
| `uniform sampler2D u_sceneDepth` | Unit 18. Last frame's depth buffer at the scene's resolution (`DEPTH_COMPONENT24`, nearest). A 1 x 1 texture of 1.0 when there is none. |
| `mat4 prevViewProj` (frame block) | Scene point to last frame's clip space. |
| `vec4 occl` (frame block) | x: 1 when `u_occlusion` holds a frame. y: the light the contact term is for (0 none, 1 Sun, 2 Moon). z, w: 1 / the scene target's width and height. |
| `vec4 depthInfo` (frame block) | x, y: last frame's near and far planes (m). w: 1 when `u_sceneDepth` holds a frame. |
| `vec4 depthFront` (frame block) | Near and far planes (m) of what last frame drew in the front depth range (below); 0 when nothing was. |
| `vec2 sceneOcclusion(vec3 p)` | (ambient, contact) visibility at scene point `p`; (1, 1) when unknown. Fragment stage only. |
| `vec2 occlusionAt(vec2 uv, float z, float tol)` | The same at a screen uv of last frame, for a surface at view depth `z` (m), depths agreeing within `tol` (m). |
| `vec2 contactVis(vec2 occ)` | The contact term as (Sun, Moon) visibility, to multiply a pass's own shadow pair by. |
| `float multiBounce(float v, float albedo)` | Ambient visibility with the cavity's own bounce put back (Jimenez et al. 2016, eq. 10). |
| `float sceneDepth(vec2 uv)` | Last frame's view depth (m along the view axis) at uv; 1e9 where nothing was drawn. Check `depthInfo.w` first. |
| `vec3 prevUv(vec3 p)` | Where scene point `p` was on last frame's screen (uv), and its view depth then; z <= 0 means behind that eye. |

`irradiance()` already applies the occlusion: ambient visibility on the sky's and the ground's light, contact visibility
on the casting light's beam. A pass that lights through `irradiance()` needs no change. A pass with its own lighting
calls `sceneOcclusion()` itself, as the two airframes do (`layers/aircraft.js`, `aircraft/sr71.js`).

Two defines, placed before `COMMON_GLSL`:

- `#define OCCLUSION_LOCKED 1`: read at the fragment's own pixel, without reprojection. For what moves with the eye
  (the airframe, the cockpit): its scene position changes every frame while its place on screen does not.
- `#define OCCLUSION_OFF 1`: `irradiance()` leaves the occlusion out. For a pass with its own, and the way out for a
  program at the sampler limit.

### Limits a reader should know

- **One frame late.** A surface that was hidden or off screen last frame gets (1, 1). So does every surface on the first
  frame after a cut (`renderer.jumped()`, a change of scene frame).
- **Only last frame's depth.** A pass that wants this frame's depth (a soft particle against the ground) has last
  frame's; reproject with `prevUv()`.
- **The depth holds whatever wrote depth**: trees and water included. A translucent pass should not treat its own
  depth from last frame as an occluder.

### Samplers

A WebGL 2 fragment shader is sure of 16 texture units (`MAX_TEXTURE_IMAGE_UNITS`; phones have exactly 16), and a
program over that does not link. The page's own limit is **12 a program** (`gfx/gl.js SAMPLER_LIMIT`), which leaves four
spare.

| Where | Samplers |
|---|---|
| Shared GLSL (`COMMON_GLSL`), in every program that lights a surface | `u_ground`, `u_detail`, `u_sky`, `u_objShadow`, `u_cityHeight`, `u_cloudShadow`, `u_occlusion`; and `u_trans`, `u_sceneDepth` where a pass calls for them |
| The ground (`GROUND_GLSL` with the photo) | + `u_imgArray`, `u_imgPages` |
| Airport pavement, the fullest program: 12 | + `u_micro`, `u_paveField`, `u_paint` |
| Fine terrain (two programs): 12 | + `u_height`, `u_fine`, `u_fineW` |

A driver drops a sampler the program does not reach, so a pass that never calls `irradiance()` or `terrainShadow()`
carries few of the shared ones.

Three textures were merged on 6 December to get from 16 to 12:

- `u_ground`: an RGBA8 array on the region's grid. Layer 0 the terrain's shadow (r Sun, g Moon; read at level 0), layer
  1 the terrain's normal (rg) and water mask (b), layer 2 the land cover's composition. It replaces `u_shadow`,
  `u_terrainNormal` and `u_cover`.
- `u_sky`: the aerial-perspective table in rows 0 to 31, the sky-view table from row 34 with a wrap column each side
  (`gfx/shading.js SKY_ATLAS`). It replaces `u_aerial` and `u_skyView`. Read it through `skyLookup()` and `aerialRel()`.
- The photo's finest resident level per cell lives in the top 4 bits of the finest page table's texels
  (`gfx/imagery.js FINEST_SHIFT`), read with `imgFinest(uv)`. It replaces `u_imgFinest`.

Before adding a sampler:

1. If it is on the region's grid, RGBA8, add a layer to `u_ground`. If it is a small table written every frame, give
   it rows of `u_sky`.
2. If it is a pass's own texture, count the pass first: `sim.debug("pipeline", "samplers")` returns the limit, the
   fullest program's samplers and every program over the limit.
3. A sampler added to `COMMON_GLSL` where `irradiance()` or `terrainShadow()` reaches it lands in every program above,
   and takes the pavement and fine-terrain programs to 13.

The gate fails a program over the limit (`budget_check.py`, the `samplers` count of each view and tier), and
`test/samplers.test.mjs` fails when the shared GLSL declares more than it does today.

### The front depth range

Two things are drawn with their own projection, their depth squeezed into window depth 0 to 0.0005
(`AIRCRAFT_DEPTH_RANGE`) so they lie in front of the world:

- the cockpit and the airframe seen from it (near 5 cm, far 40 m for the Cessna and 80 m for the SR-71: `cockpitVP`);
- the airframe from outside when the world's near plane has moved out (the eye more than 1.5 km above the ground:
  `render.js withAircraftDepth`), with the 1 m near plane.

`depthFront` carries that projection's planes, and every decode of the depth uses them below 0.0005. An airframe module
reports its cockpit planes through `frontPlanes(f)`.

## How the occlusion is computed

After the scene, at half the scene's resolution (`TIERS.high.ao`): linear depth from one fixed texel of each 2 x 2
footprint; horizon-based ambient occlusion with the cosine-weighted slice integral (Jimenez, Wu, Pesce and Jarabo 2016;
sampling as in XeGTAO, Strugar 2021), 3 slices of 4 steps a side; a 10-step march towards the casting light for contact
shadows; a 3 x 3 depth-aware filter; then accumulation over frames, the history reprojected through depth, rejected
where depths disagree and clamped to the new frame's neighbourhood. Constants and their reasons are in `AO` and the
comments of `gfx/occlusion.js`.

The reach is 110 scene pixels at the surface's distance, between 0.3 and 60 m (less than 0.3 m nearer than 1.2 m, for
the cockpit). The contact march reaches 6 % of the view depth, between 0.12 and 6 m.

## Debug views

```js
sim.debug("pipeline", { view: "ao" })       // or "contact", "depth", "normal"; null to stop
sim.debug("pipeline", { ao: false })        // occlusion off whatever the tier; true turns it back on
sim.debug("pipeline", "samplers")
```

A view is drawn over the canvas from the next frame on. Asking for one keeps a depth texture on a tier without
occlusion.

## Ground truth for capture

```js
sim.debug("pipeline", "buffers")            // first call: null or no class ids yet; draw a frame, call again
sim.debug("pipeline", { classes: false })   // stop drawing class ids
```

The second call returns, for the last frame drawn, at the scene's resolution, rows from the bottom:

| Field | Type | Meaning |
|---|---|---|
| `width`, `height` | numbers | The scene target's size. |
| `depth` | `Float32Array(w * h)` | Metres along the view axis (not along the ray). `Infinity` where nothing wrote depth (the sky). |
| `normal` | `Float32Array(w * h * 3)` | Unit normal facing the eye, scene axes (x east, y up, z south); 0 where nothing wrote depth. From depth differences, so it is the geometric normal: no normal maps, and wrong by up to a pixel at silhouettes. |
| `classId` | `Uint8Array(w * h)` | Index into `classes`. |
| `classes` | array of names | `"none"` (0), then the scene layers' ids in draw order, then `"aircraft"`, `"trees"`, `"far"`. |
| `tan` | `[l, r, b, t]` | The view's tangents: a pixel's view ray is `(mix(l, r, u), mix(b, t, v), 1)` in (right, up, forward). |
| `near`, `far` | numbers | The world's depth planes (m). |
| `camera` | `{ eye, right, up, fwd }` | The eye and its axes in scene axes. |

A pixel's scene position is `eye + depth * (x * right + y * up + fwd)` with `x = mix(l, r, u)`, `y = mix(b, t, v)`.

A class is **whichever draw last changed the pixel's depth**. Consequences:

- Runway paint, roads and other decals drawn at the ground's depth are `"terrain"`.
- `"objects"` is the buildings and the forest's canopy shell; `"trees"` the measured trees; `"far"` the continental
  base beyond the far plane; `"aircraft"` the airframe and the cockpit.
- What does not write depth has no class: the sky, lights, clouds, the propeller disc.
- With MSAA the depth resolve takes one sample a pixel, so an edge pixel belongs wholly to one class.

While class ids are on, every frame resolves the depth after each layer and draws two full-screen passes for it
(about 30 extra passes). It is for capture, not for flying. During such a frame `u_sceneDepth` holds this frame's
depth so far instead of last frame's. The picture is unchanged (checked: the canvas is byte-identical with ids on and off).

`buffers()` needs `EXT_color_buffer_float`. On the 8-bit path (`?ldr=1`, or a device without float targets) there is
no occlusion and no capture; the page draws as before.

## Cost (MEASURED 6 December 2026, Apple GPU, high tier)

| | |
|---|---|
| GPU memory | 4 bytes a scene pixel (depth) + 14 bytes an occlusion pixel: 7,680,000 bytes at 1280 x 800 |
| Draw calls | +3 a frame |
| Frame time at 2960 x 1746, chase view | 11.1 ms with, 11.7 ms without (frame forced to finish; the difference is inside the noise) |
| Frame time at 2960 x 1746, cockpit view | 16.2 ms with, 13.4 ms without |
| GPU timer query, chase / cockpit | 21.7 against 19.7 ms; 27.7 against 24.4 ms |

The medium tier has none. With the setting tried for it (2 slices of 3 steps, 6 contact steps) both gate views passed
the tier's memory limit in `budgets.json` by 1.3 to 1.9 MB, and the GPU timer query read 14.0 ms against 7.0 ms in the
chase view while the forced-finish time stayed at 6.5 ms. That disagreement is not explained, and the frame time on a
phone is not measured. The governor's ladder already sheds `ao` with the object shadows, for when a tier has it.
