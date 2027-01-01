"""The pre-deploy smoke: every mode of the page loads in a browser, reports ready, logs no error and draws a frame
that is not black. Minutes, not the tens of minutes of ./check.sh --browser, which it does not replace.

  python3 -I ship_smoke.py                      web/ of this checkout, served locally
  python3 -I ship_smoke.py .cloudflare/output/v1/workers/default/assets     the hashed build (node scripts/build.mjs)
  python3 -I ship_smoke.py https://gradsim.com  a deployed site
  python3 -I ship_smoke.py https://gradsim.com --override <version id>      a version uploaded at 0 %

The installed Chrome on this machine's GPU draws it (gate_renderer.py). A browser without WebGPU is one of the scenes: it
must be told what it needs, in words, and not be left with a blank page. --shots DIR keeps a screenshot per scene (default
out/ship-smoke). Exit status 0 only if every scene passed. Needs Playwright, numpy and Pillow."""
import argparse, asyncio, io, os, socket, subprocess, sys, time
import numpy as np
from PIL import Image
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R

ROOT = os.path.dirname(os.path.abspath(__file__))
NOON = "t=2026-06-21T16:00:00Z"   # midday in New York, so a dark frame is a fault and not the hour the smoke ran at
# name, query, ready when (a JavaScript expression), draws on #scene.
SCENES = [
    ("the bare address: the Cessna under the Flight sheet", "", "window.sim && sim.core && sim.sr71() === null && document.getElementById('menu').classList.contains('open') && document.getElementById('fly').offsetParent !== null", False),
    ("flight, Cessna 172", "?mode=flight&" + NOON, "window.sim && sim.core && sim.sr71() === null && performance.getEntriesByName('sim:frame1').length > 0 && sim.core.get('tick') > 0", True),
    ("flight, SR-71", "?mode=flight&vehicle=sr71&" + NOON, "window.sim && sim.core && sim.sr71() !== null && performance.getEntriesByName('sim:frame1').length > 0 && sim.core.get('tick') > 0", True),
    ("flight, SR-71 at Beale", "?mode=flight&vehicle=sr71&place=kbab&" + NOON, "window.sim && sim.core && sim.sr71() !== null && performance.getEntriesByName('sim:frame1').length > 0 && sim.core.get('tick') > 0", True),
    ("sky, New York", "?mode=observe&place=nyc&" + NOON, "window.sim && sim.observer === true && sim.sky().sun.altitude > 0 && sim.unsettled().indexOf('skyline') < 0", True),
    ("a sky link to nowhere of ours", "?mode=observe&place=conus&" + NOON, "!!document.querySelector('#unsupported a[href=\"?mode=flight\"]')", False),
    ("orbit", "?mode=orbit", "window.sim && sim.orbit === true && !!sim.state()", True),
    ("what the site says it sends", "privacy.html", "document.querySelectorAll('dl [data-f]').length >= 6 && /^Usage data o/.test(document.getElementById('switch').textContent)", False),
    ("a link that cannot be opened", "?mode=bogus", "window.sim && sim.refused === true && sim.error === 'bad-mode'", False),
]
# The same page at an iPhone's size, with its smaller sizes of everything (web/lab/hero/fit.js).
PHONE = {"viewport": {"width": 440, "height": 796}, "device_scale_factor": 3, "is_mobile": True, "has_touch": True,
         "user_agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1"}
ON_A_PHONE = [("a phone: " + name, *rest) for name, *rest in SCENES[:3]]
# A browser with no WebGPU, and one whose adapter is refused (web/webgpu.js): the page says which browser has it.
WITHOUT = [
    ("a browser without WebGPU", "Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined })"),
    ("a browser whose GPU is refused", "GPU.prototype.requestAdapter = async () => null"),
]
TOLD = "document.querySelectorAll('#unsupported dt').length >= 3"
# The scene canvas, read in the frame it was drawn in (the drawing buffer is not preserved): a requestAnimationFrame
# callback registered between frames runs after the page's own, which registered during the previous frame.
SAMPLE = """() => new Promise((done) => requestAnimationFrame(() => {
  const s = document.getElementById("scene"), c = document.createElement("canvas");
  c.width = 96; c.height = 60;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(s, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height).data, seen = new Set();
  let lit = 0;
  for (let i = 0; i < d.length; i += 4) { if (Math.max(d[i], d[i + 1], d[i + 2]) > 24) lit++; seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4); }
  // The canvas's context: asking for the kind it has returns it; asking for another kind returns null.
  done({ lit: lit / (d.length / 4), colours: seen.size, w: s.width, h: s.height, webgpu: !!s.getContext("webgpu") });
}))"""

