begin;
-- Attendance windows belong to a house meeting. Codes never leave admin RPCs.
create table house_private.attendance_windows (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.house_sessions(id),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  code text not null,
  code_period bigint not null
);
create unique index attendance_one_open on house_private.attendance_windows ((true)) where ended_at is null;
create table house_private.attendance_checkins (
  window_id uuid not null references house_private.attendance_windows(id),
  member_id uuid not null references public.house_members(user_id),
  checked_in_at timestamptz not null default now(),
  primary key (window_id, member_id)
);
create table house_private.attendance_attempts (
  member_id uuid primary key references public.house_members(user_id),
  started_at timestamptz not null,
  attempts integer not null
);
alter table house_private.attendance_windows enable row level security;
alter table house_private.attendance_checkins enable row level security;
alter table house_private.attendance_attempts enable row level security;
revoke all on house_private.attendance_windows, house_private.attendance_checkins, house_private.attendance_attempts from public, anon, authenticated;

create function house_private.attendance_rotate(p_id uuid) returns house_private.attendance_windows
language plpgsql security definer set search_path = '' as $$
declare w house_private.attendance_windows; step bigint := floor(extract(epoch from clock_timestamp()) / 15)::bigint;
begin
  select * into w from house_private.attendance_windows where id = p_id for update;
  if w.code_period <> step then
    -- UUID v4 is generated with the database's secure random generator.
    update house_private.attendance_windows set code = lpad(((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint % 1000000)::text), 6, '0'), code_period = step where id = p_id returning * into w;
  end if;
  return w;
end $$;
revoke all on function house_private.attendance_rotate(uuid) from public, anon, authenticated;

create function public.start_attendance() returns void language plpgsql security definer set search_path = '' as $$
declare sid uuid; wid uuid;
begin
  perform house_private.require_admin();
  perform pg_advisory_xact_lock(712804, 1);
  select id into sid from public.house_sessions where status = 'active' for update;
  if sid is null then raise exception 'Start a house session first'; end if;
  update house_private.attendance_windows set ended_at = clock_timestamp() where ended_at is null and session_id <> sid;
  select id into wid from house_private.attendance_windows where ended_at is null and session_id = sid;
  if wid is null then
    insert into house_private.attendance_windows(session_id, code, code_period) values (sid, '', -1) returning id into wid;
  end if;
  perform house_private.attendance_rotate(wid);
end $$;

create function public.end_attendance() returns void language plpgsql security definer set search_path = '' as $$
begin
  perform house_private.require_admin();
  update house_private.attendance_windows set ended_at = clock_timestamp() where ended_at is null;
end $$;

create function public.read_attendance() returns jsonb language plpgsql security definer set search_path = '' as $$
declare w house_private.attendance_windows; admin_user boolean; result jsonb; now_at timestamptz := clock_timestamp();
begin
  perform house_private.require_member();
  admin_user := house_private.is_admin();
  select a.* into w from house_private.attendance_windows a join public.house_sessions s on s.id = a.session_id where a.ended_at is null and s.status = 'active';
  if w.id is not null and admin_user then w := house_private.attendance_rotate(w.id); end if;
  result := jsonb_build_object('open', w.id is not null, 'checked_in', exists(select 1 from house_private.attendance_checkins c where c.window_id = w.id and c.member_id = auth.uid()));
  if admin_user then
    result := result || jsonb_build_object('code', case when w.id is null then null else w.code end, 'expires_at', case when w.id is null then null else to_timestamp((w.code_period + 1) * 15) end, 'server_time', now_at,
    'history', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'started_at', x.started_at, 'ended_at', x.ended_at, 'meeting_active', x.meeting_active, 'members', x.members) order by x.started_at desc) from (
      select a.id, a.started_at, a.ended_at, (s.status = 'active') as meeting_active,
      coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(p.full_name, ''), u.email, 'Member'), 'checked_in_at', c.checked_in_at) order by c.checked_in_at) from house_private.attendance_checkins c left join house_private.signup_profiles p on p.user_id = c.member_id left join auth.users u on u.id = c.member_id where c.window_id = a.id), '[]'::jsonb) as members
      from house_private.attendance_windows a join public.house_sessions s on s.id = a.session_id order by a.started_at desc limit 50
    ) x), '[]'::jsonb));
  end if;
  return result;
end $$;

create function public.check_in_attendance(p_code text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare w house_private.attendance_windows; attempt house_private.attendance_attempts; now_at timestamptz := clock_timestamp();
begin
  perform house_private.require_member();
  insert into house_private.attendance_attempts as a(member_id, started_at, attempts) values (auth.uid(), now_at, 1)
  on conflict (member_id) do update set started_at = case when a.started_at <= now_at - interval '1 minute' then now_at else a.started_at end, attempts = case when a.started_at <= now_at - interval '1 minute' then 1 else a.attempts + 1 end returning * into attempt;
  if attempt.attempts > 10 then return jsonb_build_object('error', 'Too many attempts. Please wait a minute.'); end if;
  select a.* into w from house_private.attendance_windows a join public.house_sessions s on s.id = a.session_id where a.ended_at is null and s.status = 'active' for update of a;
  if w.id is null then return jsonb_build_object('error', 'Attendance is not open.'); end if;
  w := house_private.attendance_rotate(w.id);
  if p_code is null or p_code !~ '^[0-9]{6}$' or p_code <> w.code then return jsonb_build_object('error', 'That code has expired or is incorrect. Try the current code.'); end if;
  insert into house_private.attendance_checkins(window_id, member_id) values(w.id, auth.uid()) on conflict do nothing;
  insert into house_private.meeting_attendance(member_id, session_id, status) values(auth.uid(), w.session_id, 'attended') on conflict (member_id, session_id) do update set status = 'attended';
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.start_attendance(), public.end_attendance(), public.read_attendance(), public.check_in_attendance(text) from public, anon, authenticated;
grant execute on function public.start_attendance(), public.end_attendance(), public.read_attendance(), public.check_in_attendance(text) to authenticated;
commit;
