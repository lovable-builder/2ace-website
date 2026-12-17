-- ONE-TIME CLEAN SLATE. Deletes the whole warehouse system and everything that hangs off it, and keeps only accounts.
-- This is NOT a migration: it must never run automatically. Paste it into the Supabase SQL Editor and run it once.
--
-- DELETED   products, barcodes, listings (and AI usage), shop connections, delivery notices and boxes, receipts, discrepancies,
--           stock and the whole stock history, locations and their assignments, orders (lines, pick/pack, parcels, shipments,
--           labels, shipping charges, shop refunds), closed-month statements, returns, customer approvals and change requests,
--           "We sell for you" price terms, and the Base.com product links and held Allegro orders.
-- KEPT      customer accounts (organizations, members, profiles), staff, prices and settings,
--           carrier connections, leads, appointments, requests, and the audit log.
-- Photos and label files in storage are NOT touched by SQL; they are removed afterwards through the Storage API.
-- It all runs in one transaction: if anything fails, nothing is deleted.

begin;

-- Counts before, so you can see what is going.
select 'before' as when_, (select count(*) from public.products) as products, (select count(*) from public.locations) as locations,
  (select count(*) from public.stock_movements) as stock_movements, (select count(*) from public.inbound_bookings) as deliveries,
  (select count(*) from public.orders) as orders, (select count(*) from public.returns) as returns,
  (select count(*) from public.organizations) as accounts_kept;

-- The stock history refuses deletes and truncates on purpose. Switch those guards off for this one transaction only.
alter table public.stock_movements disable trigger stock_movements_no_update;
alter table public.stock_movements disable trigger stock_movements_no_truncate;

truncate table
  public.allocations, public.parcels, public.shipping_charges, public.shipments, public.own_labels,
  public.return_lines, public.returns,
  public.order_refunds, public.ledger_periods,
  public.order_lines, public.orders,
  public.receipt_lines, public.discrepancies,
  public.inbound_boxes, public.inbound_lines, public.inbound_bookings,
  public.change_requests, public.customer_approvals,
  public.stock_levels, public.stock_movements,
  public.location_assignments, public.locations,
  public.product_listings, public.listing_ai_usage, public.product_barcodes,
  public.sell_terms, public.base_products, public.base_order_issues, public.products,
  public.bridge_connections;

alter table public.stock_movements enable trigger stock_movements_no_update;
alter table public.stock_movements enable trigger stock_movements_no_truncate;

-- Numbering starts again from 1.
alter sequence public.inbound_seq restart;
alter sequence public.order_seq restart;
alter sequence public.return_ref_seq restart;
alter sequence public.product_code_seq restart;

select 'after' as when_, (select count(*) from public.products) as products, (select count(*) from public.locations) as locations,
  (select count(*) from public.stock_movements) as stock_movements, (select count(*) from public.inbound_bookings) as deliveries,
  (select count(*) from public.orders) as orders, (select count(*) from public.returns) as returns,
  (select count(*) from public.organizations) as accounts_kept;

commit;