# The example flight display, put up as a visitor does: it stands in its place, in the program's own shape, with something on it.
DISPLAY = """async () => {
  const own = () => sim.programs.host.programs.find((p) => p.name === "display");
  document.getElementById("example-display").click();
  for (let i = 0; i < 300 && !(own()?.picture && document.querySelector("#pictures canvas")?.width); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1500));
  const c = document.querySelector("#pictures canvas"), p = own()?.picture;
  if (!c || !p) return null;
  const r = c.getBoundingClientRect(), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, seen = new Set();
  for (let i = 0; i < d.length; i += 4) seen.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4);
  return { own: p.width / p.height, page: r.width / r.height, drawn: c.width / c.height, x: r.x, y: r.y, w: r.width, h: r.height, share: r.height / innerHeight, colours: seen.size };
}"""
async def display(page, faults, path):
    got = await page.evaluate(DISPLAY)
    if not got: faults.append("the flight display put up no picture"); return "no flight display"
    said = f"flight display {got['w']:.0f}x{got['h']:.0f} at {got['x']:.0f},{got['y']:.0f}, shape {got['page']:.3f} on the page, {got['drawn']:.3f} drawn, {got['own']:.3f} its own, {got['colours']} colours"
    if abs(got["page"] / got["own"] - 1) > 0.02 or abs(got["drawn"] / got["own"] - 1) > 0.02: faults.append("the flight display is out of shape: " + said)
    if got["share"] > 0.61 or got["y"] < 20 or got["colours"] < 8: faults.append("the flight display is not in its place, or empty: " + said)
    if path: R.save_png(await page.screenshot(), path)
    return said

def serve(directory):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", directory],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return server, port
        except OSError:
            time.sleep(0.1)
    server.terminate()
    raise RuntimeError("web server did not start")

def lit_fraction(png):
    grey = np.asarray(Image.open(io.BytesIO(png)).convert("L"))
    return float((grey > 24).mean()), int(len(np.unique(grey >> 3)))

