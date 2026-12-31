// Small WebAssembly modules written out by hand, for the tests of the programs host: one memory at most, one function called
// `step`, and its imports. `body` is a list of instructions: a name, [name, operand], or a nested ["loop", ..., "end"].
const leb = (n) => { const out = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; out.push(b); } while (n); return out; };
const sleb = (n) => { const out = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) return [...out, b]; out.push(b | 128); } };
const vec = (items) => [...leb(items.length), ...items.flat()], text = (s) => { const b = [...new TextEncoder().encode(s)]; return [...leb(b.length), ...b]; };
const section = (id, body) => [id, ...leb(body.length), ...body];
const type = (code, constant) => Object.assign([], { code, const: constant });
export const i32 = type(0x7f, (n) => ["i32", n]), f64 = type(0x7c, (v) => ["f64", v]);
const PLAIN = { unreachable: [0x00], end: [0x0b], drop: [0x1a], add: [0x6a], fill: [0xfc, 11, 0] };
function code(op) {
  if (typeof op === "string") return PLAIN[op];
  const [name, ...rest] = op;
  if (name === "loop") return [0x03, 0x40, ...rest.flatMap(code)];
  if (name === "br") return [0x0c, ...leb(rest[0])];
  if (name === "call") return [0x10, ...leb(rest[0])];
  if (name === "i32") return [0x41, ...sleb(rest[0])];
  if (name === "f64") return [0x44, ...new Uint8Array(new Float64Array([rest[0]]).buffer)];
  throw new Error("no instruction " + name);
}
export function program({ imports = [], body, results = [i32], memory = 0, name = "step" }) {
  const sig = (params, res) => [0x60, ...vec(params.map((t) => [t.code])), ...vec(res.map((t) => [t.code]))];
  const fn = [...leb(0), ...body.flatMap(code), 0x0b];
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
    ...section(1, vec([...imports.map(([, , p, r]) => sig(p, r)), sig([], results)])),
    ...section(2, vec(imports.map(([m, n], k) => [...text(m), ...text(n), 0, ...leb(k)]))),
    ...section(3, vec([leb(imports.length)])),
    ...(memory ? section(5, vec([[0, ...leb(memory)]])) : []),
    ...section(7, vec([[...text(name), 0, ...leb(imports.length)]])),
    ...section(10, vec([[...leb(fn.length), ...fn]]))]);
}
