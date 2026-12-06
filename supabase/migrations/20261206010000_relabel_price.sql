-- Relabelling or kitting: a flat price per unit instead of "quoted for your case".
insert into public.service_prices (key, net) values ('relabel_unit', 0.60)
on conflict (key) do update set net = excluded.net, updated_at = now();
