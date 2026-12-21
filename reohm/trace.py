"""Summarize Reohm captures and export Chrome Trace Event JSON for Perfetto."""
import argparse
import csv
import json
import math
from pathlib import Path

BUDGET = 16_666_667
MIB = 1024**2


def read(path):
    with path.open(newline="") as stream:
        reader = csv.DictReader(stream)
        keys = reader.fieldnames or []
        if not keys or len(keys) != len(set(keys)):
            raise ValueError("empty or duplicate header")
        stages = [k[:-4] for k in keys if k.endswith("_cpu")]
        rows = []
        for r in reader:
            if None in r or None in r.values():
                raise ValueError(f"partial row {reader.line_num}")
            r = {k: int(v) for k, v in r.items()}
            if (rows and r["frame"] <= rows[-1]["frame"]) or any(v < 0 for v in r.values()):
                raise ValueError(f"invalid counters at row {reader.line_num}")
            r["work"] = sum(r[s+"_ns"] for s in stages if s != "pace")
            r["cpu"] = sum(r[s+"_cpu"] for s in stages)
            r["late"] = max(0, r["start_ns"] + r["work"] - r["deadline_ns"]) if r["deadline_ns"] else 0
            r["gap"] = 0
            if rows:
                last = rows[-1]
                r["gap"] = r["start_ns"] - last["start_ns"] - last["work"] - last["pace_ns"]
                if r["gap"] < 0:
                    raise ValueError("overlapping frames")
            rows.append(r)
        if not rows:
            raise ValueError("no frames captured")
        return rows, stages


def pct(values, fraction):
    return sorted(values)[math.ceil(len(values)*fraction)-1]


def summary(rows, stages):
    report = [f'{len(rows)} frames   ·   {"paced" if rows[0]["deadline_ns"] else "uncapped"}   ·   {sum(r["work"] > BUDGET for r in rows)} above 16.67 ms']
    if rows[0]["deadline_ns"]:
        report.append(f'{sum(r["late"] > 0 for r in rows)} late submissions   ·   {sum(r["reset"] for r in rows)} clock resets')
    sampled = {r["gpu_submit"]:r["gpu_ns"]/1e6 for r in rows if r.get("gpu_submit")}
    if sampled:
        report.append(f"Metal    {len(sampled)} distinct completions   p50 {pct(sampled.values(),.5):.3f} ms   p95 {pct(sampled.values(),.95):.3f} ms")
    missing=rows[-1]["frame"]-rows[0]["frame"]+1-len(rows)
    if missing:
        report.append(f"{missing} frames outside selection or missing")
    report.append("stage         p50 ms   p95 ms   p99 ms   max ms  CPU p95   allocs      MiB requested")
    for s in stages + ["work", "gap"]:
        times = [r[s+"_ns" if s in stages else s] / 1e6 for r in rows]
        line = f"{s:<12}" + "".join(f"{pct(times, q):9.3f}" for q in [.5,.95,.99,1])
        if s in stages:
            line += f'{pct([r[s+"_cpu"] for r in rows],.95)/1e6:9.3f}'
            if rows[0]["alloc_enabled"]:
                line += f'{sum(r[s+"_allocs"] for r in rows):9} {sum(r[s+"_bytes"] for r in rows)/MIB:14.3f}'
        report.append(line)
    report.append("Max MiB   " + "   ".join(f'{k} {max(r[k] for r in rows)/MIB:.2f}' for k in ["rss","peak_rss","footprint","heap_peak","linear_bytes","pixel_bytes","asset_bytes","replay_bytes","gpu_bytes"] if any(r.get(k) for r in rows)))
    return "\n".join(report)


def events(rows, stages):
    def event(name, ts, **fields):
        return dict(pid=1, tid=1, name=name, ts=ts/1000, **fields)
    for row in rows:
        t = row["start_ns"]
        yield event("Frame", t, ph="X", dur=row["work"]/1000, args={k:row[k] for k in ("frame","state","late","reset","fuel")})
        for s in stages:
            cost = row[s+"_ns"]
            args = dict(cpu_us=row[s+"_cpu"]/1000)
            if row["alloc_enabled"]:
                args.update(requested=row[s+"_bytes"],allocations=row[s+"_allocs"])
            yield event(s, t, ph="X", dur=cost/1000, args=args)
            t += cost
        if row.get("gpu_submit"):
            for key in ("gpu_submit","gpu_ns","gpu_bytes"):
                yield event(key,t,ph="C",args={"value":row[key]})
        for k in ["rss","peak_rss","footprint","heap","heap_peak","linear_bytes","pixel_bytes","asset_bytes","replay_bytes","fuel","process_ns","cpu","gap","late"]:
            if k.startswith("heap") and not row["alloc_enabled"]:
                continue
            yield event(k, t, ph="C", args={"value":row[k]})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv",type=Path)
    parser.add_argument("--html",type=Path)
    parser.add_argument("--json",type=Path)
    parser.add_argument("--state",type=int)
    args = parser.parse_args()
    rows, stages = read(args.csv)
    if args.state is not None:
        rows = [r for r in rows if r["state"] == args.state]
        if not rows:
            parser.error("state not present")
    print(summary(rows, stages))
    if args.json:
        with args.json.open("x") as f:
            f.write('{"traceEvents":[')
            for i, item in enumerate(events(rows,stages)):
                if i:
                    f.write(",\n")
                json.dump(item, f, separators=(",",":"))
            f.write("]}\n")

    if args.html:
        # Only numeric telemetry is embedded. Never insert raw CSV text into HTML.
        fields = list(rows[0])
        if not all(k.isidentifier() and k.isascii() for k in fields):
            parser.error("bad field name")
        data = dict(stages=stages, keys=fields, data=[[row[k] for k in fields] for row in rows])
        template = (Path(__file__).parent/"telemetry/report.html").read_text()
        with args.html.open("x") as f:
            f.write(template.replace("__CAPTURE__", json.dumps(data,separators=(",",":"))))
