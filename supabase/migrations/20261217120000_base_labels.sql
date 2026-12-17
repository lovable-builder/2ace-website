-- We sell for you, step 2b: the Allegro label and "sent" back to Base.com.
-- Staff press "Allegro label" on a packed Allegro order. The staff function (admin-api, role checked there) asks Base for the label PDF,
-- stores it in the private labels bucket and calls attach_base_label below. From then on the order ships like any order with its own label.
-- When an Allegro order has shipped, base-sync sets the order status in Base, and Base tells Allegro.

alter table public.orders
  add column if not exists base_package_id bigint,
  add column if not exists base_status_sent_at timestamptz;

-- Attach the label from Base to one warehouse order. Service role only. Several warehouse orders can come from one Allegro order
-- (goods of two sellers): the function is called once per order with the same label, and the staff pack them as one parcel.
create or replace function public.attach_base_label(p_order uuid, p_path text, p_tracking text[], p_courier text, p_package_id bigint, p_actor uuid, p_role text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; t text[]; old public.own_labels; v_id uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.sales_channel is distinct from 'allegro' or o.base_order_id is null then raise exception 'This is not an Allegro order'; end if;
  if o.status not in ('new','held','allocated','picking','packed') then raise exception 'This order is %, so a label can no longer be added', o.status; end if;
  if exists (select 1 from public.shipments where order_id = p_order and status in ('buying','purchased')) then raise exception 'A 2ACE label has already been bought for this order'; end if;
  if p_path is null or p_path !~ ('^' || o.org_id::text || '/' || p_order::text || '/[0-9a-f-]{36}\.pdf$') then raise exception 'Invalid label file'; end if;
  if not exists (select 1 from storage.objects where bucket_id = 'labels' and name = p_path) then raise exception 'The label file was not stored'; end if;
  select coalesce(array_agg(btrim(z)), '{}') into t from unnest(coalesce(p_tracking, '{}')) z where btrim(z) <> '';
  t := t[1:5];
  select * into old from public.own_labels where order_id = p_order and voided_at is null for update;
  if found then update public.own_labels set voided_at = now() where id = old.id; end if;
  insert into public.own_labels (org_id, order_id, storage_path, filename, size_bytes, tracking_numbers, carrier_name, uploaded_by)
  values (o.org_id, p_order, p_path, 'allegro-' || o.base_order_id::text || '.pdf', null, t, left('Allegro: ' || coalesce(nullif(btrim(p_courier), ''), 'Base.com'), 60), p_actor)
  returning id into v_id;
  update public.orders set label_source = 'own', label_flag = null, base_package_id = coalesce(p_package_id, base_package_id) where id = p_order;
  perform public.audit_write(p_actor, p_role, 'order.allegro_label', 'orders', p_order::text, o.org_id, null,
    jsonb_build_object('order', o.ref, 'base_order', o.base_order_id, 'package', p_package_id, 'tracking', cardinality(t)), null, null);
  return jsonb_build_object('id', v_id, 'replaced_path', old.storage_path);
end $$;

-- Allegro orders whose goods have all left the building and whose status in Base was not set yet.
-- An Allegro order split between sellers counts as sent only when every part has shipped (a cancelled part does not hold it back).
create or replace function public.base_orders_to_mark_sent() returns setof bigint
language sql stable security definer set search_path = '' as $$
  select o.base_order_id from public.orders o
  where o.sales_channel = 'allegro' and o.base_order_id is not null and o.status = 'shipped' and o.base_status_sent_at is null
  group by o.base_order_id
  having not exists (select 1 from public.orders x where x.base_order_id = o.base_order_id and x.status not in ('shipped','cancelled'))
  order by min(o.shipped_at) limit 100
$$;

create or replace function public.base_mark_sent(p_base_order bigint) returns void
language sql security definer set search_path = '' as $$
  update public.orders set base_status_sent_at = now() where base_order_id = p_base_order and status = 'shipped' and base_status_sent_at is null
$$;

revoke all on function public.attach_base_label(uuid,text,text[],text,bigint,uuid,text), public.base_orders_to_mark_sent(), public.base_mark_sent(bigint) from public, anon, authenticated;
grant execute on function public.attach_base_label(uuid,text,text[],text,bigint,uuid,text), public.base_orders_to_mark_sent(), public.base_mark_sent(bigint) to service_role;
