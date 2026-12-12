"""Fly the page in a real GPU-backed headless Chrome with real key events, and record what it does: the keyboard
take-off (on the current core, or an archived one), the key law's latency in frames, a landing with its feedback
(sound events against the touchdown tick, head motion, the card), a crash, and the chase camera. Stills go to OUT.
Run from the repository root: python3 -I scripts/feel/browser.py OUT [takeoff latency landing crash chase] [--core=d427253a]
A visitor's browser is not under automation: the page is told so (navigator.webdriver false), as the audit's scripts did."""
import asyncio, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEB = os.path.join(ROOT, "web")
NOON = "2026-07-15T16:30:00Z"

def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try: socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError: time.sleep(0.1)
    raise RuntimeError("web server did not start")

# Before the page's scripts: a per-frame recorder of the flight (one row per animation frame once `__rec.on`).
INIT = r"""
Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false, configurable: true });
window.__rec = { on: false, rows: [], keys: [] };
(() => {
  const loop = (t) => { const R = window.__rec; if (R.on && window.sim?.core) { const s = sim.core.snapshot(), c = sim.controls(), f = sim.feel();
      R.rows.push([t, s.tick, s.roll, s.pitch, c.flown.roll, c.flown.pitch, s.contacts, s.indicated_airspeed, s.agl, s.status, f.head.z, f.head.pitch, f.events.length, f.card ? 1 : 0, f.sound ? f.sound.rumble : 0, s.vertical_speed, s.ground_speed, f.head.x]); }
    requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  addEventListener('keydown', (e) => { if (!e.repeat) window.__rec.keys.push([e.code, 1, e.timeStamp, performance.now()]); }, true);
  addEventListener('keyup', (e) => { window.__rec.keys.push([e.code, 0, e.timeStamp, performance.now()]); }, true);
})();
"""
STATE = "(() => { const s = sim.core.snapshot(); return { kias: s.indicated_airspeed * 1.94384, pitch: s.pitch * 57.2958, roll: s.roll * 57.2958, agl: s.agl, on: s.contacts > 0, status: s.status, north: s.north, east: s.east, alt: s.altitude_msl, gs: s.ground_speed, vs: s.vertical_speed, tick: s.tick }; })()"

