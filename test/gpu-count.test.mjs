// The page's count of graphics memory (lab/hero/gate-hooks.js installGpuCounters; budget_check.py holds it to a limit): what is still on
// the chip is in it, and what is finished with is not. In a process of its own, which can collect garbage when it is told to.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const child = async () => {
  const G = globalThis;
  G.GPUBuffer = class { destroy() {} }; G.GPUTextureView = class {}; G.GPUTexture = class { destroy() {} createView() { return new G.GPUTextureView(); } }; G.GPUBindGroup = class {}; G.GPURenderBundle = class {};
  G.GPUDevice = class { createBuffer() { return new G.GPUBuffer(); } createTexture() { return new G.GPUTexture(); } createBindGroup() { return new G.GPUBindGroup(); } };
  G.GPURenderBundleEncoder = class { setBindGroup() {} setVertexBuffer() {} setIndexBuffer() {} drawIndirect() {} drawIndexedIndirect() {} finish() { return new G.GPURenderBundle(); } };
  const { installGpuCounters } = await import(new URL("../web/lab/hero/gate-hooks.js", import.meta.url));
  const count = installGpuCounters(), device = new G.GPUDevice(), out = {};
  const texture = () => device.createTexture({ size: [1000, 1000], format: "rgba8unorm" }), buffer = () => device.createBuffer({ size: 1e6 });
  const collect = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 20)); G.gc(); } const m = count.memory(); return [m.textures / 1e6, m.buffers / 1e6]; };
  let keep = (() => texture().createView())(); out.view = await collect();
  keep = ((view) => device.createBindGroup({ entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: buffer() } }] }))(keep); out.group = await collect();
  keep = ((group) => { const e = new G.GPURenderBundleEncoder(); e.setBindGroup(0, group); e.setVertexBuffer(0, buffer()); e.setIndexBuffer(buffer(), "uint16"); e.drawIndirect(buffer(), 0); return e.finish(); })(keep); out.bundle = await collect();
  keep = null; out.dropped = await collect();
  const t = texture(), view = t.createView(); t.destroy(); out.destroyed = await collect(); void view;
  process.stdout.write(JSON.stringify(out));
};
if (process.argv[2] === "child") await child();
else test("graphics memory is counted for as long as something can draw from it", () => {
  const r = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), "child"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { view: [4, 0], group: [4, 1], bundle: [4, 4], dropped: [0, 0], destroyed: [0, 0] });
});
