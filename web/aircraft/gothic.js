// The lettering of military instruments and engraved panels: a plain gothic of one stroke width, drawn from lines and arcs,
// so a dial looks the same on every machine (a system font would not: each has its own widths and weights). The shapes
// follow the usual proportions of such alphabets [CHOSEN: letters about 0.62 of their height wide, figures 0.56, a stroke
// of a seventh, checked by eye against the dials of 61-7976], no font's outlines.
//
// A glyph: its width (heights), then strokes in a box one height tall, y down: "M x y L x y ..." and "E cx cy rx ry a0 a1",
// an arc of an ellipse from a0 to a1 degrees, clockwise from three o'clock.
const G = {
  0: [0.56, "E .28 .5 .28 .5 0 360"], 1: [0.14, "M .07 0 L .07 1"], 2: [0.54, "E .27 .28 .26 .28 190 395 L 0 1 L .54 1"],
  3: [0.54, "E .26 .25 .23 .25 200 450 M .2 .5 L .28 .5 E .26 .75 .28 .25 -90 155"], 4: [0.6, "M .44 1 L .44 0 L 0 .7 L .6 .7"],
  5: [0.54, "M .5 0 L .1 0 L .06 .46 E .26 .68 .28 .32 -135 145"], 6: [0.56, "M .42 0 L .06 .54 E .28 .7 .28 .3 0 360"],
  7: [0.54, "M 0 0 L .54 0 L .18 1"], 8: [0.56, "E .28 .25 .22 .25 0 360 E .28 .75 .28 .25 0 360"], 9: [0.56, "M .14 1 L .5 .46 E .28 .3 .28 .3 0 360"],
  A: [0.7, "M 0 1 L .35 0 L .7 1 M .11 .68 L .59 .68"], B: [0.58, "M 0 1 L 0 0 L .3 0 E .3 .24 .24 .24 -90 90 L 0 .48 M .3 .48 E .31 .74 .27 .26 -90 90 L 0 1"],
  C: [0.64, "E .36 .5 .36 .5 -48 -312"], D: [0.62, "M 0 0 L .22 0 E .22 .5 .4 .5 -90 90 L 0 1 L 0 0"], E: [0.5, "M .5 0 L 0 0 L 0 1 L .5 1 M 0 .49 L .42 .49"],
  F: [0.48, "M .48 0 L 0 0 L 0 1 M 0 .49 L .4 .49"], G: [0.68, "E .36 .5 .36 .5 -48 -335 L .68 .56 L .42 .56"], H: [0.62, "M 0 0 L 0 1 M .62 0 L .62 1 M 0 .49 L .62 .49"],
  I: [0.12, "M .06 0 L .06 1"], J: [0.44, "M .42 0 L .42 .74 E .21 .74 .21 .26 0 160"], K: [0.6, "M 0 0 L 0 1 M .56 0 L 0 .62 M .2 .42 L .6 1"],
  L: [0.48, "M 0 0 L 0 1 L .48 1"], M: [0.76, "M 0 1 L 0 0 L .38 .72 L .76 0 L .76 1"], N: [0.64, "M 0 1 L 0 0 L .64 1 L .64 0"], O: [0.72, "E .36 .5 .36 .5 0 360"],
  P: [0.56, "M 0 1 L 0 0 L .28 0 E .28 .27 .28 .27 -90 90 L 0 .54"], Q: [0.74, "E .36 .5 .36 .5 0 360 M .44 .7 L .74 1.04"], R: [0.6, "M 0 1 L 0 0 L .28 0 E .28 .27 .28 .27 -90 90 L 0 .54 M .3 .54 L .6 1"],
  S: [0.56, "E .28 .26 .24 .26 -30 -270 E .28 .76 .28 .25 -90 155"], T: [0.58, "M 0 0 L .58 0 M .29 0 L .29 1"], U: [0.6, "M 0 0 L 0 .7 E .3 .7 .3 .3 180 0 L .6 0"],
  V: [0.68, "M 0 0 L .34 1 L .68 0"], W: [0.96, "M 0 0 L .24 1 L .48 .1 L .72 1 L .96 0"], X: [0.64, "M 0 0 L .64 1 M .64 0 L 0 1"], Y: [0.64, "M 0 0 L .32 .5 L .64 0 M .32 .5 L .32 1"],
  Z: [0.58, "M 0 0 L .58 0 L 0 1 L .58 1"], " ": [0.3, ""], ".": [0.12, "M .06 .88 L .06 1"], ",": [0.14, "M .1 .88 L .02 1.12"], "-": [0.46, "M -.1 .5 L .56 .5"], "+": [0.6, "M -.08 .5 L .68 .5 M .3 .16 L .3 .84"],
  "/": [0.4, "M .4 0 L 0 1"], "'": [0.1, "M .05 0 L .05 .25"], "°": [0.36, "E .18 .18 .18 .18 0 360"], "%": [0.8, "M .66 0 L .14 1 E .15 .2 .15 .2 0 360 E .65 .8 .15 .2 0 360"],
  "&": [0.7, "M .68 1 L .16 .3 E .3 .2 .17 .2 150 390 L .1 .62 E .26 .76 .24 .24 200 0 L .62 .55"],
};
const GAP = 0.2, CAP = 0.72;
const parsed = {};
const glyph = (ch) => (parsed[ch] ??= (([w, s]) => ({ w, s: s.split(/ (?=[MLE] )/).filter(Boolean).map((q) => { const [k, ...n] = q.split(" "); return [k, ...n.map(Number)]; }) }))(G[ch] ?? G[ch.toUpperCase()] ?? G["-"]));
/** A word's width in capital heights. */
export const widthOf = (text, gap = GAP) => [...text].reduce((q, ch) => q + glyph(ch).w + gap, -gap);
/** Draw `text` centred on (x, y): the size an em, as in a font (capitals are 0.72 of it); weight 700 a stroke of a sixth of the
 *  capitals' height, 600 a seventh, less an eighth. `gap`: between letters, in heights. */
