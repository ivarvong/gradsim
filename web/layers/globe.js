// The continental base world (bake/conus.py): ground, water and satellite colour everywhere in the conterminous US and
// to the horizon beyond it, on the WGS-84 ellipsoid with its true curvature, under and around every region.
//
// Geometry: the geographic tile quadtree (world/tiles.js), one node a tile, chosen by screen-space error for the frame's
// own field of view and morphed towards its parent's mesh over the last 30 % of its range (world/lod.js: Strugar 2009's
// CDLOD with ranges from the error); skirts under every node's edges hide any crack where data levels differ. Each
// node is a 33 x 33 grid on every other post of its 65 x 65 terrain tile: its vertices are the ellipsoid points of the
// posts (computed on the CPU in double precision relative to the node's centre, kept in an RGBA32F array) lifted along
// the geodetic normal by the tile's height, all relative to the eye (the node centre minus the eye is formed in double
// precision on the CPU): camera-relative rendering (Cozzi and Ring 2011, ch. 5, "relative to center"), centimetres at
// the eye and well under a metre at 1,000 km.
//
// Shading: the month's Blue Marble colour (NASA, 2004 monthly composites; the sim date's nearest month) as albedo, per
// pixel normals from the terrain tile (a 65 x 65 normal map made on the GPU when the tile arrives), the Sun's shadow from a
// horizon test along the Sun over the tile and its ancestors (Max 1988, evaluated per tile when the Sun moves), the sky,
// water (the MODIS/SRTM water mask) as a level surface reflecting the sky by Fresnel (Schlick 1994) with the Sun's and
// Moon's glint (Cox and Munk 1954 slopes), the night side's city lights from VIIRS (Black Marble radiance converted to
// luminance: world/nightlights.js), the clouds' shadows, the aerial perspective. One instanced draw for every node.
import { program } from "../render.js";
import { COMMON_GLSL } from "../gfx/shading.js";
import { GRID, POSTS, IMG, GUTTER, CONTENT, AUX, bounds, size, inAncestor, parent as parentOf, key } from "../world/tiles.js";
import { ecef, select, tileBounds, frustumPlanes, morphRange, A } from "../world/lod.js";
import { createTileArray } from "../world/texpool.js";
import { createConus, geoidHeight } from "../world/conus.js";
import { NIGHT_LUMINANCE_PER_RADIANCE } from "../world/nightlights.js";

const RAD = Math.PI / 180;
/**
 * Per tier: pixels per texel accepted before a finer level is wanted (tau, as the regions' imagery bias, gfx/quality.js);
 * the node cap (tau grows until the selection fits); GPU layers of colour (added to the shared photo array), night,
 * terrain (heights and normals each); the CPU pack cache; fetches in flight; upload milliseconds a frame. Low and medium
 * are bounded to add about 19 and 21 MB of GPU memory (README, "The continental world": the table).
 */
export const GLOBE_TIERS = {
  low: { tau: 2.5, nodes: 128, color: 32, aux: 48, terrain: 128, cpuMB: 16, inFlight: 4, uploadMs: 2 },
  medium: { tau: 1.5, nodes: 128, color: 40, aux: 48, terrain: 128, cpuMB: 24, inFlight: 6, uploadMs: 2.5 },
  high: { tau: 1.0, nodes: 384, color: 192, aux: 192, terrain: 384, cpuMB: 48, inFlight: 8, uploadMs: 4 },
};
/**
 * In a region's frame (on and near a region: the region draws its own ground, the base only the far ring round it) the
 * base keeps small arrays and at most `quota` layers of the shared photo array, on every tier: the memory a region's
 * view had before the base came (README, "The continental world": GPU memory) is not raised. Leaving the region's
 * frame, the arrays are made again at the tier's size (one stall and a restream, at the frame switch's 150 km). `color`:
 * the photo array is made this much smaller (memory); `quota`: the most of it the base holds in a region's frame.
 */
export const GLOBE_REGION = { nodes: 44, terrain: 48, aux: 16, color: 8, quota: 12 };
const SKIRT = 0.004;              // skirt depth as a fraction of the node's size (m), CHOSEN: deeper than any crack seen

