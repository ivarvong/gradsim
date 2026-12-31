"""Serves web/ with spy.js in it, opens it in Safari on this Mac and in Safari on a simulated iPhone, and prints what comes back."""
import http.server, json, os, subprocess, sys, threading, time
WEB = os.path.abspath("web"); SPY = "<script>" + open("probe/spy.js").read() + "</script>"; done = {}; FORCE = {"phone": False}; lock = threading.Lock()
class H(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def __init__(s, *a, **k): super().__init__(*a, directory=WEB, **k)
    def log_message(s, *a): pass
    def do_GET(s):
        if s.path.split("?")[0] in ("/", "/index.html"):
            t = open(WEB + "/index.html").read().replace("<head>", "<head>" + SPY, 1).encode()
            s.send_response(200); s.send_header("content-type", "text/html; charset=utf-8"); s.send_header("content-length", str(len(t))); s.end_headers(); s.wfile.write(t); return
        if s.path.split("?")[0] == "/lab/hero/fit.js":
            t = open(WEB + "/lab/hero/fit.js").read()
            if FORCE["phone"]: t = t.replace("const own = fitName(here());", 'const own = "phone";')
            t = t.encode(); s.send_response(200); s.send_header("content-type", "text/javascript"); s.send_header("cache-control", "no-store"); s.send_header("content-length", str(len(t))); s.end_headers(); s.wfile.write(t); return
        super().do_GET()
    def do_POST(s):
        b = json.loads(s.rfile.read(int(s.headers["content-length"])) or b"{}"); s.send_response(204); s.send_header("content-length", "0"); s.end_headers()
        with lock: print(f"@{b.get('run')} {b.get('at')} {b.get('k')} {json.dumps(b.get('d'))}", flush=True)
        if b.get("k") == "done": done[b.get("run")] = True
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8123), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
sh = lambda *a, **k: subprocess.run(a, capture_output=True, text=True, **k)
def go(name, opener, query, wait=110):
    FORCE["phone"] = "phone" in name; print(f"== {name}", flush=True); r = opener(f"http://localhost:8123/?{query}&run={name}")
    if r.returncode: print("open failed:", r.stderr[:500])
    t = time.time()
    while name not in done and time.time() - t < wait: time.sleep(1)
NOON = "t=2026-06-21T16:00:00Z"; mac = lambda u: sh("open", "-a", "Safari", u)
which = sys.argv[1]; KEY = "WebKitAllowWebGPUOnVMs"   # WebKit's own switch (HardwareCapabilities.mm): without it a virtual machine gets no adapter
def allow(*pre):
    for dom in ("-g", "com.apple.WebKit.GPU", "com.apple.Safari", "com.apple.mobilesafari", "com.apple.WebKit.WebContent"): r = sh(*pre, "defaults", "write", dom, KEY, "-bool", "YES"); print("allow", dom, r.returncode, r.stderr[:200])
if which == "mac":
    print(sh("defaults", "read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString").stdout.strip(), sh("sw_vers").stdout.replace("\n", " "))
    allow(); go("mac-phone", mac, "mode=flight&" + NOON); go("mac-full", mac, "mode=flight&" + NOON)
else:
    devs = json.loads(sh("xcrun", "simctl", "list", "devices", "available", "-j").stdout)["devices"]
    pick = [(rt, d) for rt, ds in sorted(devs.items()) if "iOS" in rt for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]]
    rt, d = pick[-1]; print(rt, d["name"], d["udid"], flush=True); u = d["udid"]
    print(sh("xcrun", "simctl", "bootstatus", u, "-b").stdout[-200:], flush=True)
    allow("xcrun", "simctl", "spawn", u)
    phone = lambda x: sh("xcrun", "simctl", "openurl", u, x)
    go("sim-phone", phone, "mode=flight&" + NOON, 150); go("sim-dusk", phone, "mode=flight&t=2026-12-31T21:58:00Z", 110)
    sh("xcrun", "simctl", "io", u, "screenshot", "/tmp/s.png"); sh("sips", "-Z", "500", "-s", "format", "jpeg", "-s", "formatOptions", "40", "/tmp/s.png", "--out", "/tmp/s.jpg")
    import base64; print("@screen", base64.b64encode(open("/tmp/s.jpg", "rb").read()).decode() if os.path.exists("/tmp/s.jpg") else "none")
