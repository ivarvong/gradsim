"""Observer mode's headline frames (not in the gate): the full Moon rising on 24 November 2026 from the 88th floor of One
World Trade Center, at phone portrait (393 x 852 at 3x) and desktop (1280 x 800), a 12-frame time-lapse and telephoto
views of the landmarks (desktop), the other presets. Each frame waits until everything it shows has streamed in.
Run from the repository root: python3 -I shots_observer.py <out dir> [web directory]
  ONLY=<comma-separated frame names> to make some; VIEWPORTS=phone|desktop to make one size."""
import asyncio, base64, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "shots", "observer")
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(ROOT, "web")
ONLY = set(filter(None, os.environ.get("ONLY", "").split(",")))
VIEWPORTS = {"phone": (393, 852, 3), "desktop": (1280, 800, 1)}
if os.environ.get("VIEWPORTS"): VIEWPORTS = {k: v for k, v in VIEWPORTS.items() if k in os.environ["VIEWPORTS"].split(",")}

# (name, preset, settings for phone, settings for desktop): t UTC, bearing, elevation, vertical field of view (degrees).
# "moon" in place of a bearing centres the view on the Moon (its azimuth and apparent altitude at t, plus an offset).
FIRST_LIMB = "2026-11-24T21:11:04Z"        # the ephem API's moonrise (upper limb at the sea horizon)
FRAMES = [
    ("01-first-limb-wide", "wtc-moonrise-2026-11-24", dict(t=FIRST_LIMB, bearing=54.0, elevation=-6.0, fov=80), dict(t=FIRST_LIMB, bearing=54.0, elevation=-4.0, fov=45)),
    ("02-half-risen-tele", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:13:20Z", bearing="moon", elevation=-0.35, fov=1.6), dict(t="2026-11-24T21:13:20Z", bearing="moon", elevation=-0.42, fov=1.6)),
    ("03-just-clear-belt-of-venus", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:42:00Z", bearing=58.0, elevation=4.0, fov=40), dict(t="2026-11-24T21:42:00Z", bearing=58.0, elevation=2.5, fov=30)),
    ("04-dusk-lights", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:52:00Z", bearing=58.0, elevation=-3.0, fov=60), dict(t="2026-11-24T21:52:00Z", bearing=58.0, elevation=-2.0, fov=40)),
    ("05-just-clear-tele", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:17:00Z", bearing="moon", elevation=0.0, fov=3), dict(t="2026-11-24T21:17:00Z", bearing="moon", elevation=-0.15, fov=3)),
    ("06-dec23-moonrise", "wtc-moonrise-2026-12-23", dict(t="2026-12-23T20:58:00Z", bearing=52.5, elevation=-1.5, fov=20), dict(t="2026-12-23T20:58:00Z", bearing=52.5, elevation=-1.0, fov=12)),
    ("07-sunset-new-jersey", "wtc-sunset-2026-11-24", dict(t="2026-11-24T21:30:00Z", bearing=243.0, elevation=-2.0, fov=40), dict(t="2026-11-24T21:30:00Z", bearing=243.0, elevation=-1.5, fov=30)),
    ("08-hpn-runway-16", "hpn-16-moonrise-2026-11-24", dict(t="2026-11-24T21:25:00Z", bearing=56.0, elevation=2.0, fov=40), dict(t="2026-11-24T21:25:00Z", bearing=56.0, elevation=1.5, fov=30)),
    ("09-look-around-midtown", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:20:00Z", bearing=30.0, elevation=-3.0, fov=40), dict(t="2026-11-24T21:20:00Z", bearing=30.0, elevation=-2.5, fov=30)),
    ("10-looking-down-east-river", "wtc-moonrise-2026-11-24", dict(t="2026-11-24T21:20:00Z", bearing=60.0, elevation=-8.0, fov=30), dict(t="2026-11-24T21:20:00Z", bearing=60.0, elevation=-7.0, fov=25)),
]
TIMELAPSE = [f"2026-11-24T21:{14 + round(26 * k / 11):02d}:{(round(26 * k / 11 * 60) % 60):02d}Z" for k in range(12)]
# Centred on each landmark's published bearing and a little under its published top (test/skyline.test.mjs's numbers).
LANDMARK_VIEWS = [("lm-empire-state", 30.59, 0.2, 3.0), ("lm-chrysler", 36.71, -0.9, 2.0), ("lm-one-court-square", 57.10, -1.6, 2.0),
                  ("lm-williamsburg-bridge", 88.96, -5.0, 6.0), ("lm-whitestone-bridge", 57.74, -1.0, 1.5)]

def serve():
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

FRESH = {"page": True}
async def shoot(page, name, s, size):
    s = dict(s)
    await page.evaluate(f"sim.set({{t: '{s['t']}', paused: true}})")
    if s["bearing"] == "moon":
        sky = await page.evaluate("sim.sky()")
        s["bearing"] = sky["moon"]["azimuth"]
        if s["elevation"] == "moon": s["elevation"] = sky["moon"]["altitude"]
    await page.evaluate(f"sim.set({{bearing: {s['bearing']}, elevation: {s['elevation']}, fov: {s['fov']}}})")
    # A page just loaded streams everything; later frames of the same place mostly have what they need.
    settled = await page.evaluate("sim.settle(150000)" if FRESH["page"] else "sim.settle(45000)")
    FRESH["page"] = False
    waiting = await page.evaluate("sim.unsettled()")
    url = await page.evaluate("sim.capture()")
    path = os.path.join(OUT, f"{name}-{size}.png")
    open(path, "wb").write(base64.b64decode(url.split(",")[1]))
    info = await page.evaluate("({sky: sim.sky(), state: sim.state(), city: sim.inspect('skyline'), horizon: sim.inspect('horizon'), pipeline: sim.inspect('pipeline')})")
    sk = info["sky"]
    print(f"{path}: settled {settled} {waiting}; Moon az {sk['moon']['azimuth']:.2f} alt {sk['moon']['altitude']:+.3f}, Sun alt {sk['sun']['altitude']:+.2f}; "
          f"city {json.dumps(info['city'])}", flush=True)
    return info

async def main():
    os.makedirs(OUT, exist_ok=True)
    server, port = serve()
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            for size, (w, h, dpr) in VIEWPORTS.items():
                page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr)
                page.on("pageerror", lambda e: print("pageerror", e))
                current = None
                async def go(preset):
                    nonlocal current
                    if current == preset: return
                    q = "&quality=medium" if size == "phone" else "&quality=high"
                    await page.goto(f"http://127.0.0.1:{port}/index.html?preset={preset}{q}")
                    await page.wait_for_function("window.sim && window.sim.observer", timeout=240000)
                    current = preset; FRESH["page"] = True
                for name, preset, phone, desktop in FRAMES:
                    if ONLY and name not in ONLY: continue
                    await go(preset)
                    await shoot(page, name, phone if size == "phone" else desktop, size)
                    if name.startswith("01"):
                        # The page as the user sees it: the scene with the readout and the time bar (a browser screenshot).
                        await page.screenshot(path=os.path.join(OUT, f"ui-{size}.png"))
                # The time-lapse and the landmarks at desktop size only (a 3x phone frame costs minutes in a software renderer).
                if (not ONLY and size == "desktop") or "timelapse" in ONLY:
                    await go("wtc-moonrise-2026-11-24")
                    for k, t in enumerate(TIMELAPSE):
                        await shoot(page, f"timelapse-{k:02d}", dict(t=t, bearing=56.0, elevation=1.0, fov=12 if size == "phone" else 8), size)
                if (not ONLY and size == "desktop") or "landmarks" in ONLY:
                    await go("wtc-moonrise-2026-11-24")
                    for name, b, e, fov in LANDMARK_VIEWS:
                        await shoot(page, name, dict(t="2026-11-24T21:20:00Z", bearing=b, elevation=e, fov=fov), size)
                await page.close()
            await browser.close()
    finally:
        server.terminate()

if __name__ == "__main__":
    asyncio.run(main())
