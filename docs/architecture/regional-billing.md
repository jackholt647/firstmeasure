# Regional billing and property markets

## Current roof-report policy — October 5, 2026

The shared market boundary is **US/Canada versus every other country**. The UK,
Switzerland, Japan and Australia are international; EU membership is irrelevant.
`commerce/region-data.json` owns the domestic-country list and IANA time-zone
map used by signup.

| Account | Property | Standard roof report | Gutter add-on | Currency |
| --- | --- | --- | --- | --- |
| US/Canada | US/Canada | Existing rates: residential 7; commercial/multifamily 12 per structure | 2 | USD |
| US/Canada | Any other country | 21 | 2 | USD |
| International | Anywhere | 20 | 2 | EUR |

International commercial/multifamily prices are per structure. Residential keeps
its existing flat-report/structure allowance. International-priced rush
**surcharges** are 2.5 times the corresponding US surcharge, rounded to cents,
then added to 20 EUR or 21 USD. A free-rush entitlement discounts only that
surcharge, never the international base. US/Canada pricing is unchanged.
Weather, instant-preview add-ons, full-house base rates and subscription rates
retain their existing separate policies; this change targets full roof reports
and the gutter add-on.

There is no currency conversion at order time. Location may raise a domestic
account's price but cannot lower an international account's price. Stripe
funding and the prepaid ledger remain in the organization's currency.

## Region detection and presentation

Signup resolves country (`detectSignupCountry`) from a chosen country, then a
North American (+1) phone, then country headers (`CF-IPCountry`, then
`X-Vercel-IP-Country`, then `X-AppEngine-Country`), browser time zone and browser
locale region. The +1 phone comes before the IP country (FM-334): a US company's
signup is often done from abroad (an assistant, a VPN), and the IP shows where the
person is, not the business. Its area code picks US, Canada or the Caribbean
country that owns it (809 is the Dominican Republic); an unassigned one counts as
the US. Property-market pricing still prices every order on a property outside the
US and Canada internationally, so a +1 number buys nothing cheaper. New US/Canada
accounts receive USD; every other country receives EUR, including the UK.
Non-US accounts default to metric; US accounts default to imperial. Language
comes from installed packs in `platform/localization/languages.json` and is
independent of billing currency.

The login embeds `https://1m8.ai/billboards/login/` for every visitor
(`portal/marketing/billboard_source.php`). Until October 23, 2026 known
international visitors got `https://eu.1m8.ai/billboards/login`, which the EU
website host never published (404, shown as "Not Found" in the panel); the
billboard content is not regional, so the per-region choice and the
`X-FirstMate-Region` billboard override were removed. If the website ever
publishes a regional billboard, change the source file and the browser test.
Browser and password/Google signup use the shared time-zone/country data and
send browser hints.

The website owns all billboard content and internal padding. The app provides
a rounded, zero-padding, non-scrolling frame, 16:10 on desktop and 4:1 at
viewport widths up to 760px. The frame stays hidden until it loads and the
same-origin check `portal/marketing/billboard_status.php` (a HEAD request,
cached five minutes per web host) has not reported a 4xx/5xx; a definite
error, or no load within 10 seconds, shows a branded fallback panel instead.
An unreachable check is "unknown" and leaves the frame to decide.
`tests/login-billboard-browser.test.mjs` covers a French visitor.

## Property verification and charge safety

`commerce/property-market.ts` resolves the actual order coordinates (or address)
through server-side geocoding (Google with the configured Azure Maps fallback). Client `country` and `address_components`
values cannot authorize domestic pricing. Successful country decisions persist
in `commerce_property_countries` through `commerce/property-country-cache.ts`:
shared PostgreSQL in the fleet, or `property_countries.sqlite` under the local
FirstMeasure storage root. They do not expire with the price quote or a process
restart. The key hashes the resolver version, data environment and exact numeric
coordinates, or the trimmed case-insensitive address when coordinates are absent.
Changed coordinates or an address-only input change require a new verification;
client address text never aliases a coordinate result into the address cache.
No raw address, coordinates, provider payload or credentials are stored here.

A short, token-owned database lease coalesces cold misses across workers; no
database connection or transaction is held while awaiting the provider. Failed
lookups are not saved and an abandoned lease can be recovered after 60 seconds.
Storage failure does not bypass the cache and generate uncontrolled paid calls.
Unavailable/unknown countries stop an order before charging. Multiple pins
cannot combine domestic and international markets in one order. A deliberate
resolver-version bump invalidates prior decisions if country interpretation
changes; there is no automatic time-based re-geocoding. Price and exchange-rate
calculations remain fresh independently of this country fact.

Regression: `tests/property-country-cache.test.ts` (also through
`tests/run-embedded-postgres.mjs`) covers separate processes, restarts, concurrent
misses, location changes and failed providers. Keep the property-market pricing
and ordering suites green as well.

Portal and public-API quotes and orders use the same pricing context. Portal
quotes refresh on address/type/structure changes and discard stale responses.
Ordering waits for a verified quote. New international prices require
`report_market_revision: 1`; API pricing responses expose this value. Existing
commercial and rush-pricing revision checks remain in force. Follow-up and
rush upgrades re-resolve the stored property's location. Reports and ledger
metadata retain property country and account currency.

The map's Google address components now retain country instead of discarding
it. These components are useful UI metadata, while server geocoding remains
authoritative for charging.

## Continuous operations

The evening closure banner and time-of-day rush restrictions are removed.
Roof and full-house ordering remain available 24/7. Existing SLA turnaround,
workload estimates, QA requirements and release scheduling remain; none is an
"office closed" gate. Existing held deliveries are not bulk-replayed.

## Accounting continuity and protections

A commercial profile is assigned at signup and protected from customer global
writes. Travel, browser language and the billboard header never reassign it.
Existing prepaid funds and accepted subscriptions are not silently converted or
repriced. Staff can reassign it (`commerce/reassign.ts`) until the organization
has credit history or a Stripe charge; a Stripe customer created by opening the
card form, a saved card or a failed top-up is not a charge (FM-334). Development was audited before rollout: no saved international
profiles required currency migration. Production was not changed; before a
future production rollout, audit legacy international profiles/balances and
agree any migration explicitly. Unprofiled legacy accounts retain USD.

Order units follow explicit order choice, then branch defaults, then company
defaults when localization is enabled. Saved orders retain their units. Feature
flags continue to govern customization. All installed report locales are
accepted consistently at both ordering APIs.

Payment fulfillment still validates amount/currency and replay protection;
accepted subscription prices remain snapshotted. Geographic hints at signup
are not verified residency: edge headers must be overwritten by trusted
infrastructure. Property-country verification protects report pricing without
asserting where the account owner resides.

## Verification

Run `npm run check` in `public/v1`. Focused tests include
`property-market-pricing.test.ts`, `property-market-orders.test.ts`,
`regional-commerce.test.ts`, `report-localization.test.ts`,
`firstmeasure-expedite.test.ts`, `expedite-workload.test.ts`, and
`exteriors-order.test.ts`. Payment and geocoder tests use provider fixtures;
no real card charges or customer messages are needed.

Development rollout and hosted evidence: [October 5 release record](../../deploy/digitalocean/development-address-market-20261005.md).
