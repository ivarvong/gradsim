"""The cockpit in headless Chromium at phone and desktop sizes: the instruments read what the snapshot says, the
controls are thumb-sized and uncovered, the runway is clear in portrait, orientation changes without a reload, and
the panel's drawing cost. Saves screenshots to shots/. Run from the repository root: python3 -I cockpit_check.py"""
import asyncio, json, math, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both (gate_renderer.py): the same checks under either renderer

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
SHOTS = os.path.join(ROOT, "shots", "hero") if R.HERO else os.path.join(ROOT, "shots")
KT, FT = 1852 / 3600, 0.3048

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

def overlaps(a, b):
    return a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"]

# Rectangles the page paints or the pilot touches, read from the live page.
GEOMETRY = """() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { id: el.id, x: b.x, y: b.y, w: b.width, h: b.height }; };
  const visible = (el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed" && getComputedStyle(el.parentElement).display !== "none";
  // The controls (README, "The interface"): Menu and AP, Systems and Pause at the top; the brake and the four flap detents
  // under the left thumb; the trim rocker's two halves under the right (the throttle lever is the layout's).
  // The brake, the flaps, the trim rocker and the lever are a finger's: with a keyboard or a controller (sim.hands()
  // "keys") the page hides them, so only the four at the top are found here.
  const buttons = [...document.querySelectorAll("#quick button, #topright button, #thumbs button, #trims button")].filter((b) => !b.hidden && b.offsetParent !== null).map(r);
  const cockpit = [...document.querySelectorAll("#cockpit button")].filter((b) => getComputedStyle(b.parentElement).display !== "none").map(r);
  const l = sim.layout();
  return { buttons, cockpit, layout: l, hands: sim.hands(), inst: { w: document.getElementById("inst").width, h: document.getElementById("inst").height },
           viewport: { w: innerWidth, h: innerHeight }, scroll: [scrollX, scrollY], zoom: visualViewport ? visualViewport.scale : 1 };
}"""

# The view the page starts in, the fraction of the viewport its airframe leaves to the world (sim.coverage), and the share
# of pixel rows from the top of the screen to the button row in which the frame (scene and HUD) has texture: a luminance
# spread over 6 levels across the row's middle 90 % (a blank panel or a void is flat).
COMPOSITION = """async () => {
  const url = sim.capture(), img = new Image(); img.src = url; await img.decode();
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const g = c.getContext("2d"); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data, k = c.width / innerWidth;
  const bottom = Math.floor(sim.layout().thumbs.y * k);     // down to the thumb row (the quick buttons are at the top now)
  let world = 0;
  for (let y = 0; y < bottom; y++) {
    let lo = 255, hi = 0;
    for (let x = Math.floor(c.width * 0.05); x < c.width * 0.95; x += 2) { const i = 4 * (y * c.width + x); const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; lo = Math.min(lo, l); hi = Math.max(hi, l); }
    if (hi - lo > 6) world++;
  }
  return JSON.stringify({ view: sim.camera().mode, coverage: sim.coverage(), worldRows: world / bottom });
}"""

