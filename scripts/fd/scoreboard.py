#!/usr/bin/env python3
"""The flight model's scoreboard: every VALIDATION row a test run printed, grouped the way a qualification test guide
(FAA 14 CFR Part 60, appendix A, table A2A) groups its tests, with each row's error as a multiple of its tolerance.

    cd core && cargo test --release -- --nocapture --test-threads=4 > run.txt 2>&1
    python3 -I scripts/fd/scoreboard.py run.txt                 # the table
    python3 -I scripts/fd/scoreboard.py before.txt after.txt    # what moved between two runs

A row is `VALIDATION | item | published | modelled | tolerance | PASS, MISS or CALIBRATION | source`. Rows printed
by `tests/sr71_validation.rs` are the SR-71's and are counted apart. The score of a row is |modelled - published|
over its tolerance (1 is the edge of a pass); a row whose modelled column is not a number (a trim that failed) scores
as a miss at 3. The hill is: the C172's PASS count among rows that are not calibrations, and the mean of each row's
score capped at 3 (lower is better). MIT licence, as the rest of the repository.
"""
import json
import re
import sys

# Part 60 table A2A's groups, as this aircraft's rows fall into them. First match wins.
CATEGORIES = [
    ("1a take-off", r"take-?off|ground roll|lift-?off|rotation|over 50 ft(?!.*land)|nose ?wheel (off|leaves|before|down)|soft-field|headwind"),
    ("1b climb", r"climb|rate of climb|ceiling"),
    ("1c cruise and power", r"cruise|level speed|ktas|maximum level|power absorbed|% power|fuel flow|gal/h|range|endurance"),
    ("1d stall", r"stall"),
    ("1e glide and descent", r"glide|engine-out|descent"),
    ("1f landing", r"landing|touchdown|roll(out)? dry|roll wet|braking"),
    ("2a static stability and trim", r"trim|neutral point|elevator (angle|per|for)|stick|static margin|per g|flap.*pitch|balloon|stabili[sz]er effectiveness|tailplane effectiveness"),
    ("2b dynamic modes", r"short period|phugoid|dutch roll|roll subsidence|roll, cl|spiral|mode"),
    ("2c control response and spins", r"spin|turn rate|rolls? |bank|wing drop|aileron|rudder|yaw|cross-control"),
    ("3 ground handling", r"tyre|tire|crosswind|taxi|brake|steer|skid|parked|slope|ground"),
    ("4 engine and propeller", r"rpm|engine|propeller|manifold|egt|magneto|carb|thrust|mixture|lapse|gagg"),
    ("5 atmosphere and instruments", r"atmosphere|altimeter|density altitude|airspeed|pitot|static|turbulence|dryden|gust|wind|vsi"),
    ("6 loading", r"weight|balance|c\.g\.|centre of gravity|category|loading"),
]

ROW = re.compile(r"^VALIDATION \| (.*)$")
RUNNING = re.compile(r"Running (?:tests|unittests)/?(\S+)")
NUMBER = re.compile(r"^\s*(-?[0-9][0-9.,eE+-]*)")


def number(text):
    m = NUMBER.match(text.replace(",", ""))
    if not m:
        return None
    try:
        return float(m.group(1))
    except ValueError:
        return None


def rows(path):
    out, binary = [], ""
    for line in open(path, encoding="utf-8", errors="replace"):
        r = RUNNING.search(line)
        if r:
            binary = r.group(1)
            continue
        m = ROW.match(line.rstrip("\n"))
        if not m:
            continue
        cols = [c.strip() for c in m.group(1).split(" | ")]
        if len(cols) < 6:
            continue
        item, published, modelled, tolerance, word = cols[:5]
        source = " | ".join(cols[5:])
        pub, mod = number(published), number(modelled)
        tol_rel = tolerance.endswith("%")
        tol = number(tolerance)
        score = None
        if pub is not None and mod is not None and tol is not None:
            err = abs(mod - pub)
            if tol_rel:
                limit = abs(pub) * tol / 100.0
            else:
                limit = tol
            score = err / limit if limit > 0 else (0.0 if err == 0 else 3.0)
        vehicle = "sr71" if "sr71" in binary else "c172"
        out.append(
            {
                "binary": binary,
                "vehicle": vehicle,
                "item": item,
                "published": published,
                "modelled": modelled,
                "tolerance": tolerance,
                "outcome": word.split()[0],
                "calibration": word.startswith("CALIBRATION"),
                "score": score,
                "source": source,
                "category": category(item, source),
            }
        )
    return out


