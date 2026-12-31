// Makes a stranger's WebAssembly module safe to call on the page's own thread: reads what it imports, and rewrites it
// so that it pays for the work it does. Bytes in, bytes out; no DOM and nothing of the simulator.
//
// Why rewrite. A page cannot interrupt a WebAssembly call: one endless loop and the tab is gone. A Worker can be
// killed, but its answer arrives when it likes, so the tick it is flown on would depend on the machine. So the module
// is given a tank of fuel, and an instruction sequence at the head of every function and every loop that burns what the
// body costs and stops the call when the tank is dry. The limit counts instructions, not milliseconds: the same program
// with the same inputs stops at the same place on every machine (the technique is ewasm's wasm-metering and Wasmtime's
// fuel; here it is a few hundred lines because only the plain instruction set is accepted).
//
// What is charged: every instruction of the straight line at least 1, a call out to the simulator 40, a bulk copy its
// length / 8. A body is paid for when it is entered, branches not taken included: cheap to check, never undercharged.

const OWN = "gradsim:";
export const FUEL = OWN + "fuel", MEMORY = OWN + "memory";
/** A program's size (bytes), its memory (64 KiB pages: 16 MB) and its tables (entries). */
export const SIZES = { module: 1 << 20, pages: 256, table: 65536 };
/** What a module may spend while it is made (its start function), before its first step. */
export const START_FUEL = 2_000_000;
const COST = { call: 10, out: 40, heavy: 5, bulk: 8, grow: 20000 };

const SECTION = { type: 1, import: 2, func: 3, table: 4, memory: 5, global: 6, export: 7, start: 8, element: 9, code: 10, data: 11, count: 12, tag: 13 };
/** The order sections must stand in (the data count comes before the code, a tag after the memory). */
const ORDER = [1, 2, 3, 4, 5, 13, 6, 7, 8, 9, 12, 10, 11];
const VALUE = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64" };
const utf8 = new TextDecoder(), ascii = new TextEncoder();

class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

function reader(bytes, at = 0, end = bytes.length) {
  const r = {
    get at() { return at; }, set at(v) { at = v; }, end,
    byte: () => { if (at >= end) refuse("it ends in the middle of something"); return bytes[at++]; },
    u: () => { let n = 0, shift = 0, b; do { b = r.byte(); n += (b & 127) * 2 ** shift; shift += 7; } while (b & 128); return n; },
    skipLeb: () => { while (r.byte() & 128); },
    take: (n) => { if (at + n > end) refuse("it ends in the middle of something"); at += n; return bytes.subarray(at - n, at); },
    name: () => utf8.decode(r.take(r.u())),
  };
  return r;
}
const leb = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const sleb = (n) => { const out = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { out.push(b); return out; } out.push(b | 128); } };
const vec = (body, count) => [...leb(count), ...body];
const join = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

function functionType(r) {
  if (r.byte() !== 0x60) refuse("it uses a type that is not a plain function");
  const list = () => Array.from({ length: r.u() }, () => VALUE[r.byte()] ?? "other");
  return { params: list(), results: list() };
}
function limits(r) {
  const flags = r.byte();
  if (flags > 1) refuse("it uses shared or 64-bit memory");
  return { min: r.u(), max: flags & 1 ? r.u() : null };
}

/**
 * Read and meter a module. `{ ok: true, bytes, imports, exports }`: the rewritten module, which also exports its fuel
 * tank as the mutable i32 global `FUEL`; its imports as { module, name, params, results }; its functions exported by
 * name, as { params, results }. `{ ok: false, error }` for one that is not accepted, in words.
 */
export function meter(input) {
  try { return { ok: true, ...rewrite(new Uint8Array(input)) }; }
  catch (err) { if (err instanceof Refused) return { ok: false, error: err.message }; throw err; }
}

