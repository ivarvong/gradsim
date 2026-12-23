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

## The SR-71's eye

Everything below is in the WebGPU model's frame (web/lab/hero/aircraft/sr71/lines.js): metres aft of the nose joint, and h above the wing plane.

**Where the eye is.** Measured in a photograph of a helmeted pilot under the closed canopy (supplied by the user, source unknown; measured only, not kept here). The camera was
solved from the corners of the canopy's windows, which fit this model within 1 to 3 pixels. The eye then follows twice over: from where the helmet stands between the windows, and
from what its visor mirrors, the windscreen's V, which gives the visor's own centre and radius. No published seat travel or design eye was found.

| | Station | h |
|---|---|---|
| From the helmet's place (visor 23.5 to 27.5 cm wide, assumed) | 4.74 to 4.88 | 1.17 to 1.19 |
| From the visor's mirror image | 4.82 to 4.84 | 1.17 to 1.18 |
| **Now** | **4.80 +/- 0.06** | **1.185 +/- 0.025** |
| Before | 4.88 | 1.18 |

The helmet's crown is 5 to 8 cm under the canopy, so the eye can't be more than about 2.5 cm higher. **The height was right.** What made the view wrong was drawn round it:

| | Before | Now | From |
|---|---|---|---|
| The canopy's lining over the windscreen | hung 45 mm under the skin; the view ahead ended 2.4 degrees under the axis | 20 mm; it ends 1 degree over, on the post and glass as measured since (`docs/sr71-photogrammetry.md`) | The museum's forward view of 61-7976: glass beside the post still shows 17 degrees up, from 0.18 m under the skin |
| Glass starts, from the centre line | 34 to 36 mm | 24 mm, 28 as seen from inside | The same view, the post's edges at three heights, +/- 3 mm |
| The airframe against the core's attitude | 0 | 2.4 degrees nose down (`SR71_TILT`, applied in `rig.js` to both renderers), +/- 0.6 | The wing's 1.2 degrees on this frame's axis and 1.2 on the core's reference line; and the parked wheels |
| Ground under the main and nose wheels, h | -2.57, -2.57 | -2.18, -1.78 | The parked jet, +/- 4 cm. With the tilt all wheels stand on the runway within 10 cm |
| The eye over the ground | 3.6 m | **2.9 m** | Follows. The older WebGL model's 2.8 m was about right |

**On final.** The flight manual gives about 10 degrees angle of attack at 175 knots. On a 3 degree path the aim point is then 10 degrees under the aircraft's axis. The hood over the
standby horizon hides what is lower than **10.9 degrees** (8.5 in the drawing's axes and the tilt), so the aim point is 0.9 degrees over it. Close: an eye 2.5 cm higher sees 2.8 degrees
lower, one 2.5 cm lower loses as much, 6 cm fore or aft is 1 degree, and the tilt adds its 0.6. The hood's length, 130 mm by inference, doesn't matter: its top slopes away from the eye. This simulator
flies 11.7 degrees at 175 knots, a miss the validation page already lists, so in it the aim point is 0.8 degrees behind the hood at that speed.

**Where the head rests.** The seat is nearer the panel and the panel hangs lower, so the WebGPU view rests 16.6 degrees down (chosen; it was 9.7). That keeps the panel in view down to the
three digital readouts, as before. The WebGL cockpit hangs and rests the same way.

**One eye.** The picture is drawn from one point midway between the eyes, and from there the windscreen's centre post, 5.6 cm wide and 0.65 m away, hides 2.4 degrees to each side of straight ahead: on a
straight final, the runway. Two eyes 63 mm apart each see just past it. So a real pilot sees the runway there and the picture does not show it until the head turns or the jet crabs. The eye
was not moved to make up for it.

## Not settled

- **How the Cessna stands.** The model rests 0.9 degrees nose down. A real one rests nose up: the handbooks level it by letting air out of the nose tyre or
  strut. A 172N's 11 3/4 in of propeller clearance needs 3.9 degrees with this airframe's thrust line, its published height 2.7 or more, the wheels of a parked 172P in a photograph 2 +/- 2.5. So about **3
  degrees nose up, +/- 1. On the runway our pilot sees about 4 degrees more of the ground over the nose than a real one**. It is the nose leg's length in the physics
  (core/src/c172/airframe.rs), which changes the take-off run, so it is not changed here.
- **The SR-71's seat.** No source gives the seat's travel, so the height setting leaves the SR-71 alone: each crew member is taken to raise the seat to the same eye.
- **The SR-71's line over the hood** on final is good to about 3 degrees, nearly all of it the eye's height.
- **Legs' stroke is not drawn.** In flight the Cessna's wheels hang 8 to 11 cm lower than drawn; a light SR-71 stands up to 10 cm above the runway on its drawn wheels.
- **The seat's 0.50.** Measured on cars, not on a 172. A photograph from the side of a pilot of known height in a 172 would settle it.
- **The eyes 9 cm ahead of the neck's pivot** (`NECK`) is chosen, not measured. It moves only a turned head.
- **Women and civilians.** The survey is of soldiers and the line is the men's; the women's was not worked out.

## Sources

ANSUR II: Gordon and others, NATICK/TR-15/007, 2014, public data. Manary, Flannagan, Reed, Schneider: SAE 983163, 1998. Reed, Manary, Flannagan, Schneider: Human Factors 44(2), 2002.
FAA Human Factors Design Standard, chapter 14. Cessna 172N and 172P pilot's operating handbooks (three-view notes; weighing and levelling). FAA type certificate data
sheet 3A12. NASA NTRS 20160005895, Figure 25.