def check_geometry(name, g, portrait):
    l = g["layout"]
    items = list(l["items"].items())
    if l["kind"] == "panel3d":
        assert not items, (name, "the 3D panel is the instrument; the overlay stays clear of it", items)
    else:
        assert items, f"{name}: no instruments (the flight display or the dials)"
    # Whose hands (fly.js handsAfter; before any input a coarse pointer is a finger): a finger has all eleven buttons and
    # the lever; the keys have the four at the top and nothing over the panel. Was 11 everywhere.
    touch = g["hands"] == "touch"
    assert len(g["buttons"]) == (11 if touch else 4), (name, g["hands"], g["buttons"])
    for b in g["buttons"]:
        assert b["w"] >= 44 and b["h"] >= 44, f"{name}: button {b['id']} is {b['w']:.0f} x {b['h']:.0f}, under 44 pt"
        assert 0 <= b["x"] and b["x"] + b["w"] <= g["viewport"]["w"] and 0 <= b["y"] and b["y"] + b["h"] <= g["viewport"]["h"], (name, b)
    # The old cockpit row is never shown: its switches are on the Systems sheet, the flaps a selector in the thumb row.
    assert len(g["cockpit"]) == 0, (name, g["cockpit"])
    for b in g["cockpit"]:
        assert b["w"] >= 44 and b["h"] >= 44, f"{name}: button {b['id']} is {b['w']:.0f} x {b['h']:.0f}, under 44 pt"
    # The lever is drawn (and takes a touch) only for a finger: with the keys it is not a control on the screen.
    controls = g["buttons"] + g["cockpit"] + ([dict(l["lever"], id="lever")] if touch else [])
    for i, a in enumerate(controls):
        for c in controls[i + 1:]:
            assert not overlaps(a, c), f"{name}: {a['id']} overlaps {c['id']}"
    for iid, r in items:
        for c in controls:
            assert not overlaps(r, c), f"{name}: instrument {iid} covers {c['id']}"
    if portrait:
        for iid, r in items:
            assert not overlaps(r, l["runway"]), f"{name}: instrument {iid} covers the runway region"
        for c in controls:
            assert not overlaps(c, l["runway"]), f"{name}: {c['id']} covers the runway region"
    assert g["scroll"] == [0, 0] and g["zoom"] == 1, (name, g["scroll"], g["zoom"])

# Runway 16's PAPI in the rendered frame. sim.papi() says where the scene put each unit's light (its true
# projection: nothing is moved or enlarged) and what colour it sent this eye; the frame is then measured there.
# The ring (9 to 16 px out) is what stands behind the light: when it is the glareshield (dark on the cowling, or
# the lit grey pad, warm, under the sky's luminance) a red or white core inside 6 px is the bug, a light painted
# on the dash. Otherwise the light must be in the picture: `peak` is the brightest pixel within 3 px, `red` the
# most red-dominant one, each against the ring's median. CSS pixels in the unit, framebuffer pixels in the sample.
DASH = """async () => {
  const url = sim.capture(), img = new Image(); img.src = url; await img.decode();
  const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
  const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data, k = c.width / innerWidth;
  const at = (x, y) => { const i = 4 * (y * c.width + x); return [d[i], d[i + 1], d[i + 2]]; };
  const out = [];
  // The compass's case on the glareshield (layers/aircraft.js inspect, NDC): its card has white graduations of its own.
  const cb = sim.inspect("aircraft").compass;
  const behindCompass = (u) => { if (!cb) return false; const nx = u.x / innerWidth * 2 - 1, ny = 1 - u.y / innerHeight * 2, m = 32 / innerHeight; return nx > cb.x0 - m && nx < cb.x1 + m && ny > cb.y0 - m && ny < cb.y1 + m; };
  // Under hero the airframe's own outline (inspect's edge: the glareshield's lip or the cowl, NDC) says whether a unit is
  // behind it. The ring's colour cannot: that renderer's winter grass is the lit pad's warm grey (three units out in the
  // world, 90 px above the glareshield, were taken for units on it).
  const edge = sim.renderer() === "hero" ? sim.inspect("aircraft").edge ?? [] : null;
  const behindEdge = (u) => { const nx = u.x / innerWidth * 2 - 1, ny = 1 - u.y / innerHeight * 2;
    return edge.some((a, i) => { const b = edge[i + 1]; if (!b || nx < Math.min(a.x, b.x) || nx > Math.max(a.x, b.x) || a.x === b.x) return false;
      return ny <= a.y + (b.y - a.y) * (nx - a.x) / (b.x - a.x); }); };
  const median = (a) => a.sort((p, q) => p - q)[a.length >> 1] ?? 0;
  for (const u of sim.papi().filter((u) => u.end === "16" && u.x !== null)) {
    const x = Math.round(u.x * k), y = Math.round(u.y * k);
    let ring = 0, ringN = 0, hot = 0, ringHot = 0, peak = 0, red = -255;
    const ringL = [], ringR = [];
    for (let dy = -16; dy <= 16; dy++) for (let dx = -16; dx <= 16; dx++) {
      const px = x + dx, py = y + dy;
      if (px < 0 || py < 0 || px >= c.width || py >= c.height) continue;
      const [r, gc, b] = at(px, py), rad = Math.hypot(dx, dy);
      if (rad >= 9 && rad <= 16) {
        ringN++;
        const l = 0.2126 * r + 0.7152 * gc + 0.0722 * b;
        ringL.push(l); ringR.push(r - Math.max(gc, b));
        // The glareshield is a dark pad, grey and warm under the sun, and still not the sky.
        if (l < 48 || (l < 160 && r > b + 6)) ring++;
      }
      // A lamp's core is a spot: red or white within 6 px and none of it out in the ring. The cowling ahead of the
      // glareshield is white paint in sunlight, a band that runs on through the ring; that is not a lamp.
      const lit = (r > 170 && r > gc * 2 && r > b * 2) || (r > 220 && gc > 200 && b > 170);
      if (rad <= 6 && lit) hot++;
      if (rad >= 9 && rad <= 16 && lit) ringHot++;
      if (rad <= 3) { peak = Math.max(peak, 0.2126 * r + 0.7152 * gc + 0.0722 * b); red = Math.max(red, r - Math.max(gc, b)); }
    }
    out.push({ x: u.x, y: u.y, colour: u.colour, cd: Math.round(u.cd), distance: Math.round(u.distance), onDash: edge ? behindEdge(u) : ringN > 20 && ring / ringN > 0.75,
      hot: ringHot > 0 ? 0 : hot, core: hot, ringHot, compass: behindCompass(u), peak: Math.round(peak - median(ringL)), red: Math.round(red - median(ringR)) });
  }
  return JSON.stringify({ view: sim.camera().mode, units: out });
}"""

