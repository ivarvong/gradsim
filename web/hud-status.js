// The HUD's status readout (the page's own text over the scene), designed for a phone held upright:
//   - one status line: height above the ground and the time, then what the pilot set (PAUSED, REPLAY, the autopilot's
//     mode and targets, compactly); nothing the instruments already show;
//   - engine and systems data in a small block on the panel side (layout.engine, panel.js): manifold pressure,
//     fuel left and right, EGT, oil temperature and pressure, bus volts and amps, as labelled values;
//   - warnings and events as annunciations with a time: shown when they begin, for ANNUNCIATE_MS, then gone; a warning
//     that ends and begins again is announced again. Not banners that stay for the rest of the flight.
// Pure parts (annunciator, engineRows, statusText) are tested in test/hud.test.mjs; draw* take a 2D context in CSS px.
import { UI } from "./pfd.js";

/** How long an annunciation stays (ms), CHOSEN: long enough to read twice at a glance, short enough not to linger. */
export const ANNUNCIATE_MS = 7000;

/**
 * Tracks which warnings are active and when each began. `update(now, active)`: `active` is [{ key, text, level }]
 * (level "warning" red, "caution" amber, "info" blue), each key stable while the condition lasts. Returns the
 * annunciations to show now, newest first: [{ key, text, level, age }]. A key's annunciation shows for `hold` ms from
 * when it became active; when the key goes inactive it is forgotten, so it is announced again if it returns. Events
 * (a touchdown) are keys that stay active while their record exists.
 */
export function annunciator(hold = ANNUNCIATE_MS) {
  const since = new Map();
  return {
    update(now, active) {
      const keys = new Set(active.map((a) => a.key));
      for (const k of [...since.keys()]) if (!keys.has(k)) since.delete(k);
      for (const a of active) if (!since.has(a.key)) since.set(a.key, now);
      return active.map((a) => ({ ...a, age: now - since.get(a.key) })).filter((a) => a.age < hold).sort((a, b) => a.age - b.age);
    },
    /** Keys active now (for checks). */
    active: () => [...since.keys()],
  };
}

/** The Cessna's systems (instruments.js readSystems) as labelled values for the engine block. Pure. */
export function engineRows(y) {
  if (!y) return [];
  const r = (x, d = 0) => (Number.isFinite(x) ? x.toFixed(d) : "-");
  // No RPM: the tachometer (or the info box beside this block) shows it; nothing is shown twice.
  return [
    ["MP", r(y.manifold, 1)],
    ["FUEL", `${r(y.fuelGal?.[0], 1)} ${r(y.fuelGal?.[1], 1)}`],
    ["EGT", r(Math.round(y.egtF / 10) * 10)],
    ["OIL", `${r(y.oilF)}° ${r(y.oilPsi)}`],
    ["BUS", `${r(y.volts, 1)} ${y.amps >= 0 ? "+" : ""}${r(y.amps)}`],
  ];
}

/** Warnings and events from readSystems, for the annunciator. Pure. */
export function systemAlerts(y, onGround) {
  if (!y) return [];
  const out = [];
  if (!y.running && !onGround) out.push({ key: "engineout", text: "ENGINE OUT", level: "warning" });
  if (y.running && y.oilPsi < 25) out.push({ key: "oilp", text: "OIL PRESSURE", level: "warning" });
  if (y.fuelGal && Math.min(...y.fuelGal) < 5) out.push({ key: "fuellow", text: "LOW FUEL", level: "caution" });
  if (y.lowVoltage) out.push({ key: "lowvolts", text: "LOW VOLTS", level: "caution" });
  for (const l of y.limits ?? []) out.push({ key: "limit:" + l, text: String(l).toUpperCase().replace(/_/g, " "), level: "caution" });
  // Worded as a pilot says it, the part first: TAIL STRIKE, PROPELLER STRIKE (as ENGINE FAIL below).
  // A strike is an event (instruments.js `strike`: when, and what began touching then): keyed by its time, so each new
  // one is announced; the latched set (`strikes`) is not shown. Older builds without the event: the latched set.
  if (y.strike) { for (const k of y.strike.parts ?? []) out.push({ key: `strike:${k}:${y.strike.time}`, text: `${String(k).replace(/_/g, " ").toUpperCase()} STRIKE`, level: "warning" }); }
  else for (const k of y.strikes ?? []) out.push({ key: "strike:" + k, text: String(k).replace(/_/g, " ").toUpperCase() + " STRIKE", level: "warning" });
  for (const k of y.failed ?? []) out.push({ key: "fail:" + k, text: String(k).toUpperCase().replace(/_/g, " ") + " FAIL", level: "warning" });
  if (y.flapSplit > 2) out.push({ key: "flapsplit", text: "FLAP SPLIT", level: "warning" });
  if (y.touchdown && onGround) {
    const t = y.touchdown, where = Number.isFinite(t.alongFt) ? `${Math.abs(t.acrossFt).toFixed(0)} ft ${t.acrossFt >= 0 ? "R" : "L"}, ${Math.round(t.alongFt)} ft in, ` : "";
    out.push({ key: `td:${t.sinkFpm.toFixed(0)}:${t.alongFt.toFixed(0)}`, text: `TOUCHDOWN ${Math.round(t.sinkFpm)} fpm, ${where}${t.first} first`,
      short: `${Math.round(t.sinkFpm)} fpm, ${where}${t.first} first`, level: "info" });
  }
  return out;
}

