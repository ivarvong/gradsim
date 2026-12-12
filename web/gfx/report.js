// The device report (Menu, Graphics, "Device report", or ?report=1): one screenshot from a phone that says what the
// device is doing. A text panel drawn into the page's own HUD canvas (so it is in the screenshot) with the facts that
// explain a picture, and test patches rendered THROUGH the real pipeline (into the scene's HDR target, then its MSAA
// resolve, bloom, upscale, tone curve and sRGB encoding, exactly as the world):
//   A  a 1-scene-pixel checker and a fan of 1-pixel lines: grey mush = the scene stretched or filtered (upscaling);
//      moire and broken lines = no filtering where there should be; crisp = the scene's pixels reach the screen.
//   B  a smooth ramp, full range and the darkest tenth stretched below it: visible steps = banding (8-bit targets, a
//      missing dither, or posterising arithmetic).
//   C  float precision bars, one row per precision (highp, mediump, lowp): bar k lit when (1 + 2^-k) - 1 > 0 in that
//      precision, so the count of lit bars is the mantissa's bits as the GPU runs it (23 for 32-bit, 10 for 16-bit).
// Pure parts (uaClass, reportLines, precisionBits) are tested in test/report.test.mjs.

/** What the user agent says about the device and the browser, in a few words. Pure. */
export function uaClass(ua = "") {
  const ios = /iPhone|iPad|iPod/.exec(ua)?.[0] ?? (/Macintosh/.test(ua) && /Mobile\//.test(ua) ? "iPad (desktop UA)" : null);
  const osv = /OS (\d+)[_.](\d+)/.exec(ua);
  if (ios) {
    // An iOS web view (WKWebView in an app) has no "Safari/" token; Safari itself has one. CriOS/FxiOS: other browsers.
    const browser = /CriOS/.test(ua) ? "Chrome" : /FxiOS/.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "app web view";
    return `${ios} iOS ${osv ? osv[1] + "." + osv[2] : "?"} ${browser}`;
  }
  if (/Android/.test(ua)) return `Android ${/Android ([\d.]+)/.exec(ua)?.[1] ?? "?"} ${/Mobile/.test(ua) ? "phone" : "tablet"} ${/Chrome\/(\d+)/.exec(ua)?.[1] ? "Chrome " + /Chrome\/(\d+)/.exec(ua)[1] : ""}`.trim();
  if (/Macintosh/.test(ua)) return `Mac ${/Chrome\/(\d+)/.test(ua) ? "Chrome " + /Chrome\/(\d+)/.exec(ua)[1] : /Firefox/.test(ua) ? "Firefox" : "Safari"}`;
  if (/Windows/.test(ua)) return "Windows " + (/Chrome\/(\d+)/.exec(ua) ? "Chrome " + /Chrome\/(\d+)/.exec(ua)[1] : "");
  return /Linux/.test(ua) ? `Linux ${/HeadlessChrome/.test(ua) ? "headless Chrome" : /Chrome\/(\d+)/.exec(ua) ? "Chrome" : ""}`.trim() : "other";
}

/** Mantissa bits from a getShaderPrecisionFormat result ({ rangeMin, rangeMax, precision }). Pure. */
export const precisionBits = (f) => (f ? `${f.precision}b/2^${f.rangeMax}` : "?");

const yn = (b) => (b ? "yes" : "no");
const mb = (b) => (b / 1048576).toFixed(1) + " MB";
const px = (a) => (a ? a.join("x") : "-");

/**
 * The panel's lines (at most about 46 characters, to fit a phone held upright at 10 px monospace) from the gathered
 * facts. Pure; every field optional.
 */
export function reportLines(F) {
  const L = [];
  L.push(`DEVICE REPORT ${F.when ?? ""}`.trim());
  L.push(`${F.ua ?? "?"} | ${F.device ?? "?"}`);
  L.push(`gpu ${F.gpu ?? "not exposed"}`.slice(0, 46));
  L.push(`dpr ${F.dpr} css ${px(F.css)} canvas ${px(F.canvas)}`);
  const sc = F.scene ?? {};
  L.push(`scene ${px(sc.size)} ${sc.format ?? "?"} x${(sc.density ?? 0).toFixed(2)}/css`);
  L.push(`msaa asked ${sc.asked ?? "?"} got ${sc.obtained ?? "?"} max ${F.maxSamples ?? "?"} up ${sc.upscale ?? "?"}`);
  const e = F.ext ?? {};
  L.push(`cbFloat ${yn(e.cbf)} cbHalf ${yn(e.cbh)} fLinear ${yn(e.ftl)} hdr ${yn(F.hdr)}`);
  L.push(`aniso ${e.aniso ? "max " + e.aniso : "no"} maxTex ${F.maxTexture ?? "?"} timer ${yn(e.timer)}`);
  const p = F.precision ?? {};
  L.push(`fs float hi ${precisionBits(p.fsHigh)} med ${precisionBits(p.fsMed)}`);
  L.push(`fs float low ${precisionBits(p.fsLow)} vs med ${precisionBits(p.vsMed)}`);
  const g = F.governor;
  L.push(`tier ${F.tier ?? "?"} ${g ? `governor rung ${g.index + 1}/${g.steps}` : "governor off"}${g?.decisions ? ` (${g.decisions} steps,` : ""}`);
  if (g) L.push((g.decisions ? ` last at ${g.lastMedian?.toFixed?.(1) ?? "?"} ms) ` : " ") + (g.label ?? ""));
  const c = F.clouds ?? {};
  L.push(c.mode === "volume" ? `clouds march ${px(c.target)} hist ${px(c.history)} ${c.steps}st ${c.lightSteps}lt` : `clouds ${c.mode ?? "?"}`);
  const s = F.shadows ?? {};
  L.push(`shadows ${s.cascades ?? 0} casc ${s.size ?? 0}px  bloom ${F.bloom ?? 0} lv`);
  const im = F.imagery ?? {};
  L.push(`photo ${im.resident ?? "?"} resident / ${im.layers ?? "?"} wanted ${im.wanted ?? "?"} finest L${im.finestResident ?? "?"}`);
  const t = F.frame ?? {};
  L.push(`frame ${t.median?.toFixed(1) ?? "?"} p95 ${t.p95?.toFixed(1) ?? "?"} p99 ${t.p99?.toFixed(1) ?? "?"} ms (${t.n ?? 0})`);
  if (F.memory) L.push(`gpu mem (page) ${mb(F.memory.total)} rb ${mb(F.memory.renderbuffers)}`);
  if (F.draws) L.push(`draws ${F.draws.drawCalls} verts ${Math.round(F.draws.vertices / 1000)}k`);
  L.push("A checker+fan  B ramp  C precision: hi/med/low");
  return L;
}

/** Facts from the live page. `renderer`, `gl`, `canvas` (the scene canvas), `extra`: { device, governor, frame, counts }. */
export function gatherFacts(gl, renderer, canvas, extra = {}) {
  const dbg = gl.getExtension("WEBGL_debug_renderer_info");
  const has = (n) => gl.getSupportedExtensions()?.includes(n) ?? false;
  const an = gl.getExtension("EXT_texture_filter_anisotropic");
  const pf = (stage, kind) => { const r = gl.getShaderPrecisionFormat(stage, kind); return r ? { rangeMin: r.rangeMin, rangeMax: r.rangeMax, precision: r.precision } : null; };
  const pipe = renderer.inspect("pipeline") ?? {}, clouds = renderer.inspect("clouds") ?? {}, shadows = renderer.inspect("shadows") ?? {};
  const imagery = renderer.inspect("imagery") ?? {};
  const cssW = canvas.clientWidth || innerWidth, cssH = canvas.clientHeight || innerHeight;
  const mem = extra.counts?.memory?.();
  return {
    when: new Date().toISOString().slice(0, 16) + "Z", ua: uaClass(navigator.userAgent), device: extra.device ?? "?",
    gpu: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null, dpr: Math.round(devicePixelRatio * 100) / 100,
    css: [cssW, cssH], canvas: [canvas.width, canvas.height],
    scene: { size: pipe.scene, format: pipe.format, density: pipe.scene ? pipe.scene[0] / cssW : 0, asked: pipe.asked, obtained: pipe.obtained, upscale: pipe.upscale },
    maxSamples: gl.getParameter(gl.MAX_SAMPLES), maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), hdr: pipe.caps?.hdr,
    ext: { cbf: has("EXT_color_buffer_float"), cbh: has("EXT_color_buffer_half_float"), ftl: has("OES_texture_float_linear"), aniso: an ? gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0, timer: has("EXT_disjoint_timer_query_webgl2") },
    precision: { fsHigh: pf(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT), fsMed: pf(gl.FRAGMENT_SHADER, gl.MEDIUM_FLOAT), fsLow: pf(gl.FRAGMENT_SHADER, gl.LOW_FLOAT), vsMed: pf(gl.VERTEX_SHADER, gl.MEDIUM_FLOAT) },
    tier: renderer.tier(), governor: extra.governor ?? null, bloom: pipe.bloom?.length ?? 0,
    clouds: { mode: clouds.mode, target: clouds.target, history: clouds.history, steps: clouds.steps, lightSteps: clouds.lightSteps },
    shadows: { cascades: shadows.cascades, size: shadows.size },
    imagery: { resident: imagery.resident, layers: imagery.layers, wanted: imagery.wanted, finestResident: imagery.finestResident },
    frame: extra.frame ?? null,
    memory: mem ? { ...mem, total: mem.textures + mem.renderbuffers + mem.buffers } : null,
    draws: extra.counts?.frame ?? null,
  };
}

/** The panel onto a 2D context in CSS pixels: dark box, monospace lines. Returns the rectangle drawn. */
export function drawReportPanel(ctx, x, y, w, lines, size = 10) {
  const lh = size + 2.5, h = lines.length * lh + 10;
  ctx.save();
  ctx.fillStyle = "rgba(4,8,14,.86)"; ctx.fillRect(x, y, w, h);
  ctx.font = `${size}px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.textBaseline = "top"; ctx.textAlign = "left";
  lines.forEach((t, i) => { ctx.fillStyle = i === 0 ? "#ffc65a" : "#e8f1f5"; ctx.fillText(t, x + 5, y + 5 + i * lh, w - 10); });
  ctx.restore();
  return { x, y, w, h };
}

// The test patches, drawn into the scene target (render.js, after the scene's layers) in scene pixels. Values are
// pre-exposed HDR luminance chosen so the display shows them as intended: srgbDecode(d) for a display value d below
// the tone curve (written when the curve, PBR Neutral, was the identity under 0.76; under tone.js's filmic curve the
// ramp is monotonic but not linear on screen, and a patch's level is the curve's of srgbDecode(d)).
const PATCH_VS = `#version 300 es
uniform vec4 u_rect;    // x, y, w, h in clip space
out vec2 v_uv;
void main() {
  const vec2 P[6] = vec2[6](vec2(0.0), vec2(1.0, 0.0), vec2(1.0), vec2(0.0), vec2(1.0), vec2(0.0, 1.0));
  vec2 p = P[gl_VertexID];
  v_uv = p; gl_Position = vec4(u_rect.xy + p * u_rect.zw, 0.0, 1.0);
}`;
const PATCH_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform int u_mode; uniform vec2 u_px; uniform float u_one; uniform float u_ldr;
out vec4 o;
vec3 lin(float d) { d = clamp(d, 0.0, 1.0); return vec3(d <= 0.04045 ? d / 12.92 : pow((d + 0.055) / 1.055, 2.4)); }
// Bar k of 24 lit when (1 + 2^-k) - 1 survives in each precision; one: a uniform 1.0 (no constant folding).
float hp(float k) { highp float a = u_one; highp float e = exp2(-k); highp float r = (a + e) - a; return r > 0.0 ? 1.0 : 0.0; }
float mp(float k) { mediump float a = u_one; mediump float e = exp2(-k); mediump float r = (a + e) - a; return r > 0.0 ? 1.0 : 0.0; }
float lp(float k) { lowp float a = u_one; lowp float e = exp2(-k); lowp float r = (a + e) - a; return r > 0.0 ? 1.0 : 0.0; }
void main() {
  vec2 q = v_uv * u_px;                     // scene pixels from the patch's corner
  float d = 0.0;
  if (u_mode == 0) {
    if (v_uv.y > 0.5) d = mod(floor(q.x) + floor(q.y), 2.0) > 0.5 ? 0.72 : 0.08;   // 1-pixel checker
    else {
      // A fan of 1-pixel lines from the lower-left corner, every 4 degrees from 2 to 86.
      vec2 r = q; float a = atan(r.y, r.x) * 57.29578, rr = length(r);
      float k = floor(a / 4.0 + 0.5) * 4.0, ang = radians(k);
      float dist = abs(-sin(ang) * r.x + cos(ang) * r.y);
      d = (dist < 0.5 && k >= 2.0 && k <= 86.0 && rr > 4.0) ? 0.72 : 0.08;
    }
  } else if (u_mode == 1) {
    d = v_uv.y > 0.5 ? v_uv.x * 0.76 : v_uv.x * 0.1;                  // full ramp; the darkest tenth stretched
  } else {
    float row = floor((1.0 - v_uv.y) * 3.0), k = floor(v_uv.x * 24.0) + 1.0;
    float on = row < 0.5 ? hp(k) : (row < 1.5 ? mp(k) : lp(k));
    float gap = fract(v_uv.x * 24.0) < 0.15 || fract((1.0 - v_uv.y) * 3.0) < 0.12 ? 1.0 : 0.0;
    d = gap > 0.5 ? 0.02 : (on > 0.5 ? (mod(k, 4.0) < 0.5 ? 0.7 : 0.5) : 0.12);
  }
  // In an 8-bit scene target (no float buffers) the target holds display values already.
  o = vec4(u_ldr > 0.5 ? vec3(d) : lin(d), 1.0);
}`;

/** The patches' GL side: draw(sceneW, sceneH, density) into the bound scene framebuffer. `program` from gfx/gl.js. */
export function createPatches(gl, program, ldr) {
  const prog = program(gl, PATCH_VS, PATCH_FS);
  const vao = gl.createVertexArray();
  // Where they go, in CSS pixels from the top left: under the text panel, left half.
  const PATCHES = [{ mode: 0, x: 8, y: 0, w: 96, h: 96 }, { mode: 1, x: 112, y: 0, w: 160, h: 46 }, { mode: 2, x: 112, y: 52, w: 192, h: 44 }];
  return {
    patches: PATCHES,
    draw(sceneW, sceneH, density, top) {
      gl.useProgram(prog.p);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
      gl.uniform1f(prog.uniforms.u_one, 1.0); gl.uniform1f(prog.uniforms.u_ldr, ldr ? 1 : 0);
      gl.bindVertexArray(vao);
      for (const p of PATCHES) {
        const x = p.x * density, y = (top + p.y) * density, w = p.w * density, h = p.h * density;
        gl.uniform4f(prog.uniforms.u_rect, x / sceneW * 2 - 1, 1 - (y + h) / sceneH * 2, w / sceneW * 2, h / sceneH * 2);
        gl.uniform1i(prog.uniforms.u_mode, p.mode); gl.uniform2f(prog.uniforms.u_px, w, h);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.bindVertexArray(null); gl.depthMask(true);
    },
  };
}
