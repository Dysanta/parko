import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CloudRegister, Vehicle } from './cloudRegister';
import {
  formatReleaseNumber, indexVisitsByPlate, matchLoadingNote, releaseConfirmationDate, sameLoadingNote,
  type LoadingNote, type ReleaseDocument,
} from './loadingNote';
import { loadLocalRegister, STORAGE_KEY, withLocalRegisterWrite } from './localRegister';
import { registerStorageKey } from './registerEnvironment';

const documentKey = registerStorageKey('@stationnement/exit-documents');
const loadingDocumentKey = registerStorageKey('@stationnement/loading-documents');
const releaseSequenceKey = registerStorageKey('@stationnement/exit-document-sequence');
const reservationVersionKey = registerStorageKey('@stationnement/exit-reservations-v1');
const releasePageSize = 25;
let releaseWrite = Promise.resolve();

export type SavedLoadingDocument = { document: LoadingNote; exitDocumentNumber: number | null; updatedAt?: string };

export function withLocalReleaseWrite<T>(write: () => Promise<T>) {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(documentKey, write);
  }
  const result = releaseWrite.then(write);
  releaseWrite = result.then(() => {}, () => {});
  return result;
}

async function localDocuments() {
  const stored = await AsyncStorage.getItem(documentKey);
  return stored ? JSON.parse(stored) as ReleaseDocument[] : [];
}

async function latestLocalReleaseNumber(documents: ReleaseDocument[]) {
  const saved = Number(await AsyncStorage.getItem(releaseSequenceKey));
  const lastRemoved = Number.isSafeInteger(saved) && saved > 0 ? saved : 0;
  return documents.reduce((max, item) => Math.max(max, item.number), lastRemoved);
}

async function migrateLocalDocuments() {
  const documents = await localDocuments();
  if (await AsyncStorage.getItem(reservationVersionKey)) return documents;

  const { vehicles } = await withLocalRegisterWrite(loadLocalRegister);
  const visits = new Map(vehicles.map((visit) => [visit.id, visit]));
  const reserved = new Set<string>();
  const cancelledAt = new Date().toISOString();
  const migrated = [...documents].sort((left, right) => left.number - right.number).map((document) => {
    if (document.cancelledAt) return document;
    const confirmedAt = releaseConfirmationDate(document, visits);
    if (confirmedAt) return { ...document, confirmedAt };
    if (document.rows.some(({ visitId }) => {
      const visit = visits.get(visitId);
      return !visit || reserved.has(visitId) ||
        ((!!visit.exitAt || !!visit.loadingNote) && visit.loadingNote !== document.reference);
    })) {
      return {
        ...document, cancelledAt,
        cancellationReason: 'Véhicule déjà affecté à un autre bon ou séjour indisponible.',
      };
    }
    for (const { visitId } of document.rows) reserved.add(visitId);
    return document;
  });
  if (migrated.length) await AsyncStorage.setItem(documentKey, JSON.stringify(migrated));
  await AsyncStorage.setItem(reservationVersionKey, '1');
  return migrated;
}

function checkReleaseRead(error: { code: string; message: string } | null) {
  if (error?.code === 'PGRST205' || error?.code === '42P01') {
    throw new Error('Applique la migration Supabase 006 pour accéder aux bons partagés.');
  }
  if (error?.code === '42703') {
    throw new Error('Applique la migration Supabase 010 pour accéder aux bons par référence.');
  }
  if (error) throw new Error(error.message);
}

export async function listReleaseDocuments(cloud?: CloudRegister, before?: number) {
  let documents: ReleaseDocument[];
  if (cloud) {
    let query = cloud.client.from('parking_exit_documents').select('document')
      .eq('parking_id', cloud.parkingId).order('document_number', { ascending: false })
      .limit(releasePageSize + 1);
    if (before !== undefined) query = query.lt('document_number', before);
    const { data, error } = await query;
    checkReleaseRead(error);
    documents = (data ?? []).map(({ document }) => document as ReleaseDocument);
  } else {
    documents = (await withLocalReleaseWrite(migrateLocalDocuments)).filter(({ number }) => before === undefined || number < before)
      .sort((left, right) => right.number - left.number);
  }
  return {
    documents: documents.slice(0, releasePageSize),
    next: documents.length > releasePageSize ? documents[releasePageSize - 1].number : undefined,
  };
}

