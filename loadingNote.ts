import type { Vehicle } from './cloudRegister';

export type LoadingVehicle = { plate: string; makeModel: string };
export type LoadingNote = {
  reference: string;
  lot: string;
  pickupDate: string;
  pickupLocation: string;
  transport: string;
  vehicles: LoadingVehicle[];
};
export type ReleaseRow = LoadingVehicle & { aisle: string; keyNumber: string; visitId: string };
export type ReleaseDocument = Omit<LoadingNote, 'vehicles' | 'pickupLocation'> & {
  pickupLocation?: string;
  confirmedAt?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  number: number;
  rows: ReleaseRow[];
};

export function formatReleaseNumber(number: number) {
  return String(number).padStart(6, '0');
}

export function confirmationDateInput(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function parseConfirmationDateInput(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) throw new Error('Saisis la date au format AAAA-MM-JJ HH:MM ou AAAA-MM-JJ HH:MM:SS.');
  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0'] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const date = new Date(year, month - 1, day, hour, minute, second);
  if (year < 1000 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
    date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) {
    throw new Error('La date ou l’heure saisie n’est pas valide sur cet appareil.');
  }
  return date.toISOString();
}

export function releaseConfirmationDate(document: ReleaseDocument, visits: ReadonlyMap<string, Vehicle>) {
  if (document.cancelledAt) return undefined;
  if (document.confirmedAt) return document.confirmedAt;
  let latest: string | undefined;
  for (const { visitId } of document.rows) {
    const visit = visits.get(visitId);
    if (!visit?.exitAt || visit.loadingNote !== document.reference) return undefined;
    if (!latest || Date.parse(visit.exitAt) > Date.parse(latest)) latest = visit.exitAt;
  }
  return latest;
}

export function indexVisitsByPlate(registry: Vehicle[]) {
  const index = new Map<string, Vehicle[]>();
  for (const visit of registry) {
    const matches = index.get(visit.plate);
    if (matches) matches.push(visit);
    else index.set(visit.plate, [visit]);
  }
  return index;
}

export function matchLoadingNote(note: LoadingNote, registry: ReadonlyMap<string, Vehicle[]>) {
  return note.vehicles.map((vehicle) => {
    const samePlate = registry.get(vehicle.plate) ?? [];
    const assigned = samePlate.filter((visit) => visit.loadingNote === note.reference);
    const matches = assigned.length ? assigned : samePlate.filter((visit) => !visit.exitAt && !visit.loadingNote);
    const [match] = matches;
    if (matches.length > 1) return { vehicle, error: 'Plusieurs séjours correspondent à ce bon.' };
    if (!match) {
      const presentVisits = samePlate.filter((visit) => !visit.exitAt);
      const error = samePlate.length === 0 ? 'Véhicule jamais entré dans le registre.'
        : presentVisits.length === 0 ? 'Véhicule déjà sorti du parking.'
          : 'Véhicule déjà associé à un autre bon de sortie.';
      return { vehicle, error, removable: true };
    }
    if (!match.aisle || !match.keyNumber) return { vehicle, error: 'Allée ou numéro de clé à compléter.' };
    return { vehicle, row: { ...vehicle, aisle: match.aisle, keyNumber: match.keyNumber, visitId: match.id } };
  });
}

export function sameLoadingNote(note: LoadingNote, document: ReleaseDocument) {
  return note.reference === document.reference && note.lot === document.lot &&
    note.pickupDate === document.pickupDate && note.transport === document.transport &&
    (!note.pickupLocation || !document.pickupLocation || note.pickupLocation === document.pickupLocation) &&
    note.vehicles.length === document.rows.length &&
    note.vehicles.every((vehicle, index) =>
      vehicle.plate === document.rows[index].plate && vehicle.makeModel === document.rows[index].makeModel);
}