def category(item, source):
    text = item.lower()
    for name, pattern in CATEGORIES:
        if re.search(pattern, text):
            return name
    return "7 other"


def capped(r):
    return 3.0 if r["score"] is None else min(r["score"], 3.0)


def summary(rs):
    scored = [r for r in rs if r["vehicle"] == "c172" and not r["calibration"]]
    passes = sum(r["outcome"] == "PASS" for r in scored)
    mean = sum(capped(r) for r in scored) / max(len(scored), 1)
    return passes, len(scored), mean


def table(rs):
    c172 = [r for r in rs if r["vehicle"] == "c172"]
    cats = sorted({r["category"] for r in c172})
    print("| QTG group | rows | PASS | MISS | CALIBRATION | mean score (capped at 3) |")
    print("|---|---|---|---|---|---|")
    for c in cats:
        g = [r for r in c172 if r["category"] == c]
        s = [r for r in g if not r["calibration"]]
        m = sum(capped(r) for r in s) / max(len(s), 1)
        print(
            f"| {c} | {len(g)} | {sum(r['outcome'] == 'PASS' for r in g)} | {sum(r['outcome'] == 'MISS' for r in g)} "
            f"| {sum(r['calibration'] for r in g)} | {m:.3f} |"
        )
    passes, n, mean = summary(rs)
    scored = [r for r in c172 if not r["calibration"]]
    within = sum(capped(r) <= 1.0 for r in scored)
    twice = sum(capped(r) <= 2.0 for r in scored)
    recalled = [r for r in c172 if "recalled" in r["source"].lower() or "from memory" in r["source"].lower()]
    print(f"\nC172 within tolerance: {within} of {len(scored)}; within twice the tolerance: {twice} of {len(scored)}; "
          f"rows resting on a recalled source: {len(recalled)} of {len(c172)}.")
    sr = [r for r in rs if r["vehicle"] == "sr71"]
    print(f"\nC172: {passes} PASS of {n} scored rows (calibrations apart: {sum(r['calibration'] for r in c172)}); "
          f"mean capped score {mean:.3f}. SR-71 rows: {len(sr)} ({sum(r['outcome'] == 'PASS' for r in sr)} PASS).")
    print("\nMISS rows (C172):")
    for r in sorted(c172, key=lambda r: (r["category"], -capped(r))):
        if r["outcome"] == "MISS":
            s = "n/a" if r["score"] is None else f"{r['score']:.2f}"
            print(f"- [{r['category']}] {r['item']}: {r['published']} vs {r['modelled']} (tol {r['tolerance']}, score {s})")


def diff(a, b):
    key = lambda r: (r["vehicle"], r["item"])
    old = {key(r): r for r in a}
    new = {key(r): r for r in b}
    pa, na, ma = summary(a)
    pb, nb, mb = summary(b)
    print(f"C172 PASS {pa}/{na} -> {pb}/{nb}; mean capped score {ma:.3f} -> {mb:.3f}")
    changed, moved = [], []
    for k in sorted(set(old) | set(new)):
        o, n = old.get(k), new.get(k)
        if o is None:
            changed.append(f"+ {k[0]} {k[1]}: {n['modelled']} {n['outcome']}")
        elif n is None:
            changed.append(f"- {k[0]} {k[1]} (row gone)")
        else:
            if o["outcome"] != n["outcome"]:
                changed.append(f"* {k[0]} {k[1]}: {o['outcome']} -> {n['outcome']} ({o['modelled']} -> {n['modelled']})")
            if o["modelled"] != n["modelled"]:
                moved.append((abs(capped(n) - capped(o)), k, o, n))
    print("\nOutcome changes:")
    for c in changed:
        print(c)
    print("\nLargest moves in score:")
    for d, k, o, n in sorted(moved, reverse=True)[:25]:
        print(f"  {k[0]} {k[1]}: {o['modelled']} -> {n['modelled']} (published {n['published']}, score {capped(o):.2f} -> {capped(n):.2f})")
    print(f"\nrows whose modelled value moved at all: {len(moved)}")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) == 1:
        rs = rows(args[0])
        if "--json" in sys.argv:
            print(json.dumps(rs, indent=1))
        else:
            table(rs)
    elif len(args) == 2:
        diff(rows(args[0]), rows(args[1]))
    else:
        sys.exit(__doc__)
