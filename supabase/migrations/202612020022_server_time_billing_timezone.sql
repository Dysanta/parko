begin;

-- The parking's civil time is fixed centrally for future operations.
-- Existing visits keep NULL and therefore continue using the legacy calculation.
alter table public.parkings
  add column billing_time_zone text not null default 'Europe/Paris';

alter table public.parking_visits
  add column billing_time_zone text;

create or replace function public.read_parking_access(target_parking uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'role', m.role,
    'mfaRequired', p.mfa_policy = 'all' or (p.mfa_policy = 'responsables' and m.role = 'responsable'),
    'billingTimeZone', p.billing_time_zone,
    'serverNow', statement_timestamp()
  )
  from public.parking_members m
  join public.parkings p on p.id = m.parking_id
  where m.parking_id = target_parking and m.user_id = (select auth.uid());
$$;
revoke all on function public.read_parking_access(uuid) from public, anon, authenticated;
grant execute on function public.read_parking_access(uuid) to authenticated;

-- Keep the RPC signature for older clients, but never trust a device-supplied
-- timestamp for a newly created visit. NULL billing_time_zone remains the
-- marker for every visit that existed before this migration.
create or replace function public.receive_parking_vehicle(
  target_parking uuid, visit_id uuid, plate_text text, with_photo boolean,
  key_text text, aisle_text text, model_text text, device_at timestamptz, with_key_photo boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  agent uuid := auth.uid();
  canonical_plate text := upper(normalize(plate_text, NFKC));
  saved public.parking_visits%rowtype;
  recorded_at timestamptz := clock_timestamp();
  parking_time_zone text;
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  if key_text is null or key_text !~ '^[A-Z0-9][A-Z0-9-]{0,31}$'
    or aisle_text is null or aisle_text !~ '^[A-T]$' then
    raise exception 'Le numéro de clé et une allée de A à T sont requis.';
  end if;

  select p.billing_time_zone into parking_time_zone
    from public.parkings p where p.id = target_parking for share;
  if parking_time_zone is null or not exists (
    select 1 from pg_timezone_names where name = parking_time_zone
  ) then
    raise exception 'Le fuseau horaire du parking doit être configuré.';
  end if;

  insert into public.parking_visits (
    id, parking_id, plate, expects_photo, entered_by, key_number, aisle, make_model,
    entered_at, entry_recorded_at, expects_key_photo, billing_time_zone
  ) values (
    visit_id, target_parking, canonical_plate, with_photo, agent, key_text, aisle_text,
    nullif(btrim(model_text), ''), recorded_at, recorded_at, with_key_photo, parking_time_zone
  ) on conflict (id) do nothing;

  select * into saved from public.parking_visits
    where id = visit_id and parking_id = target_parking;
  if not found or saved.entered_by is distinct from agent
    or saved.plate is distinct from canonical_plate
    or saved.expects_photo is distinct from with_photo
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
  select public.receive_parking_vehicle(
    target_parking, visit_id, plate_text, with_photo, key_text, aisle_text,
    model_text, device_at, false
  );
$$;

revoke all on function public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz, boolean),
  public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz, boolean),
  public.receive_parking_vehicle(uuid, uuid, text, boolean, text, text, text, timestamptz)
  to authenticated;

