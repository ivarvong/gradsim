# Local flight recorder

Dock.command, Apollo.command and Play.command launch the desktop runtime through observe.py. Voice.command uses the same independent process sampler. The game never receives the Collector endpoint. The host publishes numeric counters to a nonblocking Unix datagram socket in a private temporary directory. A Python process records the stream and samples the launched process every 250 ms, including during stalls. A bounded worker sends OTLP/HTTP JSON to the official local OpenTelemetry Collector. No audio, transcript, controller input or game payload is sent.

The default configuration binds a temporary loopback port with local rotating file exporters. The Collector exits with its session. On Apple Silicon, `python3 telemetry/install.py` installs the pinned binary under out/otel after verifying its SHA-256 digest. The supervisor also recognizes otelcol on PATH. Without a Collector, local CSV recording still works. The launcher never downloads anything for telemetry. Set REOHM_OBSERVE=0 to bypass the supervisor. Direct binary execution and the REOHM_TRACE crossplay test do not start it.

The supervisor keeps the current run and three recent sessions under out/profiles. Active sessions are protected from pruning. The two CSV streams each rotate at 2 MiB with one previous segment. Each Collector exporter rotates at 4 MB with one backup. Archive an important run elsewhere before launching more sessions. The session directory is printed at startup.

| File | Purpose |
|---|---|
| frames.csv | Game frame timings, allocation traffic, memory, game state, most recent completed GPU sample and Wasm fuel |
| process.csv | Timestamped CPU cores and process memory, including startup and voice-only sessions |
| metrics.jsonl | Local Collector output with per-interval statistics and process samples |
| traces.jsonl | Slowest active frame per interval with child spans and thread CPU durations |
| loss.txt | Observed missing frame numbers, queue overruns and export failures |
| collector.log | Local Collector diagnostics |

A slow exporter drops batches instead of blocking the game. The host also reports socket drops on stderr. Loss inferred from frame IDs cannot detect a missing tail. The automatic CSV is a rolling history. An explicit REOHM_PROFILE path opens a separate exclusive file without rotation. Its buffered writes run synchronously and can perturb timings. Use this option only for bounded captures.

## Inspect a session

```sh
python3 trace.py out/profiles/run-EXAMPLE/frames.csv --html out/session.html --json out/session.json
python3 trace.py out/profiles/run-EXAMPLE/frames.csv --state 8
```

Use a fresh output filename each time. Open the standalone HTML locally, hover a chart to select a frame, click to lock, or use the slider. Import the Trace Event JSON in Perfetto for individual spans and counters. State 8 selects the final approach. The raw data uses integer nanoseconds and bytes. The wall budget is 16.67 ms. Work stops before the pacing sleep. Gap measures time between timed frames, including formatting and sending telemetry. An oversleep can affect cadence even with low work time. A submission deadline is not a measurement of physical display scanout.

The Mac sampling API reports RSS, peak RSS and physical footprint separately. Rust heap statistics count requested bytes through the global allocator in builds with alloc-profile, including the standard ./build. Realloc counts as one request for the new size. Foreign allocations, the allocator's own bookkeeping and individual allocations inside guest linear memory are outside these counters. Pixel, linear memory and sky cache sizes overlap process memory. Metal allocated bytes are device-reported. GPU time is sampled asynchronously, tagged by one-based submission ID. A repeated ID is one completion. Fast uncapped runs can skip completions. The final in-flight command may complete after the last sample.

This is continuous process and frame-stage profiling. It does not collect call stacks, heap object graphs or OTLP Profiles. Build with `CARGO_HOME="$PWD/out/cargo" cargo build --locked --profile profiling --features alloc-profile` when native debug line tables are needed. The voice process has no frame loop and reports process counters only. QEMU does not run the desktop supervisor.

## Reproduce

After ./build and the host tests, run the following on a Metal-capable Mac. Omit REOHM_PROFILE for automatic recording alone.

```sh
SDL_VIDEODRIVER=dummy SDL_AUDIODRIVER=dummy REOHM_OFFSCREEN=1 REOHM_PROFILE=out/flight.csv ./Apollo.command out/apollo.replay
python3 trace.py out/flight.csv --html out/flight.html --json out/flight.json
python3 -B telemetry/check.py
```

REOHM_SOFTWARE=1 forces the CPU path. REOHM_UNCAPPED=1 skips sleep during replays only. Avoid recording video while profiling. Capture forces a synchronous readback. The check intentionally leaves the telemetry consumer unread, verifies an independent recording and exercises both OTLP endpoints and shutdown.
