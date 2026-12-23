# The SR-71 measured from photographs

The model's cockpit, nose, windscreen and forward canopy are one real aircraft, **SR-71A 61-7976**, as it stands in the National
Museum of the U.S. Air Force in Dayton, Ohio. This page says how it was measured, how far the drawing lies from the photographs,
and what no photograph shows. The rest of the airframe is still from drawings and by eye (`lines.js` marks each number).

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
7. **The error** (`raster.mjs`, `register.py`, `rims.py`, `parts.py`): the model is drawn through each recovered camera, and each dial or word of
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

## Where the manual and this aircraft differ
The photographs win.

- The compressor inlet temperature dial stands clear of the airspeed dial, 73 mm to its left; the manual's figure overlaps them.
- The standby attitude indicator is on top, in a square case under its own hood, the angle of attack to its left, the clock at the top right.
- The attitude and heading indicators have square cases; exhaust temperatures are three-figure counters.
- One spike and one bypass-door gauge, each with two needles, not a pair of each.
- The vertical speed indicator is an instantaneous one, +/-6,000 ft/min, zero at nine o'clock.
- Liquid nitrogen, liquid oxygen, fuel tank pressure, cabin altitude and cockpit temperature gauges are fitted.
- The caution lights are on the pedestal.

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
- **The RSO's canopy** ends and where the two canopies meet: 0.3 m, from the side photograph alone. The RSO's cockpit: no photograph of 976.
- The makers' names on the instruments are left out on purpose.
