"""Seat-view regression gate. Run with .venv/bin/python -I dial_check.py --renderer both.

Measure lossless compositor pixels, including upscaling, lighting and overlays.
Keep the reference and test crops, even on failure. Fixed framing is deliberate:
changing an installation or moving the pilot requires reviewing its sample regions.
"""
import asyncio
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from math import atan, degrees
import io
import json
from pathlib import Path
import sys
import threading

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageStat
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import gate_renderer as R

# CSS pixels at the rest eye. Sample the tick and numeral annulus, excluding
# the needle pivot, bezel, screws and background. A blank face must fail even
# when its chrome rim is crisp.
FACES = {"airspeed": (607, 681), "altitude": (833, 682), "heading": (720, 812), "vsi": (833, 812)}
CLIP = dict(x=520, y=600, width=720, height=288)
OUT = Path(R.out("dials"))


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def read_airspeed(image, dpr):
    """Fit the shaft and counterweight inside the numerals in the 60–90 knot sector.

    Fitting the slope with a free intercept tolerates the pilot's head
    moving a few pixels without changing the measured needle angle.
    """
    x0, y0 = FACES["airspeed"]
    x0 = (x0 - CLIP["x"]) * dpr
    y0 = (y0 - CLIP["y"]) * dpr
    grey = image.convert("L")
    points = []
    for x in [*range(x0 - 7*dpr, x0 - 5*dpr), *range(x0 + 7*dpr, x0 + 20*dpr)]:
        col = [(y, max(0, grey.getpixel((x, y)) - 78)) for y in range(y0 - 7*dpr, y0 + 12*dpr)]
        mass = sum(w for _, w in col)
        if mass > 12*dpr:
            points.append((x, sum(y*w for y,w in col) / mass))
    if len(points) < 10*dpr:
        return None
    mean_x = sum(x for x, _ in points) / len(points)
    slope = sum((x-mean_x)*y for x,y in points) / sum((x-mean_x)**2 for x,_ in points)
    return round(40 + (60 + degrees(atan(slope))) / 1.875, 1)


def detail(image, dpr):
    """RMS luminance step across one CSS pixel and robust ink/background separation."""
    grey = image.convert("L")
    dx = ImageChops.difference(grey, ImageChops.offset(grey, dpr, 0))
    dy = ImageChops.difference(grey, ImageChops.offset(grey, 0, dpr))
    scores = {}
    for face, (cx, cy) in FACES.items():
        x, y = (cx - CLIP["x"]) * dpr, (cy - CLIP["y"]) * dpr
        mask = Image.new("L", grey.size)
        for radius, value in [(43, 255), (20, 0)]:
            r = radius * dpr
            ImageDraw.Draw(mask).ellipse((x-r, y-r, x+r, y+r), fill=value)
        step = sum(ImageStat.Stat(c, mask).rms[0] ** 2 for c in [dx, dy]) ** 0.5
        hist = grey.histogram(mask)
        def percentile(f):
            n = f * sum(hist)
            for i, count in enumerate(hist):
                n -= count
                if n <= 0:
                    return i
        scores[face] = dict(edge=round(step, 2), contrast=percentile(.98) - percentile(.2))
    return scores


def check_stack(image, dpr, label, failures):
    # Use the installed instruments, not the surrounding screws and bezel.
    # A painted blanking plate used to pass the primary dial tests.
    for name, box in [("NAV 2 head", (392, 170, 463, 251)), ("COM/NAV 1", (523, 66, 696, 118)),
                      ("COM/NAV 2", (523, 147, 696, 204))]:
        crop = image.crop(tuple(x * dpr for x in box))
        pixels = crop.getcolors(maxcolors=crop.width * crop.height)
        if name == "NAV 2 head":
            count = sum(n for n, rgb in pixels if min(rgb) > 88)
        else:
            count = sum(n for n, (r, g, b) in pixels if r > 80 and r > 1.35 * g and r > 1.7 * b)
        if count < 150 * dpr ** 2:
            failures.append(f"{label} {name} appears blank ({count} lit pixels)")


