"""Observer mode in headless Chromium, quickly: the Moon's rendered disc where the ephemeris puts it, in each region,
and switching modes and places without errors. Part of the gate (check.sh --browser).
Run from the repository root: python3 -I observer_check.py [web directory]

The Moon's disc is found in the picture itself: two captures of the same frame, with and without the Moon (sim.hideMoon),
differ only on its disc; the centroid of the pixels that differ is the drawn centre (unweighted: low in the sky the lower
limb is much dimmer than the upper, and a weighted centroid would move up). At 99.7 % lit the lit
area's centroid is 0.0007 degrees from the disc's centre (web/observer.js, Meeus ch. 48), far inside the tolerance."""
import asyncio, json, math, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both (gate_renderer.py)

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "web")
TOL = 0.05   # degrees: the brief's tolerance for azimuth and apparent altitude
PHONE = json.load(open(os.path.join(ROOT, "budgets.json")))["observerPhone"]
IPHONE = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 "
          "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")

CENTROID = """async ([a, b]) => {
  const read = async (url) => { const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const A = await read(a), B = await read(b), W = A.width, H = A.height;
  let sw = 0, sx = 0, sy = 0, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const k = 4 * (y * W + x);
    const d = Math.abs(A.data[k] - B.data[k]) + Math.abs(A.data[k + 1] - B.data[k + 1]) + Math.abs(A.data[k + 2] - B.data[k + 2]);
    if (d >= 2) { sw += 1; sx += x + 0.5; sy += y + 0.5; n++; }
  }
  return { x: sx / Math.max(sw, 1), y: sy / Math.max(sw, 1), pixels: n, width: W, height: H };
}"""

async def moon_check(page, label, when, fov=2.0):
    """Point the view at the Moon at `when`, capture it with and without the disc, compare the centroid with the ephemeris."""
    await page.evaluate(f"sim.set({{t: '{when}', paused: true}})")
    # sim.sky() is the last painted frame's sky: let the page paint at the new time first. Without this the second
    # check in a page read the first one's Moon whenever no frame fell between the two calls (a slow software frame).
    await page.evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")
    sky = await page.evaluate("sim.sky()")
    az, alt = sky["moon"]["azimuth"], sky["moon"]["altitude"]
    # Off-centre on purpose (0.2 of the field), so a centred bias would show.
    await page.evaluate(f"sim.set({{bearing: {az + 0.2 * fov}, elevation: {alt - 0.15 * fov}, fov: {fov}}})")
    await page.evaluate("sim.settle(30000)")
    with_moon = await page.evaluate("sim.capture()")
    await page.evaluate("sim.hideMoon(true)")
    without = await page.evaluate("sim.capture()")
    await page.evaluate("sim.hideMoon(false)")
    c = await page.evaluate(CENTROID, [with_moon, without])
    want = await page.evaluate(f"sim.project({az}, {alt})")
    vp = page.viewport_size
    scale = c["width"] / vp["width"]
    # Pixels to degrees: the view's vertical field over its height (CSS pixels); azimuth along the horizon at this altitude.
    deg_per_px = fov / vp["height"]
    dx, dy = c["x"] / scale - want["x"], c["y"] / scale - want["y"]
    d_alt = -dy * deg_per_px
    d_az = dx * deg_per_px / math.cos(math.radians(alt))
    radius_px = sky["moonRadius"] / deg_per_px
    print(f"{label}: Moon at {when} azimuth {az:.3f}, apparent altitude {alt:.3f}; drawn centre off by {d_az:+.4f} in azimuth, {d_alt:+.4f} in altitude "
          f"(degrees; {c['pixels']} disc pixels, radius {radius_px:.0f} px)")
    assert c["pixels"] > 0.5 * math.pi * radius_px ** 2 * scale ** 2, ("the disc is missing", c)
    assert abs(d_az) < TOL and abs(d_alt) < TOL, (label, d_az, d_alt)
    return d_az, d_alt

HEAP_PROBE = """() => {
  const u = performance.memory && performance.memory.usedJSHeapSize;
  if (u > window.__heapPeak) window.__heapPeak = u;
  const g = sim.inspect("terrain").airportGround;
  const bytes = g.fields.reduce((n, f) => n + f.texels[0] * f.texels[1], 0);
  return { heap: window.__heapPeak, device: sim.device(), tier: sim.tier(), gpu: g.gpuBytes, fields: g.fields, bytes };
}"""

