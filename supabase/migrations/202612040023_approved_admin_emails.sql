begin;

-- Trusted admins provision future administrators by verified sign-in email.
create table house_private.approved_admin_emails (
  email text primary key check (
    email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@gatech[.]edu$'
  )
);
alter table house_private.approved_admin_emails enable row level security;
revoke all on house_private.approved_admin_emails from public, anon, authenticated;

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

  if verified_email = 'vchakka3@gatech.edu' or exists (
    select 1 from house_private.approved_admin_emails a where a.email = verified_email
  ) then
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

revoke execute on function public.claim_house_membership() from public, anon;
grant execute on function public.claim_house_membership() to authenticated;

commit;
