# Reohm

Open **Apollo.command** for [Columbia and Eagle in lunar orbit](umbra/APOLLO.md). Space flies an automated final approach. See the [local profiler](telemetry/README.md) for CPU, memory, GPU and automatic OpenTelemetry capture.

Open **Dock.command** to fly [Umbra](umbra/README.md), the first-person orbital docking simulator. Press F for fullscreen.

## Vector

Double-click **Play.command** on the Mac, then press Enter or A. Move independently of your aim. Firing is automatic while aiming. Dash through trouble when the yellow meter fills. Survive as long as possible with three hull points. Pink diamonds chase you, gold diamonds take three hits, and purple triangles weave.

| Action | Keyboard | SDL gamepad |
| --- | --- | --- |
| Play, resume, retry | Enter | South or east face button |
| Move | WASD | Left stick |
| Aim and fire | Arrows | Right stick |
| Dash | Space | Right shoulder |
| Pause | Esc or P | Start (+) |
| Return to title | Tab | Back (-) |
| Fullscreen (Mac) | F | |
| Quit and save the replay | Q | |

Pair both Joy-Cons over Bluetooth before launch. The host requests combined Joy-Cons from SDL3. Physical controller support is unverified. The game also works with just a keyboard.

## Two-player co-op

Press **2** on the title screen or confirm on the second gamepad. P1 (cyan) uses WASD and Space, P2 (gold) uses IJKL and Right Shift. Both ships automatically aim and fire within 145 pixels. Manual aim with arrows (P1) or right stick fires twice as fast. With one gamepad in local co-op, it controls P2. Two gamepads map to separate players. A combined Joy-Con pair counts as one gamepad.

Each ship gets its own hull and dash. Both contribute to the team's score. The run ends when both hulls are gone. Local runs share a best score with solo. Tab returns to the menu.

### LAN match

Use two native hosts with the same Vector cartridge on a trusted local network. Replace the example address on both machines with the host's actual local IP. The first command waits for one peer before opening the window.

```sh
# Player one
./Play.command --host 192.168.1.20:7373
# Player two, on the other computer
./Play.command --join 192.168.1.20:7373
```

Both players use WASD, Space, arrows or their own controller. The match starts automatically. Either player can pause or retry. Tab or Q ends the session. Both hosts run the simulation locally. Protocol REOHM003 queues two ticks of inputs to absorb jitter. Each peer sends a CRC32 of Wasm linear memory every 120 ticks. Divergence ends the match. Slow links can still stall play. The TCP connection has no authentication or encryption. The CRC32 check detects accidental cartridge differences. Keep this on a private LAN. No matchmaking or public relay is included.

The native host alone owns the connection. The cartridge receives ordered controller inputs and has no socket API. LAN records to out/vector-lan.replay and leaves local best scores alone.

### Cross-platform check

After ./build, run python3 test_crossplay.py to compare Mac and QEMU ARM64 Linux frame checksums at three checkpoints with port 7373 free. For interactive testing run ./Play.command --host 127.0.0.1:7373 and ./arm-run --join-mac in separate terminals. This opt-in emulator mode loads VirtIO network drivers from the cached SwitchOS modloop and connects to the Mac. Plain ./arm-run remains offline.

## Run and rebuild

From this directory, with Rust 1.96.1, pkg-config and SDL3 installed, use

```sh
rustup target add wasm32-unknown-unknown
./build
./Play.command
./Play.command cartridges/vector.wasm out/vector.replay
./Play.command cartridges/hello.wat
```

The launcher uses existing build products. Run ./build after changing code. Normal exit replaces the last recording for the cartridge name. Scores live in out/*.best. Replay uses the stored starting best score and ignores live controls except fullscreen and quit. Use the same cartridge revision for playback.

Run ./build first, then run the frame comparison tests and play the generated demo with

```sh
CARGO_HOME="$PWD/out/cargo" cargo test --locked --release
./Play.command cartridges/vector.wasm out/demo.replay
```

## ARM64 Linux emulator

With the sibling SwitchOS project, its build dependencies, QEMU and the aarch64-unknown-linux-musl Rust target installed, run ./arm-run. This boots a separate RAM image using the same cartridges/vector.wasm. The emulator has keyboard input and a 1280x720 framebuffer. Audio, controllers and persistent scores are Mac host features here. Press Q to power down. This is a QEMU target only. It has not been ported to Nintendo hardware.

## Cartridge contract v0

Vector is written in Rust in vector/lib.rs. The host interprets Wasm with wasmi. cartridges/hello.wat is a hand-written example. Use trusted local cartridges. The loader has memory and fuel limits but is experimental.

Each game exports tick(sticks: i32, buttons: i32, best: i32) -> i64 for a fixed 60 Hz simulation. Four signed bytes from low to high carry move X, move Y, aim X and aim Y. Positive Y points down. Button bits 0 through 4 signal confirm, pause, dash, focus loss and return to title. The return packs the score in the upper 32 bits and a sound cue in the lower 32 bits (0 silent, 1 shot, 2 hit, 3 damage, 4 launch). Vector and Umbra also export tick2(p1Sticks, p1Buttons, p2Sticks, p2Buttons, best). Bit 5 requests co-op. Umbra uses bits 6 and 7 for retreat and practice. Axes range from -127 to 127. Bit 8 of the returned low word signals two active seats. Recordings start with REOHM2 and two zero bytes, then a little-endian u32 starting best score and two five-byte inputs per tick (little-endian sticks and one button byte each). The player also reads the original headerless single-input format.

Drawing imports in module r take i32 arguments. Vector and the WAT example draw to a 640x360 surface. Umbra and Apollo request the separate 1920x1080 cockpit renderer through the fpv_v3 export and r.cockpit import. Colors use 0xRRGGBB with bit 24 for glowing lines.

- line(x, y, endX, endY, color)
- rect(x, y, width, height, color)
- text(x, y, scale, color, pointer, byteCount) reads up to 96 ASCII bytes from exported memory.
