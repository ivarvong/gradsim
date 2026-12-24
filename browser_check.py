"""Fly the real page in headless Chromium, then hand its flight log to the native replay tool.
Run from the repository root: python3 -I browser_check.py [web directory] [--renderer webgl|hero|both]

Under --renderer hero the page draws with the WebGPU renderer (?r=2) on this machine's GPU. Everything that does not
depend on the renderer runs unchanged (the flights, their in-page replays and the logs for the native replay, the sky, the
Tape autopilot); the PAPI (sim.papi(), measured in the frame), the cockpit's sill and threshold, the shadows and the
layer registry are read through the hero's own hooks (lab/hero/gate-hooks.js). What the hero cannot yet be asked
(per-layer toggles of its world parts, render.js's pipeline facts per tier, the circuits' day/night steps) is reported
NOT YET SUPPORTED (exit 3). Logs and frames of a hero run go to out/hero/."""
import asyncio, base64, json, math, os, socket, statistics, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both (gate_renderer.py): the same flights and checks under either renderer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "web")
# The layers each renderer lists (render.js; lab/hero/renderer.js pageSide LAYERS), and the one switched off and on.
LAYERS = (["clouds", "terrain", "scenery", "aircraft", "lights", "shadow"], "scenery") if R.HERO else \
    (["sky", "globe", "terrain", "imagery", "landcover", "water", "roads", "runways", "markings", "lights", "night", "clouds", "objects"], "markings")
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
PIXELS = """async ([a, b, probe]) => {
  const read = async (url) => { const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const A = await read(a), B = b ? await read(b) : null, W = A.width, H = A.height;
  let changed = 0, warmA = 0, warmB = 0;
  for (let y = Math.floor(H * 0.47); y < H; y++) for (let x = 0; x < W; x++) {
    const k = 4 * (y * W + x);
    const warm = (d) => d[k] > 70 && d[k] > d[k + 2] + 25;          // a lit point: bright and warmer than blue
    if (warm(A.data)) warmA++;
    if (B) { if (warm(B.data)) warmB++; if (Math.abs(A.data[k] - B.data[k]) + Math.abs(A.data[k + 1] - B.data[k + 1]) + Math.abs(A.data[k + 2] - B.data[k + 2]) > 24) changed++; }
  }
  const at = (d, [x, y]) => { const k = 4 * (Math.round(y) * W + Math.round(x)); return [d.data[k], d.data[k + 1], d.data[k + 2]]; };
  return { changed, warmA, warmB, probeA: probe ? at(A, probe) : null, probeB: probe && B ? at(B, probe) : null };
}"""

# Registration: where our markings layer paints white (bright with it, changed without it), is the photograph
# under them (markings off) brighter than the runway around them? A misregistered photo puts its paint elsewhere.
PAINT = """async ([withPaint, photoOnly, bare]) => {
  const read = async (url) => { const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
  const A = await read(withPaint), B = await read(photoOnly), C = await read(bare);
  const lum = (d, k) => 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2];
  let paint = 0, paintN = 0, rest = 0, restN = 0, changedImagery = 0;
  for (let k = 0; k < A.length; k += 4) {
    const a = lum(A, k), b = lum(B, k), c = lum(C, k);
    if (Math.abs(b - c) > 24) changedImagery++;
    if (a > 150 && a - c > 60) { paint += b; paintN++; }
    else if (a < 110 && Math.abs(a - c) > 3) { rest += b; restN++; }
  }
  return { paintPhoto: paint / Math.max(paintN, 1), runwayPhoto: rest / Math.max(restN, 1), paintPixels: paintN, changedImagery };
}"""
# Soft cloud edges: in the sky (upper part of the frame), the steepest step between neighbouring pixels. A
# posterised or hard-edged cloud layer has steps of tens of levels along its outlines; soft volumes do not.
EDGES = """async (url) => {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const g = c.getContext("2d"); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data, W = c.width, H = c.height;
  const lum = (x, y) => { const k = 4 * (y * W + x); return 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]; };
  const steps = [];
  // The sky away from the HUD text (top left) and the power lever (right): x from 25 to 75 %, y from 8 to 40 %.
  for (let y = Math.floor(H * 0.08); y < H * 0.4; y++) for (let x = Math.floor(W * 0.25); x < W * 0.75; x++) steps.push(Math.max(Math.abs(lum(x + 1, y) - lum(x, y)), Math.abs(lum(x, y + 1) - lum(x, y))));
  steps.sort((a, b) => a - b);
  return { p999: steps[Math.floor(steps.length * 0.999)], p99: steps[Math.floor(steps.length * 0.99)] };
}"""