export function engrave(c, text, x, y, size, colour, weight = 600, gap = GAP) {
  const h = size * CAP, stroke = weight >= 700 ? 1 / 6 : weight >= 600 ? 1 / 7 : 1 / 8.5, in_ = 1 - stroke;   // the stroke's outer edge, not its middle, reaches the height
  let u = x - widthOf(text, gap) * h / 2;
  c.save(); c.strokeStyle = colour; c.lineWidth = stroke * h; c.lineCap = "butt"; c.lineJoin = "miter"; c.miterLimit = 3; c.beginPath();
  for (const ch of text) {
    const { w, s } = glyph(ch), sx = w > 0.2 ? (w - stroke) / w : 0, X = (v) => u + (w > 0.2 ? stroke / 2 + v * sx : v) * h, Y = (v) => y + (v * in_ + stroke / 2 - 0.5) * h; let start = true;
    s.forEach(([k, a, b, rx, ry, a0, a1], i) => {
      if (k !== "E") {
        // An open upright end at the top or the foot runs on by half a stroke, to the letter's full height.
        const near = k === "M" ? s[i + 1] : s[i + 1]?.[0] === "L" || s[i + 1]?.[0] === "E" ? null : s[i - 1], open = near && near[0] !== "E" && (b === 0 || b === 1) && near[2] !== b;
        const e = open ? stroke / 2 / Math.abs(near[2] - b) / in_ : 0, px = a + (open ? (a - near[1]) * e : 0), py = b + (open ? (b - near[2]) * e : 0);
        if (k === "M") c.moveTo(X(px), Y(py)); else c.lineTo(X(px), Y(py));
      } else { const cx = X(a), cy = Y(b), R = rx * h * (w > 0.2 ? sx : 1), S = ry * h * in_, t = a0 * Math.PI / 180; if (start || a1 - a0 === 360) c.moveTo(cx + R * Math.cos(t), cy + S * Math.sin(t)); c.ellipse(cx, cy, R, S, 0, t, a1 * Math.PI / 180, a1 < a0); }
      start = false;
    });
    u += (w + gap) * h;
  }
  c.stroke(); c.restore();
}
