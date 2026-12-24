"""The browser every gate drives (browser_check.py, cockpit_check.py, cabin_check.py, dial_check.py,
sr71_browser_check.py, ship_smoke.py and budget_check.py): the installed Chrome on this machine's GPU, which draws the
page with WebGPU as a visitor's does. There is no other renderer and no software fallback: a machine without a WebGPU
adapter cannot run these gates, and the page says so in words (web/webgpu.js), which fails them.

Where the renderer cannot yet be asked what a check reads, the gate says so on a line beginning "NOT YET SUPPORTED" and
the run ends with exit status 3 instead of 0 (1 is a failure). Nothing is skipped silently. Outputs go to out/.

Headless Chrome with WebGPU on macOS (Metal), checked on Chrome 159 / Apple M3 Max: the flags in HERO_ARGS. Without
--enable-unsafe-webgpu, navigator.gpu exists in headless mode but requestAdapter() returns null."""
import os, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
from browser_hardware import HERO_ARGS
NOT_YET = []
EXIT_NOT_YET = 3
OUT = os.path.join(ROOT, "out")
os.makedirs(OUT, exist_ok=True)


def out(name):
    """A file in the gates' output directory."""
    return os.path.join(OUT, name)


def save_png(png, path):
    """Keep a frame (PNG bytes or a PNG data URL) as a JPEG beside `path` (.jpg, quality 85: tens of KB, not MB; the
    disk is shared). Returns the path written."""
    import base64, io
    from PIL import Image
    if isinstance(png, str): png = base64.b64decode(png.split(",", 1)[1])
    jpg = os.path.splitext(path)[0] + ".jpg"
    Image.open(io.BytesIO(png)).convert("RGB").save(jpg, quality=85)
    return jpg


def shot(path, **kw):
    """page.screenshot() arguments for `path`: a JPEG (.jpg, quality 85)."""
    return {"path": os.path.splitext(path)[0] + ".jpg", "type": "jpeg", "quality": 85, **kw}


async def launch(p, extra=()):
    """The browser (a Playwright-managed temporary profile, removed when it closes)."""
    return await p.chromium.launch(channel="chrome", headless=True, args=[*HERO_ARGS, *extra])


async def require(page):
    """The page draws: WebGPU started, and the page did not turn the visitor away."""
    away = await page.evaluate("document.getElementById('unsupported')?.innerText ?? null")
    assert away is None, f"the page turned this browser away: {away}"
    got = await page.evaluate("window.sim?.renderer?.() ?? null")
    assert got == "hero", f"the page draws with {got}, not WebGPU"


def not_yet(what):
    """A check that cannot run yet: said, counted, and the exit status says it (3)."""
    NOT_YET.append(what)
    print(f"NOT YET SUPPORTED: {what}", flush=True)


def finish():
    """End of a gate's run: exit 3 when anything was not yet supported (everything else having passed), else return."""
    name = os.path.basename(sys.argv[0])
    if NOT_YET:
        print(f"{name}: everything that ran passed; {len(NOT_YET)} check(s) not yet supported:")
        for w in NOT_YET: print("  - " + w)
        sys.stdout.flush(); os._exit(EXIT_NOT_YET)
    print(f"{name}: PASSED")
