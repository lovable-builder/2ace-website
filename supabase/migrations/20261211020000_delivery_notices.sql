-- A3/A4/A5: delivery notices. One notice = one product, packed in outer boxes. The seller saves a draft, adds the airway bill
-- (carrier + tracking) later and submits. Every box has its own code; the warehouse scans it at receiving.

alter table public.inbound_bookings drop constraint if exists inbound_bookings_status_check;
alter table public.inbound_bookings add constraint inbound_bookings_status_check check (status in ('draft','booked','receiving','received','cancelled'));
alter table public.inbound_bookings add column if not exists submitted_at timestamptz;

create table public.inbound_boxes (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.inbound_bookings(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null references public.products(id),
  box_no integer not null check (box_no > 0),
  code text not null unique,
  units integer not null check (units > 0),
  received_units integer, received_at timestamptz, received_by uuid references auth.users(id),
  unique (booking_id, box_no)
);
alter table public.inbound_boxes enable row level security;
create policy "staff read inbound_boxes" on public.inbound_boxes for select using (public.has_staff_role('admin','support','warehouse'));
create policy "members read own inbound_boxes" on public.inbound_boxes for select using (public.is_member(org_id));
revoke insert, update, delete, truncate on public.inbound_boxes from anon, authenticated;

-- Create or change a draft: one product, the units, and how many units are in each outer box (default: one box).
create or replace function public.save_notice_draft(p_org uuid, p_product uuid, p_boxes integer[] default null, p_units integer default null, p_notes text default null, p_draft uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_org_access(p_org); bid uuid := p_draft; pr public.products; b public.inbound_bookings; boxes integer[] := p_boxes; total integer; i integer; bref text;
begin
  if r = 'customer' and not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'Your plan is not active yet'; end if;
  select * into pr from public.products where id = p_product and org_id = p_org and active;
  if not found then raise exception 'The product was not found or is switched off'; end if;
  if pr.gtin is null then raise exception 'Product % needs a GTIN (barcode number) before it can go on a delivery', pr.sku; end if;
  if coalesce(array_length(pr.photo_paths, 1), 0) = 0 then raise exception 'Product % needs a photo of the real product before it can go on a delivery', pr.sku; end if;
  if boxes is null or coalesce(array_length(boxes, 1), 0) = 0 then
    if p_units is null then raise exception 'Enter how many units you are sending'; end if;
    boxes := array[p_units];
  end if;
  if array_length(boxes, 1) > 500 then raise exception 'Too many boxes in one notice (500 maximum)'; end if;
  select coalesce(sum(x), 0) into total from unnest(boxes) x;
  if exists (select 1 from unnest(boxes) x where x is null or x < 1) or total > 1000000 then raise exception 'Every box needs at least 1 unit'; end if;
  if p_units is not null and p_units <> total then raise exception 'The units in the boxes (%) do not add up to the % you entered', total, p_units; end if;
  if bid is null then
    insert into public.inbound_bookings (org_id, notes, status, created_by) values (p_org, nullif(left(btrim(coalesce(p_notes, '')), 1000), ''), 'draft', auth.uid()) returning id into bid;
  else
    select * into b from public.inbound_bookings where id = bid and org_id = p_org for update;
    if not found then raise exception 'Delivery notice not found'; end if;
    if b.status <> 'draft' then raise exception 'Only a draft can be changed'; end if;
    update public.inbound_bookings set notes = nullif(left(btrim(coalesce(p_notes, '')), 1000), '') where id = bid;
    delete from public.inbound_lines where booking_id = bid;
    delete from public.inbound_boxes where booking_id = bid;
  end if;
  select ref into bref from public.inbound_bookings where id = bid;
  insert into public.inbound_lines (booking_id, org_id, product_id, expected_qty) values (bid, p_org, p_product, total);
  for i in 1..array_length(boxes, 1) loop
    insert into public.inbound_boxes (booking_id, org_id, product_id, box_no, code, units) values (bid, p_org, p_product, i, bref || '-' || lpad(i::text, 2, '0'), boxes[i]);
  end loop;
  perform public.wms_audit(r, case when p_draft is null then 'inbound.draft' else 'inbound.draft_edit' end, 'inbound_bookings', bid::text, p_org, jsonb_build_object('product', p_product, 'units', total, 'boxes', array_length(boxes, 1)));
  return bid;
end $$;

-- Add the airway bill (carrier and tracking number) and send the notice to 2ACE.
create or replace function public.submit_notice(p_booking uuid, p_carrier text, p_tracking text, p_expected date default null) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.inbound_bookings; r text; c text := nullif(left(btrim(coalesce(p_carrier, '')), 80), ''); t text := nullif(left(btrim(coalesce(p_tracking, '')), 120), '');
begin
  select * into b from public.inbound_bookings where id = p_booking for update;
  if not found then raise exception 'Delivery notice not found'; end if;
  r := public.wms_org_access(b.org_id);
  if b.status <> 'draft' then raise exception 'This notice was already sent'; end if;
  if c is null or t is null then raise exception 'Add the carrier and the airway bill (tracking number) before you send the notice'; end if;
  if not exists (select 1 from public.inbound_boxes where booking_id = p_booking) then raise exception 'The notice has no boxes'; end if;
  update public.inbound_bookings set status = 'booked', carrier = c, tracking = t, expected_date = p_expected, submitted_at = now() where id = p_booking;
  perform public.wms_audit(r, 'inbound.submit', 'inbound_bookings', p_booking::text, b.org_id, jsonb_build_object('ref', b.ref, 'carrier', c, 'tracking', t));
end $$;

create or replace function public.delete_notice_draft(p_booking uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.inbound_bookings; r text;
begin
  select * into b from public.inbound_bookings where id = p_booking for update;
  if not found then raise exception 'Delivery notice not found'; end if;
  r := public.wms_org_access(b.org_id);
  if b.status <> 'draft' then raise exception 'Only a draft can be deleted'; end if;
  delete from public.inbound_bookings where id = p_booking;
  perform public.wms_audit(r, 'inbound.draft_delete', 'inbound_bookings', p_booking::text, b.org_id, jsonb_build_object('ref', b.ref));
end $$;

-- A5: the warehouse scans a box code. The units found are booked in with the normal receiving rules; a box is scanned once.
create or replace function public.receive_box(p_code text, p_units integer, p_condition text default 'good', p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin','warehouse'); bx public.inbound_boxes; res jsonb;
begin
  select * into bx from public.inbound_boxes where code = upper(btrim(coalesce(p_code, ''))) for update;
  if not found then raise exception 'No box has that code'; end if;
  if bx.received_at is not null then raise exception 'This box was already scanned'; end if;
  if p_units is null or p_units < 1 then raise exception 'Enter how many units were in the box'; end if;
  res := public.receive_line(bx.booking_id, bx.product_id, p_units, p_condition, '', null, p_note, 'box:' || bx.code);
  update public.inbound_boxes set received_units = p_units, received_at = now(), received_by = auth.uid() where id = bx.id;
  return res || jsonb_build_object('box', bx.code, 'declared', bx.units, 'matches', p_units = bx.units,
    'boxes_left', (select count(*) from public.inbound_boxes where booking_id = bx.booking_id and received_at is null));
end $$;

revoke all on function public.save_notice_draft(uuid, uuid, integer[], integer, text, uuid), public.submit_notice(uuid, text, text, date),
  public.delete_notice_draft(uuid), public.receive_box(text, integer, text, text) from public, anon;
grant execute on function public.save_notice_draft(uuid, uuid, integer[], integer, text, uuid), public.submit_notice(uuid, text, text, date),
  public.delete_notice_draft(uuid), public.receive_box(text, integer, text, text) to authenticated;
