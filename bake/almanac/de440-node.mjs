// Node-side DE440 block sources for the almanac's bake scripts and tests (not shipped to the page).
//   fullFileSource(path): every block, read from JPL's linux_p1550p2650.440 (102 MB; not in git: bake/de440_stream.py
//     downloads and checks it, or set DE440_FULL to a copy).
//   repoSource(): the blocks the repository carries: the page's baked window (web/world/de440-b5412-n44-*.bin) and
//     the committed sample of the streamed span (test/fixtures/almanac/de440-sample/), each checked against its SHA-256.
//   bestSource(): the full file when DE440_FULL names one, else repoSource().
import { openSync, readSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { DE440 } from "../../web/almanac/ephemeris.js";

const ROOT = new URL("../../", import.meta.url);

export function fullFileSource(path) {
  const fd = openSync(path, "r"), cache = new Map();
  return (i) => {
    let b = cache.get(i);
    if (!b) {
      if (!(i >= 0 && i < DE440.nBlocks)) throw new RangeError(`DE440 block ${i} is outside the file`);
      const buf = Buffer.alloc(DE440.recBytes);
      readSync(fd, buf, 0, DE440.recBytes, (DE440.headerBlocks + i) * DE440.recBytes);
      b = new Float64Array(buf.buffer, buf.byteOffset, DE440.ncoeff).slice();
      cache.set(i, b);
    }
    return b;
  };
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** Blocks carried by the repository, keyed by index. Throws a RangeError naming the block when one is missing. */
export function repoBlocks() {
  const blocks = new Map();
  const world = JSON.parse(readFileSync(new URL("web/world/world.json", ROOT), "utf8"));
  const e = world.ephemeris;
  const bytes = readFileSync(new URL("web/world/" + e.file.replace(/^\.\.\//, ""), ROOT));
  for (let k = 0; k < e.blocks; k++) blocks.set(e.first_block + k, bytes.subarray(k * DE440.recBytes, (k + 1) * DE440.recBytes));
  const sampleIndex = new URL("test/fixtures/almanac/de440-sample/index.json", ROOT);
  if (existsSync(sampleIndex)) {
    const idx = JSON.parse(readFileSync(sampleIndex, "utf8"));
    for (const s of idx.blocks) {
      const b = readFileSync(new URL("test/fixtures/almanac/de440-sample/" + s.file, ROOT));
      if (sha(b) !== s.sha256) throw new Error(`sample block ${s.index} does not match its SHA-256`);
      blocks.set(s.index, b);
    }
  }
  return blocks;
}

export function repoSource() {
  const blocks = repoBlocks();
  return (i) => {
    const b = blocks.get(i);
    if (!b) throw new RangeError(`DE440 block ${i} is not in the repository (baked window or sample); set DE440_FULL`);
    return b;
  };
}

export function bestSource() {
  const p = process.env.DE440_FULL;
  if (p && existsSync(p)) return { kind: "full", source: fullFileSource(p) };
  return { kind: "repo", source: repoSource() };
}

export { readdirSync };
