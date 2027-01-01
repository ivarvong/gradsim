// The ground as the terrain draws it this frame, for the passes that stand things on it (grass, trees).
//
// terrain.js draws a clipmap: 2 m cells about the eye, 32 m cells 2-4 km out. A tree or a blade rooted on the
// full-resolution height (groundAt) floats over a coarse cell that bridges a hollow, or is buried under one that cuts
// across a ravine. terrain.js's HEIGHT_WGSL `drawnGroundH(xz, withShell)` gives the height of the triangle drawn over
// xz, from the same vertices; these helpers bind the terrain's height textures (terrain.heightEntries) into a veg pass.
// withShell is 0 here: with the vegetation module on the terrain does not draw the lidar canopy shell (SHELL_DRAWN 0).
import { TERRAIN_UNIFORM_WGSL, HEIGHT_WGSL } from "../terrain.js";

/** WGSL: the terrain's uniform, height textures in group g (bindings 0..5) and HEIGHT_WGSL (drawnGroundH, bareH). */
export const groundWGSL = (g) => TERRAIN_UNIFORM_WGSL + /* wgsl */`
fn shellClear(xz: vec2f) -> f32 { return 1.0; }
@group(${g}) @binding(0) var<uniform> T: Terrain;
@group(${g}) @binding(1) var regionT: texture_2d<f32>;
@group(${g}) @binding(2) var fineT: texture_2d<f32>;
@group(${g}) @binding(3) var farT: texture_2d_array<f32>;
@group(${g}) @binding(4) var canopyT: texture_2d<f32>;
@group(${g}) @binding(5) var linC: sampler;
` + HEIGHT_WGSL;

/** The bind group layout and group for groundWGSL, visible to the given stages. */
export function groundGroup(device, terrain, visibility = GPUShaderStage.COMPUTE) {
  const layout = device.createBindGroupLayout({ label: "veg ground", entries: [
    { binding: 0, visibility, buffer: {} }, { binding: 1, visibility, texture: { sampleType: "unfilterable-float" } },
    { binding: 2, visibility, texture: {} }, { binding: 3, visibility, texture: { viewDimension: "2d-array" } },
    { binding: 4, visibility, texture: {} }, { binding: 5, visibility, sampler: {} }] });
  const bind = () => device.createBindGroup({ label: "veg ground", layout, entries: terrain.heightEntries }), out = { layout, group: bind() };
  terrain.onRegion?.(() => { out.group = bind(); });
  return out;
}
