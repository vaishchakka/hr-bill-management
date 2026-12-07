-- Run after migrations 001–015. All fixtures and changes roll back.
begin;
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000151'), ('00000000-0000-4000-8000-000000000152');
insert into public.house_members(user_id,role) values ('00000000-0000-4000-8000-000000000151','admin'), ('00000000-0000-4000-8000-000000000152','member');
update public.house_sessions set status='inactive', current_bill_id=null where status='active';
insert into public.house_sessions(id,status) values ('00000000-0000-4000-8000-000000000153','active'), ('00000000-0000-4000-8000-000000000154','ended');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000151"}',true);
do $$ declare first_bill uuid; begin
 perform public.import_session_sharepoint_bills('00000000-0000-4000-8000-000000000153', '[{"id":"987654321","title":"Test bill"}]'::jsonb);
 select (public.get_house_state()->'bills'->0->>'id')::uuid into first_bill;
 if first_bill is null or jsonb_array_length(public.get_house_state()->'bills') <> 1 then raise exception 'Imported bill missing'; end if;
 perform public.import_session_sharepoint_bills('00000000-0000-4000-8000-000000000153', '[{"id":"987654321","title":"Test bill"}]'::jsonb);
 if jsonb_array_length(public.get_house_state()->'bills') <> 1 then raise exception 'Duplicate bill'; end if;
 perform public.present_house_bill('00000000-0000-4000-8000-000000000153',first_bill);
 perform public.end_house_session('00000000-0000-4000-8000-000000000153');
 if jsonb_array_length(public.get_house_state()->'bills') <> 0 then raise exception 'Ended session still visible'; end if;
 begin
  perform public.import_session_sharepoint_bills('00000000-0000-4000-8000-000000000153', '[{"id":"987654321","title":"Test"}]'::jsonb);
  raise exception 'Ended session accepted';
 exception when object_not_in_prerequisite_state then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000152"}',true);
do $$ begin
 begin
  perform public.import_session_sharepoint_bills('00000000-0000-4000-8000-000000000153', '[{"id":"1","title":"Test"}]'::jsonb);
  raise exception 'Member imported bill';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
