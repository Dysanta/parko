begin;

alter table public.parkings add column next_entry_document_number bigint not null default 1;

-- The issued document retains its snapshot if an erroneous stay is removed.
create table public.parking_entry_documents (
  parking_id uuid not null references public.parkings(id) on delete cascade,
  document_number bigint not null,
  request_id uuid not null,
  issued_by uuid references auth.users(id) on delete set null,
  document jsonb not null,
  primary key (parking_id, document_number),
  unique (parking_id, request_id)
);

create table public.parking_entry_document_visits (
  visit_id uuid primary key references public.parking_visits(id) on delete cascade,
  parking_id uuid not null,
  document_number bigint not null,
  foreign key (parking_id, document_number)
    references public.parking_entry_documents (parking_id, document_number) on delete cascade
);

alter table public.parking_entry_documents enable row level security;
alter table public.parking_entry_document_visits enable row level security;
revoke all on public.parking_entry_documents, public.parking_entry_document_visits from public, anon, authenticated;
grant select on public.parking_entry_documents, public.parking_entry_document_visits to authenticated;
create policy "Read parking entry documents" on public.parking_entry_documents for select to authenticated
  using (parko_private.can_access(parking_id));
create policy "Read parking entry document visits" on public.parking_entry_document_visits for select to authenticated
  using (parko_private.can_access(parking_id));

create function public.issue_parking_entry_document(
  target_parking uuid, creation_id uuid, document_kind text, selected_visits uuid[]
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  count_requested integer := coalesce(cardinality(selected_visits), 0);
  number_to_issue bigint;
  existing public.parking_entry_documents%rowtype;
  parking_name text;
  snapshots jsonb;
  result jsonb;
  assigned_number bigint;
  agent uuid := auth.uid();
  agent_email text;
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  if creation_id is null or document_kind is null
    or document_kind not in ('individual', 'batch')
    or (document_kind = 'individual' and count_requested <> 1)
    or (document_kind = 'batch' and count_requested not between 2 and 200)
    or count_requested <> (select count(distinct id) from unnest(selected_visits) as items(id)) then
    raise exception 'Sélection invalide pour ce bon d’entrée.';
  end if;

  select next_entry_document_number, name into number_to_issue, parking_name
    from public.parkings where id = target_parking for update;
  select * into existing from public.parking_entry_documents
    where parking_id = target_parking and request_id = creation_id;
  if found then
    if existing.issued_by is distinct from agent or existing.document->>'kind' is distinct from document_kind
      or (select array_agg((item->>'visitId')::uuid order by ordinal)
        from jsonb_array_elements(existing.document->'rows') with ordinality as items(item, ordinal))
        is distinct from selected_visits then
      raise exception 'Cette demande correspond à un autre bon d’entrée.';
    end if;
    return existing.document;
  end if;

  select member.document_number into assigned_number from public.parking_entry_document_visits as member
    where member.parking_id = target_parking and member.visit_id = any(selected_visits) limit 1;
  if found then
    raise exception 'Un véhicule figure déjà sur le bon d’entrée %.', assigned_number;
  end if;

  select jsonb_agg(jsonb_build_object(
      'visitId', visit.id, 'plate', visit.plate, 'enteredAt', visit.entered_at, 'entryTimeKnown', visit.entered_time_known,
      'keyNumber', visit.key_number, 'aisle', visit.aisle, 'makeModel', visit.make_model
    ) order by requested.ordinal)
    into snapshots
    from unnest(selected_visits) with ordinality as requested(id, ordinal)
    join public.parking_visits visit on visit.parking_id = target_parking and visit.id = requested.id
      and visit.exited_at is null;
  if coalesce(jsonb_array_length(snapshots), 0) <> count_requested then
    raise exception 'Un véhicule sélectionné a quitté le parking ou a été supprimé.';
  end if;
  select email into agent_email from auth.users where id = agent;
  result := jsonb_build_object('number', number_to_issue, 'kind', document_kind,
    'issuedAt', clock_timestamp(), 'issuedBy', agent_email, 'parkingName', parking_name, 'rows', snapshots);

  insert into public.parking_entry_documents (parking_id, document_number, request_id, issued_by, document)
    values (target_parking, number_to_issue, creation_id, agent, result);
  insert into public.parking_entry_document_visits (visit_id, parking_id, document_number)
    select id, target_parking, number_to_issue from unnest(selected_visits) as items(id);
  update public.parkings set next_entry_document_number = number_to_issue + 1 where id = target_parking;
  return result;
end;
$$;

revoke all on function public.issue_parking_entry_document(uuid, uuid, text, uuid[]) from public, anon, authenticated;
grant execute on function public.issue_parking_entry_document(uuid, uuid, text, uuid[]) to authenticated;
notify pgrst, 'reload schema';

commit;
