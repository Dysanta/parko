import AsyncStorage from '@react-native-async-storage/async-storage';

// Pinned snapshot so records and picker options remain reproducible across app releases.
export const VEHICLE_CATALOG_VERSION = '2026.11.15';
const CATALOG_URL = `https://cdn.jsdelivr.net/gh/vehiclesdb/vehiclesdb@v${VEHICLE_CATALOG_VERSION}/dist/vehicles.json`;
const CACHE_KEY = `parko.vehicle-catalog.${VEHICLE_CATALOG_VERSION}`;

export type VehicleMake = { name: string; models: string[] };
type CatalogPayload = { makes?: Array<{ name?: unknown; models?: unknown }> };

function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 100 ? name : null;
}

function normalizeCatalog(payload: CatalogPayload): VehicleMake[] {
  if (!Array.isArray(payload.makes)) throw new Error('Format du catalogue invalide.');
  const makes = new Map<string, Set<string>>();
  for (const row of payload.makes) {
    const make = cleanName(row?.name);
    if (!make || !Array.isArray(row.models)) continue;
    const models = makes.get(make) ?? new Set<string>();
    for (const item of row.models) {
      // vehicles.json publishes model objects; accepting strings keeps cached snapshots tolerant.
      const model = cleanName(typeof item === 'string' ? item : (item as { name?: unknown })?.name);
      if (model) models.add(model);
    }
    makes.set(make, models);
  }
  const result = Array.from(makes, ([name, models]) => ({ name, models: [...models].sort((a, b) => a.localeCompare(b)) }))
    .filter((make) => make.models.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!result.length) throw new Error('Le catalogue ne contient aucun modèle.');
  return result;
}

export async function loadVehicleCatalog(): Promise<VehicleMake[]> {
  const cached = await AsyncStorage.getItem(CACHE_KEY).catch(() => null);
  if (cached) {
    try { return normalizeCatalog(JSON.parse(cached) as CatalogPayload); } catch { /* refresh invalid cache */ }
  }
  const response = await fetch(CATALOG_URL);
  if (!response.ok) throw new Error(`Catalogue indisponible (${response.status}).`);
  const raw: unknown = await response.json();
  const catalog = normalizeCatalog(raw as CatalogPayload);
  await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ makes: catalog.map(({ name, models }) => ({ name, models })) })).catch(() => {});
  return catalog;
}
