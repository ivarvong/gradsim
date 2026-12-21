// WebGL draws the same pilot-visible parts as the WebGPU C172. Pack the
// geometry once in the startup worker, retaining the model's animation tree
// (including exterior parents of door trim) separately from its vertex data.
import { VERT_BYTES, packVertices } from "../lab/hero/aircraft/geom/pack.js";
import { buildData } from "../lab/hero/aircraft/c172/build.js";

export const SURFACE = { solid: 0, art: 1, display: 2, glass: 3, window: 4, lamp: 5, exterior: 6 };
// Material microstructure is independent of the drawing mode and pose.
export const FINISH = { wrinkle: 1, pebble: 2, vinyl: 3, fabric: 4, brushed: 5, grip: 6 };
export const MAX_MATERIALS = 256;
export const MAX_POSES = 128;

export function buildCockpitBatches(detail = 1) {
  return packCockpit(buildData({ detail, only: "^(panel|controls|cabin|fuselage|prop)$" }));
}

export function packCockpit(data) {
  // The windshield seal and the cowl are part of the fuselage, and
  // must meet the interior trim on the very same mould line.
  const shell = new Set(["fuselage", "doorL", "doorR", "baggageDoor", "spinner"]);
  const visible = data.parts.filter(p => p.group === "interior" ? p.name !== "pilot" : shell.has(p.name));
  const parts = data.parts.filter(p => p.anim).map(({ name, anim }) => ({ name, anim }));
  if (parts.length >= MAX_POSES) throw new Error("C172 cockpit pose buffer too small");
  const poses = new Map(parts.map((p, i) => [p.name, i + 1]));
  const materials = new Float32Array(MAX_MATERIALS * 8);
  if (data.materials.length > MAX_MATERIALS) throw new Error("C172 material buffer too small");
  data.materials.forEach((m, i) => {
    materials.set([...m.baseColor, m.metallic, m.roughness, m.emissive ?? 0, FINISH[m.grain] ?? 0, m.f0cut ?? 0], 8 * i);
  });
  const vertices = new Uint8Array(VERT_BYTES * visible.reduce((n, p) => n + p.positions.length / 3, 0));
  const indices = new Uint32Array(visible.reduce((n, p) => n + p.indices.length, 0));
  const opaque = visible.reduce((n, p) => n + (p.transparent ? 0 : p.indices.length), 0);
  let base = 0, solid = 0, glass = opaque;
  for (const p of visible) {
    const pose = poses.get(p.name) ?? 0;
    const count = p.positions.length / 3;
    // Visibility already includes local contact in WebGL. Repurpose
    // the chart and obstruction bytes for transform and shading mode.
    const packed = new Uint8Array(packVertices(p.positions, p.normals, p.uvs, p.ids));
    for (let k = 28; k < packed.length; k += VERT_BYTES) {
      const m = data.materials[packed[k]];
      packed[k + 2] = pose;
      packed[k + 3] = p.group !== "interior" ? SURFACE.exterior
        : p.transparent ? (p.name === "instrumentGlass" ? SURFACE.glass : SURFACE.window)
        : m.kind === "art" ? (m.emissive ? SURFACE.display : SURFACE.art)
        : m.kind === "emissive" ? SURFACE.lamp : SURFACE.solid;
    }
    vertices.set(packed, base * VERT_BYTES);
    let at = p.transparent ? glass : solid;
    for (let i = 0; i < p.indices.length; i++) indices[at++] = base + p.indices[i];
    if (p.transparent) glass = at; else solid = at;
    base += count;
  }
  return { vertices, indices, opaque, materials, parts, hasArt: data.hasArt, meta: {} };
}
