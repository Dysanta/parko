begin;

alter table public.parking_audit
  add column actor_email text,
  add column details jsonb;

-- Storage removes objects in an internal transaction that does not carry the user's JWT.
-- Bind the deletion to a single authenticated request before allowing Storage to remove it.
create table parko_private.photo_deletion_requests (
  visit_id uuid primary key references public.parking_visits(id) on delete cascade,
  actor_id uuid not null,
  actor_email text,
  expires_at timestamptz not null
);
revoke all on parko_private.photo_deletion_requests from public, anon, authenticated;

create function public.prepare_parking_entry_photo_deletion(target_parking uuid, target_visit uuid)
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
  if visit.exited_at is not null then raise exception 'Le véhicule a déjà quitté le parking.'; end if;

  insert into parko_private.photo_deletion_requests as request (visit_id, actor_id, actor_email, expires_at)
  values (target_visit, auth.uid(), (select email from auth.users where id = auth.uid()), clock_timestamp() + interval '5 minutes')
  on conflict (visit_id) do update
    set actor_id = excluded.actor_id, actor_email = excluded.actor_email, expires_at = excluded.expires_at
    where request.actor_id = excluded.actor_id or request.expires_at <= clock_timestamp();
  if not found then
    raise exception 'Un autre responsable a déjà demandé la suppression de cette photo. Réessaie dans quelques minutes.';
  end if;
end;
$$;
revoke all on function public.prepare_parking_entry_photo_deletion(uuid, uuid) from public, anon, authenticated;
grant execute on function public.prepare_parking_entry_photo_deletion(uuid, uuid) to authenticated;

create or replace function parko_private.can_change_plate_photo(object_name text, removing boolean)
returns boolean language sql volatile security definer set search_path = '' as $$
  select exists (
    select 1 from public.parking_visits as visit
    where object_name = visit.parking_id::text || '/' || visit.id::text
      and visit.expects_photo and visit.exited_at is null
      and case when removing then parko_private.can_access(visit.parking_id, 'responsable') and exists (
        select 1 from parko_private.photo_deletion_requests as request
          where request.visit_id = visit.id and request.actor_id = auth.uid() and request.expires_at > clock_timestamp()
      ) else visit.entered_by = auth.uid() and parko_private.can_access(visit.parking_id) end
    for key share
  );
$$;

create function parko_private.record_parking_deletion(
  target_parking uuid, event_name text, item text, context jsonb, actor uuid default auth.uid(), email_at_request text default null
)
returns void language sql security definer set search_path = '' as $$
  insert into public.parking_audit(parking_id, actor_id, actor_email, action, reference, details)
  values (target_parking, actor, coalesce(email_at_request, (select email from auth.users where id = actor)), event_name, item, context);
$$;
revoke all on function parko_private.record_parking_deletion(uuid, text, text, jsonb, uuid, text) from public, anon, authenticated;

create function parko_private.record_service_deletion(visit public.parking_visits, service public.parking_visit_services)
returns void language sql security definer set search_path = '' as $$
  select parko_private.record_parking_deletion(visit.parking_id, 'prestation_retiree', service.id::text,
    jsonb_build_object('visitId', visit.id, 'plate', visit.plate, 'serviceKind', service.kind, 'performedOn', service.performed_on));
$$;
revoke all on function parko_private.record_service_deletion(public.parking_visits, public.parking_visit_services)
  from public, anon, authenticated;

create function parko_private.audit_parking_deletion()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  visit public.parking_visits%rowtype;
  service public.parking_visit_services%rowtype;
  request parko_private.photo_deletion_requests%rowtype;
  target uuid;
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
      select * into visit from public.parking_visits
        where parking_id = target and id::text = split_part(old.name, '/', 2);
      delete from parko_private.photo_deletion_requests
        where visit_id = visit.id and expires_at > clock_timestamp()
        returning * into request;
      perform parko_private.record_parking_deletion(target, 'photo_supprimee', coalesce(visit.id::text, old.name),
        jsonb_build_object('plate', visit.plate, 'objectPath', old.name),
        coalesce(auth.uid(), request.actor_id),
        case when auth.uid() is null or auth.uid() = request.actor_id then request.actor_email end);
    else
      raise exception 'Table non prise en charge par le journal des suppressions PARKO.';
  end case;
  return old;
end;
$$;
revoke all on function parko_private.audit_parking_deletion() from public, anon, authenticated;

create trigger audit_parking_visit_deletion before delete on public.parking_visits
  for each row execute function parko_private.audit_parking_deletion();
create trigger audit_parking_document_deletion after delete on public.parking_exit_documents
  for each row execute function parko_private.audit_parking_deletion();
create trigger audit_parking_service_deletion after delete on public.parking_visit_services
  for each row execute function parko_private.audit_parking_deletion();
-- Keep the original trigger for service creation. Deletion now includes the service and vehicle.
drop trigger audit_parking_visit_services on public.parking_visit_services;
create trigger audit_parking_visit_services after insert on public.parking_visit_services
  for each row execute function parko_private.audit_parking_changes();
-- The Storage API still performs file removal. Observe the metadata deletion in its transaction.
create trigger audit_parko_photo_deletion after delete on storage.objects
  for each row when (old.bucket_id = 'parko-plates') execute function parko_private.audit_parking_deletion();

-- Move the existing RPC audit writes into the deletion triggers.
create or replace function public.clear_parking_entry_photo(target_parking uuid, target_visit uuid)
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
  delete from parko_private.photo_deletion_requests where visit_id = target_visit;
  if not exists (select 1 from public.parking_audit where parking_id = target_parking
    and action = 'photo_supprimee' and reference = target_visit::text and details is not null) then
    perform parko_private.record_parking_deletion(target_parking, 'reference_photo_retiree', target_visit::text,
      jsonb_build_object('plate', visit.plate));
  end if;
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
  if visit.expects_photo or exists (select 1 from storage.objects where bucket_id = 'parko-plates'
    and name = target_parking::text || '/' || target_visit::text) then
    raise exception 'Supprime d’abord la photo liée à cette entrée.';
  end if;

  delete from public.parking_visits where id = target_visit;
end;
$$;

create or replace function public.delete_parking_exit_document(target_parking uuid, release_number integer)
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
end;
$$;

notify pgrst, 'reload schema';

commit;
