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
            for x, y in FORCE.get("swap", {}).items():
                if x not in t: print("no such size", x)
                t = t.replace(x, y, 1)
            t = t.encode(); s.send_response(200); s.send_header("content-type", "text/javascript"); s.send_header("cache-control", "no-store"); s.send_header("content-length", str(len(t))); s.end_headers(); s.wfile.write(t); return
        super().do_GET()
    def do_POST(s):
        b = json.loads(s.rfile.read(int(s.headers["content-length"])) or b"{}"); s.send_response(204); s.send_header("content-length", "0"); s.end_headers()
        with lock: print(f"@{b.get('run')} {b.get('at')} {b.get('k')} {json.dumps(b.get('d'))}", flush=True)
        if b.get("k") == "done": done[b.get("run")] = True
        if b.get("k") == "stall": threading.Thread(target=look, args=(b.get("run"),), daemon=True).start()
def look(run):
    """Apple's own sampler on Safari's page and graphics processes while the page stands still: where the time goes."""
    jobs = []
    for line in subprocess.run(["pgrep", "-lf", "WebKit.GPU|WebKit.WebContent"], capture_output=True, text=True).stdout.splitlines():
        pid, rest = line.split(" ", 1); kind = "GPU" if "WebKit.GPU" in rest else "WebContent"
        jobs.append((kind, pid, subprocess.Popen(["sudo", "-n", "sample", pid, "2", "2", "-mayDie"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)))
    for kind, pid, j in jobs:
        out = j.communicate()[0]
        with lock:
            print(f"#### sample {run} {kind} {pid} {len(out)}")
            for l in out.split("Binary Images")[0].splitlines()[:900 if kind == "GPU" else 260]: print("S| " + l[:210])
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8123), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
sh = lambda *a, **k: subprocess.run(a, capture_output=True, text=True, **k)
stop = threading.Event()
def watch():
    """What the graphics process of WebKit holds, as Apple counts it (phys_footprint), about once a second; its changes only."""
    was = {}
    while not stop.is_set():
        for line in sh("pgrep", "-lf", "WebKit.GPU|WebKit.WebContent").stdout.splitlines():
            pid, rest = line.split(" ", 1); kind = "GPU" if "WebKit.GPU" in rest else "WebContent"; t = sh("sudo", "-n", "footprint", pid).stdout
            m = [l for l in t.splitlines() if "Footprint:" in l]
            if m:
                v = m[0].split("Footprint:")[1].split("(")[0].strip(); peak = [l.strip() for l in t.splitlines() if "phys_footprint_peak" in l]
                if was.get(pid) != v: was[pid] = v; print(f"@mem {time.time() - T:.1f} {kind} {pid} {v} {' '.join(peak)}", flush=True)
        time.sleep(0.4)
T = time.time()
def go(name, opener, query, wait=80):
    FORCE["phone"] = "phone" in name; print(f"== {name} at {time.time() - T:.1f}", flush=True); r = opener(f"http://localhost:8123/?{query}&run={name}")
    if r.returncode: print("open failed:", r.stderr[:500])
    t = time.time()
    while name not in done and time.time() - t < wait: time.sleep(1)
NOON = "t=2026-06-21T16:00:00Z"; mac = lambda u: sh("open", "-a", "Safari", u)
def shot():
    import base64; sh("sips", "-Z", "700", "-s", "format", "jpeg", "-s", "formatOptions", "45", "/tmp/s.png", "--out", "/tmp/s.jpg"); print("@screen", base64.b64encode(open("/tmp/s.jpg", "rb").read()).decode() if os.path.exists("/tmp/s.jpg") else "none")
which = sys.argv[1]; KEY = "WebKitAllowWebGPUOnVMs"   # WebKit's own switch (HardwareCapabilities.mm): without it a virtual machine gets no adapter
def allow(*pre):
    for dom in ("-g", "com.apple.WebKit.GPU", "com.apple.Safari", "com.apple.mobilesafari", "com.apple.WebKit.WebContent"): r = sh(*pre, "defaults", "write", dom, KEY, "-bool", "YES"); print("allow", dom, r.returncode, r.stderr[:200])
if which != "sim":
    print(sh("defaults", "read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString").stdout.strip(), sh("sw_vers").stdout.replace("\n", " "))
    allow(); got = {}
    print(sh("sysctl", "hw.memsize", "iogpu.wired_limit_mb").stdout, sh("bash", "-c", "system_profiler SPDisplaysDataType | head -20").stdout)
    kind = {"a": "full", "b": "full", "c": "phone", "d": "phone", "e": "full"}[which[-1]]; began = time.time(); k = 0
    while time.time() - began < 75:
        k += 1; name = f"{kind}-{k}"; go(name, mac, "mode=flight&" + NOON, 60); sh("osascript", "-e", 'quit app "Safari"'); time.sleep(1.5)
    print("reports", sh("bash", "-c", "ls -t ~/Library/Logs/DiagnosticReports /Library/Logs/DiagnosticReports | head -20").stdout)
    print(sh("bash", "-c", "for f in $(ls -t ~/Library/Logs/DiagnosticReports/*WebKit.GPU*.ips 2>/dev/null | head -1); do echo \"ips $f\"; python3 -c 'import json,sys; t=open(sys.argv[1]).read().split(chr(10),1)[1]; d=json.loads(t); print(\"ips\", d.get(\"exception\"), d.get(\"termination\"), d.get(\"asi\")); th=[x for x in d[\"threads\"] if x.get(\"triggered\")][0]; im=d[\"usedImages\"]; print(\"ips\", th.get(\"queue\"), [ (im[f[\"imageIndex\"]].get(\"name\"), f.get(\"symbol\")) for f in th[\"frames\"][:14]])' $f; done").stdout[-6000:])
    for q in ('process CONTAINS "WebKit.GPU" AND (eventMessage CONTAINS[c] "command buffer" OR eventMessage CONTAINS[c] "fatal" OR eventMessage CONTAINS[c] "WebGPU" OR eventMessage CONTAINS "Execution of")', 'eventMessage CONTAINS "GPURestart" OR eventMessage CONTAINS "IOGPU"'):
        print("\n".join("log " + l[:230] for l in sh("log", "show", "--last", "12m", "--style", "compact", "--predicate", q).stdout.splitlines()[:40] if "kext" not in l))
else:
    print(sh("bash", "-c", "ls -d /Applications/Xcode*; xcrun simctl list runtimes").stdout)
    devs = json.loads(sh("xcrun", "simctl", "list", "devices", "available", "-j").stdout)["devices"]
    pick = [(rt, d) for rt, ds in sorted(devs.items()) if "iOS" in rt for d in ds if d["name"].startswith("iPhone") and "Pro" in d["name"]]
    rt, d = pick[-1]; print(rt, d["name"], d["udid"], flush=True); u = d["udid"]
    print(sh("xcrun", "simctl", "bootstatus", u, "-b").stdout[-200:], flush=True)
    allow("xcrun", "simctl", "spawn", u)
    phone = lambda x: sh("xcrun", "simctl", "openurl", u, x)
    go("sim-phone", phone, "mode=flight&" + NOON, 150); go("sim-dusk", phone, "mode=flight&t=2026-12-31T21:58:00Z", 110)
    sh("xcrun", "simctl", "io", u, "screenshot", "/tmp/s.png"); sh("sips", "-Z", "500", "-s", "format", "jpeg", "-s", "formatOptions", "40", "/tmp/s.png", "--out", "/tmp/s.jpg")
    import base64; print("@screen", base64.b64encode(open("/tmp/s.jpg", "rb").read()).decode() if os.path.exists("/tmp/s.jpg") else "none")
