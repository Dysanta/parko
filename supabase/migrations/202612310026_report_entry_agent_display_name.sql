begin;

-- Keep the register and the report on the same display-name policy.
create or replace function parko_private.entry_agent_display_name(metadata jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare
  field_name text;
  candidate text;
begin
  foreach field_name in array array['display_name', 'displayName', 'name', 'full_name', 'fullName'] loop
    continue when jsonb_typeof(metadata -> field_name) is distinct from 'string';
    candidate := btrim(metadata ->> field_name, E' \t\r\n');
    -- Some identity providers put the email or user ID in a name field.
    continue when candidate = '' or candidate like '%@%'
      or candidate ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    return candidate;
  end loop;
  return 'Agent non renseigné';
end;
$$;

revoke all on function parko_private.entry_agent_display_name(jsonb) from public, anon, authenticated;

create or replace function public.read_parking_entry_agent_names(target_parking uuid, target_visit_ids uuid[])
returns table (visit_id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select visit.id, parko_private.entry_agent_display_name(agent.raw_user_meta_data)
  from public.parking_visits as visit
  left join auth.users as agent on agent.id = visit.entered_by
  where visit.parking_id = target_parking
    and visit.id = any(target_visit_ids)
    and parko_private.can_access(target_parking);
$$;

-- Reports use a separate snapshot, shared by the vehicle cards and CSV/PDF exports.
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
        'entryAgentName', parko_private.entry_agent_display_name(agent.raw_user_meta_data),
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
      from public.parking_visits as v
      left join auth.users as agent on agent.id = v.entered_by
      where v.parking_id = target_parking
    ), '[]'::jsonb)
  )
  where parko_private.can_access(target_parking);
$$;

revoke all on function public.read_parking_reports(uuid), public.read_parking_entry_agent_names(uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.read_parking_reports(uuid), public.read_parking_entry_agent_names(uuid, uuid[])
  to authenticated;

notify pgrst, 'reload schema';
commit;