function checkLoadingDocumentRead(error: { code: string; message: string } | null) {
  if (error?.code === 'PGRST205' || error?.code === '42P01') {
    throw new Error('Applique la migration Supabase 017 pour accéder aux bons de chargement.');
  }
  if (error) throw new Error(error.message);
}

export async function listLoadingDocuments(cloud?: CloudRegister): Promise<SavedLoadingDocument[]> {
  if (!cloud) {
    return withLocalReleaseWrite(async () => {
      const stored = await AsyncStorage.getItem(loadingDocumentKey);
      const documents = stored ? JSON.parse(stored) as SavedLoadingDocument[] : [];
      const references = new Set(documents.map((item) => item.document.reference));
      const legacy = (await migrateLocalDocuments()).filter((item) => !references.has(item.reference)).map((item) => ({
        document: {
          reference: item.reference,
          lot: item.lot,
          pickupDate: item.pickupDate,
          pickupLocation: item.pickupLocation ?? '',
          transport: item.transport,
          vehicles: item.rows.map(({ plate, makeModel }) => ({ plate, makeModel })),
        },
        exitDocumentNumber: item.number,
      }));
      const combined = [...legacy, ...documents];
      if (legacy.length) await AsyncStorage.setItem(loadingDocumentKey, JSON.stringify(combined));
      return combined;
    });
  }
  const documents: SavedLoadingDocument[] = [];
  const pageSize = 250;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await cloud.client.from('parking_loading_documents')
      .select('document,exit_document_number,updated_at').eq('parking_id', cloud.parkingId)
      .order('updated_at', { ascending: false }).range(offset, offset + pageSize - 1);
    checkLoadingDocumentRead(error);
    documents.push(...(data ?? []).map((row) => ({
      document: row.document as LoadingNote,
      exitDocumentNumber: row.exit_document_number as number | null,
      updatedAt: row.updated_at as string,
    })));
    if ((data?.length ?? 0) < pageSize) return documents;
  }
}

export async function saveLoadingDocument(note: LoadingNote, cloud?: CloudRegister) {
  if (cloud) {
    const { data, error } = await cloud.client.rpc('save_parking_loading_document', {
      target_parking: cloud.parkingId,
      loading: note,
    });
    if (error?.code === 'PGRST202') {
      throw new Error('Applique la migration Supabase 017 pour enregistrer les bons de chargement.');
    }
    if (error) throw new Error(error.message);
    return data as SavedLoadingDocument;
  }
  return withLocalReleaseWrite(async () => {
    const stored = await AsyncStorage.getItem(loadingDocumentKey);
    const documents = stored ? JSON.parse(stored) as SavedLoadingDocument[] : [];
    const previous = documents.find((item) => item.document.reference === note.reference);
    if (previous?.exitDocumentNumber && JSON.stringify(previous.document) !== JSON.stringify(note)) {
      throw new Error('Ce bon de chargement est déjà associé à un bon de sortie et ne peut plus être modifié.');
    }
    const saved = { document: note, exitDocumentNumber: previous?.exitDocumentNumber ?? null, updatedAt: new Date().toISOString() };
    await AsyncStorage.setItem(loadingDocumentKey, JSON.stringify([
      saved,
      ...documents.filter((item) => item.document.reference !== note.reference),
    ]));
    return saved;
  });
}

export async function findLoadingDocumentsForFilter(query: string, cloud?: CloudRegister) {
  const normalizedQuery = query.normalize('NFKC').trim().toUpperCase();
  if (!normalizedQuery) return [];
  const documents = await listLoadingDocuments(cloud);
  return documents.filter((item) => item.document.reference === normalizedQuery ||
    (/^\d+$/.test(normalizedQuery) && item.exitDocumentNumber === Number(normalizedQuery)));
}

