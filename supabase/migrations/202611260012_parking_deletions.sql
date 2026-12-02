begin;

-- Serialize Storage mutations with changes to the vehicle or its photo reference.
create function parko_private.can_change_plate_photo(object_name text, removing boolean)
returns boolean language sql volatile security definer set search_path = '' as $$
  select exists (
    select 1 from public.parking_visits as visit
    where object_name = visit.parking_id::text || '/' || visit.id::text
      and visit.expects_photo and visit.exited_at is null
      and case when removing then parko_private.can_access(visit.parking_id, 'responsable')
        else visit.entered_by = auth.uid() and parko_private.can_access(visit.parking_id)
      end
    for key share
  );
$$;

revoke all on function parko_private.can_change_plate_photo(text, boolean) from public, anon, authenticated;
grant execute on function parko_private.can_change_plate_photo(text, boolean) to authenticated;

alter policy "Upload photo for own entry" on storage.objects
  with check (bucket_id = 'parko-plates' and parko_private.can_change_plate_photo(name, false));

create policy "Managers remove active plate photos" on storage.objects for delete to authenticated
  using (bucket_id = 'parko-plates' and parko_private.can_change_plate_photo(name, true));

create function public.clear_parking_entry_photo(target_parking uuid, target_visit uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
begin
  if not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;

  select * into visit from public.parking_visits
    where id = target_visit and parking_id = target_parking for update;
  if not found or not visit.expects_photo then return; end if;
  -- Storage only removes photos of active vehicles. Finish recording a successful
  -- removal even if pickup was validated between that request and this one.
  if exists (select 1 from storage.objects where bucket_id = 'parko-plates'
    and name = target_parking::text || '/' || target_visit::text) then
    raise exception 'La photo est encore dans le stockage. Réessaie la suppression.';
  end if;

  update public.parking_visits set expects_photo = false where id = target_visit;
  insert into public.parking_audit(parking_id, actor_id, action, reference)
    values (target_parking, auth.uid(), 'photo_supprimee', target_visit::text);
end;
$$;

create function public.delete_parking_entry(target_parking uuid, target_visit uuid)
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
  if visit.expects_photo or exists (select 1 from storage.objects where bucket_id = 'parko-plates'
    and name = target_parking::text || '/' || target_visit::text) then
    raise exception 'Supprime d’abord la photo liée à cette entrée.';
  end if;

  delete from public.parking_visits where id = target_visit;
  insert into public.parking_audit(parking_id, actor_id, action, reference)
    values (target_parking, auth.uid(), 'entree_supprimee', target_visit::text);
end;
$$;

create function public.delete_parking_exit_document(target_parking uuid, release_number integer)
returns void language plpgsql security definer set search_path = '' as $$
declare
  release public.parking_exit_documents%rowtype;
begin
  if not parko_private.can_access(target_parking, 'responsable') then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;

  perform 1 from public.parkings where id = target_parking for update;
  select * into release from public.parking_exit_documents
    where parking_id = target_parking and document_number = release_number for update;
  if not found then return; end if;
  if release.document->>'confirmedAt' is not null or (
    release.cancelled_at is null and jsonb_array_length(release.document->'rows') > 0
    and not exists (
      select 1 from jsonb_array_elements(release.document->'rows') as item(row_data)
      left join public.parking_visits as visit
        on visit.parking_id = target_parking and visit.id::text = item.row_data->>'visitId'
      where visit.exited_at is null or visit.loading_note is distinct from release.reference
    )
  ) then raise exception 'Cet enlèvement est déjà validé.'; end if;

  delete from public.parking_exit_documents
    where parking_id = target_parking and document_number = release_number;
  insert into public.parking_audit(parking_id, actor_id, action, reference)
    values (target_parking, auth.uid(), 'bon_supprime', release_number::text);
end;
$$;

revoke all on function public.clear_parking_entry_photo(uuid, uuid),
  public.delete_parking_entry(uuid, uuid), public.delete_parking_exit_document(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.clear_parking_entry_photo(uuid, uuid),
  public.delete_parking_entry(uuid, uuid), public.delete_parking_exit_document(uuid, integer)
  to authenticated;

notify pgrst, 'reload schema';

commit;