def check_papi(name, sixteen, probe):
    """Four units where they stand, two red and two white from the start on the path, and each one in the frame:
    a light where the world shows through, nothing where the airframe is in front of it."""
    assert len(sixteen) == 4 and [u["colour"] for u in sixteen] == ["red", "red", "white", "white"], (name, sixteen)
    # AC 150/5345-28H Figure 3-1: 15,000 cd red in the beam's centre, white twice that, at the setting the hour asks
    # for (this check flies at the wall clock's light): all of it by day, 5 per cent at night.
    cds = [round(u["cd"]) for u in sixteen]
    assert cds[0] == cds[1] and cds[2] == cds[3] and abs(cds[2] - 2 * cds[0]) <= 1 and 750 <= cds[0] <= 15000, (name, sixteen)
    assert probe["units"], (name, "runway 16 PAPI did not project")
    # True scale: the units are 25 ft apart and nothing spreads them. Their spacing on screen is what that subtends
    # (the old overlay held them 8 px apart; from a mile out on a phone the truth is under 2).
    xs = [u["x"] for u in sixteen if u["x"] is not None]
    if len(xs) == 4:
        gaps = [abs(a - b) for a, b in zip(xs, xs[1:])]
        assert max(gaps) - min(gaps) < 0.35 * max(gaps) + 0.2, (name, "evenly spaced, as placed", gaps)
    # Behind the airframe or not is read from the frame (a dark or warm-grey ring round the unit), which only tells
    # the cowling from the world by day: at night the ground is as dark as the cowling, so the claim is made by day.
    day, cockpit = cds[0] == 15000, probe["view"] == "cockpit"
    lit = [u for u in probe["units"] if not (cockpit and u["onDash"])]
    for u in probe["units"]:
        # A unit behind the compass is under the card's own white graduations: the sample cannot tell them from a lamp.
        if cockpit and day and u["onDash"] and not u["compass"]:
            assert u["hot"] == 0, (name, "PAPI painted on the glareshield", u)
    if probe["view"] != "cockpit":
        # Nothing stands in front of it: the bar is in the picture. The red half is redder than the ground round
        # it and the white half brighter (the units may share pixels at this distance; each half is still read).
        assert len(lit) == 4, (name, probe["units"])
        reds, whites = [u for u in lit if u["colour"] == "red"], [u for u in lit if u["colour"] == "white"]
        assert max(u["red"] for u in reds) > 25, (name, "the red units do not show red in the frame", reds)
        assert max(u["peak"] for u in whites) > 25, (name, "the white units do not show in the frame", whites)
    if name == "desktop" and day and cockpit:
        # From the established start on final the nose is near level and the units are seen through the windscreen:
        # each is either behind the airframe with no lamp painted on it, or in the world with a lit core.
        assert all((u["hot"] == 0 or u["compass"]) if u["onDash"] else u["core"] > 0 for u in probe["units"]), (name, probe["units"])

