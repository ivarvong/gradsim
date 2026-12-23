import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "../web/lab/hero/aircraft/c172/build.js";
import { ATLAS } from "../web/lab/hero/aircraft/c172/cockpit/panel-layout.js";
import { OPENINGS, X, Y, skinZ } from "../web/lab/hero/aircraft/c172/lines.js";

test("the magnetic compass presents the indicated heading to the pilot through a full turn", () => {
  const model = build({ only: "panel", detail: 1 });
  const { positions, uvs } = model.parts.find(p => p.name === "compassCard");
  const { u0, u1 } = ATLAS.cells.compassStrip;
  for (const compass of [0, 45, 90, 163, 180, 270, 359]) {
    const m = model.pose({ instruments: { compass } }).compassCard;
    // The pilot faces +X. The nearest point on the drum has the smallest posed X.
    let min = Infinity, indicated;
    for (let i = 0; i < positions.length / 3; i++) {
      const x = m[0] * positions[3*i] + m[4] * positions[3*i+1] + m[8] * positions[3*i+2] + m[12];
      if (x >= min) continue;
      min = x;
      indicated = 360 * (u1 - uvs[4*i]) / (u1 - u0);
    }
    assert.ok(Math.abs((indicated - compass + 540) % 360 - 180) <= 360 / 128 + 0.001, String(compass));
  }
});


test("the windshield clears the deck on both shoulders without cutting the door post", () => {
  for (const side of [-1, 1]) {
    const inside = (fs, wl) => OPENINGS.windscreen.sd([X(fs), Y(wl), side * skinZ(X(fs), Y(wl))]) < 0;
    for (let fs = 12; fs <= 26; fs++) {
      assert.equal(inside(fs, 16), true, "glass above shoulder at FS " + fs);
      assert.equal(inside(fs, 11.5), false, "solid below sill at FS " + fs);   // the glass's foot at the post, WL 12.6: docs/c172-photogrammetry.md
    }
    assert.equal(inside(29, 17), false);
  }
});
