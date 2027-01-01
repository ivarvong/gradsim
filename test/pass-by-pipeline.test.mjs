// A frame that is not shown draws with every pipeline in a job of its own (web/lab/hero/gpu.js passByPipeline, docs/lost-graphics.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { passAgain, passByPipeline } from "../web/lab/hero/gpu.js";

test("the pass is broken off before each new pipeline, and what was set is set again", () => {
  const jobs = []; let log = [];
  const real = () => new Proxy({}, { get: (_, k) => (...a) => { log.push([k, ...a].join(" ")); } });
  const pass = passByPipeline((first) => { log.push(first ? "begin" : "again"); return real(); }, () => { jobs.push(log); log = []; });
  pass.setPipeline("land"); pass.setBindGroup(0, "frame"); pass.setBindGroup(1, "land"); pass.setVertexBuffer(0, "grid"); pass.draw(3); pass.draw(6);
  pass.setPipeline("paint"); pass.setBindGroup(1, "paint"); pass.draw(9);
  pass.setPipeline("not drawn"); pass.setPipeline("props"); pass.drawIndexed(12); pass.end(); jobs.push(log);
  assert.deepEqual(jobs, [
    ["begin", "setPipeline land", "setBindGroup 0 frame", "setBindGroup 1 land", "setVertexBuffer 0 grid", "draw 3", "draw 6", "end"],
    ["again", "setBindGroup 0 frame", "setBindGroup 1 land", "setVertexBuffer 0 grid", "setPipeline paint", "setBindGroup 1 paint", "draw 9", "end"],
    ["again", "setBindGroup 0 frame", "setBindGroup 1 paint", "setVertexBuffer 0 grid", "setPipeline not drawn", "setPipeline props", "drawIndexed 12", "end"],
  ]);
});

test("a pass begun again keeps what is there", () => {
  const colour = { view: 1, loadOp: "clear", storeOp: "store" };
  assert.deepEqual(passAgain({ colorAttachments: [colour, null], depthStencilAttachment: { view: 2, depthLoadOp: "clear", depthStoreOp: "store" }, timestampWrites: {} }),
    { colorAttachments: [{ ...colour, loadOp: "load" }, null], depthStencilAttachment: { view: 2, depthLoadOp: "load", depthStoreOp: "store" }, timestampWrites: undefined });
  assert.deepEqual(passAgain({ colorAttachments: [], depthStencilAttachment: { view: 2, depthReadOnly: true } }).depthStencilAttachment, { view: 2, depthReadOnly: true });
});
