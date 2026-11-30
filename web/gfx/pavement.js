// Airport pavement and paint as materials, generated in code: the micro-texture (pure, testable) and the GLSL that
// shades a fragment of pavement. What depicts the world here is the outline (FAA), the runway frames and the paint's
// layout (FAA NASR, AC 150/5340-1M) and the photo's tone; aggregate, grooves' appearance, joints, crack sealant,
// rubber streaks, oil stains and wear are ILLUSTRATIVE detail, placed by documented rules, not data.
//
// Anti-aliasing (the runway at a grazing angle is the scene's hardest case): every periodic or thin feature is
// evaluated as its exact coverage of the pixel's footprint along the feature's own coordinate (a box filter whose
// width is that coordinate's screen derivative, fwidth), so a pattern finer than a pixel fades to its mean instead
// of shimmering: grooves, joints and stripes alike (Heckbert 1989, "Fundamentals of texture mapping and image
// warping", ch. 3, box prefiltering; the closed form for a pulse train is its integral, floor and fract below).
// Texture detail fades by its own mipmaps under anisotropic filtering (Williams 1983).
//
// Standards and sources for the numbers:
//   [G]   FAA Item P-621, Saw-Cut Grooves (AC 150/5370-10, Standard Specifications for Construction of Airports),
//         621-2.1 in the specification as issued: transverse grooves 1/4 in wide by 1/4 in deep by 1-1/2 in centre to
//         centre, continuous for the runway's length, cut to not less than 10 ft from the runway pavement's edge
//         (also AC 150/5320-12C). NASR treatment GRVD for both HPN runways.
//   [O]   Oke (1987), Boundary Layer Climates, Table 1.1: asphalt albedo 0.05-0.20, concrete 0.10-0.35.
//   [W]   Walter, Marschner, Li and Torrance (2007), microfacet models (GGX) for the specular lobe; Schlick (1994).
//   [P]   Traffic paint: fresh white reflects 0.6-0.8 of visible light (CHOSEN 0.55 for weathered paint); FAA yellow
//         (FED-STD-595 33538) CHOSEN (0.42, 0.31, 0.07) linear, weathered.
import { hash, fbm, valueNoise } from "./noise.js";

export const FT = 0.3048;
/** [G] groove geometry, metres. */
export const GROOVE = { width: 0.25 * 0.0254, period: 1.5 * 0.0254, edgeClear: 10 * FT };
/** Paving lane width for asphalt runways' longitudinal joints: CHOSEN 25 ft (paving lanes are 12.5 to 25 ft wide). */
export const LANE = 25 * FT;
/** Concrete slab size on aprons where the photo says concrete: CHOSEN 20 ft (typical PCC joint spacing). */
export const SLAB = 20 * FT;
/** Linear albedos ([O], CHOSEN inside the ranges): aged asphalt (the runways' photographed median is scaled to it),
 * concrete, rubber, white and yellow paint. */
export const ALBEDO = { asphalt: 0.12, concrete: 0.30, rubber: 0.035, white: 0.55, yellow: [0.42, 0.31, 0.07] };
/** The micro-texture's tile: 512 texels over this many metres (aggregate stones about 4 to 12 mm). */
export const MICRO_METRES = 0.4;

/**
 * Exact fraction of [x - f/2, x + f/2] covered by a pulse train of `period` with pulses of `width` starting at
 * multiples of the period. The integral of the train up to x is floor(x/p) w + clamp(fract(x/p) p, 0, w).
 */
export function pulseCover(x, f, period, width) {
  const F = (t) => Math.floor(t / period) * width + Math.min(Math.max(t - Math.floor(t / period) * period, 0), width);
  if (f < 1e-9) { const ph = x - Math.floor(x / period) * period; return ph < width ? 1 : 0; }
  return (F(x + f / 2) - F(x - f / 2)) / f;
}

/**
 * The pavement micro-texture, `size` square, RGBA8, tileable over MICRO_METRES (R, G) and over 16 times that (B, A):
 *  R: aggregate: stones (cellular, 26 across) of individual shade in a darker binder, with their rims shaded.
 *  G: fine grit (value noise, 64 across) for the binder's own texture.
 *  B: stains and patches at the large scale (fbm), for oil, wear and patch tone.
 *  A: crack sealant: thin dark lines along the borders of large cells (F2 - F1 small), the "tar snakes" on old asphalt.
 */
