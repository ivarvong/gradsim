// The forest on the GPU: the forms of gfx/trees.js as meshes near the eye, as octahedral impostors rendered from those
// same meshes further out, and both as shadow casters. objects.js decides which trees each draws.
//
//   Near: each tree's mesh (trunk, limbs, branches as tubes; twigs, leaves and needles as cards), instanced per form,
//     scaled to its measured height and crown, turned by its seed, swaying in a light breeze (illustrative: the sim has no
//     wind; two sines per tree and a flutter per card, amplitudes CHOSEN at 0.6 % of the height and 4 cm).
//   Far: one camera-facing quad per tree reading the impostor atlas: per form a grid x grid set of frames, each the mesh
//     rendered orthographically from one direction of the upper hemisphere (hemi-octahedral map, trees.js), holding
//     premultiplied albedo and coverage (RGBA8) and an octahedral-encoded normal, depth along the frame's direction and
//     the foliage fraction (RGBA8). The three frames nearest the view are blended by their barycentric weights (Brucks
//     2018); the normal and depth of the nearest one light the tree and place its surface for the shadow lookup, so
//     impostors are lit, shadowed and self-shadowed like the meshes. Rendered at four times the resolution and box-filtered,
//     so thin twigs leave partial coverage (the grey haze of a bare crown); mipmapped (premultiplied, so mips do not
//     darken at edges).
//   Cross-fades: mesh to impostor over the last `fade` metres of the mesh distance and impostor to nothing at its far end,
//     by complementary thresholds of the same screen-space noise (interleaved gradient noise, Jimenez 2014), so the two
//     never double or leave a hole, then alpha to coverage under MSAA (Golus 2017). The atlas is re-rendered when the
//     season's leaf or autumn colour moves by 0.04, i.e. not while flying.
//   Shadows: near meshes into the shadow map as they are (cards alpha-tested); every other tree as a quad facing the light
//     reading the frame nearest the light's direction, its coverage compared with a hash, so a bare crown casts the
//     partial, dappled shadow of its branches and an evergreen a dense one.
import { program } from "./gl.js";
import { COMMON_GLSL, FRAME_GLSL } from "./shading.js";
import { SPECIES, CARD, forestForms, cardAtlas, frameDirection } from "./trees.js";

const FORMS_PER_ROW = 4;

/** Shared GLSL: hemi-octahedral mapping (as trees.js) and each frame's image axes (as the bake renders them). */
const OCT_GLSL = `
vec2 hemiOct(vec3 d) {
  d.y = max(d.y, 0.0);
  float s = abs(d.x) + d.y + abs(d.z);
  vec2 xz = d.xz / max(s, 1e-6);
  return vec2(xz.x + xz.y, xz.x - xz.y) * 0.5 + 0.5;
}
vec3 hemiOctDecode(vec2 uv) {
  vec2 ab = uv * 2.0 - 1.0;
  float x = (ab.x + ab.y) * 0.5, z = (ab.x - ab.y) * 0.5;
  return normalize(vec3(x, 1.0 - abs(x) - abs(z), z));
}
// A frame's image axes: right = up x d, up' = d x right (d points from the tree to the viewer).
void frameAxes(vec3 d, out vec3 U, out vec3 V) { U = normalize(cross(vec3(0.0, 1.0, 0.0), d)); V = cross(d, U); }
// Octahedral encoding of a full-sphere unit vector (normals), to [0, 1]^2.
vec2 octEncode(vec3 n) {
  n /= abs(n.x) + abs(n.y) + abs(n.z);
  vec2 e = n.y >= 0.0 ? n.xz : (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0);
  return e * 0.5 + 0.5;
}
vec3 octDecode(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 n = vec3(e.x, 1.0 - abs(e.x) - abs(e.y), e.y);
  float t = max(-n.y, 0.0);
  n.x += n.x >= 0.0 ? -t : t; n.z += n.z >= 0.0 ? -t : t;
  return normalize(n);
}
float ignNoise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
// Each tree its own leaf colour: within a species and a stand, crowns differ in hue (yellow-green to blue-green: leaf
// age, nitrogen, sun or shade leaves) and in brightness by a fifth or so (CHOSEN ranges; the photograph's tint of each
// crown, a_tint, is applied as well). In autumn the spread is wide: trees turn at their own time.
vec3 treeVariety(float seed, float autumn) {
  float h1 = fract(seed * 17.31), h2 = fract(seed * 71.73), h3 = fract(seed * 5.137);
  vec3 hue = mix(vec3(1.16, 1.02, 0.66), vec3(0.84, 1.0, 1.08), h1);
  hue = mix(hue, mix(vec3(0.75, 1.15, 0.8), vec3(1.5, 0.75, 0.55), h3), autumn * 0.7);
  return hue * (0.8 + 0.5 * h2);
}
// The crown as a turbid sphere (Beer-Lambert): the share of the Sun's beam that reaches a point at r (the crown's unit
// coordinates) after the foliage between it and the crown's sunward surface. Optical depth 1.3 a radius (CHOSEN: a leaf
// area index of 4 to 5 through the whole crown). The shadow map resolves crown on crown; this is the shade inside one.
float crownBeam(vec3 r, vec3 L) {
  float b = dot(r, L), t = -b + sqrt(max(b * b - dot(r, r) + 1.0, 0.0));
  return exp(-1.3 * max(t, 0.0));
}
// Light on foliage beyond the Lambert term (per unit of Sun illuminance, to multiply by albedo / pi):
// x: transmitted - a leaf passes about as much as it reflects, yellower (PROSPECT, Jacquemoud and Baret 1990), so foliage
//    facing away from the Sun still shines with what reaches it through the crown: backlit crowns glow at their rims;
// y: the waxy cuticle's gloss (a dielectric lobe, F0 0.04, wide: leaves lie at all angles).
vec2 leafLight(vec3 n, vec3 V, vec3 L, float beam) {
  float back = 1.0 - max(dot(n, L), 0.0);
  float fwd = 0.6 + 0.8 * pow(max(dot(-V, L), 0.0), 3.0);
  vec3 h = normalize(L + V);
  float nh = max(dot(n, h), 0.0), a2 = 0.16;
  float D = a2 / (3.14159265 * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float F = 0.04 + 0.96 * pow(1.0 - max(dot(V, h), 0.0), 5.0);
  return vec2(0.75 * back * fwd * beam, D * F * max(dot(n, L), 0.0) * 0.25 * 3.14159265);
}
`;