NASR_VARIATION = -13   # KHPN in the baked world (web/world/world.json, "13W"): whole degrees, from NASR's own epoch

def check_readings(name, s, r):
    """The instruments against the snapshot, by independent arithmetic."""
    # The heading indicator is set to the core's own field (WMM2025 at this place and date, core/src/c172/instruments.rs
    # at_start), not to NASR's whole-degree figure, which here is a third of a degree away: hold the gyro to the field the
    # core publishes, and hold that field to within a degree of NASR's, which this check does not take from the core.
    variation_east = math.degrees(s["magnetic_variation"])
    assert abs(variation_east - NASR_VARIATION) < 1, (name, variation_east, NASR_VARIATION)
    assert abs(r["airspeed"] - s["indicated_airspeed"] / KT) < 0.5, (name, r["airspeed"], s["indicated_airspeed"] / KT)
    # At 29.92 the altimeter reads the core's pressure altitude (the 1976 atmosphere referenced to mean sea level,
    # README "The Cessna 172P", Atmosphere): the panel's own barometric formula against the core's, a foot or so apart.
    assert abs(r["altitude"] - s["pressure_altitude"] / FT) < 2, (name, r["altitude"], s["pressure_altitude"] / FT)
    # The directional gyro is set to magnetic heading at the start of the flight and then drifts at earth rate
    # (about 0.01 deg in the few seconds this approach runs). The horizon follows the aircraft except for
    # pendulous-vane erection, a few tenths of a degree in that same time. test/instruments.test.mjs checks the laws.
    assert abs((r["heading"] - (math.degrees(s["heading"]) - variation_east) + 180) % 360 - 180) < 0.3, (name, r["heading"])
    assert abs(r["pitch"] - math.degrees(s["pitch"])) < 0.5 and abs(r["bank"] - math.degrees(s["roll"])) < 0.5, name
    assert abs(r["ball"]) < 2 and abs(r["turnRate"]) < 1, (name, r["ball"], r["turnRate"])
    assert abs(r["trim"] - s["trim"]) < 1e-9 and r["headingRef"] == "M", name

