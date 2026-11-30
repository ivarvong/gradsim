"""The bake's download cache and stage cache: every input is fetched once, by its official URL, and recorded.

Downloads (untrusted data) live under bake/inputs/ (not in git). Each cached file has a sidecar `<file>.src.json`
with the URL, byte count, SHA-256, the server's Last-Modified and ETag and the UTC time it was fetched, so a
manifest can cite exactly what was read. TLS is verified (the session's CA bundle via the environment); nothing
from a download is ever executed: it is read as an image, a raster or text.

Stages (bake/pipeline.py) are pure functions of cached inputs: `stage(name, version, key_parts, build)` runs `build`
only when no output exists for the SHA-256 of (name, version, key_parts), where key_parts holds the parameters and
the fingerprints of the inputs. Outputs are files under bake/inputs/stages/ named by that key.
"""
import datetime, hashlib, json, os, shutil, time, urllib.request, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
INPUTS = os.environ.get("BAKE_INPUTS") or os.path.join(HERE, "inputs")
STAGES = os.path.join(INPUTS, "stages")
# Earlier bakes' caches, read-only (the task's sibling worktrees): consulted before the network.
RO_CACHES = [p for p in os.environ.get("BAKE_RO_CACHES", "").split(":") if p]
REFUSED = []          # (host, reason) for every refused or failed host, for the report


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _record(path, url, extra=None):
    info = {"url": url, "bytes": os.path.getsize(path), "sha256": sha256_file(path),
            "fetched": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), **(extra or {})}
    json.dump(info, open(path + ".src.json", "w"), indent=1)
    return info


def source(path):
    """The provenance record of a cached file."""
    side = path + ".src.json"
    if os.path.exists(side):
        return json.load(open(side))
    return {"file": os.path.basename(path), "bytes": os.path.getsize(path), "sha256": sha256_file(path)}


def fetch(url, name, tries=4, timeout=180, quiet=False):
    """The cached copy of `url` under bake/inputs/<name>; downloaded once (to a temporary name, then renamed)."""
    path = os.path.join(INPUTS, name)
    if os.path.exists(path):
        return path
    for ro in RO_CACHES:
        cand = os.path.join(ro, name)
        if os.path.exists(cand):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            shutil.copyfile(cand, path)
            _record(path, url, {"copied_from_cache": cand})
            return path
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".part"
    last = None
    for attempt in range(tries):
        try:
            if not quiet:
                print("fetching", url, flush=True)
            req = urllib.request.Request(url, headers={"User-Agent": "flight-sim-bake/1 (public-data bake)"})
            with urllib.request.urlopen(req, timeout=timeout) as r, open(tmp, "wb") as out:
                shutil.copyfileobj(r, out, 1 << 20)
                extra = {"last_modified": r.headers.get("Last-Modified", ""), "etag": r.headers.get("ETag", "").strip('"'),
                         "content_type": r.headers.get("Content-Type", "")}
            os.replace(tmp, path)
            _record(path, url, extra)
            return path
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (403, 404, 407):
                REFUSED.append((urllib.parse.urlparse(url).hostname, f"HTTP {e.code}"))
                raise
        except Exception as e:          # resets, timeouts: retry with backoff
            last = e
        time.sleep(2 + 4 * attempt)
    REFUSED.append((urllib.parse.urlparse(url).hostname, str(last)[:120]))
    raise RuntimeError(f"could not fetch {url}: {last}")


def stage(name, version, key_parts, build, ext="npz"):
    """Run `build(path)` to make the stage's output at `path`, unless the output for this key exists. Returns
    (path, key). The key is the SHA-256 of the stage's name, code version and key_parts (parameters and the
    fingerprints of its inputs), so a changed input or parameter makes a new output and an old one is reused."""
    key = hashlib.sha256(json.dumps([name, version, key_parts], sort_keys=True, default=str).encode()).hexdigest()
    os.makedirs(STAGES, exist_ok=True)
    path = os.path.join(STAGES, f"{name}-{key[:16]}.{ext}")
    if not os.path.exists(path):
        t0 = time.time()
        tmp = path + ".part." + ext
        build(tmp)
        os.replace(tmp, path)
        print(f"stage {name} built in {time.time() - t0:.1f} s -> {os.path.basename(path)}", flush=True)
    return path, key


import urllib.parse  # noqa: E402  (used above in error records)
