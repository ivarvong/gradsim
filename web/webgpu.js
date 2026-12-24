// gradsim draws with WebGPU and nothing else. This is asked before anything large is fetched (index.html): whether this
// browser can, and if not, a plain page with what is needed and which browser has it.
//
// Versions: the WebGPU group's own table, https://github.com/gpuweb/gpuweb/wiki/Implementation-Status (the copy of
// 2026-11-13), "shipped by default" rows only. Check it again before changing a line here.
import { deviceClass } from "./gfx/quality.js";

export const BROWSERS = [
  { on: "mac", device: "Mac", need: "Safari 26, Chrome or Edge 113, or Firefox 147 on Apple silicon" },
  { on: "windows", device: "Windows", need: "Chrome or Edge 113, or Firefox 141" },
  { on: "ios", device: "iPhone and iPad", need: "Safari 26, which comes with iOS 26 and iPadOS 26" },
  { on: "android", device: "Android", need: "Chrome 121 with Android 12, on most phones" },
  { on: "linux", device: "Linux", need: "Chrome 144 with recent Intel graphics, or 147 with NVIDIA on Wayland" },
  { on: "chromeos", device: "Chromebook", need: "Chrome 113" },
];

/** Which row of BROWSERS this is, or null. An iPad asks for desktop pages as a Mac, with a touch screen. */
export function platformOf({ userAgent: ua = "", maxTouchPoints = 0 } = {}) {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1) ? "ios" : /Android/.test(ua) ? "android" : /CrOS/.test(ua) ? "chromeos"
    : /Windows/.test(ua) ? "windows" : /Macintosh/.test(ua) ? "mac" : /Linux|X11/.test(ua) ? "linux" : null;
}

/**
 * Whether WebGPU will draw here: null, or why not: "none" (the browser does not have it), "adapter" (it has, and offers no
 * graphics processor), "software" (it offers one done on the processor: minutes a picture, lab/hero/gpu.js refuses it).
 */
export async function webgpuMissing(nav = navigator) {
  if (!nav.gpu) return "none";
  let adapter = null;
  try { adapter = await nav.gpu.requestAdapter({ powerPreference: "high-performance" }); } catch { /* refused: as none */ }
  return !adapter ? "adapter" : adapter.info?.isFallbackAdapter ? "software" : null;
}

/**
 * Whether phones and tablets fly yet. Until the WebGPU picture is known to fit their memory they are told so instead of being
 * left with a page that dies half way; ?r=2 flies anyway (that is how it is measured).
 */
export const PHONES = false;
export function phoneWaits({ nav = navigator, search = location.search, coarse = matchMedia("(pointer: coarse)").matches, anyCoarse = matchMedia("(any-pointer: coarse)").matches, shortSide = Math.min(screen.width || Infinity, screen.height || Infinity) } = {}) {
  return !PHONES && new URLSearchParams(search).get("r") !== "2" && deviceClass({ coarse, anyCoarse, shortSide, touchPoints: nav.maxTouchPoints ?? 0, ua: nav.userAgent }) !== "desktop";
}

const SAY = {
  none: ["This browser can’t draw gradsim", "It needs WebGPU, the newer way for a page to use the graphics processor, and this browser doesn’t have it yet."],
  adapter: ["This browser can’t reach the graphics processor", "It has WebGPU, but it offered no graphics processor to draw with. Turning on hardware acceleration in the browser’s settings, or updating the graphics driver, usually brings it back. Virtual machines and remote desktops often have none."],
  sky: ["The sky view is away for now", "gradsim draws with WebGPU only since December 2026, and New York and the other places to watch the sky from haven’t been rebuilt on it. This address keeps its place, time and view, and will open them when they are."],
  phone: ["Phones are next", "gradsim now draws with WebGPU only, and the phone version isn’t finished. It flies today in a computer’s browser, from this same address."],
};
SAY.software = SAY.adapter;

/** What the page says for `why` on `platform`: { title, text, rows: [{ device, need, here }] }, this device's row first. */
export function unsupported(why, platform) {
  const [title, text] = SAY[why], rows = why === "phone" || why === "sky" ? [] : BROWSERS.map(({ on, device, need }) => ({ device, need, here: on === platform }));
  return { title, text, rows: rows.sort((a, b) => b.here - a.here) };
}

/** Draw it in place of everything else. */
export function showUnsupported(why, doc = document, nav = navigator) {
  const { title, text, rows } = unsupported(why, platformOf(nav));
  const el = (tag, cls, s) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (s) e.textContent = s; return e; };
  const box = el("main"), card = el("div", "card"), list = el("dl");
  box.id = "unsupported";
  for (const r of rows) { const dt = el("dt", r.here ? "here" : "", r.device), dd = el("dd", r.here ? "here" : "", r.need); list.append(dt, dd); }
  card.append(el("h1", "", title), el("p", "", text));
  if (why === "sky") { const a = el("a", "", "Fly instead"); a.href = "?mode=flight"; card.append(a); }
  if (rows.length) card.append(el("h2", "", "Any of these, or newer"), list);
  box.append(card);
  doc.getElementById("boot")?.remove();
  doc.documentElement.className = "mode-home";
  doc.title = "gradsim";
  doc.body.append(box);
  return box;
}
