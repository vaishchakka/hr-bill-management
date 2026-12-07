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
