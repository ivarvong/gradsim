// The objects: shadow cascades, tree forms and impostor directions, the forest's index, the aircraft model.
import test from "node:test";
import assert from "node:assert/strict";
import { splits, sliceSphere, lightBasis, cascadeMatrix, castingLight, mul4 } from "../web/gfx/shadow.js";
import { generateTree, forestForms, hemiOctEncode, hemiOctDecode, frameBlend, assignForm, formScale, shapeRatio, cardAtlas, SPECIES } from "../web/gfx/trees.js";
import { formColours } from "../web/gfx/forest.js";
import { forestIndex, FOREST_CELL, FOREST_SUB } from "../web/layers/objects.js";
import { c172Mesh, surfaceTransforms, TRAVEL, naca } from "../web/layers/aircraft.js";
import { GEAR_DRAWN, IN, REF_FS, REF_WL, STANDING_PITCH, TAIL } from "../web/aircraft/c172-geometry.js";
import { viewCamera, centreOfGravity, EYE_BODY } from "../web/camera.js";

test("shadow cascades: practical splits, rotation-invariant spheres, texel-snapped matrices", () => {
  const s = splits(10, 2000, 3);
  assert.equal(s.length, 4); assert.equal(s[0], 10); assert.equal(s[3], 2000);
  assert.ok(s[1] > 10 && s[1] < s[2] && s[2] < 2000);
  // Each slice's sphere contains its corners; its radius depends only on the slice and the field of view.
  const [l, r, b, t] = [-0.9, 0.9, -0.6, 0.55];
  for (let i = 0; i < 3; i++) {
    const sp = sliceSphere(s[i], s[i + 1], l, r, b, t);
    for (const z of [s[i], s[i + 1]]) for (const x of [l, r]) for (const y of [b, t]) {
      const d = Math.hypot(x * z - sp.offsetX, y * z - sp.offsetY, z - sp.along);
      assert.ok(d <= sp.radius + 1e-9, `corner outside the sphere by ${d - sp.radius}`);
    }
  }
  // The matrix maps the sphere's centre to the middle of the map (within a texel) and moving the centre by less than a
  // texel moves the map by whole texels only.
  const L = [0.5, 0.4, -0.3].map((x) => x / Math.hypot(0.5, 0.4, -0.3)), basis = lightBasis(L);
  const m = cascadeMatrix([100, 20, -300], 200, basis, 2048, 400);
  const clip = (p) => [0, 1, 2].map((i) => m.viewProj[i] * p[0] + m.viewProj[4 + i] * p[1] + m.viewProj[8 + i] * p[2] + m.viewProj[12 + i]);
  const c = clip([100, 20, -300]);
  assert.ok(Math.abs(c[0]) < 2 / 2048 && Math.abs(c[1]) < 2 / 2048 && c[2] > -1 && c[2] < 1);
  const m2 = cascadeMatrix([100 + 0.3 * m.texel * basis.right[0], 20 + 0.3 * m.texel * basis.right[1], -300 + 0.3 * m.texel * basis.right[2]], 200, basis, 2048, 400);
  const shift = (m2.viewProj[12] - m.viewProj[12]) / (2 / 2048);
  assert.ok(Math.abs(shift - Math.round(shift)) < 1e-6, `shifted by ${shift} texels`);
  // A point towards the light from the centre is nearer the light (smaller depth).
  const toward = clip([100 + L[0] * 50, 20 + L[1] * 50, -300 + L[2] * 50]);
  assert.ok(toward[2] < c[2]);
  assert.equal(castingLight(20, -10, 0.5).which, "sun");
  assert.equal(castingLight(-12, 30, 0.9).which, "moon");
  assert.equal(castingLight(-12, 30, 0.05).which, null);
  const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], out = new Float32Array(16);
  assert.deepEqual([...mul4(out, 0, I, m.viewProj)], [...m.viewProj]);
});

