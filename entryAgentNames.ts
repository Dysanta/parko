export type EntryAgentNameRow = { visit_id: string; display_name: string };

export const UNKNOWN_ENTRY_AGENT = 'Agent non renseigné';

export async function readEntryAgentNamesInBatches(
  visitIds: readonly string[],
  readBatch: (visitIds: string[]) => Promise<readonly EntryAgentNameRow[]>,
  batchSize = 250,
) {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('La taille du lot doit être un entier positif.');
  }

  const names = new Map<string, string>();
  for (let offset = 0; offset < visitIds.length; offset += batchSize) {
    const rows = await readBatch(visitIds.slice(offset, offset + batchSize));
    for (const { visit_id, display_name } of rows) names.set(visit_id, display_name);
  }
  return names;
}