export function microTexture(size = 512) {
  const out = new Uint8Array(size * size * 4);
  const N = 26, M = 7;
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const s = (i + 0.5) / size, t = (j + 0.5) / size, k = 4 * (j * size + i);
    // Stones: F1 and F2 of jittered points, N across.
    const cell = (cells, seed) => {
      const x = s * cells, y = t * cells, xi = Math.floor(x), yi = Math.floor(y);
      let f1 = 9, f2 = 9, id = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const cx = ((xi + dx) % cells + cells) % cells, cy = ((yi + dy) % cells + cells) % cells;
        const px = xi + dx + 0.1 + 0.8 * hash(cx, cy, seed), py = yi + dy + 0.1 + 0.8 * hash(cx, cy, seed + 1);
        const d = Math.hypot(px - x, py - y);
        if (d < f1) { f2 = f1; f1 = d; id = hash(cx, cy, seed + 2); } else if (d < f2) f2 = d;
      }
      return { f1, f2, id };
    };
    const c = cell(N, 31);
    const edge = c.f2 - c.f1;                        // 0 on the border between two stones
    const stone = Math.min(1, edge / 0.25);          // stone interior 1, binder between stones 0
    const shade = 0.55 + 0.45 * c.id;                // each stone its own shade (granite, trap rock)
    const rim = 1 - 0.35 * Math.max(0, 1 - edge / 0.12);
    out[k] = Math.round(255 * Math.min(1, (0.25 + 0.75 * stone * shade) * rim));
    out[k + 1] = Math.round(255 * fbm(s, t, 64, 2, 41));
    out[k + 2] = Math.round(255 * fbm(s, t, 3, 5, 53));
    const big = cell(M, 67);
    // Only some cell borders carry sealant (where a second noise is high), so the network reads as scattered cracks.
    const line = Math.max(0, 1 - (big.f2 - big.f1) / 0.014) * Math.max(0, Math.min(1, (valueNoise(s * 9, t * 9, 9, 71) - 0.45) * 4));
    out[k + 3] = Math.round(255 * Math.min(1, line));
  }
  return out;
}

/**
 * GLSL for pavement. Needs: u_micro (sampler2D, the micro-texture, REPEAT, mipmapped, anisotropic), u_detail.
 *   float pulseCover(float x, float f, float period, float width)   as above
 *   // A box filter's sidelobes make a pulse train whose period is near the footprint beat into moire; past half a period
// per pixel the pattern is faded to its mean (exact at a whole number of periods, and the mean beyond one).
float lineCover(float x, float f, float p, float w) { return mix(pulseCover(x, f, p, w), w / p, smoothstep(0.35, 1.0, f / p)); }
float stripeCover(float x, float f, float lo, float hi)          coverage of [lo, hi] by the footprint at x
 */
