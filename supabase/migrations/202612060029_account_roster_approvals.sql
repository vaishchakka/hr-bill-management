begin;

-- Slack roster entries establish eligibility to claim membership.
-- The quorum denominator is the active voting membership when a vote opens.
create or replace function house_private.voting_roster_size()
returns integer language sql stable security definer set search_path = '' as $$
  select count(*)::integer
  from public.house_members
  where role in ('member', 'admin');
$$;

create function public.list_house_membership_approvals()
returns table (user_id uuid, email text, full_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform house_private.require_admin();

  return query
  select u.id, lower(btrim(u.email)), p.full_name
  from auth.users u
  left join house_private.signup_profiles p on p.user_id = u.id
  left join public.house_members m on m.user_id = u.id
  where u.email_confirmed_at is not null
    and lower(btrim(u.email)) ~ '^[^[:space:]@]+@gatech[.]edu$'
    and (m.role is null or m.role = 'inactive')
  order by lower(btrim(u.email)), u.id;
end;
$$;

create function public.approve_house_membership(p_user_id uuid, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform house_private.require_admin();

  -- Lock the account so its verified email cannot change during approval.
  perform 1 from auth.users u
  where u.id = p_user_id and u.email_confirmed_at is not null
    and lower(btrim(u.email)) = p_email
    and p_email ~ '^[^[:space:]@]+@gatech[.]edu$'
  for update;
  if not found then
    raise exception 'This account no longer has the verified email shown in the list.';
  end if;

  insert into public.house_members as member (user_id, role)
  values (p_user_id, 'member')
  on conflict (user_id) do update set role = 'member'
  where member.role = 'inactive';
end;
$$;

revoke execute on function public.list_house_membership_approvals(),
  public.approve_house_membership(uuid, text) from public, anon, authenticated;
grant execute on function public.list_house_membership_approvals(),
  public.approve_house_membership(uuid, text) to authenticated;

commit;
