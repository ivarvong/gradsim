# When the graphics stop

On 31 December 2026 the live page (07396c0) was flown on an iPhone. One flight was black but for an airport lamp, with the instruments working. In another, 13 minutes later,
the browser reported the graphics chip lost 43 seconds after the page was opened, and nothing could be drawn after it.

## What is known and what is inferred

| | |
|---|---|
| Seen | The black picture: a red-rimmed half disc and a small yellow light. Leaving out the one drawing of the light's tables gives that picture here (node, software chip): the disc is a lamp on the airport, the exposure at its night limit |
| Seen | In the usage data, `contextlost` with no message at 43 s in Safari; no error at all for the black flight |
| Read | WebKit's Queue.mm at 304ea53: a command buffer that fails makes the device lost, but not when it was refused in the background or its underlying error is 0x5 or 0x10a; it is then reported as done |
| Inferred | That this is what emptied the tables on that phone. An underlying 0x5 is, as far as we know, work discarded because the chip was reset for somebody else's fault |
| Not known | Whether either came from too little memory. Running out makes the device lost, by the same code, and never drops work silently. The page held 941 MB of our 950; a bare page held 1,035 on that phone on 24 December, without a flight's work on the chip or the copies made while loading |

## What the page does

1. **The light's tables** (transmittance, multiple scattering) are drawn again every two seconds, in turn, and with the next frame when the meter reads no light. The exposure waits meanwhile. `lab/hero/atmosphere.js`, `renderer.js meterAndAdapt`
2. **Everything else that is drawn once** is watched, not drawn again: every command buffer adds one to a number on the chip, frames to one and work done once to another, and every 30
   frames both are compared with how many were sent. If work done once is missing, or a frame beside a texture being written, the page starts again. A frame alone is not. `lab/hero/gpu.js createWitness`
3. **Starting again** is a reload with the flight in the address: paused at the same instant, and all of the phone's memory given back. The second start (on a phone the first, if the chip was lost) takes sizes one down,
   826 MB in place of 940. After two in ten minutes the page says that it stops. Lost or refused in the background: started again when it is looked at, the same size, and not counted. `again.js`, `lab/hero/fit.js SMALLER`

Cost: one tiny compute pass in each command buffer, 24 bytes, one 12-byte reading every half second, and two table drawings every two seconds. Its time on a phone has not been measured.

What it can't see: a texture upload that is lost while every command buffer beside it is done.

## What is drawn or filled only once, and what a lost one looks like

| Part | Once | Lost, it would look like |
|---|---|---|
| Light: transmittance, multiple scattering | until the haze changes; now every 2 s | a black world with lamps |
| Sky view, haze volume, reflections' sky, irradiance, sun shadows' near cascade, exposure, temporal history | every frame | nothing: the next frame has it |
| Far shadow, sky visibility of the ground | in tiles, then kept | hard or missing shade in the distance, flat hollows |
| Clouds: noise, 32 shapes, wind table | at the start | no clouds, or flat grey ones |
| Clouds: weather map and their shadow | when it scrolls, in strips | a patch without clouds, until it scrolls off |
| Ground: heights, slopes, colour, far tiers, detail | at the start | flat or black land |
| Ground photograph and its materials | tile by tile in flight | a black or stale tile until it is replaced |
| Water: field, waves, their mips | at the start; the waves' motion every frame | still, black or missing water |
| Runway: paint, pavement maps, sign letters, parking | at the start | a runway without paint or grooves |
| Trees: density, canopy, masks, impostors | at the start; the near stand as you move | no woods, black cut-outs |
| Buildings, roads, New York | at the start and as you come near | missing blocks |
| Aircraft: meshes, dials' artwork, registration, baked shade | at the start | blank dials, holes, a cabin without shade |
| Film grades, stars, the Moon's face | at the start | wrong colour, an empty night |

`test/again.test.mjs`, `test/light-heals.test.mjs`.
