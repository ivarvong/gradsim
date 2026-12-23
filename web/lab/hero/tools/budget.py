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

Budgets (web/gfx/frame-budget.data.js) are checked and overruns printed. Writes JSON (--out) and prints a markdown table.
"""
import argparse, asyncio, json, pathlib, sys, time

VIEWS = {
    "chase": "cam=chase&wx=off",
    "cockpit": "cam=cockpit&wx=off",
    "alt3k": "cam=chase&alt=914&wx=off",
    "clouds": "cam=chase&wx=scattered",
}
TIERS = {"ultra": "", "high": "&q=high"}
ABLATE = {"full": "", "veg": "&veg=0", "world": "&world=0", "aircraft": "&skip=aircraft", "scenery": "&skip=scenery", "terrain": "&skip=terrain"}
# The budgets: web/gfx/frame-budget.data.js, the one file the game, the tests and this read (strict JSON between its braces).
DATA = (lambda t: json.loads(t[t.index("{"):t.rindex("}") + 1]))((pathlib.Path(__file__).parents[3] / "gfx/frame-budget.data.js").read_text())
# An ablation removes one of these from the picture, so it is held against the features in it; "core" is the rest.
ABLATED = {"veg": ["vegetation"], "world": ["water", "surface"], "scenery": ["scenery"], "aircraft": ["aircraft"], "terrain": ["terrain"], "clouds": ["clouds"]}


def budgets(tier, rate, vehicle="c172"):
    """{feature: ms} and the frame's GPU ms for a tier at a rate (gfx/frame-budget.js budgetFor's rule, for the two tiers measured here)."""
    b = dict(DATA["gpu"][tier][str(rate)])
    if tier != "ultra": b.update(DATA["vehicles"].get(vehicle, {}).get("gpu", {}).get(str(rate), {}))
    return b, DATA["frame"][str(rate)]["gpuMs"]


RATE = {"ultra": 30, "high": 60}
VEHICLE = "c172"


def group_budget(b, group):
    if group == "core": return sum(ms for f, ms in b.items() if not any(f in g for g in ABLATED.values()))
    return sum(b[f] for f in ABLATED[group])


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
    ap.add_argument("--fps", type=int, choices=[60, 120], default=60, help="the rate the high tier is held to")
    ap.add_argument("--split", action="store_true", help="per-drawer GPU timestamps (?split=1), no ablations")
    ap.add_argument("--check", action="store_true", help="the pre-merge gate: --split, exit 1 on a feature over budget by >10 %% that is also >10 %% over the baseline")
    ap.add_argument("--baseline", default=str(__import__("pathlib").Path(__file__).with_name("budget-baseline.json")))
    ap.add_argument("--write-baseline", action="store_true", help="store this run's per-feature numbers as the baseline (lead only)")
    a = ap.parse_args()
    global VEHICLE
    if "vehicle=sr71" in a.extra: VEHICLE = "sr71"
    RATE["high"] = a.fps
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


# Whose a pass was in the baseline of 2026-12-12, before the core was divided: kept to compare against it until a run on
# the Mac writes one by feature (--write-baseline).
def old_owner(p):
    if ":" in p: return p.split(":", 1)[1]
    return "clouds" if p.startswith("cloud-") else "core"


def old_groups(r):
    per = {}
    for p, v in r.get("passes", {}).items():
        x = v["exclusive"] if v.get("exclusive") is not None else v.get("amortised", v["min"])
        per[old_owner(p)] = per.get(old_owner(p), 0.0) + x
    return per


def split_report(view, tier, r):
    B, limit = budgets(tier, RATE[tier], VEHICLE)
    per = r.get("features") or {}
    tot, u, chk = sum(per.values()), r.get("quietBusy") or 0, r.get("exclusiveOverUnion") or 0
    out = [f"\n### {view}, {tier} at {RATE[tier]} (split, every cascade redrawn): {tot:.2f} ms vs {limit} for the frame's GPU work; busy (quiet quarter, median) {u:.2f}, span min {r['frame']['min']:.2f}, "
           f"no clock on {r.get('unclocked') or 0:.2f}; sum of per-pass charges / busy = {chk:.3f} ({'adds up' if 0.9 <= chk <= 1.1 else 'DOES NOT ADD UP'})",
           "| feature | ms | budget | over |", "|---|---|---|---|"]
    for f, ms in sorted(per.items(), key=lambda kv: -kv[1]):
        if ms >= 0.005: out.append(f"| {DATA['features'][f]['label']} | {ms:.2f} | {B[f]} | {'**' + format(ms - B[f], '.2f') + '**' if ms > B[f] else ''} |")
    if r.get("unowned"): out.append("PASSES WITHOUT A FEATURE: " + ", ".join(r["unowned"]))
    top = sorted(((p, v["exclusive"] if v.get("exclusive") is not None else v["min"]) for p, v in r["passes"].items()), key=lambda kv: -kv[1])[:10]
    out.append("longest passes: " + ", ".join(f"{p} {m:.2f}" for p, m in top))
    return out


def modules_of(res):
    """{view: {tier: {feature: ms, "_ok": sum/busy, "_old": {group: ms}}}} from split runs."""
    out = {}
    for view, tiers in res.items():
        for tier, cfg in tiers.items():
            r = cfg.get("split")
            if not r or not r.get("features"): continue
            out.setdefault(view, {})[tier] = {**{f: round(ms, 3) for f, ms in r["features"].items()}, "_ok": r.get("exclusiveOverUnion"),
                                              "_old": {g: round(ms, 3) for g, ms in old_groups(r).items()}, "_unowned": r.get("unowned") or []}
    return out


OLD_GROUP = {"vegetation": "veg", "surface": "world", "terrain": "terrain", "scenery": "scenery", "aircraft": "aircraft", "clouds": "clouds"}


def check(mods, base):
    """Exit status: 0 pass, 1 a feature over budget by >10 % and >10 % over its baseline (or a pass without one), 2 a run that never added up."""
    fails, unsure = [], []
    for view, tiers in mods.items():
        for tier, per in tiers.items():
            if per.get("_unowned"): fails.append(f"{view}/{tier}: GPU passes without a feature: {', '.join(per['_unowned'])}")
            if not (0.9 <= (per.get("_ok") or 0) <= 1.1): unsure.append(f"{view}/{tier} (sum/busy {per.get('_ok')})"); continue
            B, was_all = budgets(tier, RATE[tier], VEHICLE)[0], base.get(view, {}).get(tier, {})
            for f, ms in per.items():
                if f.startswith("_") or ms <= 1.1 * B[f] or ms - B[f] < 0.05: continue
                was, now, name = was_all.get(f), ms, f
                if was is None and was_all:   # the old baseline: its groups were not the features
                    name = OLD_GROUP.get(f, "core"); was, now = was_all.get(name), per.get("_old", {}).get(name, ms)
                if was is not None and now <= 1.1 * was: print(f"known overrun (baseline {name} {was:.2f}, now {now:.2f}): {view}/{tier} {f} {ms:.2f} ms, budget {B[f]}"); continue
                fails.append(f"{view}/{tier} {f} {ms:.2f} ms: budget {B[f]}" + (f", baseline {name} {was:.2f}, now {now:.2f}" if was is not None else ", no baseline"))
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
            b, limit = budgets(tier, RATE[tier], VEHICLE)
            span, psum = cfg["full"]["frame"]["min"], cfg["full"]["passSumMin"]
            ok = "adds up" if 0.9 <= psum / span <= 1.1 else ("passes overlap" if psum > span else "contended span")
            lines.append(f"\n### {view}, {tier}: {full:.2f} ms (budget {limit}); pass sum {psum:.2f}, span min {span:.2f}, sum/span {psum / span:.2f} ({ok})")
            lines.append("| module | ms | budget | over |\n|---|---|---|---|")
            used = 0.0
            for c, r in cfg.items():
                if c == "full" or "passSumMin" not in r: continue
                cost = full - est(r)
                used += max(cost, 0.0)
                g = group_budget(b, c)
                lines.append(f"| {c} | {cost:.2f} | {g:.2f} | {'**' + format(cost - g, '.2f') + '**' if cost > g else ''} |")
            core, g = full - used, group_budget(b, "core")
            lines.append(f"| core (the rest) | {core:.2f} | {g:.2f} | {'**' + format(core - g, '.2f') + '**' if core > g else ''} |")
            top = sorted(cfg["full"].get("passes", {}).items(), key=lambda kv: -kv[1].get("amortised", kv[1]["min"]))[:9]
            lines.append("passes (min ms, amortised over the frames they ran in): " + ", ".join(f"{k} {v.get('amortised', v['min']):.2f}" + (f" ({v['min']:.1f} x {v['share']:.2f})" if v.get("share", 1) < 0.95 else "") for k, v in top))
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--report":
        print(report(json.load(open(sys.argv[2]))))
    else:
        asyncio.run(main())
