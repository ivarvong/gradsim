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
| `tools/picture/shoot.mjs` | node with Dawn (no browser) | nothing: it draws the real page's pictures for `verdict.py`, on a software GPU, with the pilot's head moving and the pause's own frame, as Chrome draws them |

`check.sh --browser` runs all but the last. `tools/picture/verdict.py` also judges a screenshot from a real phone (`--screenshot`).

## The limits (`tools/picture/judge.py`)

| Fault | Measured as | Limit | Why there |
|---|---|---|---|
| dots | patches of the window whose strongest period under 5 pixels stands out from its neighbours | 3 patches; chance under 1 in 100,000 a patch (Fisher 1929), contrast over 3 %, repeating in two directions (the second with at least 0.35 of the first's power) | a sharp eye sees 1 % (Campbell and Robson 1968); runway stripes and rows of trunks are real and repeat one way: they are counted apart, as stripes (0.3 at most). Half-faded trees whose dots run together reach 0.45 |
| pieces | in the view drawn while the airplane flies: small dark bits with clear water or sky all round | 6 | bare trees flown past, twigs cut at half a texel: 11 on a phone, 18 or more on a laptop. Drawn by their share of the pixel: 0 and at most 4 |
| crowns | in the same view, drawn with and without its trees: the share of the water's blue light that the bare trees on the bank hide, over a crown's height | 48 to 90 % | a row one or two trees deep hides 49 % in a photograph from the air (Central Park's reservoir, January 2014). Measured branch areas, 0.5 to 1.8 of the ground under the crown (Deak Sjöman 2015), make 48 to 90 % of our stand. The live trees hid 27 %, those cut by share alone 43 %: a veil. Now 69 % on a phone (72 at the lowest step) and 61 % on a laptop |
| comb | in the same view, within 40 points of the compass and of the screen's edges: windows where lines or squares one drawn pixel wide stand 3 times above everything else as fine | 3 windows | what a turn brings into view started from one blocky frame: 25 windows. None in twelve pictures at rest. Elsewhere such stripes can be real (a runway's threshold bars) |
| edges | how far a dial's rim wanders from a smooth curve, the middle one of the six | 0.15 pixel rms | unsmoothed steps leave 0.29, four samples a pixel 0.07; the eye lines edges up to 5 arc seconds (Westheimer 1979), about 0.15 of a phone's pixel at 32 cm |
| small words | the height of the instruments' names at reading distance (on a laptop, at 60 cm, and on a phone on its side, the flight instruments' figures: the names have the close look) | 5 arc minutes | 20/20 vision (ISO 8596); 32.2 cm from Bababekova 2011; 460 pixels an inch |
| faint words | the names' contrast against the dial's own figures; a name the yoke lies over (less than 0.1 like the artwork) is not asked | half | the resolution limit of ISO 12233 |
| blurred | how like the artwork the names are | 0.68 | CHOSEN: a sharp drawing gives 0.84, a blur of two pixels 0.54 |
| covered | share of an instrument under a control | none; 10 % for the radios' dials | 14 CFR 23.1321: plainly visible to the pilot |
| crowded | two controls, or a control and a figure, in one place; in a browser every button on the page counts, listed or not | none | the Weather button was in no list: it covered the throttle of a phone on its side |
| missing, empty, errors | dials that can't be found, a window with nothing in it, errors while drawing | none | a black picture has no dots and no stair-steps: without these it passed |

In the view drawn in flight the pilot's head has moved the panel, so each picture carries where its dials stand (`views.mjs` facts).

Proof that they tell good from bad: all four of the iPhone's screenshots and all 20 pictures drawn from the live build (four views at
five steps) fail; the seventeen drawings of `selftest.py` come out as they should.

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
  hung in the air. Wood is now drawn by its share of the pixel, a different draw each frame, which the temporal filter averages. Leaves keep the half.
  Since the photoreal work leaves are cut half way between the half and their share (a hard cut made a lone tree a blob of scraps), a tree that has shed is drawn by its share
  whole, held leaves too, and its picture is read half a level coarser: a haze of twigs.
- **The woods' colour** (`terrain.js` WOOD_WGSL): the aerial photograph gives the ground under the trees, the far canopy (`veg/canopy.js`) and each tree's own tone
  (`veg/shaders.js` cull, kept in the half of the root's offset that was spare: no memory) one colour, so nothing shows where one hands over to the next.
- **How much wood a bare tree has** (`veg/atlas.js` BARE, TWIG): our stems came to 0.05 to 0.3 of the ground under the crown, real ones to 0.5
  to 1.8, and the twigs painted under the leaves went with the leaves. Each spray now has its bare twigs in the free channel of the normals'
  atlas, 15 % of the card, which brings the trees to 0.36 to 1.55. They are grey brown, lit as the round things they are, under the open sky a
  leafless crown lets in. Same memory. Counted at 440 x 796 in the treeline view, the trees'
  pictures take 539 thousand texture reads a frame, from 449 (all we counted there, clouds included: 6.2 million, up 1 %), and twice the
  pixels of tree are lit. Up close each leafless bit of a spray costs one read more. The time on a phone is not measured.
- **What a turn brings into view** (`post.js`): the history of the world outside counts its frames, and what the compass or the screen's edge
  hid a moment ago starts at none and is read softly at first. A new frame used to weigh a twentieth from the start, over one blocky frame
  mixed with the compass's own rim: a checkerboard at the edge, and lines beside the compass.
- **The SR-71 under a thumb** (`web/pilot.js` YOKES.sr71 `lift`): rolling at take-off power the pull is the key's (README, "Rotating with a thumb").
- **Edges at rest** (`post.js`): at half size a pixel's own sample comes every fourth to eighth frame. The history now counts the samples it
  holds and weighs a new one against them, where a fixed share left the last two or three, a row of teeth.
- **Edges in a turn** (`post.js`): the pilot's head moves the dials by about a pixel a frame, and at any speed over a twentieth of a pixel the
  counting above gave way to the fixed share: rims wandered 0.15 to 0.30 pixel in flight, on the Mac and here. The panel now counts up to half
  a round of the jitter (16 samples at half size, 31 at the lowest step) while it moves by less than 2 to 4 pixels a frame: 0.11 to 0.13 in the same view. Where the attitude's card slides under its pointer and ring it counts
  four: with all of them the card's lines left a ghost there.
- **A pause in a turn** (`web/feel.js`): a pause took the pilot's head back to rest in the one frame it draws, about 20 pixels. A laptop
  smeared the whole picture by that and kept it on screen; a phone showed raw edges. The head and the chase camera now stay where they are.
- **The grain of bare wood** (`impostor.js` wood()): its noise shifts from frame to frame, and at some speeds it moved with the trees, so the
  average kept it as dots. It is turned and mirrored from frame to frame at every size now, not only the smaller two.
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
