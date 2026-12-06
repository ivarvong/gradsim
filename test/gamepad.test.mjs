import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTROLS, applyAxis, hatDirection, defaultBindings, padKind, readPads, readControl, connectedPads,
  STORAGE_KEY, loadBindings, saveBindings, resetBindings, bindingsFor, snapshot, detectInput,
  describeBinding, shortId, createBindingScreen, NO_CONTROLLER, LEVER_EPSILON,
} from "../web/gamepad.js";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not within ${tol} of ${b}`);
const buttons = (n, down = {}) => Array.from({ length: n }, (_, i) => ({ pressed: (down[i] ?? 0) > 0.5, value: down[i] ?? 0 }));
const xbox = (over = {}) => ({
  id: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 02fd)", index: 0, mapping: "standard", connected: true,
  axes: [0, 0, 0, 0], buttons: buttons(17), ...over,
});
const stick = (over = {}) => ({ id: "Generic Flight Stick", index: 0, mapping: "", connected: true, axes: [0, 0, -1], buttons: buttons(12), ...over });
const pedals = (over = {}) => ({ id: "Thrustmaster T-Rudder Pedals", index: 1, mapping: "", connected: true, axes: [-1, -1, 0], buttons: [], ...over });
const memory = (initial = {}) => { const m = new Map(Object.entries(initial)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, m }; };

test("the controls: every one has a kind and a label, and the names the page reads are there", () => {
  for (const [name, c] of Object.entries(CONTROLS)) {
    assert.ok(["axis", "rate", "button"].includes(c.kind), name);
    assert.ok(c.label.length > 0 && c.hint.length > 0, name);
  }
  for (const name of ["pitch", "roll", "rudder", "throttle", "brakeLeft", "brakeRight", "lookYaw", "lookPitch", "throttleUp", "throttleDown",
    "trimUp", "trimDown", "rudderLeft", "rudderRight", "flapsDown", "flapsUp", "brakes", "parkingBrake", "view", "pause", "autopilot", "assist", "reset"]) {
    assert.ok(CONTROLS[name], name);
  }
});

test("applyAxis: exactly 0 in the dead zone, exactly 1 at the stops, odd, monotonic, continuous at the edge", () => {
  for (const deadzone of [0, 0.05, 0.12, 0.5]) for (const curve of [0, 0.1, 0.3, 0.55, 0.7, 1]) {
    const b = { axis: 0, invert: false, deadzone, curve, range: "full" };
    assert.equal(applyAxis(1, b), 1);
    assert.equal(applyAxis(-1, b), -1);
    assert.equal(applyAxis(0, b), 0);
    assert.equal(applyAxis(deadzone, b), 0);
    assert.equal(applyAxis(-deadzone * 0.9, b), 0);
    near(applyAxis(deadzone + 1e-9, b), 0, 1e-8, "continuous at the edge of the dead zone");
    let last = -1;
    for (let i = -200; i <= 200; i++) {
      const x = i / 200, y = applyAxis(x, b);
      assert.ok(y >= last, `monotonic at ${x} (dz ${deadzone}, curve ${curve})`);
      assert.equal(applyAxis(-x, b), -y === 0 ? 0 : -y, `odd at ${x}`);
      last = y;
    }
  }
});

test("applyAxis: the curve is (1 - c) u + c u^3 after the dead zone, invert flips, half range is a lever", () => {
  near(applyAxis(0.5, { curve: 0.55 }), 0.45 * 0.5 + 0.55 * 0.125, 1e-12, "the touch stick's curve");
  assert.equal(applyAxis(0.5, {}), 0.5);
  const u = (0.56 - 0.12) / 0.88;
  near(applyAxis(0.56, { deadzone: 0.12, curve: 0.4 }), 0.6 * u + 0.4 * u ** 3, 1e-12, "rescaled past the dead zone");
  assert.equal(applyAxis(0.3, { invert: true }), -0.3);
  const lever = { range: "half", deadzone: 0, curve: 0 };
  assert.equal(applyAxis(-1, lever), 0);
  assert.equal(applyAxis(0, lever), 0.5);
  assert.equal(applyAxis(1, lever), 1);
  assert.equal(applyAxis(1, { ...lever, invert: true }), 0);
  assert.equal(applyAxis(-1, { ...lever, invert: true }), 1);
  assert.equal(applyAxis(-0.95, { range: "half", deadzone: 0.05 }), 0, "a brake that does not quite return is off");
  assert.equal(applyAxis(1, { range: "half", deadzone: 0.05, curve: 0.5 }), 1);
  for (const junk of [NaN, undefined, null, "x", Infinity]) assert.equal(applyAxis(junk, { range: junk === null ? "half" : "full" }), junk === null ? 0.5 : 0);
  assert.equal(applyAxis(5, {}), 1, "out of range is the stop");
  assert.equal(applyAxis(0.4, { deadzone: 9, curve: -3 }), 0, "a dead zone is at most a half, a curve at least 0");
});

test("a one-axis hat: -1 is up, 2/7 a step clockwise, and the rest value is beyond 1", () => {
  const names = ["up", "up-right", "right", "down-right", "down", "down-left", "left", "up-left"];
  names.forEach((name, i) => assert.equal(hatDirection(Math.fround(-1 + (2 * i) / 7)).name, name));
  assert.deepEqual(hatDirection(-1), { x: 0, y: 1, name: "up" });
  assert.deepEqual(hatDirection(-1 + 4 / 7), { x: 1, y: 0, name: "right" });
  assert.deepEqual(hatDirection(1 / 7), { x: 0, y: -1, name: "down" });
  assert.deepEqual(hatDirection(5 / 7), { x: -1, y: 0, name: "left" });
  for (const rest of [9 / 7, 1.2857143878936768, 0, NaN, undefined, 3]) assert.equal(hatDirection(rest).name, null, `rest at ${rest}`);
});

test("a standard gamepad: stick back is pull, stick right is right roll, the right stick is the rudder", () => {
  const back = readPads([xbox({ axes: [0, 1, 0, 0] })]);
  assert.equal(back.axes.pitch, 1, "back is +1 on the Y axis, and pull is positive");
  assert.equal(readPads([xbox({ axes: [0, -1, 0, 0] })]).axes.pitch, -1, "forward is nose down");
  const right = readPads([xbox({ axes: [1, 0, -1, 1] })]);
  assert.equal(right.axes.roll, 1);
  assert.equal(right.axes.rudder, -1);
  assert.equal(right.axes.lookPitch, 0, "the right stick's Y axis is not bound");
  assert.equal(right.axes.throttle, null, "a pad has no lever");
  assert.deepEqual(right.has, { stick: true, rudderAxis: true, throttleAxis: false });
  assert.equal(right.active, true);
});

test("a standard gamepad: triggers are a throttle rate, in proportion", () => {
  assert.equal(readPads([xbox({ buttons: buttons(17, { 7: 1 }) })]).rates.throttle, 1);
  assert.equal(readPads([xbox({ buttons: buttons(17, { 6: 1 }) })]).rates.throttle, -1);
  const part = readPads([xbox({ buttons: buttons(17, { 7: 0.25 }) })]);
  assert.equal(part.rates.throttle, 0.25);
  assert.equal(part.active, true);
  const both = readPads([xbox({ buttons: buttons(17, { 6: 1, 7: 1 }) })]);
  assert.equal(both.rates.throttle, 0);
  assert.equal(both.active, true, "both triggers held is still the pilot's hands on the pad");
});

test("a standard gamepad: d-pad up trims nose down for as long as held; left and right step the flaps once", () => {
  const up = xbox({ buttons: buttons(17, { 12: 1 }) });
  const a = readPads([up]);
  assert.equal(a.rates.trim, -1, "hat forward is nose down");
  assert.equal(readPads([up], undefined, a.next).rates.trim, -1, "and it repeats while held");
  assert.equal(readPads([xbox({ buttons: buttons(17, { 13: 1 }) })]).rates.trim, 1);
  const flaps = xbox({ buttons: buttons(17, { 15: 1 }) });
  const first = readPads([flaps]);
  assert.deepEqual(first.pressed, ["flapsDown"]);
  const second = readPads([flaps], undefined, first.next);
  assert.deepEqual(second.pressed, [], "held is not pressed again");
  assert.equal(second.held.flapsDown, true);
  const released = readPads([xbox()], undefined, second.next);
  assert.deepEqual(readPads([flaps], undefined, released.next).pressed, ["flapsDown"], "and a second press fires again");
  assert.deepEqual(readPads([xbox({ buttons: buttons(17, { 14: 1 }) })]).pressed, ["flapsUp"]);
});

test("a standard gamepad: the face buttons, and Back does nothing", () => {
  const all = readPads([xbox({ buttons: buttons(17, { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 8: 1, 9: 1 }) })]);
  assert.deepEqual([...all.pressed].sort(), ["assist", "brakes", "parkingBrake", "pause", "view"]);
  assert.equal(all.held.brakes, true);
  assert.equal(all.held.reset, false);
  assert.equal(all.rates.rudder, 0, "the bumpers are free");
});

test("a pad resting in its dead zones is not active, whatever else is odd about it", () => {
  const rest = readPads([xbox({ axes: [0.05, -0.08, 0.1, 0.9] })]);
  assert.equal(rest.active, false);
  assert.deepEqual(rest.axes, { pitch: 0, roll: 0, rudder: 0, throttle: null, brakeLeft: 0, brakeRight: 0, lookYaw: 0, lookPitch: 0 });
  assert.deepEqual(rest.rates, { throttle: 0, trim: 0, rudder: 0 });
  assert.deepEqual(rest.pressed, []);
  for (const odd of [undefined, null, [], [null, undefined], [{ connected: false, axes: [1, 1], buttons: [] }], [{ connected: true }],
    [xbox({ axes: [NaN, NaN], buttons: [null, undefined, {}] })], [xbox({ axes: [], buttons: [] })], { length: 1, 0: xbox() }]) {
    const s = readPads(odd, {}, undefined);
    assert.equal(s.active, false);
    assert.equal(s.axes.pitch, 0);
  }
  assert.equal(connectedPads([null, { connected: false, axes: [] }, xbox()]).length, 1);
});

test("a HOTAS lever: idle is 0, full is 1, and it is active only when it moves", () => {
  const idle = readPads([stick({ axes: [0, 0, -1] })]);
  assert.equal(idle.axes.throttle, 0);
  assert.equal(idle.has.throttleAxis, true);
  assert.equal(idle.has.rudderAxis, false, "three axes, no rudder");
  assert.equal(idle.active, false, "a parked lever does not fight the keyboard");
  assert.equal(idle.moved.throttle, false);
  const still = readPads([stick({ axes: [0, 0, -1 + LEVER_EPSILON] })], undefined, idle.next);
  assert.equal(still.active, false, "jitter is not a movement");
  const full = readPads([stick({ axes: [0, 0, 1] })], undefined, still.next);
  assert.equal(full.axes.throttle, 1);
  assert.equal(full.moved.throttle, true);
  assert.equal(full.active, true);
  const parked = readPads([stick({ axes: [0, 0, 1] })], undefined, full.next);
  assert.equal(parked.axes.throttle, 1);
  assert.equal(parked.active, false);
});

test("a lever moved slowly still arrives: movement is measured from where it was last taken", () => {
  let s = readPads([stick({ axes: [0, 0, -1] })]), moves = 0;
  for (let i = 1; i <= 100; i++) {
    s = readPads([stick({ axes: [0, 0, -1 + i * 0.01] })], undefined, s.next); // half of epsilon a sample, in lever terms
    if (s.moved.throttle) moves++;
  }
  assert.ok(moves >= 20, `only ${moves} movements seen in a slow push`);
});

test("a lever axis that has only ever read exactly 0 is unknown, not half throttle", () => {
  const dead = readPads([stick({ axes: [0, 0, 0] })]);
  assert.equal(dead.axes.throttle, null);
  assert.equal(dead.has.throttleAxis, false);
  const alive = readPads([stick({ axes: [0, 0, 0.2] })], undefined, dead.next);
  near(alive.axes.throttle, 0.6, 1e-12, "once it has moved it is a lever");
  assert.equal(readPads([stick({ axes: [0, 0, 0] })], undefined, alive.next).axes.throttle, 0.5, "and exactly half is then half");
});

test("joystick defaults by the number of axes", () => {
  assert.equal(padKind(stick()), "joystick/HOTAS");
  const bare = defaultBindings(stick({ axes: [0, 0] }));
  assert.equal(bare.throttle, null);
  assert.equal(bare.rudder, null);
  assert.deepEqual([bare.roll.axis, bare.pitch.axis, bare.pitch.invert], [0, 1, false]);
  const three = defaultBindings(stick());
  assert.deepEqual([three.throttle.axis, three.throttle.range, three.throttle.invert, three.rudder], [2, "half", false, null]);
  assert.deepEqual([three.brakes, three.flapsDown, three.flapsUp], [{ button: 0 }, { button: 2 }, { button: 3 }]);
  const six = defaultBindings(stick({ axes: [0, 0, -1, 0, 0, 0] }));
  assert.deepEqual([six.throttle.axis, six.rudder.axis], [2, 5], "the old reader's layout is the fallback");
  const packedTwist = defaultBindings(stick({ id: "Logitech Extreme 3D", axes: [0, 0, 0, -1, 0, 0] }));
  assert.deepEqual([packedTwist.rudder.axis, packedTwist.throttle.axis], [2, 3]);
  assert.deepEqual([packedTwist.trimDown, packedTwist.trimUp], [{ axis: 5, dir: -1, threshold: 0.5 }, { axis: 5, dir: 1, threshold: 0.5 }]);
  const chromeTwist = defaultBindings(stick({ id: "Logitech Extreme 3D (Vendor: 046d Product: c215)", axes: [0, 0, 0, 0, 0, 0, -1, 0, 0, 9 / 7] }));
  assert.deepEqual([chromeTwist.rudder.axis, chromeTwist.throttle.axis], [5, 6]);
  assert.deepEqual([chromeTwist.trimDown, chromeTwist.trimUp], [{ hat: 9, dir: "up" }, { hat: 9, dir: "down" }]);
  const hotas = defaultBindings(stick({ id: "T.Flight Hotas X", axes: [0, 0, -1, 0, 0, 0, 0] }));
  assert.deepEqual([hotas.rudder.axis, hotas.throttle.axis], [5, 2]);
  for (const b of [bare, three, six, chromeTwist]) assert.deepEqual(Object.keys(b), Object.keys(CONTROLS));
  assert.equal(defaultBindings(xbox()).reset, null, "reset is never bound by default");
  assert.equal(defaultBindings(undefined).pitch, null, "no device, nothing bound");
});

test("a joystick: back is pull, the trigger is the brakes, a hat axis trims, a twist is the rudder", () => {
  const pad = stick({ id: "Logitech Extreme 3D (Vendor: 046d Product: c215)", axes: [0.5, 1, 0, 0, 0, -1, -1, 0, 0, 9 / 7], buttons: buttons(12, { 0: 1 }) });
  const s = readPads([pad]);
  assert.equal(s.axes.pitch, 1);
  assert.ok(s.axes.roll > 0 && s.axes.roll < 0.5, "curved");
  assert.equal(s.axes.rudder, -1);
  assert.equal(s.axes.throttle, 0);
  assert.equal(s.held.brakes, true);
  assert.equal(s.rates.trim, 0, "the hat at rest");
  const hatUp = readPads([{ ...pad, axes: [0, 0, 0, 0, 0, 0, -1, 0, 0, -1] }]);
  assert.equal(hatUp.rates.trim, -1, "hat forward is nose down");
  assert.equal(readPads([{ ...pad, axes: [0, 0, 0, 0, 0, 0, -1, 0, 0, 1 / 7] }]).rates.trim, 1);
});

test("trim on a hat reported as four buttons, and a rate on an axis", () => {
  const custom = { ...defaultBindings(stick()), trimDown: { button: 8 }, trimUp: { button: 10 }, throttleUp: { axis: 1, dir: -1, threshold: 0.2 } };
  const pad = stick({ id: "four-button hat", buttons: buttons(12, { 10: 1 }), axes: [0, -0.6, -1] });
  const s = readPads([pad], { "four-button hat": custom });
  assert.equal(s.rates.trim, 1);
  near(s.rates.throttle, 0.5, 1e-12, "(0.6 - 0.2) / 0.8");
  assert.equal(readControl(pad, "trimUp", custom.trimUp), 1);
  assert.equal(readControl(pad, "trimDown", custom.trimDown), 0);
  assert.equal(readControl(pad, "nonsense", { button: 10 }), 0);
});

test("rudder pedals are a second device: their rudder and toe brakes merge with the stick", () => {
  assert.equal(padKind(pedals()), "rudder pedals");
  const d = defaultBindings(pedals());
  assert.deepEqual([d.brakeLeft.axis, d.brakeRight.axis, d.rudder.axis, d.pitch, d.brakes], [0, 1, 2, null, null]);
  assert.equal(defaultBindings(pedals({ id: "Saitek Pro Flight Rudder Pedals", axes: [-1, -1, 0, 0, 0, 0] })).rudder.axis, 5, "Rz");
  const alone = readPads([stick({ axes: [0, 0.5, -1] })]);
  assert.equal(alone.has.rudderAxis, false);
  const both = readPads([stick({ axes: [0, 0.5, -1] }), null, pedals({ axes: [-1, 1, -1] })]);
  assert.deepEqual(both.has, { stick: true, rudderAxis: true, throttleAxis: true });
  assert.equal(both.axes.rudder, -1);
  assert.equal(both.axes.brakeLeft, 0);
  assert.equal(both.axes.brakeRight, 1);
  assert.ok(both.axes.pitch > 0);
  assert.equal(both.axes.throttle, 0);
  const feetOff = readPads([stick(), pedals()]);
  assert.equal(feetOff.active, false, "stick centred, lever parked, feet off");
  assert.equal(feetOff.has.rudderAxis, true, "the pedals are there even at rest");
  // A twist grip at rest does not mask the pedals, and the other way about.
  const twist = stick({ id: "twist stick", axes: [0, 0, 0.8, -1] });
  assert.ok(readPads([twist, pedals()]).axes.rudder > 0.5);
  assert.ok(readPads([{ ...twist, axes: [0, 0, 0, -1] }, pedals({ axes: [-1, -1, -0.9] })]).axes.rudder < -0.5);
});

test("bindings given by device id replace the defaults for that device only", () => {
  const mine = { ...defaultBindings(xbox()), rudder: null, lookYaw: { axis: 2, invert: false, deadzone: 0.1, curve: 0, range: "full" }, rudderLeft: { button: 4 }, rudderRight: { button: 5 } };
  const pad = xbox({ axes: [0, 0, 1, 0], buttons: buttons(17, { 5: 1 }) });
  const s = readPads([pad, stick({ index: 1 })], { [pad.id]: mine });
  assert.equal(s.axes.rudder, 0);
  assert.equal(s.axes.lookYaw, 1);
  assert.equal(s.rates.rudder, 1);
  assert.equal(s.has.rudderAxis, false);
  assert.equal(s.axes.throttle, 0, "the stick still flies on its defaults");
  const hostile = readPads([xbox({ id: "__proto__", axes: [1, 0, 0, 0] })], { other: mine });
  assert.equal(hostile.axes.roll, 1, "an id is only ever a key");
});

test("persistence: a round trip, a cleared control stays cleared, and another device is untouched", () => {
  const storage = memory(), pad = xbox();
  const mine = { ...defaultBindings(pad), view: null, pitch: { axis: 3, invert: true, deadzone: 0.2, curve: 0.9, range: "full" }, reset: { button: 8 } };
  assert.equal(saveBindings(storage, pad, mine), true);
  assert.deepEqual(loadBindings(storage, pad), mine);
  assert.deepEqual(Object.keys(JSON.parse(storage.m.get(STORAGE_KEY))), [pad.id]);
  assert.equal(STORAGE_KEY, "gradsim.gamepad.v1");
  assert.deepEqual(loadBindings(storage, stick()), defaultBindings(stick()));
  assert.equal(saveBindings(storage, stick(), defaultBindings(stick())), true);
  assert.deepEqual(loadBindings(storage, pad), mine, "saving one device keeps the other");
  assert.deepEqual(bindingsFor(storage, [pad, null, stick({ index: 1 })]), { [pad.id]: mine, [stick().id]: defaultBindings(stick()) });
  assert.deepEqual(resetBindings(storage, pad), defaultBindings(pad));
  assert.deepEqual(loadBindings(storage, pad), defaultBindings(pad));
  assert.deepEqual(Object.keys(JSON.parse(storage.m.get(STORAGE_KEY))), [stick().id]);
});

test("persistence: corrupt JSON, junk bindings and storage that throws all give the defaults", () => {
  const pad = xbox(), defaults = defaultBindings(pad);
  for (const junk of ["{not json", "null", "[]", "7", JSON.stringify({ [pad.id]: "nope" }), JSON.stringify({ [pad.id]: [1, 2] })]) {
    assert.deepEqual(loadBindings(memory({ [STORAGE_KEY]: junk }), pad), defaults, junk);
  }
  const partly = JSON.stringify({ [pad.id]: { pitch: { axis: -1 }, roll: { axis: 0, deadzone: 9, curve: "x", range: "sideways", invert: "yes" }, view: { button: 1e9 }, pause: { axis: 3, dir: -4 }, nonsense: { button: 1 }, brakes: null } });
  const got = loadBindings(memory({ [STORAGE_KEY]: partly }), pad);
  assert.deepEqual(got.pitch, defaults.pitch, "a bad binding falls back to the default");
  assert.deepEqual(got.roll, { axis: 0, invert: false, deadzone: 0.5, curve: 0, range: "full" }, "numbers are clamped");
  assert.deepEqual(got.view, defaults.view);
  assert.deepEqual(got.pause, { axis: 3, dir: -1, threshold: 0.5 });
  assert.equal(got.brakes, null);
  assert.equal("nonsense" in got, false);
  const throws = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.deepEqual(loadBindings(throws, pad), defaults);
  assert.equal(saveBindings(throws, pad, defaults), false);
  assert.deepEqual(resetBindings(throws, pad), defaults);
  assert.deepEqual(loadBindings(null, pad), defaults);
  assert.equal(saveBindings(undefined, pad, defaults), false);
  const proto = memory();
  assert.equal(saveBindings(proto, xbox({ id: "__proto__" }), { ...defaults, view: null }), true);
  assert.equal(loadBindings(proto, xbox({ id: "__proto__" })).view, null);
  assert.equal({}.view, undefined, "no prototype was touched");
});

test("detectInput: the axis that moved most, its direction, and never a lever that is only resting off centre", () => {
  const before = { axes: [0.02, 0, -1, 1, 9 / 7], buttons: [0, 0, 0] };
  assert.equal(detectInput(before, before), null);
  assert.equal(detectInput(before, { axes: [0.3, -0.2, -1, 1, 9 / 7], buttons: [0, 0, 0] }), null, "below the threshold");
  assert.deepEqual(detectInput(before, { axes: [0.6, -0.9, -1, 1, 9 / 7], buttons: [0, 0, 0] }), { axis: 1, dir: -1 });
  assert.deepEqual(detectInput(before, { axes: [0.02, 0, 0.4, 1, 9 / 7], buttons: [0, 0, 0] }), { axis: 2, dir: 1 }, "the lever, once it moves");
  assert.deepEqual(detectInput(before, { axes: [0.02, 0, -1, -0.2, 9 / 7], buttons: [0, 0, 0] }), { axis: 3, dir: -1 });
  assert.deepEqual(detectInput(before, { axes: [0.02, 0, -1, 1, -1], buttons: [0, 0, 0] }), { hat: 4, dir: "up" });
  assert.deepEqual(detectInput(before, { axes: [0.02, 0, -1, 1, 1 / 7], buttons: [0, 0, 0] }), { hat: 4, dir: "down" });
  assert.equal(detectInput({ ...before, axes: [0, 0, -1, 1, -1] }, before), null, "a hat going back to rest is not an input");
  assert.equal(detectInput(before, { axes: [0.02, 0, -1, 1, -5 / 7], buttons: [0, 0, 0] }), null, "a diagonal is not a direction to bind");
  assert.deepEqual(detectInput(before, { axes: [0.7, 0, -1, 1, 9 / 7], buttons: [0, 1, 0] }), { button: 1 }, "a press outranks the nudge that came with it");
  assert.equal(detectInput({ axes: [], buttons: [1] }, { axes: [], buttons: [1] }), null, "a button already down is not a press");
  assert.equal(detectInput(null, null), null);
  const pad = xbox({ buttons: buttons(17, { 7: 0.9 }) });
  assert.deepEqual(detectInput(snapshot(xbox()), snapshot(pad)), { button: 7 });
  assert.deepEqual(detectInput(snapshot(xbox()), pad), { button: 7 }, "a pad is a snapshot too");
});

test("button edges fire once per press, across devices, and a button already down at the start counts once", () => {
  const down = xbox({ buttons: buttons(17, { 9: 1 }) });
  let s = readPads([down]);
  assert.deepEqual(s.pressed, ["pause"]);
  for (let i = 0; i < 5; i++) { s = readPads([down], undefined, s.next); assert.deepEqual(s.pressed, []); assert.equal(s.held.pause, true); }
  s = readPads([xbox()], undefined, s.next);
  assert.equal(s.held.pause, false);
  assert.equal(s.active, false);
  s = readPads([xbox(), stick({ index: 1, buttons: buttons(12, { 2: 1 }) })], undefined, s.next);
  assert.deepEqual(s.pressed, ["flapsDown"]);
  s = readPads([xbox({ buttons: buttons(17, { 15: 1 }) }), stick({ index: 1, buttons: buttons(12, { 2: 1 }) })], undefined, s.next);
  assert.deepEqual(s.pressed, [], "the same control on a second device while the first holds it is not a new press");
  assert.equal(readPads([xbox({ buttons: [{ pressed: true, value: 0 }] })]).held.brakes, true, "pressed with no value is pressed");
});

test("bindings in words, and ids cut down to size", () => {
  const pad = xbox();
  assert.equal(describeBinding(null, pad), "not bound");
  assert.equal(describeBinding({ button: 7 }, pad), "Button 7 (RT)");
  assert.equal(describeBinding({ button: 7 }, stick()), "Button 7");
  assert.equal(describeBinding({ axis: 1, invert: true, range: "full" }, pad), "Axis 1 (left stick Y), inverted");
  assert.equal(describeBinding({ axis: 2, invert: false, range: "half" }, stick()), "Axis 2, lever");
  assert.equal(describeBinding({ hat: 9, dir: "up" }, stick()), "Hat on axis 9, up");
  assert.equal(describeBinding({ axis: 5, dir: -1, threshold: 0.5 }, stick()), "Axis 5, toward -1");
  assert.equal(shortId(pad.id), "Xbox Wireless Controller");
  assert.equal(shortId("046d-c215-Logitech Extreme 3D"), "Logitech Extreme 3D");
  assert.equal(shortId(""), "Unnamed controller");
  assert.ok(shortId("x".repeat(200)).length <= 40);
});

// A document just big enough for the screen: elements that hold children, text, styles and listeners.
function fakeDoc() {
  const make = (tag) => ({
    tag, style: {}, children: [], listeners: {}, textContent: "",
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
  });
  return { createElement: make };
}
const walk = (node, out = []) => { if (node && typeof node === "object") { out.push(node); for (const c of node.children ?? []) walk(c, out); } return out; };
const texts = (node) => walk(node).map((n) => n.textContent).filter(Boolean);

test("the binding screen: says so with no device, lists one when plugged in, and Set binds the next input", () => {
  const doc = fakeDoc(), container = doc.createElement("div"), storage = memory();
  let pads = [], changed = null;
  const screen = createBindingScreen(container, { getPads: () => pads, storage, onChange: (b) => { changed = b; }, doc });
  assert.deepEqual(texts(container), [NO_CONTROLLER]);
  screen.tick();
  pads = [null, xbox({ index: 1, id: "<img src=x onerror=alert(1)>" })];
  screen.tick(); // hot-plug: noticed by the tick, with no event
  const all = texts(container);
  assert.ok(all.includes("<img src=x onerror=alert(1)>"), "the id is text, and only text");
  assert.ok(all.includes("standard gamepad") && all.includes("Button 7 (RT)") && all.includes("Axis 1 (left stick Y)"));
  const rowOf = (label) => walk(container).find((n) => n.children?.[0]?.children?.[0]?.textContent === label);
  const click = (label, text) => rowOf(label).children.find((n) => n.tag === "button" && n.textContent === text).listeners.click();

  click("Autopilot", "Set");
  assert.ok(texts(container).some((t) => t.startsWith("Waiting")));
  screen.tick();
  assert.equal(changed, null, "nothing moved yet");
  pads = [null, xbox({ index: 1, id: pads[1].id, buttons: buttons(17, { 5: 1 }) })];
  screen.tick();
  assert.deepEqual(changed[pads[1].id].autopilot, { button: 5 });
  assert.deepEqual(loadBindings(storage, pads[1]).autopilot, { button: 5 }, "and it was saved");
  assert.equal(rowOf("Autopilot").children[0].children[1].textContent, "Button 5 (RB)");

  pads = [null, xbox({ index: 1, id: pads[1].id })];
  click("Look up/down", "Set");
  pads = [null, xbox({ index: 1, id: pads[1].id, axes: [0, 0, 0, -1] })];
  screen.tick();
  assert.deepEqual(changed[pads[1].id].lookPitch, { axis: 3, invert: true, deadzone: 0.12, curve: 0.55, range: "full" }, "up is -1, so look-up is that axis inverted");
  assert.equal(readPads(pads, changed).axes.lookPitch, 1);
  const fill = rowOf("Look up/down").children[1].children[0];
  assert.deepEqual([fill.style.left, fill.style.width], ["50%", "50%"], "the live bar shows it");

  click("Pitch", "Clear");
  assert.equal(changed[pads[1].id].pitch, null);
  assert.equal(loadBindings(storage, pads[1]).pitch, null);
  walk(container).find((n) => n.tag === "button" && n.textContent === "Reset to defaults").listeners.click();
  assert.deepEqual(changed[pads[1].id], defaultBindings(pads[1]));
  assert.deepEqual(loadBindings(storage, pads[1]), defaultBindings(pads[1]));

  // Sliders and the invert box change the binding without redrawing the list.
  const before = container.children[0];
  const tune = walk(container).filter((n) => n.tag === "input");
  const dead = tune.find((n) => n.type === "range" && n.title === "Dead"), box = tune.find((n) => n.type === "checkbox");
  dead.value = "0.3"; dead.listeners.input(); dead.listeners.change();
  box.checked = true; box.listeners.change();
  const first = Object.keys(CONTROLS).find((n) => changed[pads[1].id][n]?.deadzone === 0.3);
  assert.equal(first, "pitch");
  assert.equal(changed[pads[1].id].pitch.invert, true);
  assert.deepEqual(loadBindings(storage, pads[1]).pitch, changed[pads[1].id].pitch);
  assert.equal(container.children[0], before, "not redrawn");

  pads = [];
  screen.tick();
  assert.deepEqual(texts(container), [NO_CONTROLLER]);
  screen.refresh();
  screen.destroy();
  assert.deepEqual(container.children, []);
  assert.doesNotThrow(() => createBindingScreen(doc.createElement("div"), { getPads: () => { throw new Error("no"); }, storage: null, doc }).tick());
});
