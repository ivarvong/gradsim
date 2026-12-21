"""Measure the live C172 final in installed Chrome at full resolution. Run with .venv/bin/python gpu_trace.py."""
import argparse
import functools
import http.server
import json
import os
from pathlib import Path
import statistics
import sys
import threading

from playwright.sync_api import sync_playwright


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


# Measure new pictures and renderer frames independently of rAF. An rAF can
# fire while the pacer skips a draw, and a GPU sample can cover overlapping passes.
TRACE = """async seconds => {
  const next = () => new Promise(requestAnimationFrame);
  const read = () => sim.inspect("hero");
  if (sim.renderer() !== "hero") throw Error("WebGPU did not start");
  if (!await sim.settle(60000)) throw Error("View did not settle");
  flightDeck.handoff();
  const warm = await next();
  while (await next() - warm < 1500) {}
  const t0 = await next(), start = read(), shown = sim.shown(), tick = sim.core.get("tick");
  const canvas = document.getElementById("scene");
  let last = t0, n = shown, id = start.gpuSample?.sample;
  const gpu = [], intervals = [], weather = [];
  let redraws = start.weatherRedraws;
  while (last - t0 < seconds * 1000) {
    const t = await next(), state = read();
    if (state.failed || state.errors.length || sim.paused() || sim.core.get("status") !== 0)
      throw Error("Flight stopped: " + JSON.stringify(state));
    if (state.scale !== 1 || state.render.some((v,i) => v !== state.out[i]) ||
        canvas.width !== state.out[0] || canvas.height !== state.out[1] ||
        state.out.some((v,i) => v !== start.out[i]))
      throw Error("Render scale changed: " + JSON.stringify(state.render));
    if (sim.shown() !== n) {
      if (sim.shown() !== n + 1) throw Error("Multiple draws in a single refresh");
      intervals.push(t - last); last = t; n = sim.shown();
    }
    if (state.weatherRedraws !== redraws) {
      redraws = state.weatherRedraws;
      weather.push({ms:t-t0, redraws, eye:state.eye});
    }
    if (state.gpuSample && state.gpuSample.sample !== id) {
      gpu.push(state.gpuSample);
      id = state.gpuSample.sample;
    }
    if (t - last > 2000) throw Error("No new pictures");
  }
  const end = read();
  sim.pause(true);
  return {size:end.render, tier:sim.tier(), ms:last-t0, frames:end.frame-start.frame,
    shown:n-shown, ticks:sim.core.get("tick")-tick, intervals, gpu, weather, pacing:sim.pacing()};
}"""


def percentile(values, p):
    return round(sorted(values)[int((len(values) - 1) * p)], 2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", type=Path, default=Path(__file__).parent / "web")
    parser.add_argument("--width", type=int, default=1440)
    parser.add_argument("--height", type=int, default=900)
    parser.add_argument("--seconds", type=int, default=10)
    parser.add_argument("--output", type=Path, help="write raw intervals and per-pass timings as JSON")
    parser.add_argument("--min-fps", type=float, default=0)
    parser.add_argument("--max-p95-ms", type=float, help="fail if p95 between new frames exceeds this limit")
    parser.add_argument("--pace", action="store_true", help="exercise the display pacer at fixed quality")
    args = parser.parse_args()
    if min(args.width, args.height, args.seconds) < 1:
        parser.error("width, height and seconds must be positive")
    os.environ["GRADSIM_RENDERER"] = "hero"
    sys.path.insert(0, str(Path(__file__).resolve().parent))  # also allow python -I
    from gate_renderer import HERO_ARGS
    handler = functools.partial(Handler, directory=str(args.assets))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as p:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(channel="chrome", args=HERO_ARGS)
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        url = f"http://127.0.0.1:{server.server_port}/?mode=flight&pilot=dual&t=2026-12-20T18:54:52Z&r=2&start=final&gpuTrace=1"
        page.goto(url + ("&pace=1" if args.pace else ""), wait_until="commit")
        page.wait_for_function("window.flightDeck?.read().panel", timeout=120000)
        result = page.evaluate(TRACE, args.seconds)
        browser.close()
        server.shutdown()
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(result) + "\n")
    if args.pace and not result["pacing"]:
        raise SystemExit("Display pacer did not start")
    if result["tier"] != "high" or result["ticks"] <= 0 or result["frames"] != result["shown"] or result["size"] != [args.width, args.height]:
        raise SystemExit("Flight, draw count or native resolution check failed")
    fps = 1000 * result["frames"] / result["ms"]
    p95 = percentile(result["intervals"], .95)
    late = sum(dt > 25 for dt in result["intervals"])
    print(f'{args.width}x{args.height} {result["tier"]}  {result["frames"]} frames  {fps:.2f} fps  '
          f'frame p95 {p95} ms  {late} intervals over 25 ms')
    spans = [g["spanMs"] for g in result["gpu"] if g.get("spanMs")]
    if spans:
        print(f"GPU {len(spans)} samples  median {statistics.median(spans):.2f} ms  p95 {percentile(spans, .95)} ms")
    else:
        print("No GPU timestamps available")
    if result["pacing"]:
        print(result["pacing"]["label"])
    if fps < args.min_fps:
        raise SystemExit(f"Below {args.min_fps} fps")
    if args.max_p95_ms is not None and p95 > args.max_p95_ms:
        raise SystemExit(f"Frame interval p95 exceeds {args.max_p95_ms} ms")


if __name__ == "__main__":
    main()
