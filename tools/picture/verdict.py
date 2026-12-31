"""Judge every picture in a folder that shoot.mjs or picture_check.py wrote (or any screenshot, with --screenshot): what is wrong
with each, by the limits in judge.py. Exit 1 when anything is.

  python3 -I tools/picture/verdict.py out/picture
  python3 -I tools/picture/verdict.py out/picture --screenshot shot.png --top 186 --height 2388 --view runway"""
import argparse, json, os, sys
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
import judge as J

# Reading distance and the screen's pixels: an iPhone Pro's 460 to the inch at 32.2 cm (Bababekova 2011: how far off people hold a phone
# to read a web page), a laptop's 254 to the inch at 60 cm. Arc minutes a device pixel.
ARCMIN = {"phone": 25.4 / 460 / 322 * 3437.75, "desktop": 25.4 / 254 / 600 * 3437.75}
# The words that say which instrument it is. The maker's small print round them is not asked of a screen this size.
NAMES = {"AIRSPEED", "KNOTS", "ALT", "TURN COORDINATOR", "TURN", "COORDINATOR", "VERTICAL SPEED", "VERTICAL", "SPEED", "RPM", "L", "R"}
# Under this match nothing of the name is in the picture: in a turn the yoke lies over it, as in the airplane. (Two pixels of blur still match 0.54.)
HIDDEN = 0.1
RIMS = ("asi", "attitude", "alt", "tc", "dg", "vsi"); NAMED = ("asi", "alt", "tc", "vsi", "tach")

def one(job):
    path, crop, meta, folder = job
    geo = {**json.load(open(os.path.join(folder, "geometry.json"))), **meta.get("geometry", {})}      # (this picture's own, with the head where it was)
    bare = path[:-4] + "-treeless.png"
    return judge(J.load(path, crop), meta, geo, J.load_art(folder, geo), os.path.basename(path), J.load(bare) if os.path.exists(bare) else None)

