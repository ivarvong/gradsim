# The SR-71 measured from photographs

The model, inside and out, is one real aircraft, **SR-71A 61-7976**, as it stands in the National Museum of the U.S. Air Force in
Dayton, Ohio. This page says how it was measured, how far the drawing lies from the photographs, and what no photograph shows.
Both renderers draw it: WebGPU from `web/lab/hero/aircraft/sr71/`, WebGL2 from that same geometry thinned to 30,000 triangles
(`bake/sr71-mesh.mjs`, `bake/aircraft.py`), and both paint it from one list, `web/aircraft/sr71-marks.js`.

## Why 61-7976
It is the only SR-71 for which the pictures at hand cover the whole forward panel, both side panels and both consoles from one
place in the cockpit, and the outside from the front, above and the side. The panel's own plate reads RADIO CALL 17976. It is a
museum aircraft: some equipment is missing (two warning-light covers hold inventory cards), others were changed over its life.

## The photographs
None is stored in this repository, and no pixel of any is in a texture: they were only measured.

| Used for | Photograph (Wikimedia Commons) | Author | Licence |
|---|---|---|---|
| Cockpit, 4 views | "Lockheed SR-71A Blackbird, National Museum of the United States Air Force ... forward cockpit": forward view, instrument panel detail, left side, right side | National Museum of the USAF, imagery by Lyle Jansma, Aerocapture Images, 12 March 2015 | tagged PD-USGov-Military-Air Force; treated here as measuring only |
| Nose, from above | "United States Air Force - Lockheed SR-71 Blackbird strategic reconnaissance plane" 19 and 24 | James St. John, 8 September 2024 | CC BY 2.0 |
| Nose, head-on | "Lockheed SR-71 (27455936633)" | Clemens Vasters, 3 July 2016 | CC BY 2.0 |
| Nose, head-on, low | "17 14 075 SR 71A" | Dsdugan, 27 May 2017 | CC0 1.0 |
| Side | "Lockheed SR-71A USAF" | not stated | PD-USGov; the page gives no serial, its category says 61-7976 |
| Tail and exhaust; aft side | "United States Air Force - Lockheed SR-71 Blackbird strategic reconnaissance plane" 10 and 9 | James St. John, 8 September 2024 | CC BY 2.0 |
| Behind | "Lockheed SR-71A Blackbird Rear Cold War NMUSAF 26Sep09 (14600170955)" | Valder137, 26 September 2009 | CC BY 2.0 |
| Held back, then the windows: right side, low | "U.S. Air Force Museum B (10)" | Judson McCranie, 27 July 2018 | CC BY-SA 3.0 |
| Looked at only: the inlet close up | "United States Air Force - Lockheed SR-71 Blackbird strategic reconnaissance plane" 12 | James St. John, 8 September 2024 | CC BY 2.0 |

## Method
`scripts/photogrammetry/` has every reading and every step; `SR71_PHOTOS` names the folder with the photographs.

1. **The cockpit's cameras** (`pano.py`). The four views share one viewpoint, so they differ by rotation and focal length alone.
   Solved together on matched points: median error 0.13 to 0.30 px, 95 % under 1.4 px.
2. **Scale** (`joint.py`). One viewpoint gives directions, not distances. The distances come from standard sizes: 2 in and 3 1/4 in
   instrument cases, with one symmetric panel fitted to all of them at once. The panel leans 16.4 +/- 0.7 degrees, 625 +/- 3.5 mm from the
   viewpoint; the side panels turn in by 21.7 +/- 2.3 degrees. The 2 in cases average 49.6 mm at their bezels.
3. **Readings** (`items.py`, `texts.py`, `dials.py`): 39 instruments, 47 switches, the breakers, lamps, knobs and about 370 words,
   each on its panel in millimetres; every dial's scale from a rectified picture. They become `web/aircraft/sr71-976.js`.
4. **What stands off a panel** (`solids.py`): the stick, throttles, handles, hood, wings of the shield, hoses. Its line of sight is
   measured; its depth is **inferred**, by the rule written beside each.
5. **The outside cameras** (`out.py`): five photographs, solved together with the aircraft's own symmetry, the lenses' focal
   lengths and the inlet lip's radius (74.62 cm, NASA TM X-3144) for scale. Residuals: a chi of 1.0 against readings of 1 to 4 px.
   Half-breadths hold to 2 cm; stations to 0.1 m at the cockpit and 0.3 to 0.5 m at the wing.
6. **Joining the two** (`view.py`, `inside.py`; the canopy stands open in the cockpit photographs, so only the fixed frame is seen): the windscreen's frame seen from inside and solved from outside put the viewpoint 4.88 m
   aft of the nose joint, 1.02 m above the wing plane, 5 cm either way.
