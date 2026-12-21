// Terrain layer: the baked USGS 3DEP tile, coarse everywhere and at full resolution around the airport, shaded per
// pixel. Data: heights (3DEP) give the geometry, the per-pixel normals and the shadows; land cover (MRLC Annual
// NLCD) gives each place's materials. Procedural (detail, not data): the texture inside a material (tree crowns,
// roofs, field patches), the wavy boundaries between classes inside a 30 m cell, and the season's colours.
//
// Techniques and sources:
//   Normals: central differences of the 1" heights, one texel per node, filtered (bilinear, mipmapped): the shading
//     no longer shows the coarse mesh's facets.
//   Shadows: a horizon test per node towards the Sun and the Moon, ray-marched over the height field on the GPU
//     (32 samples out to 7.7 km, with the Earth's curvature) whenever either moves by 0.1 degrees: horizon mapping
//     (Max 1988, "Horizon mapping: shadows for bump-mapped surfaces", The Visual Computer 4), evaluated for the
//     current light instead of stored for 8 or 16 directions, since only one Sun moves and slowly. The penumbra
//     is the Sun's angular radius widened to the 30 m sampling. Read with one bilinear fetch per pixel.
//   Materials: albedos per material (linear, visible), CHOSEN inside the broadband ranges of Oke (1987), Boundary
//     Layer Climates, Table 1.1 (grass 0.16-0.26, deciduous forest 0.15-0.20, coniferous 0.05-0.15, asphalt
//     0.05-0.20, concrete 0.10-0.35), lowered for the visible band where vegetation is darker than its broadband
//     (near-infrared) albedo. Seasons: gfx/season.js.
//   Land cover blending: the material texture (composition fractions per node, surroundings.js) read through a
//     coordinate warped by noise of about one cell (domain warping), so classes meet in irregular edges, not squares.
import { mesh, gl3, normalize, program, STRIDE } from "../render.js";
import { meshWindow, coverComposition, cityLights, NLCD } from "../surroundings.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
let stubs = null;          // placeholder textures for a region without imagery (one GL context per page)
import { texture2d, target, FULLSCREEN_VS, fullscreen, UNITS } from "../gfx/gl.js";
/** Where the procedural fallback lays leaf litter under the objects layer's trees (m from the eye, CHOSEN). */
export const FADE = [2500, 3500];
import { IMAGERY_GLSL, IMAGERY_ALBEDO } from "../gfx/imagery.js";
import { SURFACE_LIGHT_GLSL } from "../gfx/surface.js";
import { createFineTerrain } from "./terrain-fine.js";
import { createGrass } from "./grass.js";

/**
 * The photograph as albedo (see the README's Rendering section): gfx/imagery.js IMAGERY_ALBEDO.
 * SHADOW_LIFT: the photo's own shadows (flown near midday in August) are lifted towards their surroundings by this
 * fraction where they are darker than half the local mean, CHOSEN so that they read as shade under the simulated
 * light instead of doubling it. NORMAL_WEIGHT: how much of the 30 m terrain normal shades the photo (CHOSEN; the
 * photo already holds the shading of everything smaller than the DEM resolves).
 */
export const SHADOW_LIFT = 0.35, NORMAL_WEIGHT = 0.8;
export { IMAGERY_ALBEDO };

function landColour(msl, steepness) {
  if (msl < 0.6 && steepness < 0.01) return [0.17, 0.36, 0.50];           // tidal water
  const stops = [[0, [0.36, 0.50, 0.33]], [80, [0.40, 0.52, 0.32]], [160, [0.52, 0.55, 0.37]], [260, [0.62, 0.60, 0.46]]];
  let k = 0;
  while (k < stops.length - 2 && msl > stops[k + 1][0]) k++;
  const [h0, c0] = stops[k], [h1, c1] = stops[k + 1], t = Math.min(1, Math.max(0, (msl - h0) / (h1 - h0)));
  const wooded = 1 - 0.25 * Math.min(1, steepness * 4);                 // slopes read darker
  return c0.map((c, i) => (c + (c1[i] - c) * t) * wooded);
}

/** Material albedos, linear sRGB primaries, visible band (see the header). */
export const MATERIALS = {
  deciduousBare: [0.066, 0.058, 0.054], deciduousLeaf: [0.030, 0.060, 0.022], deciduousAutumn: [0.110, 0.055, 0.022],
  evergreen: [0.022, 0.040, 0.024], litter: [0.11, 0.085, 0.06],
  grassGreen: [0.055, 0.095, 0.032], grassDormant: [0.16, 0.13, 0.08],
  impervious: [0.19, 0.185, 0.18], wet: [0.06, 0.058, 0.045], rock: [0.14, 0.13, 0.12],
};
const v3 = (c) => `vec3(${c.map((x) => x.toFixed(4)).join(", ")})`;

const TERRAIN_VS = `#version 300 es
in vec3 a_pos; in vec3 a_col; in vec3 a_normal; in vec2 a_cell;
${FRAME_GLSL}
out vec3 v_col; out vec3 v_pos; out vec2 v_cell;
void main() { v_col = a_col; v_pos = a_pos; v_cell = a_cell; gl_Position = viewProj * vec4(bend(a_pos), 1.0); }`;

