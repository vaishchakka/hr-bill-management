begin;

create or replace function public.read_my_house_profile()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  profile jsonb;
  attended bigint;
  missed bigint;
begin
  perform house_private.require_member();

  select to_jsonb(p) - 'user_id' into profile
  from house_private.signup_profiles p
  where p.user_id = caller;

  -- Use recorded check-ins even when the corresponding profile row is missing.
  with records as (
    select a.session_id, a.status = 'attended' as checked_in
      from house_private.meeting_attendance a
      where a.member_id = caller
    union all
    select w.session_id, true
      from house_private.attendance_checkins c
      join house_private.attendance_windows w on w.id = c.window_id
      where c.member_id = caller
  ), completed as (
    select r.session_id, bool_or(r.checked_in) as checked_in
      from records r
      join public.house_sessions s on s.id = r.session_id
      where s.status = 'ended'
      group by r.session_id
  )
  select count(*) filter (where checked_in),
         count(*) filter (where not checked_in)
  into attended, missed
  from completed;

  return jsonb_build_object('profile', profile, 'attended', attended, 'missed', missed);
end;
$$;

commit;
