-- Apply after migration 010, even if its typo was already approved.
begin;
-- Revoke membership linked through the typo roster entry (never an admin).
delete from public.house_members m
using house_private.email_roster r
where r.email = 'vaishnacidc8@gmail.com'
  and m.user_id = r.claimed_by and m.role = 'member';
delete from house_private.email_roster where email = 'vaishnacidc8@gmail.com';
alter table house_private.email_roster drop constraint email_roster_email_check;
alter table house_private.email_roster add constraint email_roster_email_check check (
  email = lower(btrim(email))
  and (email ~ '^[^[:space:]@]+@gatech[.]edu$' or email = 'vaishnavidc8@gmail.com')
);
insert into house_private.email_roster(email) values ('vaishnavidc8@gmail.com')
on conflict(email) do nothing;
commit;
