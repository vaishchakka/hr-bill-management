begin;

-- Members with older accounts can fill in their details without uploading a photo.
alter table house_private.signup_profiles alter column photo drop not null;

create table house_private.meeting_attendance (
  member_id uuid not null references public.house_members(user_id) on delete cascade,
  session_id uuid not null references public.house_sessions(id) on delete cascade,
  status text not null check (status in ('attended', 'missed')),
  primary key (member_id, session_id)
);

alter table house_private.meeting_attendance enable row level security;
revoke all on house_private.meeting_attendance from public, anon, authenticated;

create function public.read_my_house_profile()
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

  select count(*) filter (where a.status = 'attended'),
         count(*) filter (where a.status = 'missed')
  into attended, missed
  from house_private.meeting_attendance a
  join public.house_sessions s on s.id = a.session_id
  where a.member_id = caller and s.status = 'ended';

  return jsonb_build_object('profile', profile, 'attended', attended, 'missed', missed);
end;
$$;

create function public.save_my_house_profile(p_profile jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform house_private.require_member();

  insert into house_private.signup_profiles as saved (user_id, full_name, phone, office_hours, committees, photo)
  values (
    auth.uid(),
    btrim(p_profile ->> 'full_name'),
    btrim(p_profile ->> 'phone'),
    btrim(p_profile ->> 'office_hours'),
    btrim(p_profile ->> 'committees'),
    p_profile ->> 'photo'
  )
  on conflict (user_id) do update set
    full_name = excluded.full_name,
    phone = excluded.phone,
    office_hours = excluded.office_hours,
    committees = excluded.committees,
    photo = coalesce(excluded.photo, saved.photo);
end;
$$;

revoke execute on function public.read_my_house_profile(), public.save_my_house_profile(jsonb) from public, anon, authenticated;
grant execute on function public.read_my_house_profile(), public.save_my_house_profile(jsonb) to authenticated;

commit;