function rewrite(bytes) {
  if (bytes.length > SIZES.module) refuse(`it is ${(bytes.length / 1024).toFixed(0)} KB; a program may be ${SIZES.module / 1024} KB`);
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) refuse("it is not a WebAssembly module");
  if (!WebAssembly.validate(bytes)) refuse("the browser does not accept it as WebAssembly");
  const r = reader(bytes, 8), sections = new Map(), customs = [];
  while (r.at < bytes.length) {
    const id = r.byte(), size = r.u(), body = r.take(size);
    if (id === 0) customs.push(body);
    else if (ORDER.includes(id)) sections.set(id, body);
    else refuse(`it has a section of an unknown kind (${id})`);
  }
  const each = (id, f) => { const s = sections.get(id); if (!s) return []; const q = reader(s); return Array.from({ length: q.u() }, () => f(q)); };
  if (sections.has(SECTION.tag)) refuse("it uses exceptions");
  const types = each(SECTION.type, functionType);
  const imports = each(SECTION.import, (q) => {
    const module = q.name(), name = q.name(), kind = q.byte();
    if (kind !== 0) refuse(`it imports ${["", "a table", "a memory", "a global"][kind] ?? "something"} (${module}.${name}): a program owns its own and imports functions only`);
    return { module, name, ...types[q.u()] };
  });
  const funcs = each(SECTION.func, (q) => q.u());
  for (const t of each(SECTION.table, (q) => { if (q.byte() !== 0x70) refuse("it uses a table of something other than functions"); return limits(q); }))
    if (t.min > SIZES.table) refuse(`its table has ${t.min} entries; a program may have ${SIZES.table}`);
  const memories = each(SECTION.memory, limits);
  if (memories.length > 1) refuse("it has more than one memory");
  if (memories.length) {
    const { min, max } = memories[0];
    if (min > SIZES.pages) refuse(`it asks for ${min * 64} KB of memory; a program may have ${SIZES.pages * 64} KB`);
    sections.set(SECTION.memory, vec([1, ...leb(min), ...leb(Math.min(max ?? SIZES.pages, SIZES.pages))], 1));
  }
  const exports = {};
  let memory = null;
  const exported = each(SECTION.export, (q) => {
    const name = q.name(), kind = q.byte(), index = q.u();
    if (name.startsWith(OWN)) refuse(`it exports the reserved name ${name}`);
    if (kind === 2) memory = name;
    if (kind === 0) exports[name] = types[index < imports.length ? 0 : funcs[index - imports.length]];
    return name;
  });
  // The tank: one more global, after the program's own, so that none of its indices move and it has no name for it.
  const globals = sections.get(SECTION.global), g = globals ? reader(globals) : null, count = g ? g.u() : 0, tank = count;
  sections.set(SECTION.global, join([leb(count + 1), g ? globals.subarray(g.at) : [], [0x7f, 1, 0x41, ...sleb(START_FUEL), 0x0b]]));
  const old = sections.get(SECTION.export), e = old ? reader(old) : null;
  if (e) e.u();
  // Exported beside the program's own: the tank, and what the program remembers, its memory and the globals it can change, so
  // that a flight can be put away and carried on (host.js save, resume).
  const state = [], ours = [[FUEL, 3, tank]];
  for (let i = 0; i < count; i++) if (globalIsMutable(g)) { state.push(OWN + i); ours.push([OWN + i, 3, i]); }
  if (memories.length) ours.push([MEMORY, 2, 0]);
  sections.set(SECTION.export, join([leb(exported.length + ours.length), e ? old.subarray(e.at) : [], ...ours.flatMap(([name, kind, index]) => [leb(name.length), ascii.encode(name), [kind], leb(index)])]));
  if (sections.has(SECTION.code)) {
    const q = reader(sections.get(SECTION.code)), n = q.u(), out = [leb(n)];
    for (let i = 0; i < n; i++) { const body = metered(q.take(q.u()), types[funcs[i]].params.length, imports.length, tank); out.push(leb(body.length), body); }
    sections.set(SECTION.code, join(out));
  }
  const parts = [bytes.subarray(0, 8)];
  for (const id of ORDER) if (sections.has(id)) { const s = sections.get(id); parts.push([id], leb(s.length), s); }
  for (const c of customs) parts.push([0], leb(c.length), c);
  return { bytes: join(parts), imports, exports, memory, state, remembers: memories.length > 0 };
}
/** Read past one global: its type, whether it can change (the answer), and the constant it starts from. */
function globalIsMutable(r) {
  r.byte();
  const mutable = r.byte() === 1;
  for (;;) {
    const op = r.byte();
    if (op === 0x0b) return mutable;
    if (op === 0x41 || op === 0x42 || op === 0x23 || op === 0xd2) r.skipLeb();
    else if (op === 0x43) r.take(4);
    else if (op === 0x44) r.take(8);
    else if (op === 0xd0) r.byte();
    else if (!(op >= 0x6a && op <= 0x6c) && !(op >= 0x7c && op <= 0x7e)) refuse("one of its globals starts from something other than a constant");
  }
}

