begin;

drop index if exists public.parking_visits_active_key;

create or replace function public.update_parking_visit_record(
  target_parking uuid, visit_id uuid, key_text text, aisle_text text,
  model_text text, note_text text, plate_text text, entry_at timestamptz
) returns void language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  if key_text is null or key_text !~ '^[A-Z0-9][A-Z0-9-]{0,31}$'
    or aisle_text is null or aisle_text !~ '^[A-T]$' then
    raise exception 'Le numéro de clé et une allée de A à T sont requis.';
  end if;
  select * into visit from public.parking_visits
    where id = update_parking_visit_record.visit_id and parking_id = target_parking for update;
  if not found then raise exception 'Le véhicule est introuvable.'; end if;
  if (plate_text is not null or entry_at is not null)
    and not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Seul un responsable peut modifier la plaque ou la date d’entrée.' using errcode = '42501';
  end if;
  if plate_text is not null and (plate_text !~ '^[[:alnum:]]{1,32}$') then
    raise exception 'La plaque est invalide.';
  end if;
  if entry_at is not null and visit.exited_at is not null and entry_at > visit.exited_at then
    raise exception 'La date d’entrée doit précéder la sortie enregistrée.';
  end if;
  if exists (
    select 1 from public.parking_exit_reservations as reservation
    where reservation.visit_id = update_parking_visit_record.visit_id and reservation.parking_id = target_parking
      and (visit.key_number is distinct from key_text or visit.aisle is distinct from aisle_text
        or visit.loading_note is distinct from note_text)
  ) then
    raise exception 'Annule le bon de sortie avant de changer la clé, l’allée ou le bon associé.';
  end if;
  update public.parking_visits set
    key_number = key_text, aisle = aisle_text, make_model = nullif(btrim(model_text), ''),
    loading_note = note_text, plate = coalesce(plate_text, plate), entered_at = coalesce(entry_at, entered_at)
  where id = update_parking_visit_record.visit_id and parking_id = target_parking;
end;
$$;
revoke all on function public.update_parking_visit_record(uuid, uuid, text, text, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.update_parking_visit_record(uuid, uuid, text, text, text, text, text, timestamptz)
  to authenticated;

commit;
