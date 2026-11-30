// GPU tile arrays: one TEXTURE_2D_ARRAY per kind of tile (photo colour, auxiliary, heights, normals, node positions),
// its layers handed out by a least-recently-used pool (world/stream.js createLayerPool). The colour array is shared:
// the regions' NAIP imagery (gfx/imagery.js) and the continental colour tiles live in the same layers, so the photo
// cache is one bounded budget, not two.
import { createLayerPool } from "./stream.js";

/**
 * `opts`: size (texels a side), mips, internal format, format, type, layers, filter ("linear" or "nearest"),
 * anisotropy (caps.anisotropy or null). Uploads go through a scratch texture so the mips are built for that tile only
 * (generateMipmap on the whole array would rebuild every layer).
 */
export function createTileArray(gl, { size, mips = 1, internal, format = gl.RGBA, type = gl.UNSIGNED_BYTE, layers, filter = "linear", anisotropy = null }) {
  let tex = gl.createTexture();
  const lin = filter === "linear";
  const storage = () => {
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, mips, internal, size, size, layers);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, lin ? (mips > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR) : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, lin ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, mips - 1);
  if (anisotropy && lin) gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, anisotropy.max));
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  };
  storage();
  let scratch = null;
  if (mips > 1) {
    scratch = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, scratch);
    gl.texStorage2D(gl.TEXTURE_2D, mips, internal, size, size);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
  const readFb = gl.createFramebuffer();
  let pool = createLayerPool(layers);
  let bytesPerTexel = 4;
  if (internal === gl.RGBA32F) bytesPerTexel = 16;
  if (internal === gl.R8) bytesPerTexel = 1;
  let texels = 0;
  for (let m = 0, s = size; m < mips; m++, s >>= 1) texels += s * s;
  // Who owns a key (by the prefix before ':'): told when another client's allocation takes its layer.
  const evictListeners = new Map();
  const notify = (old, layer) => { const i = old.indexOf(":"); evictListeners.get(i < 0 ? old : old.slice(0, i))?.(old, layer); };
  return {
    get tex() { return tex; }, get pool() { return pool; }, size, get layers() { return layers; }, mips,
    get gpuBytes() { return texels * bytesPerTexel * layers; },
    /**
     * A new layer count (a tier change, or the globe between its region and continental sizes): the storage is made
     * again and every key's owner is told its layer is gone (it streams the tile again if it still wants it).
     */
    resize(n) {
      if (n === layers) return;
      for (const k of pool.keys()) notify(k, pool.get(k));
      gl.deleteTexture(tex); tex = gl.createTexture(); layers = n; storage(); pool = createLayerPool(n);
    },
    /** The key with `prefix` least recently touched, not this frame (null if none): an owner's own to give back. */
    oldest(prefix) { return pool.oldest(prefix); },
    /** A layer for `key` ("owner:..."), the least recently used of any owner reclaimed (its owner is told). */
    alloc(key) {
      return pool.alloc(key, notify);
    },
    onEvict(owner, fn) { evictListeners.set(owner, fn); },
    /** Upload an ImageBitmap (or typed array of size x size texels) into `layer`, with its mips. */
    upload(layer, src) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      if (mips <= 1) {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        if (ArrayBuffer.isView(src)) gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, size, size, 1, format, type, src);
        else gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, size, size, 1, format, type, src);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, scratch);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, format, type, src);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFb);
        for (let m = 0; m < mips; m++) {
          gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scratch, m);
          gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, m, 0, 0, layer, 0, 0, size >> m, size >> m);
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.bindTexture(gl.TEXTURE_2D, null);
      }
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    },
    dispose() { gl.deleteTexture(tex); if (scratch) gl.deleteTexture(scratch); gl.deleteFramebuffer(readFb); },
  };
}
