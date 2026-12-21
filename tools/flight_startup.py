"""Measure local WebGPU cold starts, with a real model turn and keyboard takeover."""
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
    for task in ("aircraft", "lods", "approach", "water", "vegetation"):
        assert ("sim:prepare-" + task in result["measures"]) == workers, task
    print(json.dumps(dict(workers=workers, **result)), flush=True)
    return result["start"], result["end"]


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
            reference = run(browser, url, True, True)
            if args.compare:
                for workers, training in [(True, False), (False, True)]:
                    actual = run(browser, url, workers, training)
                    assert actual == reference, (actual, reference)
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()
