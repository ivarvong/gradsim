"""The whole of JPL DE440 (1550-2650) as small immutable static files, for web/almanac/stream.js.

Input: JPL's linux_p1550p2650.440 (https://ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/linux_p1550p2650.440,
102,272,352 bytes, SHA-256 29915576...ad062; NASA JPL, public domain). Downloaded to bake/inputs/de440/ when not
given, and refused unless its length and SHA-256 are exactly those.

Output:
  <out>/de440/<shard>.bin   SHARD blocks each (the last shard is shorter): the JPL records byte for byte, named
                            b<first block, 5 digits>-n<count>-<sha256 of the bytes, 12 hex>.bin, so every name is
                            immutable and can be cached forever. Not in git: hosted (see docs/almanac.md).
  web/world/de440/manifest.json   committed: the source, the layout, and for each shard its first block, count,
                            byte length and full SHA-256. The page checks every shard it fetches against it.
                            base is /blobs/de440/ (the Worker's blob store). The trailing slash is required.
  test/fixtures/almanac/de440-sample/   committed: single blocks the tests need outside the page's baked window, each with its
                            SHA-256 and the shard it came from (sample/index.json). Chosen by bake/almanac/sample.json.

Run: python3 -I bake/de440_stream.py [--full PATH] [--out DIR] [--shard 16]"""
import argparse, hashlib, json, math, os, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
URL = "https://ssd.jpl.nasa.gov/ftp/eph/planets/Linux/de440/linux_p1550p2650.440"
SIZE = 102272352
SHA = "29915576d0a6555766b99485ac3056ee415e86df4fce282611c31afb329ad062"
REC = 1018 * 8
HEADER = 2
NBLOCKS = 12556
JD_START = 2287184.5
BLOCK_DAYS = 32


def sha256(b):
    return hashlib.sha256(b).hexdigest()


def full_file(path):
    if path is None:
        d = os.path.join(HERE, "inputs", "de440")
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, "linux_p1550p2650.440")
        if not os.path.exists(path):
            print("fetching", URL)
            with urllib.request.urlopen(URL, timeout=600) as r, open(path + ".part", "wb") as f:
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    f.write(chunk)
            os.replace(path + ".part", path)
    data = open(path, "rb").read()
    if len(data) != SIZE or sha256(data) != SHA:
        raise SystemExit(f"{path}: not JPL's DE440 file (length {len(data)}, sha256 {sha256(data)})")
    return data


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", default=os.environ.get("DE440_FULL"))
    ap.add_argument("--out", default=os.path.join(ROOT, "out", "de440-stream"))
    ap.add_argument("--shard", type=int, default=16)
    a = ap.parse_args()
    data = full_file(a.full)
    import struct
    shards = []
    os.makedirs(os.path.join(a.out, "de440"), exist_ok=True)
    for first in range(0, NBLOCKS, a.shard):
        n = min(a.shard, NBLOCKS - first)
        lo = (HEADER + first) * REC
        body = data[lo:lo + n * REC]
        for k in range(n):
            t0, t1 = struct.unpack_from("<dd", body, k * REC)
            want = JD_START + (first + k) * BLOCK_DAYS
            if t0 != want or t1 != want + BLOCK_DAYS:
                raise SystemExit(f"block {first + k} covers {t0}..{t1}, expected {want}")
        h = sha256(body)
        name = f"b{first:05d}-n{n}-{h[:12]}.bin"
        path = os.path.join(a.out, "de440", name)
        if not os.path.exists(path):
            open(path, "wb").write(body)
        shards.append({"file": name, "first": first, "count": n, "bytes": len(body), "sha256": h})
    total = sum(s["bytes"] for s in shards)
    header = data[:HEADER * REC]
    hname = f"header-{sha256(header)[:12]}.bin"
    open(os.path.join(a.out, "de440", hname), "wb").write(header)
    manifest = {
        "format": "gradsim-de440-stream/1",
        "source": {"url": URL, "bytes": SIZE, "sha256": SHA, "terms": "NASA JPL, public domain"},
        "layout": {"recordBytes": REC, "headerRecords": HEADER, "blocks": NBLOCKS, "jdStartTDB": JD_START,
                   "blockDays": BLOCK_DAYS, "blocksPerShard": a.shard},
        "header": {"file": hname, "bytes": len(header), "sha256": sha256(header)},
        # Root-relative, trailing slash so shard URLs stay under the directory (web/almanac/stream.js shardURL).
        # GET /blobs/de440/<file> is the Worker's immutable blob store (worker/blobs.js). The page does not fetch
        # until something calls the stream; the baked window remains web/world/de440-b5412-*.bin.
        "base": "/blobs/de440/",
        "totalBytes": total,
        "shards": [[s["first"], s["count"], s["sha256"]] for s in shards],
    }
    mpath = os.path.join(ROOT, "web", "world", "de440", "manifest.json")
    os.makedirs(os.path.dirname(mpath), exist_ok=True)
    with open(mpath, "w") as f:
        json.dump(manifest, f, separators=(",", ":"))
        f.write("\n")
    # The committed sample: every block the tests need, from bake/almanac/sample.json (TDB Julian dates, each with
    # a neighbouring block when the date is in the nearer half of the block, so light-time and searches stay inside it).
    want = json.load(open(os.path.join(HERE, "almanac", "sample.json")))
    sdir = os.path.join(ROOT, "test", "fixtures", "almanac", "de440-sample")
    os.makedirs(sdir, exist_ok=True)
    for f in os.listdir(sdir):
        if f.endswith(".bin"):
            os.remove(os.path.join(sdir, f))
    idx = set()
    for item in want["jd"]:
        jd = item[0] if isinstance(item, list) else item
        b = math.floor((jd - JD_START) / BLOCK_DAYS)
        frac = (jd - JD_START) / BLOCK_DAYS - b
        for k in (b - 1, b, b + 1):
            # The neighbour on the nearer side (the span rows reach about two weeks; searches a day either way).
            if k == b - 1 and frac * BLOCK_DAYS > 16 or k == b + 1 and (1 - frac) * BLOCK_DAYS > 16:
                continue
            if 0 <= k < NBLOCKS:
                idx.add(k)
    blocks = []
    for k in sorted(idx):
        lo = (HEADER + k) * REC
        body = data[lo:lo + REC]
        name = f"b{k:05d}.bin"
        open(os.path.join(sdir, name), "wb").write(body)
        shard = shards[k // a.shard]
        blocks.append({"index": k, "file": name, "sha256": sha256(body), "shard": shard["file"], "offset": (k - shard["first"]) * REC})
    with open(os.path.join(sdir, "index.json"), "w") as f:
        json.dump({"source": URL, "sha256": SHA, "blocks": blocks}, f, indent=0)
        f.write("\n")
    print(f"de440 stream: {len(shards)} shards of {a.shard} blocks ({a.shard * REC} bytes; last {shards[-1]['bytes']}), "
          f"{total} bytes in all, manifest {os.path.getsize(mpath)} bytes; sample {len(blocks)} blocks ({len(blocks) * REC} bytes)")


main()
