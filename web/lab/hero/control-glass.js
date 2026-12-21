// The flight toolbar's blur(14px) saturate(1.3). A backdrop filter over
// the live canvas serializes Chrome's compositor with WebGPU. Filter the
// same display-referred pixels in two small passes before presentation.
// The DOM still draws the button surfaces, borders, focus rings and text.
import { shader, tex } from "./gpu.js";

const rows = 8, sigma = 14, radius = 10;
const ids = ["menuBtn", "ap", "pause", "sysBtn", "pilotSeat", "wxToggle"];

// Pair adjacent taps using the hardware's linear interpolation. Retain
// both tails out to three standard deviations, including on Retina.
export function gaussianPairs(sd) {
  const w = i => Math.exp(-0.5 * (i / sd) ** 2);
  let sum = 1;
  const pairs = [];
  for (let i = 1; i <= Math.ceil(3 * sd); i += 2) {
    const weight = w(i) + w(i + 1);
    pairs.push([i + w(i + 1) / weight, weight]);
    sum += 2 * weight;
  }
  return { centre: 1 / sum, pairs: pairs.map(([x, weight]) => [x, weight / sum]) };
}

function glassShader(scale, width, stride, pad) {
  const { centre, pairs } = gaussianPairs(sigma * scale);
  return /* wgsl */`
@group(0) @binding(0) var frame: texture_2d<f32>;
@group(0) @binding(1) var intermediate: texture_2d<f32>;
@group(0) @binding(2) var lin: sampler;
@group(0) @binding(3) var<uniform> rects: array<vec4i, ${rows}>;
struct Out { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) row: i32 }
const STRIDE = ${stride};
const PAD = ${pad};
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) n: u32) -> Out {
  let corner = vec2f(f32(i & 1u), f32(i >> 1u));
  let r = rects[n];
  let xy = vec2f(0, f32(i32(n) * STRIDE)) + corner * vec2f(vec2i(r.z + 2 * PAD, r.w));
  let ndc = xy * vec2f(${2 / width}, ${-2 / (stride * rows)}) + vec2f(-1, 1);
  return Out(vec4f(ndc, 0, 1), i32(n));
}
fn blur(t: texture_2d<f32>, p: vec2f, axis: vec2f) -> vec3f {
  let inv = 1.0 / vec2f(textureDimensions(t));
  var v = textureSampleLevel(t, lin, p * inv, 0.0).rgb * ${centre};
  const taps = array<vec2f, ${pairs.length}>(${pairs.map(([x,w]) => `vec2f(${x}, ${w})`).join(",")});
  for (var k = 0; k < ${pairs.length}; k++) {
    let d = axis * taps[k].x;
    v += (textureSampleLevel(t, lin, (p + d) * inv, 0.0).rgb +
          textureSampleLevel(t, lin, (p - d) * inv, 0.0).rgb) * taps[k].y;
  }
  return v;
}
@fragment fn vertical(o: Out) -> @location(0) vec4f {
  let offset = rects[o.row].xy - vec2i(PAD, STRIDE * o.row);
  return vec4f(blur(frame, o.pos.xy + vec2f(offset), vec2f(0, 1)), 1);
}
@fragment fn horizontal(o: Out) -> @location(0) vec4f {
  let r = rects[o.row];
  if (i32(o.pos.x) >= r.z) { discard; return vec4f(0); }
  let p = o.pos.xy - vec2f(0, f32(o.row * STRIDE));
  let v = blur(intermediate, o.pos.xy + vec2f(f32(PAD), 0), vec2f(1, 0));
  let l = dot(v, vec3f(0.213, 0.715, 0.072));
  let halfSize = vec2f(r.zw) * 0.5;
  let radius = ${(radius * scale).toFixed(4)};
  let q = max(abs(p - halfSize) - halfSize + radius, vec2f(0));
  let coverage = clamp(radius + 0.5 - length(q), 0, 1);
  let raw = textureLoad(frame, r.xy + vec2i(p), 0).rgb;
  return vec4f(mix(raw, mix(vec3f(l), v, 1.3), coverage), 1);
}`;
}

export async function createControlGlass(gpu, canvas) {
  const { device, format } = gpu, doc = canvas.ownerDocument;
  const scale = Math.min(devicePixelRatio || 1, 3);
  const stride = Math.ceil(64 * scale), width = Math.ceil(512 * scale), pad = Math.ceil(3 * sigma * scale / 2) * 2;
  const module = await shader(gpu, "toolbar glass", glassShader(scale, width, stride, pad));
  const pipe = (entryPoint, format) => device.createRenderPipeline({
    label: "toolbar " + entryPoint, layout: "auto", vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint, targets: [{ format }] }, primitive: { topology: "triangle-strip" },
  });
  const vertical = pipe("vertical", "rgba16float"), horizontal = pipe("horizontal", format);
  const temp = tex(gpu, "toolbar vertical", "rgba16float", width, stride * rows, "rs").createView();
  const result = tex(gpu, "toolbar glass", format, width, stride * rows, "ro"), view = result.createView();
  const rects = new Int32Array(rows * 4);
  const buffer = device.createBuffer({ size: rects.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });

  return (enc, frame, prof, enabled) => {
    // Fall back to the original CSS while moving between displays or
    // when the controls are off-screen or too large for an atlas row.
    const fits = enabled && frame.width === Math.round(innerWidth * scale) && frame.height === Math.round(innerHeight * scale);
    let count = 0;
    for (const id of ids) {
      const el = doc.getElementById(id);
      if (!el) continue;
      const box = el.getBoundingClientRect();
      const x = Math.round(box.left * scale), y = Math.round(box.top * scale);
      const w = Math.round(box.width * scale), h = Math.round(box.height * scale);
      const active = fits && w > 0 && h > 0 && w + 2 * pad <= width && h <= stride &&
        x >= 0 && y >= 0 && x + w <= frame.width && y + h <= frame.height &&
        el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
      el.classList.toggle("gpuGlass", active);
      if (active) rects.set([x, y, w, h], 4 * count++);
    }
    if (!count) return;
    device.queue.writeBuffer(buffer, 0, rects);
    const entries = [{ binding: 0, resource: frame.createView() }, { binding: 2, resource: sampler }, { binding: 3, resource: { buffer } }];
    function draw(pipeline, target, name) {
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store" }], timestampWrites: prof.writes(name) });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
      pass.draw(4, count);
      pass.end();
    }
    draw(vertical, temp, "glass-v");
    entries.push({ binding: 1, resource: temp });
    draw(horizontal, view, "glass-h");
    for (let i = 0; i < count; i++) {
      const k = 4 * i;
      enc.copyTextureToTexture({ texture: result, origin: [0, stride * i] },
        { texture: frame, origin: [rects[k], rects[k + 1]] }, [rects[k + 2], rects[k + 3]]);
    }
  };
}
