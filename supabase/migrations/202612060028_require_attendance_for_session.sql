begin;

create function house_private.has_house_checkin(p_session_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from house_private.attendance_checkins c
    join house_private.attendance_windows w on w.id = c.window_id
    where c.member_id = auth.uid() and w.session_id = p_session_id
  );
$$;
revoke all on function house_private.has_house_checkin(uuid) from public, anon, authenticated;

create or replace function public.get_house_state()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  admin_user boolean;
  active_session public.house_sessions%rowtype;
  visible_bills jsonb;
  current_ballot jsonb;
  draft_token uuid;
begin
  perform house_private.require_member();
  admin_user := house_private.is_admin();

  select s.* into active_session
  from public.house_sessions s where s.status = 'active';

  if not admin_user and active_session.id is not null
     and not house_private.has_house_checkin(active_session.id) then
    return jsonb_build_object(
      'role', 'member', 'attendance_required', true,
      'agenda_target', null, 'session', null, 'bills', '[]'::jsonb, 'ballot', null
    );
  end if;

  if admin_user and active_session.id is null then select generation into draft_token from house_private.agenda_workspace where singleton; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id, 'title', b.title, 'body', b.body,
    'status', b.status,
    'voting_status', (select status from public.house_ballots
      where session_id = active_session.id and bill_id = b.id),
    'created_at', b.created_at, 'sharepoint_id', b.sharepoint_id
  ) order by b.created_at, b.id), '[]'::jsonb)
  into visible_bills
  from public.house_bills b
  where (admin_user and ((active_session.id is not null and exists (select 1 from public.house_session_bills sb where sb.session_id = active_session.id and sb.bill_id = b.id)) or (active_session.id is null and exists (select 1 from house_private.draft_agenda_bills db where db.bill_id = b.id)))) or b.id = active_session.current_bill_id;

  select jsonb_build_object(
    'id', v.id, 'status', v.status, 'bill_id', v.bill_id, 'session_id', v.session_id,
    'progress_shared', v.progress_shared,
    'results_shared', v.status = 'finalized' and v.results_shared,
    'my_vote', totals.my_vote
  ) || case when admin_user or v.progress_shared then jsonb_build_object(
    'roster_size', v.roster_size, 'quorum', v.quorum, 'voted', totals.voted,
    'remaining', case when v.quorum is not null then greatest(v.quorum - totals.voted, 0) end
  ) else '{}'::jsonb end
  || case when v.status = 'finalized' and (admin_user or v.results_shared) then
    jsonb_build_object('results', jsonb_build_object('Yea', totals.yea, 'Nay', totals.nay, 'Abstain', totals.abstain))
  else '{}'::jsonb end
  into current_ballot
  from public.house_ballots v
  cross join lateral (
    select count(*) as voted,
      max(choice) filter (where member_id = auth.uid()) as my_vote,
      count(*) filter (where choice = 'Yea') as yea,
      count(*) filter (where choice = 'Nay') as nay,
      count(*) filter (where choice = 'Abstain') as abstain
    from public.house_votes where ballot_id = v.id
  ) totals
  where v.session_id = active_session.id
    and v.bill_id = active_session.current_bill_id;

  return jsonb_build_object(
    'agenda_target', case when admin_user then coalesce(active_session.id, draft_token) else null end,
    'role', case when admin_user then 'admin' else 'member' end,
    'session', case when active_session.id is null then null else
      jsonb_build_object('id', active_session.id, 'status', active_session.status,
        'current_bill_id', active_session.current_bill_id,
        'created_at', active_session.created_at) end,
    'bills', visible_bills,
    'ballot', current_ballot
  );
end;
$$;

create or replace function public.cast_house_vote(p_session_id uuid, p_bill_id uuid, p_choice text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  target_ballot uuid;
begin
  perform house_private.require_member();
  if p_choice is null or p_choice not in ('Yea', 'Nay', 'Abstain') then
    raise exception 'Invalid vote choice' using errcode = '22023';
  end if;
  perform 1 from public.house_sessions
    where id = p_session_id and status = 'active' and current_bill_id = p_bill_id for share;
  if not found then
    raise exception 'This bill is no longer being presented' using errcode = '55000';
  end if;
  if not house_private.is_admin() and not house_private.has_house_checkin(p_session_id) then
    raise exception 'Check in through Attendance before voting' using errcode = '42501';
  end if;
  select id into target_ballot from public.house_ballots
    where session_id = p_session_id and bill_id = p_bill_id and status = 'open' for share;
  if not found then
    raise exception 'Voting is closed' using errcode = '55000';
  end if;
  insert into public.house_votes as votes (ballot_id, member_id, choice)
    values (target_ballot, auth.uid(), p_choice)
    on conflict (ballot_id, member_id) do update set choice = excluded.choice, updated_at = now()
      where votes.choice is distinct from excluded.choice;
end;
$$;

commit;
