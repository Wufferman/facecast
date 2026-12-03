/**
 * RGBA → YUV for the video encoder, done here rather than by the browser. The browser's
 * own conversion varies by machine (hardware encoders often convert on the GPU with point-
 * sampled chroma), which makes coloured edges alias and crawl as parts move, and it tags
 * frames as full-range sRGB, which many players show with shifted colours. This converts
 * with BT.709 coefficients into standard video range (16–235 / 16–240) and averages each
 * 2×2 block for the half-resolution chroma of 4:2:0.
 */
export type YuvLayout = 'I420' | 'I444';

export const VIDEO_COLOR_SPACE = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } as const;

// BT.709, 8-bit limited range.
const KR = 0.2126;
const KB = 0.0722;
const KG = 1 - KR - KB;
const YS = 219 / 255;
const CS = 224 / 255;

export function yuvSize(width: number, height: number, layout: YuvLayout) {
  const cw = layout === 'I420' ? (width + 1) >> 1 : width;
  const ch = layout === 'I420' ? (height + 1) >> 1 : height;
  return { size: width * height + 2 * cw * ch, cw, ch };
}

/** Converts straight (non-premultiplied) RGBA pixels; alpha is ignored. */
export function rgbaToYuv(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, layout: YuvLayout, out?: Uint8Array, flipY = false): Uint8Array {
  const { size, cw, ch } = yuvSize(width, height, layout);
  const buf = out && out.length >= size ? out : new Uint8Array(size);
  const uOff = width * height;
  const vOff = uOff + cw * ch;
  // WebGL reads rows bottom-up.
  const row = (y: number) => (flipY ? height - 1 - y : y) * width;
  // Luma for every pixel.
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width, p = row(y) * 4; x < width; x++, i++, p += 4) {
      buf[i] = Math.round(16 + YS * (KR * rgba[p] + KG * rgba[p + 1] + KB * rgba[p + 2]));
    }
  }
  const chroma = (r: number, g: number, b: number, at: number) => {
    const y = KR * r + KG * g + KB * b;
    const u = 128 + (CS * (b - y)) / (2 * (1 - KB));
    const v = 128 + (CS * (r - y)) / (2 * (1 - KR));
    buf[uOff + at] = u < 0 ? 0 : u > 255 ? 255 : Math.round(u);
    buf[vOff + at] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  };
  if (layout === 'I444') {
    for (let y = 0; y < height; y++) {
      for (let x = 0, i = y * width, p = row(y) * 4; x < width; x++, i++, p += 4) chroma(rgba[p], rgba[p + 1], rgba[p + 2], i);
    }
    return buf;
  }
  // 4:2:0 — chroma from the average of each 2×2 block (edge blocks use what exists).
  for (let cy = 0; cy < ch; cy++) {
    const y0 = cy * 2;
    const y1 = Math.min(y0 + 1, height - 1);
    for (let cx = 0; cx < cw; cx++) {
      const x0 = cx * 2;
      const x1 = Math.min(x0 + 1, width - 1);
      const a = (row(y0) + x0) * 4;
      const b = (row(y0) + x1) * 4;
      const c = (row(y1) + x0) * 4;
      const d = (row(y1) + x1) * 4;
      chroma(
        (rgba[a] + rgba[b] + rgba[c] + rgba[d]) / 4,
        (rgba[a + 1] + rgba[b + 1] + rgba[c + 1] + rgba[d + 1]) / 4,
        (rgba[a + 2] + rgba[b + 2] + rgba[c + 2] + rgba[d + 2]) / 4,
        cy * cw + cx,
      );
    }
  }
  return buf;
}
