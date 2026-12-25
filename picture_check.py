"""Is the picture itself good? The real page in the installed Chrome (WebGPU), at an iPhone's size at every quality step, on its side, and at a
laptop's, from the places of tools/picture/views.mjs; each picture judged for what a pilot would complain of (dots over the trees,
stair-steps on the dials, names too small or out of focus, a control over an instrument, a blank or broken picture), and what the page
holds against its memory lines (web/lab/hero/fit.js). docs/phone-picture.md says why each limit is where it is.

  python3 -I picture_check.py [--size phone|laptop] [--views runway,climb] [--steps 0,3]

What it can't say: how fast a phone draws this, how its screen shows it, or what iOS does when memory runs out."""
import argparse, asyncio, base64, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, ROOT)
import gate_renderer as R

TOOLS = os.path.join(ROOT, "tools", "picture")
def serve():
    with socket.socket() as probe: probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", os.path.join(ROOT, "web")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try: socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError: time.sleep(0.1)
    raise RuntimeError("web server did not start")

IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1"
SIZES = {"phone": dict(viewport={"width": 440, "height": 796}, device_scale_factor=3, has_touch=True, is_mobile=True, user_agent=IPHONE),
         "sideways": dict(viewport={"width": 956, "height": 392}, device_scale_factor=3, has_touch=True, is_mobile=True, user_agent=IPHONE),
         "laptop": dict(viewport={"width": 1440, "height": 813}, device_scale_factor=2)}
STEPS = {"phone": [0, 1, 2, 3], "sideways": [0], "laptop": [0]}

PLACE = """async ([name, phone]) => {
  const { place, facts } = await import("/__picture/views.mjs"), wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
  const key = (type, code) => dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true }));
  const hold = async (code, s) => { key("keydown", code); await wait(s); key("keyup", code); };
  await place(sim, name, { hold, fly: wait, finger: phone && (() => dispatchEvent(new PointerEvent("pointerdown", { pointerId: 9, pointerType: "touch" }))) });
}"""
FACTS = """async () => { const { facts } = await import("/__picture/views.mjs"); return { renderer: sim.renderer(), device: sim.device(), ...await facts(sim, innerWidth, innerHeight) }; }"""
# (A paused page stops drawing once its picture has settled: each look asks it for more.)
MOVING = """async (view) => !!(await import("/__picture/views.mjs")).VIEWS[view].moving"""
DRAWN = """(n) => new Promise((done) => { const from = sim.shown(); const look = () => { sim.scene(true); return sim.shown() - from >= n && (!sim.ready || sim.ready()) ? done(true) : setTimeout(look, 100); }; look(); })"""
GEOMETRY = """async () => {
  const { describe } = await import("/__picture/page.js"), d = describe((w, h) => new OffscreenCanvas(w, h), { W: innerWidth, H: innerHeight }), art = {};
  for (const [k, c] of Object.entries(d.cells)) { const b = new Uint8Array(await (await c.canvas.convertToBlob()).arrayBuffer()); let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); art[k] = btoa(s); delete c.canvas; }
  return { geometry: d, art };
}"""
MEMORY = """async () => {
  const { GRAPHICS_MB, PAGE_MB } = await import("/lab/hero/fit.js"), h = sim.inspect("hero"), graphics = Object.values(h.bytes).reduce((a, b) => a + b, 0) / 1e6;
  const page = await performance.measureUserAgentSpecificMemory?.().then((m) => m.bytes / 1e6, () => null) ?? null;
  return { fit: h.fit, graphics, graphicsLimit: GRAPHICS_MB[h.fit], page, heap: performance.memory ? performance.memory.usedJSHeapSize / 1e6 : null, pageLimit: PAGE_MB[h.fit], features: h.bytes };
}"""

async def tools(route):
    """The check's own modules, served beside the page's: they name the page's modules by their path in the repository."""
    name = route.request.url.rsplit("/", 1)[1]; body = open(os.path.join(TOOLS, name)).read().replace('"../../web/', '"/')
    await route.fulfill(body=body, content_type="text/javascript")

