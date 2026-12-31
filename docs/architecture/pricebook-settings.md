# Price book settings

The price book's Settings page is where an organization chooses what its price
book offers and what money its Operations lists show. A small company can keep
plain lists (what, how much); a larger one turns on prices, costs or both, per
list type.

## Contract

`GET /v1/pricebook/settings` and `PUT /v1/pricebook/settings`
(`public/v1/pricebook/settings-api.ts`) act on the caller's own organization,
taken from the session (also mounted at `/v1/platform/pricebook/settings` for
`PlatformAPI.request("/pricebook/settings")`). The PUT body is a partial of the same shape and
returns the whole saved settings.

```json
{ "settings": {
  "list_money": { "material_prices": false, "material_costs": false, "labor_prices": false, "labor_costs": false },
  "skus": false, "color_variants": true, "price_variants": false, "custom_variants": false, "global_catalog": false
} }
```

- **Read:** anyone signed in to the organization (Operations lists read them).
- **Write:** `manage_company_settings`, the permission the price book itself
  saves with (its `pricebook` branch module), plus the CSRF header. Any other
  field, or a non-boolean, is a 400 and nothing is written.
- **`global_catalog` is "Coming soon"** (Jack, 2026-12-07): it always reads
  `false`, and a PUT with `global_catalog: true` is a 400
  `global_catalog_coming_soon` that writes nothing (`false` is accepted). No
  capability backs it, so no preset, library default or operator write can
  turn it on. Adding the real catalog means adding that capability.

## Where people change them

One settings page (`shown` in `public/libraries/apps/settings/pricebook.js`, on the settings kit): Settings › Pricebook, the
price book's own gear, and Operations' gear all show it. The assistant changes the same with `pricebook.settings.read` and
`pricebook.settings.save`. Each switch sends only what changed.

## One source of truth: capabilities

Each setting is one capability value (`pricebook/settings.ts`). The route is
the only way a customer writes a capability, and it writes only this
whitelist (`PRICEBOOK_SETTINGS_CAPABILITIES`) through `saveCapabilityValues`;
operators still see and change the same values in the capability console, and
country rules, rollouts and explicit overrides apply as to any flag.

| Setting | Capability |
|---|---|
| `list_money.material_prices` | `materials.prices` (material and equipment lists; existing key) |
| `list_money.labor_prices` | `materials.labor_prices`: select `auto` / `on` / `off` |
| `list_money.material_costs` | `materials.material_costs` |
| `list_money.labor_costs` | `materials.labor_costs` |
| `skus` | `materials.skus` |
| `color_variants`, `price_variants`, `custom_variants` | `pricebook.*` of the same name (parent `platform.pricebook`) |
| `global_catalog` | none: "Coming soon", always `false` |

`materials.prices` used to mean prices on every list. `materials.labor_prices`
is a select so existing organizations keep that without a migration: unset is
`auto`, which follows `materials.prices`. The four list switches are
independent: any save of a list switch also writes labor prices as `on` or
`off` (the value they read at that moment), so turning material prices on or
off never takes labor prices along. `auto` remains only for organizations
that have never saved a list switch. A boolean could not tell "never chosen" from "off", because every
capability save stores every value.

The settings read back as the organization chose them, not narrowed by whether
Materials or the price book is on. What a list shows (`listMoneyFor`) is off
while `platform.materials` is off.

Defaults for a new organization are the config library entry
`capability_defaults/platform`: `pricebook.color_variants: true`, everything
else unset (off, `auto`). A signup configuration such as `swf_mvp_platform`
lists its own switches.

## Who honors them

- **Ops lists** (`public/libraries/apps/materials/project.js`): `pricesOn(type)`
  and `costsOn(type)`. Labor lists follow the labor switches; material,
  equipment and other lists the material ones. Prices show the rate or unit
  price, line totals, list and column totals, projected delivery and the
  header's projected total (only of priced list types). Costs show a Cost
  column per line and a Cost footer per column.
- **Costs** come from the price book item's internal cost: a list line keeps
  `projected_unit_cost` (`materials/storage.ts`, from the snapshot's
  `internalCost`; a 0 cost means none was entered and is left out).
- **Work orders** (`labor/work-order-documents.ts`): rates and amounts follow
  labor prices (an equipment-only order follows material prices).
- **Purchase orders and material list PDFs** (`materials/ordering.ts`): material
  prices and `materials.skus`, unchanged.
- Costs are never printed on a document sent out.
- **Price book editor** (`public/libraries/pricebook/firstmate-pricebook.js`):
  the variant switches; the global catalog shows as "Coming soon".

## Verification

`npm run test` targets: `tests/pricebook-settings.test.ts`,
`tests/labor-work-order-documents.test.ts`, `tests/materials-ordering.test.ts`.
