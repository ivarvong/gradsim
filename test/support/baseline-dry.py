"""tools/baseline.py run to its end with a stand-in for Playwright and Chrome: every line of it but the browser.

    python3 test/support/baseline-dry.py <in.json> <out.json> [baseline.py's own arguments]

in.json: {"flight": what FLY returns, "refuse": a piece of an address the page refuses, or null}. out.json gets every
address opened and every CDP command sent. The stand-in takes only the arguments Playwright 1.66 takes."""
import asyncio, json, pathlib, sys, types

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path[:0] = [str(ROOT / "tools")]
given, out, sys.argv[1:] = json.loads(pathlib.Path(sys.argv[1]).read_text()), pathlib.Path(sys.argv[2]), sys.argv[3:]
seen = {"opened": [], "sent": [], "open": 0}
PROFILE = {"nodes": [{"id": 1, "callFrame": {"functionName": "(root)", "url": "", "lineNumber": 0}, "children": [2]}, {"id": 2, "callFrame": {"functionName": "enter", "url": "http://127.0.0.1/gfx/recorder.js", "lineNumber": 1}}], "samples": [2, 2], "timeDeltas": [500, 500]}
HEAP = {"head": {"callFrame": {"functionName": "(root)", "url": "", "lineNumber": 0}, "selfSize": 0, "children": [{"callFrame": {"functionName": "update", "url": "http://127.0.0.1/lab/hero/clouds/index.js", "lineNumber": 1}, "selfSize": 1000000, "children": []}]}}


class Value:
    def __init__(self, v): self.v = v
    async def json_value(self): return self.v

class Page:
    async def goto(self, url, *, referer=None, timeout=None, wait_until=None): self.url = url; seen["opened"].append(url)
    async def wait_for_function(self, expression, *, arg=None, polling=None, timeout=None):
        if expression != baseline.READY: return Value(True)
        return Value("the game refused the address: no" if given.get("refuse") and given["refuse"] in self.url else "ready")
    async def evaluate(self, expression, arg=None):
        if expression == baseline.FLY: assert set(arg) == {"seconds", "heap"}; return self.flown(arg)
        if expression.startswith("window.hero.budget("):
            from_ids = [r["id"] for r in given["flight"]["rows"]]
            return {"timestamps": True, "exclusiveOverUnion": 1.0, "adapter": {"vendor": "apple", "architecture": "metal-3", "description": ""}, "features": {i: 0.1 for i in from_ids}, "quietBusy": 1.5, "unclocked": 0.0, "unowned": [], "passes": {"final": {"exclusive": 0.1}}}
        return [] if expression == "window.hero.errors()" else None

    def flown(self, arg):
        """What FLY gave, with a planted cost on its feature's line where the address plants one."""
        f = json.loads(json.dumps(given["flight"]))
        plant = dict(kv.split("=", 1) for kv in self.url.split("?")[1].split("&")).get("plant")
        for r in f["rows"]:
            for side in ("gpu", "cpu"): r[side]["p50"] = (r[side]["p50"] or 0) + (float(plant.split(":")[2]) if plant and plant.startswith(f"{r['id']}:{side}:") else 0)
        return f | ({"otlp": None} if arg["heap"] else {})

class Session:
    async def send(self, method, params=None): seen["sent"].append(method); return {"Profiler.stop": {"profile": PROFILE}, "HeapProfiler.stopSampling": {"profile": HEAP}}.get(method, {})

class Context:
    def __init__(self): seen["open"] += 1
    async def new_page(self): return Page()
    async def new_cdp_session(self, page): return Session()
    async def close(self, *, reason=None): seen["open"] -= 1

class Browser:
    tracing = False
    async def new_context(self, *, viewport=None, device_scale_factor=None): return Context()
    async def start_tracing(self, *, page=None, path=None, screenshots=None, categories=None): assert not self.tracing; self.tracing = True
    async def stop_tracing(self): assert self.tracing; self.tracing = False; return json.dumps({"traceEvents": [{"ph": "X", "name": "MinorGC", "dur": 1500}]}).encode()
    async def close(self, *, reason=None): pass

class Chromium:
    async def launch(self, *, channel=None, headless=None, args=None): return Browser()

class Playwright:
    chromium = Chromium()
    async def __aenter__(self): return self
    async def __aexit__(self, *a): pass

api = types.ModuleType("playwright.async_api"); api.async_playwright = Playwright
sys.modules["playwright"] = types.ModuleType("playwright"); sys.modules["playwright.async_api"] = api
import baseline
async def soon(seconds, sleep=asyncio.sleep): await sleep(0)
baseline.asyncio = types.SimpleNamespace(sleep=soon)   # the ten seconds of the profile
try: asyncio.run(baseline.main())
finally: out.write_text(json.dumps(seen | {"fly": baseline.FLY, "ready": baseline.READY}))
