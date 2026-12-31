// Draws a program's picture (host.js `picture`: the list of what it drew) on a 2D canvas, or writes it as SVG, which the
// runner and the tests can look at without a browser. The two are the same dozen shapes, so a picture is the same in both.
const FONT = "600 {}px system-ui, -apple-system, 'Segoe UI', sans-serif", RAD = Math.PI / 180;
const css = (rgb) => "#" + rgb.toString(16).padStart(6, "0");

/** Fill the canvas context `c` (`width` by `height`) with the picture, whole and centred. */
export function paint(c, { width, height, ops }, w, h) {
  const k = Math.min(w / width, h / height);
  let depth = 0;
  c.save(); c.clearRect(0, 0, w, h); c.translate((w - k * width) / 2, (h - k * height) / 2); c.scale(k, k);
  c.beginPath(); c.rect(0, 0, width, height); c.clip();
  c.fillStyle = c.strokeStyle = "#ffffff"; c.lineCap = "round"; c.textBaseline = "middle";
  let color = "#ffffff";
  const ink = () => { c.fillStyle = color; c.strokeStyle = color; };
  for (const [op, ...a] of ops) {
    if (op === "color") { color = css(a[0]); ink(); }
    else if (op === "line") { c.lineWidth = a[4]; c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(a[2], a[3]); c.stroke(); }
    else if (op === "rect") c.fillRect(...a);
    else if (op === "circle") { c.beginPath(); c.arc(a[0], a[1], Math.max(0, a[2]), 0, 2 * Math.PI); c.fill(); }
    else if (op === "arc") { c.lineWidth = a[5]; c.beginPath(); c.arc(a[0], a[1], Math.max(0, a[2]), a[3] - 90 * RAD, a[4] - 90 * RAD); c.stroke(); }
    else if (op === "triangle") { c.beginPath(); c.moveTo(a[0], a[1]); c.lineTo(a[2], a[3]); c.lineTo(a[4], a[5]); c.closePath(); c.fill(); }
    else if (op === "text") { c.font = FONT.replace("{}", a[3]); c.textAlign = ["left", "center", "right"][a[4] + 1]; c.fillText(a[0], a[1], a[2]); }
    else if (op === "push") { if (depth < 64) { c.save(); depth++; } }
    else if (op === "pop") { if (depth > 0) { c.restore(); depth--; ink(); } }
    else if (op === "shift") c.translate(...a);
    else if (op === "turn") c.rotate(a[0]);
    else if (op === "clip") { c.beginPath(); c.rect(...a); c.clip(); }
    else if (op === "clip_circle") { c.beginPath(); c.arc(a[0], a[1], Math.max(0, a[2]), 0, 2 * Math.PI); c.clip(); }
  }
  while (depth-- > 0) c.restore();
  c.restore();
}

const n = (v) => String(Math.round(v * 1000) / 1000);
const xml = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** The picture as an SVG document. */
export function svg({ width, height, ops }, background = "#101418") {
  const out = [], open = [];   // how many groups were open at each push
  let color = "#ffffff", clips = 0, groups = 0;
  const group = (attributes) => { out.push(`<g ${attributes}>`); groups++; };
  const clip = (shape) => { const id = `c${clips++}`; out.push(`<clipPath id="${id}">${shape}</clipPath>`); group(`clip-path="url(#${id})"`); };
  for (const [op, ...a] of ops) {
    const [x, y, z, u, v, w] = a.map((q) => (typeof q === "number" ? n(q) : q));
    if (op === "color") color = css(a[0]);
    else if (op === "line") out.push(`<line x1="${x}" y1="${y}" x2="${z}" y2="${u}" stroke="${color}" stroke-width="${v}" stroke-linecap="round"/>`);
    else if (op === "rect") out.push(`<rect x="${n(Math.min(a[0], a[0] + a[2]))}" y="${n(Math.min(a[1], a[1] + a[3]))}" width="${n(Math.abs(a[2]))}" height="${n(Math.abs(a[3]))}" fill="${color}"/>`);
    else if (op === "circle") out.push(`<circle cx="${x}" cy="${y}" r="${n(Math.max(0, a[2]))}" fill="${color}"/>`);
    else if (op === "arc") {
      const r = Math.max(0, a[2]), span = Math.min(2 * Math.PI - 1e-4, Math.max(0, a[4] - a[3])), at = (t) => `${n(a[0] + r * Math.sin(t))} ${n(a[1] - r * Math.cos(t))}`;
      out.push(`<path d="M${at(a[3])} A${n(r)} ${n(r)} 0 ${span > Math.PI ? 1 : 0} 1 ${at(a[3] + span)}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`);
    }
    else if (op === "triangle") out.push(`<path d="M${x} ${y}L${z} ${u}L${v} ${w}Z" fill="${color}"/>`);
    else if (op === "text") out.push(`<text x="${y}" y="${z}" font-size="${u}" text-anchor="${["start", "middle", "end"][a[4] + 1]}" dominant-baseline="central" fill="${color}">${xml(a[0])}</text>`);
    else if (op === "push") { if (open.length < 64) open.push(groups); }
    else if (op === "pop") { if (open.length) { const to = open.pop(); while (groups > to) { out.push("</g>"); groups--; } } }
    else if (op === "shift") group(`transform="translate(${x} ${y})"`);
    else if (op === "turn") group(`transform="rotate(${n(a[0] / RAD)})"`);
    else if (op === "clip") clip(`<rect x="${x}" y="${y}" width="${n(Math.max(0, a[2]))}" height="${n(Math.max(0, a[3]))}"/>`);
    else if (op === "clip_circle") clip(`<circle cx="${x}" cy="${y}" r="${n(Math.max(0, a[2]))}"/>`);
  }
  while (groups-- > 0) out.push("</g>");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" font-family="system-ui, sans-serif" font-weight="600"><rect width="${n(width)}" height="${n(height)}" fill="${background}"/>${out.join("")}</svg>\n`;
}
