begin;

alter table house_private.email_roster add column slack_user_id text unique;

create table house_private.slack_roster_events (
  slack_user_id text primary key,
  event_time numeric not null
);
alter table house_private.slack_roster_events enable row level security;
revoke all on house_private.slack_roster_events from public, anon, authenticated;

-- Keep records referenced by votes, attendance and profiles while withdrawing access.
alter table public.house_members drop constraint house_members_role_check;
alter table public.house_members add check (role in ('member', 'admin', 'inactive'));
alter policy own_membership on public.house_members
  using (user_id = (select auth.uid()) and role in ('member', 'admin'));

create or replace function public.claim_house_membership()
returns boolean language plpgsql volatile security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  verified_email text;
  claim_owner uuid;
begin
  if caller is null then
    raise exception 'Sign in required' using errcode = '42501';
  end if;
  select lower(btrim(u.email)) into verified_email from auth.users u
  where u.id = caller and u.email_confirmed_at is not null;
  if verified_email is null then return false; end if;

  if verified_email = 'vchakka3@gatech.edu' then
    insert into public.house_members(user_id, role) values (caller, 'admin')
    on conflict (user_id) do update set role = 'admin' where house_members.role <> 'admin';
    return true;
  end if;
  if house_private.is_member() then return true; end if;

  select r.claimed_by into claim_owner from house_private.email_roster r
  where r.email = verified_email for update;
  if not found or (claim_owner is not null and claim_owner <> caller) then return false; end if;

  insert into public.house_members(user_id, role) values (caller, 'member')
  on conflict (user_id) do update set role = 'member' where house_members.role = 'inactive';
  update house_private.email_roster set claimed_by = caller where email = verified_email;
  return true;
end;
$$;

create or replace function house_private.voting_roster_size()
returns integer language sql stable security definer set search_path = '' as $$
  select ((select count(*) from house_private.email_roster) +
    (select count(*) from public.house_members m join auth.users u on u.id = m.user_id
      where m.role in ('member', 'admin') and not exists (
        select 1 from house_private.email_roster r
        where r.claimed_by = m.user_id or r.email = lower(btrim(u.email))
      )))::integer;
$$;

create function public.sync_slack_roster_member(slack_user text, change_time numeric, member_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  former_member uuid;
begin
  -- Serializes events for the same user and ignores duplicate or stale deliveries.
  insert into house_private.slack_roster_events as current_event (slack_user_id, event_time)
  values (slack_user, change_time)
  on conflict (slack_user_id) do update set event_time = excluded.event_time
  where current_event.event_time < excluded.event_time;
  if not found then return; end if;

  if member_email is null then
    delete from house_private.email_roster where slack_user_id = slack_user
    returning claimed_by into former_member;
    -- A user who was already a member before claiming never acquires claimed_by.
    update public.house_members set role = 'inactive'
    where user_id = former_member and role = 'member';
  else
    insert into house_private.email_roster(email, slack_user_id)
    values (lower(btrim(member_email)), slack_user)
    on conflict do nothing;
  end if;
end;
$$;
revoke execute on function public.sync_slack_roster_member(text, numeric, text) from public, anon, authenticated;
grant execute on function public.sync_slack_roster_member(text, numeric, text) to service_role;

commit;
