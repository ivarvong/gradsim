# Apollo 11 · Columbia and Eagle

Launch **Apollo.command** on the Mac. Space flies a demonstration. Enter starts manual flight. Press 2 for both seats locally. For two screens, run the same build on two machines on a trusted LAN. Replace the example IP in both commands with the host’s address.

| Seat | Command |
|---|---|
| Columbia | `./Apollo.command --host 192.168.1.20:7373` |
| Eagle | `./Apollo.command --join 192.168.1.20:7373` |

The link uses TCP lockstep without authentication or reconnection. Slow peers slow the flight. The ARM crossplay test sets `REOHM_TRACE` to compare the same reference camera on both machines. Normal multiplayer gives each pilot their own camera.

The view looks from Columbia toward Eagle's docking drogue. The red optical sight stays fixed. Center the socket, trim both offsets, and brake early. The displayed range is nose-to-port slant distance in feet. Rate is axial closing speed in feet per second. Drift is the magnitude of transverse speed, also in feet per second. Keep the capture speed below 0.66 ft/s, drift below 0.26 ft/s and combined transverse offset below 0.59 ft. The simulation applies unrounded SI limits. Keep the total attitude error within 3° and the relative angular speed within 0.6°/s.

- D and A thrust forward and backward. W and S translate vertically. Up and Down translate sideways. Left and Right pitch the nose. R/T control yaw and Z/X control roll. On a gamepad use the D-pad horizontally for yaw and vertically for roll.
- Press Space for automatic final approach. Any Columbia flight input takes manual control. B orders a retreat. The retreat and two clearance holds use Umbra's training procedure.
- Player two controls Eagle with I/K, J/L and U/O on a shared keyboard or the standard translation keys remotely. N/M, 7/8 and 9/0 give local Eagle pitch, yaw and roll. On LAN the joining pilot uses the standard controls and starts in Eagle’s overhead view. V switches the local camera without changing control assignments. Right Shift gives local clearance. Use Enter for LAN clearance.
- Enter after capture advances to another starting separation. Esc pauses and Tab resets or leaves LAN.

## Historical scope

This is an original interpretation of the **last metres of lunar rendezvous**. The [Apollo 11 mission report](https://sma.nasa.gov/SignificantIncidents/assets/a11_missionreport.pdf#page=101) distinguishes stationkeeping and docking. NASA's [Eagle's Return](https://science.nasa.gov/resource/eagles-return/) describes the returning ascent stage and half-lit Earth. These informed the vehicle choice, scale, orbit and composition. The simulation starts from synthetic relative states. It does not reconstruct the ascent, exact ephemerides, historical burn timeline or Apollo guidance software.

The shared five-body integrator follows the Moon, Earth, Sun, Columbia and Eagle. The reference orbit is 60 nautical miles above a spherical Moon. The masses, usable maneuvering fuel, thrust, fixed approach-axis tilt, controls, optical sight, instrument panel and capture limits are game approximations. Each vehicle translates and rotates independently. Paired virtual jets share thrust between translation and torque. Their placement, principal moments of inertia and rate damping are approximations. Probe contact with the drogue plane checks tip velocity and alignment. A damped spring couples the two ports until they settle, then the craft merge inelastically. Individual latches and structural deformation are omitted.

The Metal version constructs the ascent module from analytic surfaces, shades the foil and hardware and generates lunar relief at startup. Earth follows the simulated Earth direction during final. Light, terrain and cloud patterns are procedural. The CPU fallback draws a simplified training view. Use `./arm-run --apollo` to boot that version in QEMU.

## Verify and record

From reohm on a Mac with the build dependencies installed, run the following.

```sh
./build
rustc --edition 2021 --test --cfg apollo umbra/lunar_tests.rs -o out/lunar-tests
out/lunar-tests
CARGO_HOME="$PWD/out/cargo" cargo test --locked --release --features alloc-profile
python3 test_crossplay.py --apollo
./record apollo
./record crew
```

The host test creates out/apollo.replay. Recording uses offscreen Metal and ffmpeg. It writes out/apollo-flight.mp4 at 1920×1080 and 60 fps with cabin audio. Run one recording at a time. Both games share an intermediate audio file.

The crew test connects two local TCP peers, commands both vehicles, engages Columbia’s approach guidance and compares telemetry on every tick. It writes the ordered inputs to `out/crew.replay`. The crew recording renders that flight twice at 1080p60 and combines the two views into `out/crew-flight.mp4` with Columbia audio. The local game displays one camera at a time. For two simultaneous interactive views use two LAN clients.
