"""C172 visual review. Run .venv/bin/python -I cabin_check.py --renderer both."""
import argparse
import asyncio
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from math import radians
from pathlib import Path
import sys
import threading

from PIL import Image, ImageStat
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import gate_renderer as R

# Matched positions, including views where a twisted seat or trim edge is seen end-on.
LOOKS = [
    ("pilot", 0, 0), ("left-vent", -33, 19), ("right-vent", 61, 13),
    ("left-header", -85, 48), ("console", 43, 48), ("right-header", 85, 48),
    ("left-post", -132, 12), ("passenger", 85, 12), ("rear-post", 132, 12),
    ("left-shoulder", -132, -25), ("belts", 0, -54), ("right-shoulder", 132, -25),
]
SIZE = [2560, 1600]
LIGHTING = [
    ("vent", -33, 19, "18:54"), ("roof", 43, 48, "18:54"), ("seat", 85, -14, "18:54"),
    ("day", 0, -14, "18:54"), ("low", 0, -14, "21:00"), ("side", 54, -18, "21:00"),
    ("night", 0, -14, "04:00"),
]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def check_light(name, image):
    """Display-space regression checks specific to the seated C172 cameras above."""
    assert list(image.size) == SIZE
    if name == "roof":
        # Left and right headliner directly above each visor, compared with
        # the same material 160 pixels away. A bright seam or solid black
        # patch is a failure even if the whole view changes exposure.
        def level(x, y):
            patch = image.crop((x - 21, y - 13, x + 21, y + 13))
            return ImageStat.Stat(patch.convert("L")).median[0]

        for x, y in [(480, 469), (1747, 1123)]:
            shade, open_liner = level(x, y), level(x, y - 160)
            assert 0.25 * open_liner < shade < 0.82 * open_liner, (name, x, shade, open_liner)
    if name in ("day", "low", "night"):
        # ASI, altimeter and upper CDI. Check three black dials for both
        # veiling reflections and lost illumination across the day.
        for x in (1093, 1467, 1653):
            patch = image.crop((x - 53, 659, x + 53, 765)).convert("L")
            pixels = sorted(patch.tobytes())
            contrast = pixels[int(len(pixels) * 0.95)] - pixels[len(pixels) // 2]
            assert contrast >= 75, (name, x, contrast)


async def capture(browser, base, lighting):
    out = Path(R.out("cabin-light" if lighting else "cabin"))
    out.mkdir(exist_ok=True)
    page = await browser.new_page(viewport=dict(width=SIZE[0], height=SIZE[1]), device_scale_factor=1)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    url = "/?mode=flight&pilot=dual&start=power180&quality=high&t=2026-12-20T18:54:52Z&r="
    await page.goto(base + url + ("2" if R.HERO else "1"), wait_until="commit")
    await page.wait_for_function("window.flightDeck?.read().panel", timeout=90000)
    await R.require(page)
    ready = await page.evaluate("sim.pause(true); sim.renderScale(1); sim.settle(30000)")
    assert ready, "Initial scene failed to settle"
    looks = LIGHTING if lighting else [(*pose, None) for pose in LOOKS]
    sheet = Image.new("RGB", (3 * 640, ((len(looks) + 2) // 3) * 400))
    for i, (name, yaw, pitch, utc) in enumerate(looks):
        pose = dict(yaw=radians(yaw), pitch=radians(pitch))
        ready = await page.evaluate("""async ([view, utc]) => {
            if (utc) sim.setTime("2026-12-20T" + utc + ":52Z");
            sim.camera(view);
            if (utc && sim.renderer() === "hero") {
                // As in dial_check, wait for actual meter samples across
                // multiple frames after the large jump from dusk to dark.
                const deadline = performance.now() + 25000;
                let steady = 0;
                while (steady < 25) {
                    if (performance.now() > deadline) throw Error("Exposure did not stabilize at " + utc);
                    await new Promise(requestAnimationFrame);
                    await sim.settle(0);
                    steady = sim.inspect("hero").exposureSteady ? steady + 1 : 0;
                }
            } else {
                if (!await sim.settle(10000)) return false;
                if (utc) for (let n = 0; n < 25; n++) {
                    await new Promise(requestAnimationFrame);
                    await sim.settle(0);
                }
            }
            return sim.paused() && sim.tier() === "high" && sim.renderScale() === 1;
        }""", [pose, utc])
        assert ready, name
        view = await page.evaluate("sim.camera()")
        assert view["mode"] == "cockpit" and all(abs(view[k] - v) < 1e-5 for k, v in pose.items()), (name, view)
        if R.HERO:
            info = await page.evaluate("sim.inspect('hero')")
            assert info["out"] == info["render"] == SIZE and not info["errors"] and not info["failed"], info
            if lighting:
                assert info["exposureSteady"] and (info["sun"][1] < -6) == (name == "night"), (name, info["exposure"], info["sun"])
        else:
            info = await page.evaluate("sim.inspect('pipeline')")
            assert info["canvas"] == info["scene"] == SIZE, info
        path = out / (name + ".png")
        await page.screenshot(path=path)
        with Image.open(path) as im:
            if lighting:
                check_light(name, im)
            sheet.paste(im.resize((640, 400), Image.Resampling.LANCZOS), (i % 3 * 640, i // 3 * 400))
        print(name, flush=True)
    sheet.save(out / "review.jpg", quality=95)
    print(out / "review.jpg")
    assert not errors, errors


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lighting", action="store_true", help="Capture daytime, low sun and night lighting")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=ROOT / "web")) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            async with async_playwright() as pw:
                browser = await pw.chromium.launch(channel="chrome", headless=True, args=R.HERO_ARGS)
                await capture(browser, f"http://127.0.0.1:{server.server_port}", args.lighting)
                await browser.close()
        finally:
            server.shutdown()
    R.finish()


if __name__ == "__main__":
    asyncio.run(main())
