"""Fly the real page in headless Chrome, then hand its flight log to the native replay tool.
Run from the repository root: python3 -I browser_check.py [web directory]

The flights, their in-page replays and the logs for the native replay, the sky, the Tape autopilot; the PAPI (sim.papi(),
measured in the frame), the cockpit's sill and threshold, the shadows and the layer registry through the renderer's own
hooks (lab/hero/gate-hooks.js). What the renderer cannot yet be asked is reported NOT YET SUPPORTED (exit 3). Logs and
frames go to out/."""
import asyncio, base64, json, math, os, socket, statistics, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "web")
# The layers the renderer lists (lab/hero/renderer.js pageSide LAYERS), and the one switched off and on.
LAYERS, SWITCHED = ["clouds", "terrain", "scenery", "water", "roads", "runways", "lights", "aircraft", "shadow"], "scenery"
# The instant the page's Date reads (see main): the checks' light no longer depends on the day they run.
CLOCK = "2026-11-29T12:00:00Z"   # inside the baked ephemeris (world.json covers 2024-02-28 to 2028-01-06; usable 2024-02-29 to 2028-01-05)

def serve():
    """Serve web/ from a separate process on a free port."""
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

# Pixel statistics of captured frames, computed in the page (no image library needed here).
PAPI_FRAME = """async (url) => {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data, k = c.width / innerWidth;
  const median = (a) => a.sort((p, q) => p - q)[a.length >> 1] ?? 0;
  return JSON.stringify(sim.papi().filter((u) => u.end === "16").map((u) => {
    if (u.x === null) return { colour: u.colour, cd: Math.round(u.cd), x: null };
    const x = Math.round(u.x * k), y = Math.round(u.y * k), ringL = [], ringR = [];
    let peak = 0, red = -255;
    for (let dy = -16; dy <= 16; dy++) for (let dx = -16; dx <= 16; dx++) {
      const px = x + dx, py = y + dy, rad = Math.hypot(dx, dy);
      if (px < 0 || py < 0 || px >= c.width || py >= c.height) continue;
      const i = 4 * (py * c.width + px), l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2], r = d[i] - Math.max(d[i + 1], d[i + 2]);
      if (rad >= 9 && rad <= 16) { ringL.push(l); ringR.push(r); }
      if (rad <= 3) { peak = Math.max(peak, l); red = Math.max(red, r); }
    }
    return { colour: u.colour, cd: Math.round(u.cd), x: +(u.x * k).toFixed(1), peak: Math.round(peak - median(ringL)), red: Math.round(red - median(ringR)) };
  }));
}"""