/** One function's body with its charges. `out`: how many functions are imported (a call to one leaves the program). */
function metered(body, params, out, tank) {
  const r = reader(body), groups = r.u(), first = r.at;
  let locals = params;
  for (let i = 0; i < groups; i++) { locals += r.u(); r.byte(); }
  const declared = body.subarray(first, r.at);
  const parts = [], blocks = [];
  let scratch = false, from = r.at;
  // A region is a function's or a loop's own straight line: it is paid for where it is entered.
  const region = () => { const slot = { cost: 1, at: parts.length }; parts.push(null); return slot; };
  const top = region();
  top.cost += (locals - params) >> 2;   // each is zeroed at every call
  const now = () => { for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i]) return blocks[i]; return top; };
  const regions = [top], cut = (to) => { if (to > from) parts.push(body.subarray(from, to)); from = r.at; };
  while (r.at < body.length) {
    const start = r.at, op = r.byte();
    let cost = 1;
    if (op === 0x02 || op === 0x04) { r.skipLeb(); blocks.push(null); }
    else if (op === 0x03) {
      r.skipLeb();
      cut(r.at);
      const loop = region();
      regions.push(loop); blocks.push(loop);
    }
    else if (op === 0x0b) { if (blocks.length) blocks.pop(); }
    else if (op === 0x0c || op === 0x0d) r.skipLeb();
    else if (op === 0x0e) { for (let n = r.u(); n >= 0; n--) r.skipLeb(); }
    else if (op === 0x10) cost = r.u() < out ? COST.out : COST.call;
    else if (op === 0x11) { r.skipLeb(); r.skipLeb(); cost = COST.call; }
    else if (op === 0x1c) { for (let n = r.u(); n > 0; n--) r.byte(); }
    else if (op >= 0x20 && op <= 0x24) r.skipLeb();
    else if (op >= 0x28 && op <= 0x3e) { if (r.u() >= 64) refuse("it has more than one memory"); r.skipLeb(); }
    else if (op === 0x3f) r.byte();
    else if (op === 0x40) { r.byte(); cost = COST.grow; }
    else if (op === 0x41 || op === 0x42) r.skipLeb();
    else if (op === 0x43) r.take(4);
    else if (op === 0x44) r.take(8);
    else if (op === 0xfc) {
      const sub = r.u();
      if (sub >= 8 && sub <= 11) {
        // memory.init, data.drop, memory.copy, memory.fill. The three that work through memory are paid for by length:
        // the length is on top of the stack, kept in a scratch local while it is charged.
        if (sub === 8) { r.skipLeb(); r.byte(); } else if (sub === 9) r.skipLeb(); else if (sub === 10) { r.byte(); r.byte(); } else r.byte();
        if (sub !== 9) {
          const end = r.at;
          cut(start);
          parts.push([0x22, ...leb(locals), ...charge(tank, [0x20, ...leb(locals), 0x41, 3, 0x76])]);
          parts.push(body.subarray(start, end));
          from = end;
          scratch = true; cost = COST.bulk;
        }
      } else if (sub > 7) refuse("it changes a table while it runs");
    }
    else if (op === 0x91 || op === 0x9f || (op >= 0x6d && op <= 0x70) || (op >= 0x7f && op <= 0x82) || op === 0x95 || op === 0xa3) cost = COST.heavy;
    else if (!(op <= 0x01 || op === 0x05 || op === 0x0f || op === 0x1a || op === 0x1b || (op >= 0x45 && op <= 0xc4))) refuse(op === 0xfd ? "it uses SIMD: build it without" : op === 0xfe ? "it uses threads" : `it uses an instruction that programs may not (0x${op.toString(16)})`);
    now().cost += cost;
  }
  cut(body.length);
  for (const s of regions) parts[s.at] = charge(tank, [0x41, ...sleb(s.cost)]);
  return join([scratch ? [...leb(groups + 1), ...declared, 1, 0x7f] : [...leb(groups), ...declared], ...parts]);
}

/** Burn what `price` (instructions that leave an i32) says, and end the call when the tank is below empty. */
function charge(tank, price) {
  const t = leb(tank);
  return [0x23, ...t, ...price, 0x6b, 0x24, ...t, 0x23, ...t, 0x41, 0, 0x48, 0x04, 0x40, 0x00, 0x0b];
}
