-- Run after migrations through 028 in the Supabase SQL Editor. Everything rolls back.
begin;
insert into auth.users (id, email) values
 ('00000000-0000-4000-8000-000000000091', 'attendance-admin@example.com'),
 ('00000000-0000-4000-8000-000000000092', 'attendance-member@example.com'),
 ('00000000-0000-4000-8000-000000000093', 'attendance-other@example.com');
insert into public.house_members (user_id, role) values
 ('00000000-0000-4000-8000-000000000091', 'admin'),
 ('00000000-0000-4000-8000-000000000092', 'member'),
 ('00000000-0000-4000-8000-000000000093', 'member');
update house_private.attendance_windows set ended_at = now() where ended_at is null;
update public.house_sessions set status = 'inactive', current_bill_id = null where status = 'active';
insert into public.house_sessions(id, status) values ('00000000-0000-4000-8000-000000000094', 'active');
insert into public.house_bills(id, title, body)
values ('00000000-0000-4000-8000-000000000095', 'Attendance fixture', 'Private bill body');
insert into public.house_session_bills(session_id, bill_id)
values ('00000000-0000-4000-8000-000000000094', '00000000-0000-4000-8000-000000000095');
select set_config('test.session_id', '00000000-0000-4000-8000-000000000094', true);
select set_config('test.bill_id', '00000000-0000-4000-8000-000000000095', true);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000091"}', true);
select public.present_house_bill(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid);
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'open');
do $$ begin
 if public.get_house_state()->'bills'->0->>'body' is distinct from 'Private bill body' then
   raise exception 'Admin lost access before check-in';
 end if;
end $$;
select public.start_attendance();
do $$ declare a jsonb; begin
 a := public.read_attendance();
 if not (a->>'open')::boolean or a->>'code' !~ '^[0-9]{6}$' then raise exception 'Admin cannot read current code'; end if;
end $$;
-- Preserve the code within this transaction so the member can simulate seeing the screen.
select set_config('test.attendance_code', public.read_attendance()->>'code', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000092"}', true);
do $$ declare a jsonb; snapshot jsonb; begin
 a := public.read_attendance();
 snapshot := public.get_house_state();
 if snapshot->>'attendance_required' is distinct from 'true'
    or snapshot->'session' is distinct from 'null'::jsonb
    or snapshot->'bills' is distinct from '[]'::jsonb
    or snapshot->'ballot' is distinct from 'null'::jsonb then
   raise exception 'Unchecked member received House session data';
 end if;
 begin
   perform public.cast_house_vote(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'Yea');
   raise exception 'Unchecked member cast a vote';
 exception when insufficient_privilege then null;
 end;
 if a ? 'code' or a ? 'history' then raise exception 'Member received admin data'; end if;
 begin perform public.start_attendance(); raise exception 'Member opened attendance'; exception when insufficient_privilege then null; end;
 if not (public.check_in_attendance(current_setting('test.attendance_code'))->>'ok')::boolean then raise exception 'Valid check-in failed'; end if;
 if not (public.check_in_attendance(current_setting('test.attendance_code'))->>'ok')::boolean then raise exception 'Repeated check-in failed'; end if;
 if not (public.read_attendance()->>'checked_in')::boolean then raise exception 'Check-in missing'; end if;
 snapshot := public.get_house_state();
 if snapshot->'bills'->0->>'body' is distinct from 'Private bill body'
    or snapshot->'ballot'->>'status' is distinct from 'open' then
   raise exception 'Successful check-in did not unlock the bill and ballot';
 end if;
 perform public.cast_house_vote(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'Yea');
 if (public.read_my_house_profile()->>'attended')::int is distinct from 0 then
   raise exception 'Profile counted attendance before the House session ended';
 end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000093"}', true);
do $$ begin
 if (public.read_my_house_profile()->>'attended')::int is distinct from 0 then
   raise exception 'Another member’s check-in was counted';
 end if;
 if public.check_in_attendance('xxxxxx')->>'error' is null then raise exception 'Bad code accepted'; end if;
 if not (public.check_in_attendance(current_setting('test.attendance_code'))->>'ok')::boolean then raise exception 'Shared code rejected'; end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000091"}', true);
do $$ declare a jsonb; begin
 a := public.read_attendance();
 if jsonb_array_length(a->'history'->0->'members') <> 2 then raise exception 'Expected two check-ins'; end if;
 perform public.end_attendance();
 if (public.read_attendance()->>'open')::boolean then raise exception 'Attendance did not close'; end if;
end $$;
reset role;
do $$ begin
 if (select count(*) from house_private.meeting_attendance where session_id = '00000000-0000-4000-8000-000000000094' and status = 'attended') <> 2 then raise exception 'Profile attendance was not recorded'; end if;
end $$;
-- Simulate a historical check-in without a matching profile attendance row.
delete from house_private.meeting_attendance
where session_id = '00000000-0000-4000-8000-000000000094'
  and member_id = '00000000-0000-4000-8000-000000000092';

set local role authenticated;
select public.end_house_session('00000000-0000-4000-8000-000000000094');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000092"}', true);
do $$ begin
 if (public.read_my_house_profile()->>'attended')::int is distinct from 1 then
   raise exception 'Profile omitted the recorded check-in after the session ended';
 end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000093"}', true);
do $$ begin
 if (public.read_my_house_profile()->>'attended')::int is distinct from 1 then
   raise exception 'Profile counted the same session more than once';
 end if;
end $$;
rollback;
