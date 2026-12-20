"""The renderer a browser gate drives: `--renderer webgl|hero|both` on browser_check.py, cockpit_check.py,
sr71_browser_check.py, observer_check.py, ship_smoke.py and budget_check.py (or GRADSIM_RENDERER in the environment).

  webgl  (default) the fallback flight page: web/render.js, WebGL 2, in Playwright's Chromium on SwiftShader (as before).
  hero   the same page with ?r=2: the WebGPU renderer of web/lab/hero/, in the installed Chrome on this machine's GPU
         (WebGPU needs a real adapter; SwiftShader's WebGPU is not offered on macOS). The page falls back to WebGL when
         WebGPU does not start: the gate checks sim.renderer() and fails if it did.
  both   the gate run twice, webgl then hero, each in its own process; the exit status is the worse of the two.

The gates' assertions are the same under both. Where the hero renderer does not yet have what a check reads (the
SR-71's airframe, observer mode, quality tiers, WebGL-only facts such as MSAA), the gate says so on a line beginning
"NOT YET SUPPORTED" and the run ends with exit status 3 instead of 0 (1 is a failure, as before). Nothing is skipped
silently. Outputs of a hero run go to out/hero/ (simlogs, frames), so they do not overwrite the WebGL run's.

Headless Chrome with WebGPU on macOS (Metal), checked on Chrome 159 / Apple M3 Max: the flags in HERO_ARGS. Without
--enable-unsafe-webgpu, navigator.gpu exists in headless mode but requestAdapter() returns null."""
import os, subprocess, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
WEBGL_ARGS = ["--disable-webgpu", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
HERO_ARGS = ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal", "--enable-unsafe-webgpu", "--enable-features=WebGPU"]
NOT_YET = []
EXIT_NOT_YET = 3


def _take(argv):
    """Remove --renderer X / --renderer=X from argv (so each gate's own arguments parse as before); return X."""
    want = os.environ.get("GRADSIM_RENDERER", "webgl")
    for i, a in enumerate(list(argv)):
        if a == "--renderer" and i + 1 < len(argv):
            want = argv[i + 1]; del argv[i:i + 2]; break
        if a.startswith("--renderer="):
            want = a.split("=", 1)[1]; del argv[i]; break
    if want not in ("webgl", "hero", "both"): sys.exit(f"--renderer must be webgl, hero or both, not {want!r}")
    return want


RENDERER = _take(sys.argv)
if RENDERER == "both":
    # Each renderer in its own process: the gates are written as one run per process (module-level state, asyncio.run).
    codes = []
    for r in ("webgl", "hero"):
        print(f"==== {os.path.basename(sys.argv[0])} --renderer {r}", flush=True)
        code = subprocess.call([sys.executable, "-I", sys.argv[0], *sys.argv[1:], "--renderer", r], env={**os.environ, "GRADSIM_RENDERER": r})
        print(f"==== {os.path.basename(sys.argv[0])} --renderer {r}: exit {code}", flush=True)
        codes.append(code)
    failed = [c for c in codes if c not in (0, EXIT_NOT_YET)]
    sys.exit(failed[0] if failed else EXIT_NOT_YET if EXIT_NOT_YET in codes else 0)
HERO = RENDERER == "hero"
LABEL = "hero (WebGPU, ?r=2)" if HERO else "webgl (WebGL 2)"
OUT = os.path.join(ROOT, "out", "hero") if HERO else os.path.join(ROOT, "out")
os.makedirs(OUT, exist_ok=True)


def out(name):
    """A file in this renderer's output directory (out/ for WebGL, out/hero/ for the hero renderer)."""
    return os.path.join(OUT, name)


def save_png(png, path):
    """Keep a frame (PNG bytes or a PNG data URL) at `path`: as before under WebGL; under hero as JPEG beside it
    (.jpg, quality 85: tens of KB, not MB; the disk is shared). Returns the path written."""
    import base64, io
    if isinstance(png, str): png = base64.b64decode(png.split(",", 1)[1])
    if not HERO:
        open(path, "wb").write(png); return path
    from PIL import Image
    jpg = os.path.splitext(path)[0] + ".jpg"
    Image.open(io.BytesIO(png)).convert("RGB").save(jpg, quality=85)
    return jpg


def shot(path, **kw):
    """page.screenshot() arguments for `path`: as given under WebGL; JPEG (.jpg, quality 85) under hero."""
    if not HERO: return {"path": path, **kw}
    return {"path": os.path.splitext(path)[0] + ".jpg", "type": "jpeg", "quality": 85, **kw}


def url(u):
    """The page address for this renderer: ?r=2 added under hero."""
    if not HERO: return u
    return u + ("&" if "?" in u else "?") + "r=2"


async def launch(p, extra=()):
    """The browser for this renderer (a Playwright-managed temporary profile, removed when it closes)."""
    if HERO: return await p.chromium.launch(channel="chrome", headless=True, args=[*HERO_ARGS, *extra])
    return await p.chromium.launch(args=[*WEBGL_ARGS, *extra])


async def require(page):
    """The page draws with the renderer asked for (the flight page falls back to WebGL when WebGPU fails)."""
    got = await page.evaluate("window.sim && sim.renderer ? sim.renderer() : 'webgl'")
    want = "hero" if HERO else "webgl"
    assert got == want, f"the page draws with {got}, not {want} (WebGPU did not start: see the console's 'r=2' warning)"
    return got


def not_yet(what):
    """A check this renderer cannot run yet: said, counted, and the exit status says it (3)."""
    NOT_YET.append(what)
    print(f"NOT YET SUPPORTED ({RENDERER}): {what}", flush=True)


def _summary():
    if NOT_YET and sys.exc_info()[0] is None:
        print(f"{os.path.basename(sys.argv[0])} [{RENDERER}]: everything that ran passed; {len(NOT_YET)} check(s) not yet supported under this renderer:")
        for w in NOT_YET: print("  - " + w)


def finish():
    """End of a gate's run: exit 3 when anything was not yet supported (everything else having passed), else return."""
    _summary()
    if NOT_YET:
        sys.stdout.flush(); os._exit(EXIT_NOT_YET)
    print(f"{os.path.basename(sys.argv[0])} [{RENDERER}]: PASSED")


print(f"renderer: {LABEL}", flush=True)
