# 2ace-website: system design

Written 15 Dec 2026 from the code in this repository. Statements marked **(unverified)** could not be confirmed from code (they depend on live settings, the Supabase dashboard or the hosting account).

## 1. Purpose and audience

2ace.pl is the **B2B** site of 2ACE sp. z o.o.: fulfillment, warehousing, returns and import for online sellers. It has three kinds of users:

| Audience | Surface | Notes |
|---|---|---|
| Prospective sellers (public) | Static pages: `index.html`, `fulfillment-poland.html`, `sell-in-poland.html`, `china-to-europe.html`, `calculator.html`, `quote.html`, `book.html`, `news/`, `help.html`, `about.html`, legal pages | Pricing request, storage calculator, booking a call. |
| Customers (sellers) | `/app/` (React, built from `web/`), `login.html`, `account.html` | Customers are created by 2ACE staff; there are no self-service plans. |
| 2ACE staff | `admin.html` (admin/support/warehouse), `scan.html` (warehouse scanner) | Role-based; MFA required for admin and support. |
| 2acetech Seller Hub (machine) | `bridge-api` Edge Function | Contract: `/docs/bridge/contract.md` in the workspace. |

Consumer messaging belongs to 2acetech.pl, not here. `market.html` (2ACE Market) is switched off by an `.htaccess` redirect to `/`.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Browser
    P[Static pages<br/>HTML + vanilla JS]
    A[Customer app /app/<br/>React, built from web/]
    S[Admin + scan<br/>admin.html, scan.html<br/>assets/admin/*.js]
  end
  subgraph Hostinger
    H[Apache: .htaccess<br/>git pull deploy]
  end
  subgraph Supabase
    AU[Auth]
    DB[(Postgres + RLS<br/>RPC functions)]
    ST[(Storage buckets)]
    EF[Edge Functions<br/>Deno]
    CR[pg_cron]
  end
  P --> H
  A --> H
  S --> H
  P -- anon key --> EF
  A -- user JWT --> AU & DB & EF
  S -- staff JWT --> AU & DB & EF
  EF -- service role --> DB
  CR -- every 10 min --> EF
  EF --> STR[Stripe]
  EF --> RS[Resend email]
  EF --> FG[Furgonetka carrier API]
  EF --> GM[Google AI for listing drafts]
  HUB[2acetech Seller Hub] -- bearer key --> EF
  STR -- signed webhook --> EF
```

Key design rules visible in the code:
- Browsers **read** under row-level security; everything that **changes** staff-side data goes through `admin-api` (role check, validation, awaited audit row).
- The Supabase anon key in `config.js` is public by design (role `anon`); the service-role key exists only in Edge Function secrets.
- Prices have one public source, the storage calculator (`assets/calculator/`, `storage-quote`, `_shared/storagePricing.ts`), mirrored in the database tariff.

## 3. Directory map

| Path | What | Deployed |
|---|---|---|
| `*.html` (root), `support.js`, `config.js`, `countries.js` | Public pages and shared scripts | yes |
| `assets/` | Images, i18n (`assets/i18n*`), calculator, admin screens (`assets/admin/`), shared stylesheets (`assets/css/`: landing, legal, news (generated), warehouse-animation), vendored libraries (`assets/vendor/`: three.js, zxing, JsBarcode, supabase-js 2.120.0) | yes |
| `app/` | **Committed build output** of `web/` (the server only runs `git pull`) | yes |
| `web/` | Source of the customer app (Vite, React 19, TypeScript, vitest) | no (blocked) |
| `news/`, `content/news.mjs` | Generated news pages and their source | `news/` yes |
| `content/help`, `content/brand` | Source for the help manual and brand PDFs | no |
| `scripts/` | Build scripts: help, news, SEO head, OG images, PDFs, uptime check, Furgonetka helper | no |
| `supabase/migrations/` | 62 SQL migrations (immutable once applied) | via CI or by hand |
| `supabase/functions/` | 13 Edge Functions + `_shared/` helpers and Deno tests | via CI or by hand |
| `supabase/templates/` | Auth email templates (pasted into the dashboard by hand) | manual |
| `supabase/maintenance/flush-warehouse.sql` | Destructive maintenance script, not a migration | manual only |
| `tests/` | Node suites: SQL (PGlite, all migrations), UI (jsdom), browser logic | no (blocked) |
| `.github/workflows/` | `ci.yml` (test + deploy), `uptime.yml` (15 min probe) | |
| `docs/` | This file and `ROADMAP.md` | no (blocked) |
| `dev-server.js` | Local server mimicking `.htaccess` | blocked |

`.htaccess` returns 404 for dot-paths, `supabase`, `node_modules`, `content`, `scripts`, `tests`, `web`, `docs`, `dev-server.js` and `*.code-workspace`, and does clean URLs and redirects (`/platform` -> `/app/`, `/market` -> `/`).

Generated files (do not edit by hand): `app/` (from `web/`), `supabase/functions/_shared/helpContent.ts` and `help.html` (from `content/help` via `scripts/build-help.mjs`), `news/*.html`, sitemap/SEO heads (`scripts/build-seo.mjs`).

## 4. Data model and RLS

Migrations are chronological from `20261004000000_core.sql`. Tables created across them (some later dropped):

- **Accounts:** `organizations`, `members` (org membership and role), `profiles`, `staff_users` (role admin/support/warehouse, active flag).
- **Warehouse:** `locations`, `location_assignments`, `products` (internal 2ACE code, seller GTIN), `product_barcodes`, `inbound_bookings`, `inbound_boxes`, `inbound_lines`, `receipt_lines`, `discrepancies`, `stock_levels`, `stock_movements` (append-only ledger), `allocations`, `storage_reservations`, `wms_settings`.
- **Orders and shipping:** `orders`, `order_lines`, `parcels`, `shipments`, `shipping_charges`, `shipping_tokens` (carrier login cache, no client policies), `org_shipping_settings`, `own_labels`.
- **Returns:** `returns`, `return_lines`.
- **Billing/pricing:** `billing_rates`, `handling_tiers`, `service_prices`, `storage_settings`, `webhook_events` (Stripe idempotency).
- **Seller money (reporting, D22):** `order_lines.line_net/line_gross/tax_percent/currency` (what the buyer paid, optional), `order_refunds` (shop refunds, from `POST /v1/refunds`), `ledger_periods` (closed months with a frozen statement).
- **Staff workflow:** `audit_log` (append-only), `requests`, `request_messages`, `change_requests`, `customer_approvals`.
- **Public intake:** `leads`, `appointments`, `booking_settings`, `booking_runs`.
- **Seller Hub:** `bridge_connections`, `product_listings`, `listing_ai_usage` (service role only).
- **Dropped** by later migrations: `plans`, `subscriptions`, `agreements`, `domain_orders`, `stripe_*` legacy tables (self-service plan model removed 12 Dec 2026).

RLS check run for this document (grep over all migrations): every `create table` has a matching `enable row level security`, and no `security definer` function lacks a `search_path` setting (211 `search_path` mentions against 197 `security definer`). This is a text check, not a policy-by-policy audit; **per-policy correctness is covered by `tests/sql/*.test.mjs` (permissions per role) and is otherwise unverified**.

Access pattern: clients `select` under RLS; writes are `security definer` RPCs that use `auth.uid()` (customers and staff) or run from Edge Functions with the service role (public intake, webhook, bridge). Since 11 Dec 2026 customers are read-mostly: staff do the operations and customers approve proposals (`customer_approvals`).

## 5. Edge Function inventory

`verify_jwt` is set per function in `supabase/config.toml`.

| Function | verify_jwt | Auth actually enforced | Purpose |
|---|---|---|---|
| `admin-api` | true | `staffCaller`: active `staff_users` row, per-action role list, `aal2` (MFA) for admin and support | 34 staff actions (13 admin only, 11 admin+support, 10 admin+warehouse, `me`): orders, shipping, billing run, booking settings, etc. All writes audited. |
| `change-request` | true | `caller()` (member of an org) | Customer edit/delete requests that need staff approval |
| `customer-shipping` | true | `caller()` (needs an org and a role) | Customer buys own shipping label |
| `billing-portal` | true | `caller()` + role owner or finance | Stripe billing portal link |
| `my-invoices` | true | `caller()` + role owner or finance | Customer invoice list |
| `request-help` | true | `caller()` | Customer help request into staff inbox |
| `listing-ai` | true | `caller()`; daily limit via `listing_ai_usage` | Drafts a Polish shop listing with Google AI |
| `lead` | false | None (public form); honeypot, field whitelist and length caps, **10 requests/min per IP per instance** (added in cleanup) | Pricing request / contact: saves lead, opens inbox request, emails staff and sender |
| `storage-quote` | false | None (public); honeypot, input clamps, 60/min per IP per instance | Server-side storage price estimate |
| `booking` | false | None (public); validates slots and rules, service role behind it | Book/reschedule/cancel calls (config, slots, book, get, reschedule, cancel) |
| `booking-reminders` | false | None; idempotent (sends only what is due, once each) | Called every 10 min by pg_cron |
| `stripe-webhook` | false | Stripe signature (`constructEventAsync`) + `webhook_events` idempotency | Invoice events, usage billing, payment emails |
| `bridge-api` | false | Pairing code once (`/pair`), then bearer key `ace_bk_...` checked by `bridge_authenticate`; org taken from the key | Seller Hub: `/pair`, `/connection`, `/connection/rotate-key`, `/products`, `/stock`, `/listings`, `/orders` (GET/POST), `/returns` |

Shared helpers (`_shared/`): env (`SITE`, `TEAM_INBOX`), validate (`isUuid`, `bearer`), auth, CORS (allow-list: 2ace.pl, www.2ace.pl, localhost:8000), email (Resend), monitoring (Sentry envelope, off unless DSN set), Furgonetka client, pricing, billing, booking, bridge validation, rate limiter.

## 6. Data flows

**Seller onboarding.** Staff create the customer in `admin.html` (`admin_onboarding` migration); the person is invited by email and the sign-up trigger builds their profile and organization membership. Public interest enters through `lead` or `booking`.

**Stock and inbound.** Seller (or staff for them) creates a product, then a *delivery notice* (one product, outer boxes). Goods arrive; warehouse scans box labels in `scan.html`, receiving writes `receipt_lines`, differences go to `discrepancies` and, if needed, a `customer_approvals` proposal. Put-away moves stock from receiving to shelves; every change is a row in `stock_movements`, and `stock_levels` is derived. Quarantine and receiving areas are not sellable.

**Order.** An order arrives from the dashboard/CSV or from the shop through `bridge-api` (`POST /orders`; shop orders are never refused for address format, stock is reserved as far as possible). Stock is reserved (`allocations`), then pick, pack, then a shipment: the label is bought through Furgonetka either by staff (`admin-api`) or by the customer (`customer-shipping`, with spend checks), or the customer uploads their own label. Tracking and status return to the shop via the Bridge feed.

**Return.** Shop or customer announces a return (`POST /returns`, idempotent by `external_ref`); it is an announced draft. Warehouse receives by scanning the unit label, inspects and grades; lines go back to stock or quarantine.

**Billing.** Storage is the only fixed price; fulfilment and returns are pay as you go (`handling_tiers`, `billing_rates`). Stripe creates the customer's monthly invoice; on `invoice.created` the webhook calls `usage_prepare_invoice` and adds usage items with idempotency keys. This is gated by `USAGE_BILLING_ENABLED=true`. Staff can also run a billing period from `admin-api`. Payment emails are sent on `invoice.paid` / `invoice.payment_failed`.

**Seller money (statements).** One database function, `money_lines`, lists every amount for a seller and period: sales (from shipped orders, on the day they ship, at the price the shop sent), refunds (shop refunds of shipped orders) and 2ACE fees (`shipping_charges`, not void; waived ones shown as not charged). Months follow Europe/Warsaw time. `money_totals` adds them up; `seller_statement` returns totals and lines to the seller (owner or finance role) and to staff, and a closed month comes back exactly as it was closed. Every screen and file reads that one answer: the customer app's Money tab, the staff Finance screen (`assets/admin/finance.js`, admin and support; label margin and closing months for admin only) and the Excel, CSV and PDF files, made in the browser by `assets/money/statement.js` (PDF with vendored pdf-lib, fontkit and Noto Sans). Sellers never see our label cost or markup. There is no amount owed to the seller: payouts are not decided (D5).

## 7. Deployment, rollback, backups

- **Website:** GitHub Actions `ci.yml`: on push to `main` (or `staging`), after the three test jobs (site/DB, Edge Functions, `web/` + `app/` freshness) pass, an SSH key restricted to a single `deploy` command runs `git pull --ff-only` on the Hostinger host. No build runs on the server, which is why `app/` is committed.
- **Database and functions:** CI runs `supabase db push` and `supabase functions deploy` only when the environment variable `AUTO_DEPLOY_SUPABASE=true` **(unverified whether it is on in production)**. Otherwise they are applied by hand. Auth email templates are always manual.
- **Staging:** `staging` branch and `staging.2ace.pl` pipeline described in `.github/OPERATIONS.md`; **unverified whether it exists**.
- **Rollback:** website: `git revert` on `main` and push (the same pull deploy). Functions: redeploy the previous commit. Migrations have no down scripts: a bad migration needs a new forward migration or a database restore.
- **Backups:** not defined in this repository. Workspace rule: back up Supabase and the site before any live deploy. Whether Supabase PITR/daily backups are enabled is **unverified**.
- **Monitoring:** `uptime.yml` probes pages, `config.js`, the database API and functions every 15 min; Sentry for browser (`sentryDsn` in `config.js`) and functions (`SENTRY_DSN`) is off until configured.

## 8. Environment variables (names only)

Edge Function secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_AUTOMATIC_TAX`, `USAGE_BILLING_ENABLED`, `RESEND_API_KEY`, `EMAIL_FROM`, `LEAD_NOTIFY_TO`, `SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `LISTING_AI_MODEL`, `LISTING_AI_LOCATION`, `LISTING_AI_DAILY_LIMIT`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, plus Furgonetka credentials read through `configFromEnv` in `_shared/furgonetka.ts` (names not enumerated here; see `scripts/furgonetka/furgonetka.env.example`).
Local `.env` (see `.env.example`, never committed): `STRIPE_*`, `SUPABASE_*`, `RESEND_API_KEY`, `EMAIL_FROM`, `LEAD_NOTIFY_TO`.
CI: variables `AUTO_DEPLOY_SUPABASE`, `SUPABASE_PROJECT_REF`, `DEPLOY_*`; secrets `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `DEPLOY_SSH_KEY`.

## 9. Security model

- **Authentication:** Supabase Auth. Staff need an active `staff_users` row; admin and support also need MFA (`aal2` claim, read from the JWT after `auth.getUser` validated it).
- **Authorization:** RLS for reads; `security definer` RPCs and role-gated Edge Functions for writes; the Bridge organization always comes from the API key, never the request.
- **Audit:** `audit_write` is awaited before a staff write is acknowledged; the log is append-only.
- **Public endpoints:** `lead`, `storage-quote` (rate limits, honeypot, clamps), `booking`, `booking-reminders`, `stripe-webhook` (signature), `bridge-api` (key). CORS is an allow-list.
- **Output encoding:** admin screens build DOM with `textContent` (`assets/admin/ui.js`); the two label-print windows pass data as escaped JSON; email templates escape with `esc()`.
- **Secrets:** none committed (checked working tree for key patterns; the only JWT in `config.js` is the public anon key). `.env*` is git-ignored.
- **Headers:** `.htaccess` now sets `X-Content-Type-Options`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`. No CSP (pages use inline scripts).
- **Dependencies:** `npm audit` clean in `web/` and `tests/` after the cleanup.

## 10. Known risks and owner decisions

| Severity | Item | Status |
|---|---|---|
| Resolved | `admin.html`, `account.html`, `login.html`, `scan.html` used to load `@supabase/supabase-js@2` from jsDelivr (floating tag, no SRI). | Now vendored as `assets/vendor/supabase-js.2.120.0.min.js` (the npm `dist/umd` file, sha512 pinned in `tests/ui/vendor.test.mjs`). To upgrade: download the new tarball, replace the file, update the version in the four pages and the test. `web/package-lock.json` does not contain supabase-js (the React app talks to Supabase over `fetch`), so 2.120.0 is the version jsDelivr served on 15 Dec 2026. |
| Medium | Rate limits on public functions are per function instance (in memory), so they slow bots but do not cap them. | Needs owner decision: a database-backed counter if abuse appears. |
| Medium | No Content-Security-Policy. | Needs owner: requires moving inline scripts first. |
| Low | `booking-reminders` is callable by anyone (`verify_jwt=false`, no secret). It only sends what is due, once. | Accepted by design; a shared secret header would be stricter. |
| Low | Fonts load from Google Fonts (disclosed in `privacy.html`). | Informational. |
| Info | Git history still holds the 30 MB `.mov` and other removed media; the repo is about 79 MB at tip. | Rewriting history is not recommended. |
| Info | No backup/restore procedure in the repo. | Needs owner to confirm Supabase backups and a restore test. |
| Info | Google Fonts, jsDelivr, Stripe, Resend, Furgonetka, Google AI are third-party processors. | Keep `privacy.html` in step. |

## 11. Cleanup changelog (branch `cleanup/2ace-website-20261215`)

Baseline before changes: `tests/run.sh` 43/43 suites; `deno check` all functions OK; `deno test` 148 passed; `web` typecheck OK and 80 tests passed; `app/` matched `web/`; `npm audit` 3 high (web), 1 high (tests).

1. Removed 8 unreferenced media files: a 30 MB `.mov`, a 2 MB raw PNG, 2 unused stills, 4 unused AI stock photos (about 33 MB at tip).
2. Vendored JsBarcode 3.11.6 into `assets/vendor/` (sha512 equals the cdnjs SRI value) and stopped loading it from cdnjs in the two label-print windows (same-origin windows opened by signed-in staff); test added.
3. `.htaccess`: added three response headers; hid `dev-server.js` and `*.code-workspace` from the web.
4. `lead`: added a rate limit (it emailed an address supplied by the visitor). The limiter moved from `storage-quote` to `_shared/rateLimit.ts` (one implementation, with tests).
5. Removed empty `tests/ms_dbg.mjs`.
6. `npm audit fix` in `web/` and `tests/` (react-router, undici); `app/` rebuilt.

After: all baseline checks re-run and green (counts in the PR description).

## 12. De-duplication changelog (branch `cleanup/web-dedup-20261215`)

Baseline: `tests/run.sh` 43/43; `deno check` OK; `deno test` 150 passed; `web` typecheck OK and 80 tests passed, build OK.

1. `supabase-js` served from `assets/vendor/` (see section 10), test added.
2. Edge Functions: `_shared/env.ts` (`SITE`, `TEAM_INBOX`) and `_shared/validate.ts` (`isUuid`, `bearer`) replace 3 copies of `isUuid`, 6 of the `LEAD_NOTIFY_TO` default, 5 of `SITE_URL`, a second `esc()` in `shipBuy.ts`, 3 hand-made service-role clients and the repeated bearer parsing.
3. `assets/admin/ui.js`: `loading()` and `failure()` replace 28 and 12 repeated one-liners.
4. CSS: byte-identical inline blocks moved to `assets/css/landing.css` (3 pages), `legal.css` (2 pages), `news.css` (generated by `scripts/build-news.mjs`, 5 pages) and `warehouse-animation.css` (admin and scan). `.htaccess` now revalidates `.css` like `.html` and `.js`.
5. Build scripts: `scripts/shared.mjs` (`findChrome`, `LEGAL`, `todayLong`).

Not done on purpose: page footers differ in content from page to page (some carry the company identifiers, some do not), so a shared footer would change visible text and needs an owner decision; `index.html` repeats about 360 inline `style` attributes (moving them to classes needs a visual comparison); `support.js` is a bundled runtime and was left alone; migrations were not touched (no copy-pasted helper functions found; repeated names are evolutions of one function).
