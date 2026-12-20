// The aircraft: the procedural C172 mesh shaded as PBR materials (clearcoat paint, bare metal, rubber, interior)
// into the G-buffer and the shadow cascades; its glazing and the spinning propeller's disc in a forward pass that
// reflects the atmosphere's own environment.
import { shader } from "./gpu.js";
import { FRAME_WGSL, ATMOS_WGSL, BRDF_WGSL } from "./shaders/common.js";
import { GBUF_WGSL } from "./terrain.js";
import { MAT } from "./lighting.js";
import { hingeMatrix as hingeOf, panelAtlas, decals, MATERIALS } from "./data/aircraft.js";

const MAX_MATERIALS = 48;
const PART_WGSL = /* wgsl */`
struct Part { model: mat4x4f, prevModel: mat4x4f, flags: vec4f }   // flags.x of an airframe part: its skin (SKIN)
// base rgb + metallic; roughness, clearcoat, textured, emissive; grain: frequency (1/m), normal and albedo amplitude, display glow
struct Material { base: vec4f, surf: vec4f, fx: vec4f }
struct Materials { m: array<Material, ${MAX_MATERIALS}> }
`;
/** How a part's painted skin is detailed (Part.flags.x): where its seams, rivet rows and corrugations run. */
const SKIN = { none: 0, fuselage: 1, wing: 2, flap: 3, tail: 4, elevator: 5, rudder: 6 };
const SKIN_OF = { fuselage: SKIN.fuselage, wingL: SKIN.wing, wingR: SKIN.wing, flapL: SKIN.flap, flapR: SKIN.flap, aileronL: SKIN.flap, aileronR: SKIN.flap, tail: SKIN.tail, elevator: SKIN.elevator, rudder: SKIN.rudder };
/** A material's `detail`: [grain frequency (1/m), normal amplitude, albedo amplitude]. */
const GRAIN = { leather: [900, 0.24, 0.10], fabric: [1300, 0.20, 0.12], pebble: [1400, 0.20, 0.08], wrinkle: [1200, 0.28, 0.10], tyre: [300, 0.12, 0.06] };
const REG = decals().registration, STRIPE = MATERIALS.find((m) => m.name === "paintStripe").baseColor;
const f = (v) => Number(v).toFixed(5);

