// WebGPU for the pages that draw little: orbit (web/orbit-page.js). One device
// for the page; the flights' renderer (web/lab/hero/) makes its own.
let device = null;

/** The page's device, asked for once. Rejects where there is none: index.html has turned that browser away already. */
export function simpleDevice() {
  return device ??= (async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "low-power" });
    if (!adapter) throw new Error("no WebGPU adapter");
    return adapter.requestDevice();
  })();
}

/** The canvas's context on `device`, and the format it is drawn in. */
export function contextOf(canvas, device) {
  const context = canvas.getContext("webgpu"), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "opaque" });
  return { context, format };
}

/** Size a canvas to the pixels it covers, two to a CSS pixel at most; [width, height]. */
export function fit(canvas) {
  const dpr = Math.min(2, devicePixelRatio || 1), size = [canvas.clientWidth, canvas.clientHeight].map((v) => Math.max(2, Math.round(v * dpr)));
  if (canvas.width !== size[0] || canvas.height !== size[1]) { canvas.width = size[0]; canvas.height = size[1]; }
  return size;
}
