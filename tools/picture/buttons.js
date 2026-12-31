// The page's own buttons painted on a picture taken in node, where there is no page to draw them: the words and icons of web/index.html,
// in the places of panel.js and fly.js, with the page's colours. In a browser the screenshot has the real ones (picture_check.py), and
// the glass behind them there is blurred; here it is only darkened.
import { readFileSync } from "node:fs";
import { touchControls } from "../../web/fly.js";

const HTML = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
const icon = (id) => { const body = HTML.slice(HTML.indexOf(`id="${id}"`)); return body.slice(0, body.indexOf("</button>")); };
const INK = "#f4f6f8", HAIR = "rgba(255,255,255,.16)", SURFACE = HTML.match(/--surface:\s*([^;]+);/)[1], FONT = "-apple-system, system-ui, 'Helvetica Neue', Arial, sans-serif";

/** Paint them with `g`, in CSS pixels. `make(d)`: a Path2D. `flaps`: the detent selected. */
export function paintButtons(g, layout, { W, H, hands, make, flaps = 0 }) {
  const box = (r, fill = SURFACE) => { g.beginPath(); g.roundRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, 10); g.fillStyle = fill; g.fill(); g.strokeStyle = HAIR; g.lineWidth = 1; g.stroke(); };
  const text = (s, r, font, fill = INK) => { g.font = font + " " + FONT; g.fillStyle = fill; g.textAlign = "center"; g.textBaseline = "middle"; const lines = s.split("\n"); lines.forEach((l, i) => g.fillText(l, r.x + r.w / 2, r.y + r.h / 2 + (i - (lines.length - 1) / 2) * 15 + 1)); };
  const drawing = (id, r) => {
    const svg = icon(id); g.save(); g.translate(r.x + r.w / 2 - 11, r.y + r.h / 2 - 11); g.scale(22 / 24, 22 / 24); g.strokeStyle = INK; g.lineWidth = 2; g.lineCap = "round";
    for (const [, d] of svg.matchAll(/ d="([^"]+)"/g)) g.stroke(make(d));
    for (const [, x, y, k] of svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) { g.beginPath(); g.arc(+x, +y, +k, 0, 2 * Math.PI); g.stroke(); }
    g.restore();
  };
  const { quick, topright, trim } = layout;
  g.save();
  box(quick); text("Flight", quick, "600 15px");
  // From the right: Pause, Programs (its word where there is room), and Systems where the airplane has them.
  const wide = W >= 1000, pause = { ...topright, x: topright.x + topright.w - 44, w: 44 }, programs = { ...pause, x: pause.x - 8 - (wide ? 96 : 44), w: wide ? 96 : 44 };
  box(pause); drawing("pause", pause); box(programs); text(wide ? "Programs" : "{ }", programs, "600 15px");
  if (programs.x > topright.x + 1) { const systems = { ...topright, w: 44 }; box(systems); text("SYS", systems, "600 15px"); }
  if (hands === "touch") {
    const t = touchControls(layout, W, H), f = t.flaps, half = (trim.h - 4) / 2;
    box(t.brake); text("BRAKE", t.brake, "700 15px"); box(f);
    ["UP", "10", "20", "30"].forEach((s, k) => {
      const c = f.grid ? { x: f.x + (k % 2) * f.w / 2, y: f.y + (k >> 1) * f.h / 2, w: f.w / 2, h: f.h / 2 } : f.vertical ? { x: f.x, y: f.y + k * f.h / 4, w: f.w, h: f.h / 4 } : { x: f.x + k * f.w / 4, y: f.y, w: f.w / 4, h: f.h };
      if (k === flaps) { g.save(); g.beginPath(); g.roundRect(f.x + 1, f.y + 1, f.w - 2, f.h - 2, 9); g.clip(); g.fillStyle = "#3fd0ff"; g.fillRect(c.x, c.y, c.w, c.h); g.restore(); }
      g.strokeStyle = HAIR; g.strokeRect(c.x + 0.5, c.y + 0.5, c.w, c.h);
      text(s, c, "600 15px", k === flaps ? "#071018" : INK);
    });
    const dn = { ...trim, h: half }, up = { ...trim, y: trim.y + half + 4, h: half };
    box(dn); text("▲\nDN", dn, "600 12px"); box(up); text("UP\n▼", up, "600 12px");
  }
  g.restore();
}
