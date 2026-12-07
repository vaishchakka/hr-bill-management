begin;

create function public.add_slack_roster_email(member_email text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into house_private.email_roster(email)
  select lower(btrim(member_email))
  where lower(btrim(member_email)) ~ '^[^[:space:]@]+@gatech[.]edu$'
  on conflict (email) do nothing;
$$;

revoke execute on function public.add_slack_roster_email(text) from public, anon, authenticated;
grant execute on function public.add_slack_roster_email(text) to service_role;

commit;
