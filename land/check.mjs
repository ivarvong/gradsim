// Is the land all there, and is every file what its name says? The names come from the index and the list in web/world/country/ (files.js COUNTRY):
// a square's ground by the fingerprint of its unpacked tile, its cover, colour and roads by their SHA-256.
//   node land/check.mjs <directory>
//   node land/check.mjs https://gradsim-land.ivar.workers.dev/          from the public address: also that any page may read them, and for how long they keep
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { gunzip, landAt, NOT_MADE, parseCountry, tileFile, unpackTile } from "../web/country.js";
import { COUNTRY } from "../web/files.js";

const WEB = new URL("../web/", import.meta.url), FAR = "far/";
/** Every file that is not with the site, by its name. */
export function wanted(country = COUNTRY) {
  const index = parseCountry(new Uint8Array(readFileSync(new URL(country.base + country.index, WEB))).buffer), picture = JSON.parse(readFileSync(new URL(country.base + country.picture, WEB), "utf8")), of = { ...country, far: FAR }, out = [];
  for (const [key, f] of index.cells) {
    if (f === NOT_MADE) continue;
    const files = [tileFile(...key.split(","), f), picture.cells[key], picture.cover[key], picture.roads[key]];
    if (!files[1] || !files[2]) throw new Error(`the square ${key} has ground and no picture or no cover`);
    for (const file of files) if (file && landAt(of, file).startsWith(FAR)) out.push(file);
  }
  return out;
}
/** The tile's own fingerprint (FNV-1a, 64 bits) from its bytes, in hex. */
export function fnv(b) {
  let lo = 0x84222325, hi = 0xcbf29ce4;
  for (let i = 0; i < b.length; i++) {
    lo = (lo ^ b[i]) >>> 0;
    const a = lo & 0xffff, c = lo >>> 16, x = a * 0x1b3, y = c * 0x1b3 + (x >>> 16);      // times 2^40 + 0x1b3
    hi = (Math.imul(hi, 0x1b3) + Math.floor(y / 65536) + (lo << 8)) >>> 0; lo = ((y & 0xffff) << 16 | x & 0xffff) >>> 0;
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}
/** What is wrong with a file, or null. */
export async function wrong(name, b) {
  const said = /-([0-9a-f]+)\./.exec(name)[1];
  if (!name.endsWith(".land.gz")) return createHash("sha256").update(b).digest("hex").startsWith(said) ? null : "not the bytes it is named by";
  const raw = unpackTile(await gunzip(b));
  return fnv(raw.subarray(0, raw.length - 8)) === said ? null : "not the ground it is named by";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const from = process.argv[2], online = /^https:/.test(from), names = wanted(), faults = [], kept = {}, there = online ? [] : readdirSync(from); let bytes = 0, k = 0;
  const get = async (name) => {
    if (!online) {
      if (there.includes(name)) return new Uint8Array(readFileSync(`${from}/${name}`));
      const [square] = /^-?\d+_-?\d+-/.exec(name), end = name.slice(name.indexOf(".")), other = there.find((f) => f.startsWith(square) && f.endsWith(end)); if (!other) throw new Error("not there");
      const b = new Uint8Array(readFileSync(`${from}/${other}`)), sum = (x) => createHash("sha256").update(x).digest("hex").slice(0, 12);
      throw new Error(`not there, but ${other}, ${b.length} bytes, unpacked ${end.endsWith(".gz") ? sum(await gunzip(b)) : sum(b)}`);
    }
    for (let tries = 0; ; tries++) try {
      const r = await fetch(new URL(name, from), { headers: { origin: "https://gradsim.com" } }), h = (n) => r.headers.get(n);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const b = new Uint8Array(await r.arrayBuffer());
      if (h("access-control-allow-origin") !== "*") faults.push(name + ": another page may not read it");
      if (!/max-age=31536000, immutable/.test(h("cache-control") ?? "")) faults.push(name + ": kept for " + h("cache-control"));
      kept[h("cf-cache-status")] = (kept[h("cf-cache-status")] ?? 0) + 1;
      return b;
    } catch (e) { if (tries === 3) throw e; await new Promise((ok) => setTimeout(ok, 1000 << tries)); }
  };
  await get(names[0]).catch((e) => { console.log(`${from} does not have the land: ${e.message}`); process.exit(1); });
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (k < names.length) { const name = names[k++]; try { const b = await get(name), no = await wrong(name, b); bytes += b.length; if (no) faults.push(`${name}: ${no}`); } catch (e) { faults.push(`${name}: ${e.message}`); } }
  }));
  if (!online) { const all = new Set([...names, "_headers"]); for (const f of readdirSync(from)) if (!all.has(f)) faults.push(f + ": nobody asks for it"); }
  for (const f of faults.slice(0, 200)) console.log(f);
  console.log(`${names.length} files wanted, ${bytes.toLocaleString("en-US")} bytes read from ${from}, ${faults.length} faults${online ? "; cache " + JSON.stringify(kept) : ""}`);
  process.exit(faults.length ? 1 : 0);
}
