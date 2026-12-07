-- Run after migration 016. All fixtures and changes roll back.
begin;
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000161'), ('00000000-0000-4000-8000-000000000162');
insert into public.house_members(user_id,role) values ('00000000-0000-4000-8000-000000000161','admin'), ('00000000-0000-4000-8000-000000000162','member');
update public.house_sessions set status='inactive', current_bill_id=null where status='active';
delete from house_private.draft_agenda_bills where bill_id is not null;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000161"}',true);
do $$ declare target uuid; old_target uuid; sess uuid; bill uuid; snapshot jsonb; begin
 snapshot := public.get_house_state();
 target := (snapshot->>'agenda_target')::uuid;
 if target is null then raise exception 'Missing draft target'; end if;
 perform public.import_agenda_sharepoint_bills(target, '[{"id":"987654322","title":"Draft bill"}]'::jsonb);
 snapshot := public.get_house_state();
 if jsonb_array_length(snapshot->'bills') <> 1 then raise exception 'Draft not saved'; end if;
 bill := (snapshot->'bills'->0->>'id')::uuid;
 old_target := target;
 sess := (public.start_house_session()->>'id')::uuid;
 snapshot := public.get_house_state();
 if (snapshot->'session'->>'id')::uuid <> sess or jsonb_array_length(snapshot->'bills') <> 1 then raise exception 'Draft not moved to session'; end if;
 perform public.present_house_bill(sess,bill);
 begin
  perform public.import_agenda_sharepoint_bills(old_target, '[{"id":"987654323","title":"Stale"}]'::jsonb);
  raise exception 'Stale target accepted';
 exception when object_not_in_prerequisite_state then null; end;
 perform public.end_house_session(sess);
 snapshot := public.get_house_state();
 if snapshot->'session' <> 'null'::jsonb or jsonb_array_length(snapshot->'bills') <> 0 then raise exception 'New draft not empty'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000162"}',true);
do $$ begin
 begin
  perform public.import_agenda_sharepoint_bills('00000000-0000-4000-8000-000000000163', '[{"id":"1","title":"Test"}]'::jsonb);
  raise exception 'Member imported bill';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
