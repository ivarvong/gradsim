# Does the view from the seat pass for a photograph?

On 30 December 2026 the owner looked at the Cessna on Westchester's runway and said it was not photorealistic at all. Every check had passed: they ask whether dials read, trees dissolve or towers stand
where they should. None asked the plain question. These do, in two ways.

## Judges who are told nothing

`tools/realism/blind.py sheet` cuts real photographs and our pictures to the same size and angular scale, sends ours through a camera's JPEG, shuffles them and hides the key. A person, or a fresh model that has
not seen this project, says for each crop how sure they are that it is a photograph, and what gives it away. `blind.py score` compares the answers with the key: "told apart" is the chance that a photograph is
ranked over one of ours (0.5: no better than a coin; 1.0: every time). The photographs in the sheet show how often a judge is wrong.

A model's judgement guides the work. It never stands in for the owner's eye.

## Measures

`tools/realism/measure.py` measures eleven parts of a picture (clouds, the far band, what is seen through the glass, trim, panel, yoke, glareshield, asphalt, paint, grass, the whole) and `judge.py` holds them against the same measures of
photographs. A mark is 100 at the middle photograph, 50 at the limit. The limit is the worst photograph with half a standard deviation of room, as in `tools/city`. Every fault and its side is in `FAULTS`.

What the measures can't do, found on the day they were made:

- They pass our clouds in the owner's view, which every judge called out. Clouds are the judges' to decide.
- Held-out photographs failed the limits for asphalt (2 of 4), so asphalt only advises.
- They miss lost grain on trim and yokes (none of 19 planted cases), though they find flat colour there (9 of 9).

## The photographs

60, from Wikimedia Commons and NASA: cockpits, interiors, skies with cumulus, runways. 18 were drawn by lot to be held out, and set no limit. Most are share-alike, so **none is in this repository**; the index with
authors and licences stays beside them. Photographs of a flight simulator, by night or with heavy filters were refused. Their field of view is judged by eye, so angular sizes are good to about a quarter.

## Frozen on 30 December 2026, before anything was changed

| | Result |
|---|---|
| Held-out photographs, 50 regions without asphalt | 46 pass |
| Photographs judged by limits that never saw them, 121 regions without asphalt | 105 pass |
| Faults planted in photographs | 122 of 142 found; the misses are lost grain on trim and yokes, and one cloud |
| Three judges, 118 crops of photographs and 98 of ours | told apart 1.00 in every region; no photograph taken for ours, none of ours for a photograph |

## Run it

```
GPU_NODE=<dir with webgpu and @napi-rs/canvas> node --js-float16array tools/realism/shoot.mjs --out out/realism --views seat,post,right,climb      # and again with noon,cruise
python3 tools/realism/judge.py ours --ours out/realism -v
python3 tools/realism/judge.py photos --photos <set> --holdout
python3 tools/realism/selftest.py --photos <set>
python3 tools/realism/blind.py sheet --photos <set> --ours out/realism --regions clouds --out sheet.jpg
```

Any change to `measure.py`, `judge.py`, `limits.json`, `boxes.json` or `views.mjs` after that day is listed here with its reason:

- none
