import type { EntryPhoto, EntryPhotoKind } from './entryOcr';

export const photoSubjects: Record<EntryPhotoKind, string> = {
  plate: 'la plaque', key: 'le numéro de clé', vehicle: 'le véhicule entier',
  'vehicle-logo': 'le logo', 'vehicle-badge': 'le texte du badge',
};

// Aggregate counters in memory only. Never record OCR text, images or identifiers.
const metrics = new Map<EntryPhotoKind, { reads: number; filled: number; assisted: number; failures: number; ms: number }>();

export function countPhotoRead(kind: EntryPhotoKind, photo: EntryPhoto, ms: number) {
  const row = metrics.get(kind) ?? { reads: 0, filled: 0, assisted: 0, failures: 0, ms: 0 };
  row.reads++;
  row.ms += Math.max(0, ms);
  if (photo.status === 'success') row.filled++;
  else if (photo.suggestions?.length) row.assisted++;
  else row.failures++;
  metrics.set(kind, row);
}

export function photoMetrics() {
  return Array.from(metrics, ([kind, row]) => ({
    subject: photoSubjects[kind], ...row, meanMs: Math.round(row.ms / row.reads),
  }));
}
