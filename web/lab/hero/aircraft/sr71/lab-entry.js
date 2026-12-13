// The SR-71 on the aircraft lab's stage (lab.html?model=sr71): its build, cameras, ground and the lab's WGSL with the
// SR-71's own surface shading spliced in (sr71/lab-shade.js).
import { build } from "./build.js";
import { GEAR, B, S, NAC } from "./lines.js";
import { WGSL as BASE } from "../lab-shaders.js";
import { patch } from "./lab-shade.js";

export const title = "Aircraft lab: SR-71A";
export { build };
export const groundY = GEAR.groundH;
export const WGSL = { labScene: patch(BASE.labScene), labStage: BASE.labStage };
const nac = (s, h = 0) => B(s, NAC.h + h, NAC.z);
/** Cameras in frame B: eye, the point looked at, vertical field of view (degrees). */
export const SHOTS = {
  nose34: { eye: [30, 3.0, 16], at: [5.5, -0.3, 0], fov: 34 },
  tail34: { eye: [-26, 5.0, 15], at: [1.5, 0, 0], fov: 36 },
  side: { eye: [4.4, 0.2, 44], at: [4.4, -0.6, 0], fov: 32 },
  top: { eye: [4.4, 52, 0.01], at: [4.4, 0, 0], fov: 38 },
  front: { eye: [60, 0.2, 0], at: [4, -0.4, 0], fov: 17 },
  inlet: { eye: [14.5, 0.5, 8.5], at: nac(S(670)), fov: 24 },
  cockpit: { eye: [21, 2.6, 6.5], at: B(S(380), 0.7, 0), fov: 22 },
  gear: { eye: [7, -1.6, 10], at: B(S(900), -1.6, 2.4), fov: 30 },
  tail: { eye: [-19, 5.0, 11], at: nac(S(1220), 1.4), fov: 30 },
  ejector: { eye: [-18.5, 0.3, 7.5], at: nac(S(1300)), fov: 22 },
  wingtop: { eye: [-6, 9.5, 12], at: B(S(1050), 0, 5.5), fov: 36 },
  below: { eye: [12, -11, 13], at: [4, -0.5, 0], fov: 46 },
  chine: { eye: [16.5, 1.6, 4.2], at: B(S(330), 0.2, 0.9), fov: 30 },
};
