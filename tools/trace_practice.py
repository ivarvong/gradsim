"""Run the feedback pilot in installed Chrome and trace every frame through rollout."""
import argparse
import functools
import http.server
import json
import sys
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from gpu_trace import Handler, percentile
from browser_hardware import HERO_ARGS

FLY = """async start => {
  const ils = start === 'ils', idle = start === 'power180', pilot = practicePilot(ils, idle);
  const renderer = sim.renderer(), hero = renderer === 'hero', deck = flightDeck;
  if (hero === ils || !await sim.settle(60000)) throw Error('Unexpected renderer or unsettled scene');
  const scene = document.querySelector('#scene'), next = () => new Promise(requestAnimationFrame);
  for (let i=0;i<12;i++) await next();
  const gpu = [], changes = [], track = [], wheel = [], commands = [], phases = [], callbacks = [];
  function inspect() {
    const s = sim.inspect(hero ? 'hero' : 'pipeline');
    const size = hero ? s.render : s.scene;
    if (!hero && (s.samples!==4 || !s.hdr || sim.inspect("clouds")?.mode!=="volume"))
      throw Error("Lost MSAA, HDR or volumetric clouds");
    if (s.failed || s.errors?.length || sim.tier() !== 'high' || sim.renderScale() !== 1 ||
        scene.width !== 2560 || scene.height !== 1600 || size[0] !== 2560 || size[1] !== 1600)
      throw Error('Rendering failure or quality change '+JSON.stringify(s));
    return s;
  }
  const initial = inspect(), first = sim.core.get('tick'), shown = sim.shown();
  let lastDraw = performance.now(), lastFrame = 0, measured = sim.pacing()?.gpu?.measured ?? 0, hornHeight = 0;
  let running = true, error, id=initial.gpuSample?.sample, wx=initial.weatherRedraws;
  function observe(t) {
    if (!running) return;
    try {
      const s = inspect(), frame=sim.shown()-shown;
      callbacks.push([frame,t-t0,performance.now()-t]);
      if (frame !== lastFrame) { lastFrame = frame; lastDraw = performance.now(); }
      if (performance.now() - lastDraw > 3000) throw Error("Rendering stalled");
      if (!hero) {
        const g=sim.pacing()?.gpu;
        if (g && g.measured !== measured) {
          measured = g.measured;
          gpu.push([frame,g.last,[]]);
        }
      }
      if (s.gpuSample && id!==s.gpuSample.sample) {
        id=s.gpuSample.sample;
        gpu.push([frame,s.gpuSample.spanMs,s.gpuSample.intervals]);
      }
      if (wx!==s.weatherRedraws) { wx=s.weatherRedraws; changes.push([frame,wx,s.eye]); }
    } catch (e) { error=e; deck.handoff(); return; }
    requestAnimationFrame(observe);
  }
  const t0=await next();
  sim.frameLog(true);
  let obs=deck.read(), phase, maxLoc=0, maxGs=0;
  for (let i=0;i<4200;i++) {
    if (error) throw error;
    if (obs.interrupted || obs.mode!=='live' || obs.autopilot || obs.pilot!=='model' ||
        (idle && obs.hud.throttlePct!==0)) throw Error('Flight interrupted '+JSON.stringify(obs));
    const cmd=pilot(obs,i/10), r=obs.training.pattern;
    if (obs.stallHorn) hornHeight=Math.max(hornHeight,parseInt(obs.hud.height)||0);
    if (phase!==cmd.phase) { phase=cmd.phase; phases.push([phase,i/10,sim.shown()-shown]); }
    if (ils && phase==='final' && r.heightFt>200) {
      const rx=obs.training.ils;
      if (![rx.localizer,rx.glideslope].every(Number.isFinite)) throw Error('Lost ILS');
      maxLoc=Math.max(maxLoc,Math.abs(rx.localizer));
      maxGs=Math.max(maxGs,Math.abs(rx.glideslope));
    }
    if (i%10===0) {
      const p=sim.pacing(), n=sim.shown()-shown;
      track.push([i/10,n,phase,r.alongFt,r.rightFt,r.heightFt,obs.panel.kias,obs.hud.throttlePct,p?.targetHz]);
      if (i%100===0) console.log('FLIGHT',start,i/10,phase,n,(1000*n/(performance.now()-t0)).toFixed(2),p?.label);
    }
    if (phase==='rollout' && obs.panel.kias<4) break;
    const input={ms:100,hold:cmd.hold,tap:cmd.tap,axes:cmd.axes};
    wheel.push(obs.controls.trim);
    commands.push(input);
    const pending=deck.step(input);
    if (!i) requestAnimationFrame(observe);
    obs=await pending;
    if (obs.elapsedMs!==100) throw Error('Missed control interval');
  }
  running=false;
  if (error) throw error;
  inspect();
  const frames=sim.shown()-shown, log=sim.frameLog(), r=obs.training.pattern;
  const intervals=log.t.map((t,i)=>t-(i?log.t[i-1]:t0));
  return {start,renderer,size:[scene.width,scene.height],tier:sim.tier(),first,
    fingerprint:sim.core.fingerprint(),ticks:sim.core.get('tick')-first,frames,ms:log.t.at(-1)-t0,
    intervals,log,callbacks,gpu,hornHeight,gpuMethod:hero?"WebGPU timestamps":"WebGL fence latency",changes,track,wheel,commands,phases,maxLoc,maxGs,landings:r.landings,
    touchdown:r.history[0],stop:[obs.hud.height,obs.panel.kias,r.alongFt,r.rightFt],pacing:sim.pacing()};
}"""


