# 2ACE roadmap

Built from the 7 Dec 2026 business audit, checked line by line against the repository on the same day.
Status: **Done** (already true on the site), **Wrong in the audit** (the audit is mistaken), **Open** (needs work), **Decision** (needs an owner's choice first).

## 0. One decision blocks the rest: which prices are real

The site now says two different things.

| Where | Says |
|---|---|
| Home page pricing block (`index.html`), `llms.txt`, search-result offers, Help (`content/help/customer.html`) | Fulfillment 2.89 to 11.50 PLN, returns 3.90 to 15.50 PLN (old size-class tariff, also still in the database `handling_tiers` and in `tests/sql/phaseI`/`phaseK`) |
| Storage calculator add-ons (live) | Pick and pack from 4.20 PLN (XS 4.20, S 5.50, M 7.50, L 10.50, +0.60 per extra item), ships-as-is 2.60, returns 4.50 / 8.00, relabelling 0.60 |

The calculator prices came from the market comparison and cover cost; the old ones (2.89 for XS) sit below cost.
**Decision:** make the calculator prices the only public prices. Then update, in one pass: `index.html` pricing block, `scripts/build-seo.mjs` (offers + `llms.txt`), `content/help/customer.html` examples, the `handling_tiers` rows and the two SQL test files, and rebuild.
Until then, quote customers from the calculator, not the home page.

## 1. Fix the fundamentals

| Audit item | Status | What to do |
|---|---|---|
| Calculator showed 0 PLN for 5 pallet places + 2 m³ | **Done** | Calculator was rebuilt: shelves only, priced by bays used, floor price enforced on the server, tests added. Pallets removed on request. |
| Duplicated legal content in Terms | **Wrong in the audit** | `terms.html` holds two variants (on request and self-serve); the self-serve one is `hidden data-self-serve`. Customers see one. Keep it, but have a lawyer read the visible version. |
| Label live versus upcoming features | **Open** | Help (`help.html`, source `content/help/customer.html`) marks Imports, Shipment tracking, Storefront and Team as "Coming". Add the same Available now / In development / Planned label, with a date where known, to the home page and onboarding emails, and describe the manual process meanwhile. |
| Verify SLA and insurance claims (15:00 cut-off, 48 h returns, 99.5% stock accuracy, insured from arrival) | **Open** | Claims appear on home, About, Calculator, Terms and the brand page. For each, publish the measurement method, working days, exceptions, remedy; state insured party, value basis, limit, exclusions, claims process. Do not publish a number you do not measure (99.5%). |
| Genuine warehouse photos and walkthrough video | **Open** | Needs the real floor. Shoot receiving, storage, picking, packing, dispatch. Replace stock/animated stills. |
| Inclusions and exclusions per service | **Partly done** | Calculator add-ons now say what each price covers. Still needed: one table on pricing/help (packaging included? receiving billed? extra SKUs, oversize, carrier surcharges, unlabelled goods). Packing materials and receiving were removed from the calculator, so state clearly where they are covered. |

## 2. Commercial credibility

| Item | Status | Next step |
|---|---|---|
| "Why 2ACE" differentiation | **Done** | Section and comparison table on the calculator page. Review its claims together with the SLA item above. |
| Customer landing pages (China-to-EU, fulfillment Poland, returns, import, start selling) | **Open** | Only home, About, Calculator, Quote, Book, Market (hidden). Build three pages first: store and ship, manufacture in China, start selling in Poland. |
| Fulfillment cost examples | **Open** | Add three worked examples (small, mixed, bulky) from the calculator prices. |
| Onboarding and inbound-stock process page | **Open** | Write from the real receiving procedure. |
| Testimonials and case studies | **Open** | Needs a first customer's permission. |
| Quote response-time commitment | **Open** | Say "within one working day" in one place and make sure it is true. |

## 3. Get customers

| Item | Status | Next step |
|---|---|---|
| Search Console, analytics, conversion tracking | **Open** | None found in the pages. Verify the site in Search Console and add consent-gated analytics for quote, calculator quote and book. |
| Structured data | **Partly done** | Homepage has one JSON-LD block. Add Service/Offer data to the new landing pages; update prices after Section 0. |
| Three conversion paths with short forms | **Open** | Quote form and calculator exist; split the entry points by customer type (see landing pages). |
| LinkedIn content, outreach list, Google Ads test, referral partners, lead tracking | **Open** | Outside the codebase. Track lead source in the staff inbox request (add a source field). |

## 4. Scale the platform

| Item | Status |
|---|---|
| Import tracking, shipment tracking numbers in the portal | Open (Help says Coming) |
| Storefront integration | Open (Coming) |
| Team accounts and roles | Open (Coming) |
| Marketplace and platform integrations | Open |
| Customer reporting (stock, orders, returns, cost) | Open |
| Automatic operational alerts | Open |
| Deploy `admin-api` and the other email functions (customer reply warning, logo in emails) | Open: set `AUTO_DEPLOY_SUPABASE=true` or deploy by hand |
| Enter the real `occupied_m3` in the admin Storage card (capacity guard) | Open |

## 5. Legal and presentation

- Have a Polish legal and tax adviser review Terms, VAT and customs wording (who acts as customs representative, who is the broker).
- Keep Terms, Help, calculator and home page consistent on what is included in each price (follows Section 0).
- Privacy and cookie notice: confirm they list analytics once it is added.

## 6. Positioning

Keep "Your gateway to European commerce. From factory to European customer." as the lead message, and prove it with the floor photos, measured service levels and one named customer before spending on ads.

## The question the audit leaves open

Is the warehouse operating today with live customers, or is the site ahead of the floor? Operations live: do Sections 1 and 3 first. Still being set up: do Sections 0 and 1, run a small pilot, then market.
