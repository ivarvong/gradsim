# Programs

A program flies, watches, draws or talks, in the simulator, from outside it. An autopilot, an instrument and a control
tower are all programs. The heading hold among the examples is one ([programs/autopilot.rs](../programs/autopilot.rs)): it has
no access that yours doesn't.

A program is one WebAssembly file that exports one function:

```
step() -> i32      called with the world as it is now; answers how many ticks to wait until the next call (120 a second)
```

Everything else is an import, and **the imports are the permissions**. A file that imports `fly.pitch` can move the elevator
and nothing else; one that imports no `fly.*` can move nothing, ever. The page reads that list before any of it runs.

| import from | gives you | how |
| --- | --- | --- |
| `read` | the aircraft, the wind, the clock | `read.altitude_msl() -> f64` |
| `pilot` | where the pilot's own hands and levers are | `pilot.roll() -> f64` |
| `fly` | the controls, once the pilot has engaged you | `fly.pitch(f64)` |
| `panel` | the Cessna's switches and radios, once engaged | `panel.nav1_active(f64)` |
| `traffic`, `runway` | every aircraft and every runway end | `traffic.lat(row) -> f64` |
| `radio` | the one frequency everybody shares, as text | `say`, `hear` |
| `draw` | a picture of your own | `frame`, `line`, `text`, ... |
| `knob` | knobs and switches for the pilot, by names you choose | `knob.altitude(value, least, most, step) -> f64` |
| `publish`, `bus` | numbers for the other programs aboard, by names you choose | `publish.my_bug(f64)`, `bus.my_bug() -> f64` |
| `sim` | a word to your pilot; letting go | `note`, `release` |

Every name, with its unit: [programs-names.md](programs-names.md), or `node programs/run.mjs --names`. Angles are radians,
everything else SI.

## A first program, in Rust

An altitude hold. This is the whole file, [programs/hold.rs](../programs/hold.rs):

```rust
mod gradsim;
use gradsim::*;

/// The height to hold, once engaged. Metres above the sea.
#[derive(Default)]
struct Hold(Option<f64>);

program!(Hold, step);

fn step(hold: Hold) -> (Hold, i32) {
    if read::engaged() == 0.0 {
        return (Hold(None), 4);
    }
    let wanted = hold.0.unwrap_or_else(|| read::altitude_msl());
    let wanted = knob!("altitude", wanted / FT, 0.0, 12_000.0, 100.0) * FT;
    // Climb at a tenth of the error each second, at most 2.5 m/s; hold the nose that gives it; keep the wings level.
    let climb = ((wanted - read::altitude_msl()) * 0.1).clamp(-2.5, 2.5);
    let nose = 0.03 + (climb - read::vertical_speed()) * 0.04;
    fly::pitch((nose - read::pitch()) * 4.0 - read::pitch_rate());
    fly::roll(-read::roll() * 1.5);
    (Hold(Some(wanted)), 4)
}
```

Build it and fly it, from the repository:

```bash
mkdir my && cp programs/hold.rs my/
programs/build.sh my/hold.rs                     # my/hold.wasm, about 640 bytes
node programs/run.mjs my/hold.wasm --start air --engage --knob hold.altitude=5 --seconds 120 --show altitude_msl,pitch
```

`build.sh` puts `gradsim.rs`, the kit, beside your file; it needs `rustc` 1.96.1 with the `wasm32-unknown-unknown` target and
no crates. `program!(State, step)` keeps your state between calls: write `fn step(state) -> (state, ticks)`. `run.mjs` flies
the real simulator over the real ground without a browser, prints the flight, what was said and what it cost, and then
flies the recording again without your program to check that it is the same flight. `--help` lists what else it does.

To fly it in the simulator: Programs, Load a program, then its switch. It stays aboard, on that device, until you remove it. Call the
file `autopilot.wasm` and it takes the place of the Cessna's own autopilot, which is the airplane's and no program (the Systems sheet), Q key and all. From the browser's console: `await sim.programs.load(bytes, "hold")`.

## In AssemblyScript

Copy [programs/gradsim.ts](../programs/gradsim.ts) beside this climb needle and build it with
`npx asc dial.ts --optimize --runtime incremental --use abort= -o dial.wasm`:

```ts
import { read, draw } from "./gradsim";

// A climb needle: up is no climb, the right is up 2000 ft/min.
export function step(): i32 {
  const climb = read.vertical_speed() * 196.85;
  draw.frame(200, 200);
  draw.color(0x18222c); draw.circle(100, 100, 96);
  draw.color(0xffffff);
  draw.text("FT/MIN", 100, 60, 14, 0);
  draw.number(climb, 0, 1, 100, 140, 24, 0);
  draw.shift(100, 100); draw.turn(Math.max(-2, Math.min(2, climb / 1000)) * 0.785);
  draw.line(0, 0, 0, -80, 4);
  return 4;
}
```

## By hand, or from anything else

Nothing here needs a kit. This is a wing leveller:

```wat
(module
  (import "read" "roll" (func $bank (result f64)))
  (import "fly" "roll" (func $ailerons (param f64)))
  (func (export "step") (result i32)
    (call $ailerons (f64.mul (call $bank) (f64.const -1.5)))
    (i32.const 4)))
```

