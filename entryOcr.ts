import { normalizeReference, validKey } from './vehicleDetails';

export type EntryPhotoKind = 'plate' | 'key' | 'vehicle';
export type StoredEntryPhotoKind = 'plate' | 'key';
export type EntryPhotoFailure = 'unavailable' | 'too-large' | 'connection' | 'access' | 'service' | 'invalid'
  | 'no-plate' | 'low-confidence' | 'ambiguous' | 'no-vehicle' | 'model-unavailable';
export type EntryPhoto = {
  uri: string;
  attempts: number;
  status: 'reading' | 'success' | 'unreadable' | 'manual' | 'error';
  failure?: EntryPhotoFailure;
};
export type EntryPhotos = Partial<Record<EntryPhotoKind, EntryPhoto>>;

export type VehicleRecognition = { makeModel: string; model: string | null };

function normalizedText(text: string) {
  return text.normalize('NFKC').toUpperCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[\p{Pd}−]/gu, '-').replace(/\r\n?/g, '\n');
}

function unique(values: Iterable<string>) {
  const candidates = new Set(values);
  return candidates.size === 1 ? candidates.values().next().value ?? null : null;
}

export function extractPlate(text: string) {
  const separator = '[ \\t]*(?:-[ \\t]*|\\n[ \\t]*)?';
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])([A-Z]{2}${separator}[0-9]{3,4}${separator}[A-Z]{2}|[0-9]{4}${separator}[A-Z]{2}${separator}[0-9]{2})(?![\\p{L}\\p{N}])`,
    'gu',
  );
  return unique(Array.from(normalizedText(text).matchAll(pattern), ([, plate]) => plate.replace(/[^A-Z0-9]/g, '')));
}

export function extractKeyNumber(text: string) {
  const normalized = normalizedText(text);
  const keyLabel = '(?:N(?:UMERO|[°ºO.]|[ \\t]+DE)?[ \\t]*(?:DE[ \\t]+)?CLE(?:[ \\t]+N[°ºO.]?)?|CLE(?:[ \\t]+N[°ºO.]?)?|KEY(?:[ \\t]+(?:NO\\.?|NUMBER))?)';
  const labelPattern = new RegExp(`^[ \\t]*${keyLabel}[ \\t:#\\n-]+([A-Z0-9][A-Z0-9-]{0,31})[ \\t]*$`, 'gm');
  const labeled = Array.from(normalized.matchAll(labelPattern), ([, value]) => normalizeReference(value));
  if (labeled.length) return unique(labeled);
  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  const standalone = lines.length === 1 ? lines[0].replace(/^(?:N[°O.]|#)[ \t:]*/, '') : '';
  return /[0-9]/.test(standalone) && validKey(standalone) ? standalone : null;
}