7. **The whole outside** (`out2.py`): three more photographs, from behind and the left, added to the five and solved together: eight cameras,
   the corners of the tails, inlets, exhausts, elevons and tips, each day's rudder angles free. Then what lies between the corners: the
   photographs are thrown onto the model's skin and laid flat (`ortho.py`, `side4.py`, `seamz.py`) for the seams, louvres, markings and
   windows; the chine's edge is solved for breadth and height every half metre from its outline on both sides in two photographs (`edge4.py`);
   the skin's height between chine and spine comes from marks seen in two (`tri.py`, 32 points in `fit.mjs`).
8. **The stance** (`rig.js`): the frame of the photographs is not the ground's. The wheels' feet in five photographs put the ground 2.0
   degrees nose up of it, and the wing lies 1.15 nose up of it. The core flies its own reference line, parked 0.4 to 0.7 degrees nose up, its wing 1.2
   nose down. Both ask for the drawing to hang 2.4 degrees nose down, +/- 0.6 (`SR71_TILT` in `web/camera.js`; the reasoning is in
   `docs/pilot-eye.md`), turned once, in `rig.js`, for both renderers and the cockpit in each. Parked, the pilot's eye is then 2.84 m over the ground, at F.S. 290 (it
   was drawn 3.58 m up at F.S. 350).
9. **The error** (`raster.mjs`, `register.py`, `rims.py`, `parts.py`): the model is drawn through each recovered camera, and each dial or word of
   the drawing is slid over the photograph until it fits best. The slide is the error.

## How close it is
Drawn through the recovered cameras. "Held out" means a photograph that part was not measured from.

| Part | Photograph | Median | 90 % within |
|---|---|---|---|
| Dials (33 readings), held out | mostly the forward view | 0.5 px, 0.5 mm | 1.0 mm |
| Dials (30), the view they were measured in | panel detail | 1.0 px, 0.5 mm | 1.3 mm |
| Words, centre and side panels, pedestal | forward view | 0.3 to 0.6 px, 0.3 to 0.7 mm | |
| Switches, the three panels | forward view | 0.6 to 1.2 px, 0.6 to 1.3 mm | |
| Words on the consoles | side views | 2.7 px, 1.5 mm | |
| Breakers, left console | left view | 4 px, 2.5 mm | |
| Words on the inlet box | forward view (held out) | 4.4 px, 3.8 mm | |

