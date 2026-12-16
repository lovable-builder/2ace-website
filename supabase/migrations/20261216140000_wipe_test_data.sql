-- One-off (owner decision, 16 Dec 2026): wipe all test products and activity before real use.
-- Kept: logins, customer companies and members, the shop connection, shelves (locations and assignments), prices, rates,
-- settings, leads, requests, appointments and storage reservations. Counters (AIN, order and delivery numbers) are NOT reset,
-- so labels already printed can never match a new product. The stock ledger and the audit log are append-only: their guards
-- are switched off only for this statement and switched on again. Backup: 2ACE-backups/supabase-*-before-wipe.
alter table public.stock_movements disable trigger stock_movements_no_truncate;
alter table public.audit_log disable trigger audit_log_no_truncate;

truncate table
  public.shipping_charges, public.shipments, public.parcels, public.own_labels, public.allocations,
  public.order_refunds, public.order_lines, public.return_lines, public.returns, public.orders,
  public.receipt_lines, public.discrepancies, public.inbound_boxes, public.inbound_lines, public.inbound_bookings,
  public.stock_movements, public.stock_levels, public.customer_approvals, public.listing_ai_usage,
  public.product_listings, public.product_barcodes, public.products, public.change_requests,
  public.ledger_periods, public.audit_log;

alter table public.stock_movements enable trigger stock_movements_no_truncate;
alter table public.audit_log enable trigger audit_log_no_truncate;
