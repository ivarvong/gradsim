"""Print a result file of scripts/feel/browser.py compactly: python3 scripts/feel/show.py file.json [key ...]"""
import json, sys
r = json.load(open(sys.argv[1]))
def short(v, depth=0):
    if isinstance(v, dict): return {k: short(x, depth + 1) for k, x in v.items() if k not in ("log", "levelsAfterTouch")}
    if isinstance(v, float): return round(v, 4)
    if isinstance(v, list) and len(v) > 24: return [short(x, depth + 1) for x in v[:24]] + ["..."]
    if isinstance(v, list): return [short(x, depth + 1) for x in v]
    return v
keys = sys.argv[2:] or list(r.keys())
for k in keys:
    print(k, json.dumps(short(r.get(k)), separators=(",", ":")))
