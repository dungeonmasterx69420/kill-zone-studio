// Truevision TGA decoder (sky boxes in gfx/env, some HUD pictures).
// Supports image types 1/9 (colour mapped), 2/10 (true colour), 3/11 (grey), uncompressed and RLE,
// 8/15/16/24/32 bits per pixel, bottom-up or top-down, left-to-right or right-to-left.
// Output: RGBA, top row first.

export function decodeTga(bytes: Uint8Array): { width: number; height: number; rgba: Uint8ClampedArray } {
  if (bytes.length < 18) throw new Error('TGA file is too short');
  const idLength = bytes[0];
  const cmapType = bytes[1];
  const imageType = bytes[2];
  const cmapFirst = bytes[3] | (bytes[4] << 8);
  const cmapLength = bytes[5] | (bytes[6] << 8);
  const cmapBits = bytes[7];
  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  const bpp = bytes[16];
  const desc = bytes[17];
  const attrBits = desc & 0x0f;
  const rightToLeft = (desc & 0x10) !== 0;
  const topDown = (desc & 0x20) !== 0;
  if (!width || !height) throw new Error('TGA has zero size');

  const rle = imageType >= 9 && imageType <= 11;
  const base = rle ? imageType - 8 : imageType;
  if (base !== 1 && base !== 2 && base !== 3) throw new Error(`TGA image type ${imageType} is not supported`);

  let p = 18 + idLength;
  // colour map
  let cmap: Uint8Array | null = null;
  if (cmapType === 1) {
    const entryBytes = Math.ceil(cmapBits / 8);
    cmap = new Uint8Array((cmapFirst + cmapLength) * 4);
    for (let i = 0; i < cmapLength; i++) {
      readPixel(bytes, p + i * entryBytes, cmapBits, cmap, (cmapFirst + i) * 4, attrBits);
    }
    p += cmapLength * entryBytes;
  }
  if (base === 1 && !cmap) throw new Error('Colour-mapped TGA without a colour map');

  const pixelBytes = Math.ceil(bpp / 8);
  const n = width * height;
  const linear = new Uint8Array(n * 4); // pixels in file order
  const tmp = new Uint8Array(4);
  const decodeAt = (src: number, dst: number) => {
    if (base === 1) {
      const idx = pixelBytes === 2 ? bytes[src] | (bytes[src + 1] << 8) : bytes[src];
      const o = idx * 4;
      linear[dst] = cmap![o]; linear[dst + 1] = cmap![o + 1]; linear[dst + 2] = cmap![o + 2]; linear[dst + 3] = cmap![o + 3];
    } else if (base === 3) {
      const g = bytes[src];
      linear[dst] = g; linear[dst + 1] = g; linear[dst + 2] = g;
      linear[dst + 3] = bpp === 16 ? bytes[src + 1] : 255;
    } else {
      readPixel(bytes, src, bpp, linear, dst, attrBits);
    }
  };

  if (!rle) {
    if (p + n * pixelBytes > bytes.length) throw new Error('TGA pixel data is cut short');
    for (let i = 0; i < n; i++) decodeAt(p + i * pixelBytes, i * 4);
  } else {
    let i = 0;
    while (i < n) {
      if (p >= bytes.length) throw new Error('TGA RLE data is cut short');
      const h = bytes[p++];
      const count = (h & 0x7f) + 1;
      if (h & 0x80) {
        decodeAt(p, i * 4);
        tmp[0] = linear[i * 4]; tmp[1] = linear[i * 4 + 1]; tmp[2] = linear[i * 4 + 2]; tmp[3] = linear[i * 4 + 3];
        p += pixelBytes;
        for (let k = 1; k < count && i + k < n; k++) {
          const d = (i + k) * 4;
          linear[d] = tmp[0]; linear[d + 1] = tmp[1]; linear[d + 2] = tmp[2]; linear[d + 3] = tmp[3];
        }
        i += count;
      } else {
        for (let k = 0; k < count && i < n; k++, i++) {
          decodeAt(p, i * 4);
          p += pixelBytes;
        }
      }
    }
  }

  // Reorder to top-down, left-to-right.
  const rgba = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    for (let x = 0; x < width; x++) {
      const srcX = rightToLeft ? width - 1 - x : x;
      const s = (srcRow * width + srcX) * 4;
      const d = (y * width + x) * 4;
      rgba[d] = linear[s]; rgba[d + 1] = linear[s + 1]; rgba[d + 2] = linear[s + 2]; rgba[d + 3] = linear[s + 3];
    }
  }
  return { width, height, rgba };
}

/** BGR(A) / 15-16 bit pixel at src -> RGBA at dst. */
function readPixel(b: Uint8Array, src: number, bits: number, out: Uint8Array, dst: number, attrBits: number): void {
  if (bits === 32) {
    out[dst] = b[src + 2]; out[dst + 1] = b[src + 1]; out[dst + 2] = b[src]; out[dst + 3] = b[src + 3];
  } else if (bits === 24) {
    out[dst] = b[src + 2]; out[dst + 1] = b[src + 1]; out[dst + 2] = b[src]; out[dst + 3] = 255;
  } else if (bits === 15 || bits === 16) {
    const v = b[src] | (b[src + 1] << 8);
    const r = (v >> 10) & 31, g = (v >> 5) & 31, bl = v & 31;
    out[dst] = (r << 3) | (r >> 2); out[dst + 1] = (g << 3) | (g >> 2); out[dst + 2] = (bl << 3) | (bl >> 2);
    out[dst + 3] = bits === 16 && attrBits > 0 ? ((v & 0x8000) ? 255 : 0) : 255;
  } else if (bits === 8) {
    out[dst] = b[src]; out[dst + 1] = b[src]; out[dst + 2] = b[src]; out[dst + 3] = 255;
  } else {
    throw new Error(`TGA pixel depth ${bits} is not supported`);
  }
}
