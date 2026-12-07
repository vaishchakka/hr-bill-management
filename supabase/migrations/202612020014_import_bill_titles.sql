-- Titles are a snapshot supplied by the admin; SharePoint remains the source for current content.
begin;
create or replace function public.import_sharepoint_bill_details(p_bills jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare item jsonb; item_id bigint; item_title text; seen bigint[] := '{}';
begin
  perform house_private.require_admin();
  if jsonb_typeof(p_bills) is distinct from 'array' then raise exception 'Invalid bill selection'; end if;
  if jsonb_array_length(p_bills) < 1 or jsonb_array_length(p_bills) > 50 then raise exception 'Select between 1 and 50 bills'; end if;
  for item in select value from jsonb_array_elements(p_bills) loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'id') is distinct from 'string' or (item->>'id') !~ '^[1-9][0-9]{0,14}$' or jsonb_typeof(item->'title') is distinct from 'string' then raise exception 'Invalid bill details'; end if;
    item_id := (item->>'id')::bigint;
    item_title := btrim(item->>'title');
    if char_length(item_title) < 1 or char_length(item_title) > 250 or item_id = any(seen) then raise exception 'Invalid bill details'; end if;
    seen := array_append(seen, item_id);
    insert into public.house_bills (title, sharepoint_id) values (item_title, item_id)
    on conflict (sharepoint_id) do update set title = excluded.title;
  end loop;
end;
$$;
revoke execute on function public.import_sharepoint_bill_details(jsonb) from public, anon, authenticated;
grant execute on function public.import_sharepoint_bill_details(jsonb) to authenticated;
commit;
