# Airplane mode against a professional flight sim

Audited 30 November 2026, against the bar the owner set: X-Plane / MSFS-grade *feel and instrumentation* for the Cessna 172P and the SR-71A, on the deterministic kernel that already flies them. gradsim.com stays a general-purpose physics sim. This note is only Airplane mode.

> **Status, 12 December 2026: partly out of date.** This audit is kept as it was written; the ranked gaps below
> describe the code of 30 November. Since then, checked against the code and the gate's validation table
> (gradsim.com/validation, `web/validation/validation.json`, core build a21aadbe):
>
> - **Gap 1, the take-off:** the sea-level short-field rows now pass: ground roll 825 ft against 892, over 50 ft
>   1,519 against 1,628. At 5,000 ft and 30 °C both are still declared misses (1,339 against 1,620; 2,429 against
>   3,160): the engine defect in "Physics rows still open" item 1.
> - **Gap 2, silence:** closed. `web/sound.js` synthesises the engine, wind, ground roll, touchdown, flaps, buffet,
>   stall horn and crash on WebAudio, started on the first gesture and off the fingerprint.
> - **Gap 3, the spin:** it spins. Pro-spin controls give a developed spin (mean alpha above 25 deg, a PASS row) and
>   PARE recovers within a turn. The turn rate is 176 deg/s since the stalled airframe was fitted to NASA CR-3097
>   (item 4 below). The power-on stall still rolls past 30 deg (a declared miss, 112 deg).
> - **Gamepad:** closed. `web/gamepad.js` reads axes, hats and buttons through per-device bindings changed in the
>   menu (README, "Flying it in the page").
> - **The compass, rate gyro and settable directional gyro** (first changes, item 3) and the **tower camera** (item 5,
>   `web/camera.js`) are in.
> - Stall speeds and the flaps-up figures in "What already clears the bar" are now: flaps up 50.6 KCAS against 51,
>   flaps 30 47.6 against 46 (both from the 1981 Information Manual p. ii, NTSB docket item 40175286, no longer
>   recalled), Vy climb 676 ft/min against 700, flaps-up take-off roll 926 ft against 890.
>
> The rest has not been re-audited.

The bar is what a pilot notices in the first circuit, not a feature checklist. A number already in the validation table (`core/tests/c172_validation.rs`, `core/tests/performance.rs`, README "The Cessna 172P") is cited from there. Gaps are ranked by how much they change that impression. Later items are real and are not the reason the airplane does not yet feel like a sim.

## What already clears the bar

Saying this first, because a gap list that ignores it will send the next change at the wrong layer.

- The C172P is a blade-element airframe with flaps, ground effect, weight and balance against TCDS 3A12, and separate propeller terms: torque, P-factor, slipstream, swirl, gyroscopic precession. Stability derivatives are measured outputs (`core/tests/aero.rs`), not typed-in coefficients.
- The O-320 is a derived engine: manifold pressure, mixture, rpm, carburettor heat, magnetos, starter, two tanks and a selector. Power lapse is checked against Gagg and Farrar, not fitted to a chart.
- The 1976 atmosphere, a Kollsman altimeter, a wind profile, 1-cos gusts and Dryden turbulence are in the kernel. Pitot and static blockages, VSI lag and vacuum-gyro rundown are too (`core/src/c172/systems.rs`), and the tests assert the handbook symptoms.
- Stall *speeds* at 2,400 lb are close to the recalled POH: flaps up 50.7 KCAS against 51, flaps 30 43.9 KCAS against 46. Vy climb is 717 ft/min against a recalled 700. A flaps-up take-off roll is 841 ft against a recalled 890.
- The page already has a six-pack with the POH arcs, a chase camera, cockpit head-look, phone gyro look, trim, pause, bit-exact replay, photometric runway lights and a time of day from DE440.

The SR-71A is a separate, already serious model (inlets, unstart, KEAS, fuel CG). Its cockpit is a set of faces. The gaps below are mostly the C172, which is the airplane a pilot judges "flight sim" by. Where the SR-71 shares a host gap (no audio, no gamepad, no tower), it is called out.

## Ranked gaps

### 1. The take-off is the wrong airplane

Short-field ground roll, flaps 10, 2,400 lb, sea level, 15 °C: **618 ft against the PHAK figure 11-24 value of 892 ft (−31%)**. Over 50 ft: 1,079 ft against 1,628. At 5,000 ft and 30 °C the roll is 870 ft against 1,620, and the hot-and-high ratio is 1.41 against 1.82. All five rows are declared misses.

