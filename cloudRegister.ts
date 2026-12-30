import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { DailyStorageOverride, ServiceKind, VisitBilling, VisitBillingOverride, VisitService } from './billing';
import type { VehicleDetails } from './vehicleDetails';
import { isLoopbackSupabase, registerMode } from './registerEnvironment';
import type { StoredEntryPhotoKind } from './entryOcr';
import { secureAuthStorage } from './secureAuthStorage';

export type Vehicle = VehicleDetails & {
  id: string;
  plate: string;
  entryAt: string;
  photoUri: string | null;
  keyPhotoUri?: string | null;
  exitAt: string | null;
  billing?: VisitBilling;
  entryTimeKnown?: boolean;
  exitTimeKnown?: boolean;
  billingTimeZone?: string | null;
  entryAgentId?: string | null;
  entryAgentName?: string | null;
  exitAgentId?: string | null;
  hasPhoto?: boolean;
  expectsPhoto?: boolean;
  expectsKeyPhoto?: boolean;
};

type VisitRow = {
  id: string;
  plate: string;
  entered_at: string;
  exited_at: string | null;
  expects_photo: boolean;
  expects_key_photo: boolean;
  key_number: string | null;
  aisle: string | null;
  make_model: string | null;
  loading_note: string | null;
  entered_time_known: boolean;
  exited_time_known: boolean;
  billing_time_zone: string | null;
  entered_by: string | null;
};

type EntryAgentNameRow = { visit_id: string; display_name: string };

type BillingRow = {
  id: string;
  visit_id: string;
  kind: ServiceKind;
  performed_on: string;
};

export type CloudRegister = {
  client: SupabaseClient;
  parkingId: string;
};

export type PhotoCache = Map<string, { uri: string | null; expiresAt: number }>;
export type ReportsSnapshot = { asOf: string; vehicles: Vehicle[] };
export type ParkingAccess = {
  role: 'agent' | 'responsable'; mfaRequired: boolean; billingTimeZone: string; serverNow: string;
};

export async function readCloudAccess({ client, parkingId }: CloudRegister, signal: AbortSignal): Promise<ParkingAccess> {
  const { data, error } = await client.rpc('read_parking_access', { target_parking: parkingId }).abortSignal(signal);
  if (error?.code === 'PGRST202') throw new Error('La migration Supabase 011 doit être appliquée dans cet environnement.');
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Ce compte n’a pas accès à ce parking.');
  if (!['agent', 'responsable'].includes(data.role) || typeof data.mfaRequired !== 'boolean'
    || typeof data.billingTimeZone !== 'string' || !Number.isFinite(Date.parse(data.serverNow))) {
    throw new Error('Applique la migration Supabase 022 pour utiliser l’heure serveur et le fuseau du parking.');
  }
  return data;
}

const bucket = 'parko-plates';

export function entryPhotoPath(parkingId: string, id: string, kind: StoredEntryPhotoKind) {
  return `${parkingId}/${id}${kind === 'key' ? '-key' : ''}`;
}
const projectUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const parkingId = process.env.EXPO_PUBLIC_PARKING_ID;
const requiresSharedRegister = process.env.EXPO_PUBLIC_REQUIRE_SHARED_REGISTER === 'true';

