-- Shop returns are never refused for carrier-label formatting issues (e.g. non-letter recipient name or street without house number).
-- bridge_create_order already accepts imperfect shop checkout addresses (20261212080000_shop_orders_never_refused.sql), and bridge_create_return
-- only creates an 'announced' return draft without buying a shipping label. Valid addresses are still normalized via wms_check_ship so existing
-- idempotency hashes remain unchanged; other non-empty buyer details are accepted as typed.

create or replace function public.bridge_create_return(
  p_conn uuid,
  p_external_ref text,
  p_order_external_ref text,
  p_idempotency_key text,
  p_reason text,
  p_buyer jsonb,
  p_lines jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org uuid := public.bridge_org(p_conn, 'returns:write');
  v_external_ref text := btrim(coalesce(p_external_ref, ''));
  v_order_external_ref text := btrim(coalesce(p_order_external_ref, ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_name text;
  v_phone text;
  v_postal text;
  v_country text;
  v_email text;
  v_city text;
  v_line1 text;
  v_line2 text;
  v_probs text[];
  v_check jsonb;
  v_buyer jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_sorted_lines jsonb;
  v_payload jsonb;
  v_hash text;
  v_sku text;
  v_qty integer;
  v_product uuid;
  v_seen text[] := '{}';
  v_order public.orders;
  v_return public.returns;
  v_existing public.returns;
  v_ordered integer;
  v_open integer;
  v_line jsonb;
begin
  if v_external_ref !~ '^WD-[A-Za-z0-9._-]{1,61}$' then
    raise exception 'external_ref must be a Woo withdrawal reference' using hint = 'validation_failed';
  end if;
  if v_order_external_ref !~ '^WC-[A-Za-z0-9._-]{1,61}$' then
    raise exception 'order_external_ref must be a Woo order reference' using hint = 'validation_failed';
  end if;
  if p_idempotency_key is distinct from 'return:' || v_external_ref then
    raise exception 'Idempotency-Key must be return:{external_ref}' using hint = 'validation_failed';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'reason must be at most 500 characters' using hint = 'validation_failed';
  end if;
  if jsonb_typeof(p_buyer) is distinct from 'object'
    or jsonb_typeof(p_buyer->'name') is distinct from 'string'
    or jsonb_typeof(p_buyer->'phone') is distinct from 'string'
    or jsonb_typeof(p_buyer->'line1') is distinct from 'string'
    or jsonb_typeof(p_buyer->'postal') is distinct from 'string'
    or jsonb_typeof(p_buyer->'city') is distinct from 'string'
    or jsonb_typeof(p_buyer->'country') is distinct from 'string' then
    raise exception 'buyer is incomplete' using hint = 'validation_failed';
  end if;
  if (p_buyer ? 'line2' and jsonb_typeof(p_buyer->'line2') is distinct from 'string')
    or (p_buyer ? 'email' and jsonb_typeof(p_buyer->'email') is distinct from 'string') then
    raise exception 'Optional buyer fields must be strings' using hint = 'validation_failed';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'lines must be an array' using hint = 'validation_failed';
  end if;
  if jsonb_array_length(p_lines) < 1 or jsonb_array_length(p_lines) > 50 then
    raise exception 'A return needs 1 to 50 lines' using hint = 'validation_failed';
  end if;

  v_name := regexp_replace(btrim(p_buyer->>'name'), '\s+', ' ', 'g');
  v_phone := btrim(p_buyer->>'phone');
  v_line1 := btrim(p_buyer->>'line1');
  v_line2 := nullif(btrim(coalesce(p_buyer->>'line2', '')), '');
  v_postal := btrim(p_buyer->>'postal');
  v_city := btrim(p_buyer->>'city');
  v_country := upper(btrim(p_buyer->>'country'));
  v_email := nullif(btrim(coalesce(p_buyer->>'email', '')), '');

  if v_name = '' or length(v_name) > 120
    or v_phone = '' or length(v_phone) > 40
    or v_line1 = '' or length(v_line1) > 160
    or length(coalesce(v_line2, '')) > 160
    or v_postal = '' or length(v_postal) > 20
    or v_city = '' or length(v_city) > 100
    or v_country !~ '^[A-Z]{2}$' then
    raise exception 'buyer address fields are missing or exceed their limits' using hint = 'ship_invalid';
  end if;
  if v_email is not null and (length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
    raise exception 'The buyer email is invalid' using hint = 'ship_invalid';
  end if;

  v_probs := public.wms_ship_problems(jsonb_build_object(
    'name', v_name, 'phone', v_phone, 'line1', v_line1, 'line2', v_line2,
    'postal', v_postal, 'city', v_city, 'country', v_country, 'email', v_email
  ));
  if cardinality(v_probs) = 0 then
    v_check := public.wms_check_ship(jsonb_build_object(
      'name', v_name, 'phone', v_phone, 'line1', v_line1, 'line2', v_line2,
      'postal', v_postal, 'city', v_city, 'country', v_country
    ));
    v_buyer := jsonb_build_object(
      'name', v_check->>'name', 'phone', v_check->>'phone', 'line1', v_line1, 'line2', v_line2,
      'postal', v_check->>'postal', 'city', v_city, 'country', v_check->>'country', 'email', v_email
    );
  else
    v_buyer := jsonb_build_object(
      'name', v_name, 'phone', v_phone, 'line1', v_line1, 'line2', v_line2,
      'postal', v_postal, 'city', v_city, 'country', v_country, 'email', v_email
    );
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line) is distinct from 'object'
      or jsonb_typeof(v_line->'sku') is distinct from 'string'
      or jsonb_typeof(v_line->'qty') is distinct from 'number'
      or coalesce(v_line->>'qty', '') !~ '^[0-9]{1,6}$' then
      raise exception 'Each return line needs a SKU and integer quantity' using hint = 'validation_failed';
    end if;
    v_sku := btrim(v_line->>'sku');
    v_qty := (v_line->>'qty')::integer;
    if v_sku !~ '^[0-9A-Za-z._-]{1,60}$' or v_qty < 1 or v_qty > 100000 then
      raise exception 'Each return line needs a valid SKU and quantity' using hint = 'validation_failed';
    end if;
    if v_sku = any(v_seen) then
      raise exception 'Each SKU can appear once per return' using hint = 'validation_failed';
    end if;
    v_seen := v_seen || v_sku;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('sku', v_sku, 'qty', v_qty));
  end loop;
  select coalesce(jsonb_agg(value order by value->>'sku'), '[]'::jsonb)
    into v_sorted_lines from jsonb_array_elements(v_lines);
  v_payload := jsonb_build_object(
    'external_ref', v_external_ref, 'order_external_ref', v_order_external_ref,
    'reason', v_reason, 'buyer', v_buyer, 'lines', v_sorted_lines
  );
  v_hash := public.bridge_hash(v_payload::text);

  -- Serialize retries for this key, then replay only an identical normalized request.
  perform pg_advisory_xact_lock(hashtext(p_conn::text || ':' || v_external_ref));
  select * into v_existing from public.returns
    where bridge_connection_id = p_conn and bridge_external_ref = v_external_ref for update;
  if found then
    if v_existing.bridge_request_hash is distinct from v_hash then
      raise exception 'This return key was already used with a different payload' using hint = 'idempotency_key_reuse';
    end if;
    return jsonb_build_object('id', v_existing.id, 'ref', v_existing.ref, 'external_ref', v_external_ref,
      'status', v_existing.status, 'duplicate', true);
  end if;

  -- The connection is the only source of tenant identity; foreign and non-marketplace refs are indistinguishable.
  select * into v_order from public.orders
    where org_id = v_org and external_ref = v_order_external_ref and channel = 'marketplace' for update;
  if not found then raise exception 'Marketplace order not found' using hint = 'not_found'; end if;
  if v_order.status <> 'shipped' then
    raise exception 'Only a shipped marketplace order can be returned' using hint = 'order_not_shipped';
  end if;

  for v_line in select value from jsonb_array_elements(v_sorted_lines) loop
    v_sku := v_line->>'sku';
    v_qty := (v_line->>'qty')::integer;
    select id into v_product from public.products where org_id = v_org and sku = v_sku;
    if not found then raise exception 'Unknown SKU' using hint = 'sku_unknown'; end if;
    select coalesce(sum(qty), 0)::integer into v_ordered
      from public.order_lines where order_id = v_order.id and product_id = v_product;
    if v_ordered = 0 then raise exception 'The SKU was not on this order' using hint = 'return_exceeds_order'; end if;
    select coalesce(sum(rl.qty), 0)::integer into v_open
      from public.return_lines rl join public.returns r on r.id = rl.return_id
      where r.order_id = v_order.id and r.status <> 'cancelled' and rl.product_id = v_product;
    if v_open + v_qty > v_ordered then
      raise exception 'Open return quantities exceed the shipped order quantity' using hint = 'return_exceeds_order';
    end if;
  end loop;

  insert into public.returns (
    org_id, order_id, reason, buyer_name, buyer_email, buyer_phone, buyer_line1, buyer_line2,
    buyer_postal, buyer_city, buyer_country, bridge_connection_id, bridge_external_ref, bridge_request_hash
  ) values (
    v_org, v_order.id, v_reason, v_buyer->>'name', v_buyer->>'email', v_buyer->>'phone', v_buyer->>'line1', v_buyer->>'line2',
    v_buyer->>'postal', v_buyer->>'city', v_buyer->>'country', p_conn, v_external_ref, v_hash
  ) returning * into v_return;

  for v_line in select value from jsonb_array_elements(v_sorted_lines) loop
    select id into v_product from public.products where org_id = v_org and sku = v_line->>'sku';
    insert into public.return_lines (return_id, org_id, product_id, qty)
      values (v_return.id, v_org, v_product, (v_line->>'qty')::integer);
  end loop;
  perform public.audit_write(null, 'bridge', 'bridge.return.announce', 'returns', v_return.id::text, v_org,
    null, jsonb_build_object('ref', v_return.ref, 'external_ref', v_external_ref,
      'order_external_ref', v_order_external_ref, 'line_count', jsonb_array_length(v_sorted_lines)), null, null);
  return jsonb_build_object('id', v_return.id, 'ref', v_return.ref, 'external_ref', v_external_ref,
    'status', v_return.status, 'duplicate', false);
end $$;