This is the departure the pilot flies every time. The airplane accelerates like it has more thrust than a 160 hp 172, rotates early, and is airborne before the runway picture says it should be. The flaps-up roll (841 vs 890 ft, inside 20%) hides it; the short-field procedure does not.

The force budget is already written down (README, known defect 1). Static thrust per torque agrees with NACA Report 640. The model's thrust coefficient *rises* from advance ratio 0 to 0.2 and sits 25–38% above that report at 0.4–0.6, because the static blade is stalled and unstalls as it moves. A slipstream-drag trial that lengthened the roll 7% cut the sea-level climb from about 700 ft/min to 600, so it was not kept. Climb at Vy is 717 ft/min against 700 and must not be spent to buy the roll.

**Impact.** Highest. It is the first thing the airplane does, and it is wrong by a third.
**Fix.** Not a multiplier on C_T(J) that keeps thrust over torque. Scaling the blade-element load onto Report 640's figure 8 that way put C_T on the report and left the roll at 621 ft against 618: the engine sped up and the thrust returned. It also moved the glide and the carburettor-heat drop off their rows, so it was not kept. A drag of about 750 N would make the distance, and the same drag in the air removes the climb, which is already inside 15% of 700 ft/min. 75% cruise is now asserted (123.8 KTAS against a recalled 122). The short-field roll stays a declared miss until the missing force is one that exists on the runway and is gone in the climb.

### 2. Silence

There is no audio path. `web/` never opens an `AudioContext`. The stall warning is a word on the status line. The engine, the wind and the horn are how a 172 tells you what it is doing when you are not staring at the tach: power against rpm on a fixed-pitch prop, airspeed in the wind, the reed before the break.

**Impact.** As high as the take-off for "is this a sim", and it applies to both airplanes. A correct force model with no sound still feels like a viewer.
**Fix.** Presentation only, off the fingerprint: an engine note driven by rpm and manifold pressure, wind by indicated airspeed, a stall horn driven by the kernel's `stall_warning`. Start on a gesture (iOS will not start audio otherwise). No per-frame allocation.

### 3. The stall does not break, and the airplane does not spin

Speeds are in the right place. Behaviour is not.

- Flaps up, power off, forward c.g.: the nose does not drop. The wing mushes near 15° angle of attack.
- Flaps 30: the horn comes 12 kt early (12.3 against 5–10), the nose does not drop, and the height lost in the recovery is 63 ft against a recalled "up to 230".
- A skidded stall does not drop the inside wing. A power-on stall with the stick held and the ball centred rolls about 95°.
- Held pro-spin controls from a utility-category stall give a spiral: mean alpha about 13°, a turn in about 13 s, speed rising. The model does not spin. README says so in one sentence, and the cause is named: the tail keeps full dynamic pressure after the wing stalls, so it cannot be held past the break. The missing physics is the stalled wing's wake on the tail, the fuselage at high alpha, and rotary derivatives (NASA CR-3097).

**Impact.** The second thing a CFI does, after the take-off. A mush that will not drop a wing is the difference between "flies" and "teaches stalls".
**Fix.** Not a constant. A wake that cuts tail dynamic pressure past the stall, then a check that the nose drops and that pro-spin controls reach a high-alpha autorotation. Until that data is in the model, the spiral stays a declared miss rather than a faked spin.

### 4. Nothing flies it but the keyboard and a thumb

