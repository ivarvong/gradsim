"""The pre-deploy smoke: every mode of the page loads in a browser, reports ready, logs no error and draws a frame
that is not black. Minutes, not the tens of minutes of ./check.sh --browser, which it does not replace.

  python3 -I ship_smoke.py                      web/ of this checkout, served locally
  python3 -I ship_smoke.py .cloudflare/output/v1/workers/default/assets     the hashed build (node scripts/build.mjs)
  python3 -I ship_smoke.py https://gradsim.com  a deployed site
  python3 -I ship_smoke.py https://gradsim.com --override <version id>      a version uploaded at 0 %

--swiftshader renders in software (the gate's renderer). Otherwise the installed Chrome is tried first with the
machine's GPU, then Playwright's Chromium in software. --shots DIR keeps a screenshot per scene (default
out/ship-smoke). Exit status 0 only if every scene passed. Needs Playwright, numpy and Pillow."""
import argparse, asyncio, io, os, socket, subprocess, sys, time
import numpy as np
from PIL import Image
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both (gate_renderer.py)

ROOT = os.path.dirname(os.path.abspath(__file__))
NOON = "t=2026-06-21T16:00:00Z"   # midday in New York, so a dark frame is a fault and not the hour the smoke ran at
# name, query, ready when (a JavaScript expression), draws on #scene. Under --renderer hero the flight scenes get ?r=2
# (R.url) and must draw with the hero renderer; observe and orbit have no hero renderer yet (HERO_NOT_YET). Without it each
# scene opens as a visitor's does, so the Cessna draws with WebGPU where the browser has it (visitor_context).
SCENES = [
    ("launcher", "", "window.sim && sim.launcher === true && !sim.error && document.querySelectorAll('#launcher a.hit').length >= 3", False),
    ("flight, Cessna 172", "?mode=flight&" + NOON, "window.sim && sim.core && sim.sr71() === null && performance.getEntriesByName('sim:frame1').length > 0 && sim.core.get('tick') > 0", True),
    ("flight, SR-71", "?mode=flight&vehicle=sr71&" + NOON, "window.sim && sim.core && sim.sr71() !== null && performance.getEntriesByName('sim:frame1').length > 0 && sim.core.get('tick') > 0", True),
    ("sky, New York", "?mode=observe&place=nyc&" + NOON, "window.sim && sim.observer === true && sim.sky().sun.altitude > 0", True),
    ("orbit", "?mode=orbit", "window.sim && sim.orbit === true && !!sim.state()", True),
    ("what the site says it sends", "privacy.html", "document.querySelectorAll('dl [data-f]').length >= 6 && /^Usage data o/.test(document.getElementById('switch').textContent)", False),
    ("a link that cannot be opened", "?mode=bogus", "window.sim && sim.launcher === true && sim.error === 'bad-mode'", False),
]
HERO_NOT_YET = {"sky, New York": "observe mode has no hero renderer (?r=2 is the flight page's only)",
                "orbit": "orbit mode has no hero renderer (?r=2 is the flight page's only)"}
def visitor_context(query, hero, adapter):
    """The context #scene must have. A visitor on a desktop flies the Cessna with WebGPU when the browser has an adapter
    (web/aircraft/fleet.js webgpuDefault); the SR-71, the sky and orbit are WebGL 2, and so is everything without one."""
    if not query.startswith("?mode=flight"): return "webgl2"
    return "webgpu" if hero or (adapter and "vehicle=sr71" not in query) else "webgl2"