test("tree forms: deterministic, normalised, proportions of forest-grown trees, sound meshes", () => {
  const a = generateTree(SPECIES[0], 1), b = generateTree(SPECIES[0], 1);
  assert.deepEqual(a.positions, b.positions);
  const forms = forestForms();
  assert.equal(forms.length, 8);
  for (const { species, mesh } of forms) {
    let top = 0, bottom = Infinity;
    for (let k = 1; k < mesh.positions.length; k += 3) { top = Math.max(top, mesh.positions[k]); bottom = Math.min(bottom, mesh.positions[k]); }
    assert.ok(Math.abs(top - 1) < 1e-6 && Math.abs(bottom) < 0.05, `${species.id} spans ${bottom}..${top}`);
    // The lidar's crowns: radius over height 0.19 to 0.49 (10th to 90th percentile); forms sit inside or near it.
    assert.ok(mesh.radius > 0.18 && mesh.radius < 0.6, `${species.id} crown radius ${mesh.radius}`);
    assert.ok(mesh.vertices < 2600 && mesh.vertices > 500, `${species.id} ${mesh.vertices} vertices`);
    for (const i of mesh.indices) assert.ok(i < mesh.vertices);
    for (const x of mesh.normals) assert.ok(Number.isFinite(x));
    assert.ok(mesh.counts.cards > 50 && mesh.counts.stems > 20);
  }
  assert.equal(shapeRatio("conical", 1), 1); assert.equal(shapeRatio("conical", 0), 0.2);
  // Scale: the height exactly, the width within the form's tolerance.
  const [S, H] = formScale(forms[2], 20, 5);
  assert.equal(H, 20); assert.ok(S >= 20 * 0.7 && S <= 20 * 1.45);
  // Assignment: evergreen trees get conifers, broadleaf trees broadleaf forms, and every form is used somewhere.
  const used = new Set();
  for (let k = 0; k < 2000; k++) {
    const ev = k % 10 === 0, f = assignForm(10 + (k % 25), 2 + (k % 7), ev, 41, (k * 0.6180339887) % 1, forms);
    assert.equal(forms[f].species.evergreen, ev); used.add(f);
  }
  assert.equal(used.size, 8);
  // Late November: bare broadleaf trees keep a share of marcescent leaves only on oaks and beech.
  assert.equal(formColours(SPECIES[2], 0, 1).share, 0);
  assert.ok(formColours(SPECIES[0], 0, 1).share > 0 && formColours(SPECIES[0], 1, 0).share === 1);
  const atlas = cardAtlas(64);
  assert.equal(atlas.data.length, 64 * 4 * 64 * 4);
  for (let q = 0; q < 4; q++) {
    let cov = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) cov += atlas.data[(y * 256 + q * 64 + x) * 4 + 3];
    assert.ok(cov / (64 * 64 * 255) > 0.03, `card ${q} coverage`);
  }
});

test("impostor directions: hemi-octahedral map round-trips, frames blend to one", () => {
  for (let k = 0; k < 500; k++) {
    const a = k * 2.399, el = Math.asin((k % 97) / 97);
    const d = [Math.cos(el) * Math.cos(a), Math.sin(el), Math.cos(el) * Math.sin(a)];
    const [u, v] = hemiOctEncode(d), e = hemiOctDecode(u, v);
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1);
    assert.ok(Math.hypot(e[0] - d[0], e[1] - d[1], e[2] - d[2]) < 1e-9);
    const { frames, weights } = frameBlend(d, 8);
    assert.ok(Math.abs(weights.reduce((x, y) => x + y) - 1) < 1e-9 && weights.every((w) => w >= -1e-9));
    for (const [i, j] of frames) assert.ok(i >= 0 && i < 8 && j >= 0 && j < 8);
  }
});

test("forest index: cells and sub-cells partition the trees", () => {
  const pts = Array.from({ length: 3000 }, (_, k) => [Math.sin(k * 1.7) * 3000, 0, Math.cos(k * 1.3) * 2500]);
  const { order, cells, sub } = forestIndex(pts.length, (k) => pts[k]);
  assert.deepEqual([...order].sort((a, b) => a - b), [...Array(3000).keys()]);
  assert.equal(cells.reduce((s, c) => s + c.count, 0), 3000);
  for (const c of cells) {
    let n = 0;
    for (const [key, [start, count]] of c.subs) {
      n += count;
      const sx = key % sub, sz = Math.floor(key / sub);
      for (let s = start; s < start + count; s++) {
        const [x, , z] = pts[order[s]];
        assert.ok(x >= c.x0 + sx * FOREST_SUB - 1e-6 && x < c.x0 + (sx + 1) * FOREST_SUB + 1e-6 && z >= c.z0 + sz * FOREST_SUB - 1e-6 && z < c.z0 + (sz + 1) * FOREST_SUB + 1e-6);
        assert.ok(s >= c.start && s < c.start + c.count);
      }
    }
    assert.equal(n, c.count);
    assert.ok(c.x0 % FOREST_CELL === 0);
  }
});