async def check_weather(browser, base, failures):
    page = await browser.new_page(viewport=dict(width=1440, height=900))
    page.on("pageerror", lambda err: failures.append(str(err)))
    await page.goto(base + "/?mode=flight&place=kjac&start=ils&wx=marine-layer&pilot=dual"
                    "&t=2026-12-20T18:54:52Z&show=pattern,energy,ils,approach", wait_until="commit")
    await page.wait_for_function("window.flightDeck?.read().panel", timeout=90000)
    await page.evaluate("sim.settle(2000)")
    nav = await page.evaluate("flightDeck.read().panel.nav")
    assert nav["frequencyMHz"] == 109.1 and nav["mode"] == "ILS"
    shot = await page.screenshot(path=OUT / "kjac.png")
    check_stack(Image.open(io.BytesIO(shot)).convert("RGB").crop((520, 600, 1240, 888)), 1, "KJAC", failures)
    for width, height in [(1440, 900), (1280, 720)]:
        await page.set_viewport_size(dict(width=width, height=height))
        await page.evaluate("sim.camera({mode:'chase'}); sim.settle(800)")
        bounds = await page.evaluate("""() => {
          const stack = document.querySelector('#training').getBoundingClientRect();
          const seat = document.querySelector('#pilotSeat').getBoundingClientRect();
          return [stack.x, stack.bottom, seat.x - innerWidth / 2];
        }""")
        if bounds[0] < 80 or bounds[1] > height or bounds[2] < 160:
            failures.append(f"training overlaps tapes or goes off-screen at {width}: {bounds}")
    await page.close()


