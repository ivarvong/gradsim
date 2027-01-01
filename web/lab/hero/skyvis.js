// Large-scale sky visibility and one bounce from the terrain and canopy height field (lead: light and lens).
//
// What it computes, per texel of a top-down map over the loaded region (the far shadow's footprint, terrain.farMap):
//   r: V0, the cosine-weighted visibility of the sky for an up-facing receiver on the bare ground (+1.5 m)
//   g: V1, the same for a receiver on the canopy surface (bare ground + the lidar canopy height)
//   b: the sunlit fraction of the surfaces that occlude the sky (the far shadow at the horizon-defining samples,
//      weighted by the solid angle each occludes)
//   a: the bare ground's height (m in W) at the texel, so the lighting pass can place a pixel between the two receivers.
// From horizon angles h(phi) in 16 azimuths (marched outward from 12 m, so it is disjoint from the screen-space GTAO's
// near radius), V = (1 / 2 pi) Integral cos^2 h dphi: the cosine-weighted unoccluded fraction of the hemisphere above a
// horizontal receiver whose horizon is h (Timonen 2013, "Line-Sweep Ambient Obscurance", eq. 3 with a constant
// falloff; the same integral as Jimenez et al. 2016, "Practical Real-Time Strategies for Accurate Indirect Occlusion"
// (GTAO), eq. 10, for n = up).
//
// APPROXIMATIONS, named: the visibility is that of a horizontal receiver (tilted normals take it unchanged, where the
// reference would integrate over their own hemisphere); the height field is the terrain plus the lidar canopy grid (15 m
// cells, top height where cover passes ~half), so single trees and buildings are not in it; two receiver heights with linear
// interpolation between them. The bounce (lighting.js) treats every occluder as a vertical Lambertian wall of albedo
// 0.15 lit by the sun at its elevation (when the far shadow says it is lit) and by half the sky; the reference mode
// (pt.js) gives the true multi-bounce value to compare against.
import { FRAME_WGSL } from "./shaders/common.js";
import { fullscreenPipeline, tex } from "./gpu.js";
import { FIT } from "./fit.js";
import { TERRAIN_UNIFORM_WGSL, HEIGHT_WGSL, drawMapStrip } from "./terrain.js";

export const SKYVIS_N = FIT.skyVisibility;
const AZ = 16, STEPS = 40;

const SKYVIS_FS = FRAME_WGSL + TERRAIN_UNIFORM_WGSL + /* wgsl */`
fn shellClear(xz: vec2f) -> f32 { return 1.0; }
@group(0) @binding(0) var<uniform> T: Terrain;
@group(0) @binding(1) var regionT: texture_2d<f32>;
@group(0) @binding(2) var fineT: texture_2d<f32>;
@group(0) @binding(3) var farT: texture_2d_array<f32>;
@group(0) @binding(4) var canopyT: texture_2d<f32>;
@group(0) @binding(5) var linC: sampler;
@group(0) @binding(6) var farShadowT: texture_2d<f32>;
` + HEIGHT_WGSL + /* wgsl */`
/** Canopy top (m above the ground) from the lidar canopy grid everywhere in the region, including the box where the
 *  trees are instances and the terrain's shell is zero: they hide the sky all the same. */
fn canopyAll(xz: vec2f) -> f32 {
  let uv = ((xz - T.canopy.xy) * T.canopy.zw + 0.5) / T.sizes2.yz;
  let c = textureSampleLevel(canopyT, linC, uv, 0.0);
  return c.r * 63.0 * smoothstep(0.25, 0.7, c.g) * smoothstep(0.0, 400.0, insideBox(xz, T.bounds));
}
// A horizon ray near the region edge can enter the far field. Always
// use its finest mip here. The clipmap mip would depend on the initial
// camera position and make the baked horizon change on a different start.
fn groundH(xz: vec2f) -> f32 { return bareHeightAtSpacing(xz, 0.0); }
fn occH(xz: vec2f) -> f32 { return groundH(xz) + canopyAll(xz); }
@fragment fn fs(i: FsOut) -> @location(0) vec4f {
  let xz = mix(T.bounds.xy, T.bounds.zw, i.uv);
  let g = groundH(xz);
  let y0 = g + 1.5; let y1 = occH(xz) + 0.5;
  var v0 = 0.0; var v1 = 0.0; var litW = 0.0; var occW = 0.0;
  for (var a = 0; a < ${AZ}; a++) {
    let phi = (f32(a) + 0.5) * 6.2831853 / ${AZ}.0;
    let d = vec2f(cos(phi), sin(phi));
    var s0 = 0.0; var s1 = 0.0; var lit = 1.0;   // tan of the horizon for each receiver; the far shadow there
    var t = 12.0;
    for (var k = 0; k < ${STEPS}; k++) {
      let p = xz + d * t;
      let h = occH(p);
      let q0 = (h - y0) / t;
      if (q0 > s0) {
        s0 = q0;
        let uv = (p - T.bounds.xy) / (T.bounds.zw - T.bounds.xy);
        lit = textureSampleLevel(farShadowT, linC, uv, 0.0).r;
      }
      s1 = max(s1, (h - y1) / t);
      t += max(8.0, t * 0.12);
    }
    // cos^2 h = 1 / (1 + tan^2 h)
    let c0 = 1.0 / (1.0 + s0 * s0); let c1 = 1.0 / (1.0 + s1 * s1);
    v0 += c0; v1 += c1;
    occW += 1.0 - c0; litW += (1.0 - c0) * lit;
  }
  return vec4f(v0 / ${AZ}.0, v1 / ${AZ}.0, select(1.0, litW / occW, occW > 1e-4), g);
}`;

export const WGSL = { skyvis: SKYVIS_FS };

/** The lighting pass samples it at uv = (xz - x0z0) * inv with terrain.farMap. Built in tiles, 4 a frame, once. */
export async function createSkyVis(gpu, terrain, { bounce = true, prof } = {}) {
  const { device } = gpu;
  const t = tex(gpu, "sky visibility", "rgba16float", SKYVIS_N, SKYVIS_N, "rsoc");
  const view = t.createView();
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { viewDimension: "2d-array" } },
    { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    { binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
  const pipe = await fullscreenPipeline(gpu, "sky visibility", SKYVIS_FS, ["rgba16float"], { layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }) });
  const bind = () => device.createBindGroup({ layout, entries: [...terrain.heightEntries, { binding: 6, resource: terrain.farShadowT.createView() }] });
  let group = bind(), tile = 0, key = null, built = false, strip = 4;
  terrain.onRegion?.((was, slide) => { group = bind(); slide(t, was, terrain.farMap); tile = 0; strip = 1; });      // (worked out again over what it was)
  return {
    view,
    done: () => built,
    update(sunKey) {
      // Only the blue channel (sunlit fraction) depends on the sun.
      // When bounce is off the shader reads only R, G and A, which
      // depend solely on the region's fixed height and canopy fields.
      if (bounce && sunKey !== key) { key = sunKey; tile = 0; }
      if (tile === 64 || !terrain.farShadowDone()) return;
      tile = drawMapStrip(device, view, pipe, group, SKYVIS_N, tile, strip, !built && tile === 0, prof?.writes("sky-visibility"));
      if (tile === 64) { built = true; strip = 4; }
    },
  };
}
