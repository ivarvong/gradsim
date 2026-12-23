"""Record what a frame costs on this machine's real GPU, and answer in one screen: 60 or not, 120 or not, what is over.

    .venv/bin/python tools/baseline.py                    about four minutes; needs installed Chrome and node
    .venv/bin/python tools/baseline.py --quick            about two: two views, no profiles
    .venv/bin/python tools/baseline.py --vehicle sr71     the same for the SR-71
    .venv/bin/python tools/baseline.py --against out/baseline/<old>.json     fail (exit 1) if this build is worse

It opens a Chrome window (a window, because a headless one has no display to be on time for). Keep it in front, plug
the power in, and close other things that draw. In turn:
  1. each feature's GPU time, view by view: the lab page's split frame (web/lab/hero/tools/budget.py's method);
  2. two flights down final with the recorder on, asked for 60 and then 120 pictures a second;
  3. ten seconds with a CPU profile, an allocation profile and a trace of garbage collection, on their own so that
     profiling does not count against the flights;
  4. a self-check: 6 ms planted in one feature on the GPU and in another on the main thread. The recorder must name them.
Everything goes to out/baseline/<time>.json, with the profiles beside it (.cpuprofile and .heapprofile open in DevTools,
the trace in Perfetto, the OpenTelemetry files in anything that reads OTLP/JSON). It is saved after every step, so a step
that fails loses only itself: the screen says which, and the exit is 2. Nothing leaves this machine.
test/baseline.test.mjs runs all of this file against a stand-in browser and opens its addresses with the page's own parser."""
import argparse, asyncio, functools, http.server, json, pathlib, subprocess, sys, threading, time

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "web/lab/hero/tools")]   # python3 -I leaves them out
from browser_hardware import HERO_ARGS
import budget

T = "2026-12-20T18:54:52Z"
FLIGHT = "/?mode=flight&pilot=dual&t={t}&r=2&start=final&quality=high&pace=1&split=sample&hz={hz}{extra}"
# "ready", or why the page will never be, so that a refused address fails at once and says so; null while it loads.
READY = """() => {
  if (window.sim?.launcher) return "the game refused the address: " + (document.querySelector("#launcher .lede")?.textContent ?? sim.error);
  const said = document.getElementById("msg")?.textContent ?? "";
  if (/^Could not start/.test(said)) return said;
  return window.flightDeck?.read().panel && window.sim?.meter ? "ready" : null;
}"""
# A flight on final, recorder on: `seconds` of frames after the world is in and the pilot has the aircraft.
FLY = """async ({seconds, heap}) => {
  const next = () => new Promise(requestAnimationFrame);
  if (sim.renderer() !== "hero") throw Error("WebGPU did not start");
  if (!await sim.settle(90000)) throw Error("the view did not settle");
  flightDeck.handoff();
  for (const t = performance.now(); sim.meter.frame < 60;) { if (performance.now() - t > 30000) throw Error("the recorder did not start"); await next(); }
  sim.meter.cut();
  const from = sim.meter.frame, t0 = performance.now(), before = sim.meter.slo.state();
  while (performance.now() - t0 < seconds * 1000) { await next(); if (sim.paused() || sim.core.get("status") !== 0) break; }
  const frames = sim.meter.frame - from, F = sim.meter.features(frames), after = sim.meter.slo.state(), P = sim.pacing(), H = sim.inspect("hero");
  if (H.errors.length) throw Error("GPU errors: " + H.errors[0]);
  const due = after.due - before.due, late = after.late - before.late;
  return { hz: sim.meter.hz, seconds: (performance.now() - t0) / 1000, frames, slo: { due, late, onTime: due ? 1 - late / due : null, burn: due ? late / due / (1 - sim.meter.slo.S.objective) : 0 },
    blocks: sim.meter.blocks(), rows: F.rows, busy: F.busy, main: F.main, estimated: F.estimated, unclocked: F.unclocked, outside: F.outside, unmeasured: F.unmeasured, unowned: F.unowned,
    samples: F.samples, cost: sim.meter.cost(), tasks: sim.meter.tasks(), refresh: P && P.hz, render: H.render, out: H.out, memory: sim.memory(), otlp: heap ? null : await sim.otlp() };
}"""