async def capture(browser, base, dpr, failures):
    page = await browser.new_page(viewport=dict(width=1440, height=900), device_scale_factor=dpr)
    page.on("pageerror", lambda err: failures.append(str(err)))
    page.on("console", lambda msg: failures.append(msg.text) if msg.type == "error" else None)
    await page.goto(base + "/?mode=flight&start=final&pilot=dual&t=2026-12-20T18:54:52Z&r=" + ("2" if R.HERO else "1"),
                    wait_until="commit")
    await page.wait_for_function("window.flightDeck?.read().panel", timeout=90000)
    await R.require(page)
    assert await page.evaluate("flightDeck.read().panel.kias === 65 && sim.camera().mode === 'cockpit'")
    rows = {}
    ref = None
    scale_ref = None
    for label, scale, hour in [("day", 1, "18:54"), ("reduced", .6, "18:54"), ("night", 1, "04:00"), ("downwind", 1, "18:54")]:
        await page.evaluate("""async ([scale, time, start]) => {
          if (start) {
            sim.start('power180');
            sim.layer('energy', true);
            sim.layer('pattern', true);
            sim.pause(true);
          }
          sim.setTime('2026-12-20T' + time + ':00Z');
          sim.renderScale(scale);
          await sim.settle(0);
        }""", [scale, hour, label == "downwind"])
        # Rebuilds are asynchronous. A read before allocation can silently
        # measure the previous configuration (and pass the reduced case).
        if R.HERO:
            await page.wait_for_function("""scale => {
              const {out, render} = sim.inspect('hero');
              const cap = Math.min(1, Math.sqrt(4096000 / (out[0]*out[1])));
              return render.every((n,i) => Math.abs(n - out[i]*cap*scale) < 1);
            }""", arg=scale, timeout=60000)
            await page.evaluate("""async () => {
              const deadline = performance.now() + 25000;
              let steadyFrames = 0;
              while (steadyFrames < 18 && performance.now() < deadline) {
                await new Promise(requestAnimationFrame);
                await sim.settle(0);
                steadyFrames = sim.inspect('hero').exposureSteady ? steadyFrames + 1 : 0;
              }
            }""")
            info = await page.evaluate("sim.inspect('hero')")
            print(info["exposure"], info["sun"], info["light"], flush=True)
            if not info["exposureSteady"] or info["errors"] or info["failed"] or (info["sun"][1] < -6) != (label == "night"):
                failures.append(f"{label}: renderer or light failure {info}")
        else:
            await page.evaluate("sim.settle(1800)")
            pipeline = await page.evaluate("sim.inspect('pipeline')")
            if any(abs(n - scale * full) > 1 for n, full in zip(pipeline["scene"], pipeline["canvas"])):
                failures.append(f"{label}: WebGL scene size {pipeline['scene']} at {scale}")
        actual = await page.evaluate("sim.renderScale()")
        if label == "downwind":
            # Exercise input handoff, overlays and a live, changing frame.
            await page.evaluate("sim.pause(false)")
            await page.wait_for_function("t => sim.core.get('tick') > t + .4 * sim.core.schema.tick_hz",
                                         arg=await page.evaluate("sim.core.get('tick')"))
        before = await page.evaluate("sim.readings().airspeed")
        png = await page.screenshot(clip=CLIP)
        indicated = await page.evaluate("sim.pause(true); sim.readings().airspeed")
        image = Image.open(io.BytesIO(png)).convert("RGB")
        name = f"{dpr}x-{label}"
        image.save(OUT / (name + ".png"))
        scores = detail(image, dpr)
        seen = read_airspeed(image, dpr)
        if (seen is None or not min(before, indicated) - 2.5 <= seen <= max(before, indicated) + 2.5
                or abs(before - (85 if label == "downwind" else 65)) > 3):
            failures.append(f"{name} ASI: read {seen} kt from image, indicated {indicated:.1f} kt")
        rows[name] = dict(scale=actual, scores=scores, before=before, indicated=indicated, imageKias=seen)
        print(name, actual, scores, flush=True)
        if label == "day":
            check_stack(image, dpr, name, failures)
            ref, scale_ref = scores, actual
            # Minimum daytime edge energy per dial, in 8-bit levels. The VSI
            # has fewer marks. A uniformly degraded reference must fail too.
            floors = {"airspeed": 40, "altitude": 40, "heading": 48, "vsi": 33}
            for k, floor in floors.items():
                if scores[k]["edge"] < floor:
                    failures.append(f"{name} {k}: reference below {floor}")
            # Negative control: meaningful loss of focus must trip the gate.
            blurred = detail(image.filter(ImageFilter.GaussianBlur(1.5 * dpr)), dpr)
            if any(blurred[k]["edge"] > .55 * v["edge"] for k, v in ref.items()):
                failures.append(name + ": insufficient sensitivity to blur")
        if abs(actual / scale_ref - scale) > .01:
            failures.append(name + ": wrong internal render scale")
        for face, score in scores.items():
            retained = .65 if label == "night" else .84
            if score["contrast"] < 90 or score["edge"] < max(28, retained * ref[face]["edge"]):
                failures.append(f"{name} {face}: weak graduations {score}")
    await page.close()
    return rows


async def main():
    OUT.mkdir(exist_ok=True)
    failures, report = [], {}
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=ROOT / "web")) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel="chrome", headless=True, args=R.HERO_ARGS)
            for dpr in [1, 2]:
                report.update(await capture(browser, f"http://127.0.0.1:{server.server_port}", dpr, failures))
            if not R.HERO:
                await check_weather(browser, f"http://127.0.0.1:{server.server_port}", failures)
            await browser.close()
        server.shutdown()
    # One row per capture, 1x next to 2x without resizing either image.
    sheet = Image.new("RGB", (3 * CLIP["width"], len(report) // 2 * CLIP["height"]))
    for idx, name in enumerate(report):
        sheet.paste(Image.open(OUT / (name + ".png")), (0 if name.startswith("1x") else CLIP["width"], CLIP["height"] * (idx % (len(report) // 2))))
    sheet.save(OUT / "review.png")
    (OUT / "results.json").write_text(json.dumps(dict(cases=report, failures=failures), indent=2))
    print(OUT / "review.png")
    if failures:
        sys.exit("\n".join(failures))
    R.finish()


if __name__ == "__main__":
    asyncio.run(main())
