# Where the pilot's eye is

How a pilot's eye gets from a seat to a pixel, what was wrong with that, how a height becomes a seat and an eye, and what is known
and what is estimated. Code: `web/camera.js`, `web/aircraft/pilot-eye.js`, `web/aircraft/c172-geometry.js`. Coordinates are Cessna's: FS inches aft of
the firewall, WL inches up, BL inches right.

## The chain, and what was wrong with it

The core flies a rigid body and reports one point of it that it calls the "eye", with the body's attitude. The page hangs the drawn airframe on
that point, adds the seat, turns the head about the neck, and projects. The view, the lights, the shadows and the hands all start there.

| Fault | Size | Where it came from |
|---|---|---|
| SR-71 drawn too far forward on its physics, pilot and all, in both renderers | **3.57 m** | The core's point is at FS 230, 3 m ahead of the pilot. The page took it for the pilot's own place. |
| SR-71's drawn wheels over the runway at rest | 0.15 m, more with the nose up | the same |
| Cessna drawn too low, tyres inside the runway, in both renderers | **7.9 cm** (nose wheel 10.8) | The legs were drawn unloaded. The aircraft's weight presses them that far. |
| Cessna drawn too far forward on its physics | **4.4 cm** | The core's wheels had been moved to FS 58.2 and -6.8; the drawing had not been told. |

Each is one constant now (`CORE_EYE`, `SR71_EYE_BODY`, `SR71_HERO_EYE`), stated by station, and read back from the flying cores by test. The seat, the head's
turn, the lean, the projections and their off-centre axis were right.

**What the Cessna's change does.** In the air nothing in the cockpit view moves: the seat and the airframe go together. On the ground
the eye is 8 cm higher over the runway (1.64 m in place of 1.56) and the tyres stand on it.

## Checked a second way

`test/support/sightline.mjs` works out where a point belongs on the screen by azimuth and elevation (the tangent-plane formulas of map
projection), from numbers typed in from the drawing and from the core's latitude, longitude, height, heading, pitch and bank. It shares no code with
the page. What it is compared with is what the renderer hands the graphics card.

| Check | Where | Worst disagreement |
|---|---|---|
| Nine airframe points, six head turns, three windows and zooms, two pilots, WebGL | `test/eye-page-c172.test.mjs` | 0.17 px of 1440 |
| The runway's threshold, banked 21 right to 28 left, WebGL | same | 0.02 px |
| SR-71: airframe and threshold, WebGL | `test/eye-page-sr71.test.mjs` | 0.06 px |
| Cessna: 48 airframe points and the threshold, WebGPU on a software GPU | `scripts/webgpu-node/eye.mjs` | 0.04 px of 640 |
| SR-71: threshold, WebGPU on a software GPU | same | 0.06 px |
| The core's point fixed in the airframe at three fuel loads (Cessna), two (SR-71) | `test/eye-chain.test.mjs` | 0.01 in |
| The Cessna's legs: spring forces add up to its weight | same | 1 % |

The checks have teeth: a seat 1 cm out, on the wrong side or upside down, a bank of the wrong sign, and the old SR-71 all fail them. They prove the
arithmetic from the stated numbers to the screen. They do not prove the numbers themselves; the rest of this page is about those.

## From a height to an eye

The body is ANSUR II (US Army, 2012, public release), 4,082 men, fitted on standing height.

| cm | Average man, 175.6 | A 193 cm pilot | Spread at one height (1 s.d.) |
|---|---|---|---|
| Hard seat to eye, sitting erect | 80.4 | 86.8 | **2.2** |
| Leg, buttock to sole | 113.0 | 124.7 | 3.2 |
| Reach, wall to thumb | 81.2 | 88.8 | 3.2 |

**Up.** Only the difference from the average man is used: 6.4 cm along a back leaning 10 degrees (estimated, +/- 5) is **6.3 cm up**. Slump, cushion and clothes
then cancel to first order: the same allowances sit in both pilots.

**Fore and aft.** Two ways to say how far a taller pilot runs the seat back. Car drivers who chose their own seat: 0.433 cm for each cm of height (Manary and others,
SAE 983163), 7.5 cm here. The average pilot's knee angle kept at this cabin's pedals: 0.57, 9.9 cm. They disagree by 2.4 cm; the mean, 0.50, is used:
**8.7 cm of seat, 9.8 cm at the eye**, +/- 5 cm between people of one height (Reed and others 2002). The type's certificate has the front occupant's
arm at FS 34 to 46; a 193 cm pilot's comes to 40.4. The rails allow it.