// The ground's material at a point, shared by the terrain pass and the airport's ground (layers/airport.js):
// the photograph where a tile is resident, else the land-cover materials, with the season; and the shading normal.
export const GROUND_GLSL = `
uniform float u_coverOn; uniform vec4 u_trees; uniform float u_treesOn;
uniform float u_imageryOn; uniform float u_imgScale;
uniform vec4 u_seamIn;     // the continental base's colour match at the tile's edge: rgb gain at the edge, band (m) (layers/globe.js)
uniform vec2 u_seamCell;   // metres per terrain cell east and north
${IMAGERY_GLSL}
const vec3 DECID_BARE = ${v3(MATERIALS.deciduousBare)}, DECID_LEAF = ${v3(MATERIALS.deciduousLeaf)}, DECID_AUTUMN = ${v3(MATERIALS.deciduousAutumn)};
const vec3 EVERGREEN = ${v3(MATERIALS.evergreen)}, LITTER = ${v3(MATERIALS.litter)};
const vec3 GRASS_GREEN = ${v3(MATERIALS.grassGreen)}, GRASS_DORMANT = ${v3(MATERIALS.grassDormant)};
const vec3 IMPERVIOUS = ${v3(MATERIALS.impervious)}, WET = ${v3(MATERIALS.wet)}, ROCK = ${v3(MATERIALS.rock)};
struct Ground { vec3 albedo; vec3 n; float trees; float impervious; vec4 photo; float lawn; };
// nOver: a finer normal to use instead of the 1" tile's (xyz) where w is 1 (the fine terrain, terrain-fine.js).
Ground groundMaterial(vec3 p, vec2 cell, vec3 tint, vec4 nOver) {
  Ground G;
  vec2 size = gridSize.xy;
  vec4 nt = texture(u_ground, vec3((cell + 0.5) / size, 1.0));
  vec2 nxz = nt.rg * 2.0 - 1.0;
  vec3 n = normalize(vec3(nxz.x, sqrt(max(1.0 - dot(nxz, nxz), 0.0)), nxz.y));
  if (nOver.w > 0.5) n = nOver.xyz;
  float detail = misc.w;
  vec3 albedo;
  float trees = 0.0, impervious = 0.0, lawnOut = 0.0;
  // The photograph, where a tile is resident (uv: the tile's latitude-longitude extent, from the node coordinates).
  vec2 uv = cell / (size - 1.0);
  vec2 uvdx = dFdx(uv), uvdy = dFdy(uv);
  vec4 photo = u_imageryOn > 0.5 ? imagery(uv, uvdx, uvdy) : vec4(0.0);
  vec4 comp = vec4(0.0);
  if (u_coverOn > 0.5) { comp = texture(u_ground, vec3((cell + 0.5) / size, 2.0)); impervious = comp.b; }
  if (photo.a < 0.999) {
  if (u_coverOn > 0.5) {
    // Warp the lookup by up to about a cell so that classes meet in irregular edges.
    vec2 warp = (texture(u_detail, p.xz / 173.0).rg - 0.5) * 2.2;
    vec4 cw = texture(u_ground, vec3((cell + warp + 0.5) / size, 2.0));
    cw.a = max(cw.a, nt.b);
    vec4 comp = cw;                         // nodes under water whose bed is lowered: wet ground
    float decid = comp.r, ever = comp.g; impervious = comp.b;
    float grass = max(0.0, 1.0 - decid - ever - impervious - comp.a);
    trees = decid + ever;
    vec3 leafy = mix(DECID_LEAF, DECID_AUTUMN, season.y);
    vec3 decidCol = mix(DECID_BARE, leafy, season.x);
    vec3 grassCol = mix(GRASS_DORMANT, GRASS_GREEN, season.z);
    // Large-scale variation (soil, stand age, mowing): +-20 %, two scales.
    float big = texture(u_detail, p.xz / 2300.0).r * 0.6 + texture(u_detail, p.xz / 610.0 + 0.37).g * 0.4;
    float vary = 0.8 + 0.4 * big;
    vec3 treeCol = (decid * decidCol + ever * EVERGREEN) / max(trees, 1e-3) * (0.75 + 0.5 * texture(u_detail, p.xz / 1400.0 + 0.53).g);
    vec3 grassPatch = grassCol * (0.85 + 0.3 * texture(u_detail, p.xz / 89.0).g);
    // Built-up land: roofs and paving in cells of about 25 m, each its own shade (illustrative, not real buildings).
    vec4 town = texture(u_detail, p.xz / 800.0);
    vec3 roof = IMPERVIOUS * (0.55 + 0.9 * town.a) * mix(vec3(1.0), vec3(1.15, 0.92, 0.85), step(0.7, town.a));
    vec3 builtCol = mix(IMPERVIOUS * 0.8, roof, smoothstep(0.15, 0.45, town.b));
    if (detail > 0.5 && trees > 0.01) {
      // Crowns about 10 m across, lit from the Sun's side: the crown's height here against a little towards the Sun.
      vec2 q = p.xz / 320.0;
      vec4 cr = texture(u_detail, q);
      float towards = texture(u_detail, q + sunDir.xz / max(length(sunDir.xz), 1e-3) * (1.6 / 320.0)).b;
      float relief = clamp(1.0 + 1.2 * (towards - cr.b), 0.6, 1.4);
      float contrast = mix(0.55, 1.0, max(season.x, ever / max(trees, 1e-3)));
      vec3 crown = treeCol * (0.6 + 0.8 * cr.a) * relief;
      // Here and there an evergreen among the deciduous (hemlock, white pine): illustrative.
      crown = mix(crown, EVERGREEN * (0.7 + 0.6 * cr.a) * relief, step(0.86, cr.a) * decid / max(trees, 1e-3) * (1.0 - season.x));
      treeCol = mix(treeCol, mix(LITTER * 0.7, crown, smoothstep(0.05, 0.35, cr.b)), contrast);
    }
    // Where the objects layer stands trees, the ground under them is leaf litter: cross-faded with its distance fade.
    if (u_treesOn > 0.5 && cell.x > u_trees.x && cell.x < u_trees.z && cell.y > u_trees.y && cell.y < u_trees.w) {
      float near = 1.0 - smoothstep(${FADE[0]}.0, ${FADE[1]}.0, distance(p, eyeT.xyz));
      treeCol = mix(treeCol, mix(LITTER, grassCol, 0.3) * 0.9, near * 0.7);
    }
    albedo = vary * (trees * treeCol + grass * grassPatch + impervious * builtCol + comp.a * WET);
  } else {
    albedo = tint * tint * 0.45;                       // the elevation tint (display colours) made roughly linear
  }
  // Steep slopes show more rock and bare soil.
  albedo = mix(albedo, ROCK, smoothstep(0.55, 0.85, 1.0 - n.y) * 0.6);
  }
  if (photo.a > 0.001) {
    vec3 a = photo.rgb * u_imgScale;
    if (u_seamIn.w > 0.0) {
      // Near the tile's edge the photo meets the continental base's satellite colour: the photo's half of the low-frequency
      // match (bake/conus.py seam_correction), 1 inside the band (the airport and its surroundings are unchanged).
      vec2 edge = min(cell, size - 1.0 - cell) * u_seamCell;
      a *= mix(u_seamIn.rgb, vec3(1.0), smoothstep(0.0, u_seamIn.w, min(edge.x, edge.y)));
    }
    float lum = dot(a, vec3(0.2126, 0.7152, 0.0722));
    // Shadow lift: against the tile's 8x coarser mip (the local mean), never across tiles.
    float mean = lum;
    if (detail > 0.5) {
      vec4 wide = imagery(uv, uvdx * 8.0, uvdy * 8.0);
      mean = dot(wide.rgb * u_imgScale, vec3(0.2126, 0.7152, 0.0722));
      float shade = 1.0 - smoothstep(0.3, 0.5, lum / max(mean, 1e-4));
      a = mix(a, a * (0.5 * mean / max(lum, 1e-4)), shade * ${SHADOW_LIFT});
      lum = dot(a, vec3(0.2126, 0.7152, 0.0722));
    }
    if (u_coverOn > 0.5) {
      // The season (the photo is summer): vegetation is moved towards the date's colour, keeping the photo's
      // brightness pattern. Land cover says how much is deciduous canopy (bare after leaf fall) or evergreen (kept);
      // brightness and smoothness separate lawn from canopy.
      float green = clamp((a.g - max(a.r, a.b)) / max(lum, 1e-4) * 1.6, 0.0, 1.0);
      float canopyFrac = comp.r + comp.g;
      float evergreen = comp.g / max(canopyFrac, 1e-3);
      // A lawn is bright and smooth; crowns are textured (sunlit and shaded sides): within 20 % of the local mean.
      float smoothness = 1.0 - smoothstep(0.12, 0.3, abs(lum / max(mean, 1e-4) - 1.0));
      float lawn = smoothstep(0.045, 0.085, lum) * smoothness * (1.0 - 0.6 * canopyFrac);
      // Leaf-off broadleaf woods seen from above are brighter than in leaf in the visible (bare branches over leaf
      // litter instead of dark leaves: litter and dry leaves 0.10-0.15 against leaves' 0.03-0.05, Oke 1987's ranges
      // lowered for the visible as the materials above).
      // The crowns' own light and shade (the pixel against its 8x coarser neighbourhood) is kept, so bare woods keep
      // their texture: branches over litter at a mean of 0.075 (CHOSEN), each crown as much brighter or darker.
      float rel = lum / max(mean, 1e-4);
      vec3 bare = DECID_BARE / dot(DECID_BARE, vec3(0.2126, 0.7152, 0.0722)) * clamp(0.075 * pow(rel, 1.4), 0.02, 0.16);
      vec3 autumn = DECID_AUTUMN / dot(DECID_AUTUMN, vec3(0.2126, 0.7152, 0.0722)) * lum;
      vec3 dormant = GRASS_DORMANT / dot(GRASS_DORMANT, vec3(0.2126, 0.7152, 0.0722)) * lum * 1.2;
      vec3 canopyNow = mix(bare, mix(a, autumn, season.y), season.x);
      vec3 grassNow = mix(dormant, a, season.z);
      vec3 veg = mix(mix(canopyNow, a, evergreen), grassNow, lawn);
      // Which pixels are vegetation: green ones anywhere, and on wooded land (NLCD) the dark ones too - NAIP's crowns
      // are a greyish green and their shaded sides not green at all - but not bright roofs and roads (lum > 0.14).
      float vegW = max(green, canopyFrac * (1.0 - lawn) * (1.0 - smoothstep(0.08, 0.14, lum)));
      a = mix(a, veg, vegW);
      trees = canopyFrac * (1.0 - lawn);
      lawnOut = lawn * vegW;
    }
    float foot = length(vec2(length(dFdx(p)), length(dFdy(p))));
    // Where the finest photo here is magnified (a texel over more than about two pixels: level 5's 3.6 m seen from
    // 1,500 ft), its blur reads as fog: grain at a third of a texel, stronger on vegetation (crowns), CHOSEN 12 %.
    {
      float texel = u_imgLod.y / exp2(max(imgFinest(uv), 0.0));
      float mag = texel / max(foot, 1e-3);
      float w = smoothstep(1.5, 4.0, mag) * photo.a;
      if (w > 0.0) {
        float g3 = clamp((a.g - max(a.r, a.b)) / max(lum, 1e-4) * 2.0, 0.0, 1.0);
        // Crown domes on wooded land; on open ground a fractal (the domes read as a net of cells on a lawn).
        vec4 gr = texture(u_detail, p.xz / (texel * 3.0) + 0.21);
        float n = mix(gr.g, gr.b, trees) - 0.5;
        a *= 1.0 + w * n * mix(0.12, 0.3, max(g3, trees));
      }
    }
    // Where the photo runs out of resolution: class-aware detail (ILLUSTRATIVE, CHOSEN contrasts). Grass: turf in
    // clumps of about 25 cm (the detail texture's domes), blades and stems at 3 to 15 cm, and patches at 2 to 8 m,
    // some greener and some straw; each octave fades through its own mipmaps, so it is there at every distance at
    // which it is resolved and averages away beyond. Asphalt and concrete: grain below half a metre a pixel.
    float near = 1.0 - smoothstep(0.12, 0.6, foot);
    float grassy = max(clamp((photo.g - max(photo.r, photo.b)) / max(dot(photo.rgb, vec3(0.333)), 1e-4) * 3.0, 0.0, 1.0), lawnOut) * (1.0 - trees);
    // (Explicit derivatives: these are read in branches that differ between neighbouring pixels.)
    vec2 pdx = dFdx(p.xz), pdy = dFdy(p.xz);
    #define DETAIL(s, o) textureGrad(u_detail, p.xz / (s) + (o), pdx / (s), pdy / (s))
    if (grassy > 0.0) {
      // Mown turf has no cells: it is a fractal of blades (centimetres), tufts and thin spots (decimetres), and patches
      // of other growth, clover, plantain and dry grass, from half a metre to tens of metres. The octaves ADD about a
      // mean of one (each a fractal noise of mean 0.5), so the contrast is the sum of small terms and never the
      // product of seven; each fades through its own mipmaps.
      // Each octave is turned by its own angle, so the tiles of two octaves never line up into a lattice.
      #define TURNED(s, o, c, sn) textureGrad(u_detail, mat2(c, sn, -(sn), c) * p.xz / (s) + (o), mat2(c, sn, -(sn), c) * pdx / (s), mat2(c, sn, -(sn), c) * pdy / (s))
      float b0 = TURNED(0.23, 0.71, 0.8, 0.6).r, b1 = TURNED(0.61, 0.29, 0.28, 0.96).g, b2 = TURNED(1.7, 0.41, 0.9363, -0.3511).r, b3 = TURNED(4.9, 0.13, 0.6, -0.8).g;
      float patchy = DETAIL(61.0, 0.37).g, patchy2 = DETAIL(233.0, 0.11).r, patchy3 = DETAIL(17.0, 0.53).r;
      float turf = 1.0 + 0.9 * (b0 - 0.5) + 0.8 * (b1 - 0.5) + 0.7 * (b2 - 0.5) + 0.5 * (b3 - 0.5)
                 + 0.6 * (patchy3 - 0.5) + 0.6 * (patchy - 0.5) + 0.4 * (patchy2 - 0.5);
      // Broad-leaved weeds: darker, bluer-green patches of 0.3 to 1.5 m where two octaves agree (CHOSEN a fifth of a lawn).
      float weed = smoothstep(0.56, 0.66, 0.5 * b2 + 0.5 * TURNED(2.7, 0.83, 0.5, 0.866).r);
      vec3 straw = vec3(1.14, 1.0, 0.76), green = vec3(0.92, 1.06, 0.9);
      vec3 hue = mix(straw, green, smoothstep(0.38, 0.62, 0.35 * b3 + 0.35 * patchy3 + 0.3 * patchy));
      vec3 grassDetail = max(turf, 0.3) * mix(hue, vec3(0.74, 0.9, 0.78), weed * 0.6);
      a *= mix(vec3(1.0), grassDetail, grassy);
      // Under the blades drawn near the eye (layers/grass.js) the ground is thatch and soil in the sward's shade
      // (CHOSEN 30 % darker within a few metres, easing out with the blades' own density).
      float dEye = distance(p, eyeT.xyz);
      a *= 1.0 - 0.3 * grassy * min(1.0, 20.0 / (dEye * dEye)) * step(0.5, misc.w);      // no blades on the low tier
    }
    // Hard and bare surfaces, where the photograph is magnified (a texel of it over more than a pixel: under about
    // 300 ft with the 0.6 m pyramid). ILLUSTRATIVE detail on a MEASURED colour: the photo still gives each place its
    // colour; what is added is the surface's own grain, with a mean of one, and a relief for the light to rake.
    // The material is read from the photo's colour here: grey and dark is asphalt, grey and mid is concrete, warm is
    // bare soil or gravel, under canopy is leaf litter; bright greys (roofs, paint) and water get nothing.
    // Tiling: each octave is the detail texture turned by its own angle (TURNED), two octaves a material.
    vec3 relief = vec3(0.0);
    float close = smoothstep(0.7, 2.5, (u_imgLod.y / exp2(max(imgFinest(uv), 0.0))) / max(foot, 1e-3)) * photo.a;
    if (close > 0.0) {
      float mx = max(a.r, max(a.g, a.b)), mn = min(a.r, min(a.g, a.b)), sat = (mx - mn) / max(mx, 1e-4);
      float hard = (1.0 - grassy) * (1.0 - trees);
      float grey = hard * (1.0 - smoothstep(0.12, 0.28, sat));
      float asphalt = grey * (1.0 - smoothstep(0.075, 0.125, lum));
      float concrete = grey * smoothstep(0.085, 0.14, lum) * (1.0 - smoothstep(0.26, 0.38, lum));
      float soil = hard * smoothstep(0.14, 0.32, sat) * step(a.b, a.g) * step(a.g * 0.97, a.r);
      float litter = trees * (1.0 - grassy) * step(0.5, u_coverOn);
      float any = max(max(asphalt, concrete), max(soil, litter));
      if (any > 0.002) {
        // Height (0..1) at p and a step east and south of it, for the relief: fine at 0.19 m a tile repeat's
        // 1/256 (features of 2 to 10 cm), coarse at 1.3 m (patches, settlement, raked gravel).
        #define SURF(q) (0.55 * textureGrad(u_detail, mat2(0.8, 0.6, -0.6, 0.8) * (q) / 0.19 + 0.31, mat2(0.8, 0.6, -0.6, 0.8) * pdx / 0.19, mat2(0.8, 0.6, -0.6, 0.8) * pdy / 0.19).r + 0.45 * textureGrad(u_detail, mat2(0.28, 0.96, -0.96, 0.28) * (q) / 1.3 + 0.67, mat2(0.28, 0.96, -0.96, 0.28) * pdx / 1.3, mat2(0.28, 0.96, -0.96, 0.28) * pdy / 1.3).g)
        float h0 = SURF(p.xz), hx = SURF(p.xz + vec2(0.02, 0.0)), hz = SURF(p.xz + vec2(0.0, 0.02));
        float wide = DETAIL(7.3, 0.19).g - 0.5;                       // tar patches, slab-to-slab tone, damp ground
        float tone = asphalt * (0.34 * (h0 - 0.5) + 0.16 * wide) + concrete * (0.16 * (h0 - 0.5) + 0.12 * wide)
                   + soil * (0.42 * (h0 - 0.5) + 0.2 * wide) + litter * 0.5 * (h0 - 0.5);
        a *= 1.0 + close * tone;
        // Relief: millimetres to a centimetre of height over the 2 cm step (CHOSEN slopes of at most 0.06 on asphalt,
        // 0.03 on concrete, 0.14 on soil and litter): enough for a low Sun to rake, invisible at noon.
        float amp = asphalt * 0.0012 + concrete * 0.0006 + soil * 0.0028 + litter * 0.0028;
        relief = close * amp / 0.02 * vec3(h0 - hx, 0.0, h0 - hz);
      }
    }
    albedo = mix(albedo, a, photo.a);
    n = normalize(mix(vec3(0.0, 1.0, 0.0), n, mix(1.0, ${NORMAL_WEIGHT}, photo.a)) + relief);
  }
  G.albedo = albedo; G.n = n; G.trees = trees; G.impervious = impervious; G.photo = photo; G.lawn = lawnOut;
  return G;
}
`;

