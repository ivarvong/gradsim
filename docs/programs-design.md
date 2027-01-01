# Programs: why the interface is what it is

The guide and the contract are [programs.md](programs.md). This page has what was there before, the reasons, what other
simulators do, and what is still open. Ivar's bar (31 December 2026): "I should be able to build ATC and avionics and
autopilot in userspace."

## What a program could do before, and the doors only the page had

A visitor could load nothing. The page's own pieces each had a way in of their own (at fe8f331):

| Piece | Its private door | Now |
| --- | --- | --- |
| Cessna autopilot, a Tape program | `flown()` in flight-page.js wrote its answer over the pilot's controls; it was asked once a frame and answered later, so the same flight depended on the frame rate | `programs/autopilot.rs`, called every 4 ticks; since January 2027 an example, the heading hold |
| SR-71 stability system and autopilot, a Tape program | `sr71-page.js` asked it, and the frame loop waited for its answer before it could draw | `programs/sr71.rs`; the waiting is gone |
| Heading bug on the instruments | read from the page's autopilot state | any program's `publish.heading_bug` |
| Instruments: flight display, dials, training displays | drawn by the page straight from the core | still the page's; `programs/pfd.rs` shows the same can be built outside |
| the autopilot on the Cessna's panel | inside the core, as the airplane's equipment, worked by panel switches the page never touches | the Cessna's only autopilot: the Systems sheet and the Q key work it (`web/cruise.js`), and a program can (`panel.autopilot` and the rest) or takes its place by the name `autopilot` |
| Radio navigation in the page | `nav.js` keeps a radio of its own beside the core's | still the page's; programs read the core's receivers |
| A tower | there was none | `programs/tower.rs` |

So what is left without a program's way in is only drawing: the page's instruments sit on the panel in 3D and a program's
picture lies over the view.

## The choices

**One function, and imports as permissions.** A module lists its imports before any of it runs, so what a program may do can be
shown and refused without trusting it. There is no manifest to disagree with the code.

**Called on the page's thread, between ticks, with a meter.** A worker could be killed when it hangs, but its answer comes back at
a time nobody controls, so a flight would depend on the machine. A timer on the main thread has the same fault: the same
program would be stopped on a slow phone and not on a laptop. Here the module is rewritten when it is loaded so that it counts
its own work and stops itself. The count is the same everywhere, so where it stops is part of the flight.

**Commands fly on the tick they were made for; words arrive on the next.** Then the order programs were loaded in can't matter.

**The pilot is above every program, and a program is all or nothing.** It holds the controls it moves or it holds none. An
autopilot that lost only the ailerons would be a surprise.

**A failed call never happened.** Its commands are dropped, not half kept.

**A recording holds what was flown.** Programs don't have to be there, or to exist any more, for a flight to replay.

**A radio, not a message bus, between aircraft.** Text on one frequency is what a pilot, a program and a person at a console can
all read and all say. A tower therefore can't fly anybody, by construction.

### Which language

Any that makes a small WebAssembly module. The built-ins are Rust with nothing but the compiler. They were in Tape. Tape's programs
reach the world through a fixed set of effects (database, clock, timer, randomness, remote calls) and answer JSON messages
asynchronously; they can't import a function the host names, so a Tape program can't use this interface today. What Tape would
need is host functions as capabilities, called at once. The Tape versions stay in `tape/`, and
`test/programs-builtin.test.mjs` holds the new ones to them: the same integers at every call.

## What others do

| | Reads and moves | Two want one control | A bad program |
| --- | --- | --- | --- |
| X-Plane plugins | "datarefs", permanent names for numbers, some writable | writing a second "override" dataref to 1 stops X-Plane writing the first | a native library in the same process: "if the plugin crashes, it will crash the whole simulator" |
| Flight Simulator, SimConnect | named variables and events, from outside the process too | clients have priorities, and get events in that order | outside the process it can fail alone |
| Flight Simulator, WASM | the same variables, from sandboxed modules, moved from native libraries for "security and portability" | as SimConnect | sandboxed, compiled ahead to native code |
| here | names as imports, checked at load | the pilot chooses; the last one engaged | stopped on that tick, the pilot has the controls |

