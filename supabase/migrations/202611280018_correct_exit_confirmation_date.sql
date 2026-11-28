begin;

create function public.update_parking_exit_confirmation_date(
  target_parking uuid, release_number integer, new_confirmed_at timestamptz
)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  release public.parking_exit_documents%rowtype;
  visit_ids uuid[];
  row_count integer;
  matched_count integer;
  exited_count integer;
  linked_count integer;
  latest_entry timestamptz;
  previous_confirmed_at timestamptz;
  plates jsonb;
begin
  if actor is null or not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Seul un responsable peut corriger la date d’un enlèvement.' using errcode = '42501';
  end if;
  if new_confirmed_at is null or not isfinite(new_confirmed_at) then
    raise exception 'La date d’enlèvement est invalide.';
  end if;

  perform 1 from public.parkings where id = target_parking for update;
  select * into release from public.parking_exit_documents
    where parking_id = target_parking and document_number = release_number for update;
  if not found then raise exception 'Aucun bon de sortie ne correspond à ce numéro.'; end if;
  if release.cancelled_at is not null then raise exception 'Un bon annulé ne peut pas être corrigé.'; end if;

  select array_agg((item->>'visitId')::uuid)
    into visit_ids from jsonb_array_elements(release.document->'rows') as rows(item);
  if visit_ids is null or cardinality(visit_ids) = 0 then
    raise exception 'Le bon de sortie ne contient aucun véhicule.';
  end if;

  select count(*), count(distinct visit.id), count(visit.exited_at),
    count(*) filter (where visit.loading_note = release.reference), max(visit.entered_at),
    jsonb_agg(visit.plate order by visit.plate)
    into row_count, matched_count, exited_count, linked_count, latest_entry, plates
    from unnest(visit_ids) as selected(visit_id)
    left join public.parking_visits as visit
      on visit.id = selected.visit_id and visit.parking_id = target_parking;

  if row_count <> cardinality(visit_ids) or matched_count <> cardinality(visit_ids) or
    exited_count <> cardinality(visit_ids) or linked_count <> cardinality(visit_ids) then
    raise exception 'Les véhicules du bon ne correspondent plus à des sorties validées.';
  end if;
  if cardinality(visit_ids) <> jsonb_array_length(release.document->'rows') then
    raise exception 'Le bon contient un véhicule en double.';
  end if;

  select coalesce(nullif(release.document->>'confirmedAt', '')::timestamptz, max(visit.exited_at))
    into previous_confirmed_at
    from unnest(visit_ids) as selected(visit_id)
    join public.parking_visits as visit
      on visit.id = selected.visit_id and visit.parking_id = target_parking;
  if previous_confirmed_at is null then raise exception 'Cet enlèvement n’a pas encore été validé.'; end if;
  if new_confirmed_at < latest_entry then
    raise exception 'La date de sortie ne peut pas être antérieure à l’entrée la plus récente du bon.';
  end if;
  if new_confirmed_at = previous_confirmed_at then return previous_confirmed_at; end if;

  update public.parking_visits
    set exited_at = new_confirmed_at, exited_time_known = true
    where parking_id = target_parking and id = any(visit_ids);
  update public.parking_exit_documents
    set document = jsonb_set(release.document, '{confirmedAt}', to_jsonb(new_confirmed_at::text), true)
    where parking_id = target_parking and document_number = release_number;

  insert into public.parking_audit(parking_id, actor_id, actor_email, action, reference, details)
    values (target_parking, actor, (select email from auth.users where id = actor),
      'date_enlevement_modifiee', release_number::text,
      jsonb_build_object('loadingReference', release.reference,
        'previousConfirmedAt', previous_confirmed_at, 'newConfirmedAt', new_confirmed_at, 'plates', plates));

  return new_confirmed_at;
end;
$$;

revoke all on function public.update_parking_exit_confirmation_date(uuid, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.update_parking_exit_confirmation_date(uuid, integer, timestamptz)
  to authenticated;

notify pgrst, 'reload schema';
commit;
