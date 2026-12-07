-- Each session has a separate agenda; existing records remain available in the database.
begin;
create table public.house_session_bills (
  session_id uuid not null references public.house_sessions(id),
  bill_id uuid not null references public.house_bills(id),
  added_at timestamptz not null default now(),
  primary key (session_id, bill_id)
);
alter table public.house_session_bills enable row level security;
revoke all on public.house_session_bills from public, anon, authenticated;
-- Preserve the current session's previously imported list when upgrading.
insert into public.house_session_bills (session_id, bill_id)
select s.id, b.id from public.house_sessions s cross join public.house_bills b where s.status = 'active';
-- Retain historical associations that can be recovered from ballot records.
insert into public.house_session_bills (session_id, bill_id)
select distinct session_id, bill_id from public.house_ballots on conflict do nothing;
revoke execute on function public.import_sharepoint_bills(bigint[]) from public, anon, authenticated;
revoke execute on function public.import_sharepoint_bill_details(jsonb) from public, anon, authenticated;
commit;

-- Titles are a snapshot supplied by the admin; SharePoint remains the source for current content.
begin;
create or replace function public.import_session_sharepoint_bills(p_session_id uuid, p_bills jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare item jsonb; item_id bigint; item_title text; target_bill uuid; seen bigint[] := '{}';
begin
  perform house_private.require_admin();
  perform pg_catalog.pg_advisory_xact_lock(712804, 1);
  if not exists (select 1 from public.house_sessions where id = p_session_id and status = 'active') then raise exception 'Session is no longer active' using errcode = '55000'; end if;
  if jsonb_typeof(p_bills) is distinct from 'array' then raise exception 'Invalid bill selection'; end if;
  if jsonb_array_length(p_bills) < 1 or jsonb_array_length(p_bills) > 50 then raise exception 'Select between 1 and 50 bills'; end if;
  for item in select value from jsonb_array_elements(p_bills) loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'id') is distinct from 'string' or (item->>'id') !~ '^[1-9][0-9]{0,14}$' or jsonb_typeof(item->'title') is distinct from 'string' then raise exception 'Invalid bill details'; end if;
    item_id := (item->>'id')::bigint;
    item_title := btrim(item->>'title');
    if char_length(item_title) < 1 or char_length(item_title) > 250 or item_id = any(seen) then raise exception 'Invalid bill details'; end if;
    seen := array_append(seen, item_id);
    insert into public.house_bills (title, sharepoint_id) values (item_title, item_id)
    on conflict (sharepoint_id) do update set title = excluded.title returning id into target_bill;
    insert into public.house_session_bills (session_id, bill_id) values (p_session_id, target_bill) on conflict do nothing;
  end loop;
end;
$$;
revoke execute on function public.import_session_sharepoint_bills(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.import_session_sharepoint_bills(uuid, jsonb) to authenticated;
commit;

-- One authorized snapshot; raw table access remains locked down.
begin;
create or replace function public.get_house_state()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  admin_user boolean;
  active_session public.house_sessions%rowtype;
  visible_bills jsonb;
  current_ballot jsonb;
begin
  perform house_private.require_member();
  admin_user := house_private.is_admin();

  select s.* into active_session
  from public.house_sessions s where s.status = 'active';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id, 'title', b.title, 'body', b.body,
    'status', b.status, 'created_at', b.created_at, 'sharepoint_id', b.sharepoint_id
  ) order by b.created_at, b.id), '[]'::jsonb)
  into visible_bills
  from public.house_bills b
  where (admin_user and exists (select 1 from public.house_session_bills sb where sb.session_id = active_session.id and sb.bill_id = b.id)) or b.id = active_session.current_bill_id;

  select jsonb_build_object('id', v.id, 'status', v.status,
    'bill_id', v.bill_id, 'session_id', v.session_id)
  into current_ballot
  from public.house_ballots v
  where v.session_id = active_session.id
    and v.bill_id = active_session.current_bill_id;

  return jsonb_build_object(
    'role', case when admin_user then 'admin' else 'member' end,
    'session', case when active_session.id is null then null else
      jsonb_build_object('id', active_session.id, 'status', active_session.status,
        'current_bill_id', active_session.current_bill_id,
        'created_at', active_session.created_at) end,
    'bills', visible_bills,
    'ballot', current_ballot
  );
end;
$$;
revoke execute on function public.get_house_state() from public, anon, authenticated;
grant execute on function public.get_house_state() to authenticated;
commit;

-- Presenting changes the shared display, never opens voting.
begin;
create or replace function public.present_house_bill(p_session_id uuid, p_bill_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  target_session public.house_sessions%rowtype;
begin
  perform house_private.require_admin();
  if p_session_id is null or p_bill_id is null then
    raise exception 'Session ID and bill ID are required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(712804, 1);
  select s.* into target_session from public.house_sessions s
    where s.id = p_session_id for update;
  if not found then
    raise exception 'Session not found' using errcode = 'P0002';
  end if;
  if target_session.status <> 'active' then
    raise exception 'Session is not active' using errcode = '55000';
  end if;

  -- Keep the selected document from being deleted/changed during this command.
  perform b.id from public.house_bills b where b.id = p_bill_id and exists (select 1 from public.house_session_bills sb where sb.session_id = p_session_id and sb.bill_id = b.id) for share;
  if not found then
    raise exception 'Bill not found' using errcode = 'P0002';
  end if;

  if target_session.current_bill_id is distinct from p_bill_id then
    -- Same session-before-ballot lock order as end_session. Close any open
    -- ballot in this session, including a previously hidden one.
    perform v.id from public.house_ballots v
      where v.session_id = p_session_id order by v.id for update;
    update public.house_ballots set status = 'closed'
      where session_id = p_session_id and status = 'open';
    update public.house_sessions set current_bill_id = p_bill_id
      where id = p_session_id returning * into target_session;
  end if;

  return jsonb_build_object(
    'id', target_session.id,
    'status', target_session.status,
    'current_bill_id', target_session.current_bill_id,
    'created_at', target_session.created_at
  );
end;
$$;
revoke execute on function public.present_house_bill(uuid, uuid) from public, anon, authenticated;
grant execute on function public.present_house_bill(uuid, uuid) to authenticated;
commit;
