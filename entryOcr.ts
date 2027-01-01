import { validKey, VEHICLE_MAKES } from './vehicleDetails';
import { VEHICLE_CATALOG } from './vehicleCatalog';

export type EntryPhotoKind = 'plate' | 'key' | 'vehicle' | 'vehicle-logo' | 'vehicle-badge';
export type StoredEntryPhotoKind = 'plate' | 'key';
export type EntryPhotoFailure = 'unavailable' | 'too-large' | 'connection' | 'access' | 'service' | 'invalid'
  | 'no-plate' | 'low-confidence' | 'ambiguous' | 'no-vehicle' | 'no-badge-text' | 'model-unavailable'
  | 'no-logo' | 'no-key' | 'ocr-unavailable' | 'timeout' | 'rate-limit' | 'provider-access';
export type EntryPhoto = {
  uri: string | null;
  attempts: number;
  status: 'reading' | 'success' | 'unreadable' | 'error';
  failure?: EntryPhotoFailure;
  suggestions?: PhotoValue[];
  needsConfirmation?: boolean;
};
export type EntryPhotos = Partial<Record<EntryPhotoKind, EntryPhoto>>;

export type PhotoValue = string | VehicleRecognition;
export type PhotoResult = { detected: PhotoValue | null; suggestions?: PhotoValue[]; failure?: EntryPhotoFailure };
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

