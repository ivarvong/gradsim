// Many small objects of the same shape, packed into columns: 40,000 buildings' parts as JavaScript objects hold 200 MB,
// their numbers 15. A table keeps the numbers and makes an object again when one is asked for.
//
// columnsOf(objects, skip) -> { count, columns }: plain data, which a worker can hand over; tableOf(columns) -> { count, bytes, row(k) }. A column is made for each key whose values are numbers, booleans,
// undefined or null, or short arrays of numbers of one length; keys in `skip` are left out (references to other tables).
const MISSING = Math.fround(-3.1e38), NULL = Math.fround(-3.2e38);
const plain = (v) => typeof v === "number" || typeof v === "boolean" || v === undefined || v === null;

export function columnsOf(objects, skip = []) {
  const keys = new Map(), left = new Set(skip);
  for (const o of objects) for (const k of Object.keys(o)) {
    if (left.has(k)) continue;
    const v = o[k], c = keys.get(k) ?? { n: 0, bool: false };
    if (Array.isArray(v)) { if ((c.n && c.n !== v.length) || !v.every((x) => typeof x === "number")) throw new Error(`table: "${k}" is not an array of numbers of one length`); c.n = v.length; }
    else if (!plain(v)) throw new Error(`table: "${k}" holds a ${typeof v}`);
    else if (typeof v === "boolean") c.bool = true;
    keys.set(k, c);
  }
  const count = objects.length, columns = [];
  for (const [k, { n, bool }] of keys) {
    const w = Math.max(1, n), data = new Float64Array(count * w);
    objects.forEach((o, i) => { const v = o[k]; if (Array.isArray(v)) data.set(v, i * w); else data[i * w] = v === undefined ? MISSING : v === null ? NULL : Number(v); });
    // Metres and angles need no more than 32 bits (4 mm at 60 km); whatever does keeps its 64.
    // Whole numbers from 0 to 255 take one byte, and a column that says the same of every object is kept once.
    if (data.every((v, i) => v === data[i % w])) { columns.push({ k, n, bool, step: 0, data: Float32Array.from(data.subarray(0, w)).every((v, i) => v === data[i]) ? Float32Array.from(data.subarray(0, w)) : data.slice(0, w) }); continue; }
    if (data.every((v) => v >= 0 && v <= 255 && Number.isInteger(v))) { columns.push({ k, n, bool, step: w, data: Uint8Array.from(data) }); continue; }
    const small = Float32Array.from(data), close = data.every((v, i) => v === small[i] || Math.abs(v - small[i]) < 0.004 && !Number.isInteger(v));
    columns.push({ k, n, bool, step: w, data: close ? small : data });
  }
  return { count, columns };
}

export function tableOf({ count, columns }) {
  return {
    count, bytes: columns.reduce((s, c) => s + c.data.byteLength, 0),
    row(i) {
      const o = {};
      for (const { k, n, bool, step, data } of columns) {
        const at = i * step, v = data[at];
        if (v === MISSING) continue;
        o[k] = v === NULL ? null : n ? Array.from(data.subarray(at, at + n)) : bool ? v === 1 : v;
      }
      return o;
    },
  };
}
