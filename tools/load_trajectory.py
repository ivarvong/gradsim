#!/usr/bin/env python3
"""Read a gradsim trajectory dataset (the output of `simrun fly` or `simrun export`) and print what is in it.

Usage: python3 tools/load_trajectory.py <dataset directory>

Standard library and NumPy only. The dataset is two files (docs/trajectories.md):
  manifest.json      columns (name, group, unit, frame), build, terrain, seeds, per-episode fingerprints
  trajectories.f64   rows of little-endian float64, row-major, `data.cols` values a row

`load` is the whole reader; the rest is a sanity report.
"""
import json
import sys
from pathlib import Path

import numpy as np


def load(directory):
    """Return (manifest, rows, index): rows is a read-only (n, cols) float64 view of the file (memory-mapped),
    index maps a column name such as "obs.roll" to its position."""
    directory = Path(directory)
    manifest = json.loads((directory / "manifest.json").read_text())
    if manifest["format"] != "gradsim-trajectory-2":
        raise ValueError(f"unknown format {manifest['format']} (this reader is for gradsim-trajectory-2)")
    data = manifest["data"]
    path = directory / data["file"]
    if data["rows"] == 0:
        rows = np.empty((0, data["cols"]), dtype=data["dtype"])
    else:
        rows = np.memmap(path, dtype=data["dtype"], mode="r", shape=(data["rows"], data["cols"]))
    if path.stat().st_size != data["rows"] * data["cols"] * 8:
        raise ValueError("the trajectory file is not the size the manifest says")
    index = {c["name"]: c["index"] for c in manifest["columns"]}
    return manifest, rows, index


def episode(manifest, rows, i):
    """The rows of episode `i`."""
    e = manifest["episodes"][i]
    return rows[e["row_start"] : e["row_start"] + e["rows"]]


def group(manifest, rows, name):
    """The columns of one group: "state", "obs", "action", or "lin" when the rows carry a linear model."""
    cols = [c["index"] for c in manifest["columns"] if c["group"] == name]
    return rows[:, cols[0] : cols[-1] + 1]


def linear(manifest, rows):
    """The linear model of every row, when the dataset has one (`simrun --linearize`): (z, f, A, B) with shapes
    (n, 13), (n, 13), (n, 13, 13) and (n, 13, 4); `manifest["linearization"]` says what they mean. Rows of a
    crashed vehicle are NaN."""
    lin = manifest["linearization"]
    if lin is None:
        return None
    n, m = len(lin["state"]), len(lin["controls"])
    x = group(manifest, rows, "lin")
    z, f, a, b = np.split(x, [n, 2 * n, 2 * n + n * n], axis=1)
    return z, f, a.reshape(-1, n, n), b.reshape(-1, n, m)


def main(directory):
    manifest, rows, ix = load(directory)
    core, source = manifest["core"], manifest["source"]
    print(f"{manifest['format']}: {manifest['vehicle']}, core {core['version']} build {core['build']}, {core['tick_hz']} Hz, a row every {manifest['stride']} ticks")
    print(f"source: {json.dumps({k: v for k, v in source.items() if k not in ('ranges', 'prng')})}")
    print(f"terrain: {manifest['terrain']['kind']}, tiles {manifest['terrain']['tiles']}")
    print(f"rows {rows.shape}, state {group(manifest, rows, 'state').shape}, obs {group(manifest, rows, 'obs').shape}, action {group(manifest, rows, 'action').shape}")
    episodes = manifest["episodes"]
    ended = {}
    for e in episodes:
        ended[e["ended"]] = ended.get(e["ended"], 0) + 1
    print(f"episodes {len(episodes)}: {ended}; first fingerprint {episodes[0]['fingerprint']} at tick {episodes[0]['end_tick']}")

    # Sanity: finite numbers, unit quaternions, ticks on the stride, and each episode's last row carrying the
    # fingerprint the manifest seals (when the episode ended on a sampled tick).
    plain = [c["index"] for c in manifest["columns"] if c["group"] != "lin"]
    assert np.isfinite(rows[:, plain]).all(), "non-finite values"
    trims = [e["trim"] for e in episodes if e.get("trim")]
    if trims:
        ok = [t for t in trims if t["trimmed"]]
        worst = max((t["wire_residual"]["linear_mps2"] for t in ok), default=float("nan"))
        print(f"trim: {len(ok)} of {len(trims)} episodes that asked for one start trimmed; worst residual with the wire's controls {worst:.1e} m/s2")
    model = linear(manifest, rows)
    if model is not None:
        z, f, a, b = model
        good = np.isfinite(a).all(axis=(1, 2))
        print(f"linearization {manifest['linearization']['kind']}: A {a.shape}, B {b.shape}, {int(good.sum())} of {len(a)} rows have a model")
        if manifest["linearization"]["kind"] == "rates" and good.any():
            eig = np.linalg.eigvals(a[good][0])
            print("  eigenvalues of A at the first row, 1/s: " + ", ".join(f"{v.real:.3f}{v.imag:+.3f}i" for v in sorted(eig, key=lambda v: (-abs(v.imag), v.real))))
    q = rows[:, [ix[f"state.att_{c}"] for c in "wxyz"]]
    print(f"attitude quaternion norm: max |1 - norm| = {np.abs(1 - np.linalg.norm(q, axis=1)).max():.2e}")
    assert (rows[:, ix["tick"]] % manifest["stride"] == 0).all()
    sealed = 0
    for i, e in enumerate(episodes):
        last = episode(manifest, rows, i)[-1]
        if last[ix["tick"]] == e["end_tick"]:
            print_ = (int(last[ix["obs.fingerprint_hi"]]) << 32) | int(last[ix["obs.fingerprint_lo"]])
            assert f"{print_:016x}" == e["fingerprint"], f"episode {i}: last row does not carry the sealed fingerprint"
            sealed += 1
    print(f"last row carries the sealed fingerprint in {sealed} of {len(episodes)} episodes (the rest ended between samples)")

    kt, ft, deg = 0.514444, 0.3048, np.pi / 180
    report = [
        ("obs.indicated_airspeed", 1 / kt, "kt"),
        ("obs.altitude_msl", 1 / ft, "ft"),
        ("obs.agl", 1 / ft, "ft"),
        ("obs.roll", 1 / deg, "deg"),
        ("obs.pitch", 1 / deg, "deg"),
        ("obs.alpha", 1 / deg, "deg"),
        ("obs.load_factor", 1, "g"),
        ("obs.mach", 1, ""),
        ("action.pitch", 1e-3, "of travel"),
        ("action.roll", 1e-3, "of travel"),
    ]
    for name, scale, unit in report:
        x = rows[:, ix[name]] * scale
        print(f"  {name:24s} min {x.min():10.3f}  mean {x.mean():10.3f}  max {x.max():10.3f}  std {x.std():9.3f} {unit}")
    moving = int((rows.std(axis=0) > 0).sum())
    print(f"columns that vary: {moving} of {rows.shape[1]}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