def fly(browser, port, start, out):
    page = browser.new_page(viewport={"width": 2560, "height": 1600}, device_scale_factor=1)
    faults = []

    def console(message):
        text = message.text
        if message.type == "error" or (message.type == "warning" and (
                "failed to start" in text or text.startswith(("veg:", "GPU timing unavailable")))):
            faults.append(text[:500])
        if text.startswith("FLIGHT") or message.type == "error":
            print(text[:300])

    page.on("pageerror", lambda e: faults.append(str(e)[:500]))
    page.on("console", console)
    url = f"http://127.0.0.1:{port}/?mode=flight&pilot=dual&t=2026-12-20T18:54:52Z&start={start}&quality=high&pace=1&gpuTrace=sample&show=approach,energy,pattern"
    if start == "ils":
        url += ",ils&place=kjac&wx=marine-layer"
    page.goto(url, wait_until="commit")
    page.wait_for_function("window.flightDeck?.read().training?.pattern", timeout=120000)
    if faults:
        raise RuntimeError(faults)
    pilot = (ROOT / 'tools/practice-pilot.mjs').read_text().replace("export function", "function")
    data = page.evaluate("async start => {\n" + pilot + "\nreturn (" + FLY + ")(start)}", start)
    data["faults"] = faults
    data["url"] = url.split("/?", 1)[1]
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{start}.json").write_text(json.dumps(data, separators=(',', ':')))
    page.screenshot(path=str(out / f"{start}.png"))
    page.close()
    return review(data)


def review(data):
    """Check the full measured interval. No warm frames after release or long frames discarded."""
    start, gaps, frames = data["start"], data["intervals"], data["frames"]
    td, stop = data.get("touchdown"), data["stop"]
    fps = 1000 * frames / data["ms"]
    print(start, data["renderer"], data["fingerprint"], td, stop)
    missed = sum(max(0, round(t * .06) - 1) for t in gaps)
    print(f"{frames} frames {fps:.3f} fps, p95 {percentile(gaps,.95):.2f} ms, "
          f"worst {max(gaps):.1f} ms, gaps>25ms {sum(t>25 for t in gaps)}, lost slots {missed}")
    errors = list(data.get("faults", []))
    if not data["gpu"]:
        errors.append("No GPU timing samples")
    if (len(gaps) != frames or sum(data["log"]["ticks"]) != data["ticks"]
            or data["ticks"] != len(data["commands"]) * 12):
        errors.append("Incomplete frame or tick trace")
    if missed or fps < 59.99 or max(gaps) > 17 or abs(data["ms"] - data["ticks"] * 1000 / 120) > 17:
        errors.append("Missed native 60 Hz cadence")
    if (data["landings"] != 1 or not td or not td["onRunway"] or td["first"] == "nose"
            or td["sinkFpm"] >= 350 or abs(td["acrossFt"]) >= 15 or abs(td["crabDeg"]) >= 5
            or not 0 <= td["targetErrorFt"] < (200 if start == "power180" else 350)
            or data["hornHeight"] >= 30 or stop[0] != "ON GROUND" or stop[1] >= 4 or abs(stop[3]) >= 30):
        errors.append("Landing outside practice limits")
    if start == "ils" and (data["maxLoc"] >= .15 or data["maxGs"] >= .4):
        errors.append("ILS deviation outside practice limits")
    if start == "runway" and [p[0] for p in data["phases"]] != [
        "takeoff", "climb", "cross", "downwind", "abeam", "base", "final", "flare", "rollout"
    ]:
        errors.append("Incomplete circuit")
    if not any(cmd["axes"]["trim"] for cmd in data["commands"]):
        errors.append("No trim input")
    for error in errors:
        print(start, error)
    return not errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('starts', nargs='*', default=['runway', 'power180', 'ils'])
    parser.add_argument('--assets', type=Path, default=ROOT / "web")
    parser.add_argument('--out', type=Path, default=ROOT / "out/flights/native")
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=str(args.assets))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as p:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        passed = True
        for start in args.starts:
            if start not in ("runway", "power180", "ils"):
                parser.error("Expected runway, power180 or ils")
            browser = p.chromium.launch(channel="chrome", args=HERO_ARGS)
            passed &= fly(browser, server.server_port, start, args.out)
            browser.close()
        server.shutdown()
    if not passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
