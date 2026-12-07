begin;

create function public.read_attendance_report()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  report jsonb;
begin
  perform house_private.require_admin();

  with windows as (
    select w.session_id, min(w.started_at) as started_at
    from house_private.attendance_windows w
    group by w.session_id
  ), meetings as (
    select s.id, coalesce(w.started_at, s.created_at) as started_at,
           w.session_id is not null as took_attendance
    from public.house_sessions s
    left join windows w on w.session_id = s.id
    where s.status = 'ended'
      and (w.session_id is not null or exists (
        select 1 from house_private.meeting_attendance a where a.session_id = s.id
      ))
  ), records as (
    select a.member_id, a.session_id, a.status = 'attended' as attended
    from house_private.meeting_attendance a
    union all
    select c.member_id, w.session_id, true
    from house_private.attendance_checkins c
    join house_private.attendance_windows w on w.id = c.window_id
  ), attendance as (
    select member_id, session_id, bool_or(attended) as attended
    from records
    group by member_id, session_id
  ), roster as (
    select coalesce(nullif(trim(p.full_name), ''), u.email, 'Member') as name,
           m.role, m.user_id, stats.attended, stats.missed, stats.statuses
    from public.house_members m
    left join house_private.signup_profiles p on p.user_id = m.user_id
    left join auth.users u on u.id = m.user_id
    cross join lateral (
      select count(*) filter (where a.attended) as attended,
             count(*) filter (where a.attended is not true) as missed,
             coalesce(jsonb_object_agg(t.id,
               case when a.attended then 'Attended' else 'Missed' end), '{}'::jsonb) as statuses
      from meetings t
      left join attendance a on a.session_id = t.id and a.member_id = m.user_id
      where a.member_id is not null or (t.took_attendance and m.created_at <= t.started_at)
    ) stats
    where m.role in ('member', 'admin')
  )
  select jsonb_build_object(
    'meetings', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'started_at', started_at)
      order by started_at desc, id) from meetings), '[]'::jsonb),
    'members', coalesce((select jsonb_agg(to_jsonb(r) - 'user_id'
      order by r.missed desc, lower(r.name), r.user_id) from roster r), '[]'::jsonb)
  ) into report;

  return report;
end;
$$;

revoke all on function public.read_attendance_report() from public, anon, authenticated;
grant execute on function public.read_attendance_report() to authenticated;

commit;