async def main():
    out = sys.argv[1]; os.makedirs(out, exist_ok=True)
    what = [a for a in sys.argv[2:] if not a.startswith("--")] or ["takeoff", "latency", "landing", "crash", "chase"]
    core = next((a.split("=")[1] for a in sys.argv[2:] if a.startswith("--core=")), None)
    server, port = serve()
    res = {"core": core or "current", "uptime": subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip()}
    base = f"http://127.0.0.1:{port}/"
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(channel="chrome", headless=True, args=["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal", "--autoplay-policy=no-user-gesture-required"])
            page = await browser.new_page(viewport={"width": 1480, "height": 873}, device_scale_factor=1)
            page.set_default_timeout(120000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            await page.add_init_script(INIT)
            if core:
                async def swap(route): await route.fulfill(path=os.path.join(WEB, "cores", core + ".wasm"), content_type="application/wasm")
                await page.route("**/sim.wasm", swap)
            ev = page.evaluate
            async def go(q):
                await page.goto(base + q)
                await page.wait_for_function("window.sim && sim.core", timeout=150000)
                await ev("document.getElementById('briefGo').click()")
                await page.wait_for_timeout(300)
            res["renderer"] = None
            shot = lambda name: page.screenshot(path=os.path.join(out, name + ".jpg"), type="jpeg", quality=82)

            if "takeoff" in what:
                await go(f"?mode=flight&t={NOON}")
                res["renderer"] = await ev("(() => { const g = document.getElementById('scene').getContext('webgl2'); const e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; })()")
                res["build"] = await ev("sim.core.build")
                s0 = await ev(STATE)
                await page.keyboard.down("KeyW")
                m = {"noseUpKias": None, "liftKias": None, "rollFt": None, "pitchMax": 0, "at50ft": None, "touchedAgain": 0}
                t0 = time.time(); pulled = False; down = False; was = True; log = []
                while time.time() - t0 < 75:
                    await page.wait_for_timeout(50)
                    s = await ev(STATE)
                    if not pulled and s["kias"] >= 55: pulled = True
                    if pulled:
                        # A visitor: holds the pull until the nose is about 8 degrees up, lets go, and pulls again when it sags.
                        want = s["pitch"] < 7 if not down else s["pitch"] < 8
                        if want != down:
                            await (page.keyboard.down if want else page.keyboard.up)("ArrowDown"); down = want
                    dist = ((s["north"] - s0["north"]) ** 2 + (s["east"] - s0["east"]) ** 2) ** 0.5 / 0.3048
                    h = (s["alt"] - s0["alt"]) / 0.3048
                    m["pitchMax"] = max(m["pitchMax"], round(s["pitch"], 1))
                    if m["noseUpKias"] is None and s["pitch"] > 2 and s["on"]: m["noseUpKias"] = round(s["kias"], 1)
                    if was and not s["on"]: m["liftKias"] = round(s["kias"], 1); m["rollFt"] = round(dist)
                    if not was and s["on"]: m["touchedAgain"] += 1
                    was = s["on"]
                    if len(log) % 10 == 0 or True: log.append([round(time.time() - t0, 1), round(s["kias"], 1), round(s["pitch"], 1), round(h), s["on"], round(s["roll"], 1)])
                    if m["at50ft"] is None and h > 50: m["at50ft"] = {"kias": round(s["kias"], 1), "distFt": round(dist), "s": round(time.time() - t0, 1)}
                    if s["status"] != 0: m["ended"] = await ev("sim.message()"); break
                    if h > 200: break
                    if pulled and len(log) and abs(s["pitch"]) > 4 and "rot" not in m: m["rot"] = True; await shot("takeoff-rotating")
                await page.keyboard.up("ArrowDown"); await page.keyboard.up("KeyW")
                m["hold"] = await ev("sim.keyHold()"); m["end"] = await ev(STATE)
                m["log"] = log[::10]
                await shot("takeoff-climb")
                res["takeoff"] = m

            if "latency" in what:
                await go(f"?mode=flight&start=final&t={NOON}")
                trials = []
                for code in ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]:
                    await ev("(sim.start('final'), sim.pause(false), 1)")
                    await page.wait_for_timeout(2500)
                    await ev("(__rec.rows.length = 0, __rec.keys.length = 0, __rec.on = true, 1)")
                    await page.wait_for_timeout(400)
                    await page.keyboard.down(code); await page.wait_for_timeout(700); await page.keyboard.up(code); await page.wait_for_timeout(1500)
                    r = await ev("""(code) => { const R = __rec; R.on = false; const kd = R.keys.find((k) => k[0] === code && k[1] === 1), ku = R.keys.find((k) => k[0] === code && k[1] === 0);
                      const roll = code === 'ArrowLeft' || code === 'ArrowRight', ia = roll ? 2 : 3, ic = roll ? 4 : 5, sign = code === 'ArrowRight' || code === 'ArrowDown' ? 1 : -1;
                      const pre = R.rows.filter((r) => r[0] < kd[2]), a0 = pre.at(-1), a1 = pre[0], rate = (a0[ia] - a1[ia]) / (a0[0] - a1[0]);
                      const dev = (r) => sign * (r[ia] - a0[ia] - rate * (r[0] - a0[0])) * 57.2958;
                      const post = R.rows.filter((r) => r[0] >= kd[2]);
                      const f = (pred) => { const i = post.findIndex(pred); return i < 0 ? null : { frames: i + 1, ms: +(post[i][0] - kd[2]).toFixed(0) }; };
                      const up = post.filter((r) => r[0] >= ku[2]), atUp = up.length ? dev(up[0]) : null;
                      return { code, kias: +(a0[7] * 1.94384).toFixed(0), frameMs: +((post.at(-1)[0] - post[0][0]) / (post.length - 1)).toFixed(2), stick: f((r) => Math.abs(r[ic] - a0[ic]) > 1e-3), att005: f((r) => dev(r) > 0.05), att02: f((r) => dev(r) > 0.2), att1: f((r) => dev(r) > 1), att5: f((r) => dev(r) > 5),
                        atUp: atUp === null ? null : +atUp.toFixed(2), runOn: atUp === null ? null : +(Math.max(...up.map(dev)) - atUp).toFixed(2), end: +dev(post.at(-1)).toFixed(2) }; }""", code)
                    trials.append(r)
                res["latency"] = trials

            if "landing" in what:
                await go(f"?mode=flight&start=final&t={NOON}")
                await ev("(sim.start('final'), sim.pause(false), 1)")
                await page.keyboard.press("KeyC"); await page.keyboard.press("KeyC"); await page.keyboard.press("KeyC"); await page.keyboard.press("KeyC")   # a gesture: the sound's context starts; four views round is the cockpit again
                await page.wait_for_timeout(500)
                L = {"soundBefore": await ev("sim.feel().sound")}
                # The sound's output, measured live: an analyser on the master gain.
                await ev("(() => { const c = sim.sound.context(), a = c.createAnalyser(); a.fftSize = 2048; sim.sound.output().connect(a); window.__an = a; window.__lvl = () => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); let s = 0, p = 0; for (const v of b) { s += v * v; p = Math.max(p, Math.abs(v)); } return [+(10 * Math.log10(s / b.length + 1e-12)).toFixed(1), +p.toFixed(3)]; }; })()")
                cut = False; down = False; touched = None; t0 = time.time(); levels = []
                await ev("(__rec.rows.length = 0, __rec.on = true, 1)")
                while time.time() - t0 < 150:
                    await page.wait_for_timeout(40)
                    s = await ev(STATE)
                    wheels = (s["agl"] - 1.2) / 0.3048
                    if not cut and wheels < 25: cut = True; await page.keyboard.down("KeyS"); L["approachLevel"] = await ev("__lvl()"); await shot("landing-short-final")
                    if cut and not s["on"] and touched is None:
                        # The flare: the nose brought up as the runway comes up, a pull at a time.
                        target = 1.0 + max(0.0, (12 - wheels)) * 0.45
                        want = s["pitch"] < target
                        if want != down: await (page.keyboard.down if want else page.keyboard.up)("ArrowDown"); down = want
                    if s["on"] and touched is None:
                        touched = time.time(); await page.keyboard.up("ArrowDown")
                        L["atTouch"] = {"state": s, "feel": await ev("sim.feel()"), "level": await ev("__lvl()")}
                        await shot("landing-touchdown")
                        await page.keyboard.down("KeyB")
                    if touched is not None:
                        levels.append([round(time.time() - touched, 2)] + await ev("__lvl()"))
                        if "card" not in L and time.time() - touched > 0.8:
                            L["card"] = await ev("(() => { const el = document.getElementById('result'), cs = getComputedStyle(el); return { open: el.classList.contains('open'), level: el.dataset.level, text: [...el.children].map((c) => [c.textContent, parseFloat(getComputedStyle(c).fontSize)]), opacity: cs.opacity, rect: (() => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })() }; })()")
                            await shot("landing-card")
                        if time.time() - touched > 12: break
                    if s["status"] != 0: L["ended"] = await ev("sim.message()"); break
                await page.keyboard.up("KeyS"); await page.keyboard.up("KeyB")
                L["cardAfter12s"] = await ev("document.getElementById('result').classList.contains('open')")
                L["levelsAfterTouch"] = levels[:40]
                # Frame by frame around the touchdown: the tick it happened on, the frame the sound's event was scheduled in, the head.
                L["frames"] = await ev("""(() => { const R = __rec.rows; __rec.on = false; const i = R.findIndex((r, k) => k > 0 && r[6] > 0 && R[k - 1][6] === 0); if (i < 0) return null;
                  const win = R.slice(Math.max(0, i - 3), i + 45), ev = R.findIndex((r) => r[12] > 0), card = R.findIndex((r) => r[13] > 0);
                  const moving = R.slice(i).filter((r) => r[0] - R[i][0] < 1500 && (Math.abs(r[10]) > 0.002 || Math.abs(r[11]) > 0.002));
                  return { touchFrame: i, touchTick: R[i][1], prevTick: R[i - 1][1], soundEventFrame: ev, cardFrame: card, sinkFpmBefore: +(-R[i - 1][15] * 196.85).toFixed(0),
                    headMovingMs: moving.length ? [+(moving[0][0] - R[i][0]).toFixed(0), +(moving.at(-1)[0] - R[i][0]).toFixed(0)] : null,
                    head: win.filter((_, k) => k % 3 === 0).map((r) => [+(r[0] - R[i][0]).toFixed(0), +(r[10] * 1000).toFixed(1), +(r[11] * 57.2958).toFixed(2), +r[14].toFixed(3)]) }; })()""")
                L["events"] = await ev("sim.feel().events")
                L["soundAfter"] = await ev("sim.feel().sound")
                # Flaps: the motor while they travel.
                await ev("(sim.start('final'), sim.pause(false), 1)"); await page.wait_for_timeout(600)
                before = await ev("sim.feel().sound.flap"); await page.keyboard.press("KeyG"); await page.wait_for_timeout(700)
                L["flapMotor"] = {"before": before, "moving": await ev("sim.feel().sound.flap")}; await page.wait_for_timeout(6000); L["flapMotor"]["after"] = await ev("sim.feel().sound.flap")
                # Pause: silence.
                await page.keyboard.press("Space"); await page.wait_for_timeout(500); L["pausedLevel"] = await ev("__lvl()"); L["pausedMaster"] = await ev("sim.feel().sound.master"); await page.keyboard.press("Space")
                # Mute and volume persist.
                await ev("(sim.menu(true), document.getElementById('muteBtn').click(), 1)"); L["stored"] = await ev("({ mute: localStorage.getItem('gradsim.mute.v1'), muted: sim.feel().muted })")
                await ev("(document.getElementById('muteBtn').click(), sim.menu(false), 1)")
                res["landing"] = L

            if "crash" in what:
                await go(f"?mode=flight&start=final&t={NOON}")
                await ev("(sim.start('final'), sim.pause(false), 1)")
                await page.keyboard.down("ArrowUp")
                C = {}
                t0 = time.time()
                while time.time() - t0 < 60:
                    await page.wait_for_timeout(30)
                    s = await ev(STATE)
                    if s["agl"] < 12 and "pre" not in C: C["pre"] = True; await shot("crash-0-before")
                    if s["status"] != 0: break
                tc = time.time()
                C["at"] = {"msgShown": await ev("getComputedStyle(document.getElementById('msg')).display"), "card": await ev("document.getElementById('result').classList.contains('open')"), "impact": await ev("document.getElementById('impact').classList.contains('on')"), "feel": await ev("sim.feel()")}
                await shot("crash-1-impact")
                await page.wait_for_timeout(350); await shot("crash-2-350ms"); C["head350"] = await ev("sim.feel().head")
                await page.wait_for_timeout(1300)
                C["after1700"] = {"msgShown": await ev("getComputedStyle(document.getElementById('msg')).display"), "message": await ev("sim.message()"), "card": await ev("(() => { const el = document.getElementById('result'); return { open: el.classList.contains('open'), level: el.dataset.level, text: [...el.children].map((c) => [c.textContent, parseFloat(getComputedStyle(c).fontSize)]) }; })()"), "events": await ev("sim.feel().events"), "sound": await ev("sim.feel().sound")}
                await shot("crash-3-report")
                await page.keyboard.up("ArrowUp")
                await page.keyboard.press("KeyR"); await page.wait_for_timeout(600)
                C["afterReset"] = {"card": await ev("document.getElementById('result').classList.contains('open')"), "impact": await ev("document.getElementById('impact').classList.contains('on')"), "status": (await ev(STATE))["status"]}
                res["crash"] = C

            if "chase" in what:
                await go(f"?mode=flight&t={NOON}")
                await ev("(sim.view({ lat: 41.067, lon: -73.708, heading: 160, agl: 450, speed: 55 }), sim.pause(false), sim.camera({ mode: 'chase' }), 1)")
                await page.wait_for_timeout(4000); await shot("chase-level")
                H = {"level": await ev("sim.feel().chase")}
                await page.keyboard.down("ArrowRight"); await page.wait_for_timeout(1200); await page.keyboard.up("ArrowRight")
                await page.wait_for_timeout(600); H["rolledIn"] = {"chase": await ev("sim.feel().chase"), "state": await ev(STATE)}; await shot("chase-rolling-in")
                await page.wait_for_timeout(5000); H["turning"] = {"chase": await ev("sim.feel().chase"), "state": await ev(STATE), "heading": await ev("sim.core.get('heading')")}; await shot("chase-turning")
                await ev("sim.motion(0)"); await page.wait_for_timeout(300); H["motionOff"] = await ev("sim.feel().chase"); await shot("chase-turning-motion-off")
                await ev("sim.motion(1)")
                res["chase"] = H
            res["errors"] = errors[:20]
            await browser.close()
    finally:
        server.terminate()
    name = "browser-" + (core or "current") + "-" + "-".join(what) + ".json"
    with open(os.path.join(out, name), "w") as f: json.dump(res, f, indent=1)
    brief = json.loads(json.dumps(res))
    for k in ("landing",):
        if k in brief: brief[k].pop("levelsAfterTouch", None)
    print(json.dumps(brief, indent=1)[:9000])

if __name__ == "__main__":
    asyncio.run(main())
