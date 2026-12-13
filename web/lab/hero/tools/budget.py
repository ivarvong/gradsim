#!/usr/bin/env python3
"""budget.py: the hero renderer's frame budget, per pass and per module, without needing a quiet machine.

    uv run -q --with playwright python web/lab/hero/tools/budget.py [--base http://127.0.0.1:8000] [--out budget.json]
        [--views chase,cockpit,alt3k,clouds] [--tiers ultra,high] [--n 40] [--size 2560x1600] [--only full,veg]

Serve web/ (e.g. `python3 -m http.server 8000 --directory web`), then run this. It opens its own headless GPU Chrome
(one page at a time) and, for every view x tier x configuration, loads the lab page and calls `hero.budget(n)`
(main.js): a frozen frame rendered n times, each alone on the GPU, keeping the MINIMUM per pass (GPU timestamps) and
for the frame (submit to completion). Other GPU work on the machine only ever adds time, so the minimum is the frame's
own cost. The frame is the GPU's span (first timed pass's start to the last one's end) at its minimum. Each result carries
`sumOverFrame`, the median over frames of (that frame's passes' sum / its span): within 0.9-1.1 the per-pass table
adds up; above, passes overlapped on the GPU. A pass that runs in some frames only (a cached cascade's refresh) is
amortised (min x share of frames). LIMIT: a client that keeps the GPU busy without gaps (another tab rendering every
frame) inflates even the minimum: check that nothing else is rendering (the shared-Chrome lock's owner) for numbers
that set budgets; the minimum still beats the median by 2x under bursty load.

Module costs come from ablation, not from the passes (a module draws inside shared passes: veg/ in the G-buffer and
the shadow cascades): module cost = frame(full) - frame(without the module), on the same view and tier.
Configurations: full; veg (?veg=0); world (?world=0); clouds (?wx=off, only for the clouds view); aircraft
(?skip=aircraft); scenery (?skip=scenery: buildings, scenery trees); terrain (?skip=terrain: the clipmap and far field).

Budgets (README "Frame budget") are checked and overruns printed. Writes JSON (--out) and prints a markdown table.
"""
import argparse, asyncio, json, sys, time

VIEWS = {
    "chase": "cam=chase&wx=off",
    "cockpit": "cam=cockpit&wx=off",
    "alt3k": "cam=chase&alt=914&wx=off",
    "clouds": "cam=chase&wx=scattered",
}
TIERS = {"ultra": "", "high": "&q=high"}
ABLATE = {"full": "", "veg": "&veg=0", "world": "&world=0", "aircraft": "&skip=aircraft", "scenery": "&skip=scenery", "terrain": "&skip=terrain"}
# Per-module budgets (ms of GPU frame at 2560x1600 on the reference Mac): high (the default tier) must hold 60 fps
# (16.7 ms), ultra 30 fps (33.3 ms). README "Frame budget" explains the split. "core" = everything not ablated
# (sky/atmosphere, lighting, AO, TAA, post, the aircraft's shadow layer).
BUDGET = {
    "high":  {"frame": 16.7, "core": 6.0, "terrain": 2.0, "veg": 3.5, "world": 2.0, "scenery": 0.7, "aircraft": 1.0, "clouds": 2.5},
    "ultra": {"frame": 33.3, "core": 11.0, "terrain": 3.5, "veg": 7.0, "world": 4.0, "scenery": 1.3, "aircraft": 2.0, "clouds": 5.0},
}
# Per-vehicle aircraft lines (README "Frame budget"): the SR-71 covers about 3x the C172's screen area at the same chase
# and is fragment-bound (its plain materials alone cost 1.24 ms), so its high-tier line is 1.6 ms (coordinator,
# 2026-12-12); ultra stays 2.0. Applied when --extra selects the vehicle.
VEHICLE_AIRCRAFT = {"sr71": {"high": 1.6}}


