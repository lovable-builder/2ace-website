-- Only real country codes. "PO" passed the old two-letter check, was saved on an order, and the carrier service then had no
-- price for it (every quote 0, no label). ISO 3166-1 alpha-2, all 249 codes.
create or replace function public.is_country(p_cc text) returns boolean
language sql immutable set search_path = '' as $$
  select upper(btrim(coalesce(p_cc, ''))) = any (array['AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ','BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ','CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ','DE','DJ','DK','DM','DO','DZ','EC','EE','EG','EH','ER','ES','ET','FI','FJ','FK','FM','FO','FR','GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY','HK','HM','HN','HR','HT','HU','ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT','JE','JM','JO','JP','KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ','LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY','MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ','NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ','OM','PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY','QA','RE','RO','RS','RU','RW','SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ','TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ','UA','UG','UM','US','UY','UZ','VA','VC','VE','VG','VI','VN','VU','WF','WS','YE','YT','ZA','ZM','ZW']::text[]);
$$;
grant execute on function public.is_country(text) to authenticated, service_role;

create or replace function public.wms_check_ship(p_ship jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare nm text := regexp_replace(btrim(coalesce(p_ship->>'name', '')), '\s+', ' ', 'g'); cc text := upper(btrim(coalesce(p_ship->>'country', '')));
  d text := regexp_replace(coalesce(p_ship->>'phone', ''), '[^0-9]', '', 'g'); pc text := regexp_replace(btrim(coalesce(p_ship->>'postal', '')), '\s+', '', 'g');
  st text := btrim(coalesce(p_ship->>'line1', '')) || ' ' || btrim(coalesce(p_ship->>'line2', ''));
begin
  if nm = '' then raise exception 'The recipient name is required'; end if;
  if nm !~ '^[A-Za-zÀ-ɏ''.-]+( [A-Za-zÀ-ɏ''.-]+)+$' then raise exception 'Enter the recipient''s first name and surname, letters only. The carrier refuses anything else (for example "Jan Kowalski").'; end if;
  if cc !~ '^[A-Z]{2}$' then raise exception 'Use a two-letter country code, for example PL or DE'; end if;
  if not public.is_country(cc) then raise exception '% is not a country code. Poland is PL, Germany DE (two letters, ISO 3166).', cc; end if;
  if btrim(coalesce(p_ship->>'line1', '')) = '' then raise exception 'The recipient street address is required'; end if;
  if d = '' then raise exception 'The recipient phone number is required, the carrier needs it to deliver'; end if;
  if left(d, 2) = '00' then d := substr(d, 3); end if;
  if cc = 'PL' then
    if length(d) = 11 and left(d, 2) = '48' then d := substr(d, 3); elsif length(d) = 10 and left(d, 1) = '0' then d := substr(d, 2); end if;
    if length(d) <> 9 then raise exception 'The recipient phone must be a Polish number with 9 digits, for example 608 180 946'; end if;
    if pc ~ '^[0-9]{5}$' then pc := left(pc, 2) || '-' || right(pc, 3); end if;
    if pc !~ '^[0-9]{2}-[0-9]{3}$' then raise exception 'Polish postal codes look like 00-001'; end if;
    if st !~ '[0-9]' then raise exception 'The street address needs the house number, for example "Prosta 1"'; end if;
  elsif length(d) < 7 or length(d) > 15 then raise exception 'Enter the recipient phone number with 7 to 15 digits';
  end if;
  return jsonb_build_object('name', nm, 'phone', d, 'postal', pc, 'country', cc);
end $$;
