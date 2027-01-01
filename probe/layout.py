"""Temporary: where the data notice and the graphics message stand on a phone, as pictures in the log."""
import asyncio, base64, functools, http.server, threading
from playwright.async_api import async_playwright
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory="web"); H.log_message = lambda *a: None
S = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=S.serve_forever, daemon=True).start()
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="chrome", headless=True, args=["--enable-unsafe-webgpu", "--use-angle=metal"])
        for name, w, h in (("upright", 440, 760), ("side", 850, 380)):
            c = await b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1, has_touch=True, is_mobile=True)
            g = await c.new_page(); await g.goto(f"http://127.0.0.1:{S.server_port}/?mode=flight&t=2026-06-21T16:00:00Z")
            await g.wait_for_function("performance.getEntriesByName('sim:frame1').length > 0", timeout=120000); await asyncio.sleep(3)
            await g.evaluate("""async () => { for (const b of document.querySelectorAll('button')) if (b.offsetParent && /^(fly|start)/i.test(b.textContent.trim())) { b.click(); break; } localStorage.removeItem('gradsim.usage-notice.v1');
              const A = await import('./again.js'); const m = document.getElementById('msg'); m.textContent = A.SAID; m.style.display = 'block'; m.classList.add('graphics'); }""")
            await asyncio.sleep(1)
            async def shot(k): print("@picture", name, k, base64.b64encode(await g.screenshot(type="jpeg", quality=55)).decode(), flush=True)
            await shot(1)
            # The notice says nothing on a local address: the same card, its line put in by hand.
            print(await g.evaluate("""async () => { const U = await import('./usage.js'); document.getElementById('usageCard')?.remove(); globalThis.gradsimUsage = { state: () => ({ on: true, why: null, kept: true }), set() {} };
              const c = U.showNotice({ below: document.getElementById('quick') }); const r = (e) => { const b = e?.getBoundingClientRect(); return b && [b.left, b.top, b.right, b.bottom].map(Math.round); };
              const box = r(c), hit = [...document.querySelectorAll('button, .seg')].filter((e) => e.offsetParent && !c.contains(e)).filter((e) => { const q = r(e); return q[0] < box[2] && q[2] > box[0] && q[1] < box[3] && q[3] > box[1]; }).map((e) => e.id || e.textContent.trim().slice(0, 20));
              return JSON.stringify({ notice: box, message: r(document.getElementById('msg')), quick: r(document.getElementById('quick')), covers: hit }); }"""), flush=True)
            await asyncio.sleep(.5); await shot(2)
            await g.evaluate("document.getElementById('sysBtn')?.click()"); await asyncio.sleep(.5); await shot(3); await c.close()
        await b.close()
asyncio.run(main())
