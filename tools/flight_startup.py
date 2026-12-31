"""Measure local WebGPU cold starts: a visitor who presses Fly on the first picture, then a real model turn and keyboard takeover."""
import argparse
import json
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

from flight_deck import Handler, ROOT


def run(browser, url, workers, training):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type in ("error", "warning") else None)
    if not workers:
        page.add_init_script("window.Worker = undefined")
    page.add_init_script("""
        window.stalls = [];
        new PerformanceObserver(list => {
          for (const e of list.getEntries()) stalls.push([e.startTime, e.duration]);
        }).observe({type: "longtask"});
    """)
    page.goto(url + ("&show=approach,ils" if training else ""), wait_until="commit")
    page.wait_for_function("window.flightDeck?.read().panel", timeout=90000)
    assert page.evaluate("sim.renderer()") == "hero", errors
    result = page.evaluate("""async () => {
      const before = flightDeck.read(), start = sim.core.fingerprint(), t = performance.now();
      const step = await flightDeck.step({ms: 200, hold: ["pitch.pull", "throttle.decrease"]});
      return {start, end: sim.core.fingerprint(), kias: before.panel.kias,
        layers: Object.keys(before.training ?? {}), simulatedMs: step.elapsedMs,
        turnWallMs: Math.round(performance.now() - t)};
    }""")
    assert result["kias"] == 65 and result["simulatedMs"] == 200, result
    assert sorted(result["layers"]) == (["approach", "ils"] if training else []), result
    page.evaluate("flightDeck.handoff()")
    page.keyboard.down("w")
    page.wait_for_function("flightDeck.read().pilot === 'human' && sim.controls().flown.throttle > 0.32", timeout=5000)
    page.keyboard.up("w")
    page.wait_for_function("performance.getEntriesByName('sim:hero-frame1-gpu').length", timeout=15000)
    result.update(page.evaluate("""() => {
      const marks = Object.fromEntries(performance.getEntriesByType("mark").map(e => [e.name, Math.round(e.startTime)]));
      const measures = Object.fromEntries(performance.getEntriesByType("measure").map(e => [e.name, Math.round(e.duration)]));
      const tasks = stalls.filter(([start]) => start < marks["sim:frame1"]);
      return {marks, measures, longestTaskMs: Math.round(Math.max(0, ...tasks.map(t => t[1])))};
    }"""))
    page.close()
    assert not errors, errors
    for task in ("airframe", "cabin", "lods", "approach", "terrain", "airport", "water", "trees", "buildings", "roads", "vegetation 0"):
        assert ("sim:prepare-" + task in result["measures"]) == workers, task
    print(json.dumps(dict(workers=workers, **result)), flush=True)
    return result["start"], result["end"]


def visitor(browser, url):
    """Fly pressed on the first picture, as a visitor may: when the flight begins, and the frames while the scenery comes in behind it."""
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    # A page a script drives does not wait for Fly, and waits for the whole world (flight-page.js): this one is to be a visitor's.
    page.add_init_script("""
        Object.defineProperty(Navigator.prototype, "webdriver", {get: () => false});
        window.frames_ = []; window.stalls = [];
        new PerformanceObserver(list => { for (const e of list.getEntries()) stalls.push([e.startTime, e.duration]); }).observe({type: "longtask"});
        // Chrome's own account of a late frame: which scripts ran in it, and how long each held it.
        window.late_ = [];
        new PerformanceObserver(list => { for (const e of list.getEntries()) late_.push({at: e.startTime, ms: Math.round(e.duration), blockedMs: Math.round(e.blockingDuration),
          scripts: e.scripts.map(s => [s.sourceFunctionName || s.invoker, s.sourceURL.split("/").slice(-2).join("/"), Math.round(s.duration)]).sort((a, b) => b[2] - a[2]).slice(0, 4)}); }).observe({type: "long-animation-frame"});
        const mark = performance.mark.bind(performance);
        performance.mark = (name, o) => {
          if (name === "sim:frame1") setTimeout(() => document.getElementById("fly").click(), 0);
          if (name === "sim:fly") { let last = performance.now(); const tick = now => { frames_.push([now, now - last]); last = now; if (!performance.getEntriesByName("sim:ready").length) requestAnimationFrame(tick); }; requestAnimationFrame(tick); }
          return mark(name, o);
        };
    """)
    page.goto(url, wait_until="commit")
    page.wait_for_function("performance.getEntriesByName('sim:ready').length", timeout=90000)
    result = page.evaluate("""() => {
      const at = n => Math.round(performance.getEntriesByName(n)[0]?.startTime), fly = at("sim:fly"), spans = frames_.slice(1).map(f => f[1]).sort((a, b) => a - b);
      const marks = performance.getEntriesByType("mark").filter(e => e.startTime >= fly);
      const worst = late_.filter(e => e.at + e.ms > fly).sort((a, b) => b.ms - a.ms).slice(0, 3).map(e => ({...e, at: Math.round(e.at - fly), after: marks.filter(m => m.startTime <= e.at).at(-1)?.name}));
      return {pictureMs: at("sim:frame1"), flyMs: fly, worldMs: at("sim:ready"), framesMeanwhile: spans.length,
        medianFrameMs: +spans[spans.length >> 1]?.toFixed(1), worstFrameMs: +spans.at(-1)?.toFixed(1), over50: spans.filter(s => s > 50).length,
        longestTaskMs: Math.round(Math.max(0, ...stalls.filter(([t]) => t > fly).map(s => s[1]))), worst, tick: sim.core.get("tick")};
    }""")
    page.close()
    assert not errors, errors
    assert result["tick"] > 0 and result["flyMs"] - result["pictureMs"] < 1000, result
    print(json.dumps(dict(visitor=True, **result)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", nargs="?", type=Path, default=ROOT / "web")
    parser.add_argument("--compare", action="store_true", help="Also check layers off and workers unavailable")
    args = parser.parse_args()
    flags = ["--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"]
    if sys.platform == "darwin":
        flags.append("--use-angle=metal")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(args.directory))) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/?mode=flight&start=final&pilot=dual&t=2026-11-26T20:29:00Z"
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=True, args=flags)
            visitor(browser, url.split("&")[0])
            reference = run(browser, url, True, True)
            if args.compare:
                for workers, training in [(True, False), (False, True)]:
                    actual = run(browser, url, workers, training)
                    assert actual == reference, (actual, reference)
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()
