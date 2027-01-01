"""Temporary: how long each pass of the start takes on the chip, by its own clock (Chrome, timestamp queries)."""
import asyncio, functools, http.server, sys, threading
from playwright.async_api import async_playwright
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory="web"); http.server.SimpleHTTPRequestHandler.log_message = lambda *a: None
S = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=S.serve_forever, daemon=True).start()
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True, args=["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-webgpu-developer-features", "--enable-dawn-features=allow_unsafe_apis"])
        for name, mobile in (("warm", False), ("computer", False), ("phone", True), ("computer", False)):
            c = await b.new_context(viewport={"width": 1024, "height": 620} if not mobile else {"width": 440, "height": 760}, device_scale_factor=2 if not mobile else 3, has_touch=mobile, is_mobile=mobile)
            await c.add_init_script(path="probe/time.js"); g = await c.new_page(); await g.goto(f"http://127.0.0.1:{S.server_port}/?mode=flight&t=2026-06-21T16:00:00Z")
            try: await g.wait_for_function("performance.getEntriesByName('sim:ready').length > 0 || window.__lost", timeout=150000)
            except Exception as e: print(name, "not ready", str(e)[:100])
            r = await g.evaluate("window.__lost ? { lost: window.__lost } : __ts ? __times() : { none: 1 }")
            print(f"== {name}", {k: v for k, v in r.items() if k != "out"}, flush=True)
            for l in r.get("out", []): print("  ", l, flush=True)
            await c.close()
        await b.close()
asyncio.run(main())
