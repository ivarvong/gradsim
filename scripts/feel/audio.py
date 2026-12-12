"""The page's sound (web/sound.js), rendered offline in a browser and measured: nobody can listen to a headless
Chrome, so each voice is rendered through an OfflineAudioContext by the same code the page runs, and its level,
spectrum and clipping are read from the samples.
Run from the repository root: python3 -I scripts/feel/audio.py [out.json]"""
import asyncio, json, os, socket, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEB = os.path.join(ROOT, "web")

def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try: socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError: time.sleep(0.1)
    raise RuntimeError("web server did not start")

RENDER = r"""async (cases) => {
  const { createSound } = await import("/sound.js");
  const SR = 44100;
  // An in-place radix-2 FFT (real input), magnitudes of the first half.
  const spectrum = (x) => {
    const n = x.length, re = Float64Array.from(x), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] *= 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
    for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) { const ang = -2 * Math.PI / len;
      for (let i = 0; i < n; i += len) for (let k = 0; k < len / 2; k++) { const c = Math.cos(ang * k), s = Math.sin(ang * k), a = i + k, b = a + len / 2;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c; re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; } }
    const m = new Float64Array(n / 2); for (let i = 0; i < n / 2; i++) m[i] = Math.hypot(re[i], im[i]); return m;
  };
  const db = (v) => (v > 0 ? +(20 * Math.log10(v)).toFixed(1) : -Infinity);
  const out = {};
  for (const c of cases) {
    const seconds = c.seconds ?? 3, ctx = new OfflineAudioContext(1, SR * seconds, SR);
    const sound = createSound({ context: ctx, volume: c.volume ?? 0.7, muted: !!c.muted });
    const events = [];
    for (let k = 0; k < seconds * 60; k++) {
      const t = k / 60;
      ctx.suspend(t).then(() => {
        const s = typeof c.at === "string" ? (0, eval)(c.at)(t) : c.state;
        sound.step(s.rpm ?? 0, s.kt ?? 0, s.mach ?? 0, !!s.ab, !!s.stall, s);
        for (const e of c.events ?? []) if (!e.done && t >= e.t) { e.done = true; const r = e.type === "touchdown" ? sound.touchdown(e.sink, e.kt, e.first) : sound.crash(e.kt); events.push({ type: e.type, asked: e.t, scheduled: r.at, stepAt: t }); }
        ctx.resume();
      });
    }
    const buf = await ctx.startRendering(), x = buf.getChannelData(0);
    const from = Math.round((c.from ?? 1) * SR), to = Math.min(x.length, Math.round((c.to ?? seconds) * SR));
    let peak = 0, sum = 0, clipped = 0, peakAll = 0;
    for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peakAll) peakAll = a; if (a >= 0.999) clipped++; }
    for (let i = from; i < to; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sum += x[i] * x[i]; }
    const N = 32768, seg = x.subarray(Math.max(0, to - N), to), mag = spectrum(seg.length === N ? seg : Float32Array.from({ length: N }, (_, i) => seg[i] ?? 0));
    const hz = (i) => i * SR / N, band = (lo, hi) => { let e = 0; for (let i = Math.ceil(lo * N / SR); i < Math.min(mag.length, hi * N / SR); i++) e += mag[i] * mag[i]; return e; };
    const total = band(10, 20000) || 1e-30;
    // Peaks: local maxima at least 30 dB under the strongest, strongest first.
    let top = 0; for (let i = 2; i < mag.length; i++) if (mag[i] > top) top = mag[i];
    const peaks = [];
    for (let i = 3; i < mag.length - 3; i++) if (mag[i] > mag[i - 1] && mag[i] > mag[i + 1] && mag[i] > mag[i - 2] && mag[i] > mag[i + 2] && mag[i] > top * 0.0316) peaks.push([+hz(i).toFixed(1), db(mag[i] / top)]);
    peaks.sort((a, b) => b[1] - a[1]);
    // Envelope in 20 ms windows over the whole render (for the one-shot events): peak level per window, dBFS.
    const env = []; const w = Math.round(SR * 0.02);
    for (let i = 0; i + w <= x.length; i += w) { let p = 0; for (let j = i; j < i + w; j++) p = Math.max(p, Math.abs(x[j])); env.push(p); }
    const strongest = peaks.length ? peaks[0][0] : null;
    out[c.name] = { rmsDb: db(Math.sqrt(sum / Math.max(1, to - from))), peakDb: db(peak), peakAllDb: db(peakAll), clipped,
      bandsPct: { sub100: +(100 * band(10, 100) / total).toFixed(1), b100_500: +(100 * band(100, 500) / total).toFixed(1), b500_2k: +(100 * band(500, 2000) / total).toFixed(1), over2k: +(100 * band(2000, 20000) / total).toFixed(1) },
      strongestHz: strongest, peaks: peaks.slice(0, 10), partials: peaks.length,
      // How much of the energy is the single strongest partial (a pure tone is near 100 %).
      strongestSharePct: strongest === null ? null : +(100 * band(strongest - 4, strongest + 4) / total).toFixed(1),
      levels: sound.levels(), events,
      env: c.events ? env.map((v) => db(v)) : undefined };
  }
  return out;
}"""