class Files(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); super().end_headers()


def fail(why):
    print("baseline: " + why, file=sys.stderr); sys.exit(2)


async def flight(browser, base, size, hz, seconds, extra="", during=None):
    ctx = await browser.new_context(viewport={"width": size[0], "height": size[1]}, device_scale_factor=1)
    try:
        page = await ctx.new_page()
        await page.goto(base + FLIGHT.format(t=T, hz=hz, extra=extra), wait_until="commit")
        state = await (await page.wait_for_function(READY, timeout=180000)).json_value()
        if state != "ready": raise RuntimeError(state)
        if during: return await during(ctx, page)
        return await page.evaluate(FLY, {"seconds": seconds, "heap": False})
    finally:
        await ctx.close()   # the context holds the GPU device


def on_battery():
    """True on a Mac that is not plugged in (it may draw fewer pictures to save power), None where that cannot be told."""
    try: return "Battery Power" in subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True).stdout.split("\n")[0]
    except OSError: return None


async def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--size", default="2560x1600"); ap.add_argument("--seconds", type=int, default=30, help="of each flight; comparing two builds needs 120")
    ap.add_argument("--vehicle", choices=["c172", "sr71"], default="c172", help="sr71: its flights start at Mach 3, 75,000 ft")
    ap.add_argument("--quick", action="store_true"); ap.add_argument("--headless", action="store_true", help="no window: costs only, pictures on time mean nothing")
    ap.add_argument("--against", type=pathlib.Path, help="an earlier run to compare with; exit 1 if this one is worse")
    ap.add_argument("--out", type=pathlib.Path, default=ROOT / "out/baseline")
    a = ap.parse_args()
    size = [int(x) for x in a.size.split("x")]; craft = "" if a.vehicle == "c172" else f"&vehicle={a.vehicle}"
    try: from playwright.async_api import async_playwright
    except ImportError: fail("playwright is not installed here; run it with .venv/bin/python")
    a.out.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y-%m-%dT%H%M%S"); stem = a.out / stamp
    git = lambda *c: subprocess.run(["git", "-C", str(ROOT), *c], capture_output=True, text=True).stdout.strip()
    run = {"date": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "commit": git("rev-parse", "--short", "HEAD") + ("+changes" if git("status", "--porcelain", "-uno") else ""), "size": size, "vehicle": a.vehicle, "battery": on_battery(), "views": {}, "flights": {}, "plants": [], "failed": {}}
    out = pathlib.Path(f"{stem}.json"); save = lambda: out.write_text(json.dumps(run))
    def failed(step, e): run["failed"][step] = (str(e).strip() or type(e).__name__).splitlines()[0][:400]; save(); say(f"FAILED: {step}: {run['failed'][step]}")
    say = lambda s: print(f"  {s}", file=sys.stderr, flush=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Files, directory=str(ROOT / "web")))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    async with async_playwright() as p:
        try: browser = await p.chromium.launch(channel="chrome", headless=a.headless, args=HERO_ARGS + ["--enable-precise-memory-info", "--disable-backgrounding-occluded-windows"])
        except Exception as e: fail(f"installed Chrome did not start: {str(e).splitlines()[0]}")
        # 1. cost by feature
        for view in (["chase", "clouds"] if a.quick else list(budget.VIEWS)):
            for attempt in range(3):
                ctx = await browser.new_context(viewport={"width": size[0], "height": size[1]}, device_scale_factor=1)
                r = await budget.measure(await ctx.new_page(), base, budget.VIEWS[view] + "&q=high&split=1" + craft, *size, 40)
                await ctx.close()
                if r.get("bootError"): fail("the renderer did not start: " + r["bootError"])
                if not r["timestamps"]: fail("this Chrome gives no GPU timestamps, so there is nothing to measure")
                ok = 0.9 <= (r.get("exclusiveOverUnion") or 0) <= 1.1
                if ok: break
            run["gpu"] = " ".join(x for x in (r["adapter"].get("vendor"), r["adapter"].get("architecture"), r["adapter"].get("description")) if x) or "unnamed GPU"
            run["views"][view] = {"features": r["features"], "busy": r["quietBusy"], "unclocked": r["unclocked"], "unowned": r["unowned"], "addsUp": ok, "passes": {k: v["exclusive"] for k, v in r["passes"].items()}}
            if not ok: run.setdefault("contended", []).append(view)
            save(); say(f"{view}: {r['quietBusy']:.1f} ms of GPU")
        if any(s in run["gpu"].lower() for s in ("llvmpipe", "swiftshader")): fail("this is a software GPU; its times say nothing about a frame")
        # 2. delivery
        for hz in (60, 120):
            try: f = await flight(browser, base, size, hz, a.seconds, craft)
            except Exception as e: failed(f"the flight at {hz}", e); continue
            otlp = f.pop("otlp"); run["flights"][hz] = f; run["display"] = max(run.get("display", 0), f["refresh"] or 0)
            for kind in ("traces", "metrics"): pathlib.Path(f"{stem}-{hz}.otlp-{kind}.json").write_text(json.dumps(otlp[kind]))
            if "gpuBytes" not in run: run["gpuBytes"] = {r["id"]: r["memory"]["bytes"] for r in f["rows"]}; run["memory"] = f["memory"]
            if f["render"] != f["out"]: failed(f"the flight at {hz}", f"the scene was drawn at {f['render']}, not {f['out']}")
            save(); say(f"flight at {hz}: {100 * (f['slo']['onTime'] or 0):.1f} % on time, {f['samples']} GPU samples")
        # 3. where the main thread and the garbage come from
        async def profiled(ctx, page):
            await page.evaluate(FLY, {"seconds": 2, "heap": True})
            cdp, seconds = await ctx.new_cdp_session(page), 10
            await browser.start_tracing(page=page, categories=["v8", "disabled-by-default-v8.gc", "devtools.timeline"])
            await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", {"interval": 200}); await cdp.send("Profiler.start")
            await cdp.send("HeapProfiler.startSampling", {"samplingInterval": 32768, "includeObjectsCollectedByMajorGC": True, "includeObjectsCollectedByMinorGC": True})
            await asyncio.sleep(seconds)
            heap = (await cdp.send("HeapProfiler.stopSampling"))["profile"]; cpu = (await cdp.send("Profiler.stop"))["profile"]
            trace = await browser.stop_tracing()
            pathlib.Path(f"{stem}.cpuprofile").write_text(json.dumps(cpu)); pathlib.Path(f"{stem}.heapprofile").write_text(json.dumps(heap)); pathlib.Path(f"{stem}.trace.json").write_bytes(trace)
            gc = [e["dur"] / 1000 for e in json.loads(trace)["traceEvents"] if e.get("ph") == "X" and e.get("name") in ("MinorGC", "MajorGC")]
            return {"seconds": seconds, "cpu": cpu, "heap": heap, "gc": {"count": len(gc), "totalMs": sum(gc), "longestMs": max(gc, default=0)}}
        if not a.quick:
            try: run["profile"] = await flight(browser, base, size, 60, 0, craft, during=profiled); say("CPU, allocation and collection profiles taken")
            except Exception as e: failed("the profiles", e)
            save()
        # 4. does it name what is planted?
        for plant in ("water:gpu:6", "lights:cpu:6") if 60 in run["flights"] else ():
            id, side, _ = plant.split(":")
            of = lambda f: next(r[side]["p50"] for r in f["rows"] if r["id"] == id)
            try: f = await flight(browser, base, size, 60, 8, f"&plant={plant}{craft}")
            except Exception as e: failed(f"the self-check, {plant}", e); continue
            run["plants"].append({"plant": plant, "before": of(run["flights"][60]), "after": of(f)}); save(); say(f"planted {plant}")
        await browser.close()
    server.shutdown()
    save(); (a.out / "latest.json").write_text(json.dumps(run))
    print(file=sys.stderr)
    code = subprocess.run(["node", str(ROOT / "tools/baseline-report.mjs"), str(out), *(["--against", str(a.against)] if a.against else [])]).returncode
    print(f"\nSaved {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out}")
    sys.exit(2 if run["failed"] else code)


if __name__ == "__main__":
    asyncio.run(main())
