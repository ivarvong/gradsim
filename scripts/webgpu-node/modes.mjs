// The launcher's three cards and orbit, drawn in node on a software GPU (host.mjs): modes.mjs <outdir>
//   GPU_NODE=<dir with webgpu and @napi-rs/canvas> node scripts/webgpu-node/modes.mjs out
import { mkdirSync, readFileSync } from "node:fs";
import * as page from "../../test/support/page.mjs";
import { installGpu, readTexture, writePng } from "./host.mjs";

const out = process.argv[2] ?? "shots", errors = [];
mkdirSync(out, { recursive: true });
page.install(960, 600, false); installGpu();
const { simpleDevice } = await import("../../web/gfx/simple-gpu.js"), device = await simpleDevice();
device.addEventListener("uncapturederror", (e) => { errors.push(e.error.message); console.error(e.error.message); });
const canvas = (w, h) => Object.assign(document.createElement("canvas"), { clientWidth: w, clientHeight: h });
const keep = async (name, c) => { await device.queue.onSubmittedWorkDone(); writePng(`${out}/${name}.png`, await readTexture(device, c.getContext("webgpu").getCurrentTexture())); console.log(name); };

const { drawCards } = await import("../../web/launcher.js"), cards = [["fly", 0.15], ["watch", 0], ["coast", 0]].map(([name, light], mode) => ({ name, mode, light, canvas: canvas(336, 168) }));
await drawCards(cards); page.frames(3);
for (const c of cards) await keep("card-" + c.name, c.canvas);

const { orbitScene, orbitView } = await import("../../web/orbit-page.js"), { loadOrbit, circularSpeed } = await import("../../web/orbit-host.js");
const orbit = await loadOrbit(readFileSync(new URL("../../web/sim.wasm", import.meta.url))), scene = canvas(960, 600), draw = await orbitScene(scene), trail = [];
let state = orbit.spawn(400000, circularSpeed(400000) * 1.08, 0, 600);
for (let k = 0; k < 60; k++) { trail.push(state.pos.slice()); state = orbit.step(60, 0, 0); }
draw(orbitView({ az: 0.5, el: 0.4 }, 960 / 600, trail, state.pos));
await keep("orbit", scene);
process.exit(errors.length ? 1 : 0);