export const PAVEMENT_GLSL = `
const float GROOVE_W = ${GROOVE.width.toFixed(6)}, GROOVE_P = ${GROOVE.period.toFixed(6)}, GROOVE_EDGE = ${GROOVE.edgeClear.toFixed(4)};
const float LANE_W = ${LANE.toFixed(4)}, SLAB_W = ${SLAB.toFixed(4)}, MICRO_M = ${MICRO_METRES.toFixed(3)};
const float ALB_ASPHALT = ${ALBEDO.asphalt.toFixed(3)}, ALB_CONCRETE = ${ALBEDO.concrete.toFixed(3)}, ALB_RUBBER = ${ALBEDO.rubber.toFixed(3)};
const float ALB_WHITE = ${ALBEDO.white.toFixed(3)};
const vec3 ALB_YELLOW = vec3(${ALBEDO.yellow.map((v) => v.toFixed(3)).join(", ")});
uniform sampler2D u_micro;
float pulseIntegral(float t, float p, float w) { float n = floor(t / p); return n * w + clamp(t - n * p, 0.0, w); }
float pulseCover(float x, float f, float p, float w) {
  f = max(f, 1e-5);
  return (pulseIntegral(x + 0.5 * f, p, w) - pulseIntegral(x - 0.5 * f, p, w)) / f;
}
// A box filter's sidelobes make a pulse train whose period is near the footprint beat into moire; past half a period
// per pixel the pattern is faded to its mean (exact at a whole number of periods, and the mean beyond one).
float lineCover(float x, float f, float p, float w) { return mix(pulseCover(x, f, p, w), w / p, smoothstep(0.35, 1.0, f / p)); }
float stripeCover(float x, float f, float lo, float hi) { f = max(f, 1e-5); return clamp((min(x + 0.5 * f, hi) - max(x - 0.5 * f, lo)) / f, 0.0, 1.0); }

struct Pave { vec3 albedo; float rough; float paint; float agg; };

/**
 * Pavement at scene point p. rs: runway frame (s from the runway's first end, c across, both metres) when
 * onRunway > 0.5, with L its length and hw its half-width; shade: the photographed shade relative to the material's
 * albedo (1 = the material's mean); concrete: 0..1 how much this is concrete (from the photo's brightness).
 * td: distance past the landing threshold for each landing direction (x: first end's, y: second end's).
 */
Pave pavement(vec3 p, vec2 rs, float onRunway, float L, float hw, vec3 shade, float concrete, vec2 td) {
  Pave o;
  vec2 q = p.xz;
  // Aggregate and grit: two rotations of the micro-texture so its tiling never lines up (CHOSEN 0.4 m and 0.53 m).
  float agg = texture(u_micro, q / MICRO_M).r * 0.6 + texture(u_micro, mat2(0.8, 0.6, -0.6, 0.8) * q / (MICRO_M * 1.33) + 0.37).r * 0.4;
  float grit = texture(u_micro, q / (MICRO_M * 0.37) + 0.11).g;
  vec4 big = texture(u_micro, q / (MICRO_M * 16.0 * 6.0));         // stains, patches at 38 m
  float sealant = texture(u_micro, q / (MICRO_M * 16.0 * 8.0) + 0.5).a;   // crack sealant: 7 m cells over 51 m
  o.agg = agg;
  float base = mix(ALB_ASPHALT, ALB_CONCRETE, concrete);
  // Asphalt: dark binder, lighter worn aggregate; concrete: smoother, its own fine grit. Mean 1 either way.
  float micro = mix(0.6 + 0.8 * agg, 0.86 + 0.28 * grit, concrete);
  // Mottling at 0.2 to 1 m (uneven wear, fines washed out of the surface), so the magnified photo tone never reads
  // as a smooth blur near the eye.
  micro *= 0.88 + 0.24 * texture(u_micro, q / 3.1 + 0.7).b + 0.12 * (texture(u_micro, q / 1.3 + 0.2).g - 0.5);
  vec3 a = base * clamp(shade, vec3(0.3), vec3(2.5)) * micro * (0.94 + 0.12 * big.b);
  // Crack sealant: thin glossy black lines (asphalt only); the texture's mips fade them with distance.
  a = mix(a, vec3(ALB_RUBBER * 1.5), sealant * 0.6 * (1.0 - concrete));
  o.rough = mix(0.9, 0.75, concrete);
  // Concrete slabs: joints every SLAB_W along the scene axes rotated to the main runway (sealed, dark, 1 cm wide).
  if (concrete > 0.01) {
    vec2 g = vec2(dot(q, vec2(0.5, 0.866)), dot(q, vec2(-0.866, 0.5)));
    vec2 fw = fwidth(g);
    float joint = max(lineCover(g.x, fw.x, SLAB_W, 0.012), lineCover(g.y, fw.y, SLAB_W, 0.012));
    a = mix(a, a * 0.45, joint * concrete);
  }
  o.paint = 0.0;
  if (onRunway > 0.5) {
    float s = rs.x, c = rs.y;
    vec2 fsc = fwidth(rs);
    // Grooves: across the runway, to within 10 ft of its edges ([G]). A groove's floor and walls are darker than the
    // surface at any angle but straight down (CHOSEN 45 % darker), so their coverage darkens the albedo.
    float grooveZone = stripeCover(c, fsc.y, -hw + GROOVE_EDGE, hw - GROOVE_EDGE);
    float groove = lineCover(s, fsc.x, GROOVE_P, GROOVE_W) * grooveZone;
    a *= 1.0 - 0.3 * groove;
    // Longitudinal paving joints every LANE_W from the centreline, slightly lighter (aggregate worn at the seam).
    float joint = lineCover(c + 0.5 * LANE_W, fsc.y, LANE_W, 0.03);
    a *= 1.0 + 0.12 * joint;
    // Rubber: in each landing direction's touchdown zone (most between 150 and 900 m past the threshold, CHOSEN after
    // typical rubber-removal survey extents) along the main-gear tracks (within 9 m of the centreline, densest at
    // 2 to 6 m), in streaks drawn out along the runway.
    float rub = 0.0;
    for (int k = 0; k < 2; k++) {
      float d = td[k];
      float zone = smoothstep(60.0, 220.0, d) * (1.0 - smoothstep(700.0, 1100.0, d));
      rub = max(rub, zone);
    }
    float track = exp(-pow((abs(c) - 4.0) / 3.2, 2.0)) * 0.8 + exp(-pow(c / 1.8, 2.0)) * 0.4;
    // Streaks: the detail noise stretched along the runway, no more than 16:1 (anisotropic filtering resolves 8:1 and
    // the mips the rest without shimmer).
    float streak = texture(u_detail, vec2(s / 41.0, c / 2.6)).r * 0.6 + texture(u_detail, vec2(s / 19.0, c / 1.2) + 0.31).g * 0.4;
    // The photographed tone already holds the rubber's extent; this adds its streaks at a scale the photo cannot.
    float rubber = clamp(rub * track * smoothstep(0.35, 0.8, streak) * 0.45, 0.0, 0.35);
    a = mix(a, vec3(ALB_RUBBER), rubber);
    // Individual tyre marks: streaks about 3 cm across and metres long (the grit noise stretched 20:1 along the
    // runway), faded out as the footprint across them passes 2 to 8 cm so they never alias (ILLUSTRATIVE, CHOSEN).
    float marks = texture(u_micro, vec2(c / 2.1, s / 43.0) + 0.17).g;
    float sharp = 1.0 - smoothstep(0.02, 0.08, fsc.y);
    a *= 1.0 - sharp * rub * track * 0.22 * smoothstep(0.62, 0.8, marks);
    o.paint = rubber;                                          // reused below: rubber also covers paint
    o.rough = mix(o.rough, 0.55, rubber);
  }
  // Aged asphalt is a warm grey (its binder oxidised, the aggregate showing; the photo's hue, which the runway tone
  // drops, is close to this).
  o.albedo = a * mix(vec3(1.03, 1.0, 0.94), vec3(1.0, 0.995, 0.98), concrete);
  return o;
}
`;
