begin;

create or replace function public.read_parking_entry_agent_names(target_parking uuid)
returns table (visit_id uuid, display_name text)
language sql stable security definer set search_path = '' as $$
  select
    visit.id,
    coalesce(
      nullif(btrim(user_record.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(user_record.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(user_record.raw_user_meta_data ->> 'name'), ''),
      nullif(btrim(user_record.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(user_record.raw_user_meta_data ->> 'fullName'), ''),
      'Utilisateur Parko'
    )
  from public.parking_visits as visit
  left join auth.users as user_record on user_record.id = visit.entered_by
  where visit.parking_id = target_parking
    and parko_private.can_access(target_parking);
$$;

revoke all on function public.read_parking_entry_agent_names(uuid) from public, anon, authenticated;
grant execute on function public.read_parking_entry_agent_names(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