/** The single status line's parts. Pure. */
export function statusText({ agl, onGround, time, paused, replay, ap }) {
  const parts = [onGround ? "on ground" : `${Math.round(agl)} ft AGL`, time];
  const flags = [];
  if (paused) flags.push("PAUSED");
  if (replay) flags.push(replay);
  if (ap?.on) flags.push(`AP HDG ${String(Math.round(ap.headingDeg) % 360).padStart(3, "0")} P${ap.pitchDeg >= 0 ? "+" : ""}${Math.round(ap.pitchDeg)}`);
  return { text: parts.join("  "), flags };
}

const CHIP_FONT = "600 13px system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
const rr = (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); };

/** One chip of text (baseline y); returns its rectangle. */
export function drawChip(ctx, x, y, text, colour = "#eef4f7", font = CHIP_FONT) {
  ctx.font = font; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(6,10,16,.55)"; rr(ctx, x - 5, y - 13, w + 10, 18, 5); ctx.fill();
  ctx.fillStyle = colour; ctx.fillText(text, x, y);
  return { x: x - 5, y: y - 13, w: w + 10, h: 18 };
}

/** The engine block in `rect`: one column of label and value rows when tall, else two rows of three cells. */
export function drawEngine(ctx, rect, rows) {
  if (!rect || !rows.length) return null;
  ctx.save();
  ctx.fillStyle = "rgba(6,10,16,.5)"; rr(ctx, rect.x, rect.y, rect.w, rect.h, 6); ctx.fill();
  ctx.strokeStyle = "rgba(232,241,245,.22)"; ctx.lineWidth = 1; rr(ctx, rect.x + 0.5, rect.y + 0.5, rect.w - 1, rect.h - 1, 6); ctx.stroke();
  ctx.textBaseline = "middle";
  // Columns: as many as keep a cell at least 110 px wide (a label and "21.5 21.5"), rows as many as needed; when that
  // does not fit the height (the portrait cockpit's strip beside the info box), three columns with each label above its
  // value, fuel in whole gallons.
  let cols = Math.max(1, Math.min(3, Math.floor((rect.w - 10) / 110))), nr = Math.ceil(rows.length / cols);
  if ((rect.h - 6) / nr < 11) {
    const cw = (rect.w - 8) / 3, rh = (rect.h - 4) / 2;
    rows.forEach(([label, value], i) => {
      const x = rect.x + 4 + (i % 3) * cw + cw / 2, y = rect.y + 2 + Math.floor(i / 3) * rh;
      if (label === "FUEL") value = value.split(" ").map((g) => String(Math.floor(Number(g)))).join(" ");
      ctx.textAlign = "center";
      ctx.font = "600 8px system-ui, -apple-system, sans-serif"; ctx.fillStyle = "rgba(232,241,245,.62)"; ctx.fillText(label, x, y + rh * 0.28);
      ctx.font = `600 ${Math.min(11, rh * 0.55)}px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.fillStyle = "#eef4f7"; ctx.fillText(value, x, y + rh * 0.7, cw - 2);
    });
    ctx.restore();
    return rect;
  }
  const rowH = (rect.h - 6) / nr, cw = (rect.w - 10) / cols, fs = Math.max(9, Math.min(11.5, rowH - 1.5));
  rows.forEach(([label, value], i) => {
    const x = rect.x + 5 + (i % cols) * cw, y = rect.y + 3 + (Math.floor(i / cols) + 0.5) * rowH, w = cw - 6;
    ctx.font = `600 ${Math.min(9, fs - 1)}px system-ui, -apple-system, sans-serif`; ctx.fillStyle = "rgba(232,241,245,.62)"; ctx.textAlign = "left"; ctx.fillText(label, x, y);
    ctx.font = `600 ${fs}px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.fillStyle = "#eef4f7"; ctx.textAlign = "right"; ctx.fillText(value, x + w, y);
  });
  ctx.restore();
  return rect;
}

const LEVEL = { warning: ["rgba(120,14,10,.86)", "#ffd9d4"], caution: ["rgba(110,74,6,.86)", "#ffe7b0"], info: ["rgba(10,48,80,.82)", "#d6efff"] };
/** Annunciations centred on cx from y down, fading over their last second; returns the rectangles drawn. */
export function drawAnnunciations(ctx, cx, y, items, hold = ANNUNCIATE_MS, maxW = 320) {
  const out = [];
  ctx.save();
  ctx.font = "700 13px system-ui, -apple-system, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const a of items.slice(0, 3)) {
    const [bg, fg] = LEVEL[a.level] ?? LEVEL.info;
    ctx.globalAlpha = Math.min(1, (hold - a.age) / 1000, a.age / 150 + 0.2);
    const w = Math.min(maxW, ctx.measureText(a.text).width + 20), h = 24;
    ctx.fillStyle = bg; rr(ctx, cx - w / 2, y, w, h, 6); ctx.fill();
    ctx.fillStyle = fg; ctx.fillText(a.text, cx, y + h / 2 + 0.5, maxW - 12);
    out.push({ x: cx - w / 2, y, w, h });
    y += h + 5;
  }
  ctx.restore();
  return out;
}

