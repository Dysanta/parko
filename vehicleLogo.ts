import { toUint8Array } from 'js-base64';
import signatures from './vehicleLogos.json';
import type { PhotoResult } from './entryOcr';

export const LOGO_SIZE = 112;
const templates = signatures.map(({ name, points }) => {
  const bytes = toUint8Array(points);
  const values = new Float32Array(bytes.length / 3 * 4);
  const radius = (i: number) => Math.hypot(bytes[i] - 47.5, bytes[i + 1] - 47.5);
  const order = Array.from({ length: bytes.length / 3 }, (_, i) => i * 3).sort((a, b) => radius(a) - radius(b));
  let inner = 0;
  for (let k = 0; k < order.length; k++) {
    const i = order[k], j = k * 4;
    if (radius(i) < 28) inner++;
    values[j] = (bytes[i] - 47.5) / 96;
    values[j + 1] = (bytes[i + 1] - 47.5) / 96;
    values[j + 2] = Math.cos(bytes[i + 2] * Math.PI / 128);
    values[j + 3] = Math.sin(bytes[i + 2] * Math.PI / 128);
  }
  return { name, values, inner };
});

// Match the orientation of gradients on each contour, independent of colour and polarity.
// Normalise the surrounding edges before comparison so reflections do not dominate.
export function readVehicleLogo(gray: Uint8Array): PhotoResult {
  const n = LOGO_SIZE;
  if (gray.length !== n * n) return { detected: null, failure: 'invalid' };
  const dx = new Float32Array(gray.length);
  const dy = new Float32Array(gray.length);
  let edges = 0;
  for (let y = 2; y < n - 2; y++) {
    for (let x = 2; x < n - 2; x++) {
      const p = y * n + x;
      const gx = gray[p + 2] + gray[p + 1] - gray[p - 1] - gray[p - 2];
      const gy = gray[p + n * 2] + gray[p + n] - gray[p - n] - gray[p - n * 2];
      const magnitude = Math.sqrt(gx * gx + gy * gy);
      if (magnitude < 32) continue;
      edges++;
      const scale = 1 / Math.max(95, magnitude);
      dx[p] = gx * scale;
      dy[p] = gy * scale;
    }
  }
  if (edges < 120 || edges > gray.length * 0.72) return { detected: null, failure: 'no-logo' };
  const scores = new Map<string, number>();
  for (const { name, values, inner } of templates) {
    let best = 0;
    for (let size = 42; size <= 106; size += 4) {
      const reach = Math.min(8, (n - size) / 2);
      for (let oy = -reach; oy <= reach; oy += reach / 4) {
        for (let ox = -reach; ox <= reach; ox += reach / 4) {
          let score = 0;
          for (let i = 0; i < values.length; i += 4) {
            // An outer chrome ring alone does not distinguish circular badges.
            if (i === inner * 4 && score < inner * 0.25) break;
            const x = Math.floor(n / 2 + ox + values[i] * size);
            const y = Math.floor(n / 2 + oy + values[i + 1] * size);
            const p = y * n + x;
            const alignment = dx[p] * values[i + 2] + dy[p] * values[i + 3];
            score += (i < inner * 4 ? 2 : 1) * alignment * alignment;
          }
          best = Math.max(best, score / (values.length / 4 + inner));
        }
      }
    }
    scores.set(name, Math.max(scores.get(name) ?? 0, best));
  }
  const matches = Array.from(scores, ([name, score]) => ({ name, score })).sort((a, b) => b.score - a.score);
  const top = matches[0];
  if (top.score < 0.55) return { detected: null, failure: 'no-logo' };
  const suggestions = matches.filter((m) => m.score >= top.score - 0.09).slice(0, 3)
    .map(({ name }) => ({ makeModel: name, model: null }));
  if (top.score < 0.72 || suggestions.length > 1) {
    return { detected: null, failure: 'low-confidence', suggestions };
  }
  return { detected: suggestions[0] };
}
