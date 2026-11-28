begin;

create table public.parking_visit_billing_overrides (
  id bigint generated always as identity primary key,
  parking_id uuid not null references public.parkings(id) on delete cascade,
  visit_id uuid not null references public.parking_visits(id) on delete cascade,
  waive_entry_fee boolean not null default false,
  reason text not null check (length(trim(reason)) between 5 and 500),
  recorded_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  actor_email text not null,
  unique (parking_id, visit_id),
  check (waive_entry_fee)
);

alter table public.parking_visit_billing_overrides enable row level security;
revoke all on public.parking_visit_billing_overrides from public, anon, authenticated;
grant select on public.parking_visit_billing_overrides to authenticated;
create policy "Read visit billing overrides for parking members"
  on public.parking_visit_billing_overrides for select to authenticated
  using (parko_private.can_access(parking_id));

create function public.set_parking_visit_billing_override(
  target_parking uuid, target_visit uuid, waive_entry boolean, override_reason text
)
returns public.parking_visit_billing_overrides
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_mail text;
  result public.parking_visit_billing_overrides;
begin
  if actor is null or not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Seul un responsable peut exonérer des frais d’entrée.' using errcode = '42501';
  end if;
  if target_visit is null or not waive_entry
    or length(trim(coalesce(override_reason, ''))) not between 5 and 500 then
    raise exception 'La correction des frais d’entrée est invalide.';
  end if;
  if not exists (select 1 from public.parking_visits
    where id = target_visit and parking_id = target_parking) then
    raise exception 'Le séjour n’appartient pas à ce parking.';
  end if;

  select email into actor_mail from auth.users where id = actor;
  if actor_mail is null then raise exception 'Adresse e-mail du responsable introuvable.'; end if;

  insert into public.parking_visit_billing_overrides
    (parking_id, visit_id, waive_entry_fee, reason, created_by, actor_email)
  values (target_parking, target_visit, true, trim(override_reason), actor, actor_mail)
  on conflict (parking_id, visit_id) do update
    set waive_entry_fee = true,
        reason = excluded.reason,
        recorded_at = clock_timestamp(),
        created_by = excluded.created_by,
        actor_email = excluded.actor_email
  returning * into result;

  insert into public.parking_audit(parking_id, actor_id, actor_email, action, reference, details)
    values (target_parking, actor, actor_mail, 'exoneration_frais_entree', target_visit::text,
      jsonb_build_object('plate', (select plate from public.parking_visits where id = target_visit),
        'waiveEntryFee', true, 'entryFeeCents', 800, 'reason', trim(override_reason)));
  return result;
end;
$$;

revoke all on function public.set_parking_visit_billing_override(uuid, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.set_parking_visit_billing_override(uuid, uuid, boolean, text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