const AC_WGSL = FRAME_WGSL + GBUF_WGSL + PART_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> P: Part;
@group(1) @binding(1) var<uniform> M: Materials;
@group(1) @binding(2) var atlasT: texture_2d<f32>;
@group(1) @binding(3) var atlasS: sampler;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) cur: vec4f,
  @location(1) prev: vec4f,
  @location(2) normal: vec3f,
  @location(3) @interpolate(flat) mat: u32,
  @location(4) ao: f32,
  @location(5) local: vec3f,
  @location(6) uv: vec2f,
  @location(7) nb: vec3f,
}
fn wrapd(c: f32, sp: f32) -> f32 { return (fract(c / sp + 0.5) - 0.5) * sp; }
// A lap seam at signed distance d (m) across it, running along t: a narrow groove and, 12 mm to its +d side, a row of
// rivet heads "pitch" apart (none if pitch <= 0). fw: the pixel's footprint (m), so a seam thinner than a pixel fades
// instead of aliasing and a rivet row becomes a faint line. Returns the normal's tilt across and along, and a darkening.
fn seam(d: f32, t: f32, fw: f32, pitch: f32, line: f32) -> vec3f {
  let w = max(0.0011, fw * 0.75);
  let g = exp(-d * d / (w * w)) * min(1.0, 0.0018 / w) * line;
  var o = vec3f(-d / w * g * 1.1, 0.0, g * 0.6);
  if (pitch > 0.0) {
    let e = d - 0.012;
    let rv = sat(1.5 - fw / 0.003);
    if (rv > 0.0) {
      let q = vec2f(e, wrapd(t, pitch)) / 0.003;
      let dome = exp(-dot(q, q));
      o += vec3f(q * dome * 0.5, dome * 0.12) * rv;
    }
    o.z += exp(-e * e / (w * w * 4.0)) * 0.05 * (1.0 - rv) * min(1.0, 0.004 / w);
  }
  return o;
}
struct Skin { g: vec3f, dark: f32, soot: f32, text: f32 }
// The painted skin's detail at body point p (frame B: x forward, y up, z right) with body normal n: g is added to the
// normal (body space), dark is dirt in seams and streaks, soot the exhaust's trail, text the registration's mask.
// ILLUSTRATIVE: frames, ribs and spars are spaced as a 172's look in photographs, not from its drawings.
fn skin(kind: i32, p: vec3f, n: vec3f, fw: f32, fv: vec3f) -> Skin {
  var s: Skin;
  s.g = vec3f(0.0); s.dark = 0.0; s.soot = 0.0; s.text = 0.0;
  let ex = vec3f(1.0, 0.0, 0.0); let ey = vec3f(0.0, 1.0, 0.0); let ez = vec3f(0.0, 0.0, 1.0);
  let sz = select(-1.0, 1.0, p.z > 0.0);
  let az = abs(p.z);
  if (kind == ${SKIN.fuselage}) {
    let side = abs(n.z) > 0.45;
    let level = abs(n.y) > 0.7;
    let around = select(p.y, p.z, level);
    let eAround = select(ey, ez, level);
    if (p.x < -1.72) {
      // Tailcone: frames every 0.44 m, a lap and a stringer's rivets along each side, the top's centre lap.
      let d = wrapd(p.x + 1.72, 0.44);
      let a = seam(d, around, fw, 0.028, 1.0);
      s.g += ex * a.x + eAround * a.y; s.dark += a.z;
      let bay = floor((p.x + 1.72) / 0.44 + 0.5);
      s.g += ex * (-sin(d / 0.44 * 6.2832) * 0.010 * (0.5 + hash21(vec2f(bay, sz * 3.0 + 7.0))));
      if (side) {
        let t = sat((-1.59 - p.x) / 3.81);
        let yc = mix(-0.086, 0.073, t); let hh = mix(0.476, 0.03, t);
        let b1 = seam(p.y - (yc + 0.42 * hh), p.x, fw, 0.03, 1.0);
        let b2 = seam(p.y - (yc - 0.5 * hh), p.x, fw, 0.03, 0.0);
        s.g += ey * (b1.x + b2.x) + ex * (b1.y + b2.y); s.dark += b1.z + b2.z;
      }
      if (n.y > 0.75) { let c = seam(p.z, p.x, fw, 0.03, 1.0); s.g += ez * c.x + ex * c.y; s.dark += c.z; }
    } else if (p.x < 1.176) {
      // Cabin: the frame behind the rear seats, the doors' sills, the baggage door on the left.
      let a = seam(p.x + 1.07, around, fw, 0.028, 1.0);
      s.g += ex * a.x + eAround * a.y; s.dark += a.z;
      if (side && p.x > -0.483 && p.x < 0.47) { let c = seam(-(p.y + 0.60), p.x, fw, 0.0, 1.3); s.g -= ey * c.x; s.dark += c.z; }
      if (side && p.z < 0.0) {
        let q = abs(p.xy - vec2f(-0.80, -0.30)) - vec2f(0.19, 0.24);
        if (max(q.x, q.y) > -0.03) {
          let c = seam(max(q.x, q.y), 0.0, fw, 0.0, 1.3);
          s.g += select(ey * sign(p.y + 0.30), ex * sign(p.x + 0.80), q.x > q.y) * c.x; s.dark += c.z;
        }
      }
    } else {
      // Cowl: the firewall's joint and the nose bowl's with their fasteners, the split line along each side.
      let a = seam(p.x - 1.176, around, fw, 0.075, 1.4);
      let b = seam(1.93 - p.x, around, fw, 0.06, 1.0);
      s.g += ex * (a.x - b.x) + eAround * (a.y + b.y); s.dark += a.z + b.z;
      if (side && p.x < 1.93) { let c = seam(p.y + 0.075, p.x, fw, 0.11, 1.4); s.g += ey * c.x + ex * c.y; s.dark += c.z; }
    }
    // The registration, read from outside on either side.
    if (side && p.x < ${f(REG.x0)} && p.x > ${f(REG.x1)}) {
      let t = (${f(REG.x0)} - p.x) / ${f(REG.x0 - REG.x1)};
      let v = (mix(${f(REG.yc0)}, ${f(REG.yc1)}, t) + ${f(REG.height / 2)} - p.y) / ${f(REG.height)};
      if (v > 0.0 && v < 1.0) {
        let uv = mix(vec2f(${f(REG.uv[0])}, ${f(REG.uv[1])}), vec2f(${f(REG.uv[2])}, ${f(REG.uv[3])}), vec2f(select(1.0 - t, t, p.z < 0.0), v));
        s.text = textureSampleLevel(atlasT, atlasS, uv, 0.0).r;
      }
    }
    // The exhaust's soot aft of the stack along the belly, and the belly's general grime.
    if (n.y < 0.2) {
      let dx = 1.37 - p.x;
      let wd = 0.05 + 0.09 * max(dx, 0.0);
      let u = (p.z - 0.16) / wd;
      s.soot = exp(-u * u) * exp(-max(dx, 0.0) / 1.4) * smoothstep(-0.02, 0.12, dx) * sat(0.4 - n.y * 2.0) * (0.5 + 0.5 * vnoise(vec2f(p.z * 40.0, p.x * 4.0))) * 0.75;
      s.dark += 0.16 * fbm(vec2f(p.x * 1.5, p.z * 18.0)) * sat(-n.y * 2.0 - 0.6);
    }
    // Rain streaks down the sides.
    if (side) { s.dark += 0.07 * vnoise(vec2f(p.x * 34.0, p.y * 2.2)) * vnoise(vec2f(p.x * 3.0, 4.0)); }
  } else if (kind == ${SKIN.wing}) {
    if (abs(n.y) > 0.3) {
      // Ribs every 0.46 m with the skin dished a little between them; the spars' rivet lines; streaks running aft.
      let d = wrapd(az - 0.52, 0.46);
      let a = seam(d, p.x, fw, 0.03, 1.0);
      let bay = floor((az - 0.52) / 0.46 + 0.5);
      s.g += ez * sz * (a.x - sin(d / 0.46 * 6.2832) * 0.009 * (0.4 + hash21(vec2f(bay, sz + 2.0)))) + ex * a.y;
      let b = seam(p.x - 0.16, p.z, fw, 0.03, 1.0);
      let c = seam(p.x + 0.40, p.z, fw, 0.03, 0.6);
      s.g += ex * (b.x + c.x) + ez * (b.y + c.y);
      s.dark += a.z + b.z + c.z + 0.07 * vnoise(vec2f(p.z * 55.0, p.x * 1.6));
    }
  } else if (kind == ${SKIN.flap} || kind == ${SKIN.elevator} || kind == ${SKIN.rudder}) {
    // Control surfaces and flaps: the 172's beaded (corrugated) skins, the beads running chordwise.
    let c = select(p.z, p.y, kind == ${SKIN.rudder});
    let facing = select(abs(n.y), abs(n.z), kind == ${SKIN.rudder});
    if (facing > 0.3) {
      // Raised beads 70 mm apart (ILLUSTRATIVE pitch) on a flat skin. Filtered along the one direction that matters:
      // the footprint ACROSS the beads (a view along them, as from behind, keeps them however oblique the surface is).
      let fc = select(fv.z, fv.y, kind == ${SKIN.rudder});
      let ph = c / 0.070 * 6.2832;
      let cs = 0.5 + 0.5 * cos(ph);
      let fade = sat(1.5 - fc / 0.024);
      s.g += select(ez, ey, kind == ${SKIN.rudder}) * (cs * cs * sin(ph) * 0.55 * fade);
      s.dark += (0.07 * (1.0 - cs) * (1.0 - cs)) * fade + 0.03 * (1.0 - fade);
    }
  } else if (kind == ${SKIN.tail}) {
    if (abs(n.y) > 0.6) {
      let a = seam(wrapd(az - 0.10, 0.36), p.x, fw, 0.03, 1.0);
      let b = seam(p.x + 4.76 + 0.10 * az, p.z, fw, 0.03, 1.0);
      s.g += ez * sz * a.x + ex * (a.y + b.x) + ez * b.y; s.dark += a.z + b.z;
    } else if (abs(n.z) > 0.6 && p.y > 0.2) {
      let a = seam(wrapd(p.y - 0.20, 0.31), p.x, fw, 0.03, 1.0);
      let b = seam((p.x + 4.415 + 0.925 * (p.y - 0.149) / 1.295) * 0.8, p.y, fw, 0.03, 1.0);
      s.g += ey * a.x + ex * (a.y + b.x) + ey * b.y; s.dark += a.z + b.z;
    }
  }
  return s;
}
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) k: vec4u, @location(3) uv: vec2f) -> VOut {
  var o: VOut;
  let world = (P.model * vec4f(p, 1.0)).xyz;
  let prevWorld = (P.prevModel * vec4f(p, 1.0)).xyz;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0);
  o.cur = F.viewProjNJ * vec4f(rel, 1.0);
  o.prev = F.prevViewProj * vec4f(curve(prevWorld - F.prevCamPos.xyz), 1.0);
  o.normal = (P.model * vec4f(n, 0.0)).xyz;
  o.mat = k.x; o.ao = f32(k.y) / 255.0; o.local = p; o.uv = uv; o.nb = n;
  return o;
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  // The atlas has no mips: four taps over the pixel's footprint stand in for them (its art is at most ~2x minified).
  let du = dpdx(i.uv) * 0.25; let dv = dpdy(i.uv) * 0.25;
  let face = (textureSampleLevel(atlasT, atlasS, i.uv + du + dv * 0.5, 0.0).rgb + textureSampleLevel(atlasT, atlasS, i.uv - du - dv * 0.5, 0.0).rgb
    + textureSampleLevel(atlasT, atlasS, i.uv + dv - du * 0.5, 0.0).rgb + textureSampleLevel(atlasT, atlasS, i.uv - dv + du * 0.5, 0.0).rgb) * 0.25;
  let fv = fwidth(i.local);
  let fw = length(fv);
  let fg = sqrt(length(dpdx(i.local)) * length(dpdy(i.local)));
  let m = M.m[min(i.mat, ${MAX_MATERIALS - 1}u)];
  var N = normalize(i.normal);
  var nb = normalize(i.nb);
  if (!front) { N = -N; nb = -nb; }
  var o: GOut;
  var id = ${MAT.default}.0; var param = 0.0;
  var rough = m.surf.x;
  var albedo = m.base.rgb;
  if (m.surf.z > 0.5) { albedo = face; }
  if (m.surf.y > 0.0) {
    id = ${MAT.clearcoat}.0;
    let s = skin(i32(P.flags.x + 0.5), i.local, nb, fw, fv);
    // Paint is not optically flat: a faint orange peel keeps reflections from looking like a mirror ball. On top of
    // it the skin's own relief (seams, rivets, beads, dished bays), turned from the body's frame to the world's.
    let q = i.local * 90.0;
    let q2 = i.local * 420.0;
    let peel = (vec3f(vnoise(q.xy), vnoise(q.yz + 7.0), vnoise(q.zx + 3.0)) - 0.5) * 0.012
      + (vec3f(vnoise(q2.xy), vnoise(q2.yz + 5.0), vnoise(q2.zx + 9.0)) - 0.5) * (0.014 * sat(1.5 - fw * 420.0));
    let g = s.g - nb * dot(s.g, nb);
    N = normalize(N + (P.model * vec4f(g, 0.0)).xyz + peel);
    // Wear: the coat is duller in patches, in the seams' dirt and where the exhaust has sooted it.
    let wear = fbm(i.local.xz * 2.3 + i.local.y * 1.7);
    let dirt = sat(s.dark);
    albedo = mix(albedo, vec3f(${STRIPE.map(f).join(", ")}), s.text);
    albedo = mix(albedo * (1.0 - 0.75 * dirt), vec3f(0.07, 0.06, 0.05), s.soot);
    rough = sat(rough + (wear - 0.5) * 0.22 + s.soot * 0.35 + dirt * 0.3);
    param = m.surf.y * (0.78 + 0.22 * smoothstep(0.3, 0.7, wear)) * (1.0 - 0.85 * s.soot) * (1.0 - 0.6 * dirt);
  }
  if (m.fx.x > 0.0) {
    // Upholstery, vinyl and textured paint: a grain in the normal, the albedo and the roughness, faded before it aliases.
    let q = i.local * m.fx.x;
    let fade = sat(1.6 - fg * m.fx.x * 1.3);
    let g3 = vec3f(vnoise(q.xz + q.y * vec2f(0.61, 0.27)), vnoise(q.zy * 1.03 + q.x * vec2f(0.41, 0.77) + 11.0), vnoise(q.yx * 0.97 + q.z * vec2f(0.53, 0.31) + 5.0)) - 0.5;
    N = normalize(N + (P.model * vec4f(g3, 0.0)).xyz * (m.fx.y * fade));
    albedo *= 1.0 + g3.x * m.fx.z * fade * 2.0;
    rough = sat(rough + g3.y * 0.25 * fade * (1.0 - smoothstep(0.9, 1.0, rough)));
  }
  // Occlusion the vertices do not carry: a matt, rough finish's own cavities (flat black paint, vinyl, cloth: their
  // sheen at grazing angles is far below a smooth dielectric's), and the cabin's enclosure (Part.flags.y: the share of
  // the sky an interior surface sees past the roof and walls; ILLUSTRATIVE, the sun itself is shadow-mapped).
  var occ = i.ao * P.flags.y;
  if (m.surf.y <= 0.0 && m.base.a < 0.9) { occ *= mix(1.0, 0.5 * mix(0.3, 1.0, smoothstep(0.008, 0.06, dot(m.base.rgb, vec3f(0.2126, 0.7152, 0.0722)))), smoothstep(0.7, 0.95, m.surf.x)); }
  if (m.surf.w > 0.0) { id = ${MAT.emissive}.0; param = sqrt(m.surf.w); }
  // A display's lit segments (drawn in one saturated orange) glow a little; the rest of its face is only lit.
  if (m.fx.w > 0.0) { id = ${MAT.emissive}.0; param = sqrt(m.fx.w * sat((face.r - 1.5 * face.g - face.b) * 3.0)); }
  o.albedo = vec4f(albedo, rough);
  o.normal = vec4f(N, id);
  o.mat = vec4f(m.base.a, occ, param, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

const GLASS_WGSL = FRAME_WGSL + ATMOS_WGSL + BRDF_WGSL + PART_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var envT: texture_2d<f32>;
@group(0) @binding(2) var linWrap: sampler;
@group(0) @binding(3) var transT: texture_2d<f32>;
@group(0) @binding(4) var lin: sampler;
@group(0) @binding(5) var irrT: texture_2d<f32>;
@group(1) @binding(0) var<uniform> P: Part;
struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) local: vec3f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) k: vec4u, @location(3) uv: vec2f) -> VOut {
  var o: VOut;
  let world = (P.model * vec4f(p, 1.0)).xyz;
  o.pos = F.viewProj * vec4f(curve(world - F.camPos.xyz), 1.0);
  o.world = world; o.normal = (P.model * vec4f(n, 0.0)).xyz; o.local = p;
  return o;
}
fn sunAt(world: vec3f) -> vec3f {
  let h = max((world.y - F.camPos.w) * 0.001, 0.0005);
  return F.sunE.rgb * sunTrans(transT, lin, h, F.sunDir.y);
}
// Glazing: acrylic. Mostly transmits; reflects the sky by Fresnel and the sun as a tight highlight.
@fragment fn fsGlass(i: VOut, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  var N = normalize(i.normal);
  let V = normalize(F.camPos.xyz - i.world);
  if (dot(N, V) < 0.0) { N = -N; }
  let nv = max(dot(N, V), 1e-3);
  let Fr = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  let R = reflect(-V, N);
  // From inside, the pane mirrors the cabin (dark trim and the black glareshield), not the sky and ground outside.
  let inside = P.flags.y < 0.99;
  var L = textureSampleLevel(envT, linWrap, envUv(R), 0.5).rgb * F.sunE.rgb * Fr * select(1.0, 0.22, inside);
  let H = normalize(V + F.sunDir.xyz);
  let nl = sat(dot(N, F.sunDir.xyz));
  let a = 0.05 * 0.05;
  L += (0.04 + 0.96 * pow(1.0 - sat(dot(V, H)), 5.0)) * dGGX(sat(dot(N, H)), a) * vSmith(nv, nl, a) * sunAt(i.world) * nl;
  // A little surface haze and dust catching the light, more at grazing angles.
  let haze = 0.012 + 0.03 * pow(1.0 - nv, 2.0);
  // The acrylic's own faint grey-green body colour: more of it through the longer path of an oblique look.
  let body = 0.035 + 0.16 * pow(1.0 - nv, 3.0);
  L += textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * F.sunE.rgb / PI * vec3f(0.55, 0.75, 0.62) * body * 0.35;
  L += (sunAt(i.world) * nl + textureSampleLevel(irrT, linWrap, envUv(N), 0.0).rgb * F.sunE.rgb) / PI * haze * vec3f(0.8, 0.85, 0.9);
  // Looking towards the sun through the pane: its film of dust scatters forward (a veil that brightens towards the
  // sun, blotchy with the film) and its fine scratches catch the light as short bright hairlines near the sun.
  // Restrained: an optical depth of about half a percent. The sun lights the film from either side of the pane.
  let vs = dot(-V, F.sunDir.xyz);
  if (vs > 0.0) {
    let pl = i.local;
    let film = 0.55 + 0.9 * fbm(pl.zy * 7.0 + pl.x * 3.0);
    let a1 = dot(pl, vec3f(0.31, 0.83, 0.46)); let b1 = dot(pl, vec3f(0.62, -0.52, 0.59));
    let a2 = dot(pl, vec3f(-0.44, 0.35, 0.83)); let b2 = dot(pl, vec3f(0.55, 0.80, -0.24));
    let hair = pow(vnoise(vec2f(a1 * 1400.0, b1 * 18.0)), 9.0) + pow(vnoise(vec2f(a2 * 1100.0, b2 * 14.0 + 3.0)), 9.0);
    let lit = sat(abs(dot(N, F.sunDir.xyz)) * 5.0);
    let veil = 0.0045 * film * (phaseHG(vs, 0.82) + 0.25 * phaseHG(vs, 0.45)) + 0.9 * hair * pow(vs, 28.0) * 0.02;
    L += sunAt(i.world) * lit * veil / max(nv, 0.25) * vec3f(1.0, 0.97, 0.92);
  }
  // Premultiplied over: the scene behind is dimmed by the tint and by what was reflected.
  let alpha = sat(0.05 + body + Fr + haze);
  return vec4f(min(L * F.sunE.w, vec3f(300.0)), alpha);
}
// The propeller at speed: the blades' time-average over the exposure is a translucent disc.
@fragment fn fsProp(i: VOut) -> @location(0) vec4f {
  let r = length(i.local.yz);          // local: x along the shaft, disc in yz, radius 1 at the tip
  if (r > 1.0 || r < P.flags.y) { discard; }
  // Fraction of the circumference the blades cover at this radius, softened into the tip.
  let chord = P.flags.z * (1.0 - 0.55 * smoothstep(0.55, 1.0, r)) * smoothstep(1.0, 0.94, r);
  var cover = sat(P.flags.x * chord / (2.0 * PI * max(r, 0.05)));
  // Residual blade ghosts from a finite shutter.
  let ang = atan2(i.local.z, i.local.y) + P.flags.w;
  cover *= 0.8 + 0.2 * cos(ang * P.flags.x);
  let N = normalize(i.normal);
  let V = normalize(F.camPos.xyz - i.world);
  let E = sunAt(i.world) * abs(dot(N, F.sunDir.xyz)) * 0.6 + textureSampleLevel(irrT, linWrap, envUv(N * sign(dot(N, V))), 0.0).rgb * F.sunE.rgb;
  // Blades: matt black behind (seen from the cockpit), painted grey in front; white and red bands at the tips.
  var albedo = select(vec3f(0.03), vec3f(0.09, 0.09, 0.095), dot(N, V) > 0.0);
  albedo = mix(albedo, vec3f(0.75), smoothstep(0.895, 0.905, r));
  albedo = mix(albedo, vec3f(0.5, 0.03, 0.03), smoothstep(0.945, 0.955, r));
  let H = normalize(V + F.sunDir.xyz);
  let spec = pow(sat(abs(dot(N, H))), 60.0) * 0.25;
  let L = (albedo / PI + spec) * E;
  return vec4f(min(L * F.sunE.w, vec3f(300.0)) * cover, cover);
}`;
export const WGSL = { aircraft: AC_WGSL, glass: GLASS_WGSL };

const PART_BYTES = 256;

export async function createAircraft(gpu, frameBuffer, shadowFrameBuffers, model, gbufFormats, atmo) {
  const { device } = gpu;
  const mod = await shader(gpu, "aircraft", AC_WGSL), fmod = await shader(gpu, "glass", GLASS_WGSL);
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }] });
  const bgl1 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 144 } },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} }] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
  const buffers = [{ arrayStride: 36, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "uint8x4" }, { shaderLocation: 3, offset: 28, format: "float32x2" }] }];
  const pipeline = device.createRenderPipeline({
    label: "aircraft", layout, vertex: { module: mod, entryPoint: "vs", buffers },
    fragment: { module: mod, entryPoint: "fs", targets: gbufFormats.map((format) => ({ format })) },
    primitive: { topology: "triangle-list", cullMode: "back", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" },
  });
  const shadowPipeline = device.createRenderPipeline({
    label: "aircraft shadow", layout, vertex: { module: mod, entryPoint: "vs", buffers },
    primitive: { topology: "triangle-list", cullMode: "none", ...(gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {}) },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -1, depthBiasSlopeScale: -1.5 },
  });
  const fbgl0 = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: {} }, { binding: 4, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: {} }] });
  const fbgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 144 } }] });
  const flayout = device.createPipelineLayout({ bindGroupLayouts: [fbgl0, fbgl1] });
  const blend = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "zero", dstFactor: "one" } };
  const fwd = (entry) => device.createRenderPipeline({
    label: entry, layout: flayout, vertex: { module: fmod, entryPoint: "vs", buffers },
    fragment: { module: fmod, entryPoint: entry, targets: [{ format: "rgba16float", blend }] },
    primitive: { topology: "triangle-list", cullMode: entry === "fsGlass" ? "back" : "none", frontFace: "ccw" },
    depthStencil: { format: "depth32float", depthWriteEnabled: false, depthCompare: "greater" },
  });
  const glassPipe = fwd("fsGlass"), propPipe = fwd("fsProp");

  // Geometry: one interleaved buffer per part.
  const mk = (data, usage) => { const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const parts = model.parts.map((p) => {
    const n = p.positions.length / 3;
    const raw = new ArrayBuffer(n * 36), f = new Float32Array(raw), u = new Uint8Array(raw);
    for (let k = 0; k < n; k++) {
      f.set(p.positions.subarray(k * 3, k * 3 + 3), k * 9); f.set(p.normals.subarray(k * 3, k * 3 + 3), k * 9 + 3);
      u[k * 36 + 24] = p.material[k]; u[k * 36 + 25] = Math.round((p.ao ? p.ao[k] : 1) * 255);
      if (p.uvs) f.set(p.uvs.subarray(k * 2, k * 2 + 2), k * 9 + 7);
    }
    return { ...p, vb: mk(new Uint8Array(raw), GPUBufferUsage.VERTEX), ib: mk(p.indices, GPUBufferUsage.INDEX), count: p.indices.length };
  });
  // The propeller disc: a unit disc in the local yz plane, both sides.
  const SEG = 64, dv = new ArrayBuffer((SEG + 2) * 36), df = new Float32Array(dv), di = new Uint32Array(SEG * 3);
  for (let k = 0; k <= SEG; k++) { const a = k / SEG * 2 * Math.PI; df.set([0, Math.cos(a), Math.sin(a), 1, 0, 0], (k + 1) * 9); }
  df.set([0, 0, 0, 1, 0, 0], 0);
  for (let k = 0; k < SEG; k++) di.set([0, k + 1, k + 2], k * 3);
  const disc = { vb: mk(new Uint8Array(dv), GPUBufferUsage.VERTEX), ib: mk(di, GPUBufferUsage.INDEX), count: di.length };

  const slots = parts.length + 1;
  const PU = new Float32Array(slots * PART_BYTES / 4);
  const pbuf = device.createBuffer({ size: PU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const MU = new Float32Array(MAX_MATERIALS * 12);
  model.materials.slice(0, MAX_MATERIALS).forEach((m, k) => {
    // A well-kept aeroplane: the data's weathered coat (0.6 at roughness 0.2) is drawn as a full, smooth one.
    const paint = (m.clearcoat ?? 0) > 0;
    MU.set([...m.baseColor, m.metallic ?? 0, paint ? 0.38 : m.roughness ?? 0.5, paint ? 1 : 0, m.texture ? 1 : 0, Math.max(...(m.emissive ?? [0])), ...(GRAIN[m.detail] ?? [0, 0, 0]), m.glow ?? 0], k * 12);
  });
  const mbuf = device.createBuffer({ size: MU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(mbuf, 0, MU);
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }] });
  const g0s = shadowFrameBuffers.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  // The instrument faces: the page's own dial drawing, on a canvas, as a texture.
  let atlas = null; try { atlas = panelAtlas(null); } catch (e) { console.warn("panel atlas:", e); }
  const aw = atlas?.width ?? 4, ah = atlas?.height ?? 4;
  const atlasT = device.createTexture({ size: [aw, ah], format: "rgba8unorm-srgb", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
  // The whole atlas once (its static art: the panel's sheet, the radios, the registration); then only the dials.
  let atlasWhole = false;
  const uploadAtlas = (state) => {
    const a = panelAtlas(state); if (!a) return;
    device.queue.copyExternalImageToTexture({ source: a.canvas }, { texture: atlasT }, atlasWhole && a.dial ? [a.dial.width, a.dial.height] : [aw, ah]);
    atlasWhole = true;
  };
  const atlasS = device.createSampler({ minFilter: "linear", magFilter: "linear" });
  const g1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 144 } }, { binding: 1, resource: { buffer: mbuf } }, { binding: 2, resource: atlasT.createView() }, { binding: 3, resource: atlasS }] });
  let atlasAt = -1e9;
  const fg0 = device.createBindGroup({ layout: fbgl0, entries: [{ binding: 0, resource: { buffer: frameBuffer } }, { binding: 1, resource: atmo.env.createView() }, { binding: 2, resource: atmo.linWrapU }, { binding: 3, resource: atmo.trans.createView() }, { binding: 4, resource: atmo.lin }, { binding: 5, resource: atmo.irr.createView() }] });
  const fg1 = device.createBindGroup({ layout: fbgl1, entries: [{ binding: 0, resource: { buffer: pbuf, size: 144 } }] });

  /** Body -> W as a column-major mat4 from the flight state, then each part's hinge about its axis. */
  const bodyMatrix = (s) => { const B = s.bodyToW, p = s.posW; return new Float32Array([B[0], B[3], B[6], 0, B[1], B[4], B[7], 0, B[2], B[5], B[8], 0, p[0], p[1], p[2], 1]); };
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let t = 0; for (let k = 0; k < 4; k++) t += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = t; } return o; };
  const ANGLE = { prop: "propAngle" };
  const angleOf = (kind, st) => st[ANGLE[kind] ?? kind] ?? 0;
  const partMatrix = (p, st) => { const body = bodyMatrix(st); if (!p.hinge) return body; return mul(body, hingeOf(p.hinge, angleOf(p.hinge.kind, st))); };
  const pd = model.propDisc;
  const discMatrix = (s) => {
    // Columns: the shaft axis (local x), and two radii in the disc plane, scaled to the blade radius.
    const ax = pd.axis, up0 = Math.abs(ax[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = norm(cross(up0, ax)), e2 = cross(ax, e1), r = pd.radius, c = pd.centre;
    return mul(bodyMatrix(s), new Float32Array([ax[0], ax[1], ax[2], 0, e1[0] * r, e1[1] * r, e1[2] * r, 0, e2[0] * r, e2[1] * r, e2[2] * r, 0, c[0], c[1], c[2], 1]));
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  let spinning = true;
  const isGlass = (p) => !!p.transparent;
  const isProp = (p) => p.name === "prop";
  return {
    parts,
    update(s, sPrev, time = 0) {
      spinning = (s.rpm ?? 0) > 400;
      if (atlas && Math.abs(time - atlasAt) > 0.5) { atlasAt = time; try { uploadAtlas(s); } catch (e) { atlas = null; console.warn("panel atlas:", e); } }
      parts.forEach((p, k) => { PU.set(partMatrix(p, s), k * 64); PU.set(partMatrix(p, sPrev), k * 64 + 16); PU[k * 64 + 32] = SKIN_OF[p.name] ?? SKIN.none; PU[k * 64 + 33] = p.group === "interior" ? 0.55 : 1; });
      const k = parts.length;
      PU.set(discMatrix(s), k * 64); PU.set(discMatrix(sPrev), k * 64 + 16);
      PU.set([pd.bladeCount ?? 2, (pd.hubRadius ?? 0.1) / pd.radius, pd.bladeChordFraction ?? 0.16, s.propAngle ?? 0], k * 64 + 32);
      device.queue.writeBuffer(pbuf, 0, PU);
    },
    draw(pass) {
      pass.setPipeline(pipeline); pass.setBindGroup(0, g0);
      parts.forEach((p, k) => { if (isGlass(p) || (spinning && isProp(p))) return; pass.setBindGroup(1, g1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawShadow(pass, cascade) {
      pass.setPipeline(shadowPipeline); pass.setBindGroup(0, g0s[cascade]);
      parts.forEach((p, k) => { if (isGlass(p) || (spinning && isProp(p))) return; pass.setBindGroup(1, g1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
    drawForward(pass) {
      pass.setBindGroup(0, fg0);
      if (spinning) { pass.setPipeline(propPipe); pass.setBindGroup(1, fg1, [parts.length * PART_BYTES]); pass.setVertexBuffer(0, disc.vb); pass.setIndexBuffer(disc.ib, "uint32"); pass.drawIndexed(disc.count); }
      pass.setPipeline(glassPipe);
      parts.forEach((p, k) => { if (!isGlass(p)) return; pass.setBindGroup(1, fg1, [k * PART_BYTES]); pass.setVertexBuffer(0, p.vb); pass.setIndexBuffer(p.ib, "uint32"); pass.drawIndexed(p.count); });
    },
  };
}
