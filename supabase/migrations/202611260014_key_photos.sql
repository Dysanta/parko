begin;

alter table public.parking_visits add column expects_key_photo boolean not null default false;

alter table parko_private.photo_deletion_requests add column kind text not null default 'plate' check (kind in ('plate', 'key'));
alter table parko_private.photo_deletion_requests drop constraint photo_deletion_requests_pkey,
  add primary key (visit_id, kind);

-- Keep the prior photo path for plates and use a separate object for the key label.
create function parko_private.entry_photo_suffix(photo_kind text)
returns text language sql immutable set search_path = '' as $$
  select case when photo_kind = 'key' then '-key' else '' end;
$$;


create function public.receive_parking_vehicle(
  target_parking uuid, visit_id uuid, plate_text text, with_photo boolean,
  key_text text, aisle_text text, model_text text, device_at timestamptz, with_key_photo boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  agent uuid := auth.uid();
  canonical_plate text := upper(normalize(plate_text, NFKC));
  saved public.parking_visits%rowtype;
  recorded_at timestamptz := clock_timestamp();
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  if key_text is null or key_text !~ '^[A-Z0-9][A-Z0-9-]{0,31}$'
    or aisle_text is null or aisle_text !~ '^[A-T]$' then
    raise exception 'Le numéro de clé et une allée de A à T sont requis.';
  end if;
  if device_at is not null and not isfinite(device_at) then
    raise exception 'L’heure de l’appareil est invalide.';
  end if;
  insert into public.parking_visits (id, parking_id, plate, expects_photo, entered_by, key_number, aisle, make_model,
    entered_at, entry_recorded_at, expects_key_photo)
  values (visit_id, target_parking, canonical_plate, with_photo, agent, key_text, aisle_text, nullif(btrim(model_text), ''),
    coalesce(device_at, recorded_at), recorded_at, with_key_photo)
  on conflict (id) do nothing;
  select * into saved from public.parking_visits where id = visit_id and parking_id = target_parking;
  if not found or saved.entered_by is distinct from agent
    or saved.plate is distinct from canonical_plate or saved.expects_photo is distinct from with_photo
    or saved.expects_key_photo is distinct from with_key_photo then
    raise exception 'Cette tentative correspond à une autre entrée.';
  end if;
  return saved.id;
end;
$$;

create or replace function public.receive_parking_vehicle(
  target_parking uuid, visit_id uuid, plate_text text, with_photo boolean,
  key_text text, aisle_text text, model_text text, device_at timestamptz default null
) returns uuid language sql security definer set search_path = '' as $$
  select public.receive_parking_vehicle(target_parking, visit_id, plate_text, with_photo,
    key_text, aisle_text, model_text, device_at, false);
$$;

create function public.prepare_parking_entry_photo_deletion(target_parking uuid, target_visit uuid, photo_kind text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
begin
  if not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  select * into visit from public.parking_visits
    where id = target_visit and parking_id = target_parking for update;
  if photo_kind not in ('plate', 'key') or photo_kind is null then raise exception 'Type de photo invalide.'; end if;
  if not found or not (case when photo_kind = 'key' then visit.expects_key_photo else visit.expects_photo end) then return; end if;
  if visit.exited_at is not null then raise exception 'Le véhicule a déjà quitté le parking.'; end if;

  insert into parko_private.photo_deletion_requests as request (visit_id, kind, actor_id, actor_email, expires_at)
  values (target_visit, photo_kind, auth.uid(), (select email from auth.users where id = auth.uid()), clock_timestamp() + interval '5 minutes')
  on conflict (visit_id, kind) do update
    set actor_id = excluded.actor_id, actor_email = excluded.actor_email, expires_at = excluded.expires_at
    where request.actor_id = excluded.actor_id or request.expires_at <= clock_timestamp();
  if not found then
    raise exception 'Un autre responsable a déjà demandé la suppression de cette photo. Réessaie dans quelques minutes.';
  end if;
end;
$$;

create function public.clear_parking_entry_photo(target_parking uuid, target_visit uuid, photo_kind text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
begin
  if not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;

  select * into visit from public.parking_visits
    where id = target_visit and parking_id = target_parking for update;
  if photo_kind not in ('plate', 'key') or photo_kind is null then raise exception 'Type de photo invalide.'; end if;
  if not found or not (case when photo_kind = 'key' then visit.expects_key_photo else visit.expects_photo end) then return; end if;
  -- Storage only removes photos of active vehicles. Finish recording a successful
  -- removal even if pickup was validated between that request and this one.
  if exists (select 1 from storage.objects where bucket_id = 'parko-plates'
    and name = target_parking::text || '/' || target_visit::text || parko_private.entry_photo_suffix(photo_kind)) then
    raise exception 'La photo est encore dans le stockage. Réessaie la suppression.';
  end if;

  update public.parking_visits
    set expects_photo = expects_photo and photo_kind <> 'plate',
        expects_key_photo = expects_key_photo and photo_kind <> 'key'
    where id = target_visit;
  delete from parko_private.photo_deletion_requests where visit_id = target_visit and kind = photo_kind;
  if not exists (select 1 from public.parking_audit where parking_id = target_parking
    and action = 'photo_supprimee' and reference = target_visit::text || parko_private.entry_photo_suffix(photo_kind) and details is not null) then
    perform parko_private.record_parking_deletion(target_parking, 'reference_photo_retiree', target_visit::text || parko_private.entry_photo_suffix(photo_kind),
      jsonb_build_object('plate', visit.plate, 'photoKind', photo_kind));
  end if;
end;
$$;


create or replace function public.prepare_parking_entry_photo_deletion(target_parking uuid, target_visit uuid)
returns void language sql security definer set search_path = '' as $$
  select public.prepare_parking_entry_photo_deletion(target_parking, target_visit, 'plate');
$$;

create or replace function public.clear_parking_entry_photo(target_parking uuid, target_visit uuid)
returns void language sql security definer set search_path = '' as $$
  select public.clear_parking_entry_photo(target_parking, target_visit, 'plate');
$$;

create or replace function parko_private.can_change_plate_photo(object_name text, removing boolean)
returns boolean language sql volatile security definer set search_path = '' as $$
  select exists (
    select 1 from public.parking_visits as visit
    cross join (values ('plate'), ('key')) as photo(kind)
    where object_name = visit.parking_id::text || '/' || visit.id::text || parko_private.entry_photo_suffix(photo.kind)
      and (case when photo.kind = 'key' then visit.expects_key_photo else visit.expects_photo end)
      and visit.exited_at is null
      and case when removing then parko_private.can_access(visit.parking_id, 'responsable') and exists (
        select 1 from parko_private.photo_deletion_requests as request
          where request.visit_id = visit.id and request.kind = photo.kind and request.actor_id = auth.uid()
            and request.expires_at > clock_timestamp()
      ) else visit.entered_by = auth.uid() and parko_private.can_access(visit.parking_id) end
    for key share of visit
  );
$$;

alter policy "Read assigned plate photos" on storage.objects
  using (bucket_id = 'parko-plates' and exists (
    select 1 from public.parking_visits as visit
    where (visit.expects_photo and name = visit.parking_id::text || '/' || visit.id::text)
       or (visit.expects_key_photo and name = visit.parking_id::text || '/' || visit.id::text || '-key')
  ));


create or replace function parko_private.audit_parking_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
  service public.parking_visit_services%rowtype;
  request parko_private.photo_deletion_requests%rowtype;
  target uuid;
  photo_kind text;
begin
  case tg_table_name
    when 'parking_visits' then
      perform parko_private.record_parking_deletion(old.parking_id, 'entree_supprimee', old.id::text,
        jsonb_build_object('plate', old.plate, 'model', old.make_model, 'enteredAt', old.entered_at));
      -- A cascading delete no longer sees the parent in the service trigger.
      for service in select * from public.parking_visit_services where visit_id = old.id loop
        perform parko_private.record_service_deletion(old, service);
      end loop;
    when 'parking_visit_services' then
      select * into visit from public.parking_visits where id = old.visit_id;
      if found then perform parko_private.record_service_deletion(visit, old); end if;
    when 'parking_exit_documents' then
      perform parko_private.record_parking_deletion(old.parking_id, 'bon_supprime', old.document_number::text,
        jsonb_build_object('loadingReference', old.reference, 'lot', old.document->>'lot',
          'plates', (select jsonb_agg(item->'plate') from jsonb_array_elements(old.document->'rows') as items(item))));
    when 'objects' then
      select id into target from public.parkings where id::text = split_part(old.name, '/', 1);
      if not found then return old; end if;
      photo_kind := case when old.name like '%-key' then 'key' else 'plate' end;
      select * into visit from public.parking_visits
        where parking_id = target and id::text || parko_private.entry_photo_suffix(photo_kind) = split_part(old.name, '/', 2);
      delete from parko_private.photo_deletion_requests
        where visit_id = visit.id and kind = photo_kind and expires_at > clock_timestamp()
        returning * into request;
      perform parko_private.record_parking_deletion(target, 'photo_supprimee', coalesce(visit.id::text || parko_private.entry_photo_suffix(photo_kind), old.name),
        jsonb_build_object('plate', visit.plate, 'objectPath', old.name, 'photoKind', photo_kind),
        coalesce(auth.uid(), request.actor_id),
        case when auth.uid() is null or auth.uid() = request.actor_id then request.actor_email end);
    else
      raise exception 'Table non prise en charge par le journal des suppressions PARKO.';
  end case;
  return old;
end;
$$;

create or replace function public.delete_parking_entry(target_parking uuid, target_visit uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
begin
  if not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;

  perform 1 from public.parkings where id = target_parking for update;
  select * into visit from public.parking_visits
    where id = target_visit and parking_id = target_parking for update;
  if not found then return; end if;
  if visit.exited_at is not null then raise exception 'Le véhicule a déjà quitté le parking.'; end if;
  if exists (select 1 from public.parking_exit_reservations where visit_id = target_visit)
    or exists (
      select 1 from public.parking_exit_documents
        where parking_id = target_parking and cancelled_at is null
          and document->'rows' @> jsonb_build_array(jsonb_build_object('visitId', target_visit))
    ) then
    raise exception 'Annule ou supprime le bon de sortie lié avant de supprimer cette entrée.';
  end if;
  if exists (select 1 from public.parking_visit_services where visit_id = target_visit) then
    raise exception 'Retire d’abord les prestations liées à cette entrée.';
  end if;
  if visit.expects_photo or visit.expects_key_photo or exists (select 1 from storage.objects where bucket_id = 'parko-plates'
    and name in (target_parking::text || '/' || target_visit::text, target_parking::text || '/' || target_visit::text || '-key')) then
    raise exception 'Supprime d’abord les photos liées à cette entrée.';
  end if;

  delete from public.parking_visits where id = target_visit;
end;
$$;


revoke all on function public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz, boolean),
  public.prepare_parking_entry_photo_deletion(uuid, uuid, text), public.clear_parking_entry_photo(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz, boolean),
  public.prepare_parking_entry_photo_deletion(uuid, uuid, text), public.clear_parking_entry_photo(uuid, uuid, text)
  to authenticated;

notify pgrst, 'reload schema';

commit;
