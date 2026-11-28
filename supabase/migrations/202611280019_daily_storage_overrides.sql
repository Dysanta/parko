begin;

create table public.parking_daily_storage_overrides (
  id bigint generated always as identity primary key,
  parking_id uuid not null references public.parkings(id) on delete cascade,
  service_date date not null,
  raw_billed_vehicles integer not null check (raw_billed_vehicles between 0 and 400),
  billed_vehicles integer not null check (billed_vehicles between 0 and 400),
  reason text not null check (length(trim(reason)) between 5 and 500),
  recorded_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  actor_email text not null,
  unique (parking_id, service_date)
);

alter table public.parking_daily_storage_overrides enable row level security;
revoke all on public.parking_daily_storage_overrides from public, anon, authenticated;
grant select on public.parking_daily_storage_overrides to authenticated;
create policy "Read daily storage overrides for parking members"
  on public.parking_daily_storage_overrides for select to authenticated
  using (parko_private.can_access(parking_id));

create function public.set_parking_daily_storage_override(
  target_parking uuid, target_date date, raw_count integer, billed_count integer, override_reason text
)
returns public.parking_daily_storage_overrides
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_mail text;
  previous_count integer;
  result public.parking_daily_storage_overrides;
begin
  if actor is null or not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Seul un responsable peut corriger le nombre de véhicules facturés.' using errcode = '42501';
  end if;
  if target_date is null or target_date > current_date or raw_count not between 0 and 400
    or billed_count not between 0 and raw_count
    or length(trim(coalesce(override_reason, ''))) not between 5 and 500 then
    raise exception 'La date, le nombre facturé ou le motif de correction est invalide.';
  end if;

  select email into actor_mail from auth.users where id = actor;
  if actor_mail is null then raise exception 'Adresse e-mail du responsable introuvable.'; end if;
  select billed_vehicles into previous_count from public.parking_daily_storage_overrides
    where parking_id = target_parking and service_date = target_date for update;

  insert into public.parking_daily_storage_overrides as existing
    (parking_id, service_date, raw_billed_vehicles, billed_vehicles, reason, created_by, actor_email)
  values (target_parking, target_date, raw_count, billed_count, trim(override_reason), actor, actor_mail)
  on conflict (parking_id, service_date) do update
    set raw_billed_vehicles = excluded.raw_billed_vehicles,
        billed_vehicles = excluded.billed_vehicles,
        reason = excluded.reason,
        recorded_at = clock_timestamp(),
        created_by = excluded.created_by,
        actor_email = excluded.actor_email
  returning * into result;

  insert into public.parking_audit(parking_id, actor_id, actor_email, action, reference, details)
    values (target_parking, actor, actor_mail, 'correction_stockage_journalier', target_date::text,
      jsonb_build_object('previousBilledVehicles', previous_count, 'billedVehicles', billed_count,
        'rawBilledVehicles', raw_count, 'reason', trim(override_reason)));
  return result;
end;
$$;

revoke all on function public.set_parking_daily_storage_override(uuid, date, integer, integer, text)
  from public, anon, authenticated;
grant execute on function public.set_parking_daily_storage_override(uuid, date, integer, integer, text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
