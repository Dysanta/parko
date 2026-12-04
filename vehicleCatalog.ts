import snapshot from './vehicleCatalog.json';

export const VEHICLE_CATALOG_VERSION = '2026.11.15';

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
      const model = cleanName(typeof item === 'string' ? item : (item as { name?: unknown })?.name);
      if (model) models.add(model);
    }
    makes.set(make, models);
  }
  const result = Array.from(makes, ([name, models]) => ({ name, models: [...models].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!result.length) throw new Error('Le catalogue ne contient aucune marque.');
  return result;
}

// Bundled locally so the make/model picker works without a third-party network request.
export const VEHICLE_CATALOG = normalizeCatalog(snapshot as CatalogPayload);
