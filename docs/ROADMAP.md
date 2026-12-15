# 2ACE roadmap

Built from the 7 Dec 2026 business audit and checked against the repository. Updated 7 Dec 2026 after the fixes.
Status: **Done**, **Wrong in the audit**, **Open (owner)** = needs something only the owner can provide, **Open** = code work left.

## Prices: one source

| Item | Status |
|---|---|
| Calculator is the public price reference | **Done**. Home page cards keep "Pricing on request" and link to the calculator; "Request pricing" stays for anyone who prefers a written quote. |
| Old rental price list (35 zł pallet / m³, estimator showing 0 zł) | **Done**. Removed from the home page source (it was hidden but crawlable). |
| Billing tariff | **Done**. Pick and pack XS 4.20, S 5.50, M 7.50, L 10.50 (XL 11.50, bigger set by hand); returns from 4.50; extra item 0.60. Migration `20261207010000_handling_tariff_2027.sql`, tests updated. |
| XL tariff (11.50) | **Open (owner)**. Calculator says "above L is quoted"; billing still needs a default for XL. Confirm or change in admin. |

## Fundamentals

| Audit item | Status |
|---|---|
| Calculator 0 PLN bug | **Done** (rebuilt, shelves only, server-side floor, tests). |
| Duplicated Terms | **Wrong in the audit**: hidden self-serve variant, customers see one version. |
| Live vs upcoming features | **Done**. Help shows "In development" for Imports/Shipment tracking, Storefront and Team; home, calculator and landing pages no longer claim import tracking or team logins as live. |
| Service levels | **Done** in Terms: 15:00 Polish time on working days, returns within 48 h excluding weekends and holidays, 99.5% stated as a target, exceptions and remedy. **Open (owner)**: confirm the wording and measure stock accuracy. |
| Insurance | **Done** in Terms: value basis, when cover starts and ends, 7-day reporting, limit and exclusions in the service agreement. **Open (owner)**: check against the actual policy. |
| Inclusions and exclusions | **Done**. Table on the calculator page: packaging included in pick and pack, receiving always free, what is charged separately. |
| Quote response time | **Done**. "Within one working day" everywhere. |
| Real warehouse photos and video | **Open (owner)**. |
| Legal review (Terms, VAT, customs representative) | **Open (owner)**: Polish lawyer and tax adviser. |

## Credibility and conversion

| Item | Status |
|---|---|
| Three landing pages | **Done**: `/fulfillment-poland` (with an example month), `/china-to-europe`, `/sell-in-poland`, linked from the home page, in the sitemap, translated. |
| Example cost calculation | **Done** on `/fulfillment-poland`. Keep its numbers in step with `service_prices` when prices change. |
| Testimonials and case studies | **Open (owner)**: needs a customer's permission. |
| Company presentation | **Open**. |

## Getting customers

| Item | Status |
|---|---|
| Search Console | **Open (owner)**: verify `2ace.pl` (DNS record or HTML file), then submit `sitemap.xml`. |
| Analytics and conversion tracking | **Open (owner)**: choose a tool; it must load only after cookie consent and be added to the privacy notice. |
| LinkedIn, outreach list, ads test, referral partners | **Open (owner)**. |
| Lead source in the staff inbox | **Open**: add a source field to quote and calculator requests. |

## Platform

| Item | Status |
|---|---|
| Import tracking, storefront status, team accounts | **Open** (in development). |
| Marketplace integrations, automatic alerts | **Open**. |
| Seller money reports (sales, refunds, 2ACE fees; Money tab, staff Finance screen, Excel/CSV/PDF, closed months) | **Built 15 Dec 2026** (branch `feature/seller-money`, bridge decision D22). Live once migration `20261215120000_seller_money.sql` and `bridge-api` are deployed and Seller Hub 0.8.0 is on 2acetech.pl. No payout line: how sellers are paid is not decided (D5). |
| Deploy `admin-api` and the other email functions (reply warning, logo in emails) | **Open**: set `AUTO_DEPLOY_SUPABASE=true` in GitHub, or deploy by hand. |
| Real `occupied_m3` in the admin Storage card | **Open (owner)**. |
