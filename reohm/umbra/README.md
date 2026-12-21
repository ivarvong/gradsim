# Umbra / orbital rendezvous

For the lunar scenario see [Apollo 11](APOLLO.md).

Run `./Dock.command` from reohm. Use F for fullscreen. **Space** flies a complete demonstration. **Enter** starts a solo mission. **2** starts local co-op. **1** skips to short final for practice. Enter retries after a miss or advances to the next of three starting orbits after capture. Esc pauses, Tab resets locally or leaves a LAN match, and Q quits.

## Fly together

On a trusted LAN, replace the example address with the host's LAN address.

| Seat | Command |
| --- | --- |
| Chaser | `./Dock.command --host 192.168.1.20:7373` |
| Station | `./Dock.command --join 192.168.1.20:7373` |

Both players see the chaser's forward camera. The host exchanges one input per seat per tick over TCP. Both machines run the same Wasm simulation, including time acceleration. A slow connection slows the match. There is no matchmaking, authentication or reconnection. See the [host notes](../README.md) for replay behavior.

1. Start 3.2 to 4 km behind and 600 m below the station. The lower orbit gains ground. The amber dot shows your measured position on a schematic relative track with an exaggerated vertical scale. The curve shows the nominal transfer. The bracket tracks the actual port and can leave the windscreen.
2. The computer times two finite prograde burns, coasts between them and trims the approach to 250 m. Coasting runs up to 240×, guided proximity flight up to 12×. Burns, station inputs, holds and final use real time.
3. At **250 m** and again at **30 m**, both seats must give clearance. Press Enter on each machine. On a shared keyboard use Enter and Right Shift. Solo needs only Enter. The computer waits until the craft settles before proceeding. Either player can press B during the inbound leg, inner hold or final to command a retreat to 250 m. Clearances reset. A late retreat can still hit the port.
4. The chaser takes manual control on final. Tap Space for automatic docking. Moving a flight axis takes control back. The station can trim independently from acquisition onward and has its own propellant.
5. Aim for 0.10 m/s closure. Bring vertical and side offsets and drift close to zero before contact. Pitch changes the laser aim and the nose velocity. The lower offset and drift readings are signed vertical components. Their colors use the combined vertical and lateral magnitudes. The side display shows the other components. The laser reaches 40 m and needs to hit within 6 m of port center.

| Action | Chaser or remote station | Local station |
| --- | --- | --- |
| Forward / reverse | D / A | L / J |
| Up / down | W / S | I / K |
| Cross-track positive / negative | Up / Down arrows | U / O |
| Nose up / down | Left / Right arrows on chaser | Automatic |
| Give clearance | Enter | Right Shift |

Pads use left stick for axial and vertical thrust, right stick for pitch and side thrust, left shoulder to retreat. The chaser uses the south face button for clearance and right shoulder for auto dock. Station uses right shoulder for clearance. With one pad in local co-op it controls the station.

## Model and limits

[Gravity](gravity.rs) integrates all pairs of moving point masses in 3D with fixed-schedule fourth-order Runge–Kutta steps and double precision SI units. [Flight dynamics](physics.rs) initializes a synthetic Earth, Moon, Sun, 420-tonne dry station and 1,200 kg dry chaser. The station starts in a circular 400 km orbit. Each craft has its own thrust, mass and fuel. The station's instantaneous orbital frame defines the port, 6 m aft of its center. Relative rates include rotation of that frame. [Guidance](mission.rs) uses a two-body estimate for the burn plan and measured relative state for close approach. The five-body dynamics run throughout.

First contact with the port plane is localized by bisection. Capture requires 0–0.20 m/s closure, at most 0.18 m transverse offset, 0.08 m/s transverse speed, 3° pitch and 0.6°/s pitch rate. A successful inelastic dock combines mass and linear momentum. The four remaining bodies continue to coast while instruments freeze at contact.

This is a game model. Pitch is dynamic, yaw and roll are constrained, and the station maintains ideal orbital attitude. There is no atmospheric drag, oblateness, ephemeris input, solar-panel collision geometry or flexible latch model. The sky and lighting are procedural. On macOS the Metal path generates a reusable sky, shades station hardware in the fragment shader and batches cockpit geometry. The framebuffer fallback uses an offline-generated sky cache and a simpler station. The 1920×1080 cockpit uses 30 telemetry values per tick. The QEMU Linux framebuffer samples at 1280×720 without sound. Physical Switch performance is untested. [IBM Plex Mono](https://github.com/google/fonts/tree/main/ofl/ibmplexmono) ships under its [OFL license](../src/flight/OFL.txt).

## Checks and replay

From reohm with host dependencies installed, run the following.

```sh
./build
rustc --edition 2021 --test umbra/tests.rs -o out/umbra-tests
out/umbra-tests
CARGO_HOME="$PWD/out/cargo" cargo test --release --locked
./Dock.command out/docking.replay
python3 test_crossplay.py --umbra
```

The docking test runs two Wasm instances over loopback TCP with scripted inputs. It compares every tick through capture. On a Metal Mac run `./record umbra` for the GPU capture in out/umbra-flight.mp4. Set UMBRA_PREVIEW=1 on the cargo test command to encode out/umbra.mp4 with cabin audio using ffmpeg. The separate QEMU check compares the first three sampled frames across architectures.
