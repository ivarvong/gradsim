"""The page as a phone shows it, for judging the composition, clouds and ground (not part of the gate: slow on a
software renderer). Whole-page screenshots (the scene, the instruments, the HUD and the page's own buttons), at
393 x 852 and 852 x 393 CSS pixels with DPR 3, and 1280 x 800 for comparison. Run from the repository root:
    python3 -I shots_phone.py <out dir> [web dir]
Environment: ONLY (comma list of shot names), VIEWPORTS (portrait,landscape,desk,owner), QUERY (default
?quality=medium), VIEW (cockpit|chase|eye; default: the page's own default for the layout), WAIT (ms of frames drawn
before each screenshot, for the clouds' history; default 6000).
`owner` is a 440 x 835 viewport at DPR 3: the owner's iPhone's page area inside the app (1320 x 2868 screenshot).
Places: the owner's daytime pose (about 4.2 km south-east of runway 34's threshold on its extended centreline,
58 m above the ground, heading 317 true, banked left, 99 kt, 14:43Z 27 November), his final at 302 ft (14:47Z), the
runway 16 threshold, final at 300 ft, and the night frame (02:39Z, final at 357 ft)."""
import asyncio, json, math, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else "shots/phone"
WEB = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
FT, KT = 0.3048, 0.514444
T34 = (41.06000083, -73.70140236)

def along(lat, lon, heading, metres):
    k = math.radians(heading)
    return lat + metres * math.cos(k) / 111050.0, lon + metres * math.sin(k) / (111320.0 * math.cos(math.radians(lat)))

OWNER = dict(zip(("lat", "lon"), along(*T34, 150, 4200)))
# name: (how to place, argument, UTC time, roll input held for ms (negative: left), camera override)
SHOTS = {
    "owner-day": ("view", {**OWNER, "heading": 317, "agl": 189 * FT, "speed": 99 * KT}, "2026-11-27T14:43:00Z", -900, None),
    "owner-final": ("final", 1720, "2026-11-27T14:47:00Z", 0, None),
    "threshold": ("runway", None, "2026-11-27T14:43:00Z", 0, None),
    "final300": ("final", 1460, "2026-11-27T14:43:00Z", 0, None),
    "night": ("final", 2050, "2026-11-28T02:39:00Z", 0, None),
    "chase": ("final", 1460, "2026-11-27T14:43:00Z", 0, {"mode": "chase", "yaw": 0.35, "distance": 18, "height": 3}),
}
VIEWPORTS = {"portrait": (393, 852, 3), "landscape": (852, 393, 3), "desk": (1280, 800, 1), "owner": (440, 835, 3)}

def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return server, port
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("web server did not start")

async def main():
    os.makedirs(OUT, exist_ok=True)
    only = [v for v in os.environ.get("ONLY", "").split(",") if v]
    vps = os.environ.get("VIEWPORTS", "portrait").split(",")
    query = os.environ.get("QUERY", "?quality=medium")
    wait = int(os.environ.get("WAIT", "6000"))
    server, port = serve()
    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        for vp in vps:
            w, h, dpr = VIEWPORTS[vp]
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=dpr > 1, is_mobile=dpr > 1)
            page.set_default_timeout(600000)
            page.on("pageerror", lambda e: print("pageerror", e, flush=True))
            page.on("console", lambda m: print("console", m.text, flush=True) if m.type in ("error", "warning") else None)
            await page.goto(f"http://127.0.0.1:{port}/index.html{query}")
            await page.wait_for_function("window.sim !== undefined", timeout=600000)
            for name, (kind, arg, iso, roll, cam) in SHOTS.items():
                if only and name not in only: continue
                if kind == "view": await page.evaluate(f"sim.view({json.dumps(arg)})")
                else: await page.evaluate(f"sim.start('{kind}'{', ' + str(arg) if arg else ''})")
                await page.evaluate("sim.scene(false); sim.pause(true)")
                if roll:
                    # Bank as the owner was: hold the stick over, flying (with the scene off so it is quick), then let go.
                    await page.evaluate("sim.pause(false)")
                    key = "ArrowLeft" if roll < 0 else "ArrowRight"
                    await page.keyboard.down(key); await page.wait_for_timeout(abs(roll)); await page.keyboard.up(key)
                    await page.wait_for_timeout(300)
                    await page.evaluate("sim.pause(true)")
                if cam or os.environ.get("VIEW"):
                    await page.evaluate(f"sim.camera({json.dumps({'yaw': 0, 'pitch': 0, **(cam or {}), **({'mode': os.environ['VIEW']} if os.environ.get('VIEW') else {})})})")
                await page.evaluate(f"sim.setTime('{iso}'); sim.message() && 0")
                await page.evaluate("document.getElementById('msg').style.display = 'none'")
                await page.evaluate("sim.settle(120000)")
                await page.evaluate("sim.scene(true)")
                await page.wait_for_timeout(wait)
                info = json.loads(await page.evaluate("JSON.stringify({tier: sim.tier(), view: sim.camera().mode, s: (({agl, indicated_airspeed, roll}) => ({agl, indicated_airspeed, roll}))(sim.core.snapshot()), cover: sim.coverage ? sim.coverage() : null})"))
                path = os.path.join(OUT, f"{vp}-{name}.png")
                await page.screenshot(path=path)
                await page.evaluate("sim.scene(false)")
                print(path, json.dumps(info), flush=True)
            await page.close()
        await browser.close()
    server.terminate()

asyncio.run(main())