# The world's layers are checked from a fixed camera, not from where the approach flight happened to end: that end moved
# with the flight model (HANDOFF, item 19: the derived engine ended it 3 deg left and 14 ft higher, Rye Lake's one probe
# point left the screen and the check read Wooley Pond behind trees), so these facts were about the dynamics, not the
# renderer. The pose is near where the 9 s hands-off approach on final to runway 16 ends (41.0897, -73.7223, 362 ft
# above the ground in the 2026-11-29 runs), looking down the approach (150 deg true, 4 deg down) with Rye Lake filling
# the lower right. The flight is restarted and paused at tick 0 first, so the clouds' drift and the waves' phase (both
# run on the simulation's seconds, not the date) are the same every run.
WORLD_POSE = {"lat": 41.0897, "lon": -73.7223, "agl": 110, "heading": 150, "pitch": -4}
# The reservoir is checked at its own instant, CHOSEN with the Sun out of the picture: 2026-11-29 20:00Z (3 pm EST),
# Sun azimuth 226, altitude 13: 76 deg right of the view, so neither its glint nor the bright sky round it is what the
# water mirrors. At the day frame's noon the Sun (azimuth 181, 27 deg) stands 31 deg off the view axis, and a fifth of
# the lake is glint (HANDOFF, item 17).
WATER_TIME = "2026-11-29T20:00:00Z"
WATER_BODY = "Rye Lake"
# The scene alone (no instruments or HUD on top), read back in the same task as the frame is drawn.
SCENE = "(() => { sim.capture(); return document.getElementById('scene').toDataURL('image/png'); })()"
# The reservoir, over its projected interior (sim.debug('water', 'outline'): the body's triangles as drawn), eroded by
# `erode` pixels away from the shore (the lighter shallows, the shore's trees standing over the water, the photo's
# registration). Pixels brighter than the sky's median (the band the cloud-edge check reads) are left out as glint: a
# water surface without the Sun's highlight mirrors at most the sky's light (Fresnel below 1) plus a dark body, so a
# pixel above the sky's own luminance carries a specular highlight. Statistics over what remains.
RESERVOIR = """async ([on, off, tris, erode]) => {
  const read = async (url) => { const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
  const A = await read(on), B = await read(off), W = A.width, H = A.height;
  const mc = document.createElement("canvas"); mc.width = W; mc.height = H;
  const mg = mc.getContext("2d"); mg.fillStyle = "#fff"; mg.beginPath();
  for (const [x0, y0, x1, y1, x2, y2] of tris) { mg.moveTo(x0, y0); mg.lineTo(x1, y1); mg.lineTo(x2, y2); mg.closePath(); }
  mg.fill();
  const md = mg.getImageData(0, 0, W, H).data;
  let m = new Uint8Array(W * H);
  for (let k = 0; k < W * H; k++) m[k] = md[4 * k + 3] === 255 ? 1 : 0;
  const filled = m.reduce((a, b) => a + b, 0);
  const erodeAlong = (src, dx, dy) => { const o = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = src[y * W + x];
      for (let d = 1; d <= erode && v; d++) for (const s of [-d, d]) { const xx = x + s * dx, yy = y + s * dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H || !src[yy * W + xx]) v = 0; }
      o[y * W + x] = v; } return o; };
  m = erodeAlong(erodeAlong(m, 1, 0), 0, 1);
  const lum = (d, q) => 0.2126 * d[q] + 0.7152 * d[q + 1] + 0.0722 * d[q + 2];
  const skyL = [];
  for (let y = Math.floor(H * 0.08); y < H * 0.4; y++) for (let x = Math.floor(W * 0.25); x < W * 0.75; x++) skyL.push(lum(A.data, 4 * (y * W + x)));
  const med = (a) => a.length ? Float64Array.from(a).sort()[a.length >> 1] : null;
  const pct = (a, p) => a.length ? Float64Array.from(a).sort()[Math.min(a.length - 1, Math.floor(a.length * p))] : null;
  const sky = med(skyL), diff = [], br = [], on3 = [[], [], []], off3 = [[], [], []];
  let interior = 0, changed = 0;
  for (let k = 0; k < W * H; k++) {
    if (!m[k]) continue;
    interior++;
    const q = 4 * k, d = Math.abs(A.data[q] - B.data[q]) + Math.abs(A.data[q + 1] - B.data[q + 1]) + Math.abs(A.data[q + 2] - B.data[q + 2]);
    diff.push(d); if (d > 30) changed++;
    if (lum(A.data, q) > sky) continue;
    br.push(A.data[q + 2] - A.data[q]);
    for (let c = 0; c < 3; c++) { on3[c].push(A.data[q + c]); off3[c].push(B.data[q + c]); }
  }
  return { filled, interior, drawn: interior ? changed / interior : 0, diff: med(diff), sky: Math.round(sky), kept: br.length,
    glint: interior ? 1 - br.length / interior : 0, blueMinusRed: med(br), blueMinusRedP10: pct(br, 0.1), on: on3.map(med), off: off3.map(med) };
}"""

