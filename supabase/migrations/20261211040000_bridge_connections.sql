-- B1: the link between a 2ACE customer (organization) and a seller on a sales channel (the 2acetech.pl Seller Hub).
-- Staff (admin, second factor) create a one-time pairing code; the shop uses it once to receive a private key.
-- Only hashes are stored. Nothing here is reachable by customers: every function is staff-only or service-role-only.

create table public.bridge_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null default '2acetech',
  status text not null default 'pending' check (status in ('pending','active','revoked')),
  pairing_hash text, pairing_expires_at timestamptz,
  key_hash text, key_prefix text, prev_key_hash text, prev_key_expires_at timestamptz,
  scopes text[] not null default array['products:read','stock:read','orders:write','orders:read','inbound:read','returns:write','charges:read','events:read'],
  external_seller_id text, seller_label text,
  created_by uuid references auth.users(id), created_at timestamptz not null default now(),
  paired_at timestamptz, last_seen_at timestamptz, revoked_at timestamptz
);
create unique index bridge_one_live_per_org on public.bridge_connections (org_id, channel) where status <> 'revoked';
create unique index bridge_one_per_seller on public.bridge_connections (channel, external_seller_id) where status <> 'revoked' and external_seller_id is not null;
create unique index bridge_pairing_hash_key on public.bridge_connections (pairing_hash) where pairing_hash is not null;
create unique index bridge_key_hash_key on public.bridge_connections (key_hash) where key_hash is not null;
alter table public.bridge_connections enable row level security;      -- no policies: nobody reads the table directly
revoke all on public.bridge_connections from anon, authenticated;

-- Random text from the database's secure random source.
create or replace function public.bridge_random_bytes(n integer) returns bytea language sql volatile set search_path = '' as $$
  select decode(substr(replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, n * 2), 'hex')
$$;
revoke all on function public.bridge_random_bytes(integer) from public, anon, authenticated;

-- Pairing code: 12 characters of base32 (no 0, 1, 8, 9, I, L, O), shown as XXXX-XXXX-XXXX.
create or replace function public.bridge_new_code() returns text language plpgsql volatile set search_path = '' as $$
declare alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ234567'; b bytea := public.bridge_random_bytes(12); out text := ''; i integer;
begin
  for i in 0..11 loop out := out || substr(alphabet, 1 + (get_byte(b, i) % length(alphabet)), 1); end loop;
  return substr(out, 1, 4) || '-' || substr(out, 5, 4) || '-' || substr(out, 9, 4);
end $$;
revoke all on function public.bridge_new_code() from public, anon, authenticated;

create or replace function public.bridge_hash(t text) returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(t, 'UTF8')), 'hex')
$$;
revoke all on function public.bridge_hash(text) from public, anon, authenticated;

create or replace function public.bridge_new_key() returns text language sql volatile set search_path = '' as $$
  select 'ace_bk_live_' || translate(rtrim(encode(public.bridge_random_bytes(32), 'base64'), '='), '+/', '-_')
$$;
revoke all on function public.bridge_new_key() from public, anon, authenticated;

-- ---------- staff (admin with a second factor) ----------
-- Creates the connection and returns the one-time pairing code. It is shown once and valid for 72 hours.
create or replace function public.bridge_create_connection(p_org uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); code text := public.bridge_new_code(); c public.bridge_connections;
begin
  if not exists (select 1 from public.organizations where id = p_org and status = 'active') then raise exception 'The customer must be active before it can be connected to the shop'; end if;
  -- a connection that never paired and has expired is simply replaced
  update public.bridge_connections set status = 'revoked', revoked_at = now() where org_id = p_org and channel = '2acetech' and status = 'pending' and pairing_expires_at < now();
  if exists (select 1 from public.bridge_connections where org_id = p_org and channel = '2acetech' and status <> 'revoked') then
    raise exception 'This customer already has a shop connection. Revoke it first to create a new code';
  end if;
  insert into public.bridge_connections (org_id, pairing_hash, pairing_expires_at, created_by)
  values (p_org, public.bridge_hash(replace(code, '-', '')), now() + interval '72 hours', auth.uid()) returning * into c;
  perform public.wms_audit(r, 'bridge.connection.create', 'bridge_connections', c.id::text, p_org, jsonb_build_object('channel', c.channel));
  return jsonb_build_object('id', c.id, 'code', code, 'expires_at', c.pairing_expires_at);
end $$;

