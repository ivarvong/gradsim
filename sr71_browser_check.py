"""Fly the SR-71A in the real page (index.html?vehicle=sr71) in headless Chromium: a take-off on the keys with the
SAS (tape/sr71.tape) running in the page, then cruise at Mach 3 on its autopilot through an inlet unstart. Each
flight is replayed in the page and written to out/ for the native replay tool.
Run from the repository root: python3 -I sr71_browser_check.py"""
import asyncio, base64, json, math, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both (gate_renderer.py): the same flights under either renderer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
KT, FT = 0.514444, 0.3048


def serve():
    """Serve web/ from a separate process on a free port (as browser_check.py does)."""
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
    server, port = serve()
    errors = []
    try:
        async with async_playwright() as p:
            browser = await R.launch(p)
            page = await browser.new_page(viewport={"width": 1280, "height": 800}, device_scale_factor=1)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            await page.goto(R.url(f"http://127.0.0.1:{port}/index.html?vehicle=sr71"))
            await page.wait_for_function("window.sim !== undefined", timeout=180000 if R.HERO else 60000)
            await R.require(page)
            # The physics, the SAS and the replays below do not depend on the renderer; the airframe drawn does.
            if not await page.evaluate("sim.inspect('aircraft').supported !== false"):
                R.not_yet("the SR-71's airframe: the hero renderer draws the Cessna only (the SR-71 is being ported on lookdev-aircraft); the flight, SAS, autopilot and replays are checked")
            snap = lambda: page.evaluate("JSON.stringify(sim.core.snapshot())")
            # The scene off: the physics runs at real time whatever swiftshader manages.
            await page.evaluate("sim.scene(false)")
            parked = json.loads(await snap())
            assert parked["vehicle"] == 1 and parked["contacts"] > 0 and parked["gear"] == 0, parked

            # Take-off: full afterburner on W, rotate on the arrow key at 205 KIAS, the autopilot on attitude once off
            # the ground, gear up.
            await page.keyboard.down("KeyW")
            await page.wait_for_function("sim.input.throttle >= 1", timeout=20000)
            await page.keyboard.up("KeyW")
            await page.wait_for_function("sim.core.get('calibrated_airspeed') > 205 * 0.514444", timeout=120000)
            await page.keyboard.down("ArrowDown")
            await page.wait_for_function("sim.core.get('contacts') === 0 || sim.core.get('pitch') > 0.16", timeout=30000)
            await page.keyboard.up("ArrowDown")
            await page.wait_for_function("sim.core.get('contacts') === 0", timeout=30000)
            await page.evaluate("sim.autopilot()")
            await page.keyboard.press("KeyG")
            lifted = await page.evaluate("sim.core.get('tick')")
            await page.wait_for_function(f"sim.core.get('tick') > {lifted} + 120 * 15", timeout=120000)
            climb = json.loads(await snap())
            sas = json.loads(await page.evaluate("JSON.stringify(sim.sr71())"))
            ap = json.loads(await page.evaluate("JSON.stringify(sim.ap())"))
            takeoff_log = await page.evaluate("sim.log()")
            open(R.out("sr71-browser.simlog"), "w").write(takeoff_log)
            await page.evaluate("sim.replay()")
            await page.wait_for_function("sim.mode() === 'stopped'", timeout=180000)
            takeoff_verdict = await page.evaluate("sim.message()")

            # Cruise: Mach 3 at 75 000 ft, the autopilot on Mach hold, a left unstart commanded on U.
            await page.evaluate("sim.start('cruise')")
            await page.wait_for_function("sim.core.get('tick') > 240", timeout=60000)
            await page.evaluate("sim.autopilot()")
            await page.wait_for_function("sim.core.get('tick') > 120 * 20", timeout=120000)
            await page.keyboard.press("KeyU")
            await page.wait_for_function("sim.core.get('inlet_left') !== 0", timeout=10000)
            unstarted = json.loads(await snap())
            await page.wait_for_function("sim.core.get('tick') > 120 * 40", timeout=120000)
            cruise = json.loads(await snap())
            cruise_sas = json.loads(await page.evaluate("JSON.stringify(sim.sr71())"))
            cruise_ap = json.loads(await page.evaluate("JSON.stringify(sim.ap())"))
            await page.evaluate("sim.scene(true)")
            png = await page.evaluate("sim.capture()")
            R.save_png(png, R.out("sr71-cruise.png"))
            cruise_log = await page.evaluate("sim.log()")
            open(R.out("sr71-browser-cruise.simlog"), "w").write(cruise_log)
            await page.evaluate("sim.scene(false); sim.replay()")
            await page.wait_for_function("sim.mode() === 'stopped'", timeout=180000)
            cruise_verdict = await page.evaluate("sim.message()")
            await browser.close()
    finally:
        server.terminate()

    print(f"SR-71 take-off in the page: 15 s after lift-off {climb['calibrated_airspeed'] / KT:.0f} KIAS, {climb['agl'] / FT:.0f} ft above ground, "
          f"pitch {math.degrees(climb['pitch']):.1f} deg, gear state {climb['gear']:.0f}, status {climb['status']:.0f}; SAS calls {sas['calls']}, autopilot on {ap['on']}")
    print("in-page replay of the take-off:", takeoff_verdict.splitlines()[0])
    print(f"SR-71 cruise in the page: Mach {cruise['mach']:.3f} at {cruise['altitude_msl'] / FT:.0f} ft, bank {math.degrees(cruise['roll']):.1f} deg; "
          f"left inlet state {unstarted['inlet_left']:.0f} after U, {cruise['inlet_left']:.0f} 20 s later; {cruise_sas['calls']} SAS calls, autopilot on {cruise_ap['on']}, target {cruise_sas['target']}")
    print("in-page replay of the cruise:", cruise_verdict.splitlines()[0])
    assert not errors, errors
    assert sas["loaded"] and sas["calls"] > 100 and ap["on"], (sas, ap)
    assert climb["status"] == 0 and climb["contacts"] == 0 and climb["agl"] > 100 and climb["gear"] in (1, 2), climb
    assert takeoff_verdict.startswith("Replay matched"), takeoff_verdict
    assert unstarted["inlet_left"] == 1, unstarted
    assert cruise["status"] == 0 and abs(cruise["mach"] - 3.0) < 0.1 and abs(math.degrees(cruise["roll"])) < 10, cruise
    assert cruise_ap["on"] and cruise_sas["target"]["mode"] == "mach_hold", (cruise_ap, cruise_sas)
    assert cruise_log.splitlines()[3] == "vehicle sr71", cruise_log.splitlines()[:8]
    assert cruise_verdict.startswith("Replay matched"), cruise_verdict
    R.finish()


asyncio.run(main())