export async function markLoadingDocumentExitCreated(reference: string, number: number, document?: LoadingNote) {
  await withLocalReleaseWrite(async () => {
    const stored = await AsyncStorage.getItem(loadingDocumentKey);
    if (!stored) return;
    const documents = JSON.parse(stored) as SavedLoadingDocument[];
    await AsyncStorage.setItem(loadingDocumentKey, JSON.stringify(documents.map((item) =>
      item.document.reference === reference
        ? { ...item, document: document ?? item.document, exitDocumentNumber: number, updatedAt: new Date().toISOString() }
        : item,
    )));
  });
}

export async function readReleaseDocument(reference: string | number, cloud?: CloudRegister) {
  const byNumber = typeof reference === 'number';
  if (!cloud) return (await withLocalReleaseWrite(migrateLocalDocuments)).find((document) => byNumber ? document.number === reference
    : document.reference === reference && !document.cancelledAt);
  const query = cloud.client.from('parking_exit_documents').select('document')
    .eq('parking_id', cloud.parkingId);
  const { data, error } = await (byNumber ? query.eq('document_number', reference)
    : query.eq('reference', reference).is('cancelled_at', null)).maybeSingle();
  checkReleaseRead(error);
  return data ? data.document as ReleaseDocument : undefined;
}

export async function confirmCloudRelease(number: number, cloud: CloudRegister): Promise<string> {
  const { data, error } = await cloud.client.rpc('confirm_parking_exit_document', {
    target_parking: cloud.parkingId, release_number: number,
    device_at: null,
  });
  if (error?.code === 'PGRST202') {
    throw new Error('Applique la migration Supabase 010 pour valider les enlèvements.');
  }
  if (error) throw new Error(error.message);
  return data;
}

export async function changeReleaseConfirmationDate(number: number, confirmedAt: string, cloud?: CloudRegister) {
  const timestamp = Date.parse(confirmedAt);
  if (!Number.isFinite(timestamp)) throw new Error('La date d’enlèvement est invalide.');
  if (cloud) {
    const { data, error } = await cloud.client.rpc('update_parking_exit_confirmation_date', {
      target_parking: cloud.parkingId, release_number: number, new_confirmed_at: new Date(timestamp).toISOString(),
    });
    if (error?.code === 'PGRST202') {
      throw new Error('Applique la migration Supabase 018 pour corriger la date d’un enlèvement validé.');
    }
    if (error) throw new Error(error.message);
    return data as string;
  }

  let updatedAt = new Date(timestamp).toISOString();
  await withLocalRelease(number, async (saved, documents) => {
    const currentConfirmedAt = releaseConfirmationDate(saved, new Map(
      (await withLocalRegisterWrite(loadLocalRegister)).vehicles.map((visit) => [visit.id, visit]),
    ));
    if (!currentConfirmedAt) throw new Error('Cet enlèvement n’a pas encore été validé.');

    await withLocalRegisterWrite(async () => {
      const { vehicles } = await loadLocalRegister();
      const ids = new Set(saved.rows.map((row) => row.visitId));
      const visits = vehicles.filter((visit) => ids.has(visit.id));
      if (!ids.size || ids.size !== saved.rows.length || visits.length !== ids.size ||
        visits.some((visit) => !visit.exitAt || visit.loadingNote !== saved.reference)) {
        throw new Error('Les véhicules du bon ne correspondent plus à des sorties validées.');
      }
      const latestEntry = Math.max(...visits.map((visit) => Date.parse(visit.entryAt)));
      if (timestamp < latestEntry) {
        throw new Error('La date de sortie ne peut pas être antérieure à l’entrée la plus récente du bon.');
      }
      const original = await AsyncStorage.getItem(STORAGE_KEY);
      const updatedVehicles = vehicles.map((visit) => ids.has(visit.id)
        ? { ...visit, exitAt: updatedAt, exitTimeKnown: true }
        : visit);
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updatedVehicles));
      const updatedDocument = { ...saved, confirmedAt: updatedAt };
      try {
        await AsyncStorage.setItem(documentKey, JSON.stringify(documents.map((item) =>
          item.number === number ? updatedDocument : item,
        )));
      } catch (error) {
        if (original !== null) await AsyncStorage.setItem(STORAGE_KEY, original);
        throw error;
      }
    });
  });
  return updatedAt;
}

