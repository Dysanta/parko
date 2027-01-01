import type { EntryPhotoKind } from './entryOcr';

export type LocalPhotoKind = 'key' | 'vehicle-badge' | 'vehicle-logo';
export type TextPass = 'frame' | 'full' | 'digits';

export class OcrTimeout extends Error {}

export async function withOcrTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new OcrTimeout()), 15000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// The preview guide and both processing paths use the same coordinates in source pixels.
export function photoFrame(width: number, height: number, kind: EntryPhotoKind) {
  const logo = kind === 'vehicle-logo';
  const ratio = kind === 'key' ? 2.4 : logo ? 1 : 3.5;
  const w = Math.max(1, Math.round(Math.min(width * 0.88, height * ratio * 0.88)));
  const h = Math.max(1, Math.round(w / ratio));
  return { originX: Math.floor((width - w) / 2), originY: Math.floor((height - h) / 2), width: w, height: h };
}

export function enhanceContrast(data: Uint8Array | Uint8ClampedArray | Uint16Array, channels: number) {
  const gray = new Uint8Array(data.length / channels);
  const histogram = new Uint32Array(256);
  for (let i = 0, j = 0; i < gray.length; i++, j += channels) {
    const value = channels < 3 ? data[j] : (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8;
    gray[i] = data instanceof Uint16Array ? value >> 8 : value;
    histogram[gray[i]]++;
  }
  // Ignore isolated highlights. Limit gain so sensor noise does not turn into characters.
  const tail = gray.length * 0.01;
  let low = 0, high = 255;
  for (let n = 0; low < 255 && n + histogram[low] < tail; low++) n += histogram[low];
  for (let n = 0; high > 0 && n + histogram[high] < tail; high--) n += histogram[high];
  const gain = 255 / Math.max(48, high - low);
  const middle = (low + high) / 2;
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.max(0, Math.min(255, Math.round(128 + (gray[i] - middle) * gain)));
  }
  return gray;
}

// A last, suggestion-only pass for dark digits on textured or reflective tags.
// Smooth fine grain before thresholding against the central background. A white
// border prevents a rim or the edge of a neighbouring label joining a digit.
export function keyMask(gray: Uint8Array, width: number, height: number) {
  const filtered = new Uint8Array(gray.length);
  const levels = new Uint32Array(256);
  const left = Math.floor(width * 0.14);
  let samples = 0;
  for (let y = 0; y < height; y++) {
    for (let x = left; x < width - left; x++) {
      const p = y * width + x;
      let sum = 0;
      for (let row = -2; row <= 2; row++) {
        const start = p + row * width;
        for (let dx = -2; dx <= 2; dx++) sum += gray[start + dx] ?? gray[p];
      }
      filtered[p] = sum / 25;
      levels[filtered[p]]++;
      samples++;
    }
  }
  let background = 0;
  for (let n = 0; background < 255 && n + levels[background] < samples * 0.55; background++) n += levels[background];
  const border = Math.round(height * 0.1);
  const pixels = new Uint8Array(width * (height + 2 * border)).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = left; x < width - left; x++) {
      const p = y * width + x;
      if (filtered[p] <= background * 0.65) pixels[p + width * border] = 0;
    }
  }
  return { data: pixels, width, height: height + 2 * border };
}
