import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { assignmentPolicyForEventType, filterAssignableSubjects } from "../workforce/assignability.js";

// GP-697: project work goes to a crew or an outside company; the crew's members are not offered one by one.
// The server (workforce/assignability.ts) and the browser (libraries/platform-scheduling) read policies alike.
const publicRoot = path.resolve(import.meta.dirname, "..", "..");
const source = await readFile(path.join(publicRoot, "libraries/platform-scheduling/platform-scheduling.js"), "utf8");
const context: any = { window: { PlatformAPI: {} }, console, Date, Math, Set, Map, setTimeout, clearTimeout };
vm.runInNewContext(source, context);
const Browser = context.window.PlatformScheduling;

const subjects = [
  { subject_type: "resource_group", id: "crew_1", group_kind_id: "crew" },
  { subject_type: "organization_connection", id: "sub_1" },
  { subject_type: "organization_user", id: "foreman", role_ids: ["crew_foreman", "crew_member"] },
  { subject_type: "organization_user", id: "installer", role_ids: ["crew_member"] },
  { subject_type: "organization_user", id: "supervisor", role_ids: ["supervisor"] },
  { subject_type: "organization_user", id: "tech", role_ids: ["repairman"] },
  { subject_type: "organization_user", id: "office", role_ids: ["csr"] }
];
const offered = (policy: unknown, filter: (subjects: any[], policy: any) => any[]) =>
  filter(subjects, policy).map((subject: any) => subject.id).sort();
const readers = [
  ["server", assignmentPolicyForEventType, filterAssignableSubjects],
  ["browser", (type: unknown, id: string) => Browser.assignmentPolicyForEventType(type, id), (list: any[], policy: any) => Browser.filterAssignableSubjects(list, policy)]
] as const;

for (const [name, policyFor, filter] of readers) {
  test(`${name}: the default for project work offers crews, outside companies and people who work alone`, () => {
    const policy = policyFor({}, "project_work");
    assert.deepEqual(offered(policy, filter as any), ["crew_1", "sub_1", "tech"]);
  });

  test(`${name}: a stored copy of the old default is read as today's default`, () => {
    const stored = {
      assignment_policy: {
        schema_version: 1, mode: "any", allow_unassigned: true,
        rules: [
          { id: "people", subject_types: ["organization_user"], subject_ids: [], role_ids: ["crew_foreman", "crew_member", "repairman", "supervisor"], assignment_tag_ids: [], tag_match: "all" },
          { id: "groups", subject_types: ["resource_group"], subject_ids: [], group_kind_ids: ["crew"], assignment_tag_ids: [], tag_match: "all" },
          { id: "connections", subject_types: ["organization_connection"] }
        ]
      }
    };
    assert.deepEqual(offered(policyFor(stored, "project_work"), filter as any), ["crew_1", "sub_1", "tech"]);
  });

  test(`${name}: an organization that chose to offer crew members still gets them`, () => {
    const chosen = { assignment_policy: { rules: [
      { subject_types: ["resource_group"], group_kind_ids: ["crew"] },
      { subject_types: ["organization_user"], role_ids: ["crew_member", "repairman"] }
    ] } };
    assert.deepEqual(offered(policyFor(chosen, "project_work"), filter as any), ["crew_1", "foreman", "installer", "tech"]);
    const named = { assignment_policy: { rules: [
      { subject_types: ["organization_user"], subject_ids: ["installer"], role_ids: ["crew_foreman", "crew_member", "repairman", "supervisor"] }
    ] } };
    assert.deepEqual(offered(policyFor(named, "project_work"), filter as any), ["installer"]);
  });
}
