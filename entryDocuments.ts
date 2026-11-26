import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CloudRegister } from './cloudRegister';
import { loadLocalRegister, withLocalRegisterWrite } from './localRegister';
import { registerStorageKey } from './registerEnvironment';

export type EntryDocumentKind = 'individual' | 'batch';
export type EntryDocument = {
  number: number;
  kind: EntryDocumentKind;
  issuedAt: string;
  issuedBy: string | null;
  parkingName: string;
  rows: {
    visitId: string;
    plate: string;
    enteredAt: string;
    entryTimeKnown?: boolean;
    keyNumber?: string | null;
    aisle?: string | null;
    makeModel?: string | null;
  }[];
};

type SavedEntryDocument = EntryDocument & { requestId: string };
export const entryDocumentPageSize = 25;
const storageKey = registerStorageKey('@stationnement/entry-documents');

async function readLocalDocuments() {
  return JSON.parse(await AsyncStorage.getItem(storageKey) ?? '[]') as SavedEntryDocument[];
}

function check(error: { code: string; message: string } | null) {
  if (error?.code === 'PGRST205' || error?.code === 'PGRST202' || error?.code === '42P01') {
    throw new Error('Applique la migration Supabase 015 pour utiliser les bons d’entrée.');
  }
  if (error) throw new Error(error.message);
}

export function formatEntryDocumentNumber(number: number) {
  return `BE-${String(number).padStart(6, '0')}`;
}

export async function listEntryDocuments(cloud: CloudRegister | undefined, before?: number, only?: number) {
  if (!cloud) {
    const documents = await readLocalDocuments();
    return documents.filter(({ number }) => (only === undefined || number === only) &&
      (before === undefined || number < before)).reverse().slice(0, entryDocumentPageSize + 1);
  }
  let query = cloud.client.from('parking_entry_documents').select('document').eq('parking_id', cloud.parkingId)
    .order('document_number', { ascending: false }).limit(entryDocumentPageSize + 1);
  if (before !== undefined) query = query.lt('document_number', before);
  if (only !== undefined) query = query.eq('document_number', only);
  const { data, error } = await query;
  check(error);
  return (data ?? []).map(({ document }) => document as EntryDocument);
}

export async function readEntryAssignments(ids: string[], cloud?: CloudRegister) {
  const assignments = new Map<string, number>();
  if (!cloud) {
    const relevant = new Set(ids);
    for (const doc of await readLocalDocuments()) {
      for (const row of doc.rows) if (relevant.has(row.visitId)) assignments.set(row.visitId, doc.number);
    }
    return assignments;
  }
  for (let offset = 0; offset < ids.length; offset += 100) {
    const { data, error } = await cloud.client.from('parking_entry_document_visits')
      .select('visit_id,document_number').eq('parking_id', cloud.parkingId).in('visit_id', ids.slice(offset, offset + 100));
    check(error);
    for (const row of data ?? []) assignments.set(row.visit_id, row.document_number);
  }
  return assignments;
}

export async function issueEntryDocument(requestId: string, kind: EntryDocumentKind, ids: string[],
  cloud?: CloudRegister) {
  if (cloud) {
    const { data, error } = await cloud.client.rpc('issue_parking_entry_document', {
      target_parking: cloud.parkingId, creation_id: requestId, document_kind: kind, selected_visits: ids,
    });
    check(error);
    return data as EntryDocument;
  }
  if ((kind === 'individual' ? ids.length !== 1 : ids.length < 2 || ids.length > 200) || new Set(ids).size !== ids.length) {
    throw new Error('Sélection invalide pour ce bon d’entrée.');
  }
  return withLocalRegisterWrite(async () => {
    const documents = await readLocalDocuments();
    const existing = documents.find((doc) => doc.requestId === requestId);
    if (existing) {
      if (existing.kind !== kind || existing.rows.length !== ids.length ||
        existing.rows.some((row, index) => row.visitId !== ids[index])) {
        throw new Error('Cette demande correspond à un autre bon d’entrée.');
      }
      return existing;
    }
    const selected = new Set(ids);
    const assigned = documents.find((doc) => doc.rows.some((row) => selected.has(row.visitId)));
    if (assigned) throw new Error(`Un véhicule figure déjà sur le bon d’entrée ${formatEntryDocumentNumber(assigned.number)}.`);

    const { vehicles } = await loadLocalRegister();
    const present = new Map(vehicles.filter((visit) => !visit.exitAt).map((visit) => [visit.id, visit]));
    const rows = ids.map((id) => {
      const visit = present.get(id);
      if (!visit) throw new Error('Un véhicule sélectionné a quitté le parking ou a été supprimé.');
      const { plate, entryAt, entryTimeKnown, keyNumber, aisle, makeModel } = visit;
      return {
        visitId: id, plate, enteredAt: entryAt, entryTimeKnown: entryTimeKnown ?? true,
        keyNumber: keyNumber ?? null, aisle: aisle ?? null, makeModel: makeModel ?? null,
      };
    });
    const document: SavedEntryDocument = {
      requestId, kind, rows, issuedAt: new Date().toISOString(), issuedBy: null,
      parkingName: 'Parko', number: (documents.at(-1)?.number ?? 0) + 1,
    };
    await AsyncStorage.setItem(storageKey, JSON.stringify([...documents, document]));
    return document;
  });
}
