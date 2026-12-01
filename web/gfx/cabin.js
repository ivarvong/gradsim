// Sunlight through the cabin glazing, and the wear on the panel and glareshield. Body axes: x forward, y right,
// z down. The openings match the glass boxes in layers/aircraft.js region() (APPROXIMATE, the POH three-view).
// No extra textures and no extra draw: the sun's own direction (the frame's ephemeris sun) does the lighting.

export const CABIN_GLSL = `
uniform mat4 u_model;
// The Sun's direction in body axes (x forward). u_model takes body axes to the scene.
vec3 sunInBody() { return normalize(transpose(mat3(u_model)) * sunDir.xyz); }
// 1 where a ray from a cabin point toward the Sun leaves through the glazing, else 0. Smooth at the frames.
float cabinSun(vec3 b) {
  vec3 s = sunInBody();
  float m = 0.0;
  if (s.x > 0.04) {
    float t = (0.95 - b.x) / s.x;
    if (t > 0.0) {
      vec2 q = b.yz + s.yz * t;
      float wy = 1.0 - smoothstep(0.44, 0.54, abs(q.x));
      float wz = smoothstep(-0.80, -0.64, q.y) * (1.0 - smoothstep(-0.22, -0.12, q.y));
      m = max(m, wy * wz);
    }
  }
  if (abs(s.y) > 0.05) {
    float ys = s.y > 0.0 ? 0.52 : -0.52;
    float t = (ys - b.y) / s.y;
    if (t > 0.0 && t < 5.0) {
      float x = b.x + s.x * t, z = b.z + s.z * t;
      float wx = smoothstep(-1.50, -1.10, x) * (1.0 - smoothstep(0.82, 1.05, x));
      float wz = smoothstep(-0.76, -0.58, z) * (1.0 - smoothstep(-0.32, -0.18, z));
      m = max(m, wx * wz * 0.7);
    }
  }
  // A low Sun ahead of the wing still fills the cabin when it misses the exact opening (the frames are approximate).
  float sky = smoothstep(0.2, -0.02, s.z) * smoothstep(-0.35, 0.2, s.x);
  return clamp(max(m, sky * 0.55), 0.0, 1.0);
}
// Scratches and a broad scuff, from the same integer hash as the rest of the page (gfx/gl.js). The scratch is a
// thin line along the panel; the scuff is a patch. Both are a fraction to darken albedo and to polish roughness.
float cabinWear(vec3 b) {
  float scratch = smoothstep(0.972, 0.995, simHash(vec2(floor(b.y * 140.0), floor(b.z * 18.0 + b.x * 4.0))));
  float scuff = smoothstep(0.78, 0.94, simHash(floor(b.yz * 11.0 + 0.5)));
  return scratch * 0.65 + scuff * 0.35;
}
`;