// ---- The flight display's own HUD parts, in the design system of pfd.js --------------------------------------------
const pill = (ctx, x, y, text, fg, bg, h = 24, align = "left", font = "700 13px " + UI.font) => {
  ctx.font = font; ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width + 20, x0 = align === "center" ? x - w / 2 : x;
  ctx.fillStyle = bg; rr(ctx, x0, y, w, h, UI.small); ctx.fill();
  ctx.fillStyle = fg; ctx.textAlign = "center"; ctx.fillText(text, x0 + w / 2, y + h / 2 + 0.5);
  return { x: x0, y, w, h };
};

/** The mode line (as an FMA): the autopilot's modes and targets in magenta, PAUSED and REPLAY in white; returns rects. */
export function drawModes(ctx, at, { ap, cruise = null, rate = 1, paused, replay }) {
  const out = []; let x = at.x;
  const add = (r) => { out.push(r); x = r.x + r.w + 8; };
  if (ap?.on) add(pill(ctx, x, at.y, `AP  HDG ${String(Math.round(((ap.headingDeg % 360) + 360) % 360)).padStart(3, "0")}  PIT ${ap.pitchDeg >= 0 ? "+" : "−"}${Math.abs(Math.round(ap.pitchDeg))}°`, "#fff", "rgba(176,40,150,.88)"));
  // The airplane's own autopilot (cruise.js): the heading or the field it steers for, and the height it holds or flies to.
  if (cruise) add(pill(ctx, x, at.y, `AP  ${cruise.to ?? "HDG " + String(cruise.heading).padStart(3, "0")}  ${cruise.altitude.toLocaleString("en-US")} FT`, "#fff", "rgba(176,40,150,.88)"));
  if (rate > 1) add(pill(ctx, x, at.y, rate + "×", "#071018", "rgba(63,208,255,.9)"));
  if (paused) add(pill(ctx, x, at.y, "PAUSED", "#071018", "rgba(244,246,248,.9)"));
  if (replay) add(pill(ctx, x, at.y, replay, "#071018", "rgba(63,208,255,.9)"));
  return out;
}

/** The annunciation line: the newest annunciation only, colour-coded, with "+n" when more are active; fades as it clears. */
export function drawAnnunciationLine(ctx, at, items, maxW, hold = ANNUNCIATE_MS) {
  if (!items.length) return [];
  const a = items[0], [bg, fg] = LEVEL[a.level] ?? LEVEL.info;
  ctx.save(); ctx.globalAlpha = Math.min(1, (hold - a.age) / 1000, a.age / 150 + 0.2);
  // What fits the slot, in this order: the text, its short form (`short`), the short form a size smaller (12, 11 px),
  // and only then the text cut with an ellipsis. (At 390 px wide the touchdown line lost its end: "... right f...".)
  const more = items.length > 1 ? `   +${items.length - 1}` : "", fits = (t) => ctx.measureText(t).width + 20 <= maxW;
  ctx.font = "700 13px " + UI.font;
  let s = a.text + more;
  if (!fits(s) && a.short) {
    s = a.short + more;
    for (const px of [12, 11]) { if (fits(s)) break; ctx.font = `700 ${px}px ` + UI.font; }
  }
  while (!fits(s) && s.length > 4) s = s.slice(0, -2) + "…";
  const r = pill(ctx, at.x, at.y, s, fg, bg, 26, "center", ctx.font);
  ctx.restore();
  return [r];
}

