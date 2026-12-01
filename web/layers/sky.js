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
uniform float u_cover;       // fraction of the solar disc the Moon hides (0 outside an eclipse)
uniform mat3 u_moonBody;     // the Moon's body axes (0 E, 90 E, north pole) in scene axes (web/observer.js moonOrientation)
uniform vec3 u_moonPhot;     // 1 / (mean Lommel-Seeliger factor over the disc), 1 / (the map's near-side mean), 0
uniform sampler2D u_moonTex; // albedo, equirectangular, longitude -180 at the left (bake/moon.py)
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
  // The Sun: its beam's illuminance at the eye spread over its disc, limb-darkened.
  float sr = sunDir.w, a = acos(clamp(dot(ray, sunDir.xyz), -1.0, 1.0));
  if (u_obs.x > 0.0) {
    // The refracted disc: an ellipse whose vertical axis is shortened by differential refraction (web/observer.js
    // refractedDisc); each point keeps the limb darkening of the unrefracted disc point it images, and the air's
    // transmittance along its own line of sight relative to the centre's (the lower limb redder and dimmer).
    vec3 rgt, upv; vec2 dq = discCoords(ray, sunDir.xyz, u_obs.z, u_obs.w, rgt, upv);
    float q2 = dot(dq, dq);
    vec3 mr_, mu_; vec2 mq = discCoords(ray, moonDir.xyz, u_obs.x, u_obs.y, mr_, mu_);
    float m2 = dot(mq, mq);
    // The Moon's true disc (observer radii, not the enlarged flight moon) hides the Sun. The landscape's dimming is
    // a separate scalar (web/gfx/light.js); this is only the silhouette.
    bool moonCoversSun = m2 < 1.0 && dot(ray, moonDir.xyz) > 0.0;
    if (q2 < 1.0 && dot(ray, sunDir.xyz) > 0.0 && !moonCoversSun) {
      float mu = sqrt(1.0 - q2);
      vec3 Tc = transmittanceTo(u_trans, r, muSun), Tr = transmittanceTo(u_trans, r, muRay);
      vec3 rel = Tr / max(Tc, vec3(1e-6));
      // sunE is the beam after the covered fraction (web/gfx/light.js). The photosphere that is still
      // showing keeps its surface brightness; the Moon's disc is what removes the rest.
      float open = max(1.0 - u_cover, 1e-4);
      c += sunE.rgb * rel / (M_PI * sr * sr) * (1.0 - LIMB * (1.0 - mu)) / (1.0 - LIMB / 3.0) * ex * smoothstep(1.0, 0.985, q2) / open;
    }
    if (m2 < 1.0 && dot(ray, moonDir.xyz) > 0.0 && moonE.w > 0.0) {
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
  } else if (a < sr) {
    float mu = sqrt(max(0.0, 1.0 - (a / sr) * (a / sr)));
    c += sunE.rgb / (M_PI * sr * sr) * (1.0 - LIMB * (1.0 - mu)) / (1.0 - LIMB / 3.0) * ex;
  }
  // Aureole outside the disc: a steep Henyey-Greenstein on the beam that already reached the eye, CHOSEN so the glow
  // is the Sun's colour, strong at the limb and gone by about 25 degrees. The table's bins hold the wide in-scatter;
  // this is only the part they smear. Not added inside the disc (that branch is the photosphere).
  if (u_obs.x <= 0.0 && a >= sr && dot(ray, sunDir.xyz) > 0.55) {
    float g = 0.82, cs = dot(ray, sunDir.xyz);
    float hg = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * cs, 1.5);
    c += sunE.rgb * T * ex * hg * 0.00015;
  }
  // The Moon: a sphere lit from the Sun's direction, drawn larger than it is (moonDir.w); its luminance is that of
  // the true disc, so the lit part's luminance makes its illuminance.
  float mr = moonDir.w, ma = acos(clamp(dot(ray, moonDir.xyz), -1.0, 1.0));
  if (u_obs.x <= 0.0 && ma < mr && moonE.w > 0.0) {
    vec3 q = (ray - moonDir.xyz * dot(ray, moonDir.xyz)) / sin(mr);
    vec3 n = q - moonDir.xyz * sqrt(max(1.0 - dot(q, q), 0.0));
    float lit = max(dot(n, sunDir.xyz), 0.0);
    float rt = mr / ${(3.0).toFixed(1)};
    vec3 L = moonE.rgb / (M_PI * rt * rt * max(moonE.w, 0.05)) * lit * 1.5 * smoothstep(1.0, 0.97, length(q));
    c += L * ex;
  } else if (muRay > 0.0 && u_hashStars > 0.5 && u_obs.x <= 0.0) {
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
      gl.uniform1f(prog.uniforms.u_cover, f.light?.eclipse?.covered ?? 0);
      if (ob && moonTex) {
        gl.uniform4f(prog.uniforms.u_obs, ob.moonR, ob.moonRv, ob.sunR, ob.sunRv);
        gl.uniformMatrix3fv(prog.uniforms.u_moonBody, false, ob.moonBody);
        gl.uniform3f(prog.uniforms.u_moonPhot, ob.lsNorm, 1 / moonAlbedo.near_side_mean, 0);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, moonTex); gl.uniform1i(prog.uniforms.u_moonTex, 0);
      } else gl.uniform4f(prog.uniforms.u_obs, 0, 0, 0, 0);
      gl.bindVertexArray(emptyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
      if (stars && f.date && f.light.sunDir[1] < 0.05) {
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
