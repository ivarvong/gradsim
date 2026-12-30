// What the picture check needs to know about the picture it judges, worked out from the airplane's drawings and the page's own layout,
// never from the renderer: where every printed face stands on the screen, every word and figure on it with its size, what is laid over
// it, and the artwork itself at full size. Runs in the page (check.py injects it) or in node (shoot.mjs): only the canvas differs.
import { ATLAS, FACE_MARGIN, ALL_INSTRUMENTS, TWIN, PANEL } from "/lab/hero/aircraft/c172/cockpit/panel-layout.js";
import { cellDrawings } from "/lab/hero/aircraft/c172/cockpit/art.js";
import { DEFAULT_TEXT } from "/aircraft/c172-radios.js";
import { onPanel } from "/aircraft/c172-cabin.js";
import { EYE, EYE_STATION, COMPASS, GLARE, at as body } from "/aircraft/c172-geometry.js";
import { cockpitFocal, cockpitBoresight } from "/camera.js";

const MM = 1 / 25.4;   // inches
/** Each round instrument: the art cell on its face, and what turns that card (its words then have no fixed place). */
const FACES = { asi: "asi", alt: "alt", tc: "tc", vsi: "vsi", tach: "tach", clock: "clock", amm: "amm", suction: "suction", cdi: "cdi", cdi2: "cdi" };
/** The unit of panel.js: the printed face lies 13 mm (9 on the small ones) under a mounting surface 3 mm proud; its radius is 0.90 of the bezel's. */
const FACE_R = 0.90, depth = (r) => ((r > 1.2 ? 13 : 9) - 3) * MM;

/** The homography taking (u, v) to (x, y) through four pairs, as 9 numbers by rows. */
function homography(from, to) {
  const A = [];
  from.forEach(([u, v], k) => { const [x, y] = to[k]; A.push([u, v, 1, 0, 0, 0, -u * x, -v * x, x], [0, 0, 0, u, v, 1, -u * y, -v * y, y]); });
  for (let i = 0; i < 8; i++) {
    let p = i; for (let r = i; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]];
    for (let r = 0; r < 8; r++) if (r !== i) { const k = A[r][i] / A[i][i]; for (let c = i; c < 9; c++) A[r][c] -= k * A[i][c]; }
  }
  return [...A.map((row, i) => row[8] / row[i]), 1];
}

/** `makeCanvas(w, h)`, or null for where things stand without the artwork and its words; `view`: { W, H, bottom, zoom } in CSS pixels; `head`: where the pilot's head has the camera (sim.feel().head), in flight. */
export function describe(makeCanvas, { W, H, bottom = 0, zoom = 1, head = null }) {
  const F = cockpitFocal(W, H, zoom, bottom), cy = cockpitBoresight(W, H, F, bottom);
  // The pilot's head where the flight has it (feel.js applyHead: moved in the airframe, then pitched, then rolled), at rest without one.
  const { x = 0, y = 0, z = 0, pitch = 0, roll = 0 } = head ?? {}, unit = (v) => { const n = Math.hypot(...v); return v.map((c) => c / n); }, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const fwd = unit([1, 0, -pitch]), right = unit([pitch * roll, 1, roll]), down = unit([pitch, -roll, 1]);
  const project = (p) => { const v = [p[0] - EYE[0] - x, p[1] - EYE[1] - y, p[2] - EYE[2] - z], f = dot(v, fwd); return [W / 2 + F * dot(v, right) / f, cy + F * dot(v, down) / f]; };
  const cos = Math.cos(PANEL.lean), draw = cellDrawings(), art = {}, faces = [];
  for (const [name, bl, wl, r] of ALL_INSTRUMENTS) {
    const cell = FACES[name]; if (TWIN.names.includes(name)) continue;
    const at = (x, y, proud) => project(onPanel(bl + x, wl + y * cos, proud));
    const ring = (R, proud) => Array.from({ length: 24 }, (_, k) => at(R * Math.sin(k * Math.PI / 12), R * Math.cos(k * Math.PI / 12), proud));
    const bezel = homography([[-1, -1], [1, -1], [1, 1], [-1, 1]], [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => at(x, y, 3 * MM)));
    const face = { name, bezel, outline: ring(r, 3 * MM), primary: ["asi", "attitude", "alt", "tc", "dg", "vsi", "tach"].includes(name) };
    faces.push(face);
    if (!cell || !makeCanvas) continue;
    const { w, h } = ATLAS.cells[cell], half = r * FACE_R / FACE_MARGIN;   // inches from the centre to the cell's edge
    // From the cell's pixels (x right, y down) to the screen's CSS pixels.
    face.cell = cell;
    face.toScreen = homography([[0, 0], [w, 0], [w, h], [0, h]], [[-half, half], [half, half], [half, -half], [-half, -half]].map(([x, y]) => at(x, y, -depth(r))));
    if (!art[cell]) art[cell] = record(makeCanvas, draw[cell], w, h);
    face.words = art[cell].words;
  }
  // The glareshield's highest line on the screen, and the compass on its post: what is above and beside them is the world.
  const lip = [-19, -14, -9.5, -5, 0, 5].map((b) => project(body(GLARE.lipFS, b, GLARE.lipWL))[1]),
    q = Array.from({ length: 8 }, (_, k) => project(body(...[COMPASS.fs, COMPASS.bl, COMPASS.wl].map((v, j) => v + (k >> j & 1 ? 1 : -1) * (COMPASS.half[j] + 0.1)))));
  return { W, H, F, cy, glare: Math.min(...lip) - 4, compass: [0, 1].map((j) => Math.min(...q.map((p) => p[j]))).concat([0, 1].map((j) => Math.max(...q.map((p) => p[j])))), eye: EYE_STATION, faces, cells: Object.fromEntries(Object.entries(art).map(([k, a]) => [k, { w: a.w, h: a.h, canvas: a.canvas }])) };
}

/** A cell drawn, and every text in it: its quad in the cell's pixels, its words and its capitals' height. */
function record(makeCanvas, draw, w, h) {
  const canvas = makeCanvas(w, h), c = canvas.getContext("2d"), words = [];
  c.translate(w / 2, h / 2); c.lineCap = "butt"; c.lineJoin = "miter";
  const spy = new Proxy(c, {
    get(t, k) {
      if (k === "fillText") return (s, x, y) => {
        const m = t.getTransform(), size = Number(/([\d.]+)px/.exec(t.font)[1]), width = t.measureText(s).width;
        const left = t.textAlign === "center" ? x - width / 2 : t.textAlign === "right" ? x - width : x;
        // Helvetica's capitals stand 0.72 of the size, and "middle" is half of the em box: about 0.03 above their middle.
        const to = (px, py) => [m.a * px + m.c * py + m.e, m.b * px + m.d * py + m.f];
        const top = y - 0.36 * size - 0.02 * size, foot = y + 0.36 * size;
        words.push({ text: String(s), quad: [to(left, top), to(left + width, top), to(left + width, foot), to(left, foot)], cap: 0.72 * size * Math.hypot(m.a, m.b) });
        t.fillText(s, x, y);
      };
      const v = t[k]; return typeof v === "function" ? v.bind(t) : v;
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  draw(spy, w, h, DEFAULT_TEXT);
  return { canvas, words, w, h };
}