async def surroundings(page, day_h, night_h, timing=0):
    """Water, roads, land cover and night lights: each draws. With `timing` (SIM_FRAME_COST=<rounds>), also what each costs."""
    cap = lambda: page.evaluate("sim.capture()")
    inspect = lambda layer: page.evaluate(f"JSON.stringify(sim.inspect('{layer}'))")
    out = {"layers": {}}
    await page.evaluate("sim.start('final'); sim.pause(true)")
    await page.evaluate("(p) => sim.pose(p)", WORLD_POSE)
    # The reservoir: drawn (its interior changes with the layer) and water-coloured (bluer than red).
    await page.evaluate(f"sim.setTime('{WATER_TIME}')")
    out["water_settled"] = await page.evaluate("sim.settle(60000)")
    wet = await page.evaluate(SCENE)
    open(os.path.join(ROOT, "out", "world-water.png"), "wb").write(base64.b64decode(wet.split(",")[1]))
    await page.evaluate("sim.layer('water', false)")
    dry = await page.evaluate(SCENE)
    await page.evaluate("sim.layer('water', true)")
    body = [b for b in await page.evaluate("sim.debug('water', 'outline')") if b["name"] == WATER_BODY]
    assert len(body) == 1, ("one water body named " + WATER_BODY, len(body))
    water = json.loads(await inspect("water"))
    out["water"] = {"name": WATER_BODY, **await page.evaluate(RESERVOIR, [wet, dry, body[0]["tris"], 8]), "triangles": water["triangles"], "vertices": water["vertices"]}
    await page.evaluate(f"sim.shiftHours({day_h})")
    out["settled"] = await page.evaluate("sim.settle(60000)")
    day = await cap()
    open(os.path.join(ROOT, "out", "world-day.png"), "wb").write(base64.b64decode(day.split(",")[1]))
    for layer in ("imagery", "roads", "landcover", "clouds", "objects"):
        # Land cover acts on the ground (the photo's season, its grain, the procedural fallback); the measured trees
        # now stand on that ground and hide most of it on final, so its frames are taken with the trees off.
        ref = day
        if layer == "landcover":
            await page.evaluate("sim.layer('objects', false)")
            ref = await cap()
        await page.evaluate(f"sim.layer('{layer}', false)")
        px = await page.evaluate(PIXELS, [ref, await cap(), None])
        await page.evaluate(f"sim.layer('{layer}', true); sim.layer('objects', true)")
        out[layer] = {"changed": px["changed"]}
    out["roads"].update(json.loads(await inspect("roads")))
    out["imagery"].update(json.loads(await inspect("imagery")))
    out["objects"].update(json.loads(await inspect("objects")))
    # Measured with the instruments off: the flight display's bank scale stands in the middle of the sky (README, "The
    # interface"); the fact is about the clouds' edges, as before.
    await page.evaluate("sim.instruments(false)")
    out["cloud_edges"] = await page.evaluate(EDGES, await cap())
    await page.evaluate("sim.instruments(true)")
    # The light pipeline: what this browser gave it, and each quality tier draws.
    out["pipeline"] = {}
    for tier in ("low", "medium", "high"):
        await page.evaluate(f"sim.tier('{tier}')")
        frame = await cap()
        out["pipeline"][tier] = json.loads(await inspect("pipeline"))
        out["pipeline"][tier]["clouds"] = json.loads(await inspect("clouds"))
        out["pipeline"][tier]["changed_vs_high"] = (await page.evaluate(PIXELS, [day, frame, None]))["changed"]
    out["night_day"] = json.loads(await inspect("night"))
    await page.evaluate(f"sim.shiftHours({night_h})")
    night = await cap()
    open(os.path.join(ROOT, "out", "world-night.png"), "wb").write(base64.b64decode(night.split(",")[1]))
    out["night"] = json.loads(await inspect("night"))
    await page.evaluate("sim.layer('night', false)")
    dark = await cap()
    await page.evaluate("sim.layer('night', true)")
    px = await page.evaluate(PIXELS, [night, dark, None])
    out["night"].update({"warm_on": px["warmA"], "warm_off": px["warmB"]})
    out["counts"] = {k: json.loads(await inspect(k)) for k in ("terrain", "imagery", "water", "roads", "night", "clouds", "objects")}
    if timing:
        # Frame cost on this machine's software renderer (SwiftShader): the median interval between animation
        # frames with the scene drawing and the camera still, with everything on and with each new layer off,
        # measured alternately, `timing` rounds. Only the differences mean anything, and only roughly: a GPU's costs differ.
        frames = """async (n) => { const t = []; let last = performance.now();
          for (let k = 0; k < n; k++) { await new Promise((r) => requestAnimationFrame(r)); const now = performance.now(); t.push(now - last); last = now; }
          t.sort((a, b) => a - b); return t[n >> 1]; }"""
        await page.evaluate("sim.scene(true)")
        for h, label in ((day_h, "day"), (night_h, "night")):
            await page.evaluate(f"sim.shiftHours({h})")
            await page.evaluate(frames, 3)
            cost, bases = {}, []
            for layer in ("landcover", "water", "roads", "night"):
                diffs = []
                for _ in range(timing):
                    on = await page.evaluate(frames, 7)
                    await page.evaluate(f"sim.layer('{layer}', false)")
                    off = await page.evaluate(frames, 7)
                    await page.evaluate(f"sim.layer('{layer}', true)")
                    diffs.append(on - off); bases.append(on)
                cost[layer] = (statistics.median(diffs), min(diffs), max(diffs))
            out["layers"][label] = {"all_ms": statistics.median(bases), "cost_ms": cost}
        await page.evaluate("sim.scene(false)")
    await page.evaluate("sim.shiftHours(0); sim.pose(null); sim.pause(false)")
    return out