// ---- The near meshes ----------------------------------------------------------------------------------------
const MESH_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec4 a_attr; in vec2 a_extra;
in vec4 a_inst;        // base x y z (scene m), height (m)
in vec4 a_crown;       // horizontal scale (m), form, seed, unused
in vec4 a_tint;        // the photo's foliage tint (rgb, x 0.5), unused
${FRAME_GLSL}
uniform vec4 u_lod;    // mesh distance, fade width, impostor distance, impostor fade
uniform vec4 u_form;   // frame centre (of height), bounding radius, mesh radius, crown centre
uniform mat4 u_lightVP; uniform float u_shadowPass;
out vec3 v_pos; out vec3 v_normal; out vec4 v_attr; out vec2 v_extra; out vec3 v_tint; out float v_fade; out vec3 v_radial; out vec3 v_var;
${OCT_GLSL}
void main() {
  float H = a_inst.w, S = a_crown.x, seed = a_crown.z;
  float c = cos(seed * 6.2831853), s = sin(seed * 6.2831853);
  mat2 turn = mat2(c, s, -s, c);
  vec3 p = a_pos * vec3(S, H, S);
  p.xz = turn * p.xz;
  vec3 n = a_normal / vec3(S, H, S); n.xz = turn * n.xz;
  // A light breeze (illustrative): the crown bends with the square of the sway weight, cards flutter.
  float ph = dot(a_inst.xz, vec2(0.031, 0.047)), t = eyeT.w, w = a_attr.w * a_attr.w;
  vec2 bend = vec2(0.8, 0.6) * (sin(t * 0.9 + ph) * 0.7 + sin(t * 2.1 + ph * 1.7) * 0.3) * 0.006 * H * w;
  p.xz += bend + a_attr.x * vec2(sin(t * 5.3 + a_extra.y * 40.0), cos(t * 4.7 + a_extra.y * 31.0)) * 0.04 * a_attr.w;
  v_pos = a_inst.xyz + p;
  v_normal = n; v_attr = a_attr; v_extra = a_extra; v_tint = a_tint.rgb * 2.0; v_var = treeVariety(seed, season.y * season.x);
  vec3 rel = vec3(p.x / (S * u_form.z), (p.y / H - u_form.w) / max(1.0 - u_form.w, 0.2), p.z / (S * u_form.z));
  v_radial = rel;
  float d = distance(eyeT.xz, a_inst.xz);
  v_fade = 1.0 - smoothstep(u_lod.x - u_lod.y, u_lod.x, d);
  gl_Position = (u_shadowPass > 0.5 ? u_lightVP : viewProj) * vec4(v_pos, 1.0);
}`;

/** Material GLSL shared by the mesh and the bake: albedo, coverage, normal and foliage of a mesh fragment. */
const MATERIAL_GLSL = `
uniform sampler2D u_cards;
uniform vec4 u_bark;      // linear albedo, bark texture contrast
uniform vec4 u_leaf;      // linear albedo of leaves or needles (season applied), share of cards in leaf
uniform vec4 u_kind;      // evergreen, card region, card luminance, marcescent leaves' share
// Returns albedo (rgb) and coverage (a); n is the surface normal in, the shading normal out; foliage 0 or 1.
vec4 treeMaterial(vec4 attr, vec2 extra, vec3 radial, vec3 viewDir, inout vec3 n, out float foliage) {
  foliage = 0.0;
  if (attr.x < 0.5) {
    // Bark: furrows along the stem from the detail noise, darker low on the trunk.
    float g = texture(u_detail, vec2(attr.y * 0.75 + extra.y, attr.z * 2.0) * vec2(1.0, 0.6)).r;
    return vec4(u_bark.rgb * (1.0 + u_bark.w * (g - 0.5) * 2.0), 1.0);
  }
  vec2 uv = vec2(attr.y, 1.0 - attr.z);
  vec4 t = texture(u_cards, vec2((u_kind.y + uv.x) * 0.25, uv.y));
  vec3 albedo; float a;
  if (u_kind.x > 0.5) {
    albedo = u_leaf.rgb * t.r * 2.0 * u_kind.z; a = t.a; foliage = 1.0;
  } else {
    // A broadleaf card: the twig spray always; a leaf cluster over it on the cards still in leaf.
    vec4 l = texture(u_cards, vec2((float(${CARD.leaf}) + uv.x) * 0.25, uv.y));
    float inLeaf = step(extra.y, u_leaf.w);
    float leafA = l.a * inLeaf;
    a = max(t.a, leafA);
    // Twigs: bark, darkened to 60 % for the shade within a spray of fine twigs (CHOSEN; a twig mass scatters light as a
    // dark volume, not a lit surface).
    albedo = mix(u_bark.rgb * t.r * 2.0 * 0.6, u_leaf.rgb * l.r * 2.0, step(t.a, leafA));
    foliage = leafA > t.a ? 1.0 : 0.0;
  }
  // Cards are seen from both sides; their shading normal leans to the crown's outward direction (a crown scatters
  // light as a rough volume: bent normals, as for vegetation in Sousa 2007, GPU Gems 3 ch. 16).
  if (dot(n, viewDir) < 0.0) n = -n;
  vec3 out_ = normalize(radial + vec3(0.0, 0.25, 0.0));
  n = normalize(mix(n, out_, 0.65));
  return vec4(albedo, a);
}
// Ambient occlusion inside the crown: deeper (nearer its centre) and lower is darker (CHOSEN; floor 0.5, was 0.35).
float crownOcclusion(vec3 radial) { return mix(0.5, 1.0, smoothstep(0.15, 1.0, length(radial))) * mix(0.75, 1.0, clamp(radial.y * 0.5 + 0.5, 0.0, 1.0)); }
`;

const MESH_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec4 v_attr; in vec2 v_extra; in vec3 v_tint; in float v_fade; in vec3 v_radial; in vec3 v_var;
${COMMON_GLSL}
${OCT_GLSL}
${MATERIAL_GLSL}
uniform float u_shadowPass;
out vec4 o;
void main() {
  if (ignNoise(gl_FragCoord.xy) > v_fade) discard;
  vec3 V = normalize(eyeT.xyz - v_pos);
  vec3 n = normalize(v_normal); float foliage;
  vec4 m = treeMaterial(v_attr, v_extra, v_radial, V, n, foliage);
  if (u_shadowPass > 0.5) { if (m.a < 0.5) discard; o = vec4(0.0); return; }
  // A card's edge, sharpened to about a pixel (Golus 2017, "Anti-aliased alpha test: the esoteric alpha to coverage":
  // coverage rescaled by its own screen-space gradient). The cards' texels are magnified near the eye and their soft
  // edges were metres of faint, depth-writing fringe: the trees are not drawn in order of distance, so every crown wore a
  // rim of whatever had been drawn before the trees behind it (the lake, the ground). Minified, the gradient is large
  // and the coverage stays the texture's own average.
  float cover = clamp((m.a - 0.4) / max(fwidth(m.a), 0.1) + 0.5, 0.0, 1.0);
  if (cover < 0.1) discard;
  m.a = cover;
  vec3 albedo = m.rgb * mix(vec3(1.0), clamp(v_tint, 0.6, 1.6), foliage * 0.7) * mix(vec3(dot(v_var, vec3(0.333))), v_var, foliage);
  float ao = crownOcclusion(v_radial);
  vec2 vis = terrainShadow(v_pos);
  float card = step(0.5, v_attr.x), beam = mix(1.0, crownBeam(v_radial, sunDir.xyz), card);
  // The beam inside the crown: the shadow map already shades crown by crown, so the turbid sphere takes 35 % of its say.
  vis.x *= mix(1.0, beam, 0.35);
  vec3 E = irradiance(n, v_pos, vis, ao) * mix(0.8, 1.0, ao);
  // Transmitted light and gloss (leafLight). Transmission is not cut by the tree's own cards in the shadow map (that is what
  // the light came through): the terrain's and the clouds' shadow only, and half of the objects'. Bare twigs pass 0.4 of leaves'.
  vec2 ll = leafLight(n, V, sunDir.xyz, beam) * card;
  float cs = cloudShadow(v_pos, sunDir.xyz);
  float open = mix(textureLod(u_ground, vec3(gridUv(v_pos), 0.0), 0.0).r, terrainShadow(v_pos).x, 0.5) * cs;
  vec3 sunP = sunHere(v_pos);
  vec3 L = albedo / M_PI * E + albedo * mix(vec3(1.0), vec3(1.05, 1.1, 0.45), foliage) / M_PI * sunP * ll.x * open * (0.4 + 0.6 * foliage)
         + sunP / M_PI * ll.y * vis.x * cs * foliage;
  o = finish(applyAerial(L * exposure(), v_pos), m.a);
}`;