export const cloudConfig: CloudRegister | 'invalid' | null = (() => {
  if (registerMode === 'offline') return null;
  if (!projectUrl && !publishableKey && !parkingId && registerMode === 'release') return requiresSharedRegister ? 'invalid' : null;
  const validUrl = !!projectUrl && (registerMode === 'local'
    ? isLoopbackSupabase(projectUrl) : registerMode === 'release' && projectUrl.startsWith('https://'));
  if (!validUrl || !projectUrl || !publishableKey?.startsWith('sb_publishable_')
    || !parkingId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(parkingId)) {
    return 'invalid';
  }
  try {
    // Browser sessions stay in memory instead of localStorage. Remove the old
    // persisted Supabase token once so switching to this policy also clears
    // credentials left by an earlier build.
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const projectRef = new URL(projectUrl).hostname.split('.')[0];
      const previousStorageKey = registerMode === 'local'
        ? 'parko-test-supabase-auth'
        : `sb-${projectRef}-auth-token`;
      try { window.localStorage.removeItem(previousStorageKey); } catch { /* Storage may be unavailable. */ }
    }
    const client = createClient(projectUrl, publishableKey, {
      auth: {
        ...(Platform.OS !== 'web' && { storage: secureAuthStorage }),
        detectSessionInUrl: false, persistSession: Platform.OS !== 'web',
        ...(registerMode === 'local' && { storageKey: 'parko-test-supabase-auth' }),
      },
    });
    return { client, parkingId: parkingId.toLowerCase() };
  } catch {
    return 'invalid';
  }
})();

export async function readCloudRegister(
  { client, parkingId }: CloudRegister,
  photoCache: PhotoCache,
  signal: AbortSignal,
) {
  const context = await readCloudAccess({ client, parkingId }, signal);
  const access = await client.from('parkings').select('id,dedicated_capacity').eq('id', parkingId)
    .abortSignal(signal).maybeSingle();
  if (access.error?.code === '42703') throw new Error('Applique les migrations Supabase du parking.');
  if (access.error) throw new Error(access.error.message);
  if (!access.data) throw new Error('Ce compte n’a pas accès à ce parking.');

  const visits: VisitRow[] = [];
  const pageSize = 250;
  for (let offset = 0; ; offset += pageSize) {
    const page = await client.from('parking_visits')
      .select('id,plate,entered_at,exited_at,expects_photo,expects_key_photo,key_number,aisle,make_model,loading_note,entered_time_known,exited_time_known,billing_time_zone,entered_by')
      .eq('parking_id', parkingId)
      .order('entered_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + pageSize - 1)
      .abortSignal(signal);
    if (page.error?.code === '42703') {
      throw new Error('Applique la migration Supabase 022 pour utiliser les dates serveur du parking.');
    }
    if (page.error) throw new Error(page.error.message);
    visits.push(...page.data);
    if (page.data.length < pageSize) break;
  }

  const agentNames = new Map<string, string>();
  let missingAgentName = 'Utilisateur Parko';
  for (let offset = 0; offset < visits.length; offset += pageSize) {
    const visitIds = visits.slice(offset, offset + pageSize).map(({ id }) => id);
    const agentNamesResult = await client.rpc('read_parking_entry_agent_names', {
      target_parking: parkingId,
      target_visit_ids: visitIds,
    }).abortSignal(signal);
    if (!agentNamesResult.error) {
      for (const { visit_id, display_name } of (agentNamesResult.data as EntryAgentNameRow[] ?? [])) {
        agentNames.set(visit_id, display_name);
      }
    } else if (['PGRST202', '42883'].includes(agentNamesResult.error.code ?? '')) {
      missingAgentName = 'Nom indisponible · migration Supabase 025 requise';
      break;
    } else throw new Error(agentNamesResult.error.message);
  }

  const now = Date.now();
  for (const [key, photo] of photoCache) {
    if (photo.expiresAt <= now) photoCache.delete(key);
  }
  const missingPhotos = visits.flatMap((visit) => [
    ...(visit.expects_photo ? [entryPhotoPath(parkingId, visit.id, 'plate')] : []),
    ...(visit.expects_key_photo ? [entryPhotoPath(parkingId, visit.id, 'key')] : []),
  ])
    .filter((key) => !photoCache.has(key));
  for (let offset = 0; offset < missingPhotos.length; offset += pageSize) {
    if (signal.aborted) break;
    const paths = missingPhotos.slice(offset, offset + pageSize);
    const { data } = await client.storage.from(bucket).createSignedUrls(paths, 300);
    for (const photo of data ?? []) {
      if (!photo.path) continue;
      const uri = photo.signedUrl || null;
      photoCache.set(photo.path, { uri, expiresAt: now + (uri ? 240_000 : 15_000) });
    }
  }

  const vehicles = [...new Map(visits.map((visit) => [visit.id, visit])).values()].map((visit) => ({
    id: visit.id,
    plate: visit.plate,
    entryAt: visit.entered_at,
    exitAt: visit.exited_at,
    keyNumber: visit.key_number,
    aisle: visit.aisle,
    makeModel: visit.make_model,
    loadingNote: visit.loading_note,
    entryTimeKnown: visit.entered_time_known,
    exitTimeKnown: visit.exited_time_known,
    billingTimeZone: visit.billing_time_zone,
    entryAgentId: visit.entered_by,
    entryAgentName: agentNames.get(visit.id) ?? missingAgentName,
    expectsPhoto: visit.expects_photo,
    expectsKeyPhoto: visit.expects_key_photo,
    photoUri: visit.expects_photo ? photoCache.get(entryPhotoPath(parkingId, visit.id, 'plate'))?.uri ?? null : null,
    keyPhotoUri: visit.expects_key_photo ? photoCache.get(entryPhotoPath(parkingId, visit.id, 'key'))?.uri ?? null : null,
  }));
  return {
    vehicles,
    dedicatedCapacity: access.data.dedicated_capacity,
    billingTimeZone: context.billingTimeZone,
    serverNow: context.serverNow,
  };
}

export async function readCloudBilling({ client, parkingId }: CloudRegister, signal: AbortSignal) {
  const billing = new Map<string, VisitBilling>();
  const pageSize = 250;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.from('parking_visit_services')
      .select('id,visit_id,kind,performed_on,parking_visits!inner(parking_id)')
      .eq('parking_visits.parking_id', parkingId)
      .order('performed_on')
      .order('id')
      .range(offset, offset + pageSize - 1)
      .abortSignal(signal);
    if (error?.code === 'PGRST200' || error?.code === 'PGRST205' || error?.code === '42P01') {
      throw new Error('Applique les migrations Supabase de facturation du parking.');
    }
    if (error) throw new Error(error.message);
    for (const row of data as BillingRow[]) {
      const visitBilling = billing.get(row.visit_id) ?? { services: [] };
      visitBilling.services.push({ id: row.id, kind: row.kind, performedOn: row.performed_on });
      billing.set(row.visit_id, visitBilling);
    }
    if (data.length < pageSize) return billing;
  }
}

