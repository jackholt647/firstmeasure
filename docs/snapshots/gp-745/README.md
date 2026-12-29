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

1. On a branch from the canonical tip, revert the GP-745 merges, newest first, with `git revert -m 1`:
   `140eb97b3` (Escape), `d0530808b` (STOP wording), `8a78c8b55` (who may be texted), `87e96d9a4` (the new Communications), `3ff328cd7` (server read).
   Submit it: `node tools/dev-push/submit.mjs --wait`. Texting compliance (GP-747) is inside `87e96d9a4`: to keep it, leave that merge and revert only the browser files.
2. Config library, once the revert is live (`R` = `node tools/config-library/cli.mjs revert`):

```
R slot_defaults project.comms.header 1
R guided_experience comms.setup 7
R guided_experience comms.tab_tutorial 2
R guided_experience comms.call_center_setup 4
R app_welcome portal.chat 1
R guided_tab_faqs portal.chat 1
R guided_tab_faqs portal.chat.lists 1
R guided_tab_faqs portal.chat.center 1
R guided_tab_faqs portal.chat.followups 1
R guided_tab_faqs project.comms 1
R flow_template feedback_setup 3
R automation_rule_default platform_canvassing_appointment_text_homeowner 1
R scope_template roofing_sales_appointment 2
R scope_template same_day_service_production 2
R scope_template same_day_service_sales 2
R visit_workflow production 1
R visit_workflow sales 5
```

New entries (`comms_view/*`, `communications.header.end`, `comms.conversation.header.end`, `comms.lists.toolbar`, `portal.chat.manager`) are read by nothing in the old code and can stay.
The last seven put back default texts we wrote for businesses, which GP-747 removed on purpose: skip them unless you want those back.
