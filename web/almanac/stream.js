// DE440 over its whole span (1550-2650), streamed: shards of 16 blocks (32 days each, 512 days a shard, 130 KB)
// fetched on demand by date from the location the manifest names (web/world/de440/manifest.json, written by
// bake/de440_stream.py), each checked against its SHA-256 before use, kept in a small LRU cache.
//
//   const s = createStreamSource(manifest, { base: "https://.../de440/", fetch });
//   await s.ensure(jdFrom, jdTo);           // fetch and verify the shards covering [jdFrom, jdTo] (TDB)
//   const eph = createEphemeris(s.source);  // synchronous from here; a block outside what was ensured throws
//
// The page and the Worker keep their baked window (2024-02-29 to 2028-01-05) and do not use this unless a manifest
// base is set (it is null in the repository: nothing is hosted yet, so nothing changes on the network).
import { DE440 } from "./ephemeris.js";

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sha256(bytes) {
  return hex(await globalThis.crypto.subtle.digest("SHA-256", bytes));
}

export function shardFileName([first, count, sha]) {
  return `b${String(first).padStart(5, "0")}-n${count}-${sha.slice(0, 12)}.bin`;
}

export function createStreamSource(manifest, opts = {}) {
  const base = opts.base ?? manifest.base;
  const doFetch = opts.fetch ?? globalThis.fetch;
  const maxShards = opts.maxShards ?? 24;   // 24 x 130 KB = 3 MB of coefficients, 33 years
  const per = manifest.layout.blocksPerShard, rec = manifest.layout.recordBytes, ncoeff = rec / 8;
  if (ncoeff !== DE440.ncoeff) throw new Error("manifest layout does not match DE440");
  const shards = new Map();   // shard number -> ArrayBuffer (Map order = least recently used first)
  const pending = new Map();

  const shardOf = (block) => Math.floor(block / per);
  async function load(k) {
    if (shards.has(k)) { const b = shards.get(k); shards.delete(k); shards.set(k, b); return b; }
    if (pending.has(k)) return pending.get(k);
    const entry = manifest.shards[k];
    if (!entry) throw new RangeError(`no shard ${k} in the manifest`);
    if (!base) throw new Error("the DE440 stream has no base URL (manifest.base is null and none was given)");
    const p = (async () => {
      const res = await doFetch(new URL(shardFileName(entry), base).href);
      if (!res.ok) throw new Error(`DE440 shard ${k}: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength !== entry[1] * rec) throw new Error(`DE440 shard ${k}: ${buf.byteLength} bytes, expected ${entry[1] * rec}`);
      const got = await sha256(buf);
      if (got !== entry[2]) throw new Error(`DE440 shard ${k}: SHA-256 ${got} does not match the manifest`);
      shards.set(k, buf);
      while (shards.size > maxShards) shards.delete(shards.keys().next().value);
      return buf;
    })();
    pending.set(k, p);
    try { return await p; } finally { pending.delete(k); }
  }

  const blockOfJd = (jd) => Math.floor((jd - manifest.layout.jdStartTDB) / manifest.layout.blockDays);
  return {
    /** Fetch and verify every shard covering TDB Julian dates [jdFrom, jdTo] (a day of margin each side). */
    async ensure(jdFrom, jdTo = jdFrom) {
      const a = Math.max(0, blockOfJd(jdFrom - 1)), b = Math.min(manifest.layout.blocks - 1, blockOfJd(jdTo + 1));
      const ks = [];
      for (let k = shardOf(a); k <= shardOf(b); k++) ks.push(k);
      await Promise.all(ks.map(load));
    },
    /** The synchronous block source for createEphemeris. */
    source(i) {
      const k = shardOf(i), buf = shards.get(k);
      if (!buf) throw new RangeError(`DE440 block ${i} is not loaded (await ensure() for its date first)`);
      const first = manifest.shards[k][0];
      return new Float64Array(buf, (i - first) * rec, ncoeff);
    },
    loaded: () => [...shards.keys()],
  };
}