async def phone_heap(browser, base, errors):
    """The Manhattanhenge URL at an iPhone viewport: the retained heap and the pavement textures stay under budget."""
    w, h = PHONE["viewport"]
    page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=PHONE["deviceScaleFactor"],
                                  user_agent=IPHONE, is_mobile=True, has_touch=True)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    await page.add_init_script("window.__heapPeak = 0; setInterval(() => { const u = performance.memory && performance.memory.usedJSHeapSize; if (u > window.__heapPeak) window.__heapPeak = u; }, 20);")
    await page.goto(base + PHONE["path"].replace("/index.html", ""))
    await page.wait_for_function("window.sim && window.sim.observer && performance.memory", timeout=180000)
    await page.wait_for_timeout(3000)
    got = await page.evaluate(HEAP_PROBE)
    await page.close()
    print(f"New York observer, iPhone viewport: device {got['device']}, tier {got['tier']}, "
          f"JS heap {got['heap'] / 1e6:.0f} MB (limit {PHONE['jsHeapBytes'] / 1e6:.0f}), "
          f"airport gpuBytes {got['gpu'] / 1e6:.1f} MB (limit {PHONE['airportGpuBytes'] / 1e6:.0f}), "
          f"fields {got['fields']}")
    assert got["device"] == "phone", got["device"]
    assert got["tier"] in ("medium", "low"), got["tier"]
    assert got["heap"] > 0 and got["heap"] <= PHONE["jsHeapBytes"], (got["heap"], PHONE["jsHeapBytes"])
    assert len(got["fields"]) == 3 and got["bytes"] < 32 * 1048576, got["fields"]
    for f in got["fields"]:
        assert f["texels"][0] <= 8192 and f["texels"][1] <= 8192, f
    assert got["gpu"] <= PHONE["airportGpuBytes"], (got["gpu"], PHONE["airportGpuBytes"])

async def hero_main():
    """Observer mode (observer-page.js) draws with render.js only: ?r=2 is the flight page's. Each of its checks is said
    to be not yet supported; the one that switches to the flight page is run with the hero renderer."""
    for what in ("the Moon's disc against the ephemeris, New York (two instants) and Westchester",
                 "the Manhattanhenge phone view's heap and airport texture budget", "the observer menu"):
        R.not_yet(f"observer mode: {what} (observe mode has no hero renderer; observer-page.js uses render.js)")
    server, port = serve_web()
    errors = []
    try:
        async with async_playwright() as p:
            browser = await R.launch(p)
            page = await browser.new_page(viewport={"width": 640, "height": 480}, device_scale_factor=1)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            await page.goto(R.url(f"http://127.0.0.1:{port}/index.html?quality=low"))
            await page.wait_for_function("window.sim && window.sim.core", timeout=180000)
            assert not await page.evaluate("!!sim.observer"), "the default page is the flight sim"
            await R.require(page)
            await browser.close()
    finally:
        server.terminate()
    real = [e for e in errors if "GPU stall" not in e]
    assert not real, real
    print("observer check under hero: the default page flies with the hero renderer; observer mode itself is not yet supported")
    R.finish()

async def main():
    if R.HERO: return await hero_main()
    server, port = serve_web()
    errors = []
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-precise-memory-info"])
            page = await browser.new_page(viewport={"width": 640, "height": 480}, device_scale_factor=1)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            base = f"http://127.0.0.1:{port}/index.html"
            # New York, the acceptance window: at 22:20Z the Moon is about 8.7 degrees up in the dusk.
            await page.goto(base + "?preset=wtc-moonrise-2026-11-24&quality=low")
            await page.wait_for_function("window.sim && window.sim.observer", timeout=180000)
            assert await page.evaluate("sim.region()") == "nyc"
            await moon_check(page, "New York (One WTC, 88th floor)", "2026-11-24T22:20:00Z")
            # And low, 1.2 degrees above the sea horizon (apparent altitude +0.6), through the haze.
            await moon_check(page, "New York, just risen", "2026-11-24T21:22:30Z", fov=2.0)
            # Westchester: the runway 16 threshold.
            await page.goto(base + "?preset=hpn-16-moonrise-2026-11-24&quality=low")
            await page.wait_for_function("window.sim && window.sim.observer", timeout=180000)
            assert await page.evaluate("sim.region()") == "hpn"
            await moon_check(page, "Westchester (runway 16 threshold)", "2026-11-24T22:20:00Z")
            # Switching: the menu opens and lists the places; back to flight (the default page still flies).
            await page.evaluate("sim.menu(true)"); await page.evaluate("sim.menu(false)")
            await page.goto(base + "?quality=low")
            await page.wait_for_function("window.sim && window.sim.core", timeout=180000)
            assert not await page.evaluate("!!sim.observer"), "the default page is the flight sim"
            await page.close()
            await phone_heap(browser, base, errors)
            await browser.close()
    finally:
        server.terminate()
    real = [e for e in errors if "GPU stall" not in e]
    assert not real, real
    print("observer mode: Moon within 0.05 degrees of the ephemeris in both regions; the Manhattanhenge phone view is under its heap budget; mode and place switches without errors")
    R.finish()

def serve_web():
    """Serve the web directory from a separate process on a free port (as browser_check.py does)."""
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("web server did not start")

if __name__ == "__main__":
    asyncio.run(main())
