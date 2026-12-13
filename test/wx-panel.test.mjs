// The briefing panel (web/wx/panel.js): its content as data, and the DOM it builds, on a minimal stand-in document
// (no browser on this machine's test runs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { briefingModel, createWxPanel, exposeWxDebug } from "../web/wx/panel.js";
import { presetWeather } from "../web/wx/presets.js";
import { encodeWx } from "../web/wx/blob.js";
import { handleWx } from "../worker/wx.js";

class Node {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.className = ""; this._text = ""; this.ownerDocument = doc; this.parent = null; this.id = ""; }
  append(...ns) { for (const n of ns) { n.parent = this; this.children.push(n); if (n.id) this.ownerDocument.ids.set(n.id, n); } }
  replaceChildren() { this.children = []; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  set textContent(v) { this._text = v; this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  all(pred) { return [...(pred(this) ? [this] : []), ...this.children.flatMap((c) => c.all(pred))]; }
}
function fakeDocument() {
  const doc = { ids: new Map() };
  doc.createElement = (t) => new Node(t, doc);
  doc.getElementById = (id) => doc.ids.get(id) ?? null;
  doc.head = new Node("head", doc);
  return doc;
}

test("a preset's briefing: synthetic, labelled, every section", () => {
  const m = briefingModel(presetWeather("summer-thermals"));
  assert.equal(m.synthetic, true);
  assert.match(m.title, /Summer thermals/);
  assert.equal(m.category, "VFR");
  assert.deepEqual(m.sections.map((s) => s.id), ["field", "clouds", "aloft", "risk", "sources"]);
  const field = Object.fromEntries(m.sections[0].rows);
  assert.match(field["Density altitude"], /ft \(ISA \+/);
  assert.equal(m.sections[2].table.rows.length, 4);
  assert.match(m.sections[4].links[0].text, /Synthetic preset/);
  // wxs text is accepted as it is.
  assert.deepEqual(briefingModel(encodeWx(presetWeather("summer-thermals"))).sections.map((s) => s.id), m.sections.map((s) => s.id));
});

test("a /wx response's briefing: raw and decoded reports, sources with https links", async () => {
  const fx = (n) => readFileSync(new URL(`./fixtures/wx/${n}`, import.meta.url));
  const fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/cgi-bin/request/asos.py") return new Response(fx("iem_asos_hpn.csv"));
    if (u.pathname === "/cgi-bin/request/taf.py") return new Response(fx("iem_taf_khpn.csv"));
    if (u.pathname === "/json/raob.py") return new Response(fx("iem_raob_okx.json"));
    throw new Error(url);
  };
  const res = await handleWx(new Request("https://x.test/wx?station=KHPN&time=2024-07-24T00:00Z"), { fetch, cache: null, now: Date.parse("2026-12-12T23:05:00Z") });
  const data = await res.json();
  const m = briefingModel(data);
  assert.equal(m.synthetic, false);
  assert.equal(m.title, "KHPN");
  assert.deepEqual(m.sections.map((s) => s.id).slice(0, 2), ["metar", "taf"]);
  assert.equal(m.sections[0].raw, data.metar.raw);
  assert.ok(m.sections[0].rows.some(([code, text]) => code === "BKN024" && text === "broken at 2,400 ft"));
  assert.ok(m.sections[0].rows.some(([code]) => code === "T02220206"), "remarks decoded too");
  const links = m.sections.find((s) => s.id === "sources").links;
  assert.equal(links.length, 3);
  for (const l of links) assert.match(l.url, /^https:\/\/mesonet\.agron\.iastate\.edu\//);

  const doc = fakeDocument();
  const container = new Node("div", doc);
  const panel = createWxPanel(container, data);
  assert.ok(doc.getElementById("gwx-style"), "its CSS is injected once");
  createWxPanel(container, data);
  assert.equal(doc.head.children.length, 1);
  const text = container.textContent;
  assert.match(text, /KHPN 232356Z 09003KT/);
  assert.match(text, /Winds and temperatures aloft/);
  assert.match(text, /MVFR/);
  const anchors = container.all((n) => n.tagName === "A");
  assert.equal(anchors.length, 6);
  for (const a of anchors) { assert.match(a.attrs.href, /^https:\/\//); assert.equal(a.attrs.rel, "noopener noreferrer"); }
  panel.update(presetWeather("cavu"));
  assert.match(container.children[0].textContent, /CAVU/);
  panel.destroy();
  assert.equal(container.children.length, 1);
});

test("text from a report is text, never markup", () => {
  const doc = fakeDocument();
  const container = new Node("div", doc);
  const panel = createWxPanel(container, presetWeather("cavu"));
  // A /wx-shaped object whose METAR carries markup and whose source URL is javascript: it lands in textContent.
  panel.update({ ...briefingInput(), metar: { raw: "<img src=x onerror=alert(1)>", elements: [{ code: "<b>", text: "<script>" }] }, sources: [{ name: "x", use: "y", url: "javascript:alert(1)", licence: "z" }] });
  assert.match(container.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(container.all((n) => n.tagName === "IMG" || n.tagName === "SCRIPT" || n.tagName === "B").length, 0);
  assert.equal(container.all((n) => n.tagName === "A").length, 0, "a javascript: URL is not a link");
});

function briefingInput() {
  // A /wx-shaped object built from a record, the way the Worker builds it.
  return { ...mapWeatherOf(presetWeather("cavu")), record: presetWeather("cavu"), station: "KXYZ" };
}
import { mapWeather as mapWeatherOf } from "../web/wx/map.js";

test("window.gradsimWx: read-only helpers", () => {
  const win = {};
  exposeWxDebug(win);
  assert.deepEqual(win.gradsimWx.presets, ["cavu", "summer-thermals", "marine-layer", "cold-front-gusty", "inversion-haze", "microburst"]);
  assert.equal(Object.isFrozen(win.gradsimWx), true);
  assert.equal(win.gradsimWx.decode(encodeWx(presetWeather("cavu"))).ok, true);
});