All of this is across the line of sight. The panel's distance adds 0.6 % (3.5 mm in 625) to every size, unseen by this check.
**Before** (the cockpit drawn from the flight manual's figures and by eye), after shifting the whole panel to its best fit: a median 30 mm
off, 116 mm at worst (`before.mjs`), with 32 instruments of the 39.

Sizes that were known and not used in the fit: three 3 1/4 in cases (82.55 mm) measure 81.6 to 83.6 mm.

### Outside
The drawing's named points thrown into each photograph against the pixel read there (`errors.py`), before (webgpu-all a03b5fb) and now.

| Part | Readings | Before, median | Now, median | Now, worst |
|---|---|---|---|---|
| Rudders' corners | 7 | 175 px, 105 cm | 1.2 px, 0.8 cm | 9.4 px |
| Inlet lips | 30 | 74 px, 54 cm | 0.9 px, 0.6 cm | 3.2 px |
| Exhaust rims | 14 | 72 px, 50 cm | 1.0 px, 0.7 cm | 3.5 px |
| Spikes' tips | 6 | 87 px, 62 cm | 1.6 px, 1.1 cm | 5.2 px |
| Wing tip's outline | 3 | 36 px, 29 cm | under 0.1 px | 0.9 px |
| Where chine meets wing | 5 | 7.5 px, 4.9 cm | 1.7 px, 1.2 cm | 5.0 px |
| Inner elevons' hinge | 3 | 37 px, 35 cm | 4.7 px, 4.5 cm | 11 px |
| Chine's edge, 2.5 to 15 m | 14 | 56 cm | the model takes the measured line; its four sightings agree to 2 px, 2 cm | |
| Skin between chine and spine | 32 | 12.8 cm | 1.5 cm | 10.8 cm |

These are the photographs it was measured from, so they show the fit and not by themselves the truth. What was not used in the fit:

- **The published sizes** (flight manual): length 1 cm over, span 0.5 cm under, height 4 cm over, tread 3 cm over.
- **A ninth photograph**, low from the right, from which nothing had been taken. Its camera was found from five points, an inlet's rim and the
  outlines of the chine, crown and keel (11 unknowns against some 90 outline readings): those outlines lie within a median 0.3 to 1.2 px, about
  half a centimetre, but single points along the fuselage 1 to 12 px, up to 9 cm. It also found two faults, since mended: the side
  windows ended up to 20 cm too far forward, and the windscreen's post stood 7 cm too proud at the top. With them moved, the side
  photograph from the other side agrees too, to about 1 px (4 cm). So for the windows and the post it is no longer a held-back one.
- **The walkway's line**, drawn from one photograph and seen in two others: 3 cm.

## Where the manual and this aircraft differ
The photographs win.

- The compressor inlet temperature dial stands clear of the airspeed dial, 73 mm to its left; the manual's figure overlaps them.
- The standby attitude indicator is on top, in a square case under its own hood, the angle of attack to its left, the clock at the top right.
- The attitude and heading indicators have square cases; exhaust temperatures are three-figure counters.
- One spike and one bypass-door gauge, each with two needles, not a pair of each.
- The vertical speed indicator is an instantaneous one, +/-6,000 ft/min, zero at nine o'clock.
- Liquid nitrogen, liquid oxygen, fuel tank pressure, cabin altitude and cockpit temperature gauges are fitted.
- The caution lights are on the pedestal.
- The outside, against the sources it was drawn from before: the inlets' lips are 3.5 m further aft and the exhausts 2.2 m further forward; the spikes
  point 4.5 degrees down; the tails stand 1 m further forward; the chines run at full breadth from 9 m aft of the nose and are 1.84 m from the middle there, not
  widening to the wing; the forebody's underside is a flat V, not round; the wing's 52.6 degree sweep is that of its quarter-chord line
  (the leading edge is swept 61 degrees).
- It has no "U.S. AIR FORCE" and no star and bars, which both drawings had.

## What no photograph settles
- **Not modelled as fact:** the seat, the floor, the pedals, the wall behind the pilot and the canopy's inside. The seat drawn is a plain
  stand-in; the shell between the sills and the canopy is the outside skin, 18 mm in.
- **Depth of everything that stands off a panel** (stick, throttle grips, handles, hoses, map light): 1 to 5 cm.
- **The pilot's eye.** The camera stood lower than a pilot's eye: from there the hood hides everything lower than 9 degrees up. 160 mm
  higher is an inference; +/- 5 cm.
- **The airspeed dial's Mach window**, the TACAN's figures, two small oxygen gauges on the left console and the correction card's
  figures are too small or too blurred to read. The two gauges have no face; the others are blank or marked as made up in the code.
- **How far each dial's face lies behind its rim** is one number for all (5 mm); `SHIFT` in `sr71-faces.js` takes up the rest.
- **Not simulated,** so left as photographed: trim, nitrogen, oxygen, tank pressure, cabin altitude, course arrow, turn and slip. The red OFF flags,
  out in the museum because the power is off, are left out.
- **The RSO's canopy:** where its aft end is, 0.2 m. The RSO's cockpit: no photograph of 976.
- The makers' names on the instruments are left out on purpose.

Outside:

- **The horizon from the seat, standing on the runway.** The photographs put the post 7 cm lower than first drawn, and with it the glass beside it ends 1.20 m above the wing plane, from
  outside and from inside alike. The pilot's eye is measured at 1.185 +/- 0.025. So the horizon ahead lies on the glass's upper edge until the nose comes up; an eye 2.5 cm lower has it
  in full view.
- **The skin beside the spine** at 11, 15 and 16.3 m: two pairs of photographs disagree by 9 to 11 cm there; the drawing takes the one that
  joins its neighbours smoothly.
- **The lower half of the nacelles:** which openings it has. The seven blow-in doors there carry on the row seen above, by inference. The
  wheel wells' insides, the hinges and braces beyond the ones seen from ahead, and what is under the tail are plain stand-ins.
- **Seams across the skins:** at 2 cm to a pixel none shows. The ones drawn are light, spaced by inference, and marked so in the code.
- **The outer wing's droop** differs by up to 10 cm between the two wings in one photograph, and the nacelles' side chines are known to 5 cm in height.
- **The colours** come from museum lighting. The red is as faded as it looks there; the black's shade is from NASA's photographs in daylight.
- **Left out:** the painted tiger's head under the serial, a signed work whose artist has given no leave; small red lettering that cannot be read.
- **The core's airframe is not this one.** Its wheels stand at F.S. 920 (measured: 940) and its pilot's point at F.S. 230. The drawing hangs
  from the core's point, so nothing in the physics or in saved flights has moved.