export async function readCloudStorageOverrides({ client, parkingId }: CloudRegister, signal: AbortSignal) {
  const { data, error } = await client.from('parking_daily_storage_overrides')
    .select('service_date,raw_billed_vehicles,billed_vehicles,reason,recorded_at,waived_visit_id')
    .eq('parking_id', parkingId)
    .order('service_date')
    .abortSignal(signal);
  if (error?.code === 'PGRST205' || error?.code === '42P01') {
    throw new Error('Applique la migration Supabase des corrections ponctuelles de stockage.');
  }
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    serviceDate: row.service_date,
    rawBilledVehicles: row.raw_billed_vehicles,
    billedVehicles: row.billed_vehicles,
    reason: row.reason,
    recordedAt: row.recorded_at,
    waivedVisitId: row.waived_visit_id,
  })) as DailyStorageOverride[];
}

export async function readCloudVisitBillingOverrides({ client, parkingId }: CloudRegister, signal: AbortSignal) {
  const { data, error } = await client.from('parking_visit_billing_overrides')
    .select('visit_id,waive_entry_fee,reason')
    .eq('parking_id', parkingId)
    .abortSignal(signal);
  if (error?.code === 'PGRST205' || error?.code === '42P01') {
    throw new Error('Applique la migration Supabase des exonérations exceptionnelles de frais d’entrée.');
  }
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    visitId: row.visit_id,
    waiveEntryFee: row.waive_entry_fee,
    reason: row.reason,
  })) as VisitBillingOverride[];
}

