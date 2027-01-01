# Continuous deployment

A push to `main` is checked, and if every check passes it goes live by itself. `.github/workflows/release.yml` is the order of
things, `scripts/cd/check.sh` the checks, `scripts/cd/release.mjs` the release, `scripts/cd/smoke.mjs` what is asked of the
site. Branches (`claude/**`) and pull requests get the same checks and never release.

**A merge to `main` is a release.** What should not be live does not go to `main`.

## A release

1. The checks below, side by side, and the site built once. That build is what is uploaded.
2. It is uploaded as a new version and deployed at 0 %, beside the live one at 100 %. No visitor gets it.
3. The smoke test asks for that version by name (`Cloudflare-Workers-Version-Overrides`): the pages are this build's, every
   hashed file (about 280) is there and its bytes are its name, a sample of the world is this build's, the Worker answers and
   says it is that version (`x-gradsim-version` on `GET /t`), a missing file is a 404. Three clean looks in a row, 15 s apart.
4. It gets 100 %, and the same is asked of what every visitor gets.
5. If either fails, or the run is cancelled or breaks, the version before it gets 100 % again, without anyone doing anything.
   The run then ends red. Exit status 2 means that the way back failed too: deploy the version it names by hand.

It stops before uploading anything when traffic is split (someone is releasing by hand), when the commit is no longer the
newest on `main` (the newest releases itself), or when the build adds or drops a Durable Object class: a version like that
can't be undone by going back, so it is released by hand (docs/deploy.md). Routes, domains and secrets are not touched.

## The checks

| Part | What it holds |
|---|---|
| world, kernel, core, pages | the baked world, format, lint, every Rust and node test |
| core-bytes, programs | `web/sim.wasm` and `web/programs/` are what their sources build. The core has been built on x86-64 Linux since December 24, 2026; a Mac builds the same code to other bytes, so commit the core that Linux builds |
| replays | flights flown in WebAssembly, replayed natively to the bit; the checkride's score |
| graphics | the real page on a software chip: graphics memory at its limits, no WebGPU error, and a cockpit by day that isn't dark |
| browser | the built site in Chrome on GitHub's Mac (`ship_smoke.py`): every page opens and draws, at a phone's size too, and the example flight display keeps its shape; all but the Cessna at a computer's |
| safari | the built site in Safari on GitHub's Mac (`scripts/cd/safari.py`), with a phone's sizes: each picture has to be lit, with the graphics never lost; they are also taken away once on purpose, and the light in another view, which the check must notice ([lost graphics](lost-graphics.md)) |

`./check.sh` is the whole gate on one computer. A step that changes there changes in `scripts/cd/check.sh`.

## What a computer in the cloud can't judge

It has no graphics chip of its own, so nothing here says how fast a frame is, how smooth a flight is, or what an iPhone does.
In their place:

- **Speed:** nothing before the release. `picture_check.py`, `budget_check.py` and the frame timings on a real Mac
  (docs/frame-slo.md) stay a gate to run by hand before a change to the renderer reaches `main`. After it, what visitors'
  frames took (`scripts/telemetry.sh burn`).
- **Memory:** the page's own count, which matches the Mac's.
- **The Cessna at a computer's size in Chrome:** GitHub's Mac is a virtual machine with 7 GB, and loses its graphics chip while
  that airplane loads. The version that was live on December 31, 2026 does the same there, and a real Mac opens both. So the
  browser opens it at a phone's size, where it is lost only now and then and gets three tries, and the software chip draws it
  at a computer's. `ship_smoke.py` on a real Mac opens all, with one try.
- **A black picture:** the software-drawn cockpit. It catches a shader or a table that is wrong everywhere, not a chip or a
  browser that drops work.

## Why GitHub Actions and not Workers Builds

As of December 31, 2026 (developers.cloudflare.com/workers/ci-cd/builds, docs.github.com/actions):

- Workers Builds ends a build after 20 minutes, on one Linux computer. The parts take
  about 40 minutes one after another, and Chrome needs a graphics chip. GitHub runs them side by side in about 12, a Mac
  included, free for a public repository.
- The token that Workers Builds makes can edit every Worker, KV namespace, R2 bucket and route of the account. The one here
  can edit one Worker.
- Size decides nothing: 277 MB in 9,162 files, the largest under 25 MiB, against 14 GB (GitHub) and 20 GB (Cloudflare) of
  disk. Unchanged files are not sent again.

## Switching it on

The owner's one step, once. Without it `main` is checked and nothing is released.

1. Cloudflare dashboard, Manage Account, Account API Tokens, Create Token: scope **Specified Workers**, `gradsim`, role
   **Editor**. Nothing else: it can't create or delete Workers, touch domains, or see other Workers.
2. GitHub, the repository's Settings, Secrets and variables, Actions: `CLOUDFLARE_API_TOKEN` is that token,
   `CLOUDFLARE_ACCOUNT_ID` the account's id.

To switch it off, delete the token in Cloudflare.