export async function withLocalRelease(number: number, operation: (document: ReleaseDocument, documents: ReleaseDocument[]) => Promise<void>) {
  return withLocalReleaseWrite(async () => {
    const documents = await migrateLocalDocuments();
    const document = documents.find((item) => item.number === number);
    if (!document || document.cancelledAt) throw new Error('Ce bon de sortie est introuvable ou annulé.');
    await operation(document, documents);
  });
}

export async function cancelReleaseDocument(document: ReleaseDocument, cloud?: CloudRegister) {
  if (cloud) {
    const { data, error } = await cloud.client.rpc('cancel_parking_exit_document', {
      target_parking: cloud.parkingId, release_number: document.number,
    });
    if (error?.code === 'PGRST202') throw new Error('Applique la migration Supabase 010 pour annuler les bons.');
    if (error) throw new Error(error.message);
    return data as ReleaseDocument;
  }
  let cancelled = document;
  await withLocalRelease(document.number, async (saved, documents) => {
    const { vehicles } = await withLocalRegisterWrite(loadLocalRegister);
    if (releaseConfirmationDate(saved, new Map(vehicles.map((visit) => [visit.id, visit])))) {
      throw new Error('Cet enlèvement est déjà validé.');
    }
    cancelled = { ...saved, cancelledAt: new Date().toISOString() };
    await AsyncStorage.setItem(documentKey, JSON.stringify(documents.map((item) =>
      item.number === cancelled.number ? cancelled : item,
    )));
  });
  return cancelled;
}

export async function deleteReleaseDocument(number: number, cloud?: CloudRegister) {
  if (cloud) {
    const { error } = await cloud.client.rpc('delete_parking_exit_document', {
      target_parking: cloud.parkingId, release_number: number,
    });
    if (error?.code === 'PGRST202') throw new Error('Applique la migration Supabase 012 pour supprimer un bon.');
    if (error) throw new Error(error.message);
    return;
  }
  await withLocalReleaseWrite(async () => {
    const documents = await migrateLocalDocuments();
    const document = documents.find((item) => item.number === number);
    if (!document) return;
    const { vehicles } = await withLocalRegisterWrite(loadLocalRegister);
    if (document.confirmedAt || releaseConfirmationDate(document, new Map(vehicles.map((visit) => [visit.id, visit])))) {
      throw new Error('Cet enlèvement est déjà validé.');
    }
    // Persist the high-water mark before deleting a document so its number cannot be reissued.
    await AsyncStorage.setItem(releaseSequenceKey, String(await latestLocalReleaseNumber(documents)));
    await AsyncStorage.setItem(documentKey, JSON.stringify(documents.filter((item) => item.number !== number)));
    const loadingStored = await AsyncStorage.getItem(loadingDocumentKey);
    if (loadingStored) {
      const loadingDocuments = JSON.parse(loadingStored) as SavedLoadingDocument[];
      await AsyncStorage.setItem(loadingDocumentKey, JSON.stringify(loadingDocuments.map((item) =>
        item.exitDocumentNumber === number ? { ...item, exitDocumentNumber: null } : item,
      )));
    }
  });
}

export async function assertLocalVisitNotReserved(visitId: string, operation = 'de changer la clé, l’allée ou le bon associé') {
  const reservation = (await localDocuments()).find((document) => !document.cancelledAt &&
    document.rows.some((row) => row.visitId === visitId));
  if (reservation) throw new Error(`Annule le bon de sortie n° ${formatReleaseNumber(reservation.number)} avant ${operation}.`);
}

