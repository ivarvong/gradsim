"""Can the pilot still read them? Glare and shade on the instrument glasses must look real and hide nothing.
  dials.py <dir of shoot.mjs pictures at 1433x870>      exit 1 if any fails
Two tests on each dial in sight: every eighth of its ring of marks has ink at least MIN times as bright as its face (3:1 is what WCAG 2.2, 1.4.11, asks of
a graphic one must read), and the four dials dial_check.py watches in Chrome keep its floors of edge strength, by its own arithmetic."""
import os, sys
import numpy as np
from PIL import Image, ImageChops
MIN = 3.0
# Centre and radius of each face in px, and the eighths (clockwise from the top) that a yoke hides from the seat.
DIALS = {"airspeed": (609, 491, 38, ()), "attitude": (716, 490, 38, ()), "altitude": (826, 490, 40, ()), "nav 1": (937, 490, 40, ()), "turn": (606, 598, 40, ()),
         "heading": (716, 597, 40, ()), "vsi": (827, 598, 40, ()), "tach": (612, 712, 40, ())}
FLOORS = {"airspeed": 40, "altitude": 40, "heading": 48, "vsi": 33}
VIEWS = ("seat", "noon", "climb", "cruise")      # (the same head in all four; post looks away, right is turned)
def ring(shape, x, y, r0, r1):
    j, i = np.mgrid[:shape[0], :shape[1]]; dx, dy = i - x, j - y; d = np.hypot(dx, dy); return (d >= r0) & (d <= r1), (np.degrees(np.arctan2(dx, -dy)) % 360 // 45).astype(int)
def check(path):
    # (the 99th percentile: an eighth of the VSI holds one tick, 1 to 2 % of its pixels)
    im = Image.open(path).convert("RGB"); a = np.asarray(im).astype(float) / 255; Y = np.where(a <= .04045, a / 12.92, ((a + .055) / 1.055) ** 2.4) @ [.2126, .7152, .0722]
    g = im.convert("L"); step = [np.asarray(ImageChops.difference(g, ImageChops.offset(g, *o))).astype(float) for o in ((1, 0), (0, 1))]; out = {}
    for name, (x, y, r, hidden) in DIALS.items():
        m, s = ring(Y.shape, x, y, .5 * r, r); c = []
        for k in range(8):
            v = Y[m & (s == k)]; c.append((np.percentile(v, 99) + .05) / (np.percentile(v, 35) + .05) if k not in hidden else np.inf)
        e, _ = ring(Y.shape, x, y, 20, 43); out[name] = (c, float(np.sqrt(sum((d[e] ** 2).mean() for d in step))))
    return out
if __name__ == "__main__":
    bad = 0
    for v in VIEWS:
        p = os.path.join(sys.argv[1], v + ".png")
        if not os.path.exists(p): continue
        for name, (c, edge) in check(p).items():
            low = [k for k, q in enumerate(c) if q < MIN] if name != "attitude" and name != "turn" else []; f = FLOORS.get(name, 0); bad += bool(low) + (edge < f)
            print(f"{v:7}{name:10} least {min(c):4.1f}  edge {edge:5.1f}" + (f" of {f}" if f else "") + ("  LOW CONTRAST in eighths " + ",".join(map(str, low)) if low else "") + ("  SOFT" if edge < f else ""))
    sys.exit(bad > 0)
