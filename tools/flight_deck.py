"""Local simulator pilot. JSON lines on stdin/stdout and optional cockpit screenshots.
Run with the project's Playwright environment. No credentials or model API required.
"""
import argparse
import json
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright, Error

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def fly(page, output):
    page.wait_for_function("window.flightDeck?.read().panel", timeout=90000)
    index = 0

    def report(state):
        nonlocal index
        if output:
            frame = output / f"cockpit-{index:04d}.jpg"
            page.screenshot(path=str(frame), quality=90)
            state["image"] = str(frame)
            index += 1
        print(json.dumps(state), flush=True)

    report(page.evaluate("flightDeck.read()"))
    for line in sys.stdin:
        try:
            cmd = json.loads(line)
            if cmd == "quit":
                return
            if cmd == "read":
                state = page.evaluate("flightDeck.read()")
            elif cmd == "controls":
                state = page.evaluate("flightDeck.controls()")
            elif cmd == "handoff":
                state = page.evaluate("flightDeck.handoff(); flightDeck.read()")
            elif isinstance(cmd, dict):
                state = page.evaluate("cmd => flightDeck.step(cmd)", cmd)
            else:
                raise ValueError('Use a command object, "controls", "read", "handoff" or "quit"')
            report(state)
        except (ValueError, Error) as exc:
            if page.is_closed():
                return
            print(json.dumps({"error": str(exc)}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--frames", type=Path, help="New directory for cockpit images")
    parser.add_argument("--vehicle", default="c172", choices=["c172", "sr71"])
    parser.add_argument("--start", choices=["runway", "final", "downwind", "power180", "ils"], default="final")
    parser.add_argument("--place", choices=["hpn", "kjac", "kbab", "bkl"], default="hpn")
    parser.add_argument("--wx", choices=["cavu", "marine-layer", "cold-front-gusty", "summer-thermals", "inversion-haze", "microburst"])
    parser.add_argument("--show", choices=["approach", "ils", "energy", "pattern"], action="append", help="Opt in to a training layer. Repeat for more.")
    parser.add_argument("--webgl", action="store_true")
    args = parser.parse_args()
    if args.vehicle != "c172" and (args.wx or args.start not in ("runway", "final")):
        parser.error("Weather and practice starts require the C172.")
    if args.start == "ils" and args.place == "bkl":
        parser.error("There is no simulated ILS at Burke Lakefront.")
    if args.frames:
        args.frames.mkdir(parents=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT / "web"))) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="chrome", headless=args.headless, args=["--enable-gpu"])
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            url = f"http://127.0.0.1:{server.server_port}/?mode=flight&vehicle={args.vehicle}&start={args.start}&place={args.place}&pilot=dual&t=2026-11-26T20:29:00Z"
            if args.wx:
                url += "&wx=" + args.wx
            if args.show:
                url += "&show=" + ",".join(dict.fromkeys(args.show))
            page.goto(url + ("&r=1" if args.webgl else ""))
            fly(page, args.frames)
            browser.close()
        server.shutdown()


if __name__ == "__main__":
    main()