/** A quiet caption (the height above the ground and the time). */
export function drawCaption(ctx, x, y, text) {
  ctx.font = "600 11px " + UI.font; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  ctx.lineWidth = 3; ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(0,0,0,.5)"; ctx.strokeText(text, x, y);
  ctx.fillStyle = UI.dim; ctx.fillText(text, x, y);
  return { x: x - 2, y: y - 8, w: ctx.measureText(text).width + 4, h: 16 };
}

/** The throttle: a slot with detents every quarter, a black knob that carries the percentage (readable under a thumb's
 * edge), full forward at the top. */
export function drawLever(ctx, r, throttle) {
  ctx.save();
  ctx.fillStyle = UI.surface; rr(ctx, r.x, r.y, r.w, r.h, UI.radius); ctx.fill();
  ctx.strokeStyle = UI.hair; ctx.lineWidth = 1; rr(ctx, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, UI.radius); ctx.stroke();
  const top = r.y + 34, bot = r.y + r.h - 18, cx = r.x + r.w / 2;      // the knob never covers the label at full power
  ctx.fillStyle = "rgba(0,0,0,.55)"; rr(ctx, cx - 3, top, 6, bot - top, 3); ctx.fill();
  ctx.strokeStyle = UI.dim; ctx.lineWidth = 1;
  for (let k = 0; k <= 4; k++) { const y = Math.round(bot - (bot - top) * k / 4) + 0.5; ctx.beginPath(); ctx.moveTo(r.x + 6, y); ctx.lineTo(r.x + 14, y); ctx.moveTo(r.x + r.w - 14, y); ctx.lineTo(r.x + r.w - 6, y); ctx.stroke(); }
  const y = bot - (bot - top) * Math.max(0, Math.min(1, throttle)), kw = r.w - 8, kh = 30;
  ctx.fillStyle = "#0c0f13"; rr(ctx, cx - kw / 2, y - kh / 2, kw, kh, 8); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1; rr(ctx, cx - kw / 2 + 0.5, y - kh / 2 + 0.5, kw - 1, kh - 1, 8); ctx.stroke();
  ctx.fillStyle = UI.white; ctx.font = "700 14px " + UI.mono; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(String(Math.round(throttle * 100)), cx, y + 1);
  ctx.fillStyle = UI.dim; ctx.font = "700 9px " + UI.font; ctx.fillText("THR %", cx, r.y + 9);
  ctx.restore();
  return { x: r.x - 2, y: r.y - 2, w: r.w + 4, h: r.h + 4 };
}

/** The power beside the lever, at `r` (fly.js leverFigure), while a thumb hides the lever's own figure. */
export function drawLeverFigure(ctx, r, throttle) {
  ctx.save();
  ctx.fillStyle = "#0c0f13"; rr(ctx, r.x, r.y, r.w, r.h, 8); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1; rr(ctx, r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1, 8); ctx.stroke();
  ctx.fillStyle = UI.white; ctx.font = "700 16px " + UI.mono; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  ctx.fillText(`${Math.round(throttle * 100)}%`, r.x + r.w / 2, r.y + r.h / 2 + 1);
  ctx.restore();
  return { x: r.x - 1, y: r.y - 1, w: r.w + 2, h: r.h + 2 };
}

/** The trim indicator beside the rocker: a slot, nose up at the top, the take-off mark (0) and the setting. */
export function drawTrimScale(ctx, r, trim) {
  const x = r.x - 14, top = r.y + 8, bot = r.y + r.h - 8, mid = (top + bot) / 2;
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,.45)"; rr(ctx, x, top, 6, bot - top, 3); ctx.fill();
  ctx.fillStyle = UI.dim; ctx.fillRect(x - 2, Math.round(mid), 10, 1);
  const y = mid - Math.max(-1, Math.min(1, trim)) * (bot - top) / 2;
  ctx.fillStyle = UI.cyan; ctx.beginPath(); ctx.moveTo(x + 7, y); ctx.lineTo(x - 3, y - 5); ctx.lineTo(x - 3, y + 5); ctx.fill();
  ctx.restore();
  return { x: x - 4, y: top - 2, w: 14, h: bot - top + 4 };
}