// ---- Impostors ----------------------------------------------------------------------------------------------
const IMP_VS = `#version 300 es
in vec2 a_corner;
in vec4 a_inst; in vec4 a_crown; in vec4 a_tint;
${FRAME_GLSL}
${OCT_GLSL}
uniform vec4 u_lod;          // mesh distance, fade width, impostor distance, impostor fade
uniform vec4 u_forms[${SPECIES.length}];   // crown centre (of height), bounding radius, mesh radius, evergreen
uniform vec4 u_atlas;        // grid, forms per row, rows, 0
uniform vec4 u_window;       // lidar window (scene x0 z0 x1 z1): dissolve over its last 300 m; all zero: none
uniform mat4 u_lightVP; uniform vec4 u_castPass;   // shadow pass: x 1, y light direction (object frame chosen per tree)
uniform vec3 u_lightDir;
out vec3 v_q; out vec2 v_uv0; out vec2 v_uv1; out vec2 v_uv2; out vec3 v_w; out vec3 v_d; out float v_fade; out float v_fadeIn;
out vec3 v_tint; flat out vec4 v_xform; flat out vec3 v_centre; flat out float v_bound; flat out vec3 v_var; flat out float v_meshR;
vec2 atlasUv(float form, vec2 frame, vec2 uv, out float inside) {
  float G = u_atlas.x;
  inside = 1.0;
  vec2 tile = vec2(mod(form, u_atlas.y), floor(form / u_atlas.y));
  return (tile * G + frame + uv) / (G * u_atlas.yz);
}
void main() {
  float form = a_crown.y;
  vec4 F = u_forms[int(form)];
  float H = a_inst.w, S = a_crown.x, seed = a_crown.z;
  vec3 C = a_inst.xyz + vec3(0.0, F.x * H, 0.0);
  float c = cos(seed * 6.2831853), s = sin(seed * 6.2831853);
  mat2 inv = mat2(c, -s, s, c);
  bool shadow = u_castPass.x > 0.5;
  // Distance fades: in from the meshes (complementary to their fade), out at the far end, and at the lidar window's edge.
  float d = distance(eyeT.xz, a_inst.xz);
  float fadeIn = smoothstep(u_lod.x - u_lod.y, u_lod.x, d);
  float fadeOut = 1.0 - smoothstep(u_lod.z - u_lod.w, u_lod.z, d);
  if (u_window.z > u_window.x) {
    float edge = min(min(a_inst.x - u_window.x, u_window.z - a_inst.x), min(a_inst.z - u_window.y, u_window.w - a_inst.z));
    fadeOut *= smoothstep(0.0, 300.0, edge);
  }
  v_fade = shadow ? (u_castPass.y < 0.5 && d < u_lod.x - 0.5 * u_lod.y ? 0.0 : fadeOut) : fadeOut;
  v_fadeIn = fadeIn;
  // The direction the tree is seen from (or lit from), in the form's own unit frame.
  vec3 toward = shadow ? u_lightDir * 1000.0 : eyeT.xyz - C;
  vec2 txz = inv * toward.xz;
  vec3 dObj = normalize(vec3(txz.x / S, toward.y / H, txz.y / S));
  float G = u_atlas.x;
  vec2 g = clamp(hemiOct(dObj) * G - 0.5, vec2(0.0), vec2(G - 1.0001));
  vec2 b = floor(g), f = g - b;
  vec2 f0, f1, f2; vec3 w;
  if (f.x + f.y < 1.0) { f0 = b; f1 = b + vec2(1, 0); f2 = b + vec2(0, 1); w = vec3(1.0 - f.x - f.y, f.x, f.y); }
  else { f0 = b + vec2(1, 1); f1 = b + vec2(0, 1); f2 = b + vec2(1, 0); w = vec3(f.x + f.y - 1.0, 1.0 - f.x, 1.0 - f.y); }
  if (shadow) { vec2 nearest = floor(clamp(hemiOct(dObj) * G, vec2(0.0), vec2(G - 0.001))); f0 = nearest; w = vec3(1.0, 0.0, 0.0); }
  // Sharpen the blend a little (fewer ghosts between frames), then renormalise.
  w = w * w * w; w /= dot(w, vec3(1.0));
  // The quad: facing the camera (or the light), big enough for the form's bounding sphere at this scale.
  float ext = F.y * max(H, S);
  vec3 R = shadow ? normalize(cross(vec3(0.0, 1.0, 0.0), u_lightDir)) : camRight.xyz;
  vec3 U = shadow ? cross(u_lightDir, R) : camUp.xyz;
  vec3 P = C + (R * a_corner.x + U * a_corner.y) * ext;
  // The quad's point in the form's frame, projected into each frame's image.
  vec3 q = P - C; vec2 qxz = inv * q.xz;
  vec3 Q = vec3(qxz.x / S, q.y / H, qxz.y / S);
  vec3 U0, V0, U1, V1, U2, V2;
  vec3 d0 = hemiOctDecode((f0 + 0.5) / G), d1 = hemiOctDecode((f1 + 0.5) / G), d2 = hemiOctDecode((f2 + 0.5) / G);
  frameAxes(d0, U0, V0); frameAxes(d1, U1, V1); frameAxes(d2, U2, V2);
  // Image coordinates in a frame: the bounding sphere fills 0.05 to 0.95 of it (a margin against mip bleeding).
  float k = 0.45 / F.y;
  float inside;
  v_uv0 = atlasUv(form, f0, vec2(dot(Q, U0), dot(Q, V0)) * k + 0.5, inside);
  v_uv1 = atlasUv(form, f1, vec2(dot(Q, U1), dot(Q, V1)) * k + 0.5, inside);
  v_uv2 = atlasUv(form, f2, vec2(dot(Q, U2), dot(Q, V2)) * k + 0.5, inside);
  v_w = w; v_q = Q; v_d = d0;
  v_xform = vec4(c, s, S, H); v_centre = C; v_bound = F.y;
  v_tint = a_tint.rgb * 2.0; v_var = treeVariety(seed, season.y * season.x); v_meshR = F.z;
  vec4 clip = (shadow ? u_lightVP : viewProj) * vec4(P, 1.0);
  gl_Position = v_fade > 0.0 && (shadow || fadeIn > 0.0) ? clip : vec4(2.0, 2.0, 2.0, 1.0);
}`;

