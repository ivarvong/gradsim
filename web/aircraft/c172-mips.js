// Keep the existing texture and bind group when an instrument changes. Stop
// before a mip texel spans adjacent atlas cells, where text is subpixel.
export function uploadCellMips(src, x, y, levels, upload) {
  let w = src.width, h = src.height;
  for (let mipLevel = 0; mipLevel < levels; mipLevel++) {
    upload(src, x, y, mipLevel);
    if (Math.min(w, h) < 8) break;
    const u = Math.ceil(x / 2), v = Math.ceil(y / 2);
    w = Math.floor((x + w) / 2) - u; h = Math.floor((y + h) / 2) - v;
    const next = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h)
      : Object.assign(document.createElement("canvas"), { width: w, height: h });
    next.getContext("2d").drawImage(src, 2 * u - x, 2 * v - y, w * 2, h * 2, 0, 0, w, h);
    src = next; x = u; y = v;
  }
}
