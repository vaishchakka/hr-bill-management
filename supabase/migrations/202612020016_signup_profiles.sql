create table house_private.signup_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade deferrable initially deferred,
  full_name text not null check (char_length(btrim(full_name)) between 1 and 120),
  phone text not null check (phone ~ '^[+]?[0-9 ().-]{7,40}$' and char_length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 7),
  office_hours text not null check (char_length(btrim(office_hours)) between 1 and 500),
  committees text not null check (char_length(btrim(committees)) between 1 and 500),
  photo text not null check (char_length(photo) <= 150000 and photo ~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}$')
);

alter table house_private.signup_profiles enable row level security;
revoke all on house_private.signup_profiles from public, anon, authenticated;

create function house_private.capture_signup_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile jsonb := new.raw_user_meta_data -> 'house_signup_profile';
begin
  if profile is null then
    return new;
  end if;

  if new.email is null or lower(new.email) !~ '^[a-z]+[0-9]+@gatech[.]edu$' then
    raise exception 'Use your GT username email.';
  end if;

  insert into house_private.signup_profiles (user_id, full_name, phone, office_hours, committees, photo)
  values (new.id, profile ->> 'full_name', profile ->> 'phone', profile ->> 'office_hours',
          profile ->> 'committees', profile ->> 'photo');

  new.raw_user_meta_data := new.raw_user_meta_data - 'house_signup_profile';
  return new;
end;
$$;

revoke all on function house_private.capture_signup_profile() from public, anon, authenticated;

create trigger capture_house_signup_profile
before insert on auth.users
for each row execute function house_private.capture_signup_profile();
