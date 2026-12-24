// The device report (Menu, Graphics, "Device report", or ?report=1): one screenshot from a phone that says what the
// device is doing, as a text panel drawn into the page's own HUD canvas. Pure but for gatherFacts; test/report.test.mjs.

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

const yn = (b) => (b ? "yes" : "no");
const mb = (b) => (b / 1048576).toFixed(1) + " MB";
const px = (a) => (a ? a.join("x") : "-");

/**
 * The panel's lines (at most about 46 characters, to fit a phone held upright at 10 px monospace) from the gathered
 * facts. Pure; every field optional.
 */
export function reportLines(F) {
  const L = [], a = F.adapter ?? {}, x = F.features ?? {}, sc = F.scene ?? {}, g = F.governor, s = F.shadows ?? {}, t = F.frame ?? {};
  L.push(`DEVICE REPORT ${F.when ?? ""}`.trim());
  L.push(`${F.ua ?? "?"} | ${F.device ?? "?"}`);
  L.push(`WebGPU ${[a.vendor, a.architecture].filter(Boolean).join(" ") || "not named"}`.slice(0, 46));
  L.push(`dpr ${F.dpr} css ${px(F.css)} canvas ${px(F.canvas)}`);
  L.push(`scene ${px(sc.size)} x${(sc.density ?? 0).toFixed(2)}/css ${F.format ?? ""}`.trim());
  L.push(`timer ${yn(x.timer)} f32 filter ${yn(x.float32)} clip ${yn(x.clip)}`);
  L.push(`maxTex ${F.maxTexture ?? "?"} layers ${F.maxLayers ?? "?"} buffer ${F.maxBuffer ? mb(F.maxBuffer) : "?"}`);
  L.push(`tier ${F.tier ?? "?"} ${g ? `governor rung ${g.index + 1}/${g.steps}` : "governor off"}${g?.decisions ? ` (${g.decisions} steps,` : ""}`);
  if (g) L.push((g.decisions ? ` last at ${g.lastMedian?.toFixed?.(1) ?? "?"} ms) ` : " ") + (g.label ?? ""));
  L.push(`shadows ${s.cascades ?? 0} casc ${s.size ?? 0}px  light ${F.light ?? "?"}`);
  L.push(`frame ${t.median?.toFixed(1) ?? "?"} p95 ${t.p95?.toFixed(1) ?? "?"} p99 ${t.p99?.toFixed(1) ?? "?"} ms (${t.n ?? 0})`);
  if (F.memory) L.push(`gpu mem (page) ${mb(F.memory)}`);
  if (F.draws) L.push(`draws ${F.draws.drawCalls} passes ${F.draws.renderPasses} compute ${F.draws.dispatches}`);
  L.push(`GPU errors ${F.errors?.length ?? 0}${F.errors?.length ? " " + F.errors[0].slice(0, 30) : ""}`);
  return L;
}

/** Facts from the live page. `canvas`: the scene's; `extra`: { device, governor, frame, counts }. */
export function gatherFacts(renderer, canvas, extra = {}) {
  const { gpu } = renderer, hero = renderer.inspect("hero"), shadows = renderer.inspect("shadows") ?? {};
  const cssW = canvas.clientWidth || innerWidth, cssH = canvas.clientHeight || innerHeight, limits = gpu.device.limits;
  return {
    when: new Date().toISOString().slice(0, 16) + "Z", ua: uaClass(navigator.userAgent), device: extra.device ?? "?", adapter: gpu.info, format: gpu.format,
    dpr: Math.round(devicePixelRatio * 100) / 100, css: [cssW, cssH], canvas: [canvas.width, canvas.height],
    scene: { size: hero.render, density: hero.render[0] / cssW }, light: hero.light, errors: hero.errors,
    features: { timer: gpu.features.has("timestamp-query"), float32: gpu.features.has("float32-filterable"), clip: gpu.features.has("depth-clip-control") },
    maxTexture: limits.maxTextureDimension2D, maxLayers: limits.maxTextureArrayLayers, maxBuffer: limits.maxBufferSize,
    tier: renderer.tier(), governor: extra.governor ?? null, shadows: { cascades: shadows.cascades, size: shadows.size },
    frame: extra.frame ?? null, memory: renderer.ledger.total(), draws: extra.counts?.frame ?? null,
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
