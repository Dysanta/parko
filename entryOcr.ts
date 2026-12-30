import { normalizeReference, validKey } from './vehicleDetails';
import { VEHICLE_CATALOG } from './vehicleCatalog';

export type EntryPhotoKind = 'plate' | 'key' | 'vehicle' | 'vehicle-badge';
export type StoredEntryPhotoKind = 'plate' | 'key';
export type EntryPhotoFailure = 'unavailable' | 'too-large' | 'connection' | 'access' | 'service' | 'invalid'
  | 'no-plate' | 'low-confidence' | 'ambiguous' | 'no-vehicle' | 'no-badge-text' | 'model-unavailable';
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

function catalogText(value: string) {
  return normalizedText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function containsCatalogPhrase(text: string, value: string) {
  const phrase = catalogText(value);
  return !!phrase && ` ${text} `.includes(` ${phrase} `);
}

export function extractVehicleMakeModel(text: string): VehicleRecognition | null {
  const normalized = catalogText(text);
  if (!normalized) return null;

  const makeMatches = VEHICLE_CATALOG
    .filter(({ name }) => containsCatalogPhrase(normalized, name))
    .sort((left, right) => catalogText(right.name).length - catalogText(left.name).length);
  const makeNames = makeMatches.filter((match, index) => !makeMatches.slice(0, index).some((longer) =>
    containsCatalogPhrase(catalogText(longer.name), match.name)));

  let make = makeNames.length === 1 ? makeNames[0] : null;
  let model: string | null = null;
  if (!make && makeNames.length === 0) {
    const modelMatches = VEHICLE_CATALOG.flatMap((item) => item.models
      .filter((candidate) => catalogText(candidate).length >= 3 && containsCatalogPhrase(normalized, candidate))
      .map((candidate) => ({ make: item, model: candidate })))
      .sort((left, right) => catalogText(right.model).length - catalogText(left.model).length);
    const longestLength = catalogText(modelMatches[0]?.model ?? '').length;
    const longestModels = modelMatches.filter(({ model: candidate }) => catalogText(candidate).length === longestLength);
    const matchedMakes = new Map(longestModels.map(({ make: item }) => [item.name, item]));
    if (matchedMakes.size === 1) {
      make = [...matchedMakes.values()][0];
      model = longestModels.find(({ make: item }) => item.name === make?.name)?.model ?? null;
    }
  } else if (make) {
    const modelMatches = make.models
      .filter((candidate) => catalogText(candidate).length >= 2 && containsCatalogPhrase(normalized, candidate))
      .sort((left, right) => catalogText(right).length - catalogText(left).length);
    model = modelMatches[0] ?? null;
  }

  return make ? { makeModel: make.name, model } : null;
}
