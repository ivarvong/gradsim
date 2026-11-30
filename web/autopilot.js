// The autopilot is a program written in Tape (tape/autopilot.tape), compiled to WebAssembly and run here by
// Tape's own host. It has no capabilities: it is handed the attitude and answers stick positions, nothing else.
import { instantiate, listed } from "./vendor/tape-host.js";

// Tape's host runs every method inside a transaction on the program's database. This program declares no
// database, so it is given one that stores nothing.
const NO_DATABASE = { exec: () => ({ toArray: () => [] }) };
const inline = (f) => f();
const enc = new TextEncoder(), dec = new TextDecoder();

/** `wasm` is the bytes of ext/autopilot.wasm. */
export function createAutopilot(wasm) {
  const module = new WebAssembly.Module(wasm);
  const app = instantiate(module, { sql: NO_DATABASE, name: "autopilot" });
  const method = listed(module, "methods").find((m) => m.name === "steer");
  if (!method) throw new Error("the autopilot program has no steer method");
  return {
    /** The last call's main-thread milliseconds (see steer). */
    cpuMs: 0,
    build: app.build,
    bytes: wasm.byteLength,
    /**
     * Ask for stick positions. `flying` is { roll, pitch, heading, target_heading, target_pitch } in radians.
     * Resolves to { ok: true, pitch, roll } in thousandths of full travel, or { ok: false, why } when the
     * program refuses (its own Disengaged) or the message does not fit its types.
     */
    async steer(flying) {
      // The main-thread time of the call: its synchronous part (the program runs before the host's first await) and the
      // decoding after it, without the wait between them (the rest of the frame, as the answer is a microtask).
      const t0 = performance.now();
      const pending = app.serve({ method: method.name, fingerprint: method.fingerprint }, enc.encode(JSON.stringify(flying)), { transaction: inline });
      let cpuMs = performance.now() - t0;
      const served = await pending;
      const t1 = performance.now();
      const text = dec.decode(served.body);
      const out = served.status === "ok" ? (({ pitch, roll }) => ({ ok: true, pitch, roll }))(JSON.parse(text)) : { ok: false, why: served.status === "rejected" ? "disengaged" : text };
      cpuMs += performance.now() - t1;
      this.cpuMs = cpuMs;
      return out;
    },
  };
}
