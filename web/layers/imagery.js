// Imagery layer: USDA NAIP orthophotos as the ground's albedo (bake/imagery.py, gfx/imagery.js). It has no pass of
// its own: the terrain pass reads the resident tiles. Here: streaming (which tiles, uploads per frame) and the
// switch. Off, or before any tile has arrived, the terrain falls back to its procedural materials.
import { createImagery, imageryMemory, IMAGERY_ALBEDO } from "../gfx/imagery.js";

export function imageryLayer({ gl, caps, frame, tile, manifest, base, anchorHeight, tier, shared = null }) {
  const entry = manifest.imagery ?? null;
  const sources = manifest.sources?.imagery?.vintage ?? [];
  const vintage = sources.map((v) => `${v.state} ${v.year}`).join(", ");
  let stream = null, layersFor = null;
  const make = (t) => {
    if (!entry || layersFor === t.imagery.layers) return;
    // A new cache size (a tier change) starts a new cache; the old one's textures are freed. With the shared photo
    // array (render.js) the plan's budget changes and the array stays.
    if (stream && shared) { layersFor = t.imagery.layers; return; }
    if (stream) for (const tex of [stream.array, stream.pages, stream.finest]) gl.deleteTexture(tex);
    stream = createImagery(gl, caps, base, entry, t.imagery.layers, undefined, shared?.());
    layersFor = t.imagery.layers;
  };
  make(tier());
  const scale = entry ? IMAGERY_ALBEDO / (manifest.imagery.mean_linear_luminance ?? 0.13) : 1;
  const metresU = (tile.lon(tile.cols - 1) - tile.west) * 111320 * Math.cos((tile.south + tile.lat(tile.rows - 1)) / 2 * Math.PI / 180);
  const metresV = (tile.lat(tile.rows - 1) - tile.south) * 110950;
  const eye = { u: 0, v: 0, metresU, metresV, agl: 0, fwdU: 0, fwdV: 1 };
  const layer = {
    id: "imagery", label: "Aerial imagery",
    source: entry ? `USDA NAIP orthophotos (${vintage}), summer, leaf-on: the season shown on the ground is a model of the date` : "not baked",
    get stream() { return stream; }, scale,
    prepare(f, uploads) {
      if (!stream) return;
      const t = f.tier; make(t);
      const north = -f.eye[2], east = f.eye[0];
      const [lat, lon] = frame.toGeodetic(north, east);
      eye.u = (lon - tile.west) / (tile.lon(tile.cols - 1) - tile.west); eye.v = (lat - tile.south) / (tile.lat(tile.rows - 1) - tile.south);
      const h = anchorHeight + f.eye[1] + (north * north + east * east) / (2 * 6371000);
      eye.agl = Math.max(2, h - tile.ground(lat, lon).height);
      const fl = Math.hypot(f.fwd[0], f.fwd[2]) || 1;
      eye.fwdU = f.fwd[0] / fl; eye.fwdV = -f.fwd[2] / fl;
      eye.halfFov = Math.atan(Math.max(Math.abs(f.tan[0]), Math.abs(f.tan[1])));
      stream.update(eye, f.pixel, t.imagery.bias, uploads ?? t.imagery.perFrame);
    },
    draw() {},
    settled: () => !stream || stream.settled(),
    inspect: () => (stream ? { ...stream.inspect(), scale, memory: imageryMemory(layersFor) } : { ready: false }),
  };
  return layer;
}
