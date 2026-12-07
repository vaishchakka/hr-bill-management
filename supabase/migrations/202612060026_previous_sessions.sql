begin;

alter table public.house_sessions
  add column if not exists show_in_history boolean not null default false;

create function house_private.record_session_history()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.show_in_history := true;
  return new;
end;
$$;

create trigger record_session_history
before update of status on public.house_sessions
for each row when (old.status = 'active' and new.status = 'ended')
execute function house_private.record_session_history();

create or replace function public.read_previous_house_sessions(p_session_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
begin
  perform house_private.require_admin();

  if p_session_id is null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'created_at', s.created_at,
      'bill_count', (select count(*) from public.house_session_bills where session_id = s.id)
    ) order by s.created_at desc, s.id), '[]'::jsonb)
    into result from public.house_sessions s
    where s.status = 'ended' and s.show_in_history;
    return result;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'title', b.title, 'body', b.body, 'sharepoint_id', b.sharepoint_id
  ) order by agenda.added_at, b.id), '[]'::jsonb)
  into result
  from public.house_sessions s
  join public.house_session_bills agenda on agenda.session_id = s.id
  join public.house_bills b on b.id = agenda.bill_id
  where s.id = p_session_id and s.status = 'ended' and s.show_in_history;
  return result;
end;
$$;

revoke all on function public.read_previous_house_sessions(uuid) from public, anon, authenticated;
grant execute on function public.read_previous_house_sessions(uuid) to authenticated;

commit;
