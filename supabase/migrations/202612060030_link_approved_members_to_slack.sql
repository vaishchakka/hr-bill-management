begin;

create function public.read_house_membership_review()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform house_private.require_admin();

  return jsonb_build_object(
    'pending', coalesce(
      (select jsonb_agg(to_jsonb(a) order by a.email) from public.list_house_membership_approvals() a), '[]'),
    'unlinked', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', u.id, 'email', lower(btrim(u.email)), 'full_name', p.full_name
      ) order by lower(btrim(u.email)))
      from public.house_members m
      join auth.users u on u.id = m.user_id
      left join house_private.signup_profiles p on p.user_id = u.id
      where m.role = 'member' and u.email_confirmed_at is not null
        and lower(btrim(u.email)) ~ '^[^[:space:]@]+@gatech[.]edu$'
        and not exists (
          select 1 from house_private.email_roster r
          where r.claimed_by = u.id and r.slack_user_id is not null
        )
    ), '[]'),
    'slack_entries', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.slack_user_id, 'email', r.email) order by r.email)
      from house_private.email_roster r
      where r.slack_user_id is not null and r.claimed_by is null
    ), '[]')
  );
end;
$$;

create function public.link_house_membership_to_slack(
  p_user_id uuid, p_email text, p_slack_user_id text, p_slack_email text, p_approve boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  slack_owner uuid;
begin
  perform house_private.require_admin();

  -- Serialize manual changes for the account while allowing foreign-key checks.
  perform 1 from auth.users u
  where u.id = p_user_id and u.email_confirmed_at is not null
    and lower(btrim(u.email)) = p_email
    and p_email ~ '^[^[:space:]@]+@gatech[.]edu$'
  for no key update;
  if not found then
    raise exception 'This account no longer has the verified email shown in the list.';
  end if;

  -- Slack removal takes the same roster row lock before deactivating membership.
  select r.claimed_by into slack_owner from house_private.email_roster r
  where r.slack_user_id = p_slack_user_id and r.email = p_slack_email
  for update;
  if not found or (slack_owner is not null and slack_owner <> p_user_id) then
    raise exception 'This Slack entry is no longer available. Refresh approvals and choose another entry.';
  end if;

  if p_approve then
    insert into public.house_members as member (user_id, role)
    values (p_user_id, 'member')
    on conflict (user_id) do update set role = 'member'
    where member.role = 'inactive';
  end if;

  perform 1 from public.house_members m
  where m.user_id = p_user_id and m.role = 'member' for no key update;
  if not found then
    raise exception 'Only active voting members can be linked to Slack.';
  end if;

  if exists (
    select 1 from house_private.email_roster r
    where r.claimed_by = p_user_id and r.slack_user_id <> p_slack_user_id
  ) then
    raise exception 'This account is already linked to another Slack entry.';
  end if;

  -- Replace a legacy email-only claim with the Slack-backed claim.
  update house_private.email_roster set claimed_by = null
  where claimed_by = p_user_id and slack_user_id is null;
  update house_private.email_roster set claimed_by = p_user_id
  where slack_user_id = p_slack_user_id;
end;
$$;

revoke execute on function public.read_house_membership_review(),
  public.link_house_membership_to_slack(uuid, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.read_house_membership_review(),
  public.link_house_membership_to_slack(uuid, text, text, text, boolean) to authenticated;

commit;
