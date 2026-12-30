"""Faults planted in the photographs the limits came from: is each found, and does the untouched photograph pass?   selftest.py --photos <set dir>"""
import argparse, json, os, sys
import numpy as np
from scipy import ndimage as ndi
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from judge import HERE, judge
from measure import focal_of, load, measure
soft = lambda a, s: ndi.gaussian_filter(a, (s, s, 0))
# What a renderer does wrong: a film that never reaches white; surfaces painted without grain; pavement with blotches and no grit; one flat colour.
PLANT = {"grey film": (("whole", "clouds"), lambda a: a * 0.62 + 0.03), "no grain": (("trim", "yoke", "glareshield", "paint", "grass", "asphalt", "far"), lambda a: soft(a, 2.2)),
         "flat colour": (("trim", "panel", "paint", "grass"), lambda a: a.mean((0, 1)) + 0.12 * (soft(a, 6) - a.mean((0, 1))))}
if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("--photos", required=True); o = p.parse_args(); L = json.load(open(os.path.join(HERE, "limits.json"))); clean = [0, 0]; found = {}
    for r in json.load(open(os.path.join(o.photos, "index.json"))):
        if r.get("holdout"): continue
        a, k = load(os.path.join(o.photos, r["id"] + ".png"), focal_of(r["saved_w"], r["hfov_deg_guess"])); j = judge(measure(a, r["crops"], k), L); clean[0] += sum(not v["faults"] for v in j.values()); clean[1] += len(j)
        for name, (regions, f) in PLANT.items():
            for g in regions:
                if g not in r["crops"]: continue
                x0, y0, x1, y1 = [int(v * k) for v in r["crops"][g][0]]; b = a.copy(); b[y0:y1, x0:x1] = np.clip(f(a[y0:y1, x0:x1]), 0, 1); q = judge(measure(b, {g: [r["crops"][g][0]]}, k), L).get(g)
                if q: c = found.setdefault(f"{name} in {g}", [0, 0]); c[0] += bool(q["faults"]); c[1] += 1
    print("untouched regions that pass", *clean)
    for k, v in found.items(): print(f"{k:28s} found {v[0]} of {v[1]}")