async def alone(route):
    """The page on its own (cross-origin isolated): only then does the browser say what its arrays hold as well as its objects."""
    if route.request.resource_type != "document": return await route.fallback()
    r = await route.fetch(); await route.fulfill(response=r, headers={**r.headers, "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "credentialless"})

async def shoot(p, port, size, views, steps):
    folder = os.path.join(R.OUT, "picture", size); os.makedirs(folder, exist_ok=True)
    for f in os.listdir(folder):
        if f.endswith((".png", ".json")): os.remove(os.path.join(folder, f))           # the last run's, by the names this script writes
    browser = await R.launch(p, ["--enable-precise-memory-info"]); page = await (await browser.new_context(**SIZES[size])).new_page(); errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None); page.on("pageerror", lambda e: errors.append(str(e)))
    await page.route("**/*", alone); await page.route("**/__picture/*", tools)
    await page.goto(f"http://127.0.0.1:{port}/?mode=flight&vehicle=c172&t=2026-12-24T19:02:00Z")
    await page.wait_for_function("window.sim?.renderer?.() && window.sim.shown() > 0", timeout=240000)
    assert await page.evaluate("sim.renderer()") == "hero", "the page did not start WebGPU"
    if size != "laptop": assert (await page.evaluate("sim.inspect('hero').fit")) == "phone", "the page did not take this for a phone"
    for view in views:
        moving = await page.evaluate(MOVING, view); await page.evaluate(PLACE, [view, size != "laptop"])
        for step in steps:
            label = (await page.evaluate("(i) => sim.governStep(i)", step))["label"] if size != "laptop" else "high"
            if moving and step != steps[0]: await page.evaluate(PLACE, [view, size != "laptop"])
            await asyncio.wait_for(page.evaluate(DRAWN, 70), 180)
            if moving:                                   # the flight goes on for two thirds of a second, and is stopped for the picture
                await page.evaluate("sim.pause(false)"); await asyncio.wait_for(page.evaluate(DRAWN, 40), 60); await page.evaluate("sim.pause(true)")
            await page.screenshot(path=os.path.join(folder, f"{view}-{step}.png"))
            facts = await page.evaluate(FACTS)
            if moving:                                   # and the same moment without its trees: what the crowns hide is the difference
                await page.evaluate('sim.layer("scenery", false)'); await asyncio.wait_for(page.evaluate(DRAWN, 32), 60)
                await page.screenshot(path=os.path.join(folder, f"{view}-{step}-treeless.png")); await page.evaluate('sim.layer("scenery", true)')
            json.dump({"view": view, "moving": moving, "step": step, "label": label, "dpr": SIZES[size]["device_scale_factor"], "errors": list(errors), **facts}, open(os.path.join(folder, f"{view}-{step}.json"), "w"))
    g = await page.evaluate(GEOMETRY); json.dump(g["geometry"], open(os.path.join(folder, "geometry.json"), "w"))
    for k, b in g["art"].items(): open(os.path.join(folder, k + ".png"), "wb").write(base64.b64decode(b))
    memory = await page.evaluate(MEMORY); await browser.close()
    return folder, memory

async def main():
    a = argparse.ArgumentParser(); a.add_argument("--size", choices=[*SIZES]); a.add_argument("--views", default="runway,roll,climb,treeline,woods"); a.add_argument("--steps"); o = a.parse_args()
    server, port = serve(); bad = 0
    try:
        async with async_playwright() as p:
            for size in [o.size] if o.size else SIZES:
                folder, m = await shoot(p, port, size, o.views.split(","), [int(s) for s in o.steps.split(",")] if o.steps else STEPS[size])
                print(f"-- {size}: the checks against drawings with known faults", flush=True); bad |= subprocess.call([sys.executable, "-I", os.path.join(TOOLS, "selftest.py"), folder])
                print(f"-- {size}: the page's pictures", flush=True); bad |= subprocess.call([sys.executable, "-I", os.path.join(TOOLS, "verdict.py"), folder])
                over = m["graphics"] > m["graphicsLimit"]; bad |= over
                print(f"{'FAIL' if over else 'ok  '} {size}: graphics memory {m['graphics']:.0f} MB of {m['graphicsLimit']}")
                held = m["page"] or m["heap"]
                if held is None: print(f"FAIL {size}: this browser does not say what memory the page holds"); bad = 1
                else: big = held > m["pageLimit"]; bad |= big; print(f"{'FAIL' if big else 'ok  '} {size}: page memory {held:.0f} MB of {m['pageLimit']}" + ("" if m["page"] else " (JavaScript objects only: arrays not counted)"))
    finally: server.terminate()
    return 1 if bad else 0

if __name__ == "__main__": sys.exit(asyncio.run(main()))
