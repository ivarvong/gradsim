"""Judge pictures of the view from the seat by what photographs measure like.
  judge.py limits --photos <set dir>            the limits, from the photographs that are not held out: writes limits.json
  judge.py photos --photos <set dir> [--holdout]  how many photographs pass (each judged by limits that never saw it, or the held-out ones)
  judge.py ours --ours <dir>  |  shot --file <png> --view seat --focal 1812      our pictures, a mark for each region
Every fault below was seen in the owner's screenshot of 30 December 2026 or in our own views that day (docs/realism.md)."""
import argparse, json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from measure import F, focal_of, load, measure
HERE = os.path.dirname(os.path.abspath(__file__))
# region: { measure: (which side is a fault, what a person would say) }
FAULTS = {
  "clouds": {"white": ("low", "grey clouds"), "light": ("low", "no white anywhere in the sky"), "towers": ("high", "clouds taller than wide"), "edge_hard": ("high", "edges cut out with scissors"),
             "edge_varied": ("low", "every edge alike"), "rim": ("high", "bright outlines"), "fine_to_coarse": ("low", "no fine detail"), "spread": ("low", "sky and cloud hardly differ")},
  "far": {"fine_to_coarse": ("low", "no fine detail"), "c1": ("low", "smooth"), "light": ("low", "dim"), "tints": ("low", "one colour")},
  "glass": {"light": ("low", "a dim day outside"), "spread": ("low", "flat light outside"), "fine_to_coarse": ("low", "no fine detail")},
  "trim": {"plain_share": ("high", "bare flat surfaces"), "busy": ("low", "no seams, screws or edges"), "quiet": ("low", "no grain at all"), "spread": ("low", "flat light")},
  "panel": {"plain_share": ("high", "bare flat surfaces"), "c1": ("low", "smooth"), "light": ("low", "nothing catches the light"), "spread": ("low", "flat light"), "tints": ("low", "one colour")},
  "yoke": {"plain_share": ("high", "bare flat surfaces"), "quiet": ("low", "no grain at all"), "light": ("low", "nothing catches the light"), "spread": ("low", "flat light")},
  "glareshield": {"quiet": ("low", "no grain at all"), "c1": ("low", "smooth"), "fine_to_coarse": ("low", "no fine detail")},
  "asphalt": {"fine_to_coarse": ("low", "blotches, no grit"), "c8": ("high", "blotchy"), "light": ("low", "dim"), "chroma": ("high", "brown"), "one_way": ("high", "ruled lines")},
  "paint": {"plain_share": ("high", "clean, even paint"), "quiet": ("low", "no grit in it"), "fine_to_coarse": ("low", "no fine detail"), "light": ("low", "grey paint")},
  "grass": {"plain_share": ("high", "flat colour"), "quiet": ("low", "no blades or tufts"), "fine_to_coarse": ("low", "blotches, no fine detail"), "chroma": ("low", "grey grass")},
  "whole": {"p95": ("low", "a grey picture"), "p99": ("low", "no white anywhere"), "p50": ("low", "dark overall")},
}
SLACK = 0.5            # of a standard deviation past the worst photograph (tools/city uses the same): CHOSEN, few photographs stand for all of them
ADVICE = {"asphalt"}   # held-out photographs of pavement failed these limits, so they only advise: the blind judges decide that region

def limits_of(rows):
    out = {}
    for g, faults in FAULTS.items():
        out[g] = {}
        for k, (side, _) in faults.items():
            v = np.array([r[g][k] for r in rows if g in r and k in r[g]]); s = v.std()
            out[g][k] = {"limit": round(float(v.min() - SLACK * s if side == "low" else v.max() + SLACK * s), 4), "typical": round(float(np.median(v)), 4), "n": len(v)}
    return out
def mark(v, lim):
    """100 where the middle photograph is or better, 50 at the limit, 0 as far past it again."""
    d = (lim["typical"] - v) / (lim["typical"] - lim["limit"] or 1e-9); return float(np.clip(100 - 50 * d, 0, 100))
def judge(m, L):
    out = {}
    for g, faults in FAULTS.items():
        if g not in m: continue
        marks = {k: mark(m[g][k], L[g][k]) for k in faults if k in m[g]}; out[g] = {"mark": round(float(np.mean(list(marks.values())))), "faults": [faults[k][1] for k, v in marks.items() if v < 50], "marks": {k: round(v) for k, v in marks.items()}}
    return out
def photographs(folder, holdout):
    for r in json.load(open(os.path.join(folder, "index.json"))):
        if holdout is None or bool(r.get("holdout")) == holdout: a, k = load(os.path.join(folder, r["id"] + ".png"), focal_of(r["saved_w"], r["hfov_deg_guess"])); yield r["id"], measure(a, r["crops"], k)
def show(name, j):
    print(f"{name:12s} " + "  ".join(f"{g} {v['mark']}{'' if not v['faults'] else '?' if g in ADVICE else '!'}" for g, v in j.items()))
def main():
    p = argparse.ArgumentParser(); p.add_argument("do", choices=["limits", "photos", "ours", "shot"]); p.add_argument("--photos"); p.add_argument("--ours"); p.add_argument("--holdout", action="store_true"); p.add_argument("--file"); p.add_argument("--view", default="seat"); p.add_argument("--focal", type=float, default=F); p.add_argument("--json"); p.add_argument("-v", action="store_true"); o = p.parse_args()
    path, boxes = os.path.join(HERE, "limits.json"), json.load(open(os.path.join(HERE, "boxes.json")))
    if o.do == "limits":
        L = limits_of([m for _, m in photographs(o.photos, False)]); json.dump(L, open(path, "w"), indent=1); return
    L = json.load(open(path)); res = {}
    if o.do == "photos":
        rows = list(photographs(o.photos, o.holdout)); n = {}
        for i, (name, m) in enumerate(rows):
            j = judge(m, L if o.holdout else limits_of([r for k, (_, r) in enumerate(rows) if k != i])); res[name] = j
            for g, v in j.items(): a = n.setdefault(g, [0, 0, []]); a[0] += not v["faults"]; a[1] += 1; a[2].append(v["mark"])
            if o.v and any(v["faults"] for v in j.values()): print(name, {g: v["faults"] for g, v in j.items() if v["faults"]})
        for g, (ok, all_, marks) in n.items(): print(f"{g:12s} passes {ok} of {all_}   marks {min(marks)} to {max(marks)}, middle {int(np.median(marks))}")
    else:
        for name in ([o.view] if o.do == "shot" else boxes):
            f = o.file if o.do == "shot" else os.path.join(o.ours, name + ".png")
            if not os.path.exists(f): continue
            a, k = load(f, o.focal, camera=True); res[name] = judge(measure(a, boxes[name], 1.0), L); show(name, res[name])
            if o.v:
                for g, v in res[name].items(): print("   ", g, v["mark"], ", ".join(v["faults"]), {k: q for k, q in v["marks"].items() if q < 60})
        if o.do == "ours":
            G = {g: [r[g]["mark"] for r in res.values() if g in r] for g in FAULTS}; print("region marks " + "  ".join(f"{g} {np.mean(v):.0f}" for g, v in sorted(G.items(), key=lambda t: np.mean(t[1] or [999])) if v))
    if o.json: json.dump(res, open(o.json, "w"), indent=1)
if __name__ == "__main__": main()