const TERRAIN_FS = `#version 300 es
precision highp float;
in vec3 v_col; in vec3 v_pos; in vec2 v_cell;
${COMMON_GLSL}
${SURFACE_LIGHT_GLSL}
uniform vec4 u_hole;
${GROUND_GLSL}
out vec4 o;
void main() {
  // The coarse mesh leaves a hole, in grid cells, where the fine mesh is drawn.
  if (v_cell.x > u_hole.x && v_cell.x < u_hole.z && v_cell.y > u_hole.y && v_cell.y < u_hole.w) discard;
  Ground G = groundMaterial(v_pos, v_cell, v_col, vec4(0.0));
  vec3 L = surfaceLight(G.albedo, G.n, v_pos, 1.0 - 0.25 * G.trees);
  // Built-up land at night: street and building light scattered off streets and roofs, 0.04 cd/m2 averaged over
  // fully built-up land (CHOSEN: a fraction of EN 13201-2's 0.3 to 2 cd/m2 for lit roads, spread over roofs and yards).
  L += atmo.w * 0.04 * G.impervious * G.impervious * vec3(1.0, 0.72, 0.45);
  o = finish(applyAerial(L * exposure(), v_pos), 1.0);
}`;

// The horizon test (see the header): one texel per node, R the Sun's visibility, G the Moon's.
const SHADOW_FS = `#version 300 es
precision highp float;
${FRAME_GLSL}
uniform highp sampler2D u_height; uniform vec2 u_metres; uniform float u_moonOn;
in vec2 v_uv; out vec4 o;
float visible(ivec2 at, float h0, vec3 L, float radius) {
  if (L.y < -radius) return 0.0;
  vec2 hor = vec2(L.x, -L.z);                            // east and north components
  float lenH = length(hor);
  if (lenH < 1e-4) return 1.0;
  vec2 stepCells = hor / lenH / u_metres;                // cells per metre, column (east) and row (north)
  float tanL = L.y / lenH, worst = -10.0;
  ivec2 size = textureSize(u_height, 0);
  for (int k = 1; k <= 32; k++) {
    float d = 30.0 * pow(float(k), 1.6);
    vec2 c = vec2(at) + stepCells * d;
    if (c.x < 0.0 || c.y < 0.0 || c.x > float(size.x - 1) || c.y > float(size.y - 1)) break;
    float h = texelFetch(u_height, ivec2(c + 0.5), 0).r - d * d / (2.0 * 6371000.0);
    worst = max(worst, (h - h0) / d);
  }
  float soft = radius + 0.012;
  return smoothstep(-soft, soft, atan(tanL) - atan(worst));
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  float h0 = texelFetch(u_height, at, 0).r + 1.0;
  o = vec4(visible(at, h0, sunDir.xyz, sunDir.w), u_moonOn > 0.5 ? visible(at, h0, moonDir.xyz, 0.0045) : 1.0, 0.0, 1.0);
}`;