export function applyLocalRelease(document: ReleaseDocument, registry: Vehicle[], now: number, documents: ReleaseDocument[]) {
  const ids = new Set(document.rows.map(({ visitId }) => visitId));
  const visits = registry.filter((visit) => ids.has(visit.id));
  if (!ids.size || ids.size !== document.rows.length || visits.length !== ids.size ||
    visits.some((visit) => (visit.exitAt || visit.loadingNote) && visit.loadingNote !== document.reference)) {
    throw new Error('Un véhicule du bon est introuvable, déjà sorti ou associé à un autre bon.');
  }
  if (visits.every((visit) => visit.exitAt)) return registry;
  const earlier = documents.find((item) => !item.cancelledAt && item.number < document.number &&
    item.rows.some((row) => ids.has(row.visitId)));
  if (earlier) throw new Error(`Un véhicule est réservé par le bon n° ${formatReleaseNumber(earlier.number)}.`);
  if (visits.some((visit) => !visit.exitAt && Date.parse(visit.entryAt) > now)) {
    throw new Error('L’heure de l’appareil est antérieure à une entrée. Vérifie l’horloge.');
  }
  return registry.map((visit) => ids.has(visit.id) && !visit.exitAt ? {
    ...visit,
    exitAt: new Date(now).toISOString(),
    exitTimeKnown: true,
    loadingNote: document.reference,
  } : visit);
}

export async function issueReleaseDocument(note: LoadingNote, cloud?: CloudRegister) {
  if (cloud) {
    const { data, error } = await cloud.client.rpc('issue_parking_exit_document', {
      target_parking: cloud.parkingId, loading: note,
    });
    if (error?.code === 'PGRST202') {
      throw new Error('Applique les migrations Supabase 006 et 007 pour enregistrer les bons partagés.');
    }
    if (error?.message === 'Le bon de chargement transmis est incomplet.') {
      throw new Error('Vérifie les champs du bon et que la migration Supabase 007 est appliquée.');
    }
    if (error) throw new Error(error.message);
    return data as ReleaseDocument;
  }
  const saved = await withLocalReleaseWrite(async () => {
    const { vehicles } = await withLocalRegisterWrite(loadLocalRegister);
    return issueLocalRelease(note, vehicles);
  });
  await markLoadingDocumentExitCreated(note.reference, saved.number, note);
  return saved;
}

async function issueLocalRelease(note: LoadingNote, registry: Vehicle[]) {
  const documents = await migrateLocalDocuments();
  const previous = documents.find((document) => document.reference === note.reference && !document.cancelledAt);
  if (previous) {
    if (!sameLoadingNote(note, previous)) throw new Error('Un document différent existe pour ce numéro de chargement.');
    if (previous.pickupLocation) return previous;
    const completed = { ...previous, pickupLocation: note.pickupLocation };
    await AsyncStorage.setItem(documentKey, JSON.stringify(documents.map((item) =>
      item.number === previous.number ? completed : item,
    )));
    return completed;
  }
  const rows = matchLoadingNote(note, indexVisitsByPlate(registry)).flatMap((match) => match.row ? [match.row] : []);
  if (rows.length !== note.vehicles.length) throw new Error('Complète le rapprochement avec le registre.');
  const ids = new Set(rows.map((row) => row.visitId));
  const reservation = documents.find((document) => !document.cancelledAt &&
    document.rows.some((row) => ids.has(row.visitId)));
  if (reservation) {
    const plate = reservation.rows.find((row) => ids.has(row.visitId))?.plate;
    throw new Error(`Le véhicule ${plate} est déjà réservé par le bon de sortie n° ${formatReleaseNumber(reservation.number)}.`);
  }
  const { reference, lot, pickupDate, pickupLocation, transport } = note;
  const document = {
    reference, lot, pickupDate, pickupLocation, transport, rows,
    number: (await latestLocalReleaseNumber(documents)) + 1,
  };
  await AsyncStorage.setItem(documentKey, JSON.stringify([...documents, document]));
  return document;
}