// A key is an identifier. In particular, leading zeroes are significant.
export function readKeyTag(text: string): PhotoResult {
  const labeled = new Set<string>();
  const bare = new Set<string>();
  const prefix = /^(?:(?:N(?:UMERO|[°O.]?)\s*(?:DE\s+)?)?CLE|KEY)(?:\s*(?:NUMBER|N[°O.]?))?(?=[\s:#-]|\d|$)[\s:#-]*|^(?:N(?:UMERO|[°O.]?)|#)(?=[\s:#-]|\d)[\s:#-]*/;
  let nextIsKey = false;
  const lines = normalizedText(text).split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const value = line.replace(prefix, '');
    const explicit: boolean = value !== line || nextIsKey;
    nextIsKey = !value && explicit;
    if (!value || extractPlate(value)) continue;
    const tokens = /^(?:\d\s+)+\d$/.test(value) ? [value.replace(/\s/g, '')] : value.split(/\s+/);
    if (!explicit && tokens.length > 3) continue;
    for (const token of tokens) {
      if (!validKey(token) || !/\d/.test(token)) continue;
      if (!explicit && !/^(?:[A-Z]{0,2}-?)?\d{1,6}[A-Z]?$/.test(token)
        && !/^[OIL0-9]{1,6}$/.test(token)) continue;
      (explicit ? labeled : bare).add(token);
    }
  }
  if (!labeled.size && (bare.size > 3 || lines.length > 6 || extractPlate(text))) return { detected: null, failure: 'no-key' };
  const keys = [...(labeled.size ? labeled : bare)];
  if (!keys.length) return { detected: null, failure: 'no-key' };
  // Never silently change an alphanumeric key (O07 vs 007, I2 vs 12).
  const options = new Set(keys);
  for (const key of keys) {
    if (/^[OIL0-9]+$/.test(key)) options.add(key.replace(/O/g, '0').replace(/[IL]/g, '1'));
  }
  if (options.size > 1) return { detected: null, failure: 'ambiguous', suggestions: [...options].slice(0, 5) };
  return { detected: keys[0] };
}

export function extractKeyNumber(text: string) {
  return readKeyTag(text).detected;
}

function catalogText(value: string) {
  return normalizedText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const makeAliases = new Map([
  ['VW', 'Volkswagen'], ['V W', 'Volkswagen'], ['MERCEDES', 'Mercedes-Benz'],
  ['MERCEDESBENZ', 'Mercedes-Benz'], ['BENZ', 'Mercedes-Benz'], ['B M W', 'BMW'],
  ['LANDROVER', 'Land Rover'], ['ALFAROMEO', 'Alfa Romeo'],
]);
const carMakes = new Set(VEHICLE_MAKES.map(catalogText));
const makes = new Map(VEHICLE_CATALOG.map(({ name }) => [catalogText(name), name]));
const models = new Map<string, VehicleRecognition[]>();
let longestPhrase = 1;
for (const [alias, name] of makeAliases) makes.set(alias, name);

function indexModels() {
  if (models.size) return;
  for (const { name, models: names } of VEHICLE_CATALOG) {
    for (const model of names) {
      const key = catalogText(model);
      if (key.length < 2 || key === catalogText(name)) continue;
      longestPhrase = Math.max(longestPhrase, key.split(' ').length);
      const list = models.get(key) ?? [];
      if (!list.some((item) => item.makeModel === name)) list.push({ makeModel: name, model });
      models.set(key, list);
    }
  }
}

export function canonicalMake(name: string) {
  return makes.get(catalogText(name)) ?? name.trim();
}

export function vehicleValue(make: unknown, model: unknown): VehicleRecognition | null {
  if (typeof make !== 'string' || (model != null && typeof model !== 'string')) return null;
  const makeModel = canonicalMake(make);
  const value = model?.trim() || null;
  if (!makeModel || [makeModel, value].filter(Boolean).join(' · ').length > 100) return null;
  return { makeModel, model: value };
}

export function readVehicleBadge(text: string, selectedMake = '', logoOnly = false): PhotoResult {
  const words = catalogText(text).split(' ').filter(Boolean).slice(0, 40);
  if (!words.length) return { detected: null, failure: 'no-badge-text' };
  indexModels();
  const explicit = new Set<string>();
  const remaining: string[] = [];
  // Consume complete make names before looking for models (e.g. Mercedes-Benz).
  for (let i = 0; i < words.length;) {
    let matched = false;
    for (let count = Math.min(5, words.length - i); count > 0; count--) {
      const key = words.slice(i, i + count).join(' ');
      const make = makes.get(key);
      if (!make || /^\d+$/.test(key) || key.length < 2) continue;
      if (models.has(key) && !carMakes.has(catalogText(make)) && !makeAliases.has(key)) continue;
      explicit.add(make);
      i += count;
      matched = true;
      break;
    }
    if (!matched) remaining.push(words[i++]);
  }
  const preferred = canonicalMake(selectedMake);
  const choices: VehicleRecognition[] = [];
  // Reflections on a symbol sometimes look like a two-character model.
  // Only explicit make lettering can complement the contour matcher.
  for (let i = 0; !logoOnly && i < remaining.length;) {
    let found = false;
    for (let count = Math.min(longestPhrase, remaining.length - i); count > 0; count--) {
      const key = remaining.slice(i, i + count).join(' ');
      const compact = /^[A-Z]{1,2} \d{1,3}$/.test(key) ? key.replace(' ', '') : key;
      let matches = models.get(compact) ?? [];
      if (explicit.size) matches = matches.filter((match) => explicit.has(match.makeModel));
      else if (preferred && matches.some((match) => match.makeModel === preferred)) {
        matches = matches.filter((match) => match.makeModel === preferred);
      } else if (key.length < 3 && !/\d/.test(key)) continue;
      if (!matches.length) continue;
      choices.push(...matches);
      i += count;
      found = true;
      break;
    }
    if (!found) i++;
  }
  for (const makeModel of explicit) {
    if (!choices.some((match) => match.makeModel === makeModel)) choices.push({ makeModel, model: null });
  }
  const candidates = [...new Set(choices)].sort((a, b) =>
    Number(carMakes.has(catalogText(b.makeModel))) - Number(carMakes.has(catalogText(a.makeModel))));
  if (candidates.length === 1) return { detected: candidates[0] };
  if (candidates.length > 1) return { detected: null, failure: 'ambiguous', suggestions: candidates.slice(0, 5) };
  return { detected: null, failure: 'no-badge-text' };
}

export function extractVehicleMakeModel(text: string, selectedMake = '') {
  return readVehicleBadge(text, selectedMake).detected;
}