async def main():
    server, port = serve()
    async with async_playwright() as p:
        # The physics runs with the scene off and frames are captured one at a time.
        browser = await R.launch(p)
        page = await browser.new_page(viewport={"width": 390, "height": 760}, device_scale_factor=1)
        page.set_default_timeout(60000)
        # The page's clock is pinned (Date only; timers and animation frames run): the sky, the clouds' drift and the
        # season, and with them every frame below, were the wall clock's, so a fact about the picture held at one hour
        # or season and failed at another (HANDOFF, item 17). The checks' thresholds were set and last passed in late
        # November 2026; CHOSEN: noon UTC on the handoff's day. One fact still depends on the date: the land cover's
        # change (the season model; under 5000 pixels in June and September).
        await page.clock.set_fixed_time(CLOCK)
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        # The shadows' draw calls (checked below) come from the page's own GPU counters, which only ?count=1 installs
        # (lab/hero/gate-hooks.js): without it inspect('shadows').drawCalls is null and the comparison raises.
        await page.goto(f"http://127.0.0.1:{port}/index.html?mode=flight&count=1")
        await page.wait_for_function("window.sim !== undefined", timeout=180000)
        await R.require(page)
        # The checks of the world's layers read pixels of the outside view: from the pilot's eye with no airframe drawn
        # (the cockpit view's glareshield and sill cover the lower part of the frame); the cockpit is checked on its own below.
        await page.evaluate("sim.camera({mode: 'eye'})")
        async def capture(name, hours=0, papi=False):
            await page.evaluate(f"sim.shiftHours({hours})")
            # The hero's picture converges over frames (its targets are rebuilt after a resize, then the exposure and the
            # temporal antialiasing settle): the first frame after a change of size and hour is not the one a pilot sees.
            # So the frames that are measured are drawn until settled, the flight held still (as cockpit_check.py does).
            if papi:
                await page.evaluate("sim.pause(true); sim.scene(true); sim.settle(20000)")
                await page.wait_for_timeout(1500)
            url = await page.evaluate("sim.capture()")
            R.save_png(url, R.out(name))
            seen = json.loads(await page.evaluate(PAPI_FRAME, url)) if papi else None
            if papi: await page.evaluate("sim.scene(false); sim.pause(false)")
            await page.evaluate("sim.shiftHours(0)")
            return seen
        await page.evaluate("sim.scene(false)")
        await capture("ground.png")
        sky = json.loads(await page.evaluate("JSON.stringify(sim.sky())"))
        await page.evaluate("sim.input.throttle = 1")
        await page.wait_for_function("sim.core.get('indicated_airspeed') > 29", timeout=60000)
        # Counted in ticks, as the approach below is. readInput samples the key set once a frame, so a wall-clock
        # hold can be pressed and released between two slow frames and never move the stick.
        hz = await page.evaluate("sim.core.schema.tick_hz")
        async def fly(seconds):
            start = await page.evaluate("sim.core.get('tick')")
            await page.wait_for_function(
                f"sim.core.get('tick') >= {start + int(round(seconds * hz))} || sim.core.get('status') !== 0",
                timeout=180000)
        # Full aft stick held until the wheels unload rotates through to about 26 degrees at 45 kt. The nose
        # stays there on the trim, the left wing drops in the stall and the wingtip strikes about two seconds
        # later — with the frames fast, so it is the rotation, not a missed key. Ease off once the nose is up
        # and the aircraft is light on its wheels, then pick up the wing the torque has lowered.
        await page.keyboard.down("ArrowDown")
        start = await page.evaluate("sim.core.get('tick')")
        await page.wait_for_function(
            f"(sim.core.get('pitch') > 0.16 && sim.core.get('agl') > 1) || sim.core.get('tick') >= {start + int(8 * hz)} || sim.core.get('status') !== 0",
            timeout=60000)
        await page.keyboard.up("ArrowDown")
        await page.evaluate("sim.input.trim = 0.12")
        await fly(6)
        await page.keyboard.down("ArrowRight")
        start = await page.evaluate("sim.core.get('tick')")
        await page.wait_for_function(
            f"sim.core.get('roll') > -0.05 || sim.core.get('tick') >= {start + int(4 * hz)} || sim.core.get('status') !== 0",
            timeout=60000)
        await page.keyboard.up("ArrowRight")
        await fly(3)
        flight = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        await capture("airborne.png")
        await capture("dusk.png", hours=4.6)
        await capture("night.png", hours=9)
        log = await page.evaluate("sim.log()")
        open(R.out("browser.simlog"), "w").write(log)
        await page.evaluate("sim.replay()")
        await page.wait_for_function("sim.mode() === 'stopped'", timeout=120000)
        verdict = await page.evaluate("sim.message()")

        # Layers: the registry the page lists and toggles.
        layers = json.loads(await page.evaluate("JSON.stringify(sim.layers())"))
        await page.evaluate(f"sim.layer('{SWITCHED}', false)")
        off = json.loads(await page.evaluate("JSON.stringify(sim.layers())"))
        await page.evaluate(f"sim.layer('{SWITCHED}', true)")

        # On final to runway 16: a day, dusk and night frame from the spawn point, read in hours from now.
        # A desktop-sized view for these: at phone size a runway one mile out is a few pixels wide.
        await page.set_viewport_size({"width": 1280, "height": 800})
        await page.wait_for_timeout(500)
        await page.evaluate("sim.start('final')")
        sun = []
        for h in [q / 4 for q in range(96)]:
            await page.evaluate(f"sim.shiftHours({h})")
            sun.append((json.loads(await page.evaluate("JSON.stringify(sim.sky())"))["sun"]["altitude"], h))
        await page.evaluate("sim.shiftHours(0)")
        day_h, night_h = max(sun)[1], min(sun)[1]
        dusk_h = min(sun, key=lambda a: abs(a[0] + 3))[1]
        start = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        frame_day = await capture("final-day.png", hours=day_h, papi=True)
        papi_day = json.loads(await page.evaluate("JSON.stringify(sim.inspect('lights'))"))
        await capture("final-dusk.png", hours=dusk_h)
        frame_night = await capture("final-night.png", hours=night_h, papi=True)
        papi_night = json.loads(await page.evaluate("JSON.stringify(sim.inspect('lights'))"))
        # Close in (400 m out) to read the markings: designator, threshold stripes, touchdown zone.
        await page.evaluate("sim.start('final', 400)")
        await page.evaluate(f"sim.shiftHours({day_h})")
        await page.evaluate("sim.settle(60000)")
        await capture("final-close-day.png", hours=day_h)
        R.not_yet("the runway markings' registration against the photograph (markings and imagery are not layers the renderer can switch off)")
        papi_close = json.loads(await page.evaluate("JSON.stringify(sim.inspect('lights'))"))
        await capture("final-close-night.png", hours=night_h)
        # A start on final is established (spawn-trim.js): the flight opens at tick 1440, after its settle, so every
        # wait below counts from the tick the start leaves (they counted from zero).
        approach_t0 = await page.evaluate("sim.start('final'); sim.core.get('tick')")
        # Fly the approach for 9 s of simulated time on the page's approach power and trim, then look again. Counted in
        # ticks, not wall-clock seconds: on a loaded machine 9 s of wall clock flew as little as 3 s, and this flight's
        # end is where the world's layers are checked from (surroundings), so the view was the machine's load's.
        await page.wait_for_function(f"sim.core.get('tick') >= {approach_t0} + 9 * sim.core.schema.tick_hz", timeout=120000)
        approach = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        await capture("final-later.png", hours=day_h)
        papi_later = json.loads(await page.evaluate("JSON.stringify(sim.inspect('lights'))"))
        approach_log = await page.evaluate("sim.log()")
        open(R.out("approach.simlog"), "w").write(approach_log)
        await page.evaluate("sim.replay()")
        await page.wait_for_function("sim.mode() === 'stopped'", timeout=120000)
        approach_verdict = await page.evaluate("sim.message()")
        for what in ("Rye Lake drawn and water-coloured", "roads and land cover change the frame", "night lights appear at night", "clouds' soft edges and their change",
                     "trees and buildings from the lidar product (inspect 'objects')", "imagery streamed to the finest level (inspect 'imagery')"):
            R.not_yet(f"surroundings: {what}")
        # The cockpit on final, a phone held upright: the airframe is drawn and the runway threshold stands clear above
        # the glareshield's sill (sim.inspect('aircraft').sillY); by day the objects and the aircraft cast shadows .
        await page.set_viewport_size({"width": 393, "height": 852})
        await page.wait_for_timeout(500)
        await page.evaluate(f"sim.start('final'); sim.pause(true); sim.camera({{mode: 'cockpit'}}); sim.shiftHours({day_h})")
        await page.evaluate("sim.settle(20000)")
        await capture("final-cockpit-phone.png", hours=day_h)
        cockpit = json.loads(await page.evaluate("JSON.stringify(sim.inspect('aircraft'))"))
        shadows = json.loads(await page.evaluate("JSON.stringify(sim.inspect('shadows'))"))
        await page.evaluate("sim.camera({mode: 'eye'}); sim.pause(false); sim.shiftHours(0)")
        await page.set_viewport_size({"width": 1280, "height": 800})
        await page.wait_for_timeout(500)
        # The heading hold is a program from the examples (programs/autopilot.rs). Engage it on final and let it fly.
        ap_t0 = await page.evaluate("sim.start('final'); sim.scene(false); sim.core.get('tick')")
        await page.wait_for_function(f"sim.core.get('tick') > {ap_t0 + 240}", timeout=60000)
        before = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        await page.evaluate("document.getElementById('programsBtn').dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})); document.getElementById('example-heading_hold').click()")
        await page.wait_for_function("sim.ap().loaded", timeout=60000)
        await page.evaluate("sim.programs.host.engage(sim.programs.own()); document.getElementById('programsBtn').dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))")
        await page.wait_for_function(f"sim.core.get('tick') > {ap_t0 + 240 + 120 * 12}", timeout=120000)
        tape = json.loads(await page.evaluate("JSON.stringify(sim.ap())"))
        after = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        await capture("autopilot.png")
        ap_log = await page.evaluate("sim.log()")
        open(R.out("autopilot-browser.simlog"), "w").write(ap_log)
        await page.evaluate("sim.replay()")
        await page.wait_for_function("sim.mode() === 'stopped'", timeout=120000)
        ap_verdict = await page.evaluate("sim.message()")
        await browser.close()
    server.terminate()
    print(f"browser flight: tick {flight['tick']:.0f}, {flight['indicated_airspeed'] / 0.514444:.0f} kt, "
          f"{flight['altitude_msl'] / 0.3048:.0f} ft MSL, {flight['agl'] / 0.3048:.0f} ft above ground, bank {flight['roll'] * 57.3:.0f} deg, status {flight['status']:.0f}, "
          f"{len(log.splitlines()) - 6} log rows")
    print(f"sky at start: Sun azimuth {sky['sun']['azimuth']:.0f} altitude {sky['sun']['altitude']:.0f}, Moon azimuth {sky['moon']['azimuth']:.0f} altitude {sky['moon']['altitude']:.0f} (degrees, computed in the page from DE440)")
    print("in-page replay:", verdict.splitlines()[0])
    print("layers:", ", ".join(f"{l['id']} ({l['source']})" for l in layers))
    print(f"final approach start: {start['altitude_msl'] / 0.3048:.0f} ft MSL, {start['agl'] / 0.3048:.0f} ft above ground, {start['indicated_airspeed'] / 0.514444:.0f} kt, heading {start['heading'] * 57.29578:.1f}")
    print(f"frames: day +{day_h} h (Sun {max(sun)[0]:.0f} deg), dusk +{dusk_h} h (Sun {min(sun, key=lambda a: abs(a[0] + 3))[0]:.0f} deg), night +{night_h} h (Sun {min(sun)[0]:.0f} deg)")
    print(f"PAPI 16 seen from the start, inboard first: {papi_day['papi']['16']} (day), {papi_night['papi']['16']} (night); {papi_day['lights']} other lights")
    print(f"PAPI 16 from 400 m out on the path: {papi_close['papi']['16']}")
    print(f"PAPI 16 in the rendered frame, one mile out (levels over the ground round each unit; cd towards the eye): day {frame_day}; night {frame_night}")
    print(f"brightness steps by day {papi_day['steps']}, at night {papi_night['steps']}")
    print(f"after {(approach['tick'] - approach_t0) / 120:.0f} s on final: {approach['indicated_airspeed'] / 0.514444:.0f} kt, {approach['vertical_speed'] / 0.3048 * 60:.0f} ft/min, "
          f"{approach['agl'] / 0.3048:.0f} ft above ground; PAPI 16 {papi_later['papi']['16']}")
    print("in-page replay of the approach:", approach_verdict.splitlines()[0])
    ap_off = abs((math.degrees(after["heading"] - tape["heading"]) + 180) % 360 - 180)
    print(f"heading hold in the page: loaded {tape['loaded']}, engaged {tape['on']}, {tape['calls']} calls, last {tape['ms'] * 1000:.0f} microseconds; "
          f"after 12 s heading {math.degrees(after['heading']):.1f} against a target of {math.degrees(tape['heading']):.1f}, bank {math.degrees(after['roll']):+.1f} deg")
    print("in-page replay of the heading hold's flight:", ap_verdict.splitlines()[0])
    print(f"cockpit on final (393 x 852): airframe drawn {cockpit['drawn']} ({cockpit['triangles']} triangles), runway threshold at NDC y {cockpit['thresholdY']:.3f}, "
          f"glareshield sill at {cockpit['sillY']:.3f}; shadows: {shadows['cascades']} cascades of {shadows['size']} from the {shadows['light']}, splits {shadows['splits']} m")
    # The aircraft: drawn around the pilot, the runway clear above its sill on final on a phone held upright; shadows by day.
    assert cockpit["drawn"] and cockpit["view"] == "cockpit" and cockpit["thresholdY"] > cockpit["sillY"] + 0.02, cockpit
    assert shadows["light"] == "sun" and shadows["cascades"] >= 2 and shadows["drawCalls"] > 0, shadows
    assert tape["loaded"] and tape["on"] and tape["calls"] > 100, tape
    # The autopilot now takes an established approach (65 KIAS, flaps 20, trimmed) and not a level 70 kt start. The
    # limit is kept; the measured value is printed. In the node page (test/support/page.mjs) the same 12 s end
    # 1.3 deg off the target with 0.1 deg of bank.
    print(f"autopilot after 12 s: {ap_off:.2f} deg off its heading target (limit 4.0), bank {math.degrees(after['roll']):+.2f} deg (limit 5)")
    # 4 deg: the Tape law has no integral term, and the Cessna's propeller effects and rigging (README, "The Cessna
    # 172P") leave it about 3 deg off its target in steady flight (2 deg was the limit with the old thrust-only model).
    assert ap_off < 4.0 and abs(math.degrees(after["roll"])) < 5, (ap_off, after["roll"])
    assert ap_verdict.startswith("Replay matched"), ap_verdict
    assert not errors, errors
    assert flight["status"] == 0 and flight["contacts"] == 0, "expected to be flying"
    assert verdict.startswith("Replay matched"), verdict
    training = ["energy", "pattern", "approach", "ils"]   # web/training.js TRAINING_LAYERS, off until asked for
    assert [l["id"] for l in layers] == LAYERS + training, layers
    assert [l["on"] for l in layers] == [True] * len(LAYERS) + [False] * len(training), layers
    assert [l["on"] for l in off] == [l != SWITCHED for l in LAYERS] + [False] * len(training), off
    assert start["contacts"] == 0 and start["status"] == 0, "expected to start in the air"
    assert papi_day["papi"]["16"] == ["red", "red", "white", "white"], papi_day
    # The PAPI is the scene's: four housings, each light where it stands (sim.papi(): the true projection, nothing
    # enlarged or spread), measured in the frame the page drew. From the start, a mile out on the path by day: the
    # two units nearest the runway show red and the outer two white, at AC 150/5345-28H Figure 3-1's intensities.
    assert papi_day["housings"] == 12 and len(papi_day["papiUnits"]) == 12, (papi_day["housings"], len(papi_day["papiUnits"]))
    for frame, cds, what in ((frame_day, [15000, 15000, 30000, 30000], "day"), (frame_night, [750, 750, 1500, 1500], "night (5 per cent)")):
        assert [u["colour"] for u in frame] == ["red", "red", "white", "white"] and [u["cd"] for u in frame] == cds, (what, frame)
        assert all(u["x"] is not None for u in frame), (what, "on screen", frame)
        xs = [u["x"] for u in frame]
        gaps = [a - b for a, b in zip(xs, xs[1:])]
        assert all(g > 0 for g in gaps) and max(gaps) - min(gaps) < 0.35 * max(gaps) + 0.2, (what, "left of the runway, outboard to the left, evenly spaced as placed", xs)
        assert max(gaps) < 6, (what, "25 ft at a mile is about 3 px here: nothing spreads the units", gaps)
        assert max(u["red"] for u in frame[:2]) > 25, (what, "the red units show red in the frame", frame)
        assert max(u["peak"] for u in frame[2:]) > 25 and min(u["red"] for u in frame[2:]) < min(u["red"] for u in frame[:2]), (what, "the white units show, and the outer one not red (the inner shares pixels with its red neighbour)", frame)
    # By day in clear air the runway's own lights are off (JO 7110.65 3-4-10) and the PAPI is at full intensity; at night all are lit.
    assert papi_day["steps"]["papi"] == 1 and abs(papi_night["steps"]["papi"] - 0.05) < 1e-6, (papi_day["steps"], papi_night["steps"])
    R.not_yet("the runway and approach circuits off by day and lit at night (JO 7110.65 3-4-10): the lamps carry one circuit step and a night switch per fixture, not steps by system")
    assert approach_log.splitlines()[5].startswith("spawn airborne"), approach_log.splitlines()[5]
    assert approach["status"] == 0, "the approach should still be flying"
    assert approach_verdict.startswith("Replay matched"), approach_verdict
    R.finish()

asyncio.run(main())
