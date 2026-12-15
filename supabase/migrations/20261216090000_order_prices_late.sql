-- Sale prices sent late (contract v1.4, bridge decision D22): orders that reached 2ACE before the shop sent prices get them now.
-- Fills only lines that have no price yet; a recorded price is never changed, so a repeat changes nothing. The quantity must match
-- the order line, so a price is only ever set for the whole line it was paid for. Closed months keep their frozen totals.
create or replace function public.bridge_set_order_prices(p_conn uuid, p_order_external_ref text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o uuid := public.bridge_org(p_conn, 'orders:write'); ord public.orders; ln jsonb; pid uuid; ol public.order_lines; pr jsonb;
  seen uuid[] := '{}'; q integer; priced integer := 0; kept integer := 0;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100 then
    raise exception 'Send 1 to 100 lines' using hint = 'validation_failed';
  end if;
  select * into ord from public.orders where org_id = o and external_ref = btrim(coalesce(p_order_external_ref, ''));
  if not found then raise exception 'No order % for this seller', coalesce(p_order_external_ref, '') using hint = 'not_found'; end if;
  for ln in select * from jsonb_array_elements(p_lines) loop
    select id into pid from public.products where org_id = o and sku = btrim(coalesce(ln->>'sku', ''));
    if pid is null then raise exception 'Unknown SKU %', coalesce(ln->>'sku', '') using hint = 'sku_unknown'; end if;
    if pid = any(seen) then raise exception 'Each SKU can appear once' using hint = 'validation_failed'; end if;
    seen := seen || pid;
    select * into ol from public.order_lines where order_id = ord.id and product_id = pid;
    if not found then raise exception 'The product % is not on order %', ln->>'sku', ord.external_ref using hint = 'validation_failed'; end if;
    begin q := (ln->>'qty')::integer; exception when others then q := null; end;
    if q is distinct from ol.qty then raise exception 'The quantity of % must be the order line''s (%)', ln->>'sku', ol.qty using hint = 'validation_failed'; end if;
    pr := public.money_line_price(ln);
    if pr is null or pr->>'currency' <> 'PLN' then raise exception 'Each line needs line_gross and tax_percent in PLN' using hint = 'validation_failed'; end if;
    if ol.line_gross is not null then kept := kept + 1; continue; end if;
    update public.order_lines set line_net = (pr->>'line_net')::numeric, line_gross = (pr->>'line_gross')::numeric,
      tax_percent = (pr->>'tax_percent')::numeric, currency = 'PLN' where id = ol.id;
    priced := priced + 1;
  end loop;
  if priced > 0 then
    perform public.audit_write(null, 'bridge', 'order.prices', 'orders', ord.id::text, o, null,
      jsonb_build_object('order_ref', ord.ref, 'external_ref', ord.external_ref, 'priced', priced), null, null);
  end if;
  return jsonb_build_object('order_ref', ord.ref, 'priced', priced, 'already_priced', kept);
end $$;
revoke all on function public.bridge_set_order_prices(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.bridge_set_order_prices(uuid, text, jsonb) to service_role;