const IMP_FS = `#version 300 es
precision highp float;
in vec3 v_q; in vec2 v_uv0; in vec2 v_uv1; in vec2 v_uv2; in vec3 v_w; in vec3 v_d; in float v_fade; in float v_fadeIn; in vec3 v_tint;
flat in vec4 v_xform; flat in vec3 v_centre; flat in float v_bound; flat in vec3 v_var; flat in float v_meshR;
${COMMON_GLSL}
${OCT_GLSL}
uniform sampler2D u_impAlbedo; uniform sampler2D u_impNormal;
uniform vec4 u_castPass;
uniform vec4 u_atlas;
out vec4 o;
void main() {
  // Each frame's own image: outside it, nothing (its neighbour's pixels must not leak in).
  float G = u_atlas.x;
  if (u_castPass.x > 0.5) {
    vec4 a = texture(u_impAlbedo, v_uv0);
    float h = simHash(floor(gl_FragCoord.xy));
    if (a.a * v_fade < 0.08 || a.a * v_fade < h) discard;
    o = vec4(0.0); return;
  }
  // The hand-overs, complementary in the same noise: the mesh keeps the pixels whose noise is at most its fade (1 - fadeIn),
  // so the impostor takes the ones above it; at the far end the impostor keeps those at most fadeOut and the canopy shell
  // (gfx/canopy.js) the ones above. (Both sides of each hand-over kept the LOW noise: at mid-fade half the pixels
  // held both and half held neither, a stipple of the lake or the ground through every tree in the ring.)
  float noise = ignNoise(gl_FragCoord.xy);
  if (noise <= 1.0 - v_fadeIn || noise > v_fade) discard;
  vec4 a0 = texture(u_impAlbedo, v_uv0), a1 = texture(u_impAlbedo, v_uv1), a2 = texture(u_impAlbedo, v_uv2);
  vec4 col = a0 * v_w.x + a1 * v_w.y + a2 * v_w.z;
  // The three frames are not parallax-corrected, so their silhouettes do not coincide: where only a frame of small
  // weight has the tree, the blend left a faint copy of the crown beside the crown, and that ghost wrote depth: the trees
  // drawn after it were cut out by it and the lake or the ground showed through, a pale rim on every tree line. The
  // coverage is kept where the frames that have it carry most of the weight (continuous in the weights and the images).
  float agree = v_w.x * smoothstep(0.0, 0.2, a0.a) + v_w.y * smoothstep(0.0, 0.2, a1.a) + v_w.z * smoothstep(0.0, 0.2, a2.a);
  col *= smoothstep(0.25, 0.6, agree);
  if (col.a < 0.04) discard;
  vec3 albedo = col.rgb / col.a;
  vec4 nd = texture(u_impNormal, v_uv0);
  float a0a = max(a0.a, 1e-3);
  vec3 nObj = octDecode(nd.xy / a0a);
  float depth = (nd.z / a0a * 2.0 - 1.0) * v_bound;
  float foliage = clamp(nd.w / a0a, 0.0, 1.0);
  if (a0.a < 0.05) { nObj = normalize(v_d + vec3(0.0, 0.3, 0.0)); depth = 0.0; foliage = 0.5; }
  // From the form's frame to the scene: scale (normals by the inverse), turn by the seed.
  float c = v_xform.x, s = v_xform.y, S = v_xform.z, H = v_xform.w;
  mat2 turn = mat2(c, s, -s, c);
  vec3 n = nObj / vec3(S, H, S); n.xz = turn * n.xz; n = normalize(n);
  vec3 qs = (v_q + v_d * depth) * vec3(S, H, S); qs.xz = turn * qs.xz;
  vec3 p = v_centre + qs;
  albedo *= mix(vec3(1.0), clamp(v_tint, 0.6, 1.6), foliage * 0.7) * mix(vec3(dot(v_var, vec3(0.333))), v_var, foliage);
  vec3 V = normalize(eyeT.xyz - p);
  vec2 vis = terrainShadow(p);
  // As the meshes (MESH_FS): the point in the crown's unit coordinates (the crown's centre taken at 0.65 of the height),
  // the beam through the crown, transmitted light and gloss.
  vec3 radial = vec3(qs.x / (S * v_meshR), (qs.y / H - 0.15) / 0.35, qs.z / (S * v_meshR));
  float beam = crownBeam(radial, sunDir.xyz);
  vis.x *= mix(1.0, beam, 0.35);
  // crownOcclusion (MATERIAL_GLSL), not baked into the albedo.
  float ao = mix(0.5, 1.0, smoothstep(0.15, 1.0, length(radial))) * mix(0.75, 1.0, clamp(radial.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 E = irradiance(n, p, vis, ao);
  vec2 ll = leafLight(n, V, sunDir.xyz, beam);
  float cs = cloudShadow(p, sunDir.xyz);
  float open = mix(textureLod(u_ground, vec3(gridUv(p), 0.0), 0.0).r, terrainShadow(p).x, 0.5) * cs;
  vec3 sunP = sunHere(p);
  vec3 L = albedo / M_PI * E + albedo * mix(vec3(1.0), vec3(1.05, 1.1, 0.45), foliage) / M_PI * sunP * ll.x * open * (0.4 + 0.6 * foliage)
         + sunP / M_PI * ll.y * vis.x * cs * foliage;
  // Coverage: the bake's twigs are thinner than the fine twigs they stand for (the card texture resolves the larger ones
  // only), so the frame's coverage a is opened to 1 - (1 - a)^2: a bare crown's 25 % becomes 44 %, inside the 30-60 %
  // optical density of leafless crowns in winter (CHOSEN after winter crown porosities of 0.4-0.7).
  float alpha = min(1.0, 1.0 - (1.0 - col.a) * (1.0 - col.a));
  // The silhouette's edge narrowed towards a pixel, as the meshes' cards are (MESH_FS): a fragment writes depth
  // whatever its coverage and the trees are not drawn in order of distance, so a wide faint edge cut a rim of the lake or
  // the ground out of the trees behind it. Where the coverage is noisy rather than an edge (a bare crown's haze) its
  // gradient is large and it is left nearly as it is.
  alpha = clamp((alpha - 0.5) / max(fwidth(alpha), 0.1) + 0.5, 0.0, 1.0);
  if (alpha < 0.1) discard;
  o = finish(applyAerial(L * exposure(), p), alpha);
}`;

