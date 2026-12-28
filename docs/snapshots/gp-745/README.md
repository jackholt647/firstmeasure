# GP-745 snapshot: Communications before the rebuild

Taken 2026-12-28, before any change.

- Code: branch `snapshot/gp-745-before` (parent commit) = dev release `8100279db46d9e0305884ead7a151a61ca4961f6`.
- Config library entries at these revisions (full copies in `config/`):

| Kind | Entry | Revision |
|---|---|---|
| automation_rule_default | platform_canvassing_appointment_text_homeowner | 1 |
| flow_template | blast | 1 |
| flow_template | leads_setup | 6 |
| flow_template | sms_setup | 7 |
| guided_experience | comms.call_center_setup | 4 |
| guided_experience | comms.setup | 7 |
| guided_experience | comms.tab_tutorial | 2 |
| guided_tab_faqs | portal.chat.center | 1 |
| guided_tab_faqs | portal.chat.followups | 1 |
| guided_tab_faqs | portal.chat | 1 |
| guided_tab_faqs | portal.chat.lists | 1 |
| guided_tab_faqs | portal.chat.scripts | 1 |
| guided_tab_faqs | portal.crm | 1 |
| guided_tab_faqs | project.comms | 1 |
| list_action | call_list | 1 |
| list_action | text | 2 |
| scope_template | roofing_sales_appointment | 2 |
| scope_template | same_day_service_production | 2 |
| scope_template | same_day_service_sales | 2 |
| slot_defaults | project.comms.header | 1 |

## Roll back

1. Revert the GP-745 merge commits on a branch from the lane tip and submit it (`node tools/dev-push/submit.mjs --wait`).
2. For each entry above whose revision is higher now: `node tools/config-library/cli.mjs revert <kind> <id> <revision> --note "GP-745 rollback"`.