export async function readCloudReports({ client, parkingId }: CloudRegister, signal: AbortSignal) {
  const { data, error } = await client.rpc('read_parking_reports', { target_parking: parkingId })
    .abortSignal(signal);
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Applique la migration Supabase 005 pour activer les rapports partagés.');
  }
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Ce compte n’a pas accès aux rapports de ce parking.');
  return data as ReportsSnapshot;
}

export async function saveCloudService(
  { client }: CloudRegister, visitId: string, service: VisitService, remove: boolean,
  billingTimeZone?: string | null,
) {
  const table = client.from('parking_visit_services');
  const { data, error } = remove
    ? await table.delete().eq('visit_id', visitId).eq('id', service.id).select('id')
    : await table.upsert({
      id: service.id, visit_id: visitId, kind: service.kind, performed_on: service.performedOn,
      time_zone: billingTimeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone,
    }, { onConflict: 'id', ignoreDuplicates: true });
  if (error?.code === 'PGRST204' || error?.code === '42703') {
    throw new Error('Applique la migration Supabase 009 pour enregistrer les prestations en heure locale.');
  }
  if (error) throw new Error(error.message);
  if (remove && !data?.length) throw new Error('La prestation est introuvable ou ton compte ne peut pas la retirer.');
}

export async function registerCloudEntry({ client, parkingId }: CloudRegister, vehicle: Vehicle) {
  const { error } = await client.rpc('receive_parking_vehicle', {
    target_parking: parkingId,
    visit_id: vehicle.id,
    plate_text: vehicle.plate,
    with_photo: false,
    with_key_photo: false,
    key_text: vehicle.keyNumber,
    aisle_text: vehicle.aisle,
    model_text: vehicle.makeModel ?? null,
    device_at: null,
  });
  if (error?.code === 'PGRST202') {
    throw new Error('Applique la migration Supabase 014 pour enregistrer les entrées avec les photos de clé.');
  }
  if (error?.code === '23505' && error.message.includes('parking_visits_active_key')) {
    throw new Error('Ce numéro de clé est déjà affecté à un véhicule présent.');
  }
  if (error?.code === '23505') throw new Error('Cette plaque est déjà enregistrée dans le parking.');
  if (error) throw new Error(error.message);
}

export async function saveCloudVisitDetails({ client, parkingId }: CloudRegister, id: string, details: VehicleDetails) {
  const { error } = await client.rpc('update_parking_visit_record', {
    target_parking: parkingId, visit_id: id,
    key_text: details.keyNumber, aisle_text: details.aisle,
    model_text: details.makeModel ?? null, note_text: details.loadingNote ?? null,
    plate_text: details.plate ?? null, entry_at: details.entryAt ?? null,
  });
  if (error?.code === '23505') throw new Error('Cette plaque est déjà enregistrée dans le parking.');
  if (error) throw new Error(error.message);
}

export async function deleteCloudEntry({ client, parkingId }: CloudRegister, id: string) {
  const { error } = await client.rpc('delete_parking_entry', { target_parking: parkingId, target_visit: id });
  if (error?.code === 'PGRST202') throw new Error('Applique la migration Supabase 012 pour supprimer une entrée.');
  if (error) throw new Error(error.message);
}

export async function removeCloudEntryPhoto({ client, parkingId }: CloudRegister, id: string, kind: StoredEntryPhotoKind) {
  const params = { target_parking: parkingId, target_visit: id, photo_kind: kind };
  const { error: requestError } = await client.rpc('prepare_parking_entry_photo_deletion', params);
  if (requestError?.code === 'PGRST202') throw new Error('Applique la migration Supabase 014 pour supprimer une photo.');
  if (requestError) throw new Error(requestError.message);
  const { error: storageError } = await client.storage.from(bucket).remove([entryPhotoPath(parkingId, id, kind)]);
  if (storageError) throw new Error(storageError.message);
  const { error } = await client.rpc('clear_parking_entry_photo', params);
  if (error) throw new Error(error.message);
}
