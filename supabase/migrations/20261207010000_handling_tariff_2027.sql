-- Billing tariff aligned with the prices on the storage calculator (the only public price list).
-- Pick and pack by packed parcel class: XS 4.20, S 5.50, M 7.50, L 10.50 (XL unchanged at 11.50; bigger parcels are set by hand).
-- Returns: at least 4.50 per return (XS raised from 3.90; larger classes already above it). Extra parcel stays 0.60.
update public.handling_tiers t set handling_net = v.h, return_net = v.r from (values
  ('XS', 4.20, 4.50), ('S', 5.50, 4.70), ('M', 7.50, 6.60), ('L', 10.50, 10.10), ('XL', 11.50, 15.50)
) as v(c, h, r) where t.size_class = v.c;
