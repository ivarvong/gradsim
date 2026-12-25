# The phone's picture, and the checks that judge it

On 24 December 2026 four screenshots from an iPhone showed the live Cessna with dotted trees, stair-stepped dials, names too small to
read, and the throttle lying over three instruments. Every check had passed that build. This page says why, what checks the picture
now, where each limit comes from, and what only a real phone can say.

## Why the old checks passed it

- They judged facts about the page, never the finished picture: that the dials read what the snapshot says, that buttons are thumb
  sized, that rows of the screen have some texture. A picture can be all of that and look broken.
- `cockpit_check.py` drew one quality step. A phone steps down when frames run late, and the governor is off under automation, so the
  steps a phone actually shows were never drawn by any check.
- The capture script for phones was not part of the gate, and nothing judged what it wrote.
- The lever was tested against the six flight instruments only, so it was free to cover the navigation dials and the compass.

## What runs now

| | What it needs | What it judges |
|---|---|---|
| `test/picture-layout.test.mjs` | node | no control over any dial or the compass, at 12 phone sizes; no two controls in one place, upright, on its side and outside |
| `test/lever.test.mjs`, `test/c172-touch.test.mjs` | node | the throttle under a thumb: revolutions a millimetre on final, full and idle in one stroke |
| `test/hero-fit.test.mjs` | node | a phone's sizes, the packed arrays, the steps down |
| `picture_check.py` | Chrome and a graphics chip | five views (one drawn in flight), at every step on a phone, on its side, and at a laptop's size, by the limits below; graphics and page memory |
| `tools/picture/selftest.py` | any folder of pictures | the judge itself: a drawing made at sixteen samples a pixel must pass, and the same drawing with one fault put in must fail by that fault |
| `tools/picture/shoot.mjs` | node with Dawn (no browser) | nothing: it draws the real page's pictures for `verdict.py`, on a software GPU |

`check.sh --browser` runs all but the last. `tools/picture/verdict.py` also judges a screenshot from a real phone (`--screenshot`).

## The limits (`tools/picture/judge.py`)

| Fault | Measured as | Limit | Why there |
|---|---|---|---|
| dots | patches of the window whose strongest period under 5 pixels stands out from its neighbours | 3 patches; chance under 1 in 100,000 a patch (Fisher 1929), contrast over 3 %, repeating in two directions (the second with at least 0.35 of the first's power) | a sharp eye sees 1 % (Campbell and Robson 1968); runway stripes and rows of trunks are real and repeat one way: they are counted apart, as stripes (0.3 at most). Half-faded trees whose dots run together reach 0.45 |
| pieces | in the view drawn while the airplane flies: small dark bits with clear water or sky all round | 6 | bare trees flown past, twigs cut at half a texel: 11 on a phone, 18 or more on a laptop. Drawn by their share of the pixel: 0 and at most 4 |
| edges | how far a dial's rim wanders from a smooth curve, the middle one of the six | 0.15 pixel rms | unsmoothed steps leave 0.29, four samples a pixel 0.07; the eye lines edges up to 5 arc seconds (Westheimer 1979), about 0.15 of a phone's pixel at 32 cm |
| small words | the height of the instruments' names at reading distance (on a laptop, at 60 cm, and on a phone on its side, the flight instruments' figures: the names have the close look) | 5 arc minutes | 20/20 vision (ISO 8596); 32.2 cm from Bababekova 2011; 460 pixels an inch |
| faint words | the names' contrast against the dial's own figures; a name the yoke lies over (less than 0.1 like the artwork) is not asked | half | the resolution limit of ISO 12233 |
| blurred | how like the artwork the names are | 0.68 | CHOSEN: a sharp drawing gives 0.84, a blur of two pixels 0.54 |
| covered | share of an instrument under a control | none; 10 % for the radios' dials | 14 CFR 23.1321: plainly visible to the pilot |
| crowded | two controls, or a control and a figure, in one place; in a browser every button on the page counts, listed or not | none | the Weather button was in no list: it covered the throttle of a phone on its side |
| missing, empty, errors | dials that can't be found, a window with nothing in it, errors while drawing | none | a black picture has no dots and no stair-steps: without these it passed |