# A software adapter is refused by the page (web/lab/hero/gpu.js), which then draws with WebGL 2.
ADAPTER = "navigator.gpu ? navigator.gpu.requestAdapter().then((a) => !!a && !a.info?.isFallbackAdapter, () => false) : false"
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
  done({ lit: lit / (d.length / 4), colours: seen.size, w: s.width, h: s.height, context: s.getContext("webgl2") ? "webgl2" : s.getContext("webgpu") ? "webgpu" : null });
}))"""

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

async def launch(p, software):
    soft = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"]
    if R.HERO:   # WebGPU needs the GPU: no software fallback (gate_renderer.py HERO_ARGS)
        return await R.launch(p), "Chrome, this machine's GPU, WebGPU"
    if not software:
        try:
            gpu = ["--enable-gpu", "--ignore-gpu-blocklist"] + (["--use-angle=metal"] if sys.platform == "darwin" else [])
            return await p.chromium.launch(channel="chrome", headless=True, args=gpu), "Chrome, this machine's GPU"
        except Exception as err:
            print(f"the installed Chrome did not start ({str(err).splitlines()[0]}); using Playwright's Chromium in software")
    return await p.chromium.launch(args=soft), "Chromium, SwiftShader"

def lit_fraction(png):
    grey = np.asarray(Image.open(io.BytesIO(png)).convert("L"))
    return float((grey > 24).mean()), int(len(np.unique(grey >> 3)))

async def scene(context, base, shots, name, query, ready, draws, timeout):
    page = await context.new_page()
    faults = []
    page.on("console", lambda m: faults.append(f"console.error: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: faults.append(f"uncaught: {e}"))
    page.on("response", lambda r: faults.append(f"HTTP {r.status} {r.url}") if r.status >= 400 else None)
    page.on("requestfailed", lambda r: None if r.url.endswith("/t") or r.failure == "net::ERR_ABORTED" else faults.append(f"request failed: {r.url} {r.failure}"))
    started = time.monotonic()
    notes = ""
    try:
        await page.goto(base + "/" + query, wait_until="commit", timeout=timeout)
        await page.wait_for_function(ready, timeout=timeout, polling=100)
        took = time.monotonic() - started
        flight = query.startswith("?mode=flight")
        want = visitor_context(query, R.HERO, await page.evaluate(ADAPTER))
        if flight:
            got = await page.evaluate("sim.renderer()")
            assert got == ("hero" if want == "webgpu" else "webgl"), f"the page draws with {got}, and {want} was expected (see the console's 'r=2' warning)"
        if flight and R.HERO and not await page.evaluate("sim.inspect('aircraft').supported !== false"):
            R.not_yet(f"{name}: the hero renderer does not draw this aircraft ({await page.evaluate('sim.inspect(\"aircraft\").aircraft')}); the scene around it is checked")
        if draws:
            best = {"lit": 0, "colours": 0}
            for _ in range(20):   # a few frames: the first ones can be the clear colour while tiles arrive
                got = await page.evaluate(SAMPLE)
                if got["context"] != want: faults.append(f"#scene has a {got['context']} context, not {want}"); break
                if got["lit"] >= best["lit"]: best = got
                if best["lit"] >= 0.02 and best["colours"] >= 8: break
                await page.wait_for_timeout(250)
            notes = f"scene {best.get('w')}x{best.get('h')}, {best['lit'] * 100:.0f} % lit, {best['colours']} colours"
            if best["lit"] < 0.02 or best["colours"] < 8: faults.append(f"the scene canvas is black or flat ({notes})")
        await page.wait_for_timeout(500)   # an error thrown by the first frames after ready still counts
        png = await page.screenshot()
        if shots:
            R.save_png(png, os.path.join(shots, name.replace(",", "").replace(" ", "-") + ".png"))
        lit, levels = lit_fraction(png)
        notes += ("; " if notes else "") + f"page {lit * 100:.0f} % lit"
        if lit < (0.02 if draws else 0.003) or levels < 4: faults.append(f"the page is black or flat ({lit * 100:.1f} % lit, {levels} grey levels)")
        if await page.evaluate("!!document.getElementById('msg') && getComputedStyle(document.getElementById('msg')).display !== 'none' && /Could not start/.test(document.getElementById('msg').textContent)"):
            faults.append("the page says: " + await page.evaluate("document.getElementById('msg').textContent"))
    except Exception as err:
        took = time.monotonic() - started
        faults.append(f"{type(err).__name__}: {str(err).splitlines()[0]}")
    await page.close()
    print(f"{'ok  ' if not faults else 'FAIL'} {name}: ready in {took:.1f} s; {notes}  /{query}")
    for f in dict.fromkeys(faults): print("     " + f)
    return not faults

async def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("target", nargs="?", default=os.path.join(ROOT, "web"), help="a directory to serve or an http(s) origin")
    ap.add_argument("--override", help="Worker version id to pin with Cloudflare-Workers-Version-Overrides (a deployed target)")
    ap.add_argument("--worker", default="gradsim", help="Worker name for --override")
    ap.add_argument("--swiftshader", action="store_true", help="render in software")
    ap.add_argument("--shots", default=R.out("ship-smoke"), help="directory for screenshots ('' for none)")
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
            browser, how = await launch(p, args.swiftshader)
            context = await browser.new_context(viewport={"width": 1280, "height": 800})
            if args.override:   # on the site's own requests only: sent to another origin the header fails its CORS preflight
                pin = {"cloudflare-workers-version-overrides": f'{args.worker}="{args.override}"'}
                async def pinned(route): await route.continue_(headers={**route.request.headers, **pin})
                await context.route(base + "/**", pinned)
            print(f"ship smoke: {args.target}{' pinned to ' + args.override if args.override else ''} ({how} {browser.version})")
            passed = []
            for s in SCENES:
                if R.HERO and s[0] in HERO_NOT_YET: R.not_yet(f"{s[0]}: {HERO_NOT_YET[s[0]]}"); continue
                q = R.url(s[1]) if s[1].startswith("?mode=flight") else s[1]
                passed.append(await scene(context, base, args.shots, s[0], q, *s[2:], args.timeout * 1000))
            await browser.close()
    finally:
        if server: server.terminate()
    print(f"{sum(passed)} of {len(passed)} scenes passed in {time.monotonic() - started:.0f} s")
    if not all(passed): sys.exit(1)
    print("SHIP SMOKE PASSED")
    R.finish()

asyncio.run(main())
