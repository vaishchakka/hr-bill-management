-- Run after migration 030. Fixtures are rolled back.
begin;
select set_config('test.initial_roster_size', house_private.voting_roster_size()::text, true);
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-000000000300', 'link-admin@gatech.edu', now()),
  ('00000000-0000-4000-8000-000000000301', 'link-pending@gatech.edu', now()),
  ('00000000-0000-4000-8000-000000000302', 'link-existing@gatech.edu', now());
insert into public.house_members (user_id, role) values
  ('00000000-0000-4000-8000-000000000300', 'admin'),
  ('00000000-0000-4000-8000-000000000302', 'member');
select public.sync_slack_roster_member('test-link-pending', 1, 'other-slack-email@gatech.edu');
select public.sync_slack_roster_member('test-link-existing', 1, 'existing-slack-email@gatech.edu');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000302"}', true);
do $$
begin
  begin
    perform public.read_house_membership_review();
    raise exception 'Member viewed private Slack roster entries';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.link_house_membership_to_slack(
      auth.uid(), 'link-existing@gatech.edu', 'test-link-existing', 'existing-slack-email@gatech.edu', false);
    raise exception 'Member linked a Slack roster entry';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000300"}', true);
do $$
declare
  review jsonb := public.read_house_membership_review();
begin
  if not (review->'pending' @> '[{"email":"link-pending@gatech.edu"}]')
     or not (review->'unlinked' @> '[{"email":"link-existing@gatech.edu"}]')
     or not (review->'slack_entries' @> '[{"id":"test-link-pending"}]') then
    raise exception 'Missing review options';
  end if;
end $$;
select public.link_house_membership_to_slack(
  '00000000-0000-4000-8000-000000000301', 'link-pending@gatech.edu',
  'test-link-pending', 'other-slack-email@gatech.edu', true);
select public.link_house_membership_to_slack(
  '00000000-0000-4000-8000-000000000302', 'link-existing@gatech.edu',
  'test-link-existing', 'existing-slack-email@gatech.edu', false);
do $$
begin
  begin
    perform public.link_house_membership_to_slack(
      '00000000-0000-4000-8000-000000000302', 'link-existing@gatech.edu',
      'test-link-pending', 'other-slack-email@gatech.edu', false);
    raise exception 'Claimed Slack entry was accepted';
  exception when raise_exception then
    if sqlerrm not like 'This Slack entry is no longer available.%' then raise; end if;
  end;
end $$;

reset role;
do $$
begin
  if house_private.voting_roster_size() <> current_setting('test.initial_roster_size')::integer + 3 then
    raise exception 'Linked membership counted incorrectly';
  end if;
end $$;
select public.sync_slack_roster_member('test-link-pending', 2, null);
select public.sync_slack_roster_member('test-link-existing', 2, null);
do $$
begin
  if (select count(*) from public.house_members
      where user_id in ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000302')
        and role = 'inactive') <> 2
     or house_private.voting_roster_size() <> current_setting('test.initial_roster_size')::integer + 1 then
    raise exception 'Slack removal did not deactivate linked members or reduce the quorum roster';
  end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000301"}', true);
do $$
begin
  if public.claim_house_membership() or house_private.is_member() then
    raise exception 'Removed account could still claim membership';
  end if;
end $$;

rollback;
