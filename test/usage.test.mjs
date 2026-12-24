// The usage-data notice and its switch (web/usage.js), on a small stand-in for the DOM: what each state says, and that a
// press switches collection off. The sending itself is held by telemetry.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";

function dom({ on = true, why = null, seen = false, blocked = false } = {}) {
  class El {
    constructor(tag) { this.tag = tag; this.kids = []; this.on = {}; this.attrs = {}; this.style = {}; this.hidden = false; this.disabled = false; this.isConnected = true; this.own = "";
      this.classes = new Set(); this.classList = { toggle: (c, v) => (v ? this.classes.add(c) : this.classes.delete(c)) }; }
    set textContent(t) { this.own = t; } get textContent() { return this.own; }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(t, f) { this.on[t] = f; }
    append(...k) { this.kids.push(...k); } replaceChildren(...k) { this.kids = k; }
    click() { if (!this.disabled) this.on.click?.({ preventDefault() {} }); }
    remove() { body.kids = body.kids.filter((k) => k !== this); }
  }
  const body = new El("body"), store = new Map(seen ? [["gradsim.usage-notice.v1", "seen"]] : []), hear = new Map();
  const state = { on, why, kept: true }, sets = [];
  const fire = () => { for (const f of [...(hear.get("gradsim:usage") ?? [])]) f(); };
  Object.assign(globalThis, {
    document: { createElement: (t) => new El(t), body, getElementById: (id) => body.kids.find((k) => k.id === id) ?? null },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    addEventListener: (t, f) => { if (!hear.has(t)) hear.set(t, new Set()); hear.get(t).add(f); }, removeEventListener: (t, f) => hear.get(t)?.delete(f), innerHeight: 800,
    gradsimUsage: blocked ? undefined : { state: () => ({ ...state }), set: (v) => { sets.push(v); state.on = v; state.why = v ? null : "choice"; fire(); } },
  });
  return { body, store, sets, state, fire, listeners: () => hear.get("gradsim:usage")?.size ?? 0, El };
}
const usage = await import("../web/usage.js");
const line = (l) => { const [text, off, link] = l.kids; return { text, off, link }; };

test("the card says what is collected, and one press switches it off and is remembered", () => {
  const d = dom(), card = usage.showNotice(), [l, ok] = card.kids, { text, off, link } = line(l);
  assert.equal(card.hidden, false); assert.match(text.textContent, /collects usage data/); assert.equal(link.href, "privacy.html");
  off.click();
  assert.deepEqual(d.sets, [false]); assert.match(text.textContent, /^Off\. Nothing is sent/); assert.equal(off.hidden, true); assert.equal(card.hidden, false);
  ok.click(); assert.equal(d.body.kids.length, 0); assert.equal(usage.showNotice(), null);
});
test("OK keeps collection on and the card does not come back", () => {
  const d = dom(); usage.showNotice().kids[1].click();
  assert.deepEqual(d.sets, []); assert.equal(usage.showNotice(), null); assert.equal(d.store.get("gradsim.usage-notice.v1"), "seen");
});
test("no card where nothing is sent, and it is still owed there", () => {
  for (const s of [{ on: false, why: "browser" }, { on: false, why: "address" }, { on: false, why: "local" }, { on: false, why: "choice", seen: true }, { blocked: true }]) {
    const d = dom(s), card = usage.showNotice(); assert.ok(!card || card.hidden, JSON.stringify(s));
    usage.noticeSeen(); assert.equal(d.store.has("gradsim.usage-notice.v1"), !!s.seen, "an unseen notice is not marked as read");
  }
});
test("in Europe there is no card, the switch says why, and turning it on there brings no card up", () => {
  for (const [why, says] of [["europe", /Off in Europe unless you turn it on/], ["unknown", /can't tell which country/]]) {
    const d = dom({ on: false, why }), card = usage.showNotice(), b = new d.El("button"), n = new d.El("p"); usage.usageSwitch(b, n);
    assert.equal(card.hidden, true); assert.equal(b.disabled, false); assert.equal(b.textContent, "Usage data off"); assert.match(n.kids[0], says);
    b.click(); assert.deepEqual(d.sets, [true]); assert.equal(b.textContent, "Usage data on"); assert.equal(card.hidden, true);
    b.click(); assert.deepEqual(d.sets, [true, false]); assert.equal(card.hidden, true); assert.match(n.kids[0], /remembers/);
  }
  const d = dom({ on: false, why: "pending" }), card = usage.showNotice(), b = new d.El("button"); usage.usageSwitch(b);
  assert.equal(card.hidden, true); assert.equal(b.disabled, true); d.state.on = true; d.state.why = null; d.fire(); assert.equal(card.hidden, false); assert.equal(b.disabled, false);
});
test("a card drawn before telemetry.js loads appears when it does", () => {
  const d = dom({ blocked: true }), card = usage.showNotice(); assert.equal(card.hidden, true);
  globalThis.gradsimUsage = { state: () => ({ on: true, why: null, kept: true }), set() {} }; d.fire(); assert.equal(card.hidden, false);
});
test("the switch goes off and on, names why it can't, and lets go of a closed menu", () => {
  let d = dom(); const b = new d.El("button"), n = new d.El("p"); usage.usageSwitch(b, n);
  assert.equal(b.textContent, "Usage data on"); assert.equal(b.attrs["aria-pressed"], "true");
  b.click(); assert.equal(b.textContent, "Usage data off"); assert.equal(b.attrs["aria-pressed"], "false"); assert.match(n.kids[0], /remembers/);
  b.click(); assert.deepEqual(d.sets, [false, true]);
  assert.equal(d.listeners(), 1); b.isConnected = false; d.fire(); assert.equal(d.listeners(), 0);
  for (const [why, says] of [["browser", /asks sites not to track/], ["address", /by this address/], ["local", /local copy/]]) {
    d = dom({ on: false, why }); const c = new d.El("button"), m = new d.El("p"); usage.usageSwitch(c, m);
    assert.equal(c.disabled, true); assert.match(m.kids[0], says);
  }
  d = dom({ blocked: true }); const c = new d.El("button"); usage.usageSwitch(c); assert.equal(c.textContent, "Usage data off"); assert.equal(c.disabled, true);
});