def judge(a, meta, geo, art, name, treeless=None):
    """The faults of one picture: `a` its pixels (0 to 1), `meta` what shoot.mjs wrote of it, `geo` and `art` from page.js, `treeless` the same moment
    without its trees, where there is one."""
    dpr = meta["dpr"]; W, H = geo["W"] * dpr, geo["H"] * dpr; over = meta["overlays"]; sill = meta["sill"]
    boxes = [[b["x"] * dpr, b["y"] * dpr, (b["x"] + b["w"]) * dpr, (b["y"] + b["h"]) * dpr] for b in over.values()]
    # The world's part of the window: from under the buttons to the glareshield, without what stands in it (the compass on its post).
    compass = [(geo["compass"][0]) * dpr, geo["compass"][1] * dpr, geo["compass"][2] * dpr, geo["compass"][3] * dpr] if "compass" in geo else []
    # On a wide window the door post stands at the left: the world starts to the right of it.
    region = (0.22 * W if W > H else 0, 0.12 * H, W, (geo["glare"] if "glare" in geo else sill) * dpr); avoid = boxes + ([compass] if compass else [])
    regular, patches = J.dots(a, region, avoid); dots = [d for d in regular if d["two_ways"] >= J.LIMITS["dots_two_ways"]]; specks = J.specks(a, region, avoid)
    rims = J.rims(a, geo, dpr, boxes); words = J.words(a, geo, art, dpr, ARCMIN["phone" if meta["device"] == "phone" else "desktop"], boxes); cov = J.covered(geo, over)
    L = J.LIMITS; bad = []
    # A screen of dots is many patches side by side, not one.
    if len(dots) >= 3: bad.append(("dots", f"{len(dots)} patches of dots over the trees and hills, the strongest at {int(dots[0]['contrast'] * 100)} % contrast"))
    e = {k: r["edge"] for k, r in rims.items() if r["edge"] is not None}; s = {k: r["sparkle"] for k, r in rims.items()}
    # The middle rim, not the worst: missing smoothing shows on every dial at once, a yoke lying along one rim or its shadow only there.
    mid_e = float(np.median(list(e.values()))) if e else 0.0
    if mid_e > L["edges_px"]: k = max(e, key=e.get); bad.append(("edges", f"stair-steps: the middle rim wanders {mid_e:.2f} px (limit {L['edges_px']}), {sum(v > L['edges_px'] for v in e.values())} of {len(e)} over it, worst {k} {e[k]:.2f}"))
    # A dial that can't be measured isn't there: a black picture, a renderer that gave up, a cover over all of it.
    named = [w for w in words if w["text"] in NAMES];
    gone = sorted({k for k in RIMS if not rims.get(k, {}).get("seen")} | {k for k in NAMED if not any(w["face"] == k for w in named)})
    if gone: bad.append(("missing", f"{len(gone)} instruments can't be found in the picture: {', '.join(gone)}"))
    x0, y0, x1, y1 = [int(v) for v in region]; spread = float(J.grey(a)[y0:y1, x0:x1].std())
    if spread < L["world_spread"]: bad.append(("empty", f"nothing outside the window: the view's brightness varies by {spread:.3f} (limit {L['world_spread']})"))
    if meta.get("errors"): bad.append(("errors", f"{len(meta['errors'])} errors while drawing, the first: {meta['errors'][0][:160]}"))
    # A laptop's window takes in the whole panel, with each dial 19 mm across: there the flight instruments' figures must read, and the
    # names have the close look (F3 and on). A phone's window is most of the panel, and its names must read too.
    # A phone on its side shows the panel as a laptop does, smaller.
    sized = named if meta["device"] == "phone" and H > W else [w for w in words if w["face"] in ("asi", "alt", "vsi") and w["text"].isdigit()]
    small = [w for w in sized if w["arcmin"] < L["words_arcmin"]]; faint = [w for w in named if w["contrast"] < L["words_contrast"] and w["match"] >= HIDDEN]
    if small: w = min(small, key=lambda w: w["arcmin"]); bad.append(("small words", f"{len(small)} of {len(sized)} {'instrument names' if sized is named else 'flight instrument figures'} too small to read, worst {w['text']} {w['arcmin']}' (20/20 reads {L['words_arcmin']:.0f}')"))
    if faint: w = min(faint, key=lambda w: w["contrast"]); bad.append(("faint words", f"{len(faint)} of {len(named)} instrument names lose over half their contrast, worst {w['text']} {w['contrast']}"))
    # A name under the yoke is not asked here either: with the coordinator's four behind it, the middle of ten was the mean of the two worst that show.
    seen = [w for w in named if w["match"] >= HIDDEN]
    if seen and (mid := float(np.median([w["match"] for w in seen]))) < L["words_match"]: bad.append(("blurred", f"the instrument names are {mid:.2f} like the artwork (limit {L['words_match']}): out of focus"))
    # The radios' dials are not flight instruments, and a sliver of one under a control still reads.
    hid = {k: c for k, c in cov.items() if c["share"] > (L["covered"] if c["primary"] else L["covered_other"])}
    if hid: bad.append(("covered", "controls lie over " + ", ".join(f"{k} {int(c['share'] * 100)} %" for k, c in hid.items())))
    loose = J.pieces(a, region, avoid) if meta.get("moving") else []
    if len(loose) > L["pieces"]: bad.append(("pieces", f"{len(loose)} pieces of branch hang in the air (limit {L['pieces']}), the first at {loose[0][0]}, {loose[0][1]}"))
    # What a turn brings into view comes from behind the compass or over the screen's edge: 40 of the page's pixels round both. (Elsewhere
    # fine stripes can be real: the bars at a runway's end.)
    if meta.get("moving"):
        near = [(x0, y0, min(x1, x0 + 40 * dpr), y1), (max(x0, x1 - 40 * dpr), y0, x1, y1)]
        if compass: near.append((max(x0, compass[0] - 40 * dpr), max(y0, compass[1] - 40 * dpr), min(x1, compass[2] + 40 * dpr), min(y1, compass[3])))
        comb = max((J.comb(a, z, avoid) for z in near), key=len)
        if len(comb) >= L["comb"]: bad.append(("comb", f"lines or squares one drawn pixel wide where the turn brings new ground into view, in {len(comb)} places, the first at {comb[0][0]}, {comb[0][1]}"))
    wood = J.crowns(a, treeless, region, geo, dpr, avoid) if treeless is not None else None
    if wood and wood["columns"] < 20: bad.append(("crowns", f"no bare trees before water where the view should show them ({wood['columns']} columns)"))
    elif wood and not L["crowns_least"] <= wood["hidden"] <= L["crowns_most"]:
        bad.append(("crowns", f"the bare trees hide {int(wood['hidden'] * 100)} % of the water behind them (real ones {int(L['crowns_least'] * 100)} to {int(L['crowns_most'] * 100)} %): " + ("a veil" if wood["hidden"] < L["crowns_least"] else "a hedge")))
    if meta.get("crowded"): bad.append(("crowded", "two controls in one place: " + ", ".join(meta["crowded"])))
    return {"picture": name, "label": meta.get("label"), "bad": bad, "dots": len(dots), "stripes": len(regular) - len(dots), "patches": patches, "crowns": wood, "specks": len(specks), "edges": e, "edge": mid_e, "sparkle": s,
            "names": {w["face"] + " " + w["text"]: [w["contrast"], w["match"], w["arcmin"]] for w in named}, "covered": {k: c["share"] for k, c in cov.items() if c["share"] > 0}}

def main():
    p = argparse.ArgumentParser(); p.add_argument("folder"); p.add_argument("--screenshot", action="append", default=[], help="path:view:top:height"); p.add_argument("--json"); p.add_argument("-q", action="store_true")
    o = p.parse_args(); jobs = []
    if o.screenshot:
        for s in o.screenshot:
            path, view, top, h = s.rsplit(":", 3); meta = json.load(open(os.path.join(o.folder, view + "-0.json"))); meta["label"] = "screenshot"
            jobs.append((path, (0, int(top), int(round(meta["dpr"] * json.load(open(os.path.join(o.folder, "geometry.json")))["W"])), int(top) + int(h)), meta, o.folder))
    else:
        for f in sorted(os.listdir(o.folder)):
            if f.endswith(".json") and f != "geometry.json" and os.path.exists(os.path.join(o.folder, f[:-5] + ".png")): jobs.append((os.path.join(o.folder, f[:-5] + ".png"), None, json.load(open(os.path.join(o.folder, f))), o.folder))
    with ProcessPoolExecutor(min(4, len(jobs) or 1)) as e: out = list(e.map(one, jobs))
    for r in out:
        print(f"{'FAIL' if r['bad'] else 'ok  '} {r['picture']} ({r['label']})  dots {r['dots']}/{r['patches']}  stripes {r['stripes']}  specks {r['specks']}  rims {r['edge']:.2f} px")
        if not o.q:
            for k, t in r["bad"]: print(f"       {k}: {t}")
    if o.json: json.dump(out, open(o.json, "w"), indent=1, default=float)
    n = sum(bool(r["bad"]) for r in out); print(f"{n} of {len(out)} pictures fail"); return 1 if n or not out else 0

if __name__ == "__main__": sys.exit(main())
