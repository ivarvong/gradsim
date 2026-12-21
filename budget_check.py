"""Budgets the gate can check without a GPU: per quality tier, the work the page counts itself (gfx/glcount.js, `?count=1`)
for fixed views must not exceed the limits in budgets.json. Exceeding one fails with the offender's name.
Also the most samplers any one linked program uses (gfx/gl.js SAMPLER_LIMIT: the limit is that constant, not a recording).
Views: on final 1,460 m out by day in the cockpit view (the Cessna) at 1280 x 800, and the SR-71 in the chase view
40 m behind it (TEMPORARY: drawn with ?visual=sr71 on the Cessna's physics until the SR-71 physics is merged).
Counts: draw calls and vertices submitted in one frame, and GPU memory by the page's own accounting (textures,
renderbuffers, buffers), after the view's streaming has settled; the aircraft's own triangles, draw calls and bytes.
Run from the repository root: python3 -I budget_check.py [--record]  (--record writes the current counts as limits).

Under --renderer hero (gate_renderer.py) the page draws with the WebGPU renderer (?r=2) and counts its own work with
lab/hero/gate-hooks.js installGpuCounters: draw calls (direct and indirect), compute dispatches, vertices of the direct
draws, GPU memory (every GPUBuffer and GPUTexture alive, after a garbage collection), the aircraft's triangles and draw
calls (pipelines labelled "aircraft..."), and the most textures bound at one draw (the counterpart of samplers). The
hero's limits are budgets.json "hero" (its own section: the two renderers' numbers do not compare), recorded the same
way. Its counts are the worst of HERO_FRAMES frames: its shadow cascades 1-3 are cached and re-rendered only some frames.
Require the requested render scale and aircraft to be active before sampling."""
import asyncio, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))   # python3 -I leaves the script's directory off the path
import gate_renderer as R   # --renderer webgl|hero|both

ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
BUDGETS = os.path.join(ROOT, "budgets.json")
HEADROOM = 1.03     # limits are the recorded counts plus 3 % (CHOSEN: streaming settles to slightly different sets run to run)
HERO_FRAMES = 120  # include the 90-frame shadow cache lifetime and all three staggered rebuilds
VIEWS = [("c172-final-cockpit", "", "{mode: 'cockpit'}"), ("sr71-final-chase", "&visual=sr71", "{mode: 'chase', yaw: 0.6, distance: 40, height: 6}")]

def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try: socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError: time.sleep(0.1)
    raise RuntimeError("web server did not start")

sampler_limit = [None]

async def measure_hero(page, name, camera):
    """One view at each supported tier, the worst of HERO_FRAMES frames, memory after a GC."""
    out = {}
    tiers = json.loads(await page.evaluate("JSON.stringify(sim.inspect('pipeline').tiers)"))
    for tier in ["low", "medium", "high"]:
        if tier not in tiers:
            R.not_yet(f"{name}/{tier}: the hero renderer has the tiers {tiers} only"); continue
        await page.evaluate(f"sim.scene(false); sim.tier('{tier}'); sim.start('final', 1460); sim.pause(true); sim.camera({camera}); sim.setTime('2026-11-26T16:42:00Z')")
        # A resize or fleet switch completes asynchronously. Never record the
        # previous tier, an empty airframe, or a frame with GPU errors.
        settled = await page.evaluate("sim.settle(60000)")
        state = await page.evaluate("sim.inspect('hero')")
        scale = {"low": .55, "medium": .8, "high": 1}[tier]
        if not settled or state["failed"] or state["errors"] or abs(state["scale"] - scale) > .0001:
            raise RuntimeError(f"{name}/{tier} did not settle at scale {scale}: {state}")
        aircraft = await page.evaluate("sim.inspect('aircraft')")
        if not aircraft["drawn"] or aircraft["aircraft"] != name.split("-")[0] or not aircraft["triangles"]:
            raise RuntimeError(f"{name}/{tier} airframe missing: {aircraft}")
        frames = await page.evaluate("""async n => {
            const frames = [];
            for (let i = 0; i < n; i++) {
                await new Promise(requestAnimationFrame);
                frames.push(sim.count());
            }
            return frames;
        }""", HERO_FRAMES)
        await page.evaluate("window.gc && window.gc()")
        await page.wait_for_timeout(500)   # finalizers run after the collection: dropped objects leave the count
        await page.evaluate("window.gc && window.gc()")
        mem = json.loads(await page.evaluate("JSON.stringify(sim.count().memory)"))
        worst = lambda k: max(f[k] for f in frames)
        out[f"{name}/{tier}"] = {"drawCalls": worst("drawCalls"), "indirectDraws": worst("indirectDraws"), "dispatches": worst("dispatches"), "vertices": worst("vertices"),
                                 "gpuMemoryBytes": mem["textures"] + mem["buffers"], "aircraftTriangles": aircraft["triangles"],
                                 "aircraftDrawCalls": max(sum(v for k, v in f["byPipeline"].items() if k.startswith("aircraft")) for f in frames), "texturesPerDraw": worst("mostTextures")}
        print(f"  {name}/{tier}: per frame (min-max over {HERO_FRAMES}) draws {min(f['drawCalls'] for f in frames)}-{worst('drawCalls')}, render passes {worst('renderPasses')}, "
              f"compute passes {worst('computePasses')}, submits {worst('submits')}; memory {mem['textures'] / 1e6:.1f} MB in {mem['textureCount']} textures, {mem['buffers'] / 1e6:.1f} MB in {mem['bufferCount']} buffers; "
              f"top pipelines {sorted(frames[-1]['byPipeline'].items(), key=lambda kv: -kv[1])[:6]}")
    return out