async def measure(page, base, q, w, h, n):
    t0 = time.time()
    await page.goto(f"{base}/lab/hero/index.html?{q}&w={w}&h={h}&loop=0")
    await page.wait_for_function("!!window.hero || !!window.heroError", timeout=180000)
    err = await page.evaluate("window.heroError ? String(window.heroError) : null")
    if err: return {"q": q, "bootError": err[:500]}
    await page.evaluate("window.hero.ready")
    r = await page.evaluate(f"window.hero.budget({n})")
    r["q"], r["s"] = q, round(time.time() - t0, 1)
    r["errors"] = (await page.evaluate("window.hero.errors()"))[:4]
    return r


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:18417")
    ap.add_argument("--out", default="budget.json")
    ap.add_argument("--views", default=",".join(VIEWS))
    ap.add_argument("--tiers", default=",".join(TIERS))
    ap.add_argument("--only", default=",".join(ABLATE))
    ap.add_argument("--n", type=int, default=40)
    ap.add_argument("--size", default="2560x1600")
    ap.add_argument("--extra", default="", help="appended to every page query (e.g. &vehicle=sr71: the aircraft module with the SR-71)")
    ap.add_argument("--split", action="store_true", help="per-drawer GPU timestamps (?split=1), no ablations")
    ap.add_argument("--check", action="store_true", help="the pre-merge gate: --split, exit 1 on a module over budget by >10 %% that is also >10 %% over the baseline")
    ap.add_argument("--baseline", default=str(__import__("pathlib").Path(__file__).with_name("budget-baseline.json")))
    ap.add_argument("--write-baseline", action="store_true", help="store this run's per-module numbers as the baseline (lead only)")
    a = ap.parse_args()
    for v, lines in VEHICLE_AIRCRAFT.items():
        if f"vehicle={v}" in a.extra:
            for t, ms in lines.items(): BUDGET[t]["aircraft"] = ms
    w, h = map(int, a.size.split("x"))
    if a.check: a.split = True
    res = {}
    from playwright.async_api import async_playwright
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", headless=True, args=[
            "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal", "--enable-unsafe-webgpu", "--enable-features=WebGPU"])
        try:
            for view in a.views.split(","):
                for tier in a.tiers.split(","):
                    configs = [c for c in a.only.split(",") if c in ABLATE]
                    if view == "clouds": configs.append("clouds")
                    if a.split: configs = ["split"]
                    for c in configs:
                        q = VIEWS[view].replace("wx=scattered", "wx=off") + TIERS[tier] if c == "clouds" else VIEWS[view] + TIERS[tier] + ("&split=1" if c == "split" else ABLATE[c])
                        q += a.extra
                        ctx = await browser.new_context(viewport={"width": w, "height": h}, device_scale_factor=1)
                        page = await ctx.new_page()
                        for attempt in range(3):   # a contended run (charges not adding up to 0.9-1.1) is re-taken
                            try: r = await measure(page, a.base, q, w, h, a.n)
                            except Exception as e: r = {"q": q, "error": str(e)[:300]}
                            if c != "split" or 0.9 <= (r.get("exclusiveOverUnion") or 0) <= 1.1: break
                            print(f"  contended (sum/busy {r.get('exclusiveOverUnion')}), again", file=sys.stderr, flush=True)
                        await ctx.close()   # the context holds the GPU device
                        res.setdefault(view, {}).setdefault(tier, {})[c] = r
                        f = r.get("frame", {}).get("min")
                        print(f"{view:8s} {tier:5s} {c:9s} pass-sum {round(r.get('passSumMin', 0), 2)} ms  span min {f if f is None else round(f, 2)}", file=sys.stderr, flush=True)
                        json.dump(res, open(a.out, "w"), indent=1)
        finally:
            await browser.close()
    print(report(res))
    if a.split:
        mods = modules_of(res)
        if a.write_baseline:
            json.dump(mods, open(a.baseline, "w"), indent=1); print(f"baseline written: {a.baseline}")
        if a.check:
            import os
            base = json.load(open(a.baseline)) if os.path.exists(a.baseline) else {}
            sys.exit(check(mods, base))


def est(r):
    return min(r["passSumMin"], r["frame"]["min"])


# Pass -> module, for the split table (README "Frame budget"): what is not a module's is core.
CLOUD = ("cloud-",)
def owner(p):
    if ":" in p: return p.split(":", 1)[1]
    if p.startswith(CLOUD): return "clouds"
    return "core"


def split_report(view, tier, r):
    B = BUDGET[tier]
    per, detail = {}, {}
    for p, v in r.get("passes", {}).items():
        o = owner(p)
        x = v["exclusive"] if v.get("exclusive") is not None else v.get("amortised", v["min"])
        per[o] = per.get(o, 0.0) + x
        if ":" in p: detail.setdefault(o, []).append(f"{p.split(':')[0]} {x:.2f}")
    tot = sum(per.values())
    u = r.get("quietBusy") or 0
    chk = r.get("exclusiveOverUnion") or 0
    out = [f"\n### {view}, {tier} (split, every cascade redrawn): {tot:.2f} ms vs frame budget {B['frame']}; GPU busy (quiet quarter, median) {u:.2f}, span min {r['frame']['min']:.2f}; "
           f"sum of per-pass charges / busy = {chk:.3f} ({'adds up' if 0.9 <= chk <= 1.1 else 'DOES NOT ADD UP'})",
           "| module | ms | budget | over | where |", "|---|---|---|---|---|"]
    for o, ms in sorted(per.items(), key=lambda kv: -kv[1]):
        b = B.get(o)
        out.append(f"| {o} | {ms:.2f} | {b} | {'**' + format(ms - b, '.2f') + '**' if b is not None and ms > b else ''} | {', '.join(detail.get(o, []))} |")
    core = sorted(((p, v["exclusive"] if v.get("exclusive") is not None else v["min"]) for p, v in r["passes"].items() if owner(p) == "core"), key=lambda kv: -kv[1])[:8]
    out.append("core passes: " + ", ".join(f"{p} {m:.2f}" for p, m in core))
    st = r.get("stats") or {}
    if st: out.append("scenery stats: " + json.dumps(st)[:300])
    return out


