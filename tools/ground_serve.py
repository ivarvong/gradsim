"""Serve a ground pyramid (bake/ground.py's output directory) to a page on another origin, for development and checks.

  python3 -I tools/ground_serve.py <data>/ground [port]        # then open the page with ?ground=http://127.0.0.1:<port>/

What the real host must also do (docs/deploy.md, "The ground pyramid"): answer cross-origin GETs
(Access-Control-Allow-Origin), and call every file immutable (the index and the directory are named by content).
`--delay <ms>` holds each tile response back, to see streaming as a slow connection gives it.
"""
import http.server, sys, time

class Handler(http.server.SimpleHTTPRequestHandler):
    delay = 0.0
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "public, max-age=31536000, immutable")
        super().end_headers()
    def do_GET(self):
        if self.delay and self.path.endswith(".ktx2"): time.sleep(self.delay)
        super().do_GET()
    def guess_type(self, path):
        return "image/ktx2" if str(path).endswith(".ktx2") else super().guess_type(path)
    def log_message(self, *a): pass

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if "--delay" in sys.argv: Handler.delay = float(sys.argv[sys.argv.index("--delay") + 1]) / 1000; args.remove(sys.argv[sys.argv.index("--delay") + 1])
    directory, port = args[0], int(args[1]) if len(args) > 1 else 8041
    handler = lambda *a, **k: Handler(*a, directory=directory, **k)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as srv:
        print(f"ground pyramid {directory} at http://127.0.0.1:{port}/", flush=True)
        srv.serve_forever()
