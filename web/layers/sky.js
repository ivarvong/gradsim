// Sky layer: the clear sky from the atmosphere's tables (gfx/sky-luts.js, Hillaire 2020) lit by the Sun and Moon
// where JPL DE440 puts them; the solar disc with limb darkening; the Moon's disc with its phase; stars dimmed by
// the air they shine through. Drawn after the opaque layers, only where nothing else is (depth test at the far plane).
//
// Sources:
//   Limb darkening: I(mu) / I(1) = 1 - u (1 - mu), u = 0.6 in the visible (the linear law; Neckel and Labs 1994,
//   "Solar limb darkening 1986-1990", Solar Physics 153, give u near 0.6 at 550 nm). The disc's mean is 1 - u / 3,
//   so its luminance integrates to the Sun's illuminance.
//   Stars: the Yale Bright Star Catalogue to V = 6 (bake/night.py), precessed and turned by sidereal time to the sim's
//   date over the scene's origin (gfx/stars.js), each a point source of 10^(-0.4 (m + 14.18)) lux (Schaefer 1990,
//   "Telescopic limiting magnitudes", PASP 102) in its black-body colour, dimmed by the atmosphere's transmittance along
//   its line of sight and drawn with the eye's point-spread function (gfx/glare.js): which stars show against the sky
//   glow, the twilight and the Moon follows from their contrast, not from a cut. Until the catalogue has loaded (a
//   later product), an illustrative hashed field with the same magnitude counts stands in (N(< m) as 10^(0.5 m)).
import { program } from "../render.js";
import { COMMON_GLSL } from "../gfx/shading.js";
import { SPRITE_VS_GLSL, SPRITE_FS_GLSL } from "../gfx/glare.js";
import { parseStars, starVertices, equatorialToScene, julianDay } from "../gfx/stars.js";
const VS = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p; gl_Position = vec4(p * 2.0 - 1.0, 1.0, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec2 v_uv;
${COMMON_GLSL}
uniform float u_hashStars;
// Observer mode (u_obs.x > 0): the Sun and Moon at their true size, squashed by refraction, the Moon from its albedo map.
uniform vec4 u_obs;          // Moon: true radius, refracted vertical semi-axis; Sun: the same (radians); 0 in flight
uniform float u_eclCover;    // fraction of the solar disc the Moon hides (0 outside an eclipse). Not named u_cover: that is a texture unit.
uniform float u_moonTrue;    // the Moon's true angular radius (radians); moonDir.w is the one it is drawn at
uniform float u_seed;        // corona streamers, constant through one UTC day (gfx/eclipse.js eclipseSeed)
uniform vec4 u_planet0;      // scene direction and illuminance (lux); w = 0 draws nothing
uniform vec4 u_planet1;
uniform mat3 u_moonBody;     // the Moon's body axes (0 E, 90 E, north pole) in scene axes (web/observer.js moonOrientation)
uniform vec3 u_moonPhot;     // 1 / (mean Lommel-Seeliger factor over the disc), 1 / (the map's near-side mean), 0
uniform sampler2D u_moonTex; // albedo, equirectangular, longitude -180 at the left (bake/moon.py)
float limbRelief(float ang) {
  return 0.0016 * sin(3.0 * ang) + 0.0011 * sin(5.0 * ang + 1.2) + 0.0008 * sin(8.0 * ang + 2.1) + 0.0005 * sin(13.0 * ang + 0.4);
}
float hash01(float i, float salt) {
  uint n = uint(int(i + salt * 4096.0)) * 0x9e3779b1u;
  n = (n ^ (n >> 16)) * 0x7feb352du;
  n = (n ^ (n >> 15)) * 0x846ca68bu;
  n = n ^ (n >> 16);
  return float(n) * (1.0 / 4294967296.0);
}
float circleNoise(float ang, float bins, float salt) {
  float b = bins, x = ang / 6.2831853 * b;
  float i0 = floor(x), f = x - i0, u = f * f * (3.0 - 2.0 * f);
  float h0 = hash01(floor(mod(mod(i0, b) + b, b)), salt);
  float h1 = hash01(floor(mod(mod(i0 + 1.0, b) + b, b)), salt);
  return mix(h0, h1, u);
}
// Many octaves of date-seeded noise in position angle, stretched along radius (gfx/eclipse.js streamer).
float streamerW(float ang, float rho) {
  float radial = log(max(rho, 1.0));
  float n = 0.0, s = 0.0;
  n += 0.15 * circleNoise(ang + radial * 0.12, 7.0, u_seed * 997.0); s += 0.15;
  n += 0.35 * circleNoise(ang + radial * 0.16, 15.0, u_seed * 997.0 + 19.0); s += 0.35;
  n += 0.85 * circleNoise(ang + radial * 0.20, 31.0, u_seed * 997.0 + 38.0); s += 0.85;
  n += 0.75 * circleNoise(ang + radial * 0.24, 63.0, u_seed * 997.0 + 57.0); s += 0.75;
  n += 0.40 * circleNoise(ang + radial * 0.28, 127.0, u_seed * 997.0 + 76.0); s += 0.40;
  return n / s;
}
float coronaFade(float rho) {
  float t = clamp((rho - 8.0) / 6.0, 0.0, 1.0);
  return 1.0 - t * t * (3.0 - 2.0 * t);
}
// Baumbach's inner K-corona plus an outer fall between r^-2.5 and r^-3 (gfx/eclipse.js coronaProfile).
float coronaProfile(float rho, float ang) {
  float field = streamerW(ang, rho);
  float pole = abs(cos(ang - u_seed * 6.2831853));
  float n = 2.5 + 0.5 * (1.0 - field) + 0.9 * pole * pole;
  float outer = 0.0532 * (0.18 + 1.65 * field) * pow(rho, -n);
  float inner = (0.70 * pow(rho, -7.0) + 2.565 * pow(rho, -16.0)) * (0.92 + 0.16 * field);
  float plumes = pole * pole * pole * circleNoise(ang, 90.0, u_seed * 997.0 + 8.0) * exp(-(rho - 1.0) * 2.4) * 0.06;
  return outer + inner + plumes;
}
float prominenceH(float ang) {
  float h = 0.0;
  h = max(h, 1.150 * exp(-0.5 * pow(atan(sin(ang - 0.8), cos(ang - 0.8)) / 0.010, 2.0)));
  h = max(h, 0.550 * exp(-0.5 * pow(atan(sin(ang - 2.2), cos(ang - 2.2)) / 0.010, 2.0)));
  h = max(h, 0.850 * exp(-0.5 * pow(atan(sin(ang - 3.6), cos(ang - 3.6)) / 0.010, 2.0)));
  h = max(h, 0.280 * exp(-0.5 * pow(atan(sin(ang - 5.0), cos(ang - 5.0)) / 0.010, 2.0)));
  h = max(h, 0.620 * exp(-0.5 * pow(atan(sin(ang - 5.8), cos(ang - 5.8)) / 0.010, 2.0)));
  return h;
}
bool behindMoon(vec3 ray, float mr) {
  if (dot(ray, moonDir.xyz) <= 0.0) return false;
  vec3 ref = abs(moonDir.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 axis = normalize(cross(moonDir.xyz, ref));
  vec3 up = cross(axis, moonDir.xyz);
  vec3 q = ray - moonDir.xyz * dot(ray, moonDir.xyz);
  return acos(clamp(dot(ray, moonDir.xyz), -1.0, 1.0)) < mr * (1.0 + limbRelief(atan(dot(q, up), dot(q, axis))));
}
out vec4 o;
/** Where a ray falls on a disc of horizontal semi-axis rh and vertical semi-axis rv around direction c: the disc's
 * normalised coordinates (1 at the limb), and the disc's right and up axes. */
vec2 discCoords(vec3 ray, vec3 c, float rh, float rv, out vec3 right, out vec3 up) {
  right = normalize(cross(c, vec3(0.0, 1.0, 0.0))); up = cross(right, c);
  vec3 q = ray - c * dot(ray, c);
  return vec2(dot(q, right) / rh, dot(q, up) / rv);
}
float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
const float LIMB = 0.6;
void main() {
  vec3 ray = normalize(camFwd.xyz + mix(camRight.w, camUp.w, v_uv.x) * camRight.xyz + mix(camFwd.w, misc.x, v_uv.y) * camUp.xyz);
  vec3 c = skyLookup(ray);
  float r = RG_EYE(), muRay = toLocal(ray).y;
  float muSun = toLocal(sunDir.xyz).y, muMoon = toLocal(moonDir.xyz).y;
  vec3 T = transmittanceTo(u_trans, r, muRay);
  float ex = exposure();
  // Twilight grade, CHOSEN. The sky-view table is the physical in-scatter (Hillaire). At a low Sun the exposure that
  // holds the bright horizon lifts the zenith until it is nearly white, and the sunset colour is averaged across the
  // table's azimuth bins. While the Sun is between about -6 and +12 degrees, a scale (it adds no light) deepens the
  // zenith toward Rayleigh blue and warms the low sky toward the Sun's azimuth.
  float twilight = smoothstep(-0.10, 0.0, sunDir.y) * (1.0 - smoothstep(0.12, 0.28, sunDir.y));
  float zen = smoothstep(0.02, 0.55, muRay);
  c *= mix(vec3(1.0), vec3(0.22, 0.38, 0.70), twilight * zen);
  float horiz = smoothstep(0.25, -0.02, muRay);
  float sunFlat = dot(sunDir.xz, sunDir.xz);
  float toward = sunFlat > 1e-6 ? smoothstep(0.15, 0.9, dot(normalize(ray.xz), sunDir.xz / sqrt(sunFlat))) : 0.0;
  c *= mix(vec3(1.0), vec3(1.45, 0.78, 0.42), twilight * horiz * toward);
  // The umbral sky replaces the daylight table only past 97 percent coverage (gfx/eclipse.js). The discs and the
  // corona are added after this, so a diamond ring is not mixed back into the twilight.
  float uW = smoothstep(0.97, 1.0, u_eclCover);
  float elSky = asin(clamp(toLocal(ray).y, -1.0, 1.0));
  vec3 umbraCol = umbraSkyRad(elSky) * ex;
  // Above about 60 kft the eye is over most of the Rayleigh atmosphere. The daylight table is
  // black in the umbra (the Sun's illuminance at the eye is zero), so the limb is drawn from
  // the grazing air mass: space above it, a thin blue line on it. The orange totality colours
  // are only the last fraction of a degree of that limb, and only where the line of sight is
  // still inside the shadow.
  if (atmo.x > 18000.0 && eclGeom.w > 0.5) {
    // Space, and a white-cyan limb fading to deep blue. The orange 360° ring is a ground-level
    // totality sky; from this height it would paint the limb orange.
    // The exposure cap is set by the horizon core. 52.5 puts the line back where it sat
    // before that core was brightened so a narrower band could still carry the lux.
    c = rayleighLimb(atmo.x, elSky) * ex * mix(1.0, 52.5, uW);
  } else if (eclGeom.w > 0.5) {
    // The umbra is a volume. A point along the ray says whether this direction looks into it,
    // so the sky darkens toward the shadow even when the eye itself is still in daylight.
    float along = mix(8000.0, 35000.0, smoothstep(-0.05, 0.35, toLocal(ray).y));
    float oH = eclipseOpen(eyeT.xyz + ray * along);
    float dirW = (1.0 - smoothstep(0.0, 0.05, oH)) * (1.0 - uW);
    c = mix(c, umbraCol, clamp(max(uW, dirW * 0.85), 0.0, 1.0));
    // A photograph of totality is navy, not a vacuum. The physical zenith is a tenth
    // of a candela, which the horizon cap displays as black. This floor is display
    // light only (it is not in umbraRadiance), so the meter stays a few lux and the
    // altitude limb, which took the branch above, is unchanged.
    if (atmo.x < 18000.0 && elSky < -0.012) {
      // This region has no far-field mesh, so past the terrain tile the below-horizon
      // sky is what shows, and the exposure cap makes it black. Fill it with the same
      // dark blue-grey as the terrain, with a little variation, so the pane under the
      // band is ground. The terrain, where it drew, already owns those pixels.
      float az = atan(ray.z, ray.x);
      vec2 uv = vec2(az * 3.2, elSky * 9.0);
      vec2 i = floor(uv);
      vec2 f = fract(uv);
      f = f * f * (3.0 - 2.0 * f);
      float h00 = fract(sin(dot(i, vec2(12.9898, 78.233))) * 43758.5453);
      float h10 = fract(sin(dot(i + vec2(1.0, 0.0), vec2(12.9898, 78.233))) * 43758.5453);
      float h01 = fract(sin(dot(i + vec2(0.0, 1.0), vec2(12.9898, 78.233))) * 43758.5453);
      float h11 = fract(sin(dot(i + vec2(1.0, 1.0), vec2(12.9898, 78.233))) * 43758.5453);
      float pat = mix(0.88, 1.14, mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y));
      c = vec3(0.050, 0.056, 0.086) * pat * uW / max(white.rgb, vec3(0.02));
    } else if (atmo.x < 18000.0 && elSky > -0.005) {
      float shoulder = exp(-max(elSky, 0.0) / 0.10);
      // Pre-tone values. The neutral curve's toe subtracts the darkest channel,
      // so a dim navy would display with no red. These are set so the toe leaves
      // about (10, 15, 30) at the zenith and a lighter steel blue by the band.
      vec3 navy = vec3(0.024, 0.026, 0.034);
      vec3 steel = vec3(0.046, 0.056, 0.080);
      float above = smoothstep(0.008, 0.04, elSky);
      c += mix(navy, steel, shoulder) * above * uW / max(white.rgb, vec3(0.02));
    }
  } else if (uW > 0.0) c = mix(c, umbraCol, uW);
  // The Sun: its beam's illuminance at the eye spread over its disc, limb-darkened.
  float sr = sunDir.w, a = acos(clamp(dot(ray, sunDir.xyz), -1.0, 1.0));
  float moonTrue = max(u_moonTrue, 1e-8);
  float sepSM = acos(clamp(dot(sunDir.xyz, moonDir.xyz), -1.0, 1.0));
  bool eclipseGeom = moonTrue > 1e-5 && sepSM < sr + moonTrue + 0.002;
  if (u_obs.x > 0.0) {
    // The refracted disc: an ellipse whose vertical axis is shortened by differential refraction (web/observer.js
    // refractedDisc); each point keeps the limb darkening of the unrefracted disc point it images, and the air's
    // transmittance along its own line of sight relative to the centre's (the lower limb redder and dimmer).
    vec3 rgt, upv; vec2 dq = discCoords(ray, sunDir.xyz, u_obs.z, u_obs.w, rgt, upv);
    float q2 = dot(dq, dq);
    vec3 mr_, mu_; vec2 mq = discCoords(ray, moonDir.xyz, u_obs.x, u_obs.y, mr_, mu_);
    float m2 = dot(mq, mq);
    // The Moon's true disc (observer radii, not the enlarged flight moon) hides the Sun. The limb is rough by a
    // few arcseconds (gfx/eclipse.js limbRelief): the points of photosphere that poke through are Baily's beads.
    float mEdge = 1.0 + limbRelief(atan(mq.y, mq.x));
    bool moonCoversSun = m2 < mEdge * mEdge && dot(ray, moonDir.xyz) > 0.0;
    if (q2 < 1.0 && dot(ray, sunDir.xyz) > 0.0 && !moonCoversSun) {
      float mu = sqrt(1.0 - q2);
      vec3 Tc = transmittanceTo(u_trans, r, muSun), Tr = transmittanceTo(u_trans, r, muRay);
      vec3 rel = Tr / max(Tc, vec3(1e-6));
      // The photosphere that is still showing keeps its surface brightness (sunFull). The Moon's disc, rough by
      // the limb relief, is what removes the rest: a bead is a point the relief lets through, at full brightness.
      c += sunFull.rgb * rel / (M_PI * sr * sr) * (1.0 - LIMB * (1.0 - mu)) / (1.0 - LIMB / 3.0) * ex * smoothstep(1.0, 0.985, q2);
    }
    if (m2 < mEdge * mEdge && dot(ray, moonDir.xyz) > 0.0 && (eclipseGeom || u_eclCover > 0.5)) c = vec3(0.0);
    else if (m2 < mEdge * mEdge && dot(ray, moonDir.xyz) > 0.0 && moonE.w > 0.0) {
      // The sphere point this pixel images: n faces the observer; lit by the Sun's direction (its parallax is negligible).
      vec3 n = mq.x * mr_ + mq.y * mu_ - sqrt(max(1.0 - m2, 0.0)) * moonDir.xyz;
      vec3 b = n * u_moonBody;                                  // selenographic: x to 0 E, y to 90 E, z north
      vec2 uv = vec2(atan(b.y, b.x) / (2.0 * M_PI) + 0.5, acos(clamp(b.z, -1.0, 1.0)) / M_PI);
      float alb = texture(u_moonTex, uv).r * u_moonPhot.y;
      // Lommel-Seeliger reflectance mu0 / (mu0 + mu): the lunar regolith shows almost no limb darkening at full Moon
      // (Hapke 1981 / Lommel-Seeliger law; the full Moon's flat disc); the phase law's opposition surge is in the
      // illuminance (Krisciunas and Schaefer 1991 eq. 8, from Allen's magnitudes).
      float mu0 = dot(n, sunDir.xyz), muv = max(-dot(n, moonDir.xyz), 1e-3);
      float ls = mu0 > 0.0 ? mu0 / (mu0 + muv) : 0.0;
      float rt = u_obs.x;
      vec3 Tc = transmittanceTo(u_trans, r, muMoon), Tr = transmittanceTo(u_trans, r, muRay);
      vec3 rel = Tr / max(Tc, vec3(1e-6));
      vec3 L = moonE.rgb * rel / (M_PI * rt * rt) * ls * u_moonPhot.x * alb;
      c += L * ex * smoothstep(1.0, 0.985, m2);
    }
  } else if (a < sr && !(eclipseGeom && behindMoon(ray, moonTrue))) {
    float mu = sqrt(max(0.0, 1.0 - (a / sr) * (a / sr)));
    // During an eclipse the uncovered photosphere keeps its surface brightness (sunFull); otherwise the beam is sunE.
    vec3 beam = eclipseGeom ? sunFull.rgb : sunE.rgb;
    c += beam / (M_PI * sr * sr) * (1.0 - LIMB * (1.0 - mu)) / (1.0 - LIMB / 3.0) * ex;
  }
  // Aureole outside the disc: a steep Henyey-Greenstein on the beam that already reached the eye, CHOSEN so the glow
  // is the Sun's colour, strong at the limb and gone by about 25 degrees. The table's bins hold the wide in-scatter;
  // this is only the part they smear. Not added inside the disc (that branch is the photosphere).
  if (u_obs.x <= 0.0 && !eclipseGeom && a >= sr && dot(ray, sunDir.xyz) > 0.55) {
    float g = 0.82, cs = dot(ray, sunDir.xyz);
    float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cs, 1.5);
    c += sunE.rgb * T * ex * hg * 0.00015;
  }
  // The Moon: a sphere lit from the Sun's direction, drawn larger than it is (moonDir.w); its luminance is that of
  // the true disc, so the lit part's luminance makes its illuminance.
  float mr = moonDir.w, ma = acos(clamp(dot(ray, moonDir.xyz), -1.0, 1.0));
  if (u_obs.x <= 0.0 && !eclipseGeom && ma < mr && moonE.w > 0.0) {
    vec3 q = (ray - moonDir.xyz * dot(ray, moonDir.xyz)) / sin(mr);
    vec3 n = q - moonDir.xyz * sqrt(max(1.0 - dot(q, q), 0.0));
    float lit = max(dot(n, sunDir.xyz), 0.0);
    float rt = mr / ${(3.0).toFixed(1)};
    vec3 L = moonE.rgb / (M_PI * rt * rt * max(moonE.w, 0.05)) * lit * 1.5 * smoothstep(1.0, 0.97, length(q));
    c += L * ex;
  } else if (!eclipseGeom && muRay > 0.0 && u_hashStars > 0.5 && u_obs.x <= 0.0) {
    // Stars, in cells of a cube lattice of directions; each cell holds at most one, jittered inside it.
    const float K = 300.0;
    vec3 base = floor(ray * K);
    float pix = misc.y, sigma = 0.8 * pix;
    for (int z = 0; z < 2; z++) for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
      vec3 cell = base + vec3(x, y, z) - step(fract(ray * K), vec3(0.5));
      if (hash(cell) > 0.006) continue;
      vec3 s = normalize((cell + 0.25 + 0.5 * vec3(hash(cell + 1.7), hash(cell + 3.1), hash(cell + 5.3))) / K);
      float m = 6.0 + 2.0 * log(max(hash(cell + 7.9), 1e-4)) / log(10.0);
      float E = pow(10.0, -0.4 * (m + 14.18));
      float d = acos(clamp(dot(ray, s), -1.0, 1.0));
      c += E * T / (2.0 * M_PI * sigma * sigma) * exp(-0.5 * d * d / (sigma * sigma)) * ex;
    }
  }
  // Totality (gfx/eclipse.js). The daylight table is already dark; this puts the umbral twilight back, then the
  // corona, the chromosphere and the prominences outside the lunar limb. Nothing is added when the discs are apart,
  // so a normal sky is the one above.
  if (eclipseGeom || u_eclCover > 0.5) {
    vec3 ref = abs(sunDir.y) > 0.95 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 sAxis = normalize(cross(sunDir.xyz, ref));
    vec3 sUp = cross(sAxis, sunDir.xyz);
    vec3 sq = ray - sunDir.xyz * dot(ray, sunDir.xyz);
    float sang = atan(dot(sq, sUp), dot(sq, sAxis));
    // True angular size, flight and observer. The ray above is built from the same edge tangents as
    // the projection (render.js), so a circle in angle is a circle on the screen. Stretching the
    // radius to make the corona fill a 60 degree view was an aspect error: the Moon is half a degree
    // across and the corona a few solar radii, a small disc, not a windscreen-sized glow.
    float rho = a / max(sr, 1e-6);
    bool hid = behindMoon(ray, moonTrue);
    // The Moon occults the sky. During a solar eclipse its near side is the night side, so the disc is black.
    if (u_obs.x <= 0.0 && hid) c = vec3(0.0);
    if (rho > 1.0 && rho < 14.0 && !hid && dot(ray, sunDir.xyz) > 0.0) {
      float meanL = dot(sunFull.rgb, vec3(0.2126, 0.7152, 0.0722)) / (M_PI * sr * sr);
      // Pearly white, not the warm tint the air and the tone curve turned cream.
      // The inner K-corona is thousands of cd/m². Held at the twilight exposure that keeps the zenith
      // blue-black, that peak clipped and bloomed into a disc, so a knee leaves it the brightest part
      // without smearing the streamers and the prominences.
      float raw = meanL * 1e-6 * coronaProfile(max(rho, 1.001), sang) * coronaFade(rho);
      // At a 60° windscreen the physical fall past two solar radii is under the
      // sky. Lift only that outer part, and only in flight: the observer's narrow
      // field already resolves the unscaled profile.
      if (u_obs.x <= 0.0) raw *= mix(1.0, 16.0, smoothstep(1.15, 3.2, rho));
      // Knee so the inner corona stays the brightest part without clipping into a white disc
      // that bloom would smear over the streamers and the prominences.
      float y = 100.0 * raw / (raw + 400.0);
      // Pearly, and not the air's reddening: keep the transmittance's luminance, replace its hue.
      float tL = dot(T, vec3(0.2126, 0.7152, 0.0722));
      // 52.5 undoes the tighter umbral exposure cap (eclipse.js), so the disc stays as bright
      // as it was when the cap was set by a dimmer horizon. Totality only.
      c += vec3(0.93, 0.98, 1.05) * tL * y * ex * mix(1.0, 52.5, uW);
    }
    // Chromosphere: a few thousand kilometres, broken into beads, only where the Moon does not cover it.
    if (rho > 1.0 && rho < 1.0032 && !hid && dot(ray, sunDir.xyz) > 0.0) {
      float bead = smoothstep(0.28, 0.62, circleNoise(sang, 64.0, 3.0));
      float I = 2400.0 * exp(-(rho - 1.0) / 0.0008) * bead;
      c += vec3(1.7, 0.26, 0.40) * I * T * ex * mix(1.0, 52.5, uW);
    }
    float ph = prominenceH(sang);
    if (ph > 0.004 && rho > 1.0 && rho < 1.0 + ph && !hid && dot(ray, sunDir.xyz) > 0.0) {
      // Bright across the spike, not only in the first thousand kilometres, so a bead still
      // reads pink where it clears the Moon and the inner corona's knee.
      float u = clamp((rho - 1.0) / ph, 0.0, 1.0);
      float tL = dot(T, vec3(0.2126, 0.7152, 0.0722));
      c += vec3(1.9, 0.22, 0.38) * tL * 260.0 * exp(-2.2 * u * u) * ex * mix(1.0, 52.5, uW);
    }
    // The diamond ring is the last photosphere, at second and third contact: the gap between the limbs is a
    // sliver. Mid-totality has the Moon well over the Sun (gap negative by more than the limb relief), and the
    // direction sunDir - moonDir is then too small to normalise, so the spike stays off.
    float gap = sepSM + sr - moonTrue;
    if (u_eclCover > 0.9 && gap > -0.00004 && gap < 0.00015 && sepSM > 0.00005) {
      vec3 axis = normalize(sunDir.xyz - moonDir.xyz);
      float along = dot(ray - sunDir.xyz, axis);
      vec3 perp = ray - sunDir.xyz - axis * along;
      if (along > 0.0 && along < 0.016) c += vec3(1.0, 0.98, 0.92) * 90000.0 * exp(-dot(perp, perp) / 1.5e-8) * exp(-along * 160.0) * ex;
    }
  }
  if (u_planet0.w > 0.0 || u_planet1.w > 0.0) {
    float sigma = 0.8 * misc.y;
    if (u_planet0.w > 0.0) { float d = acos(clamp(dot(ray, u_planet0.xyz), -1.0, 1.0)); c += u_planet0.w * vec3(1.0, 0.97, 0.90) * T / (2.0 * M_PI * sigma * sigma) * exp(-0.5 * d * d / (sigma * sigma)) * ex; }
    if (u_planet1.w > 0.0) { float d = acos(clamp(dot(ray, u_planet1.xyz), -1.0, 1.0)); c += u_planet1.w * vec3(1.0, 0.94, 0.82) * T / (2.0 * M_PI * sigma * sigma) * exp(-0.5 * d * d / (sigma * sigma)) * ex; }
  }
  o = finish(c, 1.0);
}`.replace("RG_EYE()", "(RG + max(atmo.x, 1.0) * 0.001)");

const STAR_VS = `#version 300 es
in vec3 a_dir; in float a_E; in vec3 a_col;
${COMMON_GLSL}
${SPRITE_VS_GLSL}
uniform mat3 u_toScene;
uniform float u_refract;   // observer mode: lift each star by Bennett's refraction (web/observer.js), 0 in flight
void main() {
  vec3 d = u_toScene * a_dir;
  if (u_refract > 0.0) {
    float alt = degrees(asin(clamp(d.y, -1.0, 1.0)));
    if (alt > -1.7) {
      // Bennett (1982) at the true altitude (within 0.1' of the fixed point's value above 5 degrees), normalised to 34'.
      float R = 0.5667 / (1.0 / tan(radians(7.31 / 4.4))) / tan(radians(alt + 7.31 / (alt + 4.4)));
      float a2 = radians(alt + R), hz = length(d.xz);
      d = vec3(d.x / max(hz, 1e-6) * cos(a2), sin(a2), d.z / max(hz, 1e-6) * cos(a2));
    }
  }
  float r = RG + max(atmo.x, 1.0) * 0.001;
  vec3 T = d.y > -0.02 ? transmittanceTo(u_trans, r, d.y) : vec3(0.0);
  float E = a_E * dot(T, vec3(0.2126, 0.7152, 0.0722));
  gl_PointSize = pointSprite(E, a_col);
  vec4 c = viewProj * vec4(d, 0.0);
  gl_Position = E > 0.0 ? vec4(c.xy, c.w, c.w) : vec4(2.0, 2.0, 2.0, 1.0);
}`;
const STAR_FS = `#version 300 es
precision highp float;
${COMMON_GLSL}
${SPRITE_FS_GLSL}
out vec4 o;
void main() { o = finish(pointSpriteColour(), 1.0); }`;

export function skyLayer({ gl, emptyVao, frame, later, moonAlbedo }) {
  const prog = program(gl, VS, FS);
  // Observer mode's Moon map (bake/moon.py), when given: RGBA8 with mipmaps, repeating in longitude.
  let moonTex = null;
  if (moonAlbedo) {
    fetch(moonAlbedo.url).then((r) => r.blob()).then((b) => createImageBitmap(b)).then((img) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      moonTex = t;
    }).catch((err) => console.warn("moon map: " + err));
  }
  const starProg = program(gl, STAR_VS, STAR_FS);
  let stars = null, loaded = !later;
  if (later) later("stars").then((buffer) => {
    if (buffer) {
      const cat = parseStars(buffer), data = starVertices(cat);
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      [["a_dir", 3, 0], ["a_E", 1, 3], ["a_col", 3, 4]].forEach(([name, size, at]) => {
        const loc = gl.getAttribLocation(starProg.p, name);
        if (loc < 0) return;
        gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 28, at * 4);
      });
      gl.bindVertexArray(null);
      stars = { vao, count: cat.count };
    }
    loaded = true;
  }).catch((err) => { console.warn("stars: " + err); loaded = true; });
  let toScene = null, lastKey = null, toLocalStars = null;
  // Column-major mat3 m (equatorial to the eye's east-up-south) composed with the eye's axes in scene axes.
  const toSceneOf = (m, ax) => {
    if (!ax) return m;
    const out = new Float32Array(9);
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) out[c * 3 + r] = ax[0][r] * m[c * 3] + ax[1][r] * m[c * 3 + 1] + ax[2][r] * m[c * 3 + 2];
    return out;
  };
  return {
    id: "sky", label: "Sky", source: "JPL DE440 via @ephem/core; atmosphere after Hillaire 2020; Yale Bright Star Catalogue (5th ed.)",
    phase: "sky",
    settled: () => loaded && (!moonAlbedo || moonTex !== null),
    inspect: () => ({ stars: stars?.count ?? 0, drawCalls: stars ? 2 : 1 }),
    draw(f) {
      // Only where nothing was drawn: the depth test at the far plane (the near pass), and the "under" operator against
      // the colour's alpha (Porter and Duff 1984): where the far pass drew the continental base (alpha 1) the sky is not
      // added; where it drew nothing (alpha 0) the sky is all there is.
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
      gl.useProgram(prog.p);
      gl.uniform1f(prog.uniforms.u_hashStars, stars ? 0 : 1);
      const ob = f.sky.observer;
      gl.uniform1f(prog.uniforms.u_eclCover, f.light?.eclipse?.covered ?? 0);
      gl.uniform1f(prog.uniforms.u_moonTrue, (f.sky.moonRadius ?? 0) * Math.PI / 180);
      gl.uniform1f(prog.uniforms.u_seed, f.light?.eclipse?.seed ?? 0);
      // Planets when the stars are out, and through totality (the Sun is still high then). Daytime leaves both at 0,
      // so the planet branch in the shader is not taken.
      const showPlanets = f.light.sunDir[1] < 0.05 || (f.light.eclipse?.covered ?? 0) > 0.97;
      const ax = f.localAxes;
      const toS = (v) => ax ? [ax[0][0] * v[0] + ax[1][0] * v[1] + ax[2][0] * v[2], ax[0][1] * v[0] + ax[1][1] * v[1] + ax[2][1] * v[2], ax[0][2] * v[0] + ax[1][2] * v[1] + ax[2][2] * v[2]] : v;
      const putPlanet = (loc, p) => { const d = p && showPlanets ? toS(p.dir) : [0, 1, 0]; gl.uniform4f(loc, d[0], d[1], d[2], p && showPlanets ? p.illuminance : 0); };
      const planets = showPlanets ? (f.sky.planets ?? []) : [];
      putPlanet(prog.uniforms.u_planet0, planets[0]); putPlanet(prog.uniforms.u_planet1, planets[1]);
      if (ob && moonTex) {
        gl.uniform4f(prog.uniforms.u_obs, ob.moonR, ob.moonRv, ob.sunR, ob.sunRv);
        gl.uniformMatrix3fv(prog.uniforms.u_moonBody, false, ob.moonBody);
        gl.uniform3f(prog.uniforms.u_moonPhot, ob.lsNorm, 1 / moonAlbedo.near_side_mean, 0);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, moonTex); gl.uniform1i(prog.uniforms.u_moonTex, 0);
      } else gl.uniform4f(prog.uniforms.u_obs, 0, 0, 0, 0);
      gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      if (stars && f.date && (f.light.sunDir[1] < 0.05 || (f.light.eclipse?.covered ?? 0) > 0.98)) {
        // The sky turns by 0.25 degrees a minute: the matrix is recomputed when the date moves by a second, for the eye's
        // own latitude and longitude, then turned into the scene's axes (the eye's frame differs from the scene's far from
        // its origin: world/frame.js).
        const key = Math.floor(f.date.getTime() / 1000) + ":" + (f.geo ? f.geo.lat.toFixed(2) + "," + f.geo.lon.toFixed(2) : "");
        if (key !== lastKey) { toLocalStars = equatorialToScene(julianDay(f.date), f.geo?.lat ?? frame.lat, f.geo?.lon ?? frame.lon); lastKey = key; }
        toScene = toSceneOf(toLocalStars, f.localAxes);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(starProg.p);
        gl.uniformMatrix3fv(starProg.uniforms.u_toScene, false, toScene);
        gl.uniform1f(starProg.uniforms.u_refract, f.sky.observer ? 1 : 0);
        gl.bindVertexArray(stars.vao); gl.drawArrays(gl.POINTS, 0, stars.count);
        gl.disable(gl.BLEND);
      }
      gl.depthMask(true);
    },
  };
}
