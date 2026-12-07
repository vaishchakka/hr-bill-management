begin;

alter table public.house_ballots
  add column progress_shared boolean not null default false,
  add column results_shared boolean not null default true;

create or replace function public.manage_house_voting(p_session_id uuid, p_bill_id uuid, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  prior_status text;
  next_status text;
begin
  perform house_private.require_admin();
  -- Session lock serializes voting transitions with presenting, hiding, and ending.
  perform 1 from public.house_sessions
    where id = p_session_id and status = 'active' and current_bill_id = p_bill_id for update;
  if not found then
    raise exception 'Present this bill in the active session first' using errcode = '55000';
  end if;

  select status into prior_status from public.house_ballots
    where session_id = p_session_id and bill_id = p_bill_id for update;

  case p_action
    when 'share_progress', 'hide_progress' then
      if prior_status is null then
        raise exception 'Open voting before sharing progress' using errcode = '55000';
      end if;
      update public.house_ballots set progress_shared = (p_action = 'share_progress')
        where session_id = p_session_id and bill_id = p_bill_id
          and progress_shared is distinct from (p_action = 'share_progress');
      return;
    when 'show_results', 'hide_results' then
      if prior_status is distinct from 'finalized' then
        raise exception 'Publish results before changing their visibility' using errcode = '55000';
      end if;
      update public.house_ballots set results_shared = (p_action = 'show_results')
        where session_id = p_session_id and bill_id = p_bill_id
          and results_shared is distinct from (p_action = 'show_results');
      return;
    when 'open' then
      if prior_status = 'open' then return; end if;
      if prior_status is not null then
        raise exception 'This bill already has a closed ballot' using errcode = '55000';
      end if;
      insert into public.house_ballots (session_id, bill_id, status, roster_size)
        values (p_session_id, p_bill_id, 'open', house_private.voting_roster_size());
      return;
    when 'close' then
      if prior_status in ('closed', 'finalized') then return; end if;
      if prior_status is distinct from 'open' then
        raise exception 'Open voting before closing it' using errcode = '55000';
      end if;
      next_status := 'closed';
    when 'publish' then
      if prior_status = 'finalized' then return; end if;
      if prior_status is distinct from 'closed' then
        raise exception 'Close voting before publishing results' using errcode = '55000';
      end if;
      next_status := 'finalized';
    else
      raise exception 'Unknown voting action' using errcode = '22023';
  end case;
  update public.house_ballots set status = next_status
    where session_id = p_session_id and bill_id = p_bill_id;
end;
$$;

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

commit;