/**
 * Terrain rows i0..i1 and columns j0..j1 at `stride`, with a skirt hiding cracks at its edge. `skip(i, j)`: cells
 * (stride 1 only) another mesh draws (the airport's ground, layers/airport.js); `split(i, j)`: cells put last in the
 * index buffer (from the returned index on), drawn only while the fine terrain does not draw them (terrain-fine.js).
 */
function terrainMesh(tile, frame, i0, i1, j0, j1, stride, skirt, skip = null, split = null) {
  const nr = Math.floor((i1 - i0) / stride) + 1, nc = Math.floor((j1 - j0) / stride) + 1;
  const verts = [], idx = [];
  const metres = tile.step * 111320 * stride;
  for (let r = 0; r < nr; r++) {
    for (let c = 0; c < nc; c++) {
      const i = i0 + r * stride, j = j0 + c * stride;
      const h = tile.height(i, j), lat = tile.lat(i), lon = tile.lon(j);
      const hn = tile.height(Math.min(i + stride, tile.rows - 1), j), hs = tile.height(Math.max(i - stride, 0), j);
      const he = tile.height(i, Math.min(j + stride, tile.cols - 1)), hw = tile.height(i, Math.max(j - stride, 0));
      const dn = (hn - hs) / (2 * metres), de = (he - hw) / (2 * metres * Math.cos(lat * Math.PI / 180));
      const normal = normalize([-de, 1, dn]);                              // x east, y up, z south
      verts.push(...gl3(frame.toNed(lat, lon, h)), ...landColour(h - tile.geoid(lat, lon), Math.hypot(dn, de)), ...normal, j, i);
    }
  }
  const later = [];
  for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc - 1; c++) {
    if (skip && skip(i0 + r, j0 + c)) continue;
    const a = r * nc + c, b = a + 1, d = a + nc, e = d + 1;
    (split && split(i0 + r, j0 + c) ? later : idx).push(a, b, d, b, e, d);
  }
  const first = idx.length;
  for (const v of later) idx.push(v);
  if (skirt > 0) {
    const edge = [];
    for (let c = 0; c < nc; c++) edge.push(c);
    for (let r = 1; r < nr; r++) edge.push(r * nc + nc - 1);
    for (let c = nc - 2; c >= 0; c--) edge.push((nr - 1) * nc + c);
    for (let r = nr - 2; r >= 1; r--) edge.push(r * nc);
    const base = verts.length / STRIDE;
    edge.forEach((v) => { const o = v * STRIDE, copy = verts.slice(o, o + STRIDE); copy[1] -= skirt; verts.push(...copy); });
    edge.forEach((v, k) => { const n = (k + 1) % edge.length; idx.push(v, edge[n], base + k, edge[n], base + n, base + k); });
  }
  return [new Float32Array(verts), new Uint32Array(idx), first];
}

