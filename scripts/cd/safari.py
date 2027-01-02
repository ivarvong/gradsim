"""The page in Safari on a Mac with Apple graphics: does it draw the world, and go on drawing it? (docs/cd.md, docs/lost-graphics.md)

    python3 -I scripts/cd/safari.py [web | the built assets] [--log-pictures] [--part=2/3]   (every third view, from the second)

Judged from the picture itself: a black world with working instruments reports no error at all. Each view must be lit a second after the first
picture, four seconds after it and when everything is in, with the graphics never lost and the page never started again.
In one view the graphics are taken away once: the page has to start again by itself, and draw. A last view has its light taken away on
purpose. If that one passes, the check is blind, and it says so and fails.

On GitHub's Mac Safari offers no graphics to web pages until it is told that a virtual machine is all right (WebKit's own switch, below).
Can't show: how fast the page is, how much memory a phone allows, and when a phone's system cuts a long job off."""
import base64, http.server, json, os, subprocess, sys, threading, time

HERE = os.path.dirname(os.path.abspath(__file__))
LIT, SPREAD = 0.2, 8      # CHOSEN: a black world with its lamps is under 0.02 lit; the darkest view here, dusk, over 0.5
WAIT = 240                # seconds for one view; the first after a boot compiles everything
VIEWS = [
    {"name": "phone at noon", "query": "mode=flight&t=2026-06-21T16:00:00Z", "phone": True},
    {"name": "phone at dusk", "query": "mode=flight&t=2026-12-31T21:58:00Z", "phone": True},
    {"name": "phone, SR-71", "query": "mode=flight&vehicle=sr71&t=2026-06-21T20:00:00Z", "phone": True},
    {"name": "phone, another airport", "query": "mode=flight&airport=KDXR&t=2026-06-21T16:00:00Z", "phone": True, "at": (41.37, -73.48)},
    # 1.85 km inside the edge of HPN's own land: it begins there, and the land made on the way takes its place at once (lab/hero/follow.js).
    {"name": "phone, leaving the first land", "query": "mode=flight&lat=41.06&lon=-73.828&h=900&t=2026-06-21T16:00:00Z", "phone": True},
    {"name": "computer at noon", "query": "mode=flight&t=2026-06-21T16:00:00Z"},
    # Ground, colour, woods and roads all come from the land's own host (land/README.md), through the browser's own rules for another host.
    {"name": "phone, an airport in Utah", "query": "mode=flight&airport=KOGD&t=2026-06-21T18:00:00Z", "phone": True, "at": (41.19, -112.01)},
    {"name": "phone, graphics lost once", "query": "mode=flight&t=2026-06-21T16:00:00Z", "phone": True, "plant": "lost once"},
    {"name": "no light, planted", "query": "mode=flight&t=2026-06-21T16:00:00Z", "phone": True, "plant": "no light"},
]
WHEN = ["1 s after the first picture", "4 s after the first picture", "3 s after everything is in"]


def verdict(said, starts=1, at=None):
    """What is wrong with a view, from what the page sent (a list of reports), when it should take `starts` starts and stand at `at` (latitude, longitude). Empty: nothing."""
    wrong = []
    if any(r["start"] > starts for r in said): wrong.append("the page had to start again")
    said = [r for r in said if r["start"] >= starts]
    if not said: return ["it did not start again"]
    wrong += [r["what"] for r in said if r["kind"] == "fault"]
    if not any(r["kind"] == "first" for r in said): return wrong + ["no first picture"]
    seen = {r["when"]: r for r in said if r["kind"] == "picture"}
    if not any(r["kind"] == "done" for r in said):
        stage = [r for r in said if r["kind"] == "stage"]
        wrong.append(f"not finished; the last it did was {stage[-1]['stage']} at {stage[-1]['at']} s" if stage else "not finished")
        for kind, what in (("beat", "the page last ran"), ("frame", "the browser last drew")):
            last = [r for r in said if r["kind"] == kind]
            wrong.append(f"{what} at {last[-1]['at']} s" + (f", waiting for {last[-1]['waits']}" if kind == "beat" else "") if last else f"{what}: never")
    # A page that can't have an airport's land says so and begins at HPN, which is lit as well: where it stands, and on what, is asked.
    for r in said:
        if at and r["kind"] == "done" and (max(abs(a - b) for a, b in zip(r.get("at") or (0, 0), at)) > 0.05 or not r.get("land")): wrong.append(f"it stands at {r.get('at')}, over {r.get('land') or 'the land it has with it'}")
    for when in WHEN:
        p = seen.get(when)
        if p is None: wrong.append("no picture " + when)
        elif p["lit"] < LIT: wrong.append(f"black {when}: {p['lit']:.0%} of it is lit" + (" (" + p["why"] + ")" if p.get("why") else ""))
        elif p["spread"] < SPREAD: wrong.append(f"one flat colour {when}")
    return wrong