create or replace function public.bridge_revoke_connection(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r text := public.wms_staff('admin'); c public.bridge_connections;
begin
  select * into c from public.bridge_connections where id = p_id for update;
  if not found then raise exception 'Connection not found'; end if;
  if c.status = 'revoked' then return; end if;
  update public.bridge_connections set status = 'revoked', revoked_at = now(), pairing_hash = null, key_hash = null, prev_key_hash = null where id = p_id;
  perform public.wms_audit(r, 'bridge.connection.revoke', 'bridge_connections', p_id::text, c.org_id, '{}'::jsonb);
end $$;

-- What staff see: no hashes.
create or replace function public.bridge_list_connections() returns table (id uuid, org_id uuid, org_name text, channel text, status text, key_prefix text, seller_label text, created_at timestamptz, pairing_expires_at timestamptz, paired_at timestamptz, last_seen_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.wms_staff('admin', 'support');
  return query select c.id, c.org_id, o.name, c.channel, case when c.status = 'pending' and c.pairing_expires_at < now() then 'expired' else c.status end, c.key_prefix, c.seller_label, c.created_at,
    case when c.status = 'pending' then c.pairing_expires_at end, c.paired_at, c.last_seen_at
    from public.bridge_connections c join public.organizations o on o.id = c.org_id order by c.created_at desc;
end $$;

-- ---------- the Bridge API (service role only) ----------
-- The shop sends the code once. The code is consumed atomically; the same answer is given for an unknown, used or expired code.
create or replace function public.bridge_pair(p_code text, p_external_seller_id text, p_label text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.bridge_connections; k text := public.bridge_new_key(); sid text := nullif(btrim(coalesce(p_external_seller_id, '')), '');
begin
  if sid is null or length(sid) > 100 then raise exception 'The seller id is required' using hint = 'validation_failed'; end if;
  select * into c from public.bridge_connections
   where pairing_hash = public.bridge_hash(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))) and status = 'pending' and pairing_expires_at > now() for update;
  if not found then raise exception 'The pairing code is not valid' using hint = 'invalid_code'; end if;
  if exists (select 1 from public.bridge_connections where channel = c.channel and external_seller_id = sid and status <> 'revoked') then raise exception 'The pairing code is not valid' using hint = 'invalid_code'; end if;
  update public.bridge_connections set status = 'active', pairing_hash = null, pairing_expires_at = null, key_hash = public.bridge_hash(k), key_prefix = substr(k, 1, 20),
    external_seller_id = sid, seller_label = left(btrim(coalesce(p_label, '')), 120), paired_at = now() where id = c.id;
  perform public.audit_write(null, 'bridge', 'bridge.connection.pair', 'bridge_connections', c.id::text, c.org_id, null, jsonb_build_object('seller', sid), null, null);
  return jsonb_build_object('connection_id', c.id, 'api_key', k, 'org', jsonb_build_object('name', (select name from public.organizations where id = c.org_id)),
    'fulfil_mode', public.org_fulfil_mode(c.org_id), 'scopes', to_jsonb(c.scopes));
end $$;

-- Who is this key? Returns the connection or nothing (the caller answers 401). The org is always taken from here, never from the request.
create or replace function public.bridge_authenticate(p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.bridge_connections; h text := public.bridge_hash(coalesce(p_key, ''));
begin
  select * into c from public.bridge_connections
   where status = 'active' and (key_hash = h or (prev_key_hash = h and prev_key_expires_at > now()));
  if not found then return null; end if;
  update public.bridge_connections set last_seen_at = now() where id = c.id;
  return jsonb_build_object('connection_id', c.id, 'org_id', c.org_id, 'status', c.status, 'scopes', to_jsonb(c.scopes), 'key_prefix', c.key_prefix,
    'org_status', (select status from public.organizations where id = c.org_id), 'fulfil_mode', public.org_fulfil_mode(c.org_id), 'last_seen_at', c.last_seen_at);
end $$;

-- A new key; the old one keeps working for 24 hours so the shop can switch without a gap.
create or replace function public.bridge_rotate_key(p_conn uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.bridge_connections; k text := public.bridge_new_key();
begin
  select * into c from public.bridge_connections where id = p_conn and status = 'active' for update;
  if not found then raise exception 'Connection not found' using hint = 'unauthorized'; end if;
  update public.bridge_connections set prev_key_hash = c.key_hash, prev_key_expires_at = now() + interval '24 hours', key_hash = public.bridge_hash(k), key_prefix = substr(k, 1, 20) where id = p_conn;
  perform public.audit_write(null, 'bridge', 'bridge.connection.rotate', 'bridge_connections', p_conn::text, c.org_id, null, '{}'::jsonb, null, null);
  return jsonb_build_object('api_key', k, 'old_key_valid_until', now() + interval '24 hours');
end $$;

revoke all on function public.bridge_create_connection(uuid), public.bridge_revoke_connection(uuid), public.bridge_list_connections(),
  public.bridge_pair(text, text, text), public.bridge_authenticate(text), public.bridge_rotate_key(uuid) from public, anon, authenticated;
grant execute on function public.bridge_create_connection(uuid), public.bridge_revoke_connection(uuid), public.bridge_list_connections() to authenticated;
grant execute on function public.bridge_pair(text, text, text), public.bridge_authenticate(text), public.bridge_rotate_key(uuid) to service_role;
