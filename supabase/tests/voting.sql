-- Run in Supabase SQL Editor after migration 029. Fixtures are rolled back.
begin;
select set_config('test.roster_size', (house_private.voting_roster_size() + 2)::text, true);
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000101', 'voting-fixture-admin@gatech.edu'),
  ('00000000-0000-4000-8000-000000000102', 'voting-fixture-member@gatech.edu');
insert into public.house_members (user_id, role) values
  ('00000000-0000-4000-8000-000000000101', 'admin'),
  ('00000000-0000-4000-8000-000000000102', 'member');
insert into house_private.email_roster (email, claimed_by) values
  ('voting-fixture-member@gatech.edu', '00000000-0000-4000-8000-000000000102'),
  ('voting-fixture-unclaimed@gatech.edu', null);
select set_config('test.session_id', '00000000-0000-4000-8000-000000000103', true);
select set_config('test.bill_id', '00000000-0000-4000-8000-000000000104', true);
update public.house_sessions set status = 'inactive', current_bill_id = null where status = 'active';
insert into public.house_sessions (id, status) values (current_setting('test.session_id')::uuid, 'active');
with attendance as (
  insert into house_private.attendance_windows (session_id, ended_at, code, code_period)
  values (current_setting('test.session_id')::uuid, now(), '000000', 0)
  returning id
)
insert into house_private.attendance_checkins (window_id, member_id)
select id, '00000000-0000-4000-8000-000000000102' from attendance;
insert into public.house_bills (id, title) values (current_setting('test.bill_id')::uuid, 'Voting fixture');
insert into public.house_session_bills (session_id, bill_id)
values (current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000101"}', true);
select public.present_house_bill(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid);
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'open');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000102"}', true);
do $$
declare
  sid uuid := current_setting('test.session_id')::uuid;
  bid uuid := current_setting('test.bill_id')::uuid;
  roster integer := current_setting('test.roster_size')::integer;
  ballot jsonb;
begin
  begin
    perform public.manage_house_voting(sid, bid, 'close');
    raise exception 'Member closed voting';
  exception when insufficient_privilege then null;
  end;
  perform public.cast_house_vote(sid, bid, 'Yea');
  perform public.cast_house_vote(sid, bid, 'Nay');
  perform public.cast_house_vote(sid, bid, 'Abstain');
  ballot := public.get_house_state()->'ballot';
  if ballot ?| array['roster_size', 'quorum', 'voted', 'remaining', 'results']
     or ballot->>'my_vote' is distinct from 'Abstain' then
    raise exception 'Private turnout was exposed or the vote receipt was missing';
  end if;
  begin
    perform public.manage_house_voting(sid, bid, 'share_progress');
    raise exception 'Member shared turnout';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000101"}', true);
  perform public.manage_house_voting(sid, bid, 'share_progress');
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000102"}', true);
  ballot := public.get_house_state()->'ballot';
  if (ballot->>'roster_size')::integer is distinct from roster
     or (ballot->>'quorum')::integer is distinct from ceil(roster * 2.0 / 3)::integer
     or (ballot->>'voted')::integer is distinct from 1
     or (ballot->>'remaining')::integer is distinct from (ceil(roster * 2.0 / 3)::integer - 1)
     or ballot->>'my_vote' is distinct from 'Abstain' or ballot ? 'results' then
    raise exception 'Incorrect roster, vote count, or privacy before publication';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000101"}', true);
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'close');
do $$
begin
  if (public.get_house_state()->'ballot') ? 'results' then raise exception 'Closed tally was exposed'; end if;
  begin
    perform public.cast_house_vote(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'Yea');
    raise exception 'Accepted a vote after closing';
  exception when object_not_in_prerequisite_state then null;
  end;
end $$;
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'publish');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000102"}', true);
do $$
declare ballot jsonb := public.get_house_state()->'ballot';
begin
  if ballot->>'status' is distinct from 'finalized'
     or ballot->'results' is distinct from '{"Yea": 0, "Nay": 0, "Abstain": 1}'::jsonb then
    raise exception 'Published tally is missing or incorrect';
  end if;
end $$;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000101"}', true);
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'hide_results');
select public.manage_house_voting(current_setting('test.session_id')::uuid, current_setting('test.bill_id')::uuid, 'hide_progress');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000102"}', true);
do $$
begin
  if (public.get_house_state()->'ballot') ?| array['results', 'voted'] then
    raise exception 'Restricted results or turnout were exposed';
  end if;
end $$;
rollback;
