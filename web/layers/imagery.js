// Imagery layer: USDA NAIP orthophotos as the ground's albedo. It has no pass of its own: the terrain pass reads the
// resident tiles. Here: which pyramid, streaming (which tiles, uploads per frame) and the switch. Off, or before any
// tile has arrived, the terrain falls back to its procedural materials.
//
// Two pyramids (gfx/imagery.js):
//   - the 0.6 m KTX2 pyramid of bake/ground.py (gfx/ground.js), where the manifest names one ("ground") and it can be
//     reached: its base URL is the manifest's `ground.base` (null until it is hosted: docs/deploy.md). `?ground=0`
//     switches it off; `?ground=<port>` reads it from http://127.0.0.1:<port>/ (tools/ground_serve.py: development
//     and checks; a link cannot name any other host);
//   - the WebP pyramid of bake/imagery.py in the site's own assets: the fallback, and every other region's imagery.
// The choice is made once, when the ground index has arrived or failed; the WebP tiles do not start streaming before
// that (no tile is fetched twice, and the ground does not change vintage in front of the pilot).
import { createImagery, imageryMemory, IMAGERY_ALBEDO, bindImageryGeometry, GEOM_V1 } from "../gfx/imagery.js";
import { createGround, fetchGroundIndex, groundLayers } from "../gfx/ground.js";

/** The ground pyramid's base URL for this page, or null: the manifest's; `?ground=0` (or off) none; `?ground=<port>` this machine's. */
export function groundBase(manifest, search = typeof location !== "undefined" ? location.search : "") {
  if (!manifest.ground) return null;
  const q = new URLSearchParams(search).get("ground");
  if (q === "0" || q === "off") return null;
  const base = q && /^[1-9]\d{3,4}$/.test(q) ? `http://127.0.0.1:${q}/` : manifest.ground.base ?? null;
  return base ? (base.endsWith("/") ? base : base + "/") : null;
}

export function imageryLayer({ gl, caps, frame, tile, manifest, base, anchorHeight, tier, shared = null }) {
  const entry = manifest.imagery ?? null;
  const sources = manifest.sources?.imagery?.vintage ?? [];
  const vintage = sources.map((v) => `${v.state} ${v.year}`).join(", ");
  let stream = null, layersFor = null;
  // The ground pyramid: "pending" until its index is in (then `stream` is it) or has failed (then the WebP pyramid).
  const gBase = shared ? groundBase(manifest) : null;
  let ground = gBase ? "pending" : "none", groundError = null;
  const make = (t) => {
    if (ground === "pending") return;
    if (ground === "on") { stream.resize(groundLayers(t.imagery.layers)); return; }
    if (!entry || layersFor === t.imagery.layers) return;
    // A new cache size (a tier change) starts a new cache; the old one's textures are freed. With the shared photo
    // array (render.js) the plan's budget changes and the array stays.
    if (stream && shared) { layersFor = t.imagery.layers; return; }
    if (stream) for (const tex of [stream.array, stream.pages]) gl.deleteTexture(tex);
    stream = createImagery(gl, caps, base, entry, t.imagery.layers, undefined, shared?.());
    layersFor = t.imagery.layers;
  };
  if (gBase) {
    fetchGroundIndex(gBase, manifest.ground).then((idx) => {
      stream = createGround(gl, caps, gBase, manifest.ground, idx, groundLayers(tier().imagery.layers), shared().scheduler);
      ground = "on";
    }).catch((err) => { ground = "failed"; groundError = String(err?.message ?? err); });
  }
  make(tier());
  const scale = entry ? IMAGERY_ALBEDO / (manifest.imagery.mean_linear_luminance ?? 0.13) : 1;
  const metresU = (tile.lon(tile.cols - 1) - tile.west) * 111320 * Math.cos((tile.south + tile.lat(tile.rows - 1)) / 2 * Math.PI / 180);
  const metresV = (tile.lat(tile.rows - 1) - tile.south) * 110950;
  const eye = { u: 0, v: 0, metresU, metresV, agl: 0, fwdU: 0, fwdV: 1 };
  const layer = {
    id: "imagery", label: "Aerial imagery",
    get source() {
      const g = manifest.ground?.source?.vintage;
      if (ground === "on" && g) return `USDA NAIP orthophotos at 0.6 m (${g.map((v) => `${v.state} ${v.year}`).join(", ")}), summer, leaf-on: the season shown on the ground is a model of the date`;
      return entry ? `USDA NAIP orthophotos (${vintage}), summer, leaf-on: the season shown on the ground is a model of the date` : "not baked";
    },
    get stream() { return stream; }, scale,
    /** A ground program's uniforms for the pyramid in use (its tile geometry and level count). */
    uniforms(U) { bindImageryGeometry(gl, U, stream?.geom ?? GEOM_V1, stream?.texel0Metres ?? 115.57); },
    prepare(f, uploads) {
      const t = f.tier; make(t);
      if (!stream) return;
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
    settled: () => ground !== "pending" && (!stream || stream.settled()),
    inspect: () => (stream ? { ...stream.inspect(), scale, memory: stream.ground ? stream.inspect().gpuBytes : imageryMemory(layersFor), pyramid: stream.ground ? "ground" : "imagery", groundError }
      : { ready: false, pyramid: ground === "pending" ? "pending" : "none", groundError }),
  };
  return layer;
}
