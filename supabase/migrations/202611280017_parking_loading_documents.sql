begin;

create table public.parking_loading_documents (
  parking_id uuid not null references public.parkings(id) on delete cascade,
  reference text not null,
  document jsonb not null,
  exit_document_number integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  primary key (parking_id, reference)
);

create index parking_loading_documents_updated
  on public.parking_loading_documents (parking_id, updated_at desc);

alter table public.parking_loading_documents enable row level security;
revoke all on public.parking_loading_documents from public, anon, authenticated;
grant select on public.parking_loading_documents to authenticated;

create policy "Read loading documents for own parking" on public.parking_loading_documents
  for select to authenticated using (parko_private.can_access(parking_id));

insert into public.parking_loading_documents (
  parking_id, reference, document, exit_document_number, created_at, updated_at, created_by
)
select
  release.parking_id,
  release.reference,
  jsonb_build_object(
    'reference', release.reference,
    'lot', release.source_data->'lot',
    'pickupDate', release.source_data->'pickupDate',
    'pickupLocation', coalesce(release.source_data->'pickupLocation', release.document->'pickupLocation', to_jsonb(''::text)),
    'transport', release.source_data->'transport',
    'vehicles', case
      when jsonb_typeof(release.source_data->'vehicles') = 'array' then release.source_data->'vehicles'
      else coalesce((
        select jsonb_agg(jsonb_build_object('plate', value->'plate', 'makeModel', value->'makeModel'))
        from jsonb_array_elements(coalesce(release.document->'rows', '[]'::jsonb)) as source_rows(value)
      ), '[]'::jsonb)
    end
  ),
  release.document_number,
  release.created_at,
  release.created_at,
  release.created_by
from public.parking_exit_documents as release
on conflict (parking_id, reference) do nothing;

create function public.save_parking_loading_document(target_parking uuid, loading jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  agent uuid := auth.uid();
  note_ref text := loading->>'reference';
  saved jsonb;
begin
  if not parko_private.can_access(target_parking) then
    raise exception 'Accès au parking refusé.' using errcode = '42501';
  end if;
  if jsonb_typeof(loading) is distinct from 'object'
    or loading - array['reference', 'lot', 'pickupDate', 'pickupLocation', 'transport', 'vehicles'] <> '{}'::jsonb
    or note_ref is null or note_ref !~ '^[A-Z0-9][A-Z0-9./_-]{0,63}$'
    or coalesce(length(btrim(loading->>'lot')), 0) not between 1 and 64
    or coalesce(length(btrim(loading->>'transport')), 0) not between 1 and 200
    or coalesce(length(coalesce(loading->>'pickupLocation', '')), 0) > 350
    or coalesce(loading->>'pickupDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or jsonb_typeof(loading->'vehicles') is distinct from 'array' then
    raise exception 'Le bon de chargement transmis est incomplet.';
  end if;
  perform (loading->>'pickupDate')::date;
  if jsonb_array_length(loading->'vehicles') not between 1 and 200 or exists (
    select 1 from jsonb_array_elements(loading->'vehicles') as row_data(value)
    group by value->>'plate' having count(*) > 1
  ) then
    raise exception 'Le bon contient un nombre de véhicules invalide ou des plaques en double.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(loading->'vehicles') as row_data(value)
    where jsonb_typeof(value) is distinct from 'object'
      or value - array['plate', 'makeModel'] <> '{}'
      or coalesce(value->>'plate', '') !~ '^[A-Z0-9]{1,32}$'
      or coalesce(length(btrim(value->>'makeModel')), 0) not between 1 and 100
  ) then
    raise exception 'Une ligne véhicule du bon de chargement est invalide.';
  end if;

  insert into public.parking_loading_documents (parking_id, reference, document, created_by)
    values (target_parking, note_ref, loading, agent)
  on conflict (parking_id, reference) do update
    set document = excluded.document, updated_at = clock_timestamp()
    where public.parking_loading_documents.exit_document_number is null
      or public.parking_loading_documents.document = excluded.document
  returning document into saved;
  if not found then
    raise exception 'Ce bon de chargement est déjà associé à un bon de sortie et ne peut plus être modifié.';
  end if;
  return jsonb_build_object(
    'document', saved,
    'exitDocumentNumber', (select exit_document_number from public.parking_loading_documents
      where parking_id = target_parking and reference = note_ref)
  );
end;
$$;

revoke all on function public.save_parking_loading_document(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_parking_loading_document(uuid, jsonb) to authenticated;

create function parko_private.sync_loading_document_exit_link()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    update public.parking_loading_documents
      set exit_document_number = null, updated_at = clock_timestamp()
      where parking_id = old.parking_id and exit_document_number = old.document_number;
    return old;
  end if;
  update public.parking_loading_documents
    set exit_document_number = new.document_number,
        document = new.source_data,
        updated_at = clock_timestamp()
    where parking_id = new.parking_id and reference = new.reference;
  return new;
end;
$$;
revoke all on function parko_private.sync_loading_document_exit_link() from public, anon, authenticated;

create trigger sync_loading_document_exit_link
  after insert or update of source_data on public.parking_exit_documents
  for each row execute function parko_private.sync_loading_document_exit_link();
create trigger clear_loading_document_exit_link
  after delete on public.parking_exit_documents
  for each row execute function parko_private.sync_loading_document_exit_link();

notify pgrst, 'reload schema';
commit;