def modules_of(res):
    """{view: {tier: {module: ms, "_ok": sum/busy}}} from split runs."""
    out = {}
    for view, tiers in res.items():
        for tier, cfg in tiers.items():
            r = cfg.get("split")
            if not r or "passes" not in r: continue
            per = {}
            for p, v in r["passes"].items():
                x = v["exclusive"] if v.get("exclusive") is not None else v.get("amortised", v["min"])
                per[owner(p)] = round(per.get(owner(p), 0.0) + x, 3)
            per["_ok"] = r.get("exclusiveOverUnion")
            out.setdefault(view, {})[tier] = per
    return out


def check(mods, base):
    """Exit status: 0 pass, 1 a module over budget by >10 % and >10 % over its baseline, 2 a run that never added up."""
    fails, unsure = [], []
    for view, tiers in mods.items():
        for tier, per in tiers.items():
            if not (0.9 <= (per.get("_ok") or 0) <= 1.1): unsure.append(f"{view}/{tier} (sum/busy {per.get('_ok')})"); continue
            for m, ms in per.items():
                b = BUDGET[tier].get(m)
                if m.startswith("_") or b is None or ms <= 1.1 * b: continue
                was = base.get(view, {}).get(tier, {}).get(m)
                if was is not None and ms <= 1.1 * was: print(f"known overrun (baseline {was:.2f}): {view}/{tier} {m} {ms:.2f} ms, budget {b}"); continue
                fails.append(f"{view}/{tier} {m} {ms:.2f} ms: budget {b}" + (f", baseline {was:.2f}" if was is not None else ", no baseline"))
    for f in fails: print("FAIL", f)
    for u in unsure: print("INCONCLUSIVE (contended three times; re-run on a quieter machine)", u)
    print("budget check:", "FAIL" if fails else "INCONCLUSIVE" if unsure else "PASS")
    return 1 if fails else 2 if unsure else 0


def report(res):
    lines = []
    for view, tiers in res.items():
        for tier, cfg in tiers.items():
            if "split" in cfg and "passes" in cfg["split"]:
                lines += split_report(view, tier, cfg["split"])
                if "full" not in cfg: continue
            # The frame's own cost: the sum of each pass's minimum (each found independently, so a repeat needs only that
            # pass, not the whole frame, to land between other clients' bursts). The span minimum is its upper bound.
            # Both are upper bounds of the frame's own GPU time (the union of its passes): the sum of per-pass minima
            # (union <= sum; passes overlap on Apple's tiler) and the span minimum (span >= union; other clients' work
            # inside it under contention). The frame's cost is the smaller.
            if "passSumMin" not in cfg.get("full", {}): continue
            full = est(cfg["full"])
            B = BUDGET[tier]
            span, psum = cfg["full"]["frame"]["min"], cfg["full"]["passSumMin"]
            ok = "adds up" if 0.9 <= psum / span <= 1.1 else ("passes overlap" if psum > span else "contended span")
            lines.append(f"\n### {view}, {tier}: {full:.2f} ms (budget {B['frame']}); pass sum {psum:.2f}, span min {span:.2f}, sum/span {psum / span:.2f} ({ok})")
            lines.append("| module | ms | budget | over |\n|---|---|---|---|")
            used = 0.0
            for c, r in cfg.items():
                if c == "full" or "passSumMin" not in r: continue
                cost = full - est(r)
                used += max(cost, 0.0)
                b = B.get(c)
                lines.append(f"| {c} | {cost:.2f} | {b} | {'**' + format(cost - b, '.2f') + '**' if b is not None and cost > b else ''} |")
            core = full - used
            lines.append(f"| core (the rest) | {core:.2f} | {B['core']} | {'**' + format(core - B['core'], '.2f') + '**' if core > B['core'] else ''} |")
            top = sorted(cfg["full"].get("passes", {}).items(), key=lambda kv: -kv[1].get("amortised", kv[1]["min"]))[:9]
            lines.append("passes (min ms, amortised over the frames they ran in): " + ", ".join(f"{k} {v.get('amortised', v['min']):.2f}" + (f" ({v['min']:.1f} x {v['share']:.2f})" if v.get("share", 1) < 0.95 else "") for k, v in top))
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--report":
        print(report(json.load(open(sys.argv[2]))))
    else:
        asyncio.run(main())
