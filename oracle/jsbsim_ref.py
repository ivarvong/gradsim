"""Reference numbers from JSBSim's c172p, loaded to 2300 lb, for comparison with simcore.
Run: python3 -I jsbsim_ref.py"""
import json, re, sys, os
import jsbsim

jsbsim.FGJSBBase().debug_lvl = 0
ROOT = jsbsim.get_default_root_dir()
KT = 0.514444

def fdm_at(kt, alt_ft=1000.0, gamma=0.0):
    f = jsbsim.FGFDMExec(ROOT, None)
    f.set_debug_level(0)
    f.load_model("c172p")
    f["ic/h-sl-ft"] = alt_ft
    f["ic/vc-kts"] = kt
    f["ic/gamma-deg"] = gamma
    f.run_ic()
    # Load to 2300 lb total.
    w = f["inertia/weight-lbs"]
    f["inertia/pointmass-weight-lbs[1]"] = f["inertia/pointmass-weight-lbs[1]"] + (2300.0 - w)
    f["fcs/mixture-cmd-norm"] = 0.9
    f["fcs/throttle-cmd-norm"] = 0.7
    f.run_ic()
    f.get_propulsion().init_running(-1)
    return f

def trim(kt, gamma=0.0, alt_ft=1000.0):
    f = fdm_at(kt, alt_ft, gamma)
    try:
        f.do_trim(1)
    except Exception as e:
        return None
    return {"kt": kt, "gamma": gamma, "throttle": f["fcs/throttle-cmd-norm"], "alpha_deg": f["aero/alpha-deg"],
            "elevator": f["fcs/elevator-pos-rad"], "weight": f["inertia/weight-lbs"], "roc_fpm": -f["velocities/v-down-fps"] * 60}

out = {"weight_lb": fdm_at(80)["inertia/weight-lbs"]}
out["level_trims"] = [t for t in (trim(k) for k in (60, 70, 80, 90, 100, 110, 120)) if t]

# Top speed: fastest level trim that needs no more than full throttle.
top = None
for k in range(100, 140):
    t = trim(k)
    if t and t["throttle"] <= 1.0:
        top = k
out["top_speed_kt"] = top

# Best climb at 76 kt: steepest flight path that still trims at or below full throttle.
best = None
for g10 in range(0, 100):
    t = trim(76, g10 / 10)
    if t and t["throttle"] <= 1.0:
        best = t
out["climb_76kt"] = best

# Published derivative constants and slopes straight from the model file.
xml = open(os.path.join(ROOT, "aircraft", "c172p", "c172p.xml")).read()
def const(name):
    m = re.search(r'name="aero/coefficient/%s">.*?<value>\s*([-\d.]+)\s*</value>' % name, xml, re.S)
    return float(m.group(1)) if m else None
def slope(name):
    m = re.search(r'name="aero/coefficient/%s">.*?<tableData>(.*?)</tableData>' % name, xml, re.S)
    if not m: return None
    rows = [[float(x) for x in r.split()] for r in m.group(1).strip().splitlines() if r.strip() and len(r.split()) == 2]
    return (rows[-1][1] - rows[0][1]) / (rows[-1][0] - rows[0][0]) if rows and rows[-1][0] != rows[0][0] else None
out["derivatives"] = {k: const(k) for k in ("Clp", "Clr", "Cmq", "Cmadot", "Cnp", "Cnr", "Cmde", "Clda", "Cndr", "Cnda", "CYdr", "Cldr", "Cmalpha")}
out["slopes"] = {k: slope(k) for k in ("Clb", "Cnb", "CYb")}
open("ref.json","w").write(json.dumps(out, indent=1))