const VS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
in vec3 a_grid;                       // column, row (0..32), skirt (0 or 1)
in vec4 i_c;                          // node centre relative to the eye (scene axes, m); level
in vec4 i_m;                          // position layer, morph start, morph end, fade (1 = parent's mesh)
in vec4 i_h; in vec4 i_hp;            // terrain layer and its window (ox, oy, s) in the tile; the parent's
in vec4 i_k; in vec4 i_kp;            // colour layer and window; the parent's
in vec4 i_a;                          // aux layer and window
in vec4 i_g;                          // north (rad), west (rad), size (rad), node size (m)
uniform mat4 u_vp;                    // view-projection without the eye's translation (camera-relative)
uniform mat3 u_toScene;               // ECEF to scene axes
uniform vec4 u_limb;                  // ellipsoid centre relative to the eye (scene, m) and radius; 0 disables the limb
uniform highp sampler2DArray u_pos;   // node vertex positions relative to the node centre (ECEF, m)
uniform highp sampler2DArray u_hgt;   // terrain tiles, 24-bit heights in RGB
uniform float u_k;                    // terrestrial refraction (observer mode), 0 in flight
out vec3 v_rel; out vec3 v_bent; out vec3 v_geo; out float v_morph; out float v_texel; out vec2 v_uv;
out vec3 v_nst; out vec3 v_nstp; out vec3 v_cst; out vec3 v_cstp; out vec3 v_ast;
float decode(vec3 c) { vec3 v = floor(c * 255.0 + 0.5); return (v.r * 65536.0 + v.g * 256.0 + v.b) / ${4.0.toFixed(1)} - 1000.0; }
float heightAt(vec4 m, vec2 u) {
  vec2 p = (m.yz + u * m.w) * ${(POSTS - 1).toFixed(1)};
  vec2 p0 = clamp(floor(p), vec2(0.0), vec2(${(POSTS - 2).toFixed(1)})); vec2 t = clamp(p - p0, 0.0, 1.0);
  int L = int(m.x + 0.5); ivec2 a = ivec2(p0);
  float h00 = decode(texelFetch(u_hgt, ivec3(a, L), 0).rgb), h10 = decode(texelFetch(u_hgt, ivec3(a + ivec2(1, 0), L), 0).rgb);
  float h01 = decode(texelFetch(u_hgt, ivec3(a + ivec2(0, 1), L), 0).rgb), h11 = decode(texelFetch(u_hgt, ivec3(a + ivec2(1, 1), L), 0).rgb);
  return mix(mix(h00, h10, t.x), mix(h01, h11, t.x), t.y);
}
vec3 st(vec4 m, vec2 u, float img, float gutter) { return vec3((gutter + (m.yz + u * m.w) * (img - 2.0 * gutter)) / img, m.x); }
void main() {
  ivec2 g = ivec2(a_grid.xy + 0.5);
  ivec2 gt = g - (g & ivec2(1));                     // the coarser grid's vertex this one slides to (CDLOD)
  int P = int(i_m.x + 0.5);
  vec3 p0 = texelFetch(u_pos, ivec3(g, P), 0).xyz, p1 = texelFetch(u_pos, ivec3(gt, P), 0).xyz;
  float dist = length(i_c.xyz + u_toScene * p0);
  float k = max(clamp((dist - i_m.y) / max(i_m.z - i_m.y, 1.0), 0.0, 1.0), i_m.w);
  vec3 pl = mix(p0, p1, k);
  vec2 u0 = vec2(g) / ${(GRID - 1).toFixed(1)}, u1 = vec2(gt) / ${(GRID - 1).toFixed(1)}, u = mix(u0, u1, k);
  float lat = i_g.x - u.y * i_g.z, lon = i_g.y + u.x * i_g.z;
  vec3 up = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  float h = mix(heightAt(i_h, u0), heightAt(i_hp, u1), k);
  // Coarse posts from altitude read as terraces. Keep a little relief so coasts still have form.
  if (u_limb.w > 1000.0) h *= 0.22;
  if (a_grid.z > 0.5) h -= ${SKIRT} * i_g.w;
  vec3 rel = i_c.xyz + u_toScene * (pl + up * h);
  v_rel = rel; v_geo = vec3(lat, lon, h); v_morph = k; v_uv = u;
  v_texel = i_g.w * i_k.w / ${CONTENT}.0;        // metres a texel of the colour this node shows (its own or an ancestor's)
  v_nst = vec3((i_h.yz + u * i_h.w) * ${((POSTS - 1) / POSTS).toFixed(6)} + ${(0.5 / POSTS).toFixed(6)}, i_h.x);
  v_nstp = vec3((i_hp.yz + u * i_hp.w) * ${((POSTS - 1) / POSTS).toFixed(6)} + ${(0.5 / POSTS).toFixed(6)}, i_hp.x);
  v_cst = st(i_k, u, ${IMG}.0, ${GUTTER}.0); v_cstp = st(i_kp, u, ${IMG}.0, ${GUTTER}.0); v_ast = st(i_a, u, ${AUX.size}.0, ${AUX.gutter}.0);
  // A coarse tile's edge is a chord, so from altitude the limb is a staircase of notches. Distant
  // vertices are pushed out past the tangent; the fragment shader cuts them back to the ellipsoid.
  vec3 bent = rel;
  if (u_limb.w > 1000.0) {
    vec3 radial = rel - u_limb.xyz;
    float span = i_g.z * 0.03125;
    float puff = u_limb.w * span * span * 0.30;
    float far = smoothstep(20000.0, 80000.0, length(rel));
    bent += radial * (puff * far / max(length(radial), 1.0));
  }
  v_bent = bent;
  bent.y += u_k * dot(rel.xz, rel.xz) / (2.0 * 6371000.0);
  gl_Position = u_vp * vec4(bent, 1.0);
}`;

const FS = `#version 300 es
precision highp float; precision highp sampler2DArray;
in vec3 v_rel; in vec3 v_bent; in vec3 v_geo; in float v_morph; in float v_texel; in vec2 v_uv;
in vec3 v_nst; in vec3 v_nstp; in vec3 v_cst; in vec3 v_cstp; in vec3 v_ast;
${COMMON_GLSL}
uniform highp sampler2DArray u_nrm; uniform highp sampler2DArray u_col; uniform highp sampler2DArray u_aux;
uniform mat3 u_toScene;
uniform vec4 u_hole;                  // a region's extent (south, west, north, east, radians) the region draws itself
uniform vec4 u_hole2;                 // a second one (a region's far field), or empty
uniform vec3 u_albedo;                // linear gain of the satellite colour to albedo (bake calibration), night on (0/1)
uniform vec4 u_night;                 // luminance (cd/m2) per nW cm-2 sr-1; code scale; L0; Lsat
uniform vec4 u_seam;                  // the region whose photo this colour meets (south, west, north, east, radians)
uniform vec4 u_seamMatch;             // the colour's gain at the region's edge (rgb, bake/conus.py seam_correction), fade (m)
uniform vec3 u_skyG[32];              // sky illuminance on level ground at sea level (lux), Sun at -18 + 108 (i / 31)^2 deg
uniform float u_debug;                // 1: the water mask alone, white on black (landmarks_conus.py); 2: flat green (holes)
uniform vec4 u_groundLight;           // the Sun's illuminance above the atmosphere (lux), and the Moon's and glow's sky (rgb)
uniform vec4 u_limb;                  // ellipsoid centre relative to the eye (scene, m) and radius; 0 below the limb pass
uniform sampler2D u_hi;               // Blue Marble mosaic (NASA GIBS), web mercator, for the altitude pass
uniform vec4 u_hiBox;                 // west lon, north mercator, east lon, south mercator
uniform float u_hiOn;
out vec4 o;
// The light on the ground where it is, not at the eye: from 24 km the eye's Sun is nearly the one above the atmosphere
// and its sky is dark, while ground a few hundred km off sees its own Sun altitude through its own air mass (the
// transmittance table) and the sky of its own altitude (the light model at sea level, tabulated by Sun altitude).
vec3 groundSky(float muS) {
  float x = 31.0 * sqrt(clamp((degrees(asin(clamp(muS, -1.0, 1.0))) + 18.0) / 108.0, 0.0, 1.0));
  int i = min(int(floor(x)), 30);
  return mix(u_skyG[i], u_skyG[i + 1], x - float(i)) + u_groundLight.yzw;
}
float beckmann(float tan2, float s2) { return exp(-tan2 / s2) / (M_PI * s2); }
bool inside(vec4 r, vec2 ll) { return ll.x > r.x && ll.x < r.z && ll.y > r.y && ll.y < r.w; }
void main() {
  // From altitude the region mesh is not drawn, so the globe keeps the ground under the aircraft.
  if (u_limb.w < 1000.0 && (inside(u_hole, v_geo.xy) || inside(u_hole2, v_geo.xy))) discard;
  float glow = 0.0;
  if (u_limb.w > 1000.0) {
    vec3 rd = normalize(v_bent);
    vec3 oc = u_limb.xyz;
    float b = dot(rd, oc);
    float disc = b * b - (dot(oc, oc) - u_limb.w * u_limb.w);
    if (disc < 0.0) discard;
    float alpha = acos(clamp(b / max(length(oc), 1.0), -1.0, 1.0));
    float alphaL = asin(clamp(u_limb.w / max(length(oc), 1.0), 0.0, 1.0));
    glow = 1.0 - smoothstep(0.0, 0.008, alphaL - alpha);
  }
  float lat = v_geo.x, lon = v_geo.y;
  vec3 east = u_toScene * vec3(-sin(lon), cos(lon), 0.0);
  vec3 north = u_toScene * vec3(-sin(lat) * cos(lon), -sin(lat) * sin(lon), cos(lat));
  vec3 up = u_toScene * vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
  vec4 nt = mix(texture(u_nrm, v_nst), texture(u_nrm, v_nstp), v_morph);
  vec2 ne = nt.rg * 2.0 - 1.0;
  vec3 n = normalize(east * ne.x + north * ne.y + up * sqrt(max(1.0 - dot(ne, ne), 0.0)));
  float dist = length(v_rel);
  float foot = length(vec2(length(dFdx(v_rel)), length(dFdy(v_rel))));
  // A minified normal map aliases into dark speckle. Fade it to vertical, and from altitude drop it:
  // a 65-texel map over a kilometre-wide pixel is noise, not relief.
  float nPix = max(length(dFdx(v_nst.xy)), length(dFdy(v_nst.xy))) * ${POSTS.toFixed(1)};
  float nKeep = (1.0 - smoothstep(0.6, 2.2, nPix)) * (1.0 - smoothstep(12000.0, 50000.0, dist));
  n = normalize(mix(up, n, nKeep));
  // Mip by the pixel's footprint. From the high limb pass the colour's four levels still leave a texel
  // or two a pixel at the limb, which reads as speckle, so those samples are a wide average of the
  // coarsest level: soft geographic patches, not the imagery's grain. The relief goes too.
  float screenLod = log2(max(foot / max(v_texel, 1.0), 1.0));
  float lod = clamp(screenLod, 0.0, 3.0);
  // From altitude a fine tile meets a coarser neighbour on a hard curve. Fade the outer edge to the
  // parent, which is what that neighbour shows, so the boundary is continuous instead of a seam.
  float edge = u_limb.w > 1000.0 ? smoothstep(0.0, 0.10, min(min(v_uv.x, 1.0 - v_uv.x), min(v_uv.y, 1.0 - v_uv.y))) : 1.0;
  // v_texel is the mesh posting, far finer than the colour tile, so a lod from it blurs a whole lake
  // into one mip texel. The colour coordinate's own derivatives are the right lod, and the parent
  // mix is the coarse tile the view is trying to leave behind.
  vec4 col = u_limb.w > 1000.0 ? texture(u_col, v_cst) : mix(textureLod(u_col, v_cst, lod), textureLod(u_col, v_cstp, lod), mix(1.0, v_morph, edge));
  vec3 colour = col.rgb;
  // Level 4 is about 5 km a texel. From 75,000 ft that is a block. The mosaic is Blue Marble at
  // about 1 km (NASA GIBS), in the same sRGB the calibration below linearises.
  if (u_hiOn > 0.5 && u_limb.w > 1000.0) {
    float merc = 0.5 - log((1.0 + sin(lat)) / max(1.0 - sin(lat), 1e-4)) / 12.566371;
    float hu = (lon - u_hiBox.x) / (u_hiBox.z - u_hiBox.x);
    float hv = (u_hiBox.w - merc) / (u_hiBox.w - u_hiBox.y);
    if (hu > 0.0 && hu < 1.0 && hv > 0.0 && hv < 1.0) colour = textureLod(u_hi, vec2(hu, hv), 0.0).rgb;
  }
  vec4 aux = texture(u_aux, v_ast);
  float water = smoothstep(0.35, 0.65, col.a);       // the colour tile's alpha: the water mask (bake/conus.py)
  if (u_debug > 1.5) { o = vec4(0.0, 0.4, 0.0, 1.0); return; }                          // ?globe=coverage (holes_conus.py)
  if (u_debug > 0.5) { o = vec4(vec3(step(0.5, water) * 1000.0), 1.0); return; }         // ?globe=water (landmarks_conus.py)
  // Blue Marble's linear colour to albedo: 2 c / (1 + c) (bake/conus.py bmng_albedo, CHOSEN calibration), and near a
  // region the low-frequency match to its photo (bake/conus.py seam_correction), fading out over u_seamMatch.w.
  vec3 albedo = 2.0 * colour / (1.0 + colour) * u_albedo.x;
  // Blue Marble tiles are sRGB. The calibration 2c/(1+c) (bake/conus.py bmng_albedo) is on the
  // linear colour. On the encoded bytes it lifts mid greens and turns lake water teal.
  if (u_limb.w > 1000.0) {
    vec3 lo = colour / 12.92;
    vec3 hi = pow(max((colour + 0.055) / 1.055, vec3(0.0)), vec3(2.4));
    vec3 lin = mix(lo, hi, step(vec3(0.04045), colour));
    albedo = 2.0 * lin / (1.0 + lin) * u_albedo.x;
  }
  if (u_seamMatch.w > 0.0) {
    float dn = max(max(u_seam.x - lat, lat - u_seam.z), 0.0) * 6371000.0, de = max(max(u_seam.y - lon, lon - u_seam.w), 0.0) * 6371000.0 * cos(lat);
    albedo *= mix(vec3(1.0), u_seamMatch.rgb, 1.0 - smoothstep(0.0, u_seamMatch.w, length(vec2(dn, de))));
  }
  // Where the satellite colour is magnified (a texel over several pixels), its blur reads as fog: soft
  // patches from the detail noise, anchored to the ground (ILLUSTRATIVE). The wavelength is kept to a few
  // pixels and the sample takes that footprint's mip: from altitude the base level is a few metres a texel
  // and aliases to a tiled speckle. Amplitudes CHOSEN, fading in from 2 to 8 pixels a colour texel.
  vec2 q = vec2(lon * cos(lat), lat) * 6371000.0;
  vec2 qdx = dFdx(q), qdy = dFdy(q);
  // Gone once a pixel covers more than a few tens of metres: the octaves are then finer than the land.
  float mag = smoothstep(2.0, 8.0, v_texel / max(foot, 1e-3)) * (1.0 - water) * (1.0 - smoothstep(4000.0, 20000.0, dist));
  if (mag > 0.0) {
    float s1 = max(v_texel * 0.33, foot * 3.0), s2 = max(v_texel * 0.11, foot * 6.0);
    vec4 d1 = textureGrad(u_detail, q / s1 + 0.37, qdx / s1, qdy / s1);
    vec4 d2 = textureGrad(u_detail, q / s2 + 0.71, qdx / s2, qdy / s2);
    albedo *= 1.0 + mag * ((d1.r - 0.5) * 0.22 + (d2.g - 0.5) * 0.12);
    vec2 g = vec2(d1.b - 0.5, d1.a - 0.5) * 0.10 * mag;
    n = normalize(n + east * g.x + north * g.y);
  }
  if (u_limb.w > 1000.0) {
    float Y = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
    float farC = smoothstep(25000.0, 280000.0, dist);
    // A light pull toward grey takes the yellow out of the far haze. Snow, forest and water stay apart.
    if (eclGeom.w > 0.5) albedo = mix(albedo, vec3(Y), mix(0.12, 0.22, farC));
    // Dark navy where the pixel itself is blue. The level-4 water mask is a block at this scale.
    float blue = albedo.b - max(albedo.r, albedo.g);
    albedo = mix(albedo, vec3(0.012, 0.028, 0.050), smoothstep(0.006, 0.045, blue));
  }
  vec3 p = eyeT.xyz + v_rel;
  // The horizon-shadow channel is the normal map's blue, and that map has no mips. From altitude a
  // pixel covers many of its texels and the channel aliases to dark speckle. Hills don't read there.
  float shadow = u_limb.w > 1000.0 ? 1.0 : nt.b;
  float muS = dot(up, sunDir.xyz), cs = cloudShadow(p, sunDir.xyz);
  // On the ellipsoid, not the tile's chord. A coarse tile is a flat facet, and the shadow cone
  // cuts each facet in a straight line, so the umbra came out a polygon. Lat/lon reconstructs
  // the same ground point on every tile.
  vec3 pE = p;
  if (u_limb.w > 1000.0) {
    vec3 nE = vec3(cos(v_geo.x) * cos(v_geo.y), cos(v_geo.x) * sin(v_geo.y), sin(v_geo.x));
    pE = eyeT.xyz + u_limb.xyz + u_toScene * (nE * 6371000.0);
  }
  // The Moon's parallax (gfx/eclipse.js). Outside an eclipse eclipseOpen is 1 and this is the uneclipsed beam, as before.
  float eOpen = eclipseOpen(pE);
  float shownSun = eclipseShown(eOpen);
  float amb = eclGeom.w > 0.5 ? 1.0 - smoothstep(0.0, 0.55, eOpen) : 0.0;
  vec3 sunG = u_groundLight.x * transmittanceTo(u_trans, RG + max(v_geo.z, 0.0) * 0.001, muS) * shownSun;
  vec3 skyG = groundSky(muS);
  if (u_limb.w > 1000.0 && eclGeom.w > 0.5) {
    // The hole is the sun's falloff and nothing else. A daylight fill here, under an exposure
    // set for the lit ground, is why the core read as a darker green instead of black.
    float fall = eclipseFalloff(pE);
    shownSun = fall * eclipseShown(1.0) * 0.50;
    sunG = u_groundLight.x * transmittanceTo(u_trans, RG + max(v_geo.z, 0.0) * 0.001, muS) * shownSun;
    amb = 1.0 - fall;
    skyG *= fall;
  } else if (eclGeom.w > 0.5) {
    // The cockpit pass. The umbral sky, so the ground goes dark grey rather than a lit photograph.
    // eclipseShown's cap tracks the exposure, which would leave the penumbra daylight-bright.
    skyG = mix(skyG * (1.0 - amb), umbraE.rgb * 4.0, amb);
    if (atmo.x < 8000.0) {
      sunG *= 0.05;
      // Brown albedo under this exposure reads as dirt. Slate blue-grey, with the texture kept.
      float Yg = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
      albedo = mix(albedo, Yg * vec3(0.74, 0.84, 0.96), 0.62);
    }
  }
  vec3 nUp = vec3(dot(n, up));
  vec3 down = (sunG * max(muS, 0.0) * cs + moonE.rgb * max(dot(moonDir.xyz, up), 0.0) + skyG) * skyE.w;
  vec3 E = sunG * max(dot(n, sunDir.xyz), 0.0) * shadow * cs + moonE.rgb * max(dot(n, moonDir.xyz), 0.0)
         + skyG * (0.5 + 0.5 * nUp) + down * (0.5 - 0.5 * nUp);
  vec3 L = albedo / M_PI * E;
  // From orbit the water mask is a few texels wide and the procedural water replaces the
  // satellite blue with flat blobs. Blue Marble already carries the lake colour.
  if (water > 0.0 && u_limb.w < 1000.0) {
    vec3 V = normalize(-v_rel);
    float c = clamp(dot(up, V), 0.0, 1.0);
    float Fr = 0.02 + 0.98 * pow(1.0 - c, 5.0);
    vec3 R = reflect(-V, up);
    vec3 sky = skyLookup(normalize(R + up * max(0.002 - dot(R, up), 0.0))) / max(exposure(), 1e-9);
    float s2 = 0.003 + 0.00512 * 2.0;       // Cox and Munk (1954), U = 2 m/s (CHOSEN)
    vec3 Hs = normalize(sunDir.xyz + V), Hm = normalize(moonDir.xyz + V);
    float ts = max(dot(Hs, up), 1e-3), tm = max(dot(Hm, up), 1e-3);
    // Toksvig: a glint narrower than the pixel aliases. Widen by the half-vector's screen derivative,
    // and by the footprint once a texel covers tens of metres (the distant lake stops shimmering).
    float sSun = s2 + dot(vec2(dFdx(ts), dFdy(ts)), vec2(dFdx(ts), dFdy(ts))) / max(ts * ts, 1e-3);
    float sMoon = s2 + dot(vec2(dFdx(tm), dFdy(tm)), vec2(dFdx(tm), dFdy(tm))) / max(tm * tm, 1e-3);
    float lod = smoothstep(40.0, 300.0, foot);
    sSun = mix(sSun, max(sSun, 0.12), lod); sMoon = mix(sMoon, max(sMoon, 0.12), lod);
    float gs = beckmann((1.0 - ts * ts) / (ts * ts), sSun) / (4.0 * ts * ts * ts * ts * max(c, 0.02)) * Fr;
    float gm = beckmann((1.0 - tm * tm) / (tm * tm), sMoon) / (4.0 * tm * tm * tm * tm * max(c, 0.02)) * Fr;
    vec3 glint = sunG * gs * step(0.0, dot(sunDir.xyz, up) + 0.01) * shadow * cs + moonE.rgb * gm * step(0.0, dot(moonDir.xyz, up) + 0.01);
    vec3 body = vec3(0.004, 0.010, 0.012) * E / M_PI;
    L = mix(L, sky * Fr + glint + body * (1.0 - Fr), water);
  }
  // City lights (VIIRS DNB radiance, world/nightlights.js), on after dusk like the region's lights.
  if (atmo.w > 0.0) {
    float code = floor(aux.r * 255.0 + 0.5);
    float rad = code >= 255.0 ? u_night.w : u_night.z * (exp(aux.r * 255.0 / 254.0 * log(1.0 + u_night.w / u_night.z)) - 1.0);
    L += vec3(1.0, 0.72, 0.45) * rad * u_night.x * atmo.w * (1.0 - water);
  }
  vec3 shown;
  if (u_limb.w > 1000.0) {
    vec4 a = aerialRel(v_rel);
    float open = eclGeom.w > 0.5 ? 1.0 - amb : 1.0;
    float path = max(dist, 0.0);
    float air = 1.0 - exp(-path / 140000.0);
    // Zero transmittance in the core. Flooring it was the green hole. Outside, the table's
    // transmittance can be near zero (the eye is in the umbra), so the lit ground keeps a floor.
    float trans = mix(0.0, max(a.a, 0.70), open);
    // eclipseShown divides by the exposure, so this grade is the lit ground's display scale
    // and the core (open 0, fall 0) stays black. 0.40 puts sunlit snow near the middle of
    // the tone curve. Daylight is not graded.
    float grade = eclGeom.w > 0.5 ? mix(1.0, 0.40, open) : 1.0;
    shown = L * exposure() * trans * mix(1.0, 0.98, air) * grade;
    // A thin veil on the longest paths only. A heavier one turned the far sunlit rim into a grey smear.
    vec3 haze = vec3(0.70, 0.76, 0.82) * (0.015 + 0.05 * smoothstep(360000.0, 900000.0, path));
    shown = mix(shown, haze, eclGeom.w > 0.5 ? clamp(air * open * 0.04, 0.0, 0.045) : 0.0);
  } else {
    shown = applyAerialRel(L * exposure(), v_rel);
    // Same slate floor as the terrain, for the far ground the globe still draws.
    if (eclGeom.w > 0.5 && atmo.x < 8000.0) {
      float Ys = dot(shown, vec3(0.2126, 0.7152, 0.0722));
      shown = mix(shown, Ys * vec3(0.42, 0.58, 0.95), 0.88) + vec3(0.003, 0.010, 0.026);
    }
  }
  if (glow > 0.001) {
    vec3 gcol;
    if (atmo.x > 18000.0) {
      float el = asin(clamp(toLocal(normalize(v_bent)).y, -1.0, 1.0));
      gcol = rayleighLimb(atmo.x, el) * exposure() * (eclGeom.w > 0.5 ? 52.5 : 1.0);
    } else if (eclGeom.w > 0.5) gcol = umbraSkyRad(0.0) * exposure();
    else gcol = skyLookup(normalize(v_bent));
    shown = mix(shown, gcol, glow);
  }
  o = finish(shown, 1.0);
}`;

// The normal map of a terrain tile (and its Sun shadow, blue), drawn into the normal array's layer when the tile
// arrives and again when the Sun has moved: central differences of the heights over one post (one-sided at the edges),
// in the tile's local east-north-up frame.
const NORMAL_VS = `#version 300 es
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const NORMAL_FS = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DArray;
uniform highp sampler2DArray u_hgt;
uniform ivec4 u_layers;               // own layer, parent's, grandparent's, great-grandparent's (-1 none)
uniform vec4 u_win1; uniform vec4 u_win2; uniform vec4 u_win3;   // this tile's window (ox, oy, s) in each ancestor
uniform vec4 u_geo;                   // north (deg), west (deg), size (deg), 0
uniform vec3 u_sun;                   // the Sun's direction in the tile's east, north, up (at its centre)
uniform float u_sunR;
out vec4 o;
float decode(vec3 c) { vec3 v = floor(c * 255.0 + 0.5); return (v.r * 65536.0 + v.g * 256.0 + v.b) / 4.0 - 1000.0; }
float H(int L, ivec2 a) { return decode(texelFetch(u_hgt, ivec3(clamp(a, ivec2(0), ivec2(${POSTS - 1})), L), 0).rgb); }
float Hbil(int L, vec2 p) {
  vec2 p0 = clamp(floor(p), vec2(0.0), vec2(${(POSTS - 2).toFixed(1)})); vec2 t = clamp(p - p0, 0.0, 1.0); ivec2 a = ivec2(p0);
  return mix(mix(H(L, a), H(L, a + ivec2(1, 0)), t.x), mix(H(L, a + ivec2(0, 1)), H(L, a + ivec2(1, 1)), t.x), t.y);
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  int L = u_layers.x;
  float d = u_geo.z / ${(POSTS - 1).toFixed(1)};
  float lat = radians(u_geo.x - float(at.y) * d);
  float mN = 111132.954 * d, mE = 111319.49 * d * cos(lat);
  ivec2 xm = ivec2(max(at.x - 1, 0), at.y), xp = ivec2(min(at.x + 1, ${POSTS - 1}), at.y);
  ivec2 ym = ivec2(at.x, max(at.y - 1, 0)), yp = ivec2(at.x, min(at.y + 1, ${POSTS - 1}));
  float de = (H(L, xp) - H(L, xm)) / (float(xp.x - xm.x) * mE);
  float dn = -(H(L, yp) - H(L, ym)) / (float(yp.y - ym.y) * mN);     // rows run south
  vec3 n = normalize(vec3(-de, -dn, 1.0));
  // The Sun's shadow: the steepest horizon along the Sun's azimuth, over this tile (16 steps of one post) and over two
  // ancestors (8 steps each at their spacing): out to 8 and then 32 tile widths' worth of posts at the coarse levels.
  float vis = 1.0;
  if (u_sun.z > -0.05) {
    vec2 hor = vec2(u_sun.x, -u_sun.y);             // in posts: +x east, +y south
    float lh = length(hor);
    if (lh > 1e-4) {
      vec2 dir = hor / lh; float tanS = u_sun.z / lh;
      float h0 = H(L, at) + 2.0, worst = -10.0;
      vec2 p = vec2(at);
      float metres = mix(mN, mE, abs(dir.x));
      for (int k = 1; k <= 16; k++) {
        vec2 q = p + dir * float(k) * 1.5;
        if (q.x < 0.0 || q.y < 0.0 || q.x > ${(POSTS - 1).toFixed(1)} || q.y > ${(POSTS - 1).toFixed(1)}) break;
        float dd = float(k) * 1.5 * metres;
        worst = max(worst, (Hbil(L, q) - dd * dd / 12742000.0 - h0) / dd);
      }
      for (int a = 1; a <= 3; a++) {
        int AL = a == 1 ? u_layers.y : a == 2 ? u_layers.z : u_layers.w;
        if (AL < 0) continue;
        vec4 w = a == 1 ? u_win1 : a == 2 ? u_win2 : u_win3;
        vec2 base = (w.xy + (vec2(at) / ${(POSTS - 1).toFixed(1)}) * w.z) * ${(POSTS - 1).toFixed(1)};
        float scale = 1.0 / w.z;                     // this tile's posts per ancestor post
        for (int k = 2; k <= 9; k++) {
          vec2 q = base + dir * float(k);
          if (q.x < 0.0 || q.y < 0.0 || q.x > ${(POSTS - 1).toFixed(1)} || q.y > ${(POSTS - 1).toFixed(1)}) break;
          float dd = float(k) * metres * scale;
          worst = max(worst, (Hbil(AL, q) - dd * dd / 12742000.0 - h0) / dd);
        }
      }
      float soft = u_sunR + 0.01;
      vis = smoothstep(-soft, soft, atan(tanS) - atan(worst));
    }
  } else vis = 0.0;
  o = vec4(0.5 + 0.5 * n.x, 0.5 + 0.5 * n.y, vis, 1.0);
}`;

/** The grid mesh shared by every node: 33 x 33 vertices and a skirt round the edge. */
function gridMesh() {
  const verts = [], idx = [];
  const N = GRID;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) verts.push(c, r, 0);
  for (let r = 0; r + 1 < N; r++) for (let c = 0; c + 1 < N; c++) {
    const a = r * N + c, b = a + 1, d = a + N, e = d + 1;
    idx.push(a, d, b, b, d, e);
  }
  const edge = [];
  for (let c = 0; c < N; c++) edge.push([c, 0]);
  for (let r = 1; r < N; r++) edge.push([N - 1, r]);
  for (let c = N - 2; c >= 0; c--) edge.push([c, N - 1]);
  for (let r = N - 2; r >= 1; r--) edge.push([0, r]);
  const base = verts.length / 3;
  for (const [c, r] of edge) verts.push(c, r, 1);
  edge.forEach(([c, r], k) => {
    const n = (k + 1) % edge.length, v0 = r * N + c, v1 = edge[n][1] * N + edge[n][0];
    idx.push(v0, base + k, v1, v1, base + k, base + n);
  });
  return { verts: new Float32Array(verts), idx: new Uint16Array(idx), vertices: verts.length / 3, triangles: idx.length / 3 };
}

/** Node vertex positions: the ellipsoid points of every other post, relative to the node's centre (double, then float). */
export function nodePositions(z, x, y) {
  const b = bounds(z, x, y), s = size(z);
  const cLat = (b.north + b.south) / 2, cLon = (b.west + b.east) / 2;
  const c = ecef(cLat, cLon, 0), out = new Float32Array(GRID * GRID * 4), p = [0, 0, 0];
  for (let r = 0; r < GRID; r++) for (let q = 0; q < GRID; q++) {
    ecef(b.north - s * r / (GRID - 1), b.west + s * q / (GRID - 1), 0, p);
    const o = 4 * (r * GRID + q);
    out[o] = p[0] - c[0]; out[o + 1] = p[1] - c[1]; out[o + 2] = p[2] - c[2]; out[o + 3] = 1;
  }
  return { positions: out, centre: c };
}

/**
 * `ctx`: { gl, caps, conusManifest, conusBase, tiles (tile host URL or null), scheduler, fetchBytes, tier() }.
 * The layer is drawn in two passes by render.js: the far pass (its own projection) and the near pass.
 */
export function globeLayer(ctx) {
  let impl = null, failed = null;
  const layer = {
    id: "globe", label: "Continental base (terrain, colour, water, night lights)",
    source: "NOAA NCEI ETOPO 2022; NASA Blue Marble: Next Generation (2004); NASA GIBS MODIS Terra Corrected Reflectance True Color for the flight date, the mosaic used from altitude; NASA GIBS: VIIRS Black Marble, MODIS/SRTM water mask",
    prepare(f) { impl?.prepare(f); },
    draw(f, vp) { impl?.draw(f, vp ?? f.vpRelNear); },
    heightRange: (lat, lon) => impl?.heightRange(lat, lon) ?? null,
    geoid: (lat, lon) => impl?.geoid(lat, lon) ?? 0,
    seamInside: () => impl?.seamInside() ?? null,
    settled: () => !!failed || (!!impl && impl.settled()),
    inspect: () => (impl ? impl.inspect() : { loaded: false, error: failed }),
    get data() { return impl?.data ?? null; },
  };
  const fetchBytes = ctx.fetchBytes ?? (async (url, signal) => { const r = await fetch(url, { signal }); if (!r.ok) throw new Error(url + ": " + r.status); return r.arrayBuffer(); });
  fetchBytes(ctx.conusBase + "manifest.json").then((buf) => {
    const man = JSON.parse(new TextDecoder().decode(buf));
    impl = build({ ...ctx, fetchBytes }, man);
  }).catch((err) => { failed = String(err); console.warn("continental base: " + err); });
  return layer;
}

function build(ctx, man) {
  const { gl, caps, scheduler } = ctx;
  const tierName = () => ctx.tierName?.() ?? "medium";
  const T = () => GLOBE_TIERS[tierName()] ?? GLOBE_TIERS.medium;
  const decode = (buf) => createImageBitmap(new Blob([buf], { type: "image/webp" }), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const { createByteCache } = ctx.streamModule;
  const byteCache = createByteCache(T().cpuMB * 1048576);
  const data = createConus({ manifest: man, base: ctx.conusBase, tiles: ctx.tiles, fetchBytes: ctx.fetchBytes, decode, cache: byteCache });
  const prog = program(gl, VS, FS), U = prog.uniforms;
  const hiTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, hiTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([40, 48, 36]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  // About 1 km a pixel over a 26 degree box, fetched once per region. Unit 8 is the land-cover
  // sampler; this pass does not read it, and the terrain pass rebinds it. Only bound while the
  // mosaic is on, which is the altitude pass, where that terrain is not drawn.
  const hires = { on: 0, box: new Float32Array(4), key: "", busy: false, failed: "" };
  function requestHires(lat, lon) {
    const key = Math.round(lat / 2) + ":" + Math.round(lon / 2);
    if (hires.busy || hires.key === key || hires.failed === key) return;
    hires.busy = true;
    // MODIS Terra corrected reflectance for the flight's day: the real snow and the real clouds.
    // Blue Marble ignores a date and is one summer composite. The box is wide enough to reach
    // the horizon (about 13 degrees from this eye); z=8 of that span is over the tile cap and
    // past the texture size. z=7 is about a kilometre a pixel. Local pages fetch GIBS (CORS *).
    // Production fetches the same tiles through /gibs, which the Worker caches.
    const Z = 7, n = 2 ** Z, span = 13;
    const west = lon - span, east = lon + span, south = Math.max(-55, lat - span), north = Math.min(72, lat + span);
    const x0 = Math.max(0, Math.floor((west + 180) / 360 * n));
    const x1 = Math.min(n, Math.ceil((east + 180) / 360 * n));
    const yOf = (la) => { const s = Math.sin(la * Math.PI / 180); return (1 - Math.log((1 + s) / (1 - s)) / (2 * Math.PI)) / 2 * n; };
    const yNorth = Math.max(0, Math.floor(yOf(north)));
    const ySouth = Math.min(n, Math.ceil(yOf(south)));
    const tw = x1 - x0, th = ySouth - yNorth;
    if (tw < 1 || th < 1 || tw * th > 140) { hires.busy = false; hires.failed = key; return; }
    const day = (new URLSearchParams(location.search).get("t") || "").slice(0, 10);
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(day);
    const local = location.hostname === "127.0.0.1" || location.hostname === "localhost";
    const canvas = document.createElement("canvas");
    canvas.width = tw * 256; canvas.height = th * 256;
    const g2 = canvas.getContext("2d");
    const jobs = [];
    for (let y = yNorth; y < ySouth; y++) for (let x = x0; x < x1; x++) jobs.push([x, y]);
    const load = ([x, y]) => new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => { g2.drawImage(img, (x - x0) * 256, (y - yNorth) * 256); resolve(true); };
      img.onerror = () => resolve(false);
      const tile = Z + "/" + y + "/" + x;
      img.src = dated
        ? (local
          ? "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/" + day + "/GoogleMapsCompatible_Level9/" + tile + ".jpg"
          : "/gibs/" + day + "/" + tile + ".jpg")
        : "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_NextGeneration/default/GoogleMapsCompatible_Level8/" + tile + ".jpeg";
    });
    (async () => {
      let ok = 0;
      try {
        for (let i = 0; i < jobs.length; i += 8) ok += (await Promise.all(jobs.slice(i, i + 8).map(load))).filter(Boolean).length;
        if (ok > jobs.length * 0.6) {
          gl.bindTexture(gl.TEXTURE_2D, hiTex);
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, canvas);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.bindTexture(gl.TEXTURE_2D, null);
          const RAD = Math.PI / 180;
          hires.box[0] = (x0 / n * 360 - 180) * RAD;
          hires.box[1] = yNorth / n;
          hires.box[2] = (x1 / n * 360 - 180) * RAD;
          hires.box[3] = ySouth / n;
          hires.on = 1;
          hires.key = key;
        } else hires.failed = key;
      } catch (err) { hires.failed = key; console.warn("modis mosaic: " + err); }
      hires.busy = false;
    })();
  }
  const nprog = program(gl, NORMAL_VS, NORMAL_FS);
  const t0 = GLOBE_TIERS.high;
  // Pools are sized for the tier the page starts on; a tier change keeps them (they are bounds, not targets).
  const tier0 = T();
  const posArr = createTileArray(gl, { size: GRID, internal: gl.RGBA32F, format: gl.RGBA, type: gl.FLOAT, layers: tier0.nodes, filter: "nearest" });
  const hgtArr = createTileArray(gl, { size: POSTS, internal: gl.RGBA8, layers: tier0.terrain, filter: "nearest" });
  const nrmArr = createTileArray(gl, { size: POSTS, internal: gl.RGBA8, layers: tier0.terrain, filter: "linear" });
  const colArr = ctx.colorArray ?? createTileArray(gl, { size: IMG, mips: 4, internal: gl.SRGB8_ALPHA8, layers: tier0.color, filter: "linear", anisotropy: caps.anisotropy });
  const auxArr = createTileArray(gl, { size: AUX.size, mips: 3, internal: gl.R8, format: gl.RED, layers: tier0.aux, filter: "linear" });
  const nrmFb = gl.createFramebuffer();
  const mesh = gridMesh();
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, mesh.verts, gl.STATIC_DRAW);
  const aGrid = gl.getAttribLocation(prog.p, "a_grid");
  gl.enableVertexAttribArray(aGrid); gl.vertexAttribPointer(aGrid, 3, gl.FLOAT, false, 12, 0);
  const INST = 32, MAXN = 1024;
  const inst = new Float32Array(MAXN * INST), instBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferData(gl.ARRAY_BUFFER, inst.byteLength, gl.DYNAMIC_DRAW);
  ["i_c", "i_m", "i_h", "i_hp", "i_k", "i_kp", "i_a", "i_g"].forEach((name, k) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, INST * 4, k * 16); gl.vertexAttribDivisor(loc, 1);
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  // Which layers each tile is in: per data kind, key -> layer (the pools own the layers).
  // Of the two monthly composites around the date, the one published deeper (the nearer when they are equal): with
  // November to level 7 and December to 5, the second half of November and the first of December both draw November.
  const month = () => {
    const a = String(ctx.month?.() ?? 11).padStart(2, "0"), b = String(ctx.monthOther?.() ?? a).padStart(2, "0");
    return data.depth("color/" + b) > data.depth("color/" + a) ? b : a;
  };
  const colorLayer = () => "color/" + (data.depth("color/" + month()) >= 0 ? month() : Object.keys(man.layers.color.months)[0]);
  // From altitude a node may draw on an ancestor's colour, so the mesh refines to the level the
  // colour actually exists at (April stops at level 4) instead of waiting for a tile that fills the quota.
  let colorFromAncestor = false;
  const resident = (layer, z, x, y) => {
    const arr = layer === "terrain" ? hgtArr : layer === "night" ? auxArr : colArr;
    // Touched when asked about: a tile the view is waiting on (a sibling set filling, a root) is not reclaimed by the
    // shared photo array's other client before the set is complete.
    return arr.pool.touch(layer + ":" + key(z, x, y)) !== undefined;
  };
  // A tile counts as in when its data is resident, or when the pyramid has no such tile (beyond the layer's depth or
  // outside its extent: the nearest resident ancestor stands in).
  const layerIn = (layer, z, x, y) => {
    if (resident(layer, z, x, y)) return true;
    const e = data.entry(layer, z, x, y);
    if (e === null) return true;
    if (colorFromAncestor && layer.startsWith("color/")) {
      for (let zz = z - 1, xx = x >> 1, yy = y >> 1; zz >= 0; zz--, xx >>= 1, yy >>= 1)
        if (resident(layer, zz, xx, yy)) return true;
    }
    return false;
  };
  const bnds = new Map();
  const boundOf = (z, x, y) => {
    const k = key(z, x, y);
    let b = bnds.get(k);
    if (!b) {
      let r = null;
      for (let zz = z, xx = x, yy = y; zz >= 0 && !r; zz--, xx >>= 1, yy >>= 1) r = data.heightRange(zz, xx, yy);
      b = tileBounds(z, x, y, r ? r[0] - 30 : -120, r ? r[1] + 30 : 6000);
      if (r || z === 0) bnds.set(k, b);
      if (bnds.size > 20000) bnds.clear();
    }
    return b;
  };
  const maxLevel = () => Math.max(data.depth("terrain") + 2, data.depth(colorLayer()), data.depth("night"));
  const ready = (z, x, y) => {
    const cl = colorLayer();
    return layerIn("terrain", z, x, y) && layerIn(cl, z, x, y) && (!nightNeeded || layerIn("night", z, x, y))
      && (data.entry("terrain", z, x, y) !== undefined) && (data.entry(cl, z, x, y) !== undefined);
  };
  // The nearest resident tile at or above (z, x, y) of a layer, as { layer, ox, oy, s }.
  function resolve(layer, z, x, y) {
    const arr = layer === "terrain" ? hgtArr : layer === "night" ? auxArr : colArr;
    for (let zz = z; zz >= 0; zz--) {
      const w = inAncestor(z, x, y, zz), l = arr.pool.touch(layer + ":" + key(zz, w.x, w.y));
      if (l !== undefined) return [l, w.ox, w.oy, w.s, zz];
    }
    return null;
  }
  // ---- Uploads ----
  const nodes = new Map();      // node key -> { posLayer, born }
  let sunKey = null, sunEnu = null, sunFrame = 0;
  function normalPass(z, x, y, layer) {
    const sun = sunEnu ? sunEnu(z, x, y) : [0, 0, 1];
    const lay = [layer, -1, -1, -1], win = [[0, 0, 1], [0, 0, 1], [0, 0, 1]];
    for (let a = 1; a <= 3 && z - a >= 0; a++) {
      const w = inAncestor(z, x, y, z - a), l = hgtArr.pool.get("terrain:" + key(z - a, w.x, w.y));
      if (l !== undefined) { lay[a] = l; win[a - 1] = [w.ox, w.oy, w.s]; }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, nrmFb);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, nrmArr.tex, 0, layer);
    gl.viewport(0, 0, POSTS, POSTS);
    gl.useProgram(nprog.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, hgtArr.tex); gl.uniform1i(nprog.uniforms.u_hgt, 0);
    gl.uniform4i(nprog.uniforms.u_layers, ...lay);
    gl.uniform4f(nprog.uniforms.u_win1, ...win[0], 0); gl.uniform4f(nprog.uniforms.u_win2, ...win[1], 0); gl.uniform4f(nprog.uniforms.u_win3, ...win[2], 0);
    const b = bounds(z, x, y);
    gl.uniform4f(nprog.uniforms.u_geo, b.north, b.west, size(z), 0);
    gl.uniform3f(nprog.uniforms.u_sun, ...sun); gl.uniform1f(nprog.uniforms.u_sunR, 0.0047);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    gl.bindVertexArray(ctx.emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  const shadowed = new Map();   // terrain layer -> sun key it was shaded for
  let colourQuota = Infinity, nightNeeded = true, aloftKeep = null;
  const uploader = (layer, z, x, y) => (bmp) => {
    const arr = layer === "terrain" ? hgtArr : layer === "night" ? auxArr : colArr;
    // In a region's frame the base gives back its own oldest colour layer before it takes another beyond its quota.
    if (arr === colArr && colArr.pool.count("color/") >= colourQuota) {
      let old = null;
      if (aloftKeep) {
        // The keep set is the colour the view draws. A tile outside it must not take a slot, or the
        // twelve layers fill with tiles the camera never sees and the ground stays a two-tile blur.
        const id = layer + ":" + key(z, x, y);
        if (!aloftKeep.has(id)) { bmp.close?.(); return false; }
        for (const k of colArr.pool.keys()) if (k.startsWith("color/") && !aloftKeep.has(k)) { old = k; break; }
      }
      if (old === null) old = colArr.oldest("color/");
      if (old === null) { bmp.close?.(); return false; }
      colArr.pool.release(old);
    }
    const l = arr.alloc(layer + ":" + key(z, x, y));
    if (l === null) { bmp.close?.(); return false; }
    arr.upload(l, bmp);
    bmp.close?.();
    if (layer === "terrain") { normalPass(z, x, y, l); shadowed.set(l, sunKey); }
    stats.uploads[layer === "terrain" ? "terrain" : layer === "night" ? "night" : "color"]++;
    return true;
  };
  // Whether a layer's array can take one more tile now: in a region's frame the base's small arrays (and its quota of
  // the photo array) fill up, and a tile they cannot hold is not asked for (the view keeps the coarser tile it has).
  const room = (layer) => {
    if (colourQuota === Infinity) return true;
    if (layer === "terrain" || layer === "night") {
      const arr = layer === "terrain" ? hgtArr : auxArr;
      return arr.pool.resident() < arr.layers || arr.oldest("") !== null;
    }
    return colArr.pool.count("color/") < colourQuota || colArr.oldest("color/") !== null;
  };
  const want = (layer, z, x, y, priority) => {
    if (resident(layer, z, x, y)) return false;
    const e = data.entry(layer, z, x, y);
    if (!e) return false;
    const id = layer + ":" + key(z, x, y);
    if (!scheduler.pending(id) && !room(layer)) return false;
    const job = scheduler.pending(id) ? null : data.job(layer, z, x, y, uploader(layer, z, x, y));
    scheduler.want(id, priority, job);
    return true;
  };

  const stats = { drawn: 0, vertices: 0, triangles: 0, levels: {}, wanted: 0, uploads: { terrain: 0, color: 0, night: 0 }, predicted: 0, culled: 0, maxLevel: 0 };
  const toScene = new Float32Array(9), m64 = new Float64Array(9);
  let limbEye = [0, 0, 0], limbR = 6371000;
  let lastEye = null, lastT = null, vel = [0, 0, 0];
  let drawList = [], count = 0;
  const hole = [1, 1, 0, 0], hole2 = [1, 1, 0, 0];
  let seamBounds = [0, 0, 0, 0], seamMatch = [1, 1, 1, 0], seamNow = null;
  let geoAt = null;

  let frameNo = 0;
  function prepare(f) {
    const fi = f.frameInfo;
    if (!fi) return;
    frameNo++;
    for (const a of [posArr, hgtArr, nrmArr, auxArr]) a.pool.tick();
    if (!ctx.colorArray) colArr.pool.tick();            // the shared photo array is ticked by render.js
    // Scene axes in ECEF: x east, y up, z south of the scene frame's origin.
    const [N, E, D] = fi.axes;
    for (let i = 0; i < 3; i++) { m64[i] = E[i]; m64[3 + i] = -D[i]; m64[6 + i] = -N[i]; }
    // toScene (column-major mat3: column j is ECEF axis j in scene axes) = rows E, -D, -N.
    for (let j = 0; j < 3; j++) { toScene[j * 3] = E[j]; toScene[j * 3 + 1] = -D[j]; toScene[j * 3 + 2] = -N[j]; }
    const toEcef = (v) => [E[0] * v[0] - D[0] * v[1] - N[0] * v[2], E[1] * v[0] - D[1] * v[1] - N[1] * v[2], E[2] * v[0] - D[2] * v[1] - N[2] * v[2]];
    const e = toEcef(f.eye64 ?? f.eye);
    const eye = [fi.origin[0] + e[0], fi.origin[1] + e[1], fi.origin[2] + e[2]];
    limbEye = eye; limbR = Math.hypot(fi.origin[0], fi.origin[1], fi.origin[2]);
    if (f.geo && Math.hypot(eye[0], eye[1], eye[2]) - limbR > 8000) requestHires(f.geo.lat, f.geo.lon);
    const axes = { right: toEcef(f.right), up: toEcef(f.up), fwd: toEcef(f.fwd) };
    // Velocity, for streaming ahead of the flight path (world/lod.js select at predicted eyes).
    const now = performance.now() / 1000;
    if (lastEye && lastT !== null && now > lastT) {
      const dt = now - lastT, v = [0, 1, 2].map((i) => (eye[i] - lastEye[i]) / dt);
      if (Math.hypot(...v) < 5000) for (let i = 0; i < 3; i++) vel[i] = vel[i] * 0.8 + v[i] * 0.2;
    }
    lastEye = eye; lastT = now;
    // The Sun in each tile's east-north-up frame (for the shadow pass): from the scene direction to ECEF.
    const sunE = toEcef(f.light.sunDir);
    const key2 = sunE.map((v) => Math.round(v * 400)).join(",");
    if (key2 !== sunKey) { sunKey = key2; }
    sunEnu = (z, x, y) => {
      const b = bounds(z, x, y), lat = (b.north + b.south) / 2 * RAD, lon = (b.west + b.east) / 2 * RAD;
      const ee = [-Math.sin(lon), Math.cos(lon), 0], nn = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
      const uu = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
      const dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
      return [dot(sunE, ee), dot(sunE, nn), dot(sunE, uu)];
    };
    // The arrays' sizes: the tier's, or the region's small ones (GLOBE_REGION).
    const region = !!f.regionLayers, want_ = region ? GLOBE_REGION : T();
    if (posArr.layers !== want_.nodes || hgtArr.layers !== want_.terrain || auxArr.layers !== want_.aux) {
      posArr.resize(want_.nodes); hgtArr.resize(want_.terrain); nrmArr.resize(want_.terrain); auxArr.resize(want_.aux); shadowed.clear();
    }
    colourQuota = region ? GLOBE_REGION.quota : Infinity;
    const tier = region ? { ...T(), nodes: GLOBE_REGION.nodes } : T(), K = 1 / f.pixel;
    const cl = colorLayer();
    data.preload("terrain"); data.preload(cl); data.preload("night");
    // By day (no lights on) the night tiles are neither waited for nor fetched; at night they are.
    nightNeeded = (f.light?.lightsOn ?? 1) > 0;
    const kinds = nightNeeded ? ["terrain", cl, "night"] : ["terrain", cl];
    const planes = frustumPlanes(axes, f.tan);
    const aloft = region && Math.hypot(eye[0], eye[1], eye[2]) - limbR > 5000;
    colorFromAncestor = aloft;
    // The node cap is a bound, not a target: a selection larger than it (a telephoto at the horizon) is made again with
    // coarser texels until it fits, so nothing is ever left out (a hole).
    let tau = tier.tau, sel = null;
    for (let k = 0; k < 6; k++) { sel = select({ eye, planes, K, tau, maxLevel: maxLevel(), bound: boundOf, ready }); if (sel.draw.length <= Math.min(MAXN, tier.nodes)) break; tau *= 1.6; }
    stats.tau = tau;
    // Colour the view actually draws. April stops at level 4, so each drawn node keeps that ancestor.
    aloftKeep = null;
    if (aloft) {
      const keep = new Set();
      for (let x = 0; x < 2; x++) keep.add(cl + ":0/" + x + "/0");
      const ranked = [];
      const cd = data.depth(cl);
      for (const nd of sel.draw) {
        const z = Math.min(nd.z, cd), d = nd.z - z, x = nd.x >> d, y = nd.y >> d;
        ranked.push({ z, x, y, dist: nd.distance, id: cl + ":" + key(z, x, y) });
      }
      ranked.sort((a, b) => a.dist - b.dist);
      const seen = new Set();
      for (const w of ranked) {
        if (keep.size >= colourQuota) break;
        if (seen.has(w.id)) continue;
        seen.add(w.id);
        keep.add(w.id);
        want(cl, w.z, w.x, w.y, 1e13);
      }
      // The frame's edges fall outside the drawn nodes' own tiles. Their level-4 neighbours, while the
      // quota has room, so the limb is not the two-tile hemisphere.
      const held = [...keep];
      for (const id of held) {
        const m = /:4\/(\d+)\/(\d+)$/.exec(id);
        if (!m) continue;
        const x = +m[1], y = +m[2];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (keep.size >= colourQuota) break;
          const id2 = cl + ":4/" + (x + dx) + "/" + (y + dy);
          if (keep.has(id2) || !data.entry(cl, 4, x + dx, y + dy)) continue;
          keep.add(id2);
          want(cl, 4, x + dx, y + dy, 1e13);
        }
      }
      aloftKeep = keep;
      // Coarse colour left over from the first frames would sit in the quota forever. The draw does not
      // depend on it (a node samples an ancestor), so letting it go cannot change the keep set.
      for (const k of colArr.pool.keys()) if (k.startsWith("color/") && !keep.has(k)) colArr.pool.release(k);
    }
    // Requests: the level-0 fallback first, then what the view wants, then what it will want along its
    // velocity. In a region's frame the colour quota is twelve layers. Requesting every tile down to
    // level 3 from altitude (a few hundred of them) at top priority fills that quota with tiles the view
    // never draws, and the ground stays the two-tile blur with no coast. The fallback is level 0 only;
    // the selection below spends the quota on the tiles that cover the screen.
    for (let z = 0; z <= (region ? 0 : 1); z++) for (let y = 0; y < 2 ** z; y++) for (let x = 0; x < 2 ** (z + 1); x++)
      for (const L of kinds) want(L, z, x, y, 1e12 - z);
    let wanted = 0;
    for (const w of sel.want.slice(0, aloft ? 40 : region ? 8 : 96)) {
      const pr = 1e6 + Math.min(w.need, 1e5) * 10 - w.z;
      let asked = false;
      for (const L of kinds) {
        // Colour outside the keep set is refused by the uploader. Asking for it anyway fills the
        // in-flight slots and the keep tiles never arrive.
        if (aloftKeep && L === cl && !aloftKeep.has(L + ":" + key(w.z, w.x, w.y))) continue;
        asked = want(L, w.z, w.x, w.y, pr) || asked;
      }
      if (asked) wanted++;
    }
    let predicted = 0;
    const speed = Math.hypot(...vel);
    if (speed > 30 && !region) {
      for (const dt of [4, 15]) {
        const pe = eye.map((v, i) => v + vel[i] * dt);
        const ps = select({ eye: pe, planes: null, K, tau: tau * 1.5, maxLevel: maxLevel(), bound: boundOf, ready });
        for (const w of ps.want.slice(0, 24)) {
          for (const L of kinds) want(L, w.z, w.x, w.y, 1e3 / dt + Math.min(w.need, 100));
          predicted++;
        }
      }
    }
    stats.wanted = wanted; stats.predicted = predicted;
    stats.wantSample = sel.want.slice(0, 6).map((w) => ({ t: key(w.z, w.x, w.y), need: Math.round(w.need), ...Object.fromEntries(["terrain", cl, "night"].map((L) => [L, resident(L, w.z, w.x, w.y) ? "res" : scheduler.pending(L + ":" + key(w.z, w.x, w.y)) ? "pend" : JSON.stringify(data.entry(L, w.z, w.x, w.y))?.slice(0, 30)])) }));
    // The instances.
    drawList = sel.draw.slice(0, Math.min(MAXN, tier.nodes));
    count = 0;
    stats.levels = {}; stats.maxLevel = 0;
    const tNow = performance.now();
    for (const nd of drawList) {
      const { z, x, y } = nd;
      const k = key(z, x, y);
      let node = nodes.get(k);
      const pk = "pos:" + k;
      let pl = posArr.pool.touch(pk);
      if (pl === undefined) {
        pl = posArr.alloc(pk);
        if (pl === null) continue;
        posArr.upload(pl, nodePositions(z, x, y).positions);
      }
      if (!node) { node = { born: tNow, centre: null, seen: frameNo }; nodes.set(k, node); if (nodes.size > 4096) nodes.clear(); }
      // A node that was not drawn last frame (it has just been refined into) fades in from its parent's mesh.
      if (node.seen < frameNo - 1) node.born = tNow;
      node.seen = frameNo;
      if (!node.centre) { const b = bounds(z, x, y); node.centre = ecef((b.north + b.south) / 2, (b.west + b.east) / 2, 0); }
      const h = resolve("terrain", z, x, y), c = resolve(cl, z, x, y), a = resolve("night", z, x, y) ?? (nightNeeded ? null : [0, 0, 0, 1, 0]);
      if (!h || !c || !a) continue;
      const [pz, px, py] = z > 0 ? parentOf(z, x, y) : [z, x, y];
      const hp = z > 0 ? resolve("terrain", pz, px, py) : h, cp = z > 0 ? resolve(cl, pz, px, py) : c;
      // The parent's window maps the parent's unit square; the vertex shader samples it at the vertex's node unit, so the
      // window must be this node's within the parent's resolved tile: compose.
      const compose = (r) => {
        if (z === 0) return r;
        const w = inAncestor(z, x, y, pz);
        return [r[0], r[1] + w.ox * r[3], r[2] + w.oy * r[3], w.s * r[3]];
      };
      const hpw = z > 0 ? compose(hp) : h, cpw = z > 0 ? compose(cp) : c;
      const o = count * INST;
      const cr = [node.centre[0] - eye[0], node.centre[1] - eye[1], node.centre[2] - eye[2]];
      inst[o] = E[0] * cr[0] + E[1] * cr[1] + E[2] * cr[2];
      inst[o + 1] = -(D[0] * cr[0] + D[1] * cr[1] + D[2] * cr[2]);
      inst[o + 2] = -(N[0] * cr[0] + N[1] * cr[1] + N[2] * cr[2]);
      inst[o + 3] = z;
      const [m0, m1] = morphRange(nd.range);
      const fade = Math.max(0, 1 - (tNow - node.born) / 350);
      inst.set([pl, m0, m1, z === 0 ? 0 : fade], o + 4);
      inst.set([h[0], h[1], h[2], h[3]], o + 8); inst.set(hpw.slice(0, 4), o + 12);
      inst.set([c[0], c[1], c[2], c[3]], o + 16); inst.set(cpw.slice(0, 4), o + 20);
      inst.set([a[0], a[1], a[2], a[3]], o + 24);
      const b = bounds(z, x, y);
      inst.set([b.north * RAD, b.west * RAD, size(z) * RAD, size(z) * 111132.954], o + 28);
      count++;
      stats.levels[z] = (stats.levels[z] ?? 0) + 1; stats.maxLevel = Math.max(stats.maxLevel, z);
    }
    // Shadows follow the Sun: a few tiles a frame are redone when it has moved.
    let redo = 0;
    for (const nd of drawList) {
      if (redo >= 4) break;
      const l = hgtArr.pool.get("terrain:" + key(nd.z, nd.x, nd.y));
      if (l !== undefined && shadowed.get(l) !== sunKey) { normalPass(nd.z, nd.x, nd.y, l); shadowed.set(l, sunKey); redo++; }
    }
    stats.drawn = count; stats.vertices = count * mesh.vertices; stats.triangles = count * mesh.triangles;
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, inst, 0, count * INST);
    // The holes: a region's own tile (and far field) are drawn by the region's layers.
    const rh = ctx.hole?.() ?? null;
    // The region's seam match (bake/conus.py seam_correction): the satellite colour's half of it.
    const tileB = rh?.[rh.length - 1] ?? null;
    const seam = tileB && f.regionLayers ? Object.values(man.seams ?? {}).find((sm) => sm && Math.abs(sm.bounds.south - tileB.south) < 1e-4 && Math.abs(sm.bounds.west - tileB.west) < 1e-4) : null;
    if (seam) { seamBounds = [seam.bounds.south * RAD, seam.bounds.west * RAD, seam.bounds.north * RAD, seam.bounds.east * RAD]; seamMatch = [...seam.match_rgb.map(Math.sqrt), seam.fade_km * 1000]; }
    else { seamMatch = [1, 1, 1, 0]; }
    seamNow = seam;
    if (rh && f.regionLayers) { hole.splice(0, 4, rh[0].south * RAD, rh[0].west * RAD, rh[0].north * RAD, rh[0].east * RAD); if (rh[1]) hole2.splice(0, 4, rh[1].south * RAD, rh[1].west * RAD, rh[1].north * RAD, rh[1].east * RAD); else hole2.splice(0, 4, 1, 1, 0, 0); }
    else { hole.splice(0, 4, 1, 1, 0, 0); hole2.splice(0, 4, 1, 1, 0, 0); }
  }

  function draw(f, vp) {
    if (!count) return;
    gl.useProgram(prog.p);
    gl.uniformMatrix4fv(U.u_vp, false, vp);
    gl.uniformMatrix3fv(U.u_toScene, false, toScene);
    const alt = Math.hypot(limbEye[0], limbEye[1], limbEye[2]) - limbR;
    if (alt > 5000) {
      const m = toScene, v = limbEye;
      const cx = -(m[0] * v[0] + m[3] * v[1] + m[6] * v[2]);
      const cy = -(m[1] * v[0] + m[4] * v[1] + m[7] * v[2]);
      const cz = -(m[2] * v[0] + m[5] * v[1] + m[8] * v[2]);
      gl.uniform4f(U.u_limb, cx, cy, cz, limbR + 400);
    } else gl.uniform4f(U.u_limb, 0, 0, 0, 0);
    gl.uniform1f(U.u_hiOn, hires.on);
    gl.uniform4fv(U.u_hiBox, hires.box);
    if (hires.on > 0) {
      gl.activeTexture(gl.TEXTURE0 + 8);
      gl.bindTexture(gl.TEXTURE_2D, hiTex);
      gl.uniform1i(U.u_hi, 8);
    }
    gl.uniform1f(U.u_k, f.refraction ?? 0);
    gl.uniform1f(U.u_debug, ctx.debug === "water" ? 1 : ctx.debug === "coverage" ? 2 : 0);
    gl.uniform4f(U.u_hole, ...hole); gl.uniform4f(U.u_hole2, ...hole2);
    gl.uniform4f(U.u_seam, ...seamBounds); gl.uniform4f(U.u_seamMatch, ...seamMatch);
    gl.uniform3f(U.u_albedo, man.albedo?.gain ?? 1, 0, 0);
    const enc = man.encodings.night;
    gl.uniform4f(U.u_night, NIGHT_LUMINANCE_PER_RADIANCE, 254, enc.L0, enc.Lsat);
    if (f.groundLight) { gl.uniform3fv(U["u_skyG[0]"] ?? U.u_skyG, f.groundLight.sky); gl.uniform4f(U.u_groundLight, f.groundLight.solar, ...f.groundLight.extra); }
    const bindArr = (unit, name, arr) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, arr.tex); gl.uniform1i(U[name], unit); };
    bindArr(0, "u_pos", posArr); bindArr(1, "u_hgt", hgtArr); bindArr(2, "u_nrm", nrmArr); bindArr(14, "u_col", colArr); bindArr(11, "u_aux", auxArr);
    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(vao);
    gl.drawElementsInstanced(gl.TRIANGLES, mesh.idx.length, gl.UNSIGNED_SHORT, 0, count);
    gl.bindVertexArray(null);
  }

  const memory = () => ({ positions: posArr.gpuBytes, heights: hgtArr.gpuBytes, normals: nrmArr.gpuBytes, color: ctx.colorArray ? 0 : colArr.gpuBytes, night: auxArr.gpuBytes,
    instances: inst.byteLength, mesh: mesh.verts.byteLength + mesh.idx.byteLength });
  return {
    prepare, draw, data,
    /** Height of the drawn ground (m above the ellipsoid) is not known on the CPU: the tiles' ranges are (for the near plane). */
    heightRange: (lat, lon) => {
      for (let z = Math.min(data.depth("terrain"), 7); z >= 0; z--) {
        const s = size(z), x = Math.floor((lon + 180) / s), y = Math.floor((90 - lat) / s), r = data.heightRange(z, x, y);
        if (r) return r;
      }
      return null;
    },
    geoid: (lat, lon) => (man.geoid ? geoidHeight(man.geoid, lat, lon) : 0),
    /** The region's photo's half of the seam match: [r, g, b, band (m)] (layers/terrain.js), or null. */
    seamInside: () => (seamNow ? [...seamNow.match_rgb.map((v) => 1 / Math.sqrt(v)), seamNow.band_km * 1000] : null),
    settled: () => count > 0 && stats.wanted === 0 && scheduler.idle() && !hires.busy,
    inspect: () => ({ ...stats, hires: hires.on, hiresKey: hires.key, nodesCap: T().nodes, resident: { positions: posArr.pool.resident(), terrain: hgtArr.pool.resident(), color: colArr.pool.resident(), night: auxArr.pool.resident() },
      gpuBytes: memory(), cpuCache: { bytes: byteCache.bytes(), max: byteCache.max(), packs: byteCache.count() }, month: colorLayer(), depth: { terrain: data.depth("terrain"), color: data.depth(colorLayer()), aux: data.depth("night") },
      scheduler: scheduler.stats() }),
  };
}
