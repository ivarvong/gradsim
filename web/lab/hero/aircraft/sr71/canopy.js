// The cockpits: the pilot's V windscreen and aft-hinged clamshell canopy, the RSO's canopy behind it [SRC: Merlin p. 9,
// 18], and the nose boom. (Glazing: next step.)
import { B, S, BOOM, hRef } from "./lines.js";

export function generate(model) {
  const M = (n) => model.mat(n);
  const boom = model.part("noseBoom");
  const s0 = S(BOOM.fs0), h0 = hRef(0) + 0.005;
  boom.tube([B(s0, hRef(s0), 0), B(0.02, h0, 0)], (t) => BOOM.r0 + (BOOM.r1 - BOOM.r0) * t * t, { segs: 16, mat: M("ironBall"), caps: "round" });
}
