export const DEFAULT_CAPACITY = 200;
export const AISLES = ['A', 'B', 'C'];

export type VehicleDetails = {
  plate?: string;
  entryAt?: string;
  keyNumber?: string | null;
  aisle?: string | null;
  makeModel?: string | null;
  loadingNote?: string | null;
};

export type DetailsForm = { keyNumber: string; aisle: string; makeModel: string; loadingNote: string; plate?: string; entryAt?: string };

export function detailsForm(visit?: VehicleDetails): DetailsForm {
  return {
    keyNumber: visit?.keyNumber ?? '',
    aisle: visit?.aisle ?? '',
    makeModel: visit?.makeModel ?? '',
    loadingNote: visit?.loadingNote ?? '',
    plate: visit?.plate,
    entryAt: visit?.entryAt,
  };
}

export function normalizeReference(value: string) {
  return value.normalize('NFKC').trim().toUpperCase();
}

export function validKey(value: string) {
  return /^[A-Z0-9][A-Z0-9-]{0,31}$/.test(value);
}

export function validParkingPosition(key: string, aisle: string) {
  return validKey(normalizeReference(key)) && AISLES.includes(aisle);
}

export function validLoadingNote(value: string) {
  return /^[A-Z0-9][A-Z0-9./_-]{0,63}$/.test(value);
}