async def main():
    os.makedirs(SHOTS, exist_ok=True)
    server, port = serve()
    report = {}
    async with async_playwright() as p:
        browser = await R.launch(p)
        for name, w, h, dpr in [("phone-portrait", 393, 852, 3), ("phone-landscape", 852, 393, 3), ("desktop", 1280, 800, 1)]:
            mobile = dpr > 1
            page = await browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=dpr, has_touch=mobile, is_mobile=mobile)
            page.set_default_timeout(60000)
            errors = []
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            await page.goto(R.url(f"http://127.0.0.1:{port}/index.html?mode=flight"))
            await page.wait_for_function("window.sim !== undefined", timeout=180000 if R.HERO else 60000)
            await R.require(page)
            # A phone's pointer is coarse (has_touch, is_mobile): a finger's controls. The desktop has the keys.
            hands = await page.evaluate("sim.hands()")
            assert hands == ("touch" if mobile else "keys"), (name, hands)
            # A start on final opens after its settle (spawn-trim.js: tick 1440, not 0), so two seconds of flight are
            # counted from the tick it starts at. Was `tick > 240`.
            t0 = await page.evaluate("sim.scene(false); sim.start('final'); sim.core.get('tick')")
            await page.wait_for_function(f"sim.core.get('tick') > {t0 + 240}", timeout=60000)
            await page.evaluate("sim.pause(true)")
            await page.wait_for_timeout(200)
            s = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
            r = json.loads(await page.evaluate("JSON.stringify(sim.readings())"))
            check_readings(name, s, r)
            g = json.loads(await page.evaluate(f"JSON.stringify(({GEOMETRY})())"))
            check_geometry(name, g, h > w)
            assert g["inst"]["w"] == round(w * min(3, dpr)), (name, g["inst"])
            # A frame of the scene so the PAPI is drawn, then the screenshot with the page's own controls on it.
            # settle() draws one itself: on a slow renderer 1.5 s can pass without a frame, and papi() then answers for the
            # last one drawn, on the runway (416 m from the units, all four red).
            await page.evaluate("sim.scene(true); sim.settle(20000)")
            await page.wait_for_timeout(1500)
            papi = json.loads(await page.evaluate("JSON.stringify(sim.papi())"))
            sixteen = [u for u in papi if u["end"] == "16"]
            probe = json.loads(await page.evaluate(f"({DASH})()"))
            check_papi(name, sixteen, probe)
            # A software frame at 3x can take longer than the page's other timeouts before the compositor will be captured.
            await page.screenshot(**R.shot(os.path.join(SHOTS, f"{name}-final.png"), timeout=300000, animations="disabled"))
            await page.evaluate("sim.scene(false)")
            # Cost: what the panel redraws in normal flight, then forced full redraws, on this machine's CPU.
            await page.evaluate("sim.pause(false); sim.resetStats()")
            await page.wait_for_timeout(3000)
            stats = json.loads(await page.evaluate("JSON.stringify(sim.panelStats())"))
            bench = json.loads(await page.evaluate("JSON.stringify(sim.benchPanel(60))"))
            report[name] = (stats, bench)
            # The composition: by day, the view each layout starts in. Portrait: the outside view to the bottom of the screen
            # (no airframe), so the scene's own pixels have texture in (nearly) every row down to the button row; landscape
            # and desktop: the cockpit. The fraction is measured on the scene and HUD alone (instruments off).
            await page.evaluate("sim.pause(true); sim.setTime('2026-11-27T16:42:00Z'); sim.instruments(false); sim.scene(true)")
            await page.wait_for_timeout(1500)
            comp = json.loads(await page.evaluate(f"({COMPOSITION})()"))
            await page.evaluate("sim.instruments(true); sim.scene(false); sim.pause(false)")
            report.setdefault("composition", {})[name] = comp
            if h > w:
                assert comp["view"] == "eye" and comp["coverage"] == 1 and comp["worldRows"] >= 0.97, (name, comp)
            else:
                assert comp["view"] == "cockpit" and 0.4 < comp["coverage"] < 0.85, (name, comp)
                # The glareshield must not cut a primary face. Geometric, at the rest eye, for every LOD
                # (desktop draws high, a phone draws medium, the governor can fall back to low).
                faces = json.loads(await page.evaluate("JSON.stringify(sim.facesClear())"))
                assert faces["ok"], (name, faces)
                report.setdefault("faces", {})[name] = faces
            if name == "phone-portrait":
                # The cockpit view held upright: the six instruments go on the airframe's panel under the glareshield.
                await page.evaluate("sim.camera({mode: 'cockpit'})")
                g2 = json.loads(await page.evaluate(f"JSON.stringify(({GEOMETRY})())"))
                assert g2["layout"]["kind"] == "cockpit" and len(g2["layout"]["items"]) == 7, g2["layout"]["kind"]
                check_geometry("portrait cockpit", g2, True)
                await page.evaluate("sim.pause(true); sim.scene(true); sim.setTime('2026-11-27T16:42:00Z')")
                await page.wait_for_timeout(1500)
                await page.screenshot(**R.shot(os.path.join(SHOTS, "phone-portrait-cockpit.png"), timeout=300000, animations="disabled"))
                await page.evaluate("sim.scene(false); sim.pause(false); sim.camera({mode: 'eye'})")
                # Night, and an orientation change without a reload.
                await page.evaluate("sim.pause(true); sim.scene(true); sim.shiftHours(9)")
                await page.wait_for_timeout(1500)
                await page.screenshot(**R.shot(os.path.join(SHOTS, "phone-portrait-night.png"), timeout=300000, animations="disabled"))
                await page.evaluate("sim.shiftHours(0); sim.scene(false)")
                await page.set_viewport_size({"width": 852, "height": 393})
                await page.wait_for_timeout(600)
                turned = json.loads(await page.evaluate(f"JSON.stringify(({GEOMETRY})())"))
                # The outside view turned to landscape: the flight display (one kind of instrument; was six dials in a row).
                assert turned["layout"]["kind"] == "pfd", turned["layout"]["kind"]
                check_geometry("portrait turned to landscape", turned, False)
                await page.evaluate("sim.menu(true)")
                await page.wait_for_timeout(300)
                await page.screenshot(**R.shot(os.path.join(SHOTS, "phone-landscape-menu.png"), timeout=300000, animations="disabled"))
                # The menu's controls reach everything the old bar had, and each is a full-size target.
                menu = json.loads(await page.evaluate("""JSON.stringify([...document.querySelectorAll('#menu button')].map((b) => [b.id, b.getBoundingClientRect().height]))"""))
                ids = {m[0] for m in menu}
                assert {"reset", "replay", "log", "time", "where", "instBtn", "altUp", "altDn", "altQnh", "altStd"} <= ids, ids
                assert all(hh >= 44 for _, hh in menu), menu
                # The altimeter knob: the local setting makes it read the aircraft's height above sea level.
                await page.evaluate("sim.menu(false); sim.pause(true); sim.setting(sim.localSetting())")
                await page.wait_for_timeout(200)
                s2 = json.loads(await page.evaluate("JSON.stringify(sim.core.snapshot())"))
                r2 = json.loads(await page.evaluate("JSON.stringify(sim.readings())"))
                qnh = json.loads(await page.evaluate("JSON.stringify(sim.config())"))["hundredths"]
                assert abs(r2["altitude"] - s2["altitude_msl"] / FT) < 10, (r2["altitude"], s2["altitude_msl"] / FT)
                report["qnh"] = (qnh, r2["altitude"], s2["altitude_msl"] / FT)
            assert not errors, (name, errors)
            await page.close()
        await browser.close()
    server.terminate()
    for name, (stats, bench) in ((k, v) for k, v in report.items() if k not in ("qnh", "composition", "faces")):
        frames = max(1, stats["paintFrames"])
        print(f"cockpit {name}: {bench['elements']} elements; in flight {stats['redrawn'] / max(1, stats['frames']):.1f} redrawn per frame, "
              f"{stats['paintPanelMs'] / frames:.2f} ms per frame (model and drawing) over {frames} frames; "
              f"bench: all redrawn {bench['full']:.2f} ms, manoeuvring {bench['moving']:.2f} ms, steady {bench['still']:.3f} ms "
              "(headless Chromium, software rendering, this machine's CPU)")
    for name, faces in report.get("faces", {}).items():
        print(f"faces {name}: {'clear' if faces['ok'] else 'blocked ' + ','.join(faces['blocked'])}")
    for name, c in report["composition"].items():
        print(f"composition {name}: starts in the {c['view']} view; world {c['coverage'] * 100:.0f} % of the viewport (the airframe the rest); "
              f"{c['worldRows'] * 100:.0f} % of the rows down to the buttons have texture (the world, or the textured panel where it shows)")
    qnh, ind, msl = report["qnh"]
    print(f"cockpit: local altimeter setting {qnh / 100:.2f} in. Hg; with it the altimeter reads {ind:.0f} ft at {msl:.0f} ft MSL; "
          f"screenshots in {os.path.relpath(SHOTS, ROOT)}/")
    R.finish()

asyncio.run(main())
