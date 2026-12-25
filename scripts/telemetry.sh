#!/usr/bin/env bash
# Canned queries over the gradsim real-user telemetry (Analytics Engine dataset gradsim_telemetry; row layout in
# docs/deploy.md, "Telemetry"). Runs through cf's own OAuth login: no API token is created or needed.
#
#   scripts/telemetry.sh [load|frames|burn|errors|sessions|recent|all] [days=7] [--headless]
#
# Headless browsers (blob6 = 'headless': our own smoke runs, bots) are left out unless --headless is given; curl smoke
# rows (tab id smoketest*) always are.
# Counts use SUM(_sample_interval) and percentiles quantileWeighted, so they stay right if AE samples.
set -euo pipefail
cd "$(dirname "$0")/.."
what=${1:-all}; days=${2:-7}
[[ "$days" =~ ^[0-9]+$ ]] || { echo "days must be a whole number" >&2; exit 2; }
bots="AND blob6 != 'headless'"; [[ " $* " == *" --headless "* ]] && bots=""
W="blob1 = '1' AND timestamp > NOW() - INTERVAL '$days' DAY AND index1 NOT LIKE 'smoketest%' $bots"
# AE answers FORMAT JSON (or NDJSON, or TabSeparated without names); print it as aligned columns.
table='import json,sys
t=sys.stdin.read()
if not t.strip(): sys.exit("(no result)")
d=json.loads(t); cols=[m["name"] for m in d["meta"]]; rows=[[str(r[c]) for c in cols] for r in d["data"]]
w=[max(len(x) for x in col) for col in zip(cols,*rows)]
for r in [cols]+rows: print("  ".join(x.ljust(n) for x,n in zip(r,w)))
print("(%d rows)" % len(rows))'
q() { echo "## $1"; env -u CLOUDFLARE_API_TOKEN ./node_modules/.bin/cf analytics-engine sql query --body "$2 FORMAT JSON" | python3 -I -c "$table"; echo; }