CASES = [
    {"name": "silence: engine stopped, at rest", "state": {"rpm": 0, "kt": 0, "onGround": True, "groundKt": 0}},
    {"name": "idle on the ground, 700 rpm", "state": {"rpm": 700, "kt": 0, "load": 0.05, "onGround": True, "groundKt": 0}},
    {"name": "take-off power, 2500 rpm, static", "state": {"rpm": 2500, "kt": 0, "load": 1, "onGround": True, "groundKt": 0}},
    {"name": "take-off roll, 2500 rpm, 45 kt on pavement", "state": {"rpm": 2500, "kt": 45, "load": 1, "onGround": True, "groundKt": 45, "paved": True}},
    {"name": "idle roll-out, 900 rpm, 45 kt on pavement", "state": {"rpm": 900, "kt": 45, "load": 0.05, "onGround": True, "groundKt": 45, "paved": True}},
    {"name": "idle roll-out, 900 rpm, 45 kt on grass", "state": {"rpm": 900, "kt": 45, "load": 0.05, "onGround": True, "groundKt": 45, "paved": False}},
    {"name": "cruise, 2400 rpm, 105 kt", "state": {"rpm": 2400, "kt": 105, "load": 0.7}},
    {"name": "cruise, 2400 rpm closed throttle (load 0.1), 105 kt", "state": {"rpm": 2400, "kt": 105, "load": 0.1}},
    {"name": "cruise with 10 degrees of slip", "state": {"rpm": 2400, "kt": 105, "load": 0.7, "betaDeg": 10}},
    {"name": "glide, 1100 rpm, 60 kt", "state": {"rpm": 1100, "kt": 60, "load": 0.05}},
    {"name": "stall: buffet 0.8 and the horn, 1100 rpm, 48 kt", "state": {"rpm": 1100, "kt": 48, "load": 0.05, "buffet": 0.8, "stall": True}},
    {"name": "flap motor running (glide)", "at": "(t) => ({ rpm: 1100, kt: 60, load: 0.05, flapDeg: 3 * t })"},
    {"name": "engine alone: rpm from 1000 to 2600 over 3 s", "at": "(t) => ({ rpm: 1000 + 1600 * t / 3, kt: 0, load: 0.3 + 0.7 * t / 3 })", "from": 0.2},
    {"name": "touchdown 100 ft/min at 50 kt (idle)", "state": {"rpm": 900, "kt": 50, "load": 0.05, "onGround": True, "groundKt": 50}, "events": [{"type": "touchdown", "t": 1.5, "sink": 100, "kt": 50}], "from": 1.5, "to": 1.9},
    {"name": "touchdown 600 ft/min at 55 kt (idle)", "state": {"rpm": 900, "kt": 55, "load": 0.05, "onGround": True, "groundKt": 55}, "events": [{"type": "touchdown", "t": 1.5, "sink": 600, "kt": 55}], "from": 1.5, "to": 1.9},
    {"name": "crash at 80 kt under full power", "at": "(t) => ({ rpm: 2500, kt: 80, load: 1, ended: t >= 1.5 })", "events": [{"type": "crash", "t": 1.5, "kt": 80}], "from": 1.5, "to": 2.3},
    {"name": "worst case: full power, 160 kt, slip 15, buffet 1, horn, grass at 60 kt, hard touchdown, volume 1", "volume": 1,
     "state": {"rpm": 2700, "kt": 160, "load": 1, "betaDeg": 15, "buffet": 1, "stall": True, "onGround": True, "groundKt": 60, "paved": False}, "events": [{"type": "touchdown", "t": 1.5, "sink": 1200, "kt": 60}], "from": 1.0},
    {"name": "muted (cruise)", "muted": True, "state": {"rpm": 2400, "kt": 105, "load": 0.7}},
    {"name": "paused (cruise)", "state": {"rpm": 2400, "kt": 105, "load": 0.7, "paused": True}},
    {"name": "jet: Mach 3 in afterburner", "state": {"rpm": 0, "kt": 400, "mach": 3, "ab": True}},
]

async def main():
    server, port = serve()
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            page = await browser.new_page()
            await page.goto(f"http://127.0.0.1:{port}/vendor/", wait_until="commit")   # any page of the origin: only the module is needed
            res = await page.evaluate(RENDER, CASES)
            await browser.close()
    finally:
        server.terminate()
    for name, r in res.items():
        ev = "".join(f"  [{e['type']} asked {e['asked']:.3f} s, starts {e['scheduled']:.3f} s]" for e in r["events"])
        print(f"{name}\n    rms {r['rmsDb']} dBFS  peak {r['peakDb']}  whole-render peak {r['peakAllDb']}  clipped samples {r['clipped']}  bands % <100/100-500/500-2k/>2k "
              f"{r['bandsPct']['sub100']}/{r['bandsPct']['b100_500']}/{r['bandsPct']['b500_2k']}/{r['bandsPct']['over2k']}  strongest {r['strongestHz']} Hz ({r['strongestSharePct']} % of energy)  partials within 30 dB: {r['partials']}{ev}")
    if len(sys.argv) > 1:
        with open(sys.argv[1], "w") as f: json.dump(res, f, indent=1)
    return res

if __name__ == "__main__":
    asyncio.run(main())