# Runway 16's PAPI in a captured frame: for each unit (sim.papi(): where the scene put its light, in CSS pixels),
# the brightest and the most red-dominant pixel within 3 px against the median of the ring 9 to 16 px out.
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
        # Software WebGL: slow, so physics runs with the scene off and frames are captured one at a time.
        browser = await R.launch(p)
        page = await browser.new_page(viewport={"width": 390, "height": 760}, device_scale_factor=1)
        page.set_default_timeout(60000)
        # The page's clock is pinned (Date only; timers and animation frames run): the sky, the clouds' drift and the
        # season, and with them every frame below, were the wall clock's, so a fact about the picture held at one hour
        # or season and failed at another (HANDOFF, item 17). The checks' thresholds were set and last passed in late
        # November 2026; CHOSEN: noon UTC on the handoff's day. One fact still depends on the date: the land cover's
        # change (the season model; under 5000 pixels in June and September). The reservoir is checked from a fixed
        # camera at its own instant (WORLD_POSE, WATER_TIME), not from the approach's end at the day frame's noon.
        await page.clock.set_fixed_time(CLOCK)
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        # Under hero the shadows' draw calls (checked below) come from the page's own GPU counters, which only ?count=1 installs
        # (lab/hero/gate-hooks.js): without it inspect('shadows').drawCalls is null and the comparison raises.
        await page.goto(R.url(f"http://127.0.0.1:{port}/index.html?mode=flight{'&count=1' if R.HERO else ''}"))
        await page.wait_for_function("window.sim !== undefined", timeout=180000 if R.HERO else 60000)
        await R.require(page)
        # The checks of the world's layers read pixels of the outside view: from the pilot's eye with no airframe drawn
        # (the cockpit view's glareshield and sill cover the lower part of the frame); the cockpit is checked on its own below.
        await page.evaluate("sim.camera({mode: 'eye'})")
        async def capture(name, hours=0, papi=False):
            await page.evaluate(f"sim.shiftHours({hours})")
            # The hero's picture converges over frames (its targets are rebuilt after a resize, then the exposure and the
            # temporal antialiasing settle): the first frame after a change of size and hour is not the one a pilot sees.
            # So the frames that are measured are drawn until settled, the flight held still (as cockpit_check.py does).
            if R.HERO and papi:
                await page.evaluate("sim.pause(true); sim.scene(true); sim.settle(20000)")
                await page.wait_for_timeout(1500)
            url = await page.evaluate("sim.capture()")
            R.save_png(url, R.out(name))
            seen = json.loads(await page.evaluate(PAPI_FRAME, url)) if papi else None
            if R.HERO and papi: await page.evaluate("sim.scene(false); sim.pause(false)")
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
        await page.evaluate(f"sim.layer('{LAYERS[1]}', false)")
        off = json.loads(await page.evaluate("JSON.stringify(sim.layers())"))
        await page.evaluate(f"sim.layer('{LAYERS[1]}', true)")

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
        # The photograph's paint against ours, 400 m out on the path: markings on; off with the photo; off without it.
        # Paused: the three frames are compared pixel by pixel, and the start on final now descends on the glide path at
        # 65 KIAS (it used to hang level), so between unpaused captures the runway moved under the comparison and
        # everything that moved counted as "paint" (20,153 pixels at a ratio of 1.38, against about 8,500 at 1.55).
        if R.HERO:
            paint = None
            R.not_yet("the runway markings' registration against the photograph (markings and imagery are not layers the hero renderer can switch off: world/ parts are chosen at load, ?world= / ?noworld=)")
        else:
            await page.evaluate(f"sim.pause(true); sim.shiftHours({day_h}); sim.layer('clouds', false); sim.layer('objects', false)")
            paint_on = await page.evaluate("sim.capture()")
            await page.evaluate("sim.layer('markings', false)")
            photo_only = await page.evaluate("sim.capture()")
            await page.evaluate("sim.layer('imagery', false)")
            bare = await page.evaluate("sim.capture()")
            await page.evaluate("sim.layer('imagery', true); sim.layer('markings', true); sim.layer('clouds', true); sim.layer('objects', true); sim.shiftHours(0); sim.pause(false)")
            paint = await page.evaluate(PAINT, [paint_on, photo_only, bare])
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
        # The world around the airport, checked from a fixed camera (WORLD_POSE) with the flight paused, so that frames
        # with a layer on and off are taken from exactly the same place, and the place does not depend on the flight.
        if R.HERO:
            world = None
            for what in ("Rye Lake drawn and water-coloured (needs the water part switchable and sim.debug('water', 'outline'))", "roads and land cover change the frame",
                         "night lights appear at night", "clouds' soft edges and their change", "trees and buildings from the lidar product (inspect 'objects')",
                         "imagery streamed to the finest level (inspect 'imagery')", "render.js's pipeline facts per quality tier (MSAA, bloom levels, cloud targets)"):
                R.not_yet(f"surroundings: {what}")
        else:
            world = await surroundings(page, day_h, night_h, timing=int(os.environ.get("SIM_FRAME_COST", "0")))
        # The cockpit on final, a phone held upright: the airframe is drawn and the runway threshold stands clear above
        # the glareshield's sill (layers/aircraft.js); by day the objects and the aircraft cast shadows (gfx/shadow.js).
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
        # The autopilot is a Tape program run in the page by Tape's own host. Engage it on final and let it fly.
        ap_t0 = await page.evaluate("sim.start('final'); sim.scene(false); sim.core.get('tick')")
        await page.wait_for_function(f"sim.core.get('tick') > {ap_t0 + 240}", timeout=60000)
        before = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
        await page.evaluate("sim.autopilot()")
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
    if world:
        w = world["water"]
        print(f"water: {w['triangles']} triangles; {w['name']} from {WORLD_POSE} at {WATER_TIME}: {w['interior']} interior pixels ({w['filled']} before erosion), "
              f"{w['drawn']:.3f} change with the layer (median {w['diff']} levels); {w['glint']:.3f} above the sky's median luminance {w['sky']} left out; "
              f"blue minus red median {w['blueMinusRed']} (10th percentile {w['blueMinusRedP10']}); median {w['on']} with the layer, {w['off']} without")
        print(f"roads: {world['roads']['lines']} lines, {world['roads']['vertices']} vertices, {world['roads']['changed']} pixels change; "
              f"land cover: {world['landcover']['changed']} pixels change")
        print(f"night: {world['night']['road']} road and {world['night']['town']} town lights, on {world['night']['on']:.2f} at night and {world['night_day']['on']:.2f} by day; "
              f"warm lit pixels {world['night']['warm_on']} with the layer, {world['night']['warm_off']} without")
        print(f"clouds: {world['clouds']['changed']} pixels change, steepest steps in the sky (99th, 99.9th percentile) {world['cloud_edges']['p99']:.0f}, {world['cloud_edges']['p999']:.0f} levels; "
              f"trees and buildings: {world['objects']['changed']} pixels change ({world['objects']['trees']} measured trees, {world['objects']['buildings']} buildings, {world['objects']['treesDrawn']} drawn)")
        im = world["imagery"]
        print(f"imagery: {im['changed']} pixels change; {im['resident']} tiles resident (finest level {im['finestResident']}), {im['downloadedBytes']} bytes fetched, settled {world['settled']}; "
              f"400 m out, the photo under our markings' paint {paint['paintPhoto']:.0f} against {paint['runwayPhoto']:.0f} on the rest of the runway ({paint['paintPixels']} paint pixels); the photo changes {paint['changedImagery']} pixels there")
        for tier, d in world["pipeline"].items():
            print(f"pipeline {tier}: {d['format']}, {d['samples']}x MSAA, scene {d['scene'][0]}x{d['scene'][1]}, bloom levels {len(d['bloom'])}, {d['passes']} full-screen passes after the scene; "
                  f"exposure {d['exposure']:.3g} per cd/m2, horizontal illuminance {d['light']['horizontal']:.0f} lux; {d['changed_vs_high']} pixels differ from high; clouds {d['clouds']['mode']} {d['clouds'].get('target')}")
        for label, t in world["layers"].items():
            print(f"software-rendered frame interval ({label}, SwiftShader): {t['all_ms']:.0f} ms; each layer on minus off, median (range): " + ", ".join(f"{k} {m:+.0f} ms ({lo:+.0f} to {hi:+.0f})" for k, (m, lo, hi) in t["cost_ms"].items()))
        for k, v in world.get("counts", {}).items():
            print(f"  {k}: " + ", ".join(f"{a} {b}" for a, b in v.items() if a != "probes"))
    ap_off = abs((math.degrees(after["heading"] - tape["heading"]) + 180) % 360 - 180)
    print(f"Tape autopilot in the page: loaded {tape['loaded']}, engaged {tape['on']}, {tape['calls']} calls, last {tape['micros']:.0f} microseconds; "
          f"after 12 s heading {math.degrees(after['heading']):.1f} against a target of {math.degrees(tape['heading']):.1f}, bank {math.degrees(after['roll']):+.1f} deg")
    print("in-page replay of the autopilot flight:", ap_verdict.splitlines()[0])
    ob = world["counts"].get("objects", {}) if world else {}
    print(f"cockpit on final (393 x 852): airframe drawn {cockpit['drawn']} ({cockpit['triangles']} triangles), runway threshold at NDC y {cockpit['thresholdY']:.3f}, "
          f"glareshield sill at {cockpit['sillY']:.3f}; shadows: {shadows['cascades']} cascades of {shadows['size']} from the {shadows['light']}, splits {shadows['splits']} m")
    if world: print(f"objects: {ob.get('nearTrees')} trees as meshes, {ob.get('impostorTrees')} as impostors, derived beyond the window {ob.get('derived')}, "
          f"tile buildings {(ob.get('wideBuildings') or {}).get('rects')} parts drawn {(ob.get('wideBuildings') or {}).get('drawn')}")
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
    assert [l["id"] for l in layers] == LAYERS[0] + training, layers
    assert [l["on"] for l in layers] == [True] * len(LAYERS[0]) + [False] * len(training), layers
    assert [l["on"] for l in off] == [l != LAYERS[1] for l in LAYERS[0]] + [False] * len(training), off
    # The reservoir, over its interior (RESERVOIR): in view, drawn (the median pixel changes with the layer by more than 30
    # levels, the threshold the single probe pixel had, i.e. at least half the interior changes), most of it not glint,
    # and water-coloured (the median pixel bluer than red by more than 10 levels, the probe's threshold; the glint
    # alternative the probe had is gone: glint pixels are left out instead).
    if world:
        w = world["water"]
        assert w["interior"] > 20000, ("the reservoir should be in view", w)
        assert w["diff"] > 30 and w["drawn"] > 0.5, ("the reservoir should be drawn", w)
        assert w["kept"] > 0.5 * w["interior"], ("the reservoir should be mostly free of glint at this instant", w)
        assert w["blueMinusRed"] > 10, ("the reservoir should be water-coloured", w)
        assert world["roads"]["changed"] > 500 and world["landcover"]["changed"] > 5000, world
        assert world["clouds"]["changed"] > 1000 and world["objects"]["changed"] > 200, (world["clouds"], world["objects"])
        # Imagery: it changes the ground, it streamed down to the finest level near the runway, and its paint is where ours is.
        # (Level 7 on final; since slice 8 level 8 covers the runways, and tiles streamed 400 m out may still be cached.)
        assert world["settled"] and world["imagery"]["changed"] > 5000 and world["imagery"]["finestResident"] >= 7 and world["imagery"]["failed"] == 0, world["imagery"]
        assert paint["paintPixels"] > 500 and paint["paintPhoto"] > 1.4 * paint["runwayPhoto"], paint
        # Clouds: soft edges (no step between neighbouring sky pixels of more than 40 levels in a thousand).
        assert world["cloud_edges"]["p999"] < 40, world["cloud_edges"]
        # Trees and buildings only from the lidar product: what is drawn is what was measured.
        assert world["objects"]["measured"] and world["objects"]["loaded"] and world["objects"]["buildings"] > 1000 and world["objects"]["trees"] > 50000, world["objects"]
        P = world["pipeline"]
        assert P["high"]["hdr"] and P["high"]["format"] == "RGBA16F" and P["high"]["samples"] == 4 and len(P["high"]["bloom"]) == 6, P["high"]
        # medium (phones): 2x MSAA since 29 November, its 4x samples' memory spent on the photo cache (README, "The phone's picture").
        assert P["low"]["samples"] == 0 and not P["low"]["bloom"] and P["medium"]["samples"] == 2, P
        sc = lambda t: P[t]["scene"]
        assert P["high"]["clouds"]["mode"] == "volume" and P["high"]["clouds"]["target"] == [round(sc("high")[0] * 0.5), round(sc("high")[1] * 0.5)], P["high"]["clouds"]
        assert P["medium"]["clouds"]["mode"] == "volume" and P["medium"]["clouds"]["target"] == [max(16, round(sc("medium")[0] * 0.25)), max(16, round(sc("medium")[1] * 0.25))], P["medium"]["clouds"]
        assert P["low"]["clouds"]["mode"] == "sheet", P["low"]["clouds"]
        assert P["high"]["gridFitError"] < 0.01 and 1e4 < P["high"]["light"]["horizontal"] < 1.2e5, P["high"]
        assert world["night_day"]["on"] == 0 and world["night"]["on"] == 1, world
        assert world["night"]["warm_on"] > world["night"]["warm_off"] + 100, ("lights should appear at night", world["night"])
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
    if R.HERO:
        assert papi_day["steps"]["papi"] == 1 and abs(papi_night["steps"]["papi"] - 0.05) < 1e-6, (papi_day["steps"], papi_night["steps"])
        R.not_yet("the runway and approach circuits off by day and lit at night (JO 7110.65 3-4-10): the hero's lamps carry one circuit step and a night switch per fixture, not render.js's steps by system")
    else:
        assert papi_day["steps"]["runway"] == 0 and papi_day["steps"]["approach"] == 0 and papi_day["steps"]["papi"] == 1, papi_day["steps"]
        assert papi_night["steps"]["runway"] > 0 and abs(papi_night["steps"]["papi"] - 0.05) < 1e-6, papi_night["steps"]
    assert approach_log.splitlines()[5].startswith("spawn airborne"), approach_log.splitlines()[5]
    assert approach["status"] == 0, "the approach should still be flying"
    assert approach_verdict.startswith("Replay matched"), approach_verdict
    R.finish()

asyncio.run(main())