load() {   # ready-to-fly and world-loaded (ms after navigation start) by country and device class, cold loads apart
  q "load: ready-to-fly / world-loaded ms, by country, device, cache state" "
  SELECT blob3 AS country, blob8 AS device, blob14 AS cache, SUM(_sample_interval) AS loads,
    round(quantileWeighted(0.5)(double1, _sample_interval)) AS ttfb_p50,
    round(quantileWeighted(0.5)(double5, _sample_interval)) AS ready_p50, round(quantileWeighted(0.95)(double5, _sample_interval)) AS ready_p95,
    round(quantileWeighted(0.5)(double6, _sample_interval)) AS world_p50, round(quantileWeighted(0.95)(double6, _sample_interval)) AS world_p95,
    round(avg(double8) / 1000000, 2) AS mb_avg
  FROM gradsim_telemetry WHERE blob2 = 'load' AND double5 > 0 AND $W
  GROUP BY country, device, cache ORDER BY loads DESC LIMIT 50"
  # Only flight marks ready (double5); the other pages count as loaded at their first picture (double4).
  q "load: tabs that got to a first picture, by mode and device" "
  SELECT blob12 AS version, blob9 AS mode, blob8 AS device, SUM(_sample_interval) AS loads,
    SUM(if(double4 > 0, _sample_interval, 0)) AS drew, SUM(if(double5 > 0, _sample_interval, 0)) AS ready
  FROM gradsim_telemetry WHERE blob2 = 'load' AND $W GROUP BY version, mode, device ORDER BY loads DESC LIMIT 50"
}
frames() { # frame-time summary by GPU (each perf row is a 30 s window; percentiles here are of window percentiles)
  q "frames: per-window frame time (ms) by GPU and tier" "
  SELECT blob13 AS gpu, blob14 AS tier, SUM(_sample_interval) AS windows, SUM(double1 * _sample_interval) AS frames,
    round(quantileWeighted(0.5)(double2, _sample_interval), 2) AS p50_median, round(quantileWeighted(0.5)(double3, _sample_interval), 2) AS p95_median,
    round(quantileWeighted(0.9)(double4, _sample_interval), 2) AS p99_p90, round(SUM(double5 * _sample_interval) / SUM(double1 * _sample_interval) * 100, 2) AS pct_over33,
    round(SUM(double6 * _sample_interval) / SUM(double1 * _sample_interval) * 100, 2) AS pct_over50, round(quantileWeighted(0.5)(double7, _sample_interval), 1) AS fps_median
  FROM gradsim_telemetry WHERE blob2 = 'perf' AND double1 > 0 AND blob9 != 'bench' AND $W
  GROUP BY gpu, tier ORDER BY frames DESC LIMIT 40"
}
burn() { # late pictures against the 1 % allowed (docs/frame-slo.md): 1 spends the budget exactly. Only sums, so it adds up.
  q "burn: late / due / 1 %, by version, renderer, GPU and rate (fewer than 24 sessions is too few to compare)" "
  SELECT blob12 AS version, blob16 AS renderer, blob13 AS gpu, blob8 AS device, double13 AS hz, COUNT(DISTINCT index1) AS sessions,
    SUM(double14 * _sample_interval) AS due, round(SUM(double15 * _sample_interval) / SUM(double14 * _sample_interval) / 0.01, 2) AS burn,
    round(SUM(double17 * _sample_interval) / SUM(double16 * _sample_interval) * 100, 1) AS pct_good_minutes, SUM(double18 * _sample_interval) AS gaps250
  FROM gradsim_telemetry WHERE blob2 = 'perf' AND double14 > 0 AND blob16 != '' AND blob9 != 'bench' AND $W
  GROUP BY version, renderer, gpu, device, hz ORDER BY sessions DESC LIMIT 60"
}
errors() { # top errors
  q "errors: top 25" "
  SELECT blob14 AS kind, blob15 AS message, blob16 AS source, SUM(_sample_interval) AS n, COUNT(DISTINCT index1) AS tabs, max(timestamp) AS last_seen
  FROM gradsim_telemetry WHERE blob2 = 'error' AND $W
  GROUP BY kind, message, source ORDER BY n DESC LIMIT 25"
}
sessions() { # per day: loads and tabs; then how long tabs stayed and flew (session rows are cumulative, one per hide)
  q "sessions: loads and tabs per day" "
  SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval) AS loads, COUNT(DISTINCT index1) AS tabs,
    SUM(if(blob14 = 'cold', _sample_interval, 0)) AS cold, SUM(if(blob14 = 'warm', _sample_interval, 0)) AS warm
  FROM gradsim_telemetry WHERE blob2 = 'load' AND $W GROUP BY day ORDER BY day DESC"
  q "sessions: duration and time flying per day (s)" "
  SELECT toStartOfDay(timestamp) AS day, SUM(_sample_interval) AS session_rows,
    round(quantileWeighted(0.5)(double1, _sample_interval)) AS dur_p50, round(quantileWeighted(0.9)(double1, _sample_interval)) AS dur_p90,
    round(quantileWeighted(0.5)(double2, _sample_interval)) AS flying_p50, SUM(if(double2 > 60, _sample_interval, 0)) AS flew_over_1min
  FROM gradsim_telemetry WHERE blob2 = 'session' AND $W GROUP BY day ORDER BY day DESC"
}
recent() { # the last 30 rows, raw, for checking a deploy
  q "recent: last 30 rows" "
  SELECT timestamp, index1 AS tab, blob2 AS type, blob3 AS country, blob4 AS colo, blob5 AS proto, blob6 AS browser, blob7 AS os, blob8 AS device,
    blob12 AS version, blob14 AS b14, double1 AS d1, double2 AS d2, double5 AS d5, double6 AS d6
  FROM gradsim_telemetry WHERE blob1 = '1' AND timestamp > NOW() - INTERVAL '$days' DAY ORDER BY timestamp DESC LIMIT 30"
}
case "$what" in
  load|frames|burn|errors|sessions|recent) "$what" ;;
  all) load; frames; burn; errors; sessions ;;
  *) echo "usage: $0 [load|frames|burn|errors|sessions|recent|all] [days] [--headless]" >&2; exit 2 ;;
esac