/**
 * Per node: the surface normal's east and south components (RG, as 0.5 + 0.5 x), and whether the node's bed is
 * lowered under water (B). Central differences over one node.
 */
export function normalTexels(tile) {
  const out = new Uint8Array(tile.rows * tile.cols * 4);
  const mRow = tile.step * 110950, k = Math.PI / 180;
  for (let i = 0; i < tile.rows; i++) {
    const mCol = tile.step * 111320 * Math.cos(tile.lat(i) * k);
    for (let j = 0; j < tile.cols; j++) {
      const i0 = Math.max(i - 1, 0), i1 = Math.min(i + 1, tile.rows - 1), j0 = Math.max(j - 1, 0), j1 = Math.min(j + 1, tile.cols - 1);
      const dn = (tile.height(i1, j) - tile.height(i0, j)) / ((i1 - i0) * mRow), de = (tile.height(i, j1) - tile.height(i, j0)) / ((j1 - j0) * mCol);
      const l = Math.hypot(de, 1, dn), o = 4 * (i * tile.cols + j);
      out[o] = Math.round(127.5 + 127.5 * (-de / l)); out[o + 1] = Math.round(127.5 + 127.5 * (dn / l));
      out[o + 2] = tile.waterMask?.[i * tile.cols + j] || tile.bank?.[i * tile.cols + j] ? 255 : 0; out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * The region's grid maps as one RGBA8 array (u_ground, gfx/shading.js): layer 0 the terrain's shadow (drawn into, read at
 * level 0 only), 1 `normal`, 2 `cover` (null: zeros). Mipmapped for the two that are read with derivatives. One sampler
 * in every scene program instead of three: the ground's programs were at the 16 a WebGL 2 fragment shader is sure of.
 */
const groundArray = (gl, w, h, normal, cover) => {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
  const data = new Uint8Array(w * h * 4 * 3);
  data.fill(255, 0, w * h * 4);
  if (normal) data.set(normal, w * h * 4);
  if (cover) data.set(cover, w * h * 8);
  gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, w, h, 3, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, p, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  return t;
};

/** Bands of rows a terrain-shadow redo is spread over, one a frame (see prepare). */
export const SHADOW_BANDS = 4;

/**
 * The terrain layer, built in pieces: a generator whose yields are where the renderer's async build lets the page run
 * (render.js; the whole was a 0.18 s task). `terrainLayer` runs it at once.
 */
export const terrainLayer = (args) => { const g = terrainLayerSteps(args); for (;;) { const r = g.next(); if (r.done) return r.value; } };
export function* terrainLayerSteps({ gl, frame, tile, detail, surroundings, cover, emptyVao, objects, imagery, airport = null, manifest = null, caps = null, base = "world/", seamInside = null }) {
  // A base-only place (web/world/regions.json "conus": an eye anywhere, the continental base draws the ground): the tile is
  // the coarse CONUS physics tile, used for the eye's ground and geoid only, and nothing is drawn from it here.
  if (manifest?.base_only) {
    const white = groundArray(gl, 1, 1, null, null);
    return { id: "terrain", label: "Terrain", source: "(drawn by the continental base)", groundTexture: () => white, heightAt: () => null, fineTerrain: null,
      prepare() {}, draw() {}, inspect: () => ({ drawCalls: 0, vertices: 0, triangles: 0, baseOnly: true }) };
  }
  const { coarse: COARSE, i0, i1, j0, j1 } = meshWindow(tile, detail);
  const prog = program(gl, TERRAIN_VS, TERRAIN_FS), U = prog.uniforms;
  const coarse = mesh(gl, prog, ...terrainMesh(tile, frame, 0, tile.rows - 1, 0, tile.cols - 1, COARSE, 0));
  yield "terrain coarse";
  const wheel = airport?.cells, C1 = tile.cols - 1;
  const fineRegion = manifest?.fine_terrain?.region_nodes ?? null;
  const inRegion = fineRegion ? (i, j) => i >= fineRegion.i0 && i < fineRegion.i1 && j >= fineRegion.j0 && j < fineRegion.j1 : null;
  const [fv, fi, fineSplit] = terrainMesh(tile, frame, i0, i1, j0, j1, 1, 12, wheel ? (i, j) => wheel[i * C1 + j] > 0 : null, inRegion);
  const fine = mesh(gl, prog, fv, fi);
  yield "terrain fine mesh";
  const grid = surroundings?.cover;
  const usable = grid && grid.rows === tile.rows && grid.cols === tile.cols;
  const groundTex = groundArray(gl, tile.cols, tile.rows, normalTexels(tile), usable ? coverComposition(grid) : null);
  // Heights for the shadow pass (read with texelFetch only, so a float format needs no filtering extension).
  const heights = new Float32Array(tile.rows * tile.cols);
  for (let i = 0, k = 0; i < tile.rows; i++) for (let j = 0; j < tile.cols; j++, k++) heights[k] = tile.height(i, j);
  const heightTex = texture2d(gl, tile.cols, tile.rows, gl.R32F, gl.RED, gl.FLOAT, gl.NEAREST, heights);
  yield "terrain maps";
  // The fine terrain (USGS 3DEP 1 m, bake/terrain_fine.py) in a CDLOD quadtree over its region, once it has arrived.
  const fineTerrain = fineRegion ? createFineTerrain({ gl, frame, tile, manifest, base, caps, heightTex, wheel, groundGlsl: GROUND_GLSL, fs: { COMMON_GLSL, SURFACE_LIGHT_GLSL } }) : null;
  yield "fine terrain";
  // Blades of grass near the eye (layers/grass.js), on the ground these passes draw.
  const grass = createGrass({ gl, frame, tile, win: meshWindow(tile, detail), wheel, fineTerrain, field: airport?.field ?? null });
  const shadowFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFb); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, groundTex, 0, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const shadowProg = program(gl, FULLSCREEN_VS, SHADOW_FS);
  const metres = [tile.step * 111320 * Math.cos((tile.south + tile.step * tile.rows / 2) * Math.PI / 180), tile.step * 110950];
  let grassOn = true;
  let lastSun = null, lastMoon = null, shadowPasses = 0, band = SHADOW_BANDS;
  const moved = (a, b, deg) => !a || a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < Math.cos(deg * Math.PI / 180);
  return {
    id: "terrain", label: "Terrain", source: "USGS 3DEP 1/3 arc-second, NOAA GEOID18",
    /** The region's grid maps (u_ground): the shadow drawn here, the normal, the cover. Bound once a frame by render.js. */
    groundTexture: () => groundTex,
    /** Drawn height (m above the ellipsoid) at grid position (i, j), the fine terrain's where it is in (for objects). */
    heightAt: (i, j) => fineTerrain?.heightAt(i, j) ?? null,
    /** The fine terrain (terrain-fine.js) for passes that lie on it, or null. */
    fineTerrain,
    /** Before the scene pass: redo the shadows if the Sun or the Moon moved by 0.1 degrees. */
    prepare(f) {
      const sun = f.light.sunDir, moon = f.light.moonDir, moonOn = moon[1] > -0.01 && f.light.moonE[1] > 1e-4 ? 1 : 0;
      // A redo is drawn in SHADOW_BANDS bands of rows over as many frames (each a quarter of 901 x 901 texels x up to 64
      // height fetches: about 13 million fetches instead of 52 in one frame, which a phone's GPU felt as a hitch every
      // 24 s); the first one (no shadows yet) at once. The bands of one redo differ by under 0.001 degrees of Sun.
      if (band < SHADOW_BANDS && (moved(lastSun, sun, 2) || (moonOn && moved(lastMoon, moon, 2)))) band = SHADOW_BANDS;   // a jump mid-redo
      if (band >= SHADOW_BANDS) {
        if (!moved(lastSun, sun, 0.1) && !(moonOn && moved(lastMoon, moon, 0.1))) return;
        // A jump (a new time, a capture) is redone at once: banded only when the light moved less than 2 degrees.
        band = lastSun && !moved(lastSun, sun, 2) && !(moonOn && moved(lastMoon, moon, 2)) ? 0 : -1; lastSun = [...sun]; lastMoon = [...moon]; shadowPasses++;
      }
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadowFb);
      gl.useProgram(shadowProg.p);
      gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D, heightTex); gl.uniform1i(shadowProg.uniforms.u_height, 10);
      gl.uniform2f(shadowProg.uniforms.u_metres, metres[0], metres[1]); gl.uniform1f(shadowProg.uniforms.u_moonOn, moonOn);
      if (band >= 0) {
        const r0 = Math.floor(tile.rows * band / SHADOW_BANDS), r1 = Math.floor(tile.rows * (band + 1) / SHADOW_BANDS);
        gl.enable(gl.SCISSOR_TEST); gl.scissor(0, r0, tile.cols, r1 - r0);
        fullscreen(gl, emptyVao, tile.cols, tile.rows);
        gl.disable(gl.SCISSOR_TEST);
        band++;
      } else { fullscreen(gl, emptyVao, tile.cols, tile.rows); band = SHADOW_BANDS; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
    },
    draw(f) {
      // Above 8 km the globe is the ground. The region's photograph would be one bright tile in the umbra.
      if (f.eye && f.eye[1] > 8000) return;
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.useProgram(prog.p);
      const img = imagery?.();
      const bindGround = (U) => {
        const o = objects?.();
        gl.uniform1f(U.u_treesOn, o?.on && f.tier.trees ? 1 : 0);
        if (o) gl.uniform4f(U.u_trees, o.window.j0, o.window.i0, o.window.j1, o.window.i1);
        gl.uniform1f(U.u_coverOn, usable && cover?.on ? 1 : 0);
        // A region without imagery (no product): the procedural ground, as when the photo is switched off.
        gl.uniform1f(U.u_imageryOn, img?.on && img.stream ? 1 : 0);
        if (!img?.stream) {
          // Placeholders of the samplers' types, so the draw is valid with no imagery (an integer sampler must see an
          // integer texture even when the shader does not read it).
          if (!stubs) {
            const t2 = (internal, format, type, data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, internal, 1, 1, 0, format, type, data); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t; };
            const arr = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, arr);
            gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            stubs = { array: arr, pages: t2(gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, new Uint32Array(1)) };
          }
          gl.activeTexture(gl.TEXTURE0 + UNITS.u_imgArray); gl.bindTexture(gl.TEXTURE_2D_ARRAY, stubs.array);
          gl.activeTexture(gl.TEXTURE0 + UNITS.u_imgPages); gl.bindTexture(gl.TEXTURE_2D, stubs.pages);
        }
        if (img?.stream) {
          gl.uniform1f(U.u_imgScale, img.scale); img.uniforms(U);
          gl.activeTexture(gl.TEXTURE0 + UNITS.u_imgArray); gl.bindTexture(gl.TEXTURE_2D_ARRAY, img.stream.array);
          gl.activeTexture(gl.TEXTURE0 + UNITS.u_imgPages); gl.bindTexture(gl.TEXTURE_2D, img.stream.pages);
        }
        const sm = seamInside?.() ?? null;
        gl.uniform4f(U.u_seamIn, ...(sm ?? [1, 1, 1, 0])); gl.uniform2f(U.u_seamCell, metres[0], metres[1]);
        gl.activeTexture(gl.TEXTURE0);
      };
      bindGround(prog.uniforms);
      gl.uniform4f(U.u_hole, j0, i0, j1, i1);
      gl.bindVertexArray(coarse.vao); gl.drawElements(gl.TRIANGLES, coarse.count, gl.UNSIGNED_INT, 0);
      gl.uniform4f(U.u_hole, 1, 1, 0, 0);
      const fineOn = fineTerrain?.active(f);
      gl.bindVertexArray(fine.vao); gl.drawElements(gl.TRIANGLES, fineOn ? fineSplit : fine.count, gl.UNSIGNED_INT, 0);
      if (fineOn) fineTerrain.draw(f, bindGround);
      // The cells the wheels can reach, on the physics surface (layers/airport.js).
      if (airport) airport.draw(f, bindGround);
      if (grassOn) grass.draw(f, bindGround);
    },
    /** For checks and A/B timing: sim.debug("terrain", "grass-off" | "grass-on"). */
    debug(what) { if (what === "grass-off") grassOn = false; if (what === "grass-on") grassOn = true; return { grass: grassOn }; },
    inspect() { const g = grass.inspect(); return { drawCalls: 2 + (airport ? airport.partCount ?? 1 : 0) + g.drawCalls, vertices: coarse.vertices + fine.vertices + (airport ? airport.mesh.vertices.length / 5 : 0) + g.vertices, triangles: (coarse.count + fine.count + (airport ? airport.mesh.indices.length : 0)) / 3, airportGround: airport?.inspect(), fineTerrain: fineTerrain?.inspect(), grass: g, landCover: !!(usable && cover?.on), shadowPasses }; },
  };
}

/**
 * Land cover layer: MRLC Annual NLCD classes are the terrain's materials. It has no pass of its own (a second
 * terrain pass would double the ground's cost): the terrain pass reads whether it is on. Off, the ground keeps its
 * elevation-and-slope colours.
 */
export function coverLayer({ surroundings }) {
  return {
    id: "landcover", label: "Land cover", source: "MRLC Annual NLCD Collection 1.2 (2025)",
    draw() {},
    inspect() { return { classes: surroundings?.cover ? NLCD.length : 0 }; },
  };
}
