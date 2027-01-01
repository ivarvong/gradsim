# When the graphics stop

On 31 December 2026 the live page failed on an iPhone, before and after a first fix. The world is black but for the airport's lamps, the instruments work, and within seconds the
browser reports the graphics lost. **No iPhone has shown the page below to be cured yet.** Until one does, "fixed" here means: in Safari on a Mac.

## Seen, read, inferred

| | |
|---|---|
| Seen on the phone | Usage data of 07396c0 and 4bfdc684: the graphics lost without a message, 18.5 s and 4.6 s after opening, and 43 s; where the first picture's time is known, 1 to 1.5 s after it. Other flights on iPhones went on for minutes. One black flight reported nothing at all |
| Seen in Safari 27.2 on GitHub's Mac (a virtual machine with Apple graphics) | The same page at a phone's sizes: lost or black in 2 of 3 views, drew in the third. At a computer's sizes it died at the first picture nearly every time. The system's log says that the graphics chip was restarted then ("GPURestartSignaled"), and WebKit's graphics process ended itself |
| Seen there, by leaving things out | Not the airplane, the shadows, the trees, the motion blur, the scene's size or the number of workers. Not memory: with 2.3 GB more taken, the phone's sizes lived. Without **the clouds' map** the page lived; with a computer's clouds' map at a phone's other sizes it died, 2 of 2 |
| Seen there, mended | The map works each cloud out once. The same map to the bit, in 17 to 40 times less work (Dawn on a software chip). The computer's sizes then lived 4 of 4, and so did the phone's sizes with the computer's map, 2 of 2 |
| Counted there, one start after another (an hour of five Macs) | Before: the computer's sizes lost the graphics 9 of 9 times, each time in the clouds' map. With the map mended: 9 of 140, each time in the first frame; a phone's sizes 0 of 49, and once more on a Mac slowed down by measuring. Nearly all of it was one job: the airplane, the land and the airport drawn for the first time, 2 to 2.8 s in one go, at a phone's sizes too. With every pipeline of that frame in a job of its own, 1 s at most: **0 of 43**, and 0 of 15 at a phone's sizes |
| Seen in Safari's own stack | The page stood still for 2 to 3.6 s right after the first frame: the browser holds it until the chip has taken on all of a picture that is to be shown |
| Read | WebKit's Queue.mm at 304ea53: a command buffer that fails makes the device lost, but not when it was refused in the background or its underlying error is 0x5 or 0x10a; it is then reported as done. 0x5 is, as far as we know, work thrown away because the chip was restarted for somebody else's fault |
| Inferred | That the iPhone fails for the same reason: the map was made with the first picture, and the system there also cuts off work that holds the chip too long. And that a restart which threw away the light's tables gives the black world: leaving those tables empty draws the phone's picture, lamps and all |
| Not known | Whether a phone's memory limit plays a part as well. The Mac can't show it |

An earlier version of this page gave the emptied tables as the cause. That was an inference, and the fix built on it did not hold on the phone.

## What the page does

1. **Short jobs.** Nothing handed to the chip may hold it for long. The clouds' map goes over in bands, each with a table of the clouds it needs (`lab/hero/clouds/weather.js`), and before the first frame there are never more than two of them in hand (`clouds/index.js prepare`); the cloud noise goes in slabs (`noise.js`). The
   very first frame, and the first with a new part in it, is not shown: each pipeline draws in a job of its own, sent when the one before is done (`renderer.js sendOneByOne`, `gpu.js passByPipeline`). The next three
   go over in pieces, and each waits until the chip has caught up (`gpu.js createFlight`, `renderer.js behindHand`).
2. **One part at a time on a phone.** Behind the first picture (sky, land, airport, aircraft) come the cabin's shade, the clouds, the buildings and roads, the water and ground, and the trees, each once the one before has been drawn. `renderer.js finish`
3. **The light's tables** (transmittance, multiple scattering) are drawn again every two seconds, in turn, and with the next frame when the meter reads no light. If it reads none for three seconds the page starts again. `lab/hero/atmosphere.js`, `renderer.js meterAndAdapt`
4. **Everything else that is drawn once** is watched, not drawn again: every command buffer adds one to a number on the chip, frames to one and work done once to another, and every 30
   frames both are compared with how many were sent. If work done once is missing, or a frame beside a texture being written, or the browser says that memory ran out, the page starts again. `lab/hero/gpu.js createWitness`
5. **Starting again** lets go of the graphics, waits 1.2 s, and reloads with the flight in the address: paused at the same instant. Each start asks for less than the one that failed: without the part that was coming in, else a size
   down (826 MB in place of 940), else the first picture's parts alone. A computer gets one more try as it was. After three in ten minutes the page says that it stops. Lost or refused in the background: started again when it is
   looked at, the same as before, and not counted. `again.js`, `lab/hero/fit.js`
6. **The report says what was going on** (error rows `contextlost`, `gpudropped`, `gpuerror`), for instance `unknown; at=clouds start=2 size=phone mb=912/930 frames=34 lux=1200 jobs=3/1200ms longest=812ms`: what was coming in
   (`start` before the first picture, `flight` after all of it), which start, the sizes, graphics memory then and at its peak (our own count), pictures drawn, the light the meter read, jobs in hand and how long the first has waited, and the longest so far. Every
   30 seconds the `renderer` column says whether the meter finds the world `lit` or `dark`.

What it can't see: a texture upload that is lost while every command buffer beside it is done.

## The check

`scripts/cd/safari.py` opens the built page in Safari on GitHub's Mac with a phone's sizes and number of pixels, and judges the picture itself. It holds a release. It can't show a phone's memory limit, when a phone cuts a job off, or speed.
The simulated iPhone in Xcode (iOS 26.5) offers web pages no graphics, so it can't be used.

## What is drawn or filled only once, and what a lost one looks like

| Part | Once | Lost, it would look like |
|---|---|---|
| Light: transmittance, multiple scattering | until the haze changes; now every 2 s | a black world with lamps |
| Sky view, haze volume, reflections' sky, irradiance, sun shadows' near cascade, exposure, temporal history | every frame | nothing: the next frame has it |
| Far shadow, sky visibility of the ground | in tiles, then kept | hard or missing shade in the distance, flat hollows |
| Clouds: noise, 32 shapes, wind table | at the start | no clouds, or flat grey ones |
| Clouds: weather map and their shadow | at the start, in bands; then when it scrolls, in strips, and every 30 s of flight in air with thermals | a patch without clouds, until it scrolls off |
| Ground: heights, slopes, colour, far tiers, detail | at the start | flat or black land |
| Ground photograph and its materials | tile by tile in flight | a black or stale tile until it is replaced |
| Water: field, waves, their mips | at the start; the waves' motion every frame | still, black or missing water |
| Runway: paint, pavement maps, sign letters, parking | at the start | a runway without paint or grooves |
| Trees: density, canopy, masks, impostors | at the start; the near stand as you move | no woods, black cut-outs |
| Buildings, roads, New York | at the start and as you come near | missing blocks |
| Aircraft: meshes, dials' artwork, registration, baked shade | at the start | blank dials, holes, a cabin without shade |
| Film grades, stars, the Moon's face | at the start | wrong colour, an empty night |

`test/again.test.mjs`, `test/light-heals.test.mjs`, `test/cloud-map.test.mjs`, `test/load-budget.test.mjs` (no more than a frame at one go), `test/pass-by-pipeline.test.mjs`, and the page in Safari: `scripts/cd/safari.py`.
