#!/usr/bin/env node
// pack.mjs: the LOD tiers below the top one, prebuilt (the client then builds only the top tier, 2 to 6 s, instead of
// every tier: +2.4 s on a desktop, far more on a phone).
//
//   node pack.mjs [--chain desktop|phone] [--out ../data/c172-lods-desktop.bin]
//
// The file: u32 json length, json { fingerprint (geom/pack.js, of the top tier this chain goes with), chain, tiers:
// [{ detail, interior, parts: [{ name, group, transparent, shadow, verts, indices, u16 }] }] }, then per part in order
// its packed vertices (geom/pack.js, 32 B each) and its indices (u16 when it has under 65536 vertices, else u32), each
// padded to 4 bytes. Not committed (data/*.bin is ignored): made at deploy, served compressed.
globalThis.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "../c172/build.js";
import { packVertices, fingerprint } from "../geom/pack.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const chain = arg("chain", "desktop");
const TOP = chain === "phone" ? { detail: 0.1, interior: "shell" } : { detail: 1, interior: "full" };
const LODS = chain === "phone" ? [{ detail: 0.03, interior: "none" }] : [{ detail: 0.25, interior: "shell" }, { detail: 0.03, interior: "none" }];
const out = arg("out", path.join(HERE, `../data/c172-lods-${chain}.bin`));

const top = build(TOP);
const head = { fingerprint: fingerprint(top.parts), chain, tiers: [] }, blobs = [];
const pad4 = (u8) => (u8.byteLength % 4 ? new Uint8Array([...u8, ...new Uint8Array(4 - (u8.byteLength % 4))]) : u8);
for (const t of LODS) {
  const m = build(t), tier = { ...t, parts: [] };
  for (const p of m.parts) {
    const n = p.positions.length / 3, u16 = n < 65536;
    tier.parts.push({ name: p.name, group: p.group, transparent: !!p.transparent, shadow: p.shadow, anim: p.anim ?? null, bounds: p.bounds, verts: n, indices: p.indices.length, u16 });
    blobs.push(new Uint8Array(packVertices(p.positions, p.normals, p.uvs, p.ids)));
    blobs.push(pad4(new Uint8Array((u16 ? Uint16Array.from(p.indices) : Uint32Array.from(p.indices)).buffer)));
  }
  head.tiers.push(tier);
}
const json = new TextEncoder().encode(JSON.stringify(head)), jl = new Uint8Array(new Uint32Array([json.byteLength]).buffer);
const all = [jl, pad4(json), ...blobs];
writeFileSync(out, Buffer.concat(all.map((b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength))));
console.log(out, (all.reduce((n, b) => n + b.byteLength, 0) / 1e6).toFixed(2), "MB", head.tiers.map((t) => t.parts.length + " parts").join(", "), "fingerprint", head.fingerprint);