Text goes in as a pointer and a length in your exported memory, UTF-8 (`radio.say(at, length)`). It comes out through a buffer
of yours: `radio.hear(at, room)` answers the bytes written, 0 when there is nothing new. Languages that need WASI, threads
or imports of their own won't load: the message says which import it was.

## When it is called, and what it sees

- `step` runs between two ticks. It reads the state at tick T, and what it commands flies from tick T, on that tick.
- What it says on the radio or publishes at T, others see from T + 1. So the order programs were loaded in changes nothing.
- The first call comes at once, and one comes at once when the pilot engages you. Otherwise you are called when you asked:
  1 to 1200 ticks later. An autopilot wants 4 (30 a second), an instrument 4 to 8, a tower 60.
- Memory and globals live as long as the flight. A new flight starts you afresh. A flight that is closed and opened again on the
  same device carries on with everything you remembered; opened from its link anywhere else, it starts you afresh.
- There is no clock, no randomness and no network: the same flight with the same programs flies the same way, to the bit.
- `engaged` is 0 while the pilot flies. `fly.*` and `panel.*` do nothing then, so you may compute all the time.

## Who has the controls

The pilot, unless they hand them over, and always before you.

- Only the pilot engages a program. It then holds the controls it moves with `fly.*`, each from its first move.
- Two programs can't hold one control. Engaging the second makes the first let go of everything it holds.
- The pilot takes over by moving a control you hold: the stick, pedals or brakes by a quarter of their travel, the trim by a
  tenth, a lever or a switch at all. You then let go of everything, on that tick.
- If you import `pilot.roll`, you are saying that you listen to the stick yourself, and moving it doesn't disengage you. The
  heading hold does that: the stick turns the heading it holds.
- A lever or a switch you move is really moved: it stays there when you let go. The stick, pedals, brakes and trim go back to
  where the pilot has them.
- `sim.release()` lets go. Say why with `sim.note(...)`.

## Two programs, or two aircraft

Programs aboard the same aircraft pass numbers: `publish.my_target(v)` in one, `bus.my_target()` in the other, NaN while
nobody publishes it. If two publish the same name the engaged one counts, or else the one loaded last. The page shows `heading_bug`
and `pitch_bug` (radians, true) on its own instruments, whoever publishes them.

Everybody else talks: a line of text on one frequency, at most 240 bytes, as on a real one. There is no other way from the
ground to an aircraft, and no way at all to fly somebody else's. A tower ([programs/tower.rs](../programs/tower.rs)) sees where
everybody is, says "N172GS, Westchester Tower, runway 16, cleared to land", and an aircraft's program
([programs/approach.rs](../programs/approach.rs)) or its pilot does it or doesn't. Address a line by starting it with the call sign.

A program that is loaded on the ground has no aircraft: of `read` it has only the clock and the wind
(`time`, `tick`, `utc`, `wind_from`, `wind_speed`), and it has no `pilot`, `fly` or `panel`.

To have somebody to talk to: Programs, Add an airplane. Another Cessna joins, three miles out on the runway's final, flown by
`approach.rs`, and lands when it is cleared. You'll see it in `traffic` and hear it; it isn't drawn in the view yet.

## Drawing

`draw.frame(width, height)` starts a new picture in units of your own, x right and y down; what you draw after it replaces the
last one when the call ends. Colours are `0xRRGGBB`. `push`, `shift`, `turn`, `clip` and `pop` work like a canvas. Not calling
`frame` leaves the last picture up. The page shows it in its own shape, at most 300 pixels wide
(40 % of a narrow window) and 60 % of the window high. `--picture out.svg` in the runner saves it. [programs/pfd.rs](../programs/pfd.rs) is a
whole flight display.

`knob.altitude(value, least, most, step)` is a knob in your part of the page: pass the value you have, use the one it answers,
which is yours after the pilot's turns, and keep it. From 0 to 1 by 1 is a switch.

## Limits

| | |
| --- | --- |
| work | 50,000 units for each tick, saved up to 1,000,000; about a unit an instruction, 40 for a call to an import |
| starting up | 2,000,000 units |
| memory | 16 MB; the file 1 MB |
| a picture | 4,000 shapes |
| text | 240 bytes a line; 4 lines said in one call, 60 in a minute |
| names of your own | 24 knobs, 64 published values |
| programs | 8 aboard an aircraft |
| not allowed | threads, SIMD, exceptions, imported memory, more than one memory |

The unit counts are the same on every machine, so a program that fits here fits on a phone. The cost of the flight display
is about 5,000 a tick; the autopilot's is about 600.

## When it goes wrong

A program that runs out of work, crashes, runs out of stack, gives a control NaN or goes past a limit is stopped. Nothing from
that call counts, the pilot has the controls on that same tick, and the page says what happened and why. The flight goes on.
[programs/bad.rs](../programs/bad.rs) does all of it on purpose. A file that asks for a name that doesn't exist, or a shape that
isn't the one here, is refused when you load it, with the nearest names.

## Replays and links

A flight records what was flown, not who flew it: the controls after your program had them, and every panel switch it set. So a
flight replays to the same bits anywhere, without the program. While a flight is replayed, the programs aboard watch it, draw and
talk, and move nothing. A flight opened from a link carries on with your program only if it is aboard there.

## Changing this interface

Names are only ever added. One that must change gets a new name and the old one keeps its meaning. The list is one file,
`web/programs/names.js`; `node programs/sdk.mjs` writes both kits and the table of names from it, and a test fails when they differ.
