// Puts the build in .cloudflare/output/v1 live, and takes it back by itself if the site is not right afterwards.
//   node scripts/cd/release.mjs             upload, 0 %, smoke, 100 %, check the live site
//   node scripts/cd/release.mjs --settle    after a run that was cut off: the version that was live before it, back
// Needs CLOUDFLARE_API_TOKEN (Editor on this Worker, nothing else) and CLOUDFLARE_ACCOUNT_ID. Exit status: 0 live;
// 1 not released, the site is as it was; 2 THE WAY BACK FAILED TOO, someone has to look now.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { smoke } from "./smoke.mjs";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const CONFIG = ".cloudflare/output/v1/workers/default/worker.config.json";
/** The Durable Object classes that are live. A version that adds or drops one can't be undone by going back a version, so
 * such a release is made by hand (docs/deploy.md), and this list changes in the same commit. */
export const CLASSES = ["BlobStore"];

/** Cloudflare, by its own command line (pinned in package.json). */
export function cloudflare({ worker, run = async (args) => (await promisify(execFile)("npx", ["--no-install", "cf", ...args], { maxBuffer: 64e6, env: { ...process.env, CF_SEND_TELEMETRY: "false", NO_COLOR: "1" } })).stdout }) {
  return {
    async live() {
      const said = await run(["workers", "deployments", "list", "--worker", worker]), got = JSON.parse(said.slice(said.search(/[[{]/)));   // a notice may stand before it
      const newest = (Array.isArray(got) ? got : got.deployments ?? got.result?.deployments ?? [])[0];
      if (!newest?.versions?.length) throw new Error("Cloudflare names no deployment of " + worker);
      return newest.versions.map((v) => ({ id: v.version_id, percent: v.percentage }));
    },
    async upload(message) {
      const said = await run(["workers", "versions", "create", "--prebuilt", "--message", message]);
      const id = /Worker Version ID:\s*(\S+)/.exec(said)?.[1];
      if (!id || !UUID.test(id)) throw new Error("the upload named no version: " + said.slice(-300));
      return id;
    },
    async deploy(split) {
      await run(["workers", "deployments", "create", "--worker", worker, "--strategy", "percentage", "--versions", JSON.stringify(split.map((v) => ({ version_id: v.id, percentage: v.percent })))]);
    },
  };
}

/** One release. Everything it touches comes in, so test/cd.test.mjs can run it against a Cloudflare of its own.
 *  check(version, pinned) returns the site's faults: of that version asked for by name, or of what every visitor gets. */
export async function release({ cf, check, message, newest = async () => true, save = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, spread = 12, every = 15000, steady = 3, stop = { asked: false } }) {
  const live = await cf.live(), whole = live.find((v) => v.percent === 100);
  // A split is someone's release in progress. A second version at 0 % is not: nobody gets it.
  if (!whole) { log(`Traffic is split ${live.map((v) => v.percent + " %").join(" and ")}: a release by hand is under way. Nothing was uploaded.`); return 1; }
  if (!(await newest())) { log("This is no longer the newest commit on main. Nothing was uploaded: the newest one releases itself."); return 1; }
  const before = whole.id;

  const id = await cf.upload(message);
  log(`Uploaded as ${id}. Live before it: ${before}.`);
  save({ before, id });

  // Three tries: this is the one call that must not fail.
  const back = async (why) => {
    log(why.join("\n"));
    for (let i = 1; i <= 3; i++) {
      try {
        await cf.deploy([{ id: before, percent: 100 }]);
        const now = await cf.live();
        if (now.length === 1 && now[0].id === before) { save(null); log(`${before} has all the traffic again. ${id} is not live.`); return 1; }
        throw new Error("Cloudflare still names " + JSON.stringify(now));
      } catch (e) { log(`Going back, try ${i} of 3: ${e.message}`); if (i < 3) await wait(5000 * i); }
    }
    log(`COULD NOT GO BACK. Put ${before} at 100 % by hand now.`);
    return 2;
  };
  // A deployment takes a while to reach every place, so faults count only when they are still there after `spread` looks;
  // the site is right only after `steady` clean looks in a row.
  const settle = async (pinned) => {
    let clean = 0, faults = [];
    for (let i = 0; i < spread && clean < steady; i++) {
      if (stop.asked) return ["the run was cancelled"];
      if (i) await wait(every);
      faults = await check(id, pinned);
      clean = faults.length ? 0 : clean + 1;
    }
    return clean >= steady ? [] : faults.length ? faults : ["the site was right at the last look but not steadily"];
  };

  try {
    await cf.deploy([{ id: before, percent: 100 }, { id, percent: 0 }]);
    log(`${id} is deployed at 0 %: only the smoke test gets it.`);
    const early = await settle(true);
    if (early.length) return await back([`The smoke test failed at 0 %. No visitor got ${id}.`, ...early]);
    if (!(await newest())) return await back(["A newer commit reached main meanwhile. It releases itself."]);
    // Someone may have deployed by hand while the smoke test ran: theirs stands.
    const now = await cf.live();
    if (!(now.some((v) => v.id === before && v.percent === 100) && now.some((v) => v.id === id && v.percent === 0))) { save(null); log("The deployment was changed by someone else meanwhile. Theirs stands; nothing more was done."); return 1; }
    if (stop.asked) return await back(["The run was cancelled."]);
    await cf.deploy([{ id, percent: 100 }]);
    log(`${id} has all the traffic. Checking the live site.`);
    const late = await settle(false);
    if (late.length) return await back([`The live site is not right.`, ...late]);
  } catch (e) { return await back([`The release broke: ${e.message}`]); }
  save(null);
  log(`${id} is live. The way back is ${before}.`);
  return 0;
}

/** After a run that was cut off: whatever it left, the version before it gets all the traffic, unless someone has deployed
 *  another version since. */
export async function settleAfter({ cf, state, log = console.log }) {
  if (!state) { log("No release was left half done."); return 0; }
  const now = await cf.live();
  if (now.length === 1 && now[0].id === state.before) { log("The version before is live."); return 0; }
  if (now.some((v) => v.id !== state.before && v.id !== state.id)) { log("Someone has deployed another version since. It stands."); return 0; }
  await cf.deploy([{ id: state.before, percent: 100 }]);
  log(`The run was cut off. ${state.before} has all the traffic again.`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const worker = "gradsim", STATE = "out/release.json", cf = cloudflare({ worker });
  const save = (s) => { mkdirSync(dirname(STATE), { recursive: true }); writeFileSync(STATE, JSON.stringify(s)); };
  if (process.argv.includes("--settle")) process.exit(await settleAfter({ cf, state: existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : null }));
  const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
  const commit = git("rev-parse", "HEAD"), classes = Object.entries(JSON.parse(readFileSync(CONFIG, "utf8")).exports ?? {}).filter(([, e]) => e.type === "durable-object").map(([n]) => n).sort();
  if (JSON.stringify(classes) !== JSON.stringify([...CLASSES].sort())) { console.log(`This build's Durable Object classes are ${classes.join(", ") || "none"}; live has ${CLASSES.join(", ")}. A release that changes them can't be taken back, so it is made by hand (docs/deploy.md).`); process.exit(1); }
  const stop = { asked: false };
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { stop.asked = true; });
  process.exit(await release({
    cf, save, stop,
    message: `${commit.slice(0, 8)} ${git("log", "-1", "--format=%s")}`.slice(0, 100),
    newest: async () => git("ls-remote", "origin", "refs/heads/main").split(/\s/)[0] === commit,
    check: (version, pinned) => smoke({ origin: "https://gradsim.com", version, pinned, worker, log: console.log }),
  }));
}
