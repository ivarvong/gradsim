# The Cessna, measured against real aircraft

Status, 23 December 2026: the outside's side view is measured and rebuilt. The cockpit is not: no photograph we may use shows a
172P's panel closely enough yet. Everything in the cockpit is as it was.

## Sources (all public domain, NASA)

| Source | What it gives |
|---|---|
| NTRS 20170001234, Figure 4 | side view of a laser scan of a real 172M (NASA Langley's 2015 crash test 3), 5 px per inch, with the airframe's frames drawn on it |
| NASA TP-1927 (NTRS 19820008195), Table I and Figure 1 | dimensions and a dimensioned three-view of Langley's own 172: tail span 3.45 m, root and tip chords 1.25 and 0.81 m, incidence -3.5 deg, wing taper 0.12 m at the leading edge |
| NTRS 20160009372, Figure 6 | the type's frame stations: 0, 16.66, 44, 65.33, 90, 108, 140, 172, 205.81, 228.68 (numbers only; the drawing is Cessna's) |
| NTRS 20170007187, Figure 8 | a photograph of the scanned 172M before its test, about 2 px per inch |

The 172M (1973 to 1976) and the 172P (1981 to 1986) are taken to share this outer shell. That is the type's history as we know it,
not something measured here. What differs and is not covered: the engine and its cowl's details, lamps, fairings, trim.

## Method

- **Scan.** Scale 4.977 px/in and station from the frames at FS 65.33, 140, 205.81 and 228.68, which fit to 0.2 in;
  the frames at 90, 108 and 172 sit 4 to 5 in off, so NASA's model put those by hand. That makes the overall length 324 in, published 323.
  Pitch 3.6 deg from the belly's slope against the drawing's.
- **Drawing.** Scale 3.817 px/in from the 8.20 m length; axes from its own water line (WL 0; its thrust line then falls at WL 3.7, the type's 4).
- **Photograph.** Focal length, position and direction solved from eleven points on the nose, wings, struts and rear body
  (5.6 px rms, the wings counted at a third because their height is in doubt). The fin was left out and predicted.

## How far off the model was, and is

Root mean square, inches. The scan and the drawing were both used to set the new shape, so their rows say how well it fits, not how well it predicts.

| Side view | Against | Before | Now |
|---|---|---|---|
| Belly, nose to tail | scan | 2.2 | 1.2 |
| Belly, nose to tail | drawing | 2.6 | 0.3 |
| Rear window and deck | scan | 2.8 | 0.4 |
| Fin leading edge and dorsal | scan | 8.2 | 1.0 |
| Fin leading edge | drawing | 6.9 | 0.2 |
| Chin | scan | 1.9 | 2.1 |
| Chin | drawing | 6.9 | 2.2 |
| Windscreen | drawing | 3.3 | 1.7 |
| Fin's top rear corner, **not used in any fit of the camera** | photograph | 10.4 (26 cm) | 1.0 (3 cm) |

What changed: the rear body is deep and its deck level instead of thinning to a point; the fin is 9 in taller and stands forward; the
rudder runs down to the belly line and carries the tail lamp; the stabilizer has its published chords and incidence; the rear side
windows are 28 in long instead of 15 and slope the other way; the chin falls away behind the spinner; the windscreen bulges; the
strut meets the wing at FS 32.4, BL 97; the baggage floor rises with the belly.

## Not settled

- **Wing height.** The model has the root's chord line at WL 36. The photograph puts the wing about 2.5 in lower, the drawing agrees with
  the model, the scan's drawn wing is lower still. Left alone: it is in the pilot's view.
- **Windscreen and nose**: no photograph shows them side on without the propeller or a cable in the way.
- **Stabilizer height**: scan and drawing differ by 3.8 in. The mean is used.
- **Door window height**: 12 in in the drawing, 15 in the model. Left alone: it is in the pilot's view.
- **Published height** (8 ft 9.5 in) is with the nose strut compressed: the fin now stands 9 ft 5 in over level wheels and 7 ft 11 in at
  5 deg nose down, so the published figure falls between. The old fin was under it at any attitude.
- **Widths** come from one small plan view: +/- 1 in.

## Unknown: nothing we may use shows it

The panel's outline, every instrument's place and face, radios, yokes, switches, engine controls, flap lever, trim wheel, seats, side
panels, pedals and headliner of a 172P; the cowl's openings and lamps from in front; wing tips; wheel fairings; the belly.
The panel in the code stays marked as estimated (`web/aircraft/c172-geometry.js`, `cockpit/panel-layout.js`).

`test/c172-measured.test.mjs` holds the side view to the points in `test/fixtures/c172-nasa.json`, and the triangles to `budgets.json`.
The phone's small model (`web/layers/aircraft.js`) still has the old tail.
