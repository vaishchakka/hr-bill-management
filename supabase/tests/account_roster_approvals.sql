-- Run after migration 029. Fixtures are rolled back.
begin;
select set_config('test.initial_roster_size', house_private.voting_roster_size()::text, true);
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-000000000290', 'approval-admin@gatech.edu', now()),
  ('00000000-0000-4000-8000-000000000291', 'approval-slack@gatech.edu', now()),
  ('00000000-0000-4000-8000-000000000292', 'approval-manual@gatech.edu', now()),
  ('00000000-0000-4000-8000-000000000293', 'approval-unverified@gatech.edu', null);
insert into public.house_members (user_id, role)
values ('00000000-0000-4000-8000-000000000290', 'admin');
insert into house_private.email_roster (email, slack_user_id) values
  ('approval-slack@gatech.edu', 'test-approval-linked'),
  ('approval-slack-only@gatech.edu', 'test-approval-slack-only');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000291"}', true);
do $$
begin
  if not public.claim_house_membership() then raise exception 'Slack match failed'; end if;
  begin
    perform public.list_house_membership_approvals();
    raise exception 'Non-admin listed pending accounts';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.approve_house_membership('00000000-0000-4000-8000-000000000292', 'approval-manual@gatech.edu');
    raise exception 'Non-admin approved membership';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000290"}', true);
do $$
begin
  if (select array_agg(a.email) from public.list_house_membership_approvals() a
      where a.email like 'approval-%') is distinct from array['approval-manual@gatech.edu'] then
    raise exception 'Unexpected approval candidates';
  end if;
  perform public.approve_house_membership('00000000-0000-4000-8000-000000000292', 'approval-manual@gatech.edu');
  perform public.approve_house_membership('00000000-0000-4000-8000-000000000292', 'approval-manual@gatech.edu');
  if exists (select from public.list_house_membership_approvals() a where a.email = 'approval-manual@gatech.edu') then
    raise exception 'Approved account is still pending';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000292"}', true);
do $$
begin
  if not public.claim_house_membership() or not house_private.is_member() or house_private.is_admin() then
    raise exception 'Manual approval did not grant member access';
  end if;
end $$;

reset role;
do $$
begin
  if house_private.voting_roster_size() <> current_setting('test.initial_roster_size')::integer + 3 then
    raise exception 'Quorum roster should grow by one admin and two members';
  end if;
end $$;
rollback;
