-- Temporary exact-address test exception. Apply after migration 009.
-- This does NOT skip Auth verification or grant an admin role.
begin;
alter table house_private.email_roster
  drop constraint email_roster_email_check;
alter table house_private.email_roster
  add constraint email_roster_email_check check (
    email = lower(btrim(email))
    and (email ~ '^[^[:space:]@]+@gatech[.]edu$'
         or email = 'vaishnacidc8@gmail.com')
  );
insert into house_private.email_roster(email)
values ('vaishnacidc8@gmail.com')
on conflict(email) do nothing;
commit;
