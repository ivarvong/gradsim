"""Judge every picture in a folder that shoot.mjs or picture_check.py wrote (or any screenshot, with --screenshot): what is wrong
with each, by the limits in judge.py. Exit 1 when anything is.

  python3 -I tools/picture/verdict.py out/picture
  python3 -I tools/picture/verdict.py out/picture --screenshot shot.png --top 186 --height 2388 --view runway"""
import argparse, json, os, sys
from concurrent.futures import ProcessPoolExecutor
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import judge as J

# Reading distance and the screen's pixels: an iPhone Pro's 460 to the inch at 32.2 cm (Bababekova 2011: how far off people hold a phone
# to read a web page), a laptop's 254 to the inch at 60 cm. Arc minutes a device pixel.
ARCMIN = {"phone": 25.4 / 460 / 322 * 3437.75, "desktop": 25.4 / 254 / 600 * 3437.75}
# The words that say which instrument it is. The maker's small print round them is not asked of a screen this size.
NAMES = {"AIRSPEED", "KNOTS", "ALT", "TURN COORDINATOR", "VERTICAL SPEED", "RPM", "L", "R"}

def one(job):
    path, crop, meta, folder = job
    geo = json.load(open(os.path.join(folder, "geometry.json"))); art = J.load_art(folder, geo); a = J.load(path, crop)
    dpr = meta["dpr"]; W, H = geo["W"] * dpr, geo["H"] * dpr; over = meta["overlays"]; sill = meta["sill"]
    boxes = [[b["x"] * dpr, b["y"] * dpr, (b["x"] + b["w"]) * dpr, (b["y"] + b["h"]) * dpr] for b in over.values()]
    # The world's part of the window: from under the buttons to the glareshield, without what stands in it (the compass on its post).
    compass = [(geo["compass"][0]) * dpr, geo["compass"][1] * dpr, geo["compass"][2] * dpr, geo["compass"][3] * dpr] if "compass" in geo else []
    region = (0, 0.12 * H, W, (geo["glare"] if "glare" in geo else sill) * dpr); avoid = boxes + ([compass] if compass else [])
    dots, patches = J.dots(a, region, avoid); specks = J.specks(a, region, avoid)
    rims = J.rims(a, geo, dpr, boxes); words = J.words(a, geo, art, dpr, ARCMIN["phone" if meta["device"] == "phone" else "desktop"], boxes); cov = J.covered(geo, over)
    L = J.LIMITS; bad = []
    # A screen of dots is many patches side by side, not one.
    if len(dots) >= 3: bad.append(("dots", f"{len(dots)} patches of dots over the trees and hills, the strongest at {int(dots[0]['contrast'] * 100)} % contrast"))
    e = {k: r["edge"] for k, r in rims.items() if r["edge"] is not None}; s = {k: r["sparkle"] for k, r in rims.items()}
    if e and max(e.values()) > L["edges_px"]: k = max(e, key=e.get); bad.append(("edges", f"stair-steps on {sum(v > L['edges_px'] for v in e.values())} of {len(e)} rims, worst {k} {e[k]} px (limit {L['edges_px']})"))
    if s and max(s.values()) > L["sparkle"]: k = max(s, key=s.get); bad.append(("sparkle", f"broken bright pixels on {sum(v > L['sparkle'] for v in s.values())} of {len(s)} rims, worst {k} {s[k]:.3f} (limit {L['sparkle']})"))
    named = [w for w in words if w["text"] in NAMES]; small = [w for w in named if w["arcmin"] < L["words_arcmin"]]; faint = [w for w in named if w["contrast"] < L["words_contrast"]]
    if small: w = min(small, key=lambda w: w["arcmin"]); bad.append(("small words", f"{len(small)} of {len(named)} instrument names too small to read, worst {w['text']} {w['arcmin']}' (20/20 reads {L['words_arcmin']:.0f}')"))
    if faint: w = min(faint, key=lambda w: w["contrast"]); bad.append(("faint words", f"{len(faint)} of {len(named)} instrument names lose over half their contrast, worst {w['text']} {w['contrast']}"))
    # The radios' dials are not flight instruments, and a sliver of one under a control still reads.
    hid = {k: c for k, c in cov.items() if c["share"] > (L["covered"] if c["primary"] else L["covered_other"])}
    if hid: bad.append(("covered", "controls lie over " + ", ".join(f"{k} {int(c['share'] * 100)} %" for k, c in hid.items())))
    return {"picture": os.path.basename(path), "label": meta.get("label"), "bad": bad, "dots": len(dots), "patches": patches, "specks": len(specks), "edges": e, "sparkle": s,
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
        print(f"{'FAIL' if r['bad'] else 'ok  '} {r['picture']} ({r['label']})  dots {r['dots']}/{r['patches']}  specks {r['specks']}  rims {max(r['edges'].values(), default=0):.2f} px  sparkle {max(r['sparkle'].values(), default=0):.3f}")
        if not o.q:
            for k, t in r["bad"]: print(f"       {k}: {t}")
    if o.json: json.dump(out, open(o.json, "w"), indent=1, default=float)
    n = sum(bool(r["bad"]) for r in out); print(f"{n} of {len(out)} pictures fail"); return 1 if n or not out else 0

if __name__ == "__main__": sys.exit(main())