async def measure():
    server, port = serve()
    out = {}
    async with async_playwright() as p:
        browser = await R.launch(p, ["--js-flags=--expose-gc"] if R.HERO else [])
        for name, query, camera in VIEWS:
            page = await browser.new_page(viewport={"width": 1280, "height": 800}, device_scale_factor=1)
            page.set_default_timeout(120000)
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            await page.goto(R.url(f"http://127.0.0.1:{port}/index.html?count=1{query}"))
            await page.wait_for_function("window.sim !== undefined", timeout=180000 if R.HERO else 120000)
            await R.require(page)
            if R.HERO:
                out.update(await measure_hero(page, name, camera))
                assert not errors, errors
                await page.close()
                continue
            for tier in ["low", "medium", "high"]:
                await page.evaluate(f"sim.scene(false); sim.tier('{tier}'); sim.start('final', 1460); sim.pause(true); sim.camera({camera}); sim.setTime('2026-11-26T16:42:00Z')")
                await page.evaluate("sim.settle(60000)")
                await page.evaluate("sim.count()")
                c = json.loads(await page.evaluate("JSON.stringify(sim.count())"))
                a = json.loads(await page.evaluate("JSON.stringify(sim.inspect('aircraft'))"))
                s = json.loads(await page.evaluate("JSON.stringify(sim.debug('pipeline', 'samplers'))"))
                sampler_limit[0] = s["limit"]
                mem = c["memory"]
                out[f"{name}/{tier}"] = {"drawCalls": c["drawCalls"], "vertices": c["vertices"], "gpuMemoryBytes": mem["textures"] + mem["renderbuffers"] + mem["buffers"],
                                         "aircraftTriangles": a.get("triangles", 0) + ((a.get("cockpit") or {}).get("triangles", 0)), "aircraftDrawCalls": a.get("drawCalls", 0), "samplers": s["most"]}
            assert not errors, errors
            await page.close()
        await browser.close()
    server.terminate()
    return out

def main():
    counts = asyncio.run(measure())
    if R.HERO: return check_hero(counts)
    if "--record" in sys.argv:
        doc = {"about": "Limits on counted work per view and tier (budget_check.py): the counts recorded on " + time.strftime("%Y-%m-%d") +
               f" plus {round((HEADROOM - 1) * 100)} % headroom. Raise a limit only with a reason in the commit.",
               "measured": counts, "limits": {k: {m: (sampler_limit[0] if m == "samplers" else int(v * HEADROOM + 0.999)) for m, v in d.items()} for k, d in counts.items()}}
        json.dump(doc, open(BUDGETS, "w"), indent=1)
        print("recorded", BUDGETS)
    limits = json.load(open(BUDGETS))["limits"]
    over = []
    for key, d in counts.items():
        for m, v in d.items():
            lim = limits.get(key, {}).get(m)
            if lim is None: over.append(f"{key} {m}: no limit recorded")
            elif v > lim: over.append(f"{key} {m}: {v} over the limit {lim}")
        print(f"budget {key}: " + ", ".join(f"{m} {v} (limit {limits.get(key, {}).get(m)})" for m, v in d.items()))
    if over:
        print("OVER BUDGET:\n  " + "\n  ".join(over)); sys.exit(1)
    print("budgets: every counted quantity within its limit")

def check_hero(counts):
    """budgets.json "hero": the hero renderer's limits (recorded counts + HEADROOM), kept apart from WebGL's."""
    doc = json.load(open(BUDGETS))
    if "--record" in sys.argv:
        doc["hero"] = {"about": "Limits on the hero renderer's counted work (budget_check.py --renderer hero; lab/hero/gate-hooks.js installGpuCounters), per view and tier: the worst of " +
                       f"{HERO_FRAMES} frames recorded on " + time.strftime("%Y-%m-%d") + f" plus {round((HEADROOM - 1) * 100)} % headroom. Vertices count direct draws only (indirect draws' counts are on the GPU); " +
                       "gpuMemoryBytes is every live GPUBuffer and GPUTexture after a garbage collection; texturesPerDraw is the most textures bound (all groups, all stages) at one draw or dispatch. Raise a limit only with a reason in the commit.",
                       "measured": counts, "limits": {k: {m: int(v * HEADROOM + 0.999) for m, v in d.items()} for k, d in counts.items()}}
        json.dump(doc, open(BUDGETS, "w"), indent=1)
        print("recorded", BUDGETS, "(hero)")
    limits = doc.get("hero", {}).get("limits", {})
    over = []
    for key, d in counts.items():
        for m, v in d.items():
            lim = limits.get(key, {}).get(m)
            if lim is None: over.append(f"{key} {m}: no limit recorded (budget_check.py --renderer hero --record)")
            elif v > lim: over.append(f"{key} {m}: {v} over the limit {lim}")
        print(f"budget hero {key}: " + ", ".join(f"{m} {v} (limit {limits.get(key, {}).get(m)})" for m, v in d.items()))
    if over:
        print("OVER BUDGET:\n  " + "\n  ".join(over)); sys.exit(1)
    print("budgets (hero): every counted quantity within its limit")
    R.finish()

main()