def serve(root, said):
    look = "<script>" + open(os.path.join(HERE, "safari-look.js"), encoding="utf-8").read() + "</script>"

    class Handler(http.server.SimpleHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def __init__(self, *a, **k): super().__init__(*a, directory=root, **k)
        def log_message(self, *a): pass
        def do_GET(self):
            if self.path.split("?")[0] != "/": return super().do_GET()
            page = open(os.path.join(root, "index.html"), encoding="utf-8").read()
            assert "<head>" in page, "index.html has no <head>"
            body = page.replace("<head>", "<head>" + look, 1).encode()
            self.send_response(200); self.send_header("content-type", "text/html; charset=utf-8"); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body)
        def do_POST(self):
            body = self.rfile.read(int(self.headers["content-length"])); self.send_response(204); self.send_header("content-length", "0"); self.end_headers()
            if self.path == "/look": r = json.loads(body); said.setdefault(r["name"], []).append(r)

    class Server(http.server.ThreadingHTTPServer):
        def handle_error(self, *a): pass   # Safari hangs up on what it no longer needs

    server = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


def main():
    from urllib.parse import quote
    args = [a for a in sys.argv[1:] if not a.startswith("--")]; root = os.path.abspath(args[0] if args else "web"); said = {}; out = "out/safari"; os.makedirs(out, exist_ok=True)
    run = lambda *a: subprocess.run(a, capture_output=True, text=True)
    # Source/WTF/wtf/cocoa and WebGPU's HardwareCapabilities.mm: without it a virtual machine gets no adapter.
    for domain in ("-g", "com.apple.WebKit.GPU", "com.apple.WebKit.WebContent", "com.apple.Safari"): run("defaults", "write", domain, "WebKitAllowWebGPUOnVMs", "-bool", "YES")
    print("Safari", run("defaults", "read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString").stdout.strip(), run("sw_vers", "-productVersion").stdout.strip(), flush=True)
    port, bad = serve(root, said), 0
    k, n = next((map(int, a[7:].split("/")) for a in sys.argv if a.startswith("--part=")), (1, 1))
    for v in VIEWS[k - 1::n]:
        name = v["name"]; ask = quote(json.dumps({k: v[k] for k in ("name", "phone", "plant") if k in v})); began = time.time()
        r = run("open", "-a", "Safari", f"http://localhost:{port}/?{v['query']}&look={ask}")
        if r.returncode: sys.exit("Safari did not open: " + r.stderr)
        planted = v.get("plant") == "no light"
        over = lambda got: any(x["kind"] == "done" for x in got) or planted and any(x["start"] > 1 for x in got)   # that page starts itself again, as it should
        while time.time() - began < WAIT and not over(said.get(name, [])): time.sleep(0.5)
        run("osascript", "-e", 'quit app "Safari"'); time.sleep(2)
        got = said.get(name, []); wrong = verdict(got, 2 if v.get("plant") == "lost once" else 1, v.get("at")); ok = bool(wrong) == planted; bad += not ok
        for i, p in enumerate(x for x in got if x["kind"] == "picture" and x["jpg"]):
            open(f"{out}/{name.replace(', ', ' ').replace(' ', '-')}-{i + 1}.jpg", "wb").write(base64.b64decode(p["jpg"].split(",")[-1]))
            if "--log-pictures" in sys.argv: print("@picture", name.replace(" ", "-"), i + 1, p["jpg"].split(",")[-1])
        lit = ", ".join(f"{x['lit']:.0%}" for x in got if x["kind"] == "picture") or "nothing"; first = next((x["at"] for x in got if x["kind"] == "first"), None)
        print(("ok    " if ok else "FAIL  ") + f"{name}: first picture at {first} s; lit {lit}" + (f"; {'seen, as it should be: ' if planted and ok else ''}{'; '.join(wrong[:6])}" if wrong else "; NOT SEEN: the check is blind" if planted else ""), flush=True)
        for x in got:
            if x["kind"] == "done": print(f"      first picture: {x.get('first')}\n      at the end:    {x.get('end')}; land {x.get('land') or 'as it began'}; still waiting for {x.get('waits')}", flush=True)
    sys.exit(1 if bad else 0)


if __name__ == "__main__": main()
