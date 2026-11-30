"""No holes in the continental base (not in the gate): random places over the conterminous US, random heights from
300 m to 26 km and random views; the page draws the base flat green (`?globe=coverage`), and every pixel below the sea
horizon (the lowest the visible horizon can be: the sphere's dip with the observer's refraction k = 0.13, less a margin
of 0.1 degree) must be green. Checked twice a view: 0.4 s after the move (streaming barely started: the coarse levels
must cover) and once settled. Run from the repository root: python3 -I holes_conus.py <out dir> [count] [seed]"""
import asyncio, base64, io, json, math, os, random, socket, subprocess, sys, time
import numpy as np
from PIL import Image
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.join(ROOT, "shots", "conus", "holes")
N = int(sys.argv[2]) if len(sys.argv) > 2 else 12
SEED = int(sys.argv[3]) if len(sys.argv) > 3 else 1
WEB = os.path.join(ROOT, "web")
K, R = 0.13, 6371000.0


def serve():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0)); port = probe.getsockname()[1]
    server = subprocess.Popen([sys.executable, "-I", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", WEB],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(50):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close(); return server, port
        except OSError:
            time.sleep(0.1)
    raise RuntimeError("no server")


async def check(page, view, fov, name):
    url = await page.evaluate("sim.capture()")
    img = np.asarray(Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))).convert("RGB")).astype(int)
    h, w, _ = img.shape
    eye = await page.evaluate("sim.eye()")
    hm = max(eye["heightMsl"], 1.0)
    dip = math.degrees(math.acos(R / (1 - K) / (R / (1 - K) + hm))) + 0.1
    xs, ys = [], []
    span = fov * w / h
    for k in range(-40, 41):
        az = view["bearing"] + span * 0.6 * k / 40
        p = await page.evaluate(f"sim.project({az}, {-dip})")
        if p: xs.append(p["x"]); ys.append(p["y"])
    order = np.argsort(xs); xs = np.array(xs)[order]; ys = np.array(ys)[order]
    green = (img[..., 1] > img[..., 0] + 40) & (img[..., 1] > img[..., 2] + 40)
    bad = 0; below = 0
    for x in range(w):
        y0 = int(math.ceil(np.interp(x, xs, ys))) + 2
        if y0 >= h: continue
        col = green[max(y0, 0):, x]
        below += col.size; bad += int((~col).sum())
    if bad:
        Image.fromarray(img.astype(np.uint8)).save(os.path.join(OUT, name + ".png"))
    return {"below_horizon_px": below, "not_covered_px": bad}


async def main():
    os.makedirs(OUT, exist_ok=True)
    rnd = random.Random(SEED)
    server, port = serve()
    results = []
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
            page = await b.new_page(viewport={"width": 640, "height": 400})
            await page.goto(f"http://127.0.0.1:{port}/index.html?place=conus&globe=coverage&rate=0&quality=high")
            await page.wait_for_function("window.sim && window.sim.observer", timeout=240000)
            await page.evaluate("sim.layer('clouds', false)")
            for i in range(N):
                lat, lon = rnd.uniform(25.5, 48.5), rnd.uniform(-123.5, -68.0)
                hm = math.exp(rnd.uniform(math.log(300), math.log(26000)))
                view = {"bearing": rnd.uniform(0, 360), "elevation": rnd.uniform(-60, 2), "fov": rnd.choice([2, 20, 60, 90])}
                await page.evaluate(f"sim.set({json.dumps({'lat': lat, 'lon': lon, 'h': hm, 'ref': 'ground', 'paused': True, 't': '2026-11-28T18:00:00Z', **view})})")
                await page.evaluate("sim.settle(400)")
                early = await check(page, view, view["fov"], f"{i:02d}-early")
                await page.evaluate("sim.settle(45000)")
                late = await check(page, view, view["fov"], f"{i:02d}-settled")
                r = {"i": i, "lat": round(lat, 3), "lon": round(lon, 3), "agl_m": round(hm), **view, "early": early, "settled": late}
                print(json.dumps(r), flush=True); results.append(r)
            await b.close()
    finally:
        server.terminate()
    json.dump(results, open(os.path.join(OUT, "holes.json"), "w"), indent=1)
    print("views", len(results), "with holes early", sum(r["early"]["not_covered_px"] > 0 for r in results),
          "settled", sum(r["settled"]["not_covered_px"] > 0 for r in results))


if __name__ == "__main__":
    asyncio.run(main())