Keyboard: arrows ramp toward partial throw (pitch 0.45, roll 0.8), W/S throttle, A/D rudder, `[` `]` trim. Touch: full elevator is a 70 px drag, so an ordinary pull strikes the tail (HANDOFF item 14; the throw was left as the owner's call). The Gamepad API is consulted once, for a telemetry flag (`web/telemetry.js`), and never for axes.

A yoke, a HOTAS or a gamepad does nothing. There is no deadzone, no per-axis curve on the keyboard, no hat-switch trim, and no picture of the bindings except a paragraph in the menu.

**Impact.** High for anyone who owns a stick, and the keyboard's partial throw plus the touch scale are why the airplane is either numb or violent.
**Fix.** One input mapping, pure and tested: keyboard with a curve, Gamepad API axes and buttons (stick, throttle, rudder, hat trim, buttons for flaps, brakes, view), the same trim the rocker already writes. Bindings drawn on screen, not a second HUD.

### 5. The six-pack draws the truth, not the instruments

The faces are the right instruments and the kernel already lies to them in the ways the PHAK describes for a blocked pitot, a blocked static port and a dead vacuum pump. Three things a scan still does not do:

- **No magnetic compass.** Northerly turning error and the acceleration error are not modelled (README, "Not modelled"). The heading card is slaved to magnetic heading. It does not drift, and the pilot cannot set it. A directional gyro you set, and that precesses, is the instrument; a compass card that cannot be wrong is a heading readout.
- **The turn coordinator is not a gyro.** `turnRate` is the instantaneous heading rate. No lag, no electric rotor, no failure. The ball is the specific force, and that part is right.
- **The attitude indicator is perfect until the pump fails.** No pendulous-erection error, no pitch-up in a coordinated turn. After a vacuum failure it drifts at a chosen rate. That shows the failure and not the instrument.

In the 3D cockpit the six-pack is a texture on a flat surface, and the landscape layout hides the 2D panel behind it. Oil, EGT and the ammeter are a status string. A 172P has a tachometer rather than a manifold-pressure gauge; manifold pressure in the status line is the right place for it. Oil pressure and the ammeter are not.

**Impact.** High once the airplane is off the runway and the pilot looks down. Partial-panel is already in the kernel and almost invisible as a procedure. The compass and the gyro dynamics are what make the panel feel mechanical.
**Fix.** Keep the kernel's pitot-static and vacuum behaviour (it is the one that replays). Add, as instrument state stepped on simulation ticks: a magnetic compass with the PHAK turning and acceleration errors and its own lag; a rate gyro for the turn coordinator with a time constant; a directional gyro the pilot sets, with a small drift, separate from the vacuum-failure drift already in the kernel. Draw the compass. Do not invent a second airspeed model in JavaScript.

### 6. Two outside views, and neither is a tower

`camera.js` has cockpit (head-look, limited to about what a strapped-in pilot can see), chase (orbits the aircraft), and eye (the cockpit with no airframe). There is no tower or spot camera fixed to the field, which is the view that shows whether a landing was on the centreline. The chase orbit is the external camera; it is not a separate "orbit" mode and it yaws with the aircraft's heading rather than staying put in the world.

**Impact.** Medium. The landing picture from the cockpit is already there; the picture of the landing is not.
**Fix.** A tower camera placed off the runway, looking at the aircraft, cycled with the others. Head-look in the cockpit stays.

### 7. Top speed is 6% high. Cruise at 75% is now asserted.

Maximum level speed, sea level, full throttle: **130 KTAS against a recalled 123**. Declared miss, tolerance 5%.

Cruise at 75% power (120 bhp) and 8,000 ft settles at 123.8 KTAS and 2,700 rpm, asserted within 3% of a recalled 122 KTAS. The POH cruise table was not obtained, so the row is marked recalled, the same way the stall speeds are.

**Impact.** Medium. Seven knots of extra top speed is real. The 75% cruise number itself is close.
**Fix.** Do not fit a drag number to the recalled 123 kt. The glide is already calibrated there, and gap 1's trial showed a C_T shape correction does not buy the top speed without the rpm (and the glide) moving.

### 8. No radio navigation

No VOR, localizer, glideslope or GPS course. The visual aids are ahead of this: PAPI, markings and lights are built from the ACs and checked. A VFR circuit at HPN does not need a CDI. An instrument approach does, and it is a large piece of work (station database, needle dynamics, GPS course) that will not make the pattern feel different.

**Impact.** Medium for an IFR claim, low for the first circuit. Ranked under the instruments that are already on the panel.
**Not in the first changes.**

### 9. Weather is a scenario file

Wind, gusts, Dryden turbulence and carburettor icing are modelled and deterministic. The page offers a few presets. The clouds are fair-weather cumulus with no ceiling, visibility or precipitation, and they are not driven by the wind the kernel is using. No airframe icing, no rain. A gusty preset feels like turbulence; it does not look like weather.

**Impact.** Medium, and mostly a picture problem. The turbulence model itself is not the gap.
**Not in the first changes.** Wiring the existing scenario wind to a visible ceiling is the smallest later step.

### 10. Failures are a language, not a procedure

The kernel schedules engine, either flap, pitot, pitot-and-drain, static, alternator and vacuum. One menu preset fires the engine at 400 ft. There is no way, from the airplane, to fail a gyro or block the pitot and fly the consequence without writing a scenario. The behaviour is tested. The pilot cannot reach it.

**Impact.** Medium for training, low for a first flight. The instrument work (gap 5) should leave the kernel failures visible on the new compass and gyros; a failure menu can follow.

### 11. Pause and replay are real; time compression of the flight is not

Space pauses. P replays the sealed log, and the replay matches on the other target. The URL rate moves the sky clock. The airplane always integrates at 1×. There is no 2× flight rate and no slew. A pattern does not need it. A climb to 8,000 ft does.

**Impact.** Low for feel, real for use. Leave it until the airplane at 1× is right.

### 12. The world is ahead of the cockpit geometry

NAIP, FAA pavement and markings, photometric lights, DE440 sun and moon, shadows: this is the part that already looks considered. What still reads as a technical demonstration, from HANDOFF: the panel is flat, the airframe is code-built, the ground close to the eye smears, the mid-field is dark. Fixing those is a rendering programme. It is not why the take-off feels short or the cockpit is silent.

**Impact.** High on a screenshot, lower on "does it fly" once sound, the roll and the panel dynamics are in. Not the first flight-model or instrument change.

### 13. Setup is a menu

Two aircraft, the baked places, runway or final, time by the hour, the scenario presets. No airport search, no runway picker beyond the place's default, no weight-and-balance form (loading is a scenario line the menu does not edit). Enough for HPN and Beale. Not a flight-planning screen.

**Impact.** Low until the flight itself feels right. The menu already reaches aircraft, place and start.

### Smaller rows, so they are not forgotten

| Item | State | Feel |
|---|---|---|
| Flaps-10 stall, indicated | 40.7 KIAS against a recalled 35; KCAS is 49.4 against 48 | Likely the recalled indicated figure or the calibration table. Low. |
| Stopped propeller glides worse than a windmilling one | 9.5 against 9.8 : 1, declared miss | Subtle, and the stopped blade is modelled too dirty. |
| Carburettor heat at run-up | Passes by about 1 rpm | Does not feel like "up to 15%" of power. |
| Roll mode | **24 December 2026: with the roll inertia NASA measured (docs/c172-pilot-physics.md) 0.067 s at 54.2 m/s against 0.092, 0.090 against 0.124 and 0.117 against 0.168; still a miss, about 28 %.** Before: time to half amplitude 0.049 s at 54.2 m/s against 0.092 s flight-estimated (0.066 against 0.124 at 40.7 m/s, 0.085 against 0.168 at 31.6 m/s): NASA TM-80163 table IX, `core/tests/linear.rs`. Declared miss, tolerance 25%. The report does not name its airplane; the geometry is the 172's | The roll starts and stops about twice as crisply as the flight data. Not tuned: the strips' roll damping is the place to look, and the report's roll inertia is only 8% above the model's. |
| Short-period damping | **Closed: all six conditions pass (24 December 2026, 6 to 13 % long).** Before: time to half amplitude 24 to 35% longer than TM-80163 table VI at the five conditions that trim, four of them outside 25% (periods 5 to 11% short). Declared miss, tolerance 25% | Slightly less pitch damping than flight. Low. |
| Spiral at low speed | **Closed 24 December 2026: all three roots pass, 26 s to double at CL 1.0.** Before: unstable at CL 1.0 as in flight but twice as fast (23 s to double against 44 to 58); neutral at CL 0.6 where flight is stable (81 to 255 s to half); matches at CL 0.35 | Low: a slow mode the pilot corrects without noticing. |
| Trim: idle glide near the stall | `trim glide` at 31.6 m/s indicated and 1,025 kg does not converge (residual 1e-3 m/s2, 4e-3 rad/s2); the same glide at the reference loading and 33 m/s does | Not traced for the glide; the level-flight bands nearby are a step in the tailplane's lift at zero angle (known defect 5). The session starts untrimmed and the manifest says so. |
| Touch stick | 70 px to full elevator | Owner's call; the input curve in gap 4 is the place to revisit it. |
| SR-71 misses | Unstart lateral response, hot-day fuel flow, approach alpha, transonic acceleration | Real, and not what a 172 circuit teaches. Leave the SR-71 laws alone while the 172's roll is being fixed. |

## What the first changes should be

In this order, each its own change, each small enough to replay:

1. **This note.**
2. **Assert 75% cruise** (done with this note's update). Leave the short-field roll a declared miss: the force that would fix it is not one the climb can afford, and a C_T(J) scale that keeps thrust over torque does not move the roll. Do not touch the SR-71.
3. **Compass, rate gyro, settable directional gyro**, stepped on simulation ticks, drawn on the panel the kernel's pitot-static instruments already feed.
4. **Gamepad and keyboard as one mapping**, with curves, hat trim, and the bindings on screen.
5. **A tower camera, and engine, wind and stall-horn audio.**

Navigation, a weather picture, a failure menu, time compression and the rendering debt stay behind those. They are gaps. They are not the ones a pilot hits first.

## Physics rows still open after the `physics-correctness` branch (2026-12-06)

What a pilot would notice first, in order. Each names the evidence in hand and what would settle it.

1. **Climb above about 8,000 ft is weak: 90 ft/min at 12,000 ft against the handbook's 145** (C172P POH fig. 5-7, in
   NTSB docket item 40478291, `docs/sources/`). The propeller is no longer the cause (its pitch datum is fitted to
   the handbook's cruise table and the rpm at Vy is right). The engine is: at full throttle the model makes 115.7 bhp
   at 8,000 ft where the handbook's cruise table has 77 % (123 bhp) at 2,650 rpm, and about 6 % less than its 64 % at
   12,000 ft. The hot-and-high take-off rows (1,376 ft against 1,620) are the same defect. Lycoming's altitude
   performance chart for the O-320-D would say which term (friction, charge temperature) is off.
2. **The roll mode is about twice as fast as flight** (24 December 2026: a quarter faster since the measured inertia) (NASA TM-80163 table IX, `tests/linear.rs`: time to half 0.049 s
   against 0.092 s at 54.2 m/s). Suspects: Ixx (948 slug ft2, from JSBSim; TM-80163 and NASA CR-168912 both give 1,029
   from the manufacturer), the strip model's Clp (TM-80163 table X: -0.47 to -0.41). TM-80163's table X also replaces
   the JSBSim references in `tests/aero.rs`, which still stand at 25-40 %.
3. **Closed: both pass since 24 December 2026.** Short-period damping is 24-35 % low and the spiral is wrong at CL 0.6 and 1.0 (same source): Cmq, tail downwash
   lag, Iyy; Clbeta against Cnr.
4. **Done on 23 December 2026** (`core/tests/model_b.rs`; 176 deg/s now). It read: the spin turns at 64 deg/s and the
   row's 170 deg/s reference is from low-wing aircraft (NASA TP-2644, TP-2427). NASA CR-3097 is rotary-balance data for a 172-like high-wing model: with pro-spin rudder its yawing moment crosses
   zero at omega b / 2V of 0.4 to 0.6 for alpha 30-50 deg (130-190 deg/s at 40 m/s) where the model settles at 0.15.
   The readings are in the lab notebook; the reference should be replaced with them and the post-stall estimates with
   that data before the row is judged.
5. **Two narrow bands of speed will not trim: 29.9-30.05 and 30.95-31.1 m/s in level flight at the reference
   loading** (scanned every 0.05 m/s from 29.5 to 32.5; everything else there trims in 5 to 7 iterations). The cause
   is a step in the tailplane's lift, not the solver. `Section::coefficients` (`aero.rs`) blends the attached and the
   separated (Viterna) coefficients by the stall gate. The tailplane's gate (sharpness 40, stall 0.25 rad) is 9e-5 at
   zero angle, and Viterna's lift has a `cos^2 / sin` term that is singular there, guarded by `sa > 1e-3`. So as a
   tailplane strip's angle from zero lift crosses +/- 1e-3 rad its lift coefficient steps by about 0.01 (estimated from
   the moment): at 31 m/s the trim sits where one pair of strips crosses (angle -1.001e-3 rad), and between two points
   one unit in the last place apart the pitching moment goes from -158.0 to -135.3 N m and the pitch acceleration
   from 1.9e-3 to 1.43e-2 rad/s^2. The band at 30 m/s was not traced; the other pair of tailplane strips passing through zero is the likely cause.
   Newton walks to the step, halves its way to the edge and stays there. A line search cannot fix it (the residual
   rises across the step in the direction the root is); the remedy is in the force model (bound that term, or drop
   the separated branch where the gate is noise) and changes the flight, so it waits for a physics change.
6. **The stalled propeller is fitted two ways that disagree by 8 %.** NACA TR 640's Clark Y propeller wants the
   stalled blade's drag near the full loss of leading-edge suction; the 172's static rpm (TCDS 2300-2420) wants 0.6
   of it. Static thrust is 526 lbf against Chen's 465. McCauley's own data for the 1C160/DTM would settle it.
7. **Stall rows**: horn 12 kt early with flaps 30, a skidded stall does not drop the inside wing, a power-on stall
   rolls 59 deg, flaps-10 indicated stall 41.7 against 35 kt (the airspeed calibration below 40 KIAS is extrapolated).
8. **A 9 kt headwind shortens the roll 19 %, the chart note says 10 %.** The note is a flat allowance; physics gives
   about 20 %. Left as a declared miss against the note.
9. **SR-71 below Mach 0.6** has no data of its own; nothing was done.
10. Tyre pressures (C172 28/34 psi, SR-71 415/250 psi) are from memory; the tyre model itself is NACA TN 4110.