// ---- The bake: one form from one direction into its frame ---------------------------------------------------------
const BAKE_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec4 a_attr; in vec2 a_extra;
uniform vec3 u_dir; uniform vec4 u_form;   // the frame's direction; frame centre, bounding radius, mesh radius, crown centre
out vec3 v_normal; out vec4 v_attr; out vec2 v_extra; out vec3 v_radial; out float v_depth;
void main() {
  vec3 U = normalize(cross(vec3(0.0, 1.0, 0.0), u_dir)), V = cross(u_dir, U);
  vec3 q = a_pos - vec3(0.0, u_form.x, 0.0);
  float k = 0.9 / u_form.y;
  v_normal = a_normal; v_attr = a_attr; v_extra = a_extra;
  v_radial = vec3(a_pos.x / u_form.z, (a_pos.y - u_form.w) / max(1.0 - u_form.w, 0.2), a_pos.z / u_form.z);
  v_depth = dot(q, u_dir) / u_form.y;
  gl_Position = vec4(dot(q, U) * k, dot(q, V) * k, -v_depth, 1.0);
}`;
const BAKE_FS = `#version 300 es
precision highp float;
in vec3 v_normal; in vec4 v_attr; in vec2 v_extra; in vec3 v_radial; in float v_depth;
${FRAME_GLSL}
uniform sampler2D u_detail;
${OCT_GLSL}
${MATERIAL_GLSL}
uniform vec3 u_dir;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
void main() {
  vec3 n = normalize(v_normal); float foliage;
  vec4 m = treeMaterial(v_attr, v_extra, v_radial, u_dir, n, foliage);
  // Stochastic coverage (a hashed threshold): thin twigs and needles leave the fraction of each pixel they cover, which
  // the 2 x 2 downsample and the mipmaps average into the haze a bare crown is from afar.
  // The threshold differs from card to card (its own random number moves the hash): with one threshold per pixel every
  // card behind the first failed the same test, so a crown twenty cards deep baked to the coverage of ONE card, about a
  // third, and every tree in leaf was a veil with the lake or the sky showing through it.
  float h = simHash(gl_FragCoord.xy + floor(v_extra.y * 4096.0) * vec2(7.0, 13.0));
  if (m.a < max(h, 0.04)) discard;
  float ao = crownOcclusion(v_radial);
  // The crown's occlusion of the SKY is not baked in: it darkened the Sun's light and the transmitted light as well,
  // and every tree lost a fifth of its light where it changed from mesh to impostor. IMP_FS applies it, as MESH_FS does.
  o0 = vec4(m.rgb * mix(0.8, 1.0, ao), 1.0);
  o1 = vec4(octEncode(n), clamp(v_depth * 0.5 + 0.5, 0.0, 1.0), foliage);
}`;
const DOWN_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src; uniform vec2 u_texel;   // the source's texel size: a 4 x 4 box by four bilinear taps
in vec2 v_uv; layout(location = 0) out vec4 o;
void main() {
  vec2 d = u_texel;
  o = 0.25 * (texture(u_src, v_uv + vec2(-d.x, -d.y)) + texture(u_src, v_uv + vec2(d.x, -d.y)) + texture(u_src, v_uv + vec2(-d.x, d.y)) + texture(u_src, v_uv + vec2(d.x, d.y)));
}`;
const FULL_VS = `#version 300 es
out vec2 v_uv;
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); v_uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;

/** Season-dependent colours of a form: bark, leaves (with the share of cards in leaf). Pure. */
export function formColours(species, leaf, autumn) {
  const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
  const leafCol = species.evergreen ? species.leaf : mix(species.leaf, species.autumn, Math.min(1, autumn + (1 - leaf)));
  // Bare broadleaf trees keep their marcescent leaves (oaks, young beech): brown, a share of the cards.
  const share = species.evergreen ? 1 : Math.max(leaf, species.marcescent * (1 - leaf));
  // Dry, curled leaves hanging on into winter are tan to brown (CHOSEN).
  const marcescentCol = species.id === "beech" ? [0.17, 0.125, 0.08] : [0.115, 0.08, 0.055];
  return { bark: species.bark, leaf: species.evergreen || leaf > 0.5 ? leafCol : mix(leafCol, marcescentCol, 1 - leaf), share };
}

/**
 * Upload the forms, paint the card texture, and keep the impostor atlas for the season. `detailTex` is the shared
 * detail noise texture (bark), bound by the caller during the bake. Returns the drawing interface.
 */
export function createForest(gl, emptyVao) {
  const forms = forestForms();
  // One vertex buffer for all forms: position, normal (3 + 3), attrs (4), extra (2) floats.
  const total = forms.reduce((n, f) => n + f.mesh.vertices, 0);
  const verts = new Float32Array(total * 12), idx = [];
  let base = 0;
  const ranges = forms.map((f) => {
    const m = f.mesh;
    for (let v = 0; v < m.vertices; v++) {
      verts.set(m.positions.subarray(3 * v, 3 * v + 3), (base + v) * 12);
      verts.set(m.normals.subarray(3 * v, 3 * v + 3), (base + v) * 12 + 3);
      verts.set(m.attrs.subarray(4 * v, 4 * v + 4), (base + v) * 12 + 6);
      verts.set(m.extra.subarray(2 * v, 2 * v + 2), (base + v) * 12 + 10);
    }
    const first = idx.length;
    for (const i of m.indices) idx.push(i + base);
    base += m.vertices;
    // Bounding sphere about the middle of the tree's height (the frame is filled best around it).
    let bound = 0;
    for (let v = 0; v < m.vertices; v++) bound = Math.max(bound, Math.hypot(m.positions[3 * v], m.positions[3 * v + 1] - 0.5, m.positions[3 * v + 2]));
    return { first, count: m.indices.length, bound, centre: 0.5, crownCentre: m.crownCentre, radius: m.radius, evergreen: f.species.evergreen ? 1 : 0, vertices: m.vertices };
  });
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
  const quadIdx = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);

  // Card texture (unit 0 of the tree programs).
  const ca = cardAtlas(128);
  const cards = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, cards);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ca.width, ca.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, ca.data);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const meshProg = program(gl, MESH_VS, MESH_FS);
  const impProg = program(gl, IMP_VS, IMP_FS);
  const bakeProg = program(gl, BAKE_VS, BAKE_FS);
  const downProg = program(gl, FULL_VS, DOWN_FS);
  for (const p of [meshProg, impProg, bakeProg]) {
    gl.useProgram(p.p);
    if (p.uniforms.u_cards) gl.uniform1i(p.uniforms.u_cards, 0);
    if (p.uniforms.u_impAlbedo) gl.uniform1i(p.uniforms.u_impAlbedo, 1);
    if (p.uniforms.u_impNormal) gl.uniform1i(p.uniforms.u_impNormal, 2);
  }
  gl.useProgram(downProg.p); gl.uniform1i(downProg.uniforms.u_src, 0);

  const attr = (prog, name, size, stride, offset, divisor, type = gl.FLOAT, norm = false) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, stride, offset); gl.vertexAttribDivisor(loc, divisor);
  };
  const meshAttrs = (prog) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    attr(prog, "a_pos", 3, 48, 0, 0); attr(prog, "a_normal", 3, 48, 12, 0); attr(prog, "a_attr", 4, 48, 24, 0); attr(prog, "a_extra", 2, 48, 40, 0);
  };
  // Instance layout (36 bytes): a_inst 4 floats, a_crown 4 floats, a_tint 4 unsigned bytes (normalised).
  const INST = 36;
  const instAttrs = (prog, buf, first = 0) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    attr(prog, "a_inst", 4, INST, first * INST, 1); attr(prog, "a_crown", 4, INST, first * INST + 16, 1);
    attr(prog, "a_tint", 4, INST, first * INST + 32, 1, gl.UNSIGNED_BYTE, true);
  };
  // VAOs: the mesh program with the dynamic near buffer, the bake program, and the impostor quad (instances rebound per cell).
  const nearBuf = gl.createBuffer();
  let nearCap = 0;
  const meshVao = gl.createVertexArray();
  gl.bindVertexArray(meshVao); meshAttrs(meshProg); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bindVertexArray(null);
  const bakeVao = gl.createVertexArray();
  gl.bindVertexArray(bakeVao); meshAttrs(bakeProg); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bindVertexArray(null);
  const impVao = gl.createVertexArray();
  gl.bindVertexArray(impVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quad); attr(impProg, "a_corner", 2, 8, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIdx);
  gl.bindVertexArray(null);

  // ---- The impostor atlas ----
  let atlas = null;           // { grid, frame, albedo, normal, key, bytes }
  const formUniform = new Float32Array(SPECIES.length * 4);
  ranges.forEach((r, k) => formUniform.set([r.centre, r.bound, r.radius, r.evergreen], 4 * k));
  const rows = Math.ceil(SPECIES.length / FORMS_PER_ROW);

  function setMaterial(prog, k, season) {
    const sp = SPECIES[k], col = formColours(sp, season.leaf, season.autumn);
    gl.uniform4f(prog.uniforms.u_bark, ...col.bark, sp.id === "beech" ? 0.25 : 0.6);
    gl.uniform4f(prog.uniforms.u_leaf, ...col.leaf, col.share);
    gl.uniform4f(prog.uniforms.u_kind, sp.evergreen ? 1 : 0, CARD[sp.cards.kind], sp.cardLuminance, sp.marcescent);
    gl.uniform4f(prog.uniforms.u_form, ranges[k].centre, ranges[k].bound, ranges[k].radius, ranges[k].crownCentre);
  }

  /** Render the atlas for a grid and frame size and the season (leaf, autumn). `bindDetail` binds the noise texture. */
  function bake(grid, frame, season, bindDetail) {
    const W = FORMS_PER_ROW * grid * frame, Hh = rows * grid * frame;
    const levels = Math.max(1, Math.log2(frame) - 1);
    if (!atlas || atlas.grid !== grid || atlas.frame !== frame) {
      if (atlas) { gl.deleteTexture(atlas.albedo); gl.deleteTexture(atlas.normal); }
      const mk = () => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, W, Hh);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };
      atlas = { grid, frame, albedo: mk(), normal: mk(), levels, bytes: 0, width: W, height: Hh };
      let b = 0, w = W, h = Hh;
      for (let l = 0; l < levels; l++) { b += w * h * 4 * 2; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
      atlas.bytes = b;
    }
    // Scratch at four times the size, one form at a time, with a depth buffer: sixteen coverage samples per texel.
    const SS = 4, S2 = grid * frame * SS;
    const sAlb = gl.createTexture(), sNrm = gl.createTexture(), depth = gl.createRenderbuffer();
    for (const t of [sAlb, sNrm]) {
      gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, S2, S2);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, S2, S2);
    const fb = gl.createFramebuffer(), out = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sAlb, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, sNrm, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.colorMask(true, true, true, true); gl.depthMask(true);
    bindDetail();
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, cards);
    for (let k = 0; k < SPECIES.length; k++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, S2, S2);
      gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
      gl.useProgram(bakeProg.p);
      setMaterial(bakeProg, k, season);
      gl.bindVertexArray(bakeVao);
      for (let i = 0; i < grid; i++) for (let j = 0; j < grid; j++) {
        gl.viewport(i * frame * SS, j * frame * SS, frame * SS, frame * SS);
        gl.uniform3f(bakeProg.uniforms.u_dir, ...frameDirection(i, j, grid));
        gl.drawElements(gl.TRIANGLES, ranges[k].count, gl.UNSIGNED_SHORT, ranges[k].first * 2);
      }
      // Downsample both targets into this form's tile of the atlas (4 x 4 box).
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(downProg.p);
      gl.uniform2f(downProg.uniforms.u_texel, 1 / S2, 1 / S2);
      gl.bindVertexArray(emptyVao);
      const tx = (k % FORMS_PER_ROW) * grid * frame, ty = Math.floor(k / FORMS_PER_ROW) * grid * frame;
      for (const [src, dst] of [[sAlb, atlas.albedo], [sNrm, atlas.normal]]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, out);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        gl.viewport(tx, ty, grid * frame, grid * frame);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      gl.bindTexture(gl.TEXTURE_2D, cards);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    for (const t of [atlas.albedo, atlas.normal]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.generateMipmap(gl.TEXTURE_2D); }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.deleteFramebuffer(fb); gl.deleteFramebuffer(out); gl.deleteTexture(sAlb); gl.deleteTexture(sNrm); gl.deleteRenderbuffer(depth);
    atlas.key = season.leaf.toFixed(2) + "/" + season.autumn.toFixed(2);
    atlas.season = { ...season };
  }

  const bindTextures = () => {
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, cards);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, atlas?.albedo ?? null);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, atlas?.normal ?? null);
    gl.activeTexture(gl.TEXTURE0);
  };

  return {
    forms, ranges, INST,
    vertexBytes: verts.byteLength + idx.length * 2,
    atlas: () => atlas,
    /** The atlas's albedo (or normal) texture as a PNG data URL, for development captures. */
    atlasImage(which = "albedo") {
      if (!atlas) return null;
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, which === "normal" ? atlas.normal : atlas.albedo, 0);
      const px = new Uint8Array(atlas.width * atlas.height * 4);
      gl.readPixels(0, 0, atlas.width, atlas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb);
      const c = document.createElement("canvas"); c.width = atlas.width; c.height = atlas.height;
      const id = c.getContext("2d").createImageData(atlas.width, atlas.height);
      // Flip rows (GL's first row is the bottom), un-premultiply and brighten albedo x 4 for viewing, on grey.
      for (let y = 0; y < atlas.height; y++) for (let x = 0; x < atlas.width; x++) {
        const s0 = ((atlas.height - 1 - y) * atlas.width + x) * 4, d0 = (y * atlas.width + x) * 4, a = px[s0 + 3] / 255;
        for (let k = 0; k < 3; k++) id.data[d0 + k] = which === "normal" ? px[s0 + k] : Math.min(255, 90 * (1 - a) + px[s0 + k] * 4);
        id.data[d0 + 3] = 255;
      }
      c.getContext("2d").putImageData(id, 0, 0);
      return c.toDataURL("image/png");
    },
    /** Bake if the tier's atlas or the season changed. Returns true when it baked. */
    ensure(T, season, bindDetail) {
      if (!T) return false;
      const want = { leaf: season.leaf, autumn: season.autumn };
      if (atlas && atlas.grid === T.grid && atlas.frame === T.frame && Math.abs(atlas.season.leaf - want.leaf) < 0.04 && Math.abs(atlas.season.autumn - want.autumn) < 0.04) return false;
      bake(T.grid, T.frame, want, bindDetail);
      return true;
    },
    /** Upload the near list: Uint8Array of `count` instances in INST layout. */
    uploadNear(bytes) {
      gl.bindBuffer(gl.ARRAY_BUFFER, nearBuf);
      if (bytes.byteLength > nearCap) { nearCap = Math.max(bytes.byteLength, nearCap * 2, 64 * INST); gl.bufferData(gl.ARRAY_BUFFER, nearCap, gl.DYNAMIC_DRAW); }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, bytes);
    },
    /**
     * Draw the near meshes: `groups` = [{ form, first, count }] into the near buffer. lod = [mesh, fade, imp, impFade].
     * shadowVP: a light matrix for the shadow pass, or null. Returns draw calls.
     */
    drawMeshes(groups, lod, season, shadowVP = null) {
      gl.useProgram(meshProg.p);
      gl.uniform4f(meshProg.uniforms.u_lod, ...lod);
      gl.uniform1f(meshProg.uniforms.u_shadowPass, shadowVP ? 1 : 0);
      if (shadowVP) gl.uniformMatrix4fv(meshProg.uniforms.u_lightVP, false, shadowVP);
      bindTextures();
      gl.bindVertexArray(meshVao);
      let calls = 0;
      for (const g of groups) {
        if (!g.count) continue;
        setMaterial(meshProg, g.form, season);
        instAttrs(meshProg, nearBuf, g.first);
        gl.drawElementsInstanced(gl.TRIANGLES, ranges[g.form].count, gl.UNSIGNED_SHORT, ranges[g.form].first * 2, g.count);
        calls++;
      }
      gl.bindVertexArray(null);
      return calls;
    },
    /**
     * Draw impostors for the instance ranges `cells` = [{ start, count }] of `buf`. lod as drawMeshes; window: the
     * lidar window (scene x0 z0 x1 z1) or zeros. shadow: null, or { viewProj, light } for a shadow cascade.
     */
    drawImpostors(buf, cells, lod, window, shadow = null) {
      if (!atlas) return 0;
      gl.useProgram(impProg.p);
      gl.uniform4f(impProg.uniforms.u_lod, ...lod);
      gl.uniform4fv(impProg.uniforms["u_forms[0]"], formUniform);
      gl.uniform4f(impProg.uniforms.u_atlas, atlas.grid, FORMS_PER_ROW, rows, 0);
      gl.uniform4f(impProg.uniforms.u_window, ...window);
      gl.uniform4f(impProg.uniforms.u_castPass, shadow ? 1 : 0, shadow?.all ? 1 : 0, 0, 0);
      if (shadow) { gl.uniformMatrix4fv(impProg.uniforms.u_lightVP, false, shadow.viewProj); gl.uniform3f(impProg.uniforms.u_lightDir, ...shadow.light); }
      bindTextures();
      gl.bindVertexArray(impVao);
      let calls = 0;
      for (const c of cells) {
        instAttrs(impProg, buf, c.start);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, c.count);
        calls++;
      }
      gl.bindVertexArray(null);
      return calls;
    },
  };
}