async def scene(context, base, shots, name, query, ready, draws, timeout, gone=None):
    page = await context.new_page()
    if gone: await page.add_init_script(gone)   # what a browser without WebGPU lacks
    faults = []
    page.on("console", lambda m: faults.append(f"console.error: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: faults.append(f"uncaught: {e}"))
    page.on("response", lambda r: faults.append(f"HTTP {r.status} {r.url}") if r.status >= 400 else None)
    page.on("requestfailed", lambda r: None if r.url.endswith("/t") or r.failure == "net::ERR_ABORTED" else faults.append(f"request failed: {r.url} {r.failure}"))
    # A page that loses the graphics chip starts itself again (web/lab/hero/gpu.js): say so, or the second start hides why.
    starts = []
    page.on("framenavigated", lambda f: starts.append(time.monotonic()) if f == page.main_frame else None)
    started = time.monotonic()
    notes = ""
    try:
        await page.goto(base + "/" + query, wait_until="commit", timeout=timeout)
        await page.wait_for_function(ready, timeout=timeout, polling=100)
        took = time.monotonic() - started
        if query.startswith("?mode=flight") and not gone: await R.require(page)
        if draws:
            best = {"lit": 0, "colours": 0}
            for _ in range(20):   # a few frames: the first ones can be the clear colour while tiles arrive
                got = await page.evaluate(SAMPLE)
                if not got["webgpu"]: faults.append("#scene is not drawn with WebGPU"); break
                if got["lit"] >= best["lit"]: best = got
                if best["lit"] >= 0.02 and best["colours"] >= 8: break
                await page.wait_for_timeout(250)
            notes = f"scene {best.get('w')}x{best.get('h')}, {best['lit'] * 100:.0f} % lit, {best['colours']} colours"
            if best["lit"] < 0.02 or best["colours"] < 8: faults.append(f"the scene canvas is black or flat ({notes})")
        await page.wait_for_timeout(500)   # an error thrown by the first frames after ready still counts
        png = await page.screenshot()
        if shots:
            R.save_png(png, os.path.join(shots, name.replace(",", "").replace(":", "").replace(" ", "-") + ".png"))
        lit, levels = lit_fraction(png)
        notes += ("; " if notes else "") + f"page {lit * 100:.0f} % lit"
        if lit < (0.02 if draws else 0.003) or levels < 4: faults.append(f"the page is black or flat ({lit * 100:.1f} % lit, {levels} grey levels)")
        if "flight, Cessna" in name: notes += "; " + await display(page, faults, os.path.join(shots, name.replace(",", "").replace(":", "").replace(" ", "-") + "-display.png") if shots else None)
        if await page.evaluate("!!document.getElementById('msg') && getComputedStyle(document.getElementById('msg')).display !== 'none' && /Could not start/.test(document.getElementById('msg').textContent)"):
            faults.append("the page says: " + await page.evaluate("document.getElementById('msg').textContent"))
    except Exception as err:
        took = time.monotonic() - started
        faults.append(f"{type(err).__name__}: {str(err).splitlines()[0]}")
        # How far it got: a page that is slow here and a page that stopped look the same from outside.
        if len(starts) > 1: faults.append("it started itself again after " + ", ".join(f"{b - a:.0f} s" for a, b in zip(starts, starts[1:])))
        try: faults.append("it got to: " + await page.evaluate("performance.getEntriesByType('mark').map((m) => m.name.replace('sim:', '') + ' ' + (m.startTime / 1000).toFixed(1)).slice(-12).join(', ') + '; it says: ' + document.body.innerText.replace(/\\s+/g, ' ').slice(0, 200)"))
        except Exception: pass
        if shots:
            try: await page.screenshot(path=os.path.join(shots, name.replace(",", "").replace(":", "").replace(" ", "-") + "-failed.png"), timeout=20000)
            except Exception: pass
    await page.close()
    lost = bool(faults) and len(starts) > 1
    print(f"{'ok  ' if not faults else 'FAIL'} {name}: ready in {took:.1f} s; {notes}  /{query}")
    for f in dict.fromkeys(faults): print("     " + f)
    return "lost" if lost else not faults

async def warm(context, base):
    """A browser that has just started can answer that there is no graphics adapter, and have one a moment later (GitHub's
    Mac, Dec 31, 2026). The first scene must not pay for that, so ask until there is one; the scenes say so if there never is."""
    page, started, got = await context.new_page(), time.monotonic(), None
    await page.goto(base + "/privacy.html")
    while not got and time.monotonic() - started < 90:
        got = await page.evaluate("navigator.gpu?.requestAdapter().then((a) => a && [a.info.vendor, a.info.architecture, a.info.description].filter(Boolean).join(' '), () => null)")
        if not got: await page.wait_for_timeout(1000)
    await page.close()
    print(f"graphics: {got or 'no adapter'}, after {time.monotonic() - started:.1f} s")

async def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("target", nargs="?", default=os.path.join(ROOT, "web"), help="a directory to serve or an http(s) origin")
    ap.add_argument("--override", help="Worker version id to pin with Cloudflare-Workers-Version-Overrides (a deployed target)")
    ap.add_argument("--worker", default="gradsim", help="Worker name for --override")
    ap.add_argument("--shots", default=R.out("ship-smoke"), help="directory for screenshots ('' for none)")
    ap.add_argument("--only", help="only the scenes whose name holds this")
    ap.add_argument("--small-chip", action="store_true", help="leave out the Cessna at a computer's size (docs/cd.md), and say so")
    ap.add_argument("--timeout", type=float, default=120, help="seconds allowed for each scene to report ready")
    args = ap.parse_args()
    server = None
    if args.target.startswith(("http://", "https://")):
        base = args.target.rstrip("/")
    else:
        if not os.path.isfile(os.path.join(args.target, "index.html")): sys.exit(f"{args.target}: no index.html")
        server, port = serve(os.path.abspath(args.target))
        base = f"http://127.0.0.1:{port}"
    if args.shots: os.makedirs(args.shots, exist_ok=True)
    started = time.monotonic()
    try:
        async with async_playwright() as p:
            browser = await R.launch(p)
            context = await browser.new_context(viewport={"width": 1280, "height": 800})
            phone = await browser.new_context(**PHONE)
            if args.override:   # on the site's own requests only: sent to another origin the header fails its CORS preflight
                pin = {"cloudflare-workers-version-overrides": f'{args.worker}="{args.override}"'}
                async def pinned(route): await route.continue_(headers={**route.request.headers, **pin})
                for c in (context, phone): await c.route(base + "/**", pinned)
            print(f"ship smoke: {args.target}{' pinned to ' + args.override if args.override else ''} (Chrome {browser.version}, this machine's GPU)")
            if args.small_chip: print("LEFT OUT on this chip: the Cessna at a computer's size")
            await warm(context, base)
            passed = []
            for name, query, ready, draws in [s for s in SCENES if (args.only or '') in s[0] and not (args.small_chip and 'Cessna' in s[0])]: passed.append(await scene(context, base, args.shots, name, query, ready, draws, args.timeout * 1000))
            for name, query, ready, draws in [s for s in ON_A_PHONE if (args.only or '') in s[0]]:
                got = await scene(phone, base, args.shots, name, query, ready, draws, args.timeout * 1000)
                # GitHub's Mac now and then loses its chip while the Cessna loads for the first time (docs/cd.md). Only that, and
                # only there, gets two more tries: a page that always loses it still fails, and any other fault fails at once.
                for again in range(2):
                    if not (args.small_chip and got == "lost"): break
                    print(f"     the chip was lost: try {again + 2} of 3"); await warm(context, base)
                    got = await scene(phone, base, args.shots, name, query, ready, draws, args.timeout * 1000)
                passed.append(got)
            for name, gone in [w for w in WITHOUT if (args.only or '') in w[0]]: passed.append(await scene(context, base, args.shots, name, "?mode=flight&" + NOON, TOLD, False, args.timeout * 1000, gone))
            await browser.close()
    finally:
        if server: server.terminate()
    passed = [p is True for p in passed]
    print(f"{sum(passed)} of {len(passed)} scenes passed in {time.monotonic() - started:.0f} s")
    if not all(passed): sys.exit(1)
    print("SHIP SMOKE PASSED")
    R.finish()

asyncio.run(main())