-- The client still sends device_at for compatibility; the server's clock is
-- authoritative for future validated departures.
create or replace function public.confirm_parking_exit_document(
  target_parking uuid, release_number integer, device_at timestamptz default null
) returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  agent uuid := auth.uid();
  release public.parking_exit_documents%rowtype;
  visit public.parking_visits%rowtype;
  ids uuid[];
  matched integer := 0;
  remaining integer := 0;
  confirmed_at timestamptz;
  recorded_at timestamptz := clock_timestamp();
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;

  perform 1 from public.parkings where id = target_parking for update;
  select * into release from public.parking_exit_documents
    where parking_id = target_parking and document_number = release_number for update;
  if not found then raise exception 'Aucun bon de sortie ne correspond à ce numéro.'; end if;
  if release.cancelled_at is not null then raise exception 'Ce bon de sortie a été annulé.'; end if;
  if release.document->>'confirmedAt' is not null then
    return (release.document->>'confirmedAt')::timestamptz;
  end if;

  select array_agg((vehicle->>'visitId')::uuid) into ids
    from jsonb_array_elements(release.document->'rows') as rows(vehicle);
  if ids is null then raise exception 'Le bon de sortie ne contient aucun véhicule.'; end if;

  for visit in
    select * from public.parking_visits
    where parking_id = target_parking and id = any(ids)
    order by id for update
  loop
    matched := matched + 1;
    if (visit.exited_at is not null or visit.loading_note is not null)
      and visit.loading_note is distinct from release.reference then
      raise exception 'Le véhicule % est déjà sorti ou associé à un autre bon.', visit.plate;
    end if;
    if visit.exited_at is null then
      if not exists (select 1 from public.parking_exit_reservations
        where visit_id = visit.id and parking_id = target_parking and document_number = release_number) then
        raise exception 'La réservation de % ne correspond plus au bon.', visit.plate;
      end if;
      remaining := remaining + 1;
    else
      confirmed_at := greatest(confirmed_at, visit.exited_at);
    end if;
  end loop;
  if matched <> cardinality(ids) then
    raise exception 'Un véhicule du bon est introuvable ou figure en double.';
  end if;

  if remaining > 0 then
    confirmed_at := greatest(recorded_at, confirmed_at);
    update public.parking_visits
      set exited_at = greatest(confirmed_at, entered_at), exited_by = agent,
        exited_time_known = true, exit_recorded_at = recorded_at, loading_note = release.reference
      where parking_id = target_parking and id = any(ids) and exited_at is null;
  end if;

  update public.parking_exit_documents
    set document = release.document || jsonb_build_object('confirmedAt', confirmed_at)
    where parking_id = target_parking and document_number = release_number;
  delete from public.parking_exit_reservations
    where parking_id = target_parking and document_number = release_number;
  return confirmed_at;
end;
$$;
revoke all on function public.confirm_parking_exit_document(uuid, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.confirm_parking_exit_document(uuid, integer, timestamptz)
  to authenticated;

-- Keep the old per-device service-date rule for legacy visits; require the
-- parking timezone for services recorded against visits created after migration.
alter policy "Record parking services" on public.parking_visit_services
  with check (
    (select auth.uid()) = recorded_by
    and exists (select 1 from pg_timezone_names where name = parking_visit_services.time_zone)
    and exists (
      select 1 from public.parking_visits as visit
      where visit.id = parking_visit_services.visit_id
        and (visit.billing_time_zone is null or parking_visit_services.time_zone = visit.billing_time_zone)
        and performed_on >= (visit.entered_at at time zone
          case when visit.entered_time_known then coalesce(visit.billing_time_zone, parking_visit_services.time_zone)
            else 'Europe/Paris' end)::date
        and performed_on <= case
          when visit.exited_at is not null and not visit.exited_time_known
            then (visit.exited_at at time zone 'Europe/Paris')::date
          else (coalesce(visit.exited_at, statement_timestamp()) at time zone
            coalesce(visit.billing_time_zone, parking_visit_services.time_zone))::date
        end
        and performed_on <= (statement_timestamp() at time zone
          coalesce(visit.billing_time_zone, parking_visit_services.time_zone))::date
    )
  );

create or replace function public.read_parking_reports(target_parking uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'asOf', statement_timestamp(),
    'vehicles', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id,
        'plate', v.plate,
        'entryAt', v.entered_at,
        'exitAt', v.exited_at,
        'keyNumber', v.key_number,
        'aisle', v.aisle,
        'makeModel', v.make_model,
        'loadingNote', v.loading_note,
        'entryTimeKnown', v.entered_time_known,
        'exitTimeKnown', v.exited_time_known,
        'billingTimeZone', v.billing_time_zone,
        'entryAgentId', v.entered_by,
        'exitAgentId', v.exited_by,
        'photoUri', null::text,
        'hasPhoto', v.expects_photo and exists (
          select 1 from storage.objects as photo
          where photo.bucket_id = 'parko-plates'
            and photo.name = v.parking_id::text || '/' || v.id::text
        ),
        'billing', jsonb_build_object('services', coalesce((
          select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'performedOn', s.performed_on)
            order by s.performed_on, s.id)
          from public.parking_visit_services as s
          where s.visit_id = v.id and parko_private.can_access(target_parking, 'responsable')
        ), '[]'::jsonb))
      ) order by v.entered_at desc, v.id)
      from public.parking_visits as v where v.parking_id = target_parking
    ), '[]'::jsonb)
  )
  where parko_private.can_access(target_parking);
$$;

notify pgrst, 'reload schema';
commit;