test("aircraft: the 172's span, length, track and propeller; outward normals; hinges fixed at their lines", () => {
  const m = c172Mesh(), v = m.vertices, n = v.length / 11;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, v[i * 11]); x1 = Math.max(x1, v[i * 11]); y0 = Math.min(y0, v[i * 11 + 1]); y1 = Math.max(y1, v[i * 11 + 1]); z0 = Math.min(z0, v[i * 11 + 2]); z1 = Math.max(z1, v[i * 11 + 2]); }
  // TCDS 3A12 / POH: span 10.92 m, length 8.20 m (with spinner), height 2.68 m (the model sits on the core's gear).
  assert.ok(Math.abs((y1 - y0) - 10.92) < 0.05, `span ${y1 - y0}`);
  assert.ok(Math.abs((x1 - x0) - 8.2) < 0.25, `length ${x1 - x0}`);
  assert.ok(Math.abs(z1 - GEAR_DRAWN.nose[2]) < 0.02, `the nose wheel, the lowest, touches at ${z1}`);
  // Standing, on ground 5 degrees from its water line: the wheels are level with each other, and the fin's tip is 2.4 m up. The published 2.68 m
  // is with the nose leg pressed down and the beacon on top, so between that and what level wheels would give.
  const height = (rad) => { const s = Math.sin(rad), c = Math.cos(rad); let top = Infinity, low = -Infinity; for (let i = 0; i < n; i++) { const h = v[i * 11 + 2] * c - v[i * 11] * s; top = Math.min(top, h); low = Math.max(low, h); } return low - top; };
  const beacon = 0.10; assert.ok(height(STANDING_PITCH) + beacon < 2.68 && GEAR_DRAWN.main[2] + (TAIL.finTipWL - REF_WL) * IN + beacon > 2.68, `standing ${height(STANDING_PITCH)}`);
  // Triangle winding agrees with the vertex normals (front faces outside).
  let agree = 0;
  for (let k = 0; k < m.indices.length; k += 3) {
    const P = [0, 1, 2].map((i) => v.subarray(m.indices[k + i] * 11, m.indices[k + i] * 11 + 6));
    const a = [0, 1, 2].map((i) => P[1][i] - P[0][i]), b = [0, 1, 2].map((i) => P[2][i] - P[0][i]);
    const f = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    if (f[0] * P[0][3] + f[1] * P[0][4] + f[2] * P[0][5] >= 0) agree++;
  }
  assert.ok(agree / (m.indices.length / 3) > 0.98, `${agree} of ${m.indices.length / 3}`);
  // Control surfaces: full back stick raises the elevator's trailing edge by the TCDS travel.
  const T = surfaceTransforms(1, 0, 0), e = 3 * 16;
  const apply = (o, p) => [0, 1, 2].map((i) => T[o + i] * p[0] + T[o + 4 + i] * p[1] + T[o + 8 + i] * p[2] + T[o + 12 + i]);
  const hingeX = (REF_FS - TAIL.hHingeFS) * IN, hingeZ = (REF_WL - TAIL.hWL) * IN, te = apply(e, [hingeX - 0.5, 0, hingeZ]);
  assert.ok(te[2] < hingeZ, "elevator trailing edge goes up (negative z) with back stick");
  assert.ok(Math.abs(Math.atan2(hingeZ - te[2], hingeX - te[0]) - TRAVEL.elevatorUp) < 1e-6);
  const hp = apply(e, [hingeX, 1, hingeZ]);
  assert.ok(Math.abs(hp[0] - hingeX) < 1e-5 && Math.abs(hp[2] - hingeZ) < 1e-5);
  // Right roll: right aileron trailing edge up, left down.
  const R = surfaceTransforms(0, 1, 0);
  const ap = (o, p) => [0, 1, 2].map((i) => R[o + i] * p[0] + R[o + 4 + i] * p[1] + R[o + 8 + i] * p[2] + R[o + 12 + i]);
  assert.ok(ap(2 * 16, [-0.9, 4, -0.92])[2] < -0.92 + 1e-3 - 0.05, "right aileron up");
  assert.ok(ap(16, [-0.9, -4, -0.92])[2] > -0.92 + 0.03, "left aileron down");
  const [u, l] = naca(0.3, 0.02, 0.4, 0.12);
  assert.ok(u > 0 && l < 0 && u - l > 0.11 && u - l < 0.125);
});

test("views: the chase camera looks at the aircraft from behind, the cockpit turns about the body", () => {
  const body = { eye: new Float64Array([100, 50, -200]), fwd: new Float64Array([1, 0, 0]), right: new Float64Array([0, 1, 0]), down: new Float64Array([0, 0, 1]) };
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  const cg = centreOfGravity(body);
  assert.deepEqual(cg, [100 - EYE_BODY[0], 50, -200 - EYE_BODY[2]]);
  viewCamera(body, { mode: "chase", distance: 16, height: 3 }, out);
  assert.ok(out.eye[0] < cg[0] - 15 && out.eye[2] < cg[2]);
  assert.ok(out.fwd[0] > 0.9 && Math.abs(Math.hypot(...out.right) - 1) < 1e-9 && out.right[1] > 0.99);
  viewCamera(body, { mode: "cockpit", yaw: Math.PI / 2 }, out);
  assert.ok(Math.abs(out.fwd[1] - 1) < 1e-9 && Math.abs(out.right[0] + 1) < 1e-9);
});

