import assert from "node:assert/strict";
import test from "node:test";

import { plainRecordIds, takesNamedRecords } from "../platform/publication/record-ids.js";

test("a money record given back as the list names it is taken by its own id", () => {
  assert.deepEqual(plainRecordIds({ invoice_ids: ["invoice:inv_1", "inv_2"], payment_id: "payment:pay_1", allocations: [{ obligation_id: "scheduled:ob_1", amount_cents: 5 }], reason: "invoice: twice", expense_target_key: "scope_resource_list:a" }),
    { invoice_ids: ["inv_1", "inv_2"], payment_id: "pay_1", allocations: [{ obligation_id: "ob_1", amount_cents: 5 }], reason: "invoice: twice", expense_target_key: "scope_resource_list:a" });
  assert.deepEqual(plainRecordIds({ scope: "resource", id: "bill:b_1", projectId: "p" }), { scope: "resource", id: "b_1", projectId: "p" });
  assert.ok(takesNamedRecords("payments") && !takesNamedRecords("work"));
});
