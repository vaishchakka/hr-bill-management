-- Run whole script after migration 010. All test changes roll back.
begin;
do $$ begin
 if not exists(select 1 from house_private.email_roster where email='vaishnacidc8@gmail.com') then
  raise exception 'Test account not approved'; end if;
 begin
  insert into house_private.email_roster(email) values('not-approved@gmail.com');
  raise exception 'Other Gmail address accepted';
 exception when check_violation then null; end;
 begin
  insert into house_private.email_roster(email) values('vaishnacidc8@gmail.com.evil');
  raise exception 'Lookalike address accepted';
 exception when check_violation then null; end;
end $$;
rollback;