import { houseTemplate, roofAlbedo } from "../web/layers/buildings.js";
import { allometry, deriveTrees } from "../web/layers/objects.js";

test("buildings: the house template's faces wind outwards and every roof form is one template", () => {
  const t = houseTemplate();
  assert.equal(t.verts.length, 36);
  // A roof under a crown in the summer photo is not drawn green.
  const g = roofAlbedo([60, 90, 50], 0.5, 3);
  assert.ok(!(g[1] > 1.06 * g[0]) && Math.max(...g) < 0.2);
  assert.deepEqual(roofAlbedo([120, 118, 115], 1, 3).map((x) => +x.toFixed(4)), [120, 118, 115].map((c) => Math.pow((c / 255 + 0.055) / 1.055, 2.4)).map((x) => +x.toFixed(4)));
  // Evaluate the template's points as the shader does for a gable house 10 x 6 m, eave 5 m, ridge 7.5 m, angle 0.
  const L = 5, W = 3, eave = 5, ridge = 7.5, o = 0.35, slope = (ridge - eave) / W;
  const P = (k) => {
    if (k < 8) { const q = k & 3; return [(q === 1 || q === 2) ? L : -L, k < 4 ? 0 : eave, (q >= 2) ? W : -W]; }
    if (k < 12) { const q = k - 8; return [(q === 1 || q === 2) ? L + o : -L - o, eave - o * slope, (q >= 2) ? W + o : -W - o]; }
    if (k < 14) return [k === 12 ? -L - o : L + o, ridge, 0];
    return [k === 14 ? -L : L, ridge, 0];
  };
  // In (u, height, v) with v to the left of u, outward normals: cross(P1 - P0, P2 - P0) with this handedness
  // points out when (u, up, v) is left-handed as the scene's (x, y, -z) is; check the sign against the centre.
  for (let k = 0; k < 36; k += 1) {
    const [, a, b, c, kind] = t.verts[k];
    if (kind === 4) continue;      // a gable's roof ends collapse
    const p0 = P(a), p1 = P(b), p2 = P(c);
    const e1 = p1.map((x, i) => x - p0[i]), e2 = p2.map((x, i) => x - p0[i]);
    // Scene: x = u, y = height, z = -v.
    const s1 = [e1[0], e1[1], -e1[2]], s2 = [e2[0], e2[1], -e2[2]];
    const n = [s1[1] * s2[2] - s1[2] * s2[1], s1[2] * s2[0] - s1[0] * s2[2], s1[0] * s2[1] - s1[1] * s2[0]];
    const centre = [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3 - 3, -(p0[2] + p1[2] + p2[2]) / 3];
    assert.ok(n[0] * centre[0] + n[1] * centre[1] + n[2] * centre[2] > 0, `face of vertex ${k} (kind ${kind}) faces in`);
  }
});

test("derived trees: allometry from measured crowns, cover filled, positions inside their cells", () => {
  const H = Array.from({ length: 3000 }, (_, k) => 5 + (k % 30)), R = H.map((h) => 1 + h * 0.2);
  const r = allometry(H, R);
  assert.ok(Math.abs(r(20) - (1 + 20 * 0.2)) < 0.5 && r(60) > 0);
  const header = { rows: 2, cols: 2, cell_m: 15, dlat: 15 / 110950, dlon: 15 / 84000, bounds: { south: 41, west: -73.7 } };
  const height = new Uint8Array([20, 0, 20, 20]), packed = new Uint8Array([7 << 2, 0, (4 << 2) | 0, (7 << 2) | 3]);
  const t = deriveTrees({ header, height, packed }, r, (fn) => { for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) fn(i, j); }, () => true);
  assert.ok(t.lat.length >= 3 && t.lat.length < 40, `${t.lat.length} trees`);
  for (let k = 0; k < t.lat.length; k++) {
    assert.ok(t.height[k] <= 20 + 1e-9 && t.height[k] >= 20 * 0.72 - 1e-9);
    assert.ok(t.lat[k] >= 41 && t.lat[k] < 41 + 2 * header.dlat);
  }
  // A cell whose leaf-off returns half reached the ground is broadleaf; one where none did is evergreen.
  for (let k = 0; k < t.lat.length; k++) {
    const i = Math.floor((t.lat[k] - 41) / header.dlat), j = Math.floor((t.lon[k] + 73.7) / header.dlon);
    if (i === 1 && j === 1) assert.equal(t.evergreen[k], 0);
    if (i === 0 && j === 0) assert.equal(t.evergreen[k], 1);
  }
});
