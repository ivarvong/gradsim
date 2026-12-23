"""Run python3 tools/live_trace.py and open the printed flight and report links."""
import argparse
import json
import re
import time
import urllib.request
from collections import deque
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

ROOT = Path(__file__).resolve().parents[1]
BUDGET = 1000 / 60
FLIGHT = "/?mode=flight&start=runway&vehicle=c172&quality=high&t=2026-12-20T21:00:52Z&pace=1&gpuTrace=live&otlp=1&budget=1"
OTLP = ("/v1/traces", "/v1/metrics")  # the page posts OpenTelemetry here (web/gfx/otlp.js)


class Flight:
    """Count gaps between consecutive foreground draws. Never bridge missing data."""
    def __init__(self):
        self.previous = None
        self.gpu = {}
        self.recent = deque(maxlen=24)
        self.frames = self.intervals = self.elapsed = self.missed = self.worst = self.samples = 0
        self.status = "waiting"
        self.series = deque(maxlen=180)

    def add(self, row):
        if "reason" in row:
            self.previous = None
            self.status = row["reason"]
            return
        if "source" in row:
            self.samples += 1
            self.gpu[row["source"]] = row
            if len(self.gpu) > 512:
                del self.gpu[next(iter(self.gpu))]
            for gap in self.recent:
                if row["source"] == gap["before"]["frame"]:
                    gap["gpu"] = row
                    break
            return
        prev, self.previous = self.previous, row
        self.status = "running"
        self.frames += 1
        self.last = row
        if not prev or prev["segment"] != row["segment"] or prev["frame"] + 1 != row["frame"]:
            return
        dt = row["now"] - prev["now"]
        self.intervals += 1
        self.elapsed += dt
        self.series.append(round(dt, 2))
        self.worst = max(self.worst, dt)
        missed = max(0, int(dt / BUDGET + .5) - 1)
        if not missed:
            return
        self.missed += missed
        # rAF timestamps describe draw opportunities, not compositor presentation.
        # Keep both sides of the gap. A slow draw after the gap didn't cause it.
        self.recent.appendleft(dict(before=prev, after=row, gap=dt, missed=missed, gpu=self.gpu.get(prev["frame"])))

    def report(self):
        return dict(session=self.session, renderer=self.renderer, status=self.status,
                    age=round(time.monotonic()-self.updated, 1), lost=self.lost,
                    frames=self.frames, fps=round(self.intervals*1000/self.elapsed, 2) if self.elapsed else None,
                    missed=self.missed, worst=round(self.worst, 2), samples=self.samples,
                    last=getattr(self, "last", None), gaps=list(self.recent), series=list(self.series))


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=str(ROOT / "web"))

    def log_message(self, *args):
        pass

    def local(self):
        return self.headers.get("Host") == self.server.host

    def send_data(self, data, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def otlp(self, body):
        """Append to <output>/otlp-traces.jsonl or otlp-metrics.jsonl (one request a line, the collector's file format), and pass on with --otlp."""
        with self.server.lock, (self.server.output / ("otlp-" + self.path.rsplit("/", 1)[1] + ".jsonl")).open("ab") as f:
            f.write(body + b"\n")
        if self.server.collector:
            try:
                urllib.request.urlopen(urllib.request.Request(self.server.collector + self.path, body, {"Content-Type": "application/json"}), timeout=5).close()
            except OSError as e:
                print("collector:", e, flush=True)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self.local():
            return self.send_error(403)
        if self.path == "/report":
            return self.send_data(Path(__file__).with_suffix(".html").read_bytes(), "text/html; charset=utf-8")
        if self.path == "/__stats":
            with self.server.lock:
                flight = self.server.flight
                data = json.dumps(flight.report() if flight else {}).encode()
            return self.send_data(data, "application/json")
        super().do_GET()

    def do_POST(self):
        if (not self.local() or self.path not in ("/__trace",) + OTLP or self.headers.get("Origin") != "http://" + self.server.host
                or self.headers.get_content_type() != "application/json"):
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= (32 if self.path in OTLP else 1) * 1024 * 1024:
                return self.send_error(413)
            body = self.rfile.read(size)
            batch = json.loads(body)
            if self.path in OTLP:
                return self.otlp(body)
            session = batch["session"]
            if not re.fullmatch(r"[a-f0-9-]{36}", session) or len(batch["rows"]) > 240:
                return self.send_error(400)
            with self.server.lock:
                flight = self.server.flight
                if not flight or flight.session != session:
                    flight = Flight()
                    flight.session = session
                flight.renderer, flight.lost = batch["renderer"], batch["lost"]
                for row in batch["rows"]:
                    flight.add(row)
                flight.updated = time.monotonic()
                with (self.server.output / (session + ".jsonl")).open("a") as f:
                    f.write(json.dumps(batch, separators=(",", ":"), allow_nan=False) + "\n")
                self.server.flight = flight
        except (ValueError, TypeError, KeyError, OverflowError):
            return self.send_error(400)
        self.send_response(204)
        self.end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--output", type=Path, default=ROOT / "out/live-traces")
    parser.add_argument("--otlp", default="", help="pass the page's OpenTelemetry on to a collector on this machine, e.g. http://127.0.0.1:4318")
    args = parser.parse_args()
    if args.otlp and not re.fullmatch(r"http://(127\.0\.0\.1|localhost):\d+/?", args.otlp):
        parser.error("--otlp takes a collector on this machine")
    args.output.mkdir(parents=True, exist_ok=True)
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.host = "127.0.0.1:" + str(server.server_port)
        server.flight, server.lock, server.output, server.collector = None, Lock(), args.output, args.otlp.rstrip("/")
        print("Flight  http://" + server.host + FLIGHT, "\nReport  http://" + server.host + "/report", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