| | FS | WL | Eye from today's |
|---|---|---|---|
| Today's design eye, the average man | 46.0 | 26.0 | |
| A 193 cm pilot | **49.9 +/- 2.0** | **28.5 +/- 0.85** | 6.3 cm up, 9.8 cm back |

**In the cabin.** Head room falls from 5.8 to 3.3 in under the headliner (WL 36.3). The door window's top edge is at WL 27.1, 1.4 in under the eye: looking level
to the side, that pilot sees the door's frame, and ducks to see out. The arms are 7.7 cm longer, so the yoke is 1 cm further off than for the average
man: no difference at neutral; at the forward stop both are at the end of their reach, +/- 1 in.

**The measurement worth taking.** Seat to eye. Sit upright on a hard flat chair against a wall, head level, and measure from the seat to the outer
corner of the eye. The menu takes it ("Seat to eye") and it removes most of the 2.2 cm; how a person slumps in the aircraft, about 1.5 cm, stays.

## Is today's average eye right?

Yes, within its error. Built up from the seat without using WL 26: the measured cushion (docs/c172-photogrammetry.md) puts the hips' plane at WL -3.9 +/- 0.8,
the crash-test dummy in the same photograph at -5.5 +/- 0.8. Add 80.4 cm of sitting eye height and take off 4 +/- 1.5 cm of slump and lean: **WL 25.4 +/- 1.2**. Today's is 26. FAA's
human factors guide allows up to 6.5 cm for relaxed sitting, which would put it lower, not higher.

An eye at WL 31 to 33, which the notes on the older panel needed, is ruled out: that head would touch or pass the headliner. So the older angles
over the panel came from a lower panel or another aircraft.

## The line over the nose

Degrees below the aircraft's level, straight ahead. The panel's top edge was at WL 16.5; measured on real 172s it is at WL 21.9 +/- 0.6 and is drawn there
now (docs/c172-photogrammetry.md).

| | Old panel, WL 16.5 | Measured panel, WL 21.9 |
|---|---|---|
| Average man | 11.3, over the cowl | **9.4, over the panel: the cowl is hidden** |
| A 193 cm pilot | 12.5, over the cowl | **12.5, the cowl just showing** |
| Eye 2.2 cm higher or lower at 193 cm | 13.1 / 11.9 | 13.1 / 11.4, hidden again |
| Eye 5 cm further back or forward at 193 cm | 12.2 / 12.8 | 12.1 / 12.8 |
| The panel's own +/- 0.6 in | | +/- 1.1 |

So whether a 193 cm pilot sees the cowl is close to even: the edge and the cowl's crown line up within 0.1 degree. The seat's own adjustment (3 cm) decides it either way.

## Not settled

- **How the Cessna stands.** The model rests 0.9 degrees nose down. A real one rests nose up: the handbooks level it by letting air out of the nose tyre or
  strut. A 172N's 11 3/4 in of propeller clearance needs 3.9 degrees with this airframe's thrust line, its published height 2.7 or more, the wheels of a parked 172P in a photograph 2 +/- 2.5. So about **3
  degrees nose up, +/- 1. On the runway our pilot sees about 4 degrees more of the ground over the nose than a real one**. It is the nose leg's length in the physics
  (core/src/c172/airframe.rs), which changes the take-off run, so it is not changed here.
- **The SR-71's seat.** No source we may use gives the seat's travel or the design eye. That each crew member raises the seat to one design eye is an assumption, so the
  height setting leaves the SR-71 alone. The WebGPU model's eye is at FS 350, 3.58 m over the ground; the older WebGL model's is at FS 351, 2.8 m. They
  can't both be right.
- **Legs' stroke is not drawn.** In flight the Cessna's wheels hang 8 to 11 cm lower than drawn; a light SR-71 stands up to 10 cm above the runway on its drawn wheels.
- **The seat's 0.50.** Measured on cars, not on a 172. A photograph from the side of a pilot of known height in a 172 would settle it.
- **The eyes 9 cm ahead of the neck's pivot** (`NECK`) is chosen, not measured. It moves only a turned head.
- **Women and civilians.** The survey is of soldiers and the line is the men's; the women's was not worked out.

## Sources

ANSUR II: Gordon and others, NATICK/TR-15/007, 2014, public data. Manary, Flannagan, Reed, Schneider: SAE 983163, 1998. Reed, Manary, Flannagan, Schneider: Human Factors 44(2), 2002.
FAA Human Factors Design Standard, chapter 14. Cessna 172N and 172P pilot's operating handbooks (three-view notes; weighing and levelling). FAA type certificate data
sheet 3A12. NASA NTRS 20160005895, Figure 25.