Proof that they tell good from bad: all four of the iPhone's screenshots and all 20 pictures drawn from the live build (four views at
five steps) fail; the twelve drawings of `selftest.py` come out as they should.

## What was changed

- **Sizes** (`web/lab/hero/fit.js`): one table of what a phone holds. The scene is lit at half the screen's pixels each way and put
  together at full size over 32 frames, so the still cockpit comes out at the screen's own sharpness.
- **Layout** (`web/panel.js`, `web/fly.js`): the throttle stands under the dials. The stick and rudder marker stands on the yoke's hub.
  Weather is one of the buttons at the top right; it stood in a row of its own, over the throttle of a phone on its side and under
  the notch's inset. The flap selector ends where the trim's scale begins; it hid the scale.
- **On its side** (`web/camera.js`): the panel is drawn an eighth larger, so the airspeed's figures reach 5 arc minutes (they were 4.5). In the
  pictures so far the dials' rims stand out too little there for the edges check to measure them.
- **The throttle** (`web/fly.js` leverDrag): a touch changes nothing and the power moves with the finger, 480 points for the whole range
  at first. On final at 65 kt that is 27 to 35 rpm a millimetre of thumb on the real core, so a 100 rpm correction is about 3 mm. Past the
  first stretch it quickens: full and idle are each within 40 mm, or within what the glass has left, from wherever the thumb came down.
  The old lever put the power where the thumb landed (0.27 % a point): touching its knob 10 points off centre was 70 rpm. The percentage
  stands beside the thumb while it moves.
- **Names on the dials** (`cockpit/art.js`): 0.12 of the dial's radius, larger than the real ones (0.07 to 0.10). At the real size they
  are 3 to 4 arc minutes on a phone.
- **Bare trees** (`veg/impostor.js`): a twig is thinner than a texel of the tree's picture, and cut at half of one it fell into pieces that
  hung in the air. Wood is now drawn by its share of the pixel, a different draw each frame, which the temporal filter averages into a
  crown one can see through. Leaves keep the half. Same memory; the cost in time is not measured. A faint grain is left in the crowns at the lowest step.
- **The SR-71 under a thumb** (`web/pilot.js` YOKES.sr71 `lift`): rolling at take-off power the pull is the key's (README, "Rotating with a thumb").
- **Edges at rest** (`post.js`): at half size a pixel's own sample comes every fourth to eighth frame. The history now counts the samples it
  holds and weighs a new one against them, where a fixed share left the last two or three, a row of teeth.
- **High thin cloud** (`clouds/index.js`): its streaks are read at the size a ray covers on the sheet. They came out as rows of dashes.
- **What is drawn** (counts, not times): the airplane's mesh at half a computer's detail; the outlined buildings' 71,000 rooftop boxes
  only where they can be seen (on every device: they were all drawn, every frame).
- **Steps down** (`web/gfx/governor.js` LADDER): lighter clouds, then 85 % and 72 % of the scene's size. Nothing is taken out of
  the picture at any step.
- **The count itself** (`web/gfx/gpu-ledger.js`): a texture whose JavaScript object had been collected was taken off the count while the
  graphics chip still held it. It read about 190 MB low on a phone. Now only a destroyed one comes off.
- **Page memory**: arrays are dropped or packed once the GPU has them. A reader that comes too late gets an error that says so;
  `?pt=1` keeps them for the path tracer.

## What still needs a real iPhone

- The frame rate, and whether it holds once the phone is warm. The software GPU proves pictures, never speed.
- That graphics and page memory share one limit. The 1,400 MB line assumes it; the one measurement held 1,035 MB of graphics and 300 MB
  of page memory for three minutes.
- Any phone but the one measured. An older one has less memory, and its limit isn't known.
- How the screen shows it: brightness, True Tone, motion while a hand holds it.
