// Upload the DE440 span (bake/de440_stream.py's output directory) into the blob store. Idempotent: a key whose
// HEAD already has the manifest's size and SHA-256 ETag is left alone. Missing keys are PUT with x-content-sha256.
//
//   python3 -I bake/de440_stream.py
//   BLOB_ADMIN_TOKEN=... node scripts/upload-de440.mjs --origin https://gradsim.com
//
// --dir defaults to out/de440-stream. The committed manifest (web/world/de440/manifest.json) is the list of keys.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shardFileName } from "../web/almanac/stream.js";
import { etagMatches } from "../worker/blob-store.js";

export const DE440_SHARDS = 785;

/** Header first, then one object per shard, in manifest order. Keys are de440/<file>, served at /blobs/<key>. */
export function de440Objects(manifest) {
  if (!manifest?.header?.file || !Array.isArray(manifest.shards)) throw new Error("not a DE440 stream manifest");
  if (manifest.shards.length !== DE440_SHARDS) throw new Error(`manifest has ${manifest.shards.length} shards, expected ${DE440_SHARDS}`);
  const record = manifest.layout.recordBytes;
  const header = { key: `de440/${manifest.header.file}`, file: manifest.header.file, bytes: manifest.header.bytes, sha256: manifest.header.sha256 };
  const shards = manifest.shards.map((entry) => {
    const file = shardFileName(entry);
    return { key: `de440/${file}`, file, bytes: entry[1] * record, sha256: entry[2] };
  });
  return [header, ...shards];
}

/** "upload" when the key is absent, "skip" when size and strong ETag match, "conflict" when the stored bytes differ. */
export function decideHead(status, headers, file) {
  if (status === 404) return "upload";
  if (status !== 200) return "error";
  const etagOk = etagMatches(headers.get("etag"), file.sha256);
  const raw = headers.get("content-length");
  // A streamed HEAD can omit Content-Length. Number(null) is 0, which is not the file's size, and must not
  // turn a matching strong ETag into a conflict.
  if (raw == null || raw === "") return etagOk ? "skip" : "conflict";
  if (!/^\d+$/.test(raw)) return "conflict";
  const size = Number(raw);
  if (size === file.bytes && etagOk) return "skip";
  return "conflict";
}

/**
 * @param {{ key: string, file: string, bytes: number, sha256: string }[]} files
 * @param {{ origin: string, token: string, fetch?: typeof fetch, concurrency?: number, read: (file: { file: string }) => Promise<Uint8Array> }} opts
 */
export async function uploadBlobs(files, opts) {
  const token = opts.token;
  if (typeof token !== "string" || token.length === 0) throw new Error("BLOB_ADMIN_TOKEN is not set");
  const concurrency = opts.concurrency ?? 4;
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be a positive integer");
  const doFetch = opts.fetch ?? globalThis.fetch;
  const origin = String(opts.origin).replace(/\/$/, "");
  for (const file of files) {
    const bytes = await opts.read(file);
    const body = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (body.byteLength !== file.bytes) throw new Error(`${file.key}: ${body.byteLength} bytes on disk, manifest says ${file.bytes}`);
    const sha = createHash("sha256").update(body).digest("hex");
    if (sha !== file.sha256) throw new Error(`${file.key}: sha256 ${sha} does not match the manifest`);
    file.body = body;
  }
  let uploaded = 0;
  let skipped = 0;
  const queue = files.slice();
  const failures = [];
  const workers = Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    for (;;) {
      const file = queue.shift();
      if (!file || failures.length) return;
      try {
        const url = `${origin}/blobs/${file.key}`;
        const head = await doFetch(url, { method: "HEAD" });
        const decision = decideHead(head.status, head.headers, file);
        if (decision === "skip") { skipped += 1; continue; }
        if (decision === "conflict") throw new Error(`${file.key} already holds different bytes`);
        if (decision !== "upload") throw new Error(`${file.key}: HEAD ${head.status}`);
        const put = await doFetch(url, {
          method: "PUT",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/octet-stream",
            "content-length": String(file.body.byteLength),
            "x-content-sha256": file.sha256,
          },
          body: file.body,
        });
        if (put.status !== 201 && put.status !== 200) throw new Error(`${file.key}: PUT ${put.status} ${await put.text()}`);
        uploaded += 1;
      } catch (err) {
        failures.push(err);
      }
    }
  });
  await Promise.all(workers);
  if (failures.length) throw failures[0];
  if (uploaded + skipped !== files.length) throw new Error(`uploaded ${uploaded} and skipped ${skipped}, expected ${files.length}`);
  return { uploaded, skipped, total: files.length };
}

function parseArgs(argv) {
  const opts = { dir: resolve(import.meta.dirname, "..", "out", "de440-stream"), origin: "https://gradsim.com", concurrency: 4, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help") opts.help = true;
    else if (arg === "--dir") opts.dir = resolve(argv[++i] ?? "");
    else if (arg === "--origin") opts.origin = argv[++i];
    else if (arg === "--concurrency") opts.concurrency = Number(argv[++i]);
    else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: BLOB_ADMIN_TOKEN=... node scripts/upload-de440.mjs [--dir out/de440-stream] [--origin https://gradsim.com] [--concurrency 4]");
    return;
  }
  const manifest = JSON.parse(await readFile(resolve(import.meta.dirname, "..", "web", "world", "de440", "manifest.json"), "utf8"));
  if (manifest.base !== "/blobs/de440/") throw new Error(`manifest base is ${manifest.base}, expected /blobs/de440/`);
  const files = de440Objects(manifest);
  const read = (file) => readFile(resolve(opts.dir, "de440", file.file));
  const result = await uploadBlobs(files, { origin: opts.origin, token: process.env.BLOB_ADMIN_TOKEN, concurrency: opts.concurrency, read });
  console.log(`de440 blobs: ${result.total} present (${result.uploaded} uploaded, ${result.skipped} already stored)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
