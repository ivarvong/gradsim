// The autopilots as they were until programs came: written in Tape (tape/*.tape), compiled, and run by Tape's own host. The
// page no longer runs them; the tests hold the programs that replaced them to the same integers.
import { readFileSync } from "node:fs";
import { instantiate, listed } from "../fixtures/tape/tape-host.js";

const NO_DATABASE = { exec: () => ({ toArray: () => [] }) }, enc = new TextEncoder(), dec = new TextDecoder();

/** `name`: "autopilot" or "sr71"; `method`: its method. An async function from a message to `{ ok, value }`. */
export function tape(name, method) {
  const module = new WebAssembly.Module(readFileSync(new URL(`../fixtures/tape/${name}.wasm`, import.meta.url)));
  const app = instantiate(module, { sql: NO_DATABASE, name }), found = listed(module, "methods").find((m) => m.name === method);
  return async (message) => {
    const served = await app.serve({ method, fingerprint: found.fingerprint }, enc.encode(JSON.stringify(message)), { transaction: (f) => f() });
    return served.status === "ok" ? { ok: true, value: JSON.parse(dec.decode(served.body)) } : { ok: false, why: dec.decode(served.body) };
  };
}