What was taken from them: X-Plane's permanent names, and its loop where the program answers when to be called next. What was not:
its override switches, because a program that forgets one to 1 leaves an airplane nobody flies.

Read on 31 December 2026: [X-Plane, developing plugins](https://developer.x-plane.com/article/developing-plugins/),
[data access](https://developer.x-plane.com/sdk/XPLMDataAccess/), [processing](https://developer.x-plane.com/sdk/XPLMProcessing);
[Flight Simulator, WebAssembly](https://docs.flightsimulator.com/msfs2024/html/6_Programming_APIs/WASM/WebAssembly.htm),
[SimConnect priorities](https://docs.flightsimulator.com/msfs2024/retail/programming-apis/simconnect/api-reference/general/simconnect_setnotificationgrouppriority/)
(the page's details could not be read, only its summary);
[Wasmtime, interrupting](https://docs.wasmtime.dev/examples-interrupting-wasm.html), on counting work against timing it.

## What it costs

Main-thread time in a 60 fps frame of 16.7 ms, 1,200 frames each, node 22 on one 2.6 GHz cloud core. A phone was not measured; count
on about three times as much.

| Aboard | Median, ms | 99th percentile, ms | Units of work a tick (50,000 allowed) |
| --- | --- | --- | --- |
| Cessna autopilot | 0.005 | 0.013 | 578 |
| Flight display, without the canvas drawing it | 0.035 | 0.17 | 4,941 |
| Tower | under 0.001 | 0.045 | 1,818 |
| Approach pilot | 0.005 | 0.037 | 11,951 |
| Autopilot, display and tower | 0.039 | 0.22 | 7,409 |
| SR-71 stability system | 0.001 | 0.006 | 713 |

The Tape autopilots took 0.07 to 0.17 ms a call. The page asks for the programs' code after the first picture, so it doesn't delay
one (the SR-71 has its stability system from the first tick, so there it is asked for before).

**Work is not time.** A million units is about 0.6 ms of ordinary code, but a program written to miss the cache on every read takes about
10 ms for it. Eight such programs could take half a phone's frame without ever passing a limit. That is a nuisance the pilot can see
(the frame readout has the programs' time) and remove, not a hang. A clock that stops the slow would make flights depend on the machine.

## Room for vehicles

"All of that is userland if it can be! We are the platform": a 911, a 172, an SR22, a PC-12, a PC-24, an F-14 and a rocket, later.
A vehicle is more than a program that moves controls: it says how hard the air and the engine push. That was tried on the 172, whole:
its forces ran as a module of their own, asked for at each of the 480 integration stages a second. The flight was the same to the bit,
for 0.7 % more time, 2.5 % with the meter. So the proposal is:

- The platform keeps the world, gravity, air, ground contact, the integrator, the clock, saved state, limits and who is in control.
- A vehicle is a sheet of data (shape, masses, wheels) and a module with `mass`, `forces` and `tick`.
- A program, as here, flies, watches, draws or talks in any of them. Its names stay; a vehicle adds its own to `read` and `fly`.

This relaxes the decision in HANDOFF.md section 9 that the platform owns physics, and is not built.

## Open

- A program comes from a file. One that comes with a link, or from a list everybody sees, is hosting strangers' code: not decided.
- The page's second airplane is flown and heard, not drawn: airplanes in the scene are the renderer's. There is one, on final, and it
  costs about what the visitor's own does (0.6 ms of a frame here).
- A program's picture lies over the view. On the panel in 3D it would be a texture, which is the renderer's.
- What a program remembers stays on the device where the flight was closed. A link would have to carry the program too.
