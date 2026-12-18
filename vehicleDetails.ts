export const DEFAULT_CAPACITY = 200;
export const AISLES = ['A', 'B', 'C'];
export const VEHICLE_MAKES = [
  'Acura', 'Alfa Romeo', 'Aston Martin', 'Audi', 'BAIC', 'Bentley', 'BMW', 'BYD', 'Cadillac', 'Changan',
  'Chery', 'Chevrolet', 'Chrysler', 'Citroën', 'Cupra', 'Dacia', 'Daewoo', 'Daihatsu', 'Dodge', 'Dongfeng',
  'DS Automobiles', 'Fiat', 'Ford', 'Foton', 'GAC', 'Geely', 'Genesis', 'GMC', 'Great Wall', 'Haval', 'Honda',
  'Hyundai', 'Infiniti', 'Isuzu', 'Iveco', 'JAC', 'Jaguar', 'Jeep', 'Jetour', 'Kia', 'Lamborghini', 'Lancia',
  'Land Rover', 'Lexus', 'Lincoln', 'Lotus', 'Mahindra', 'Maserati', 'Mazda', 'McLaren', 'Mercedes-Benz', 'MG',
  'Mini', 'Mitsubishi', 'Nissan', 'Opel', 'Peugeot', 'Polestar', 'Porsche', 'Proton', 'Renault', 'Rolls-Royce',
  'Rover', 'Saab', 'Seat', 'Škoda', 'Smart', 'SsangYong', 'Subaru', 'Suzuki', 'Tata', 'Tesla', 'Toyota',
  'Vauxhall', 'VinFast', 'Volkswagen', 'Volvo', 'Wuling',
];

export type VehicleDetails = {
  plate?: string;
  entryAt?: string;
  keyNumber?: string | null;
  aisle?: string | null;
  makeModel?: string | null;
  loadingNote?: string | null;
};

export type DetailsForm = { keyNumber: string; aisle: string; makeModel: string; model: string; loadingNote: string; plate?: string; entryAt?: string };

export function detailsForm(visit?: VehicleDetails): DetailsForm {
  const [makeModel = '', ...modelParts] = (visit?.makeModel ?? '').split(' · ');
  return {
    keyNumber: visit?.keyNumber ?? '',
    aisle: visit?.aisle ?? '',
    makeModel,
    model: modelParts.join(' · '),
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
