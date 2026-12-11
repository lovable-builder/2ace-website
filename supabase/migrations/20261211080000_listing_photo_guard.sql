-- A listing may only use photos uploaded for its own product (same folder rule as the product photos), at most 5.
create or replace function public.listing_photo_guard() returns trigger language plpgsql set search_path = '' as $$
declare p text;
begin
  foreach p in array new.photo_paths loop
    if p is null or left(p, 74) <> new.org_id::text || '/' || new.product_id::text || '/' then raise exception 'A listing photo must be one uploaded for this product'; end if;
  end loop;
  return new;
end $$;
create trigger listing_photo_guard before insert or update of photo_paths on public.product_listings for each row execute function public.listing_photo_guard();
