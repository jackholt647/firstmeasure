import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// Text and email blasts (docs/architecture/blasts.md): who a selection reaches and who is left out and why, merge fields,
// the agent's draft check and fill tool (which sends nothing), the person's own conversation, and the flow's data.
const dir = await mkdtemp(path.join(os.tmpdir(), "blast-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_blast";
const person = (userId: string, permissions: Record<string, boolean> = { "*": true }) => ({ orgId: ORG, userId, role: permissions["*"] ? "owner" : "member", permissions, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: {}, actions: [], changeLog: [], renders: [], trace: [] });
const ENTRY = JSON.parse(await readFile(new URL("./fixtures/blast-flow.json", import.meta.url), "utf8"));
const candidate = (contact: string, address: string, extra: Record<string, unknown> = {}) => ({ project_id: `p_${contact}`, contact_id: contact, name: contact, first_name: contact, last_name: "", company_name: "", address, ...extra });

test("recipient exclusions: no address, opted out, no consent, unsubscribed, unresolved and duplicates, each once", async () => {
  const { classifyBlastRecipients } = await import("../comms/blast.js");
  const sms = classifyBlastRecipients("sms", [
    candidate("ann", "+15135550101"),
    candidate("bob", ""),                                          // no phone
    candidate("cy", "+15135550103", { blocked: "opted_out" }),      // said STOP
    candidate("di", "+15135550104", { blocked: "no_consent" }),     // never agreed
    candidate("ed", "+15135550101"),                               // same number as Ann
    { ...candidate("ann", "+15135550109"), project_id: "p_other" }, // Ann again on another project
    candidate("", "", { blocked: "no_contact", contact_id: "" }),
    candidate("fay", "+15135550106", { blocked: "unavailable" }),
    candidate("gus", "+15135550107")
  ]);
  assert.deepEqual(sms.map((row) => row.excluded), ["", "no_phone", "opted_out", "no_consent", "duplicate", "duplicate", "no_contact", "unavailable", ""]);
  assert.equal(new Set(sms.map((row) => row.key)).size, sms.length, "every row has its own key, so the widget can untick it");
  // A left-out address never blocks a later person who has it: Cy opted out, so a second Cy-number row is still out by its own reason.
  const email = classifyBlastRecipients("email", [candidate("ann", "ann@example.com"), candidate("bob", "ANN@example.com"), candidate("cy", "", {}), candidate("di", "di@example.com", { blocked: "unsubscribed" })]);
  assert.deepEqual(email.map((row) => row.excluded), ["", "duplicate", "no_email", "unsubscribed"]);
});

test("merge fields: only the four the writers fill, rendered for a real recipient; anything else is refused", async () => {
  const { renderMerge, unknownMergeFields, MERGE_FIELDS, smsCount } = await import("../comms/blast.js");
  assert.deepEqual([...MERGE_FIELDS].sort(), ["company_name", "first_name", "last_name", "name"]);
  const recipient = { first_name: "Ann", last_name: "Lee", name: "Ann Lee", company_name: "Lee Roofing" };
  assert.equal(renderMerge("Hi {{first_name}} {{ last_name }} at {{company_name}}", recipient), "Hi Ann Lee at Lee Roofing");
  assert.equal(renderMerge("Hi {{contact.first_name}}", recipient), "Hi {{contact.first_name}}", "an unknown field is left as typed");
  assert.deepEqual(unknownMergeFields("Hi {{first_name}} {{contact.name}}", "{{phone}} {{phone}}"), ["contact.name", "phone"]);
  // The renderer the writers use agrees on every field.
  const { renderBroadcast } = await import("../comms/phone/broadcast.js");
  assert.equal(renderBroadcast("{{name}}, {{first_name}}", recipient), renderMerge("{{name}}, {{first_name}}", recipient));
  assert.deepEqual(smsCount("x".repeat(160)), { characters: 160, segments: 1 });
  assert.deepEqual(smsCount("x".repeat(161)), { characters: 161, segments: 2 });
  assert.equal(smsCount("Storm season 🌩️").segments, 1);
  assert.equal(smsCount("🌩️".repeat(40)).segments, 2, "emoji switch to 70/67 a part");
});

test("a draft is checked for its channel: subject for email, length for texts, merge fields; no dashes", async () => {
  const { normalizeBlastDraft } = await import("../comms/blast.js");
  const ok = normalizeBlastDraft("sms", { body: "Hi {{first_name}} — storm crews are out this week." });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.draft.body, "Hi {{first_name}}, storm crews are out this week.");
  assert.equal(ok.draft.subject, "", "a text has no subject");
  assert.ok(normalizeBlastDraft("sms", { body: "x".repeat(1601) }).errors.some((e) => /at most 1600/.test(e)));
  assert.ok(normalizeBlastDraft("email", { body: "Hello" }).errors.some((e) => /needs a subject/.test(e)));
  assert.ok(normalizeBlastDraft("email", { subject: "Hi {{contact.first_name}}", body: "Hello" }).errors.some((e) => /Not: \{\{contact\.first_name\}\}/.test(e)));
  assert.deepEqual(normalizeBlastDraft("email", { subject: "Storm check", body: "Hi {{first_name}},\n\nWe are nearby." }).errors, []);
});

test("the flow: an agentic flow about one blast, its form a host widget", async () => {
  await import("../src/app.js").catch(() => null);
  const { flowDefinitionSchema } = await import("../flows/contracts.js");
  const parsed = flowDefinitionSchema.safeParse(ENTRY.definition);
  assert.ok(parsed.success, JSON.stringify((parsed as any).error?.issues));
  const agent = (parsed as any).data.agent;
  assert.equal(agent.subject, "blast");
  assert.equal(agent.open, "blast");
  assert.equal(agent.widgets.find((entry: any) => entry.id === "blast").source, "host");
  assert.doesNotMatch(JSON.stringify(ENTRY), /[–—]/, "flow copy has no dashes");
});

test("the conversation is the person's own, for those who may send messages", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Blast" });
  const owner = person("owner");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: "blast", definition: ENTRY.definition, publish: true });
  const agentic = await import("../flows/agentic.js");
  const { thread, flow } = await agentic.ensureAgenticFlowConversation(owner, "blast", { blast_key: "sms.abc123" });
  assert.equal(thread.subject_id, "agentic-flow:blast:owner.sms.abc123");
  assert.equal(flow.agent.subject, "blast");
  const other = await agentic.ensureAgenticFlowConversation(person("someone"), "blast", { blast_key: "sms.abc123" });
  assert.notEqual(other.thread.id, thread.id, "never shared");
  await assert.rejects(() => agentic.ensureAgenticFlowConversation(owner, "blast", { blast_key: "bad key!" }), /not valid/);
  const prompt = await agentic.agenticFlowConversationContext(owner, String(thread.subject_id));
  assert.match(prompt, /blast_fill/);
  assert.match(prompt, /this person's own, about this one blast/);
  assert.doesNotMatch(prompt, /shared by everyone in the company/);
  await assert.rejects(() => agentic.agenticFlowConversationContext(person("someone"), String(thread.subject_id)), /someone else's/);
  // A salesperson who may send (not change settings) may use it; someone who may only see projects may not.
  await agentic.agenticFlowConversationContext(person("owner", { send_comms: true }), String(thread.subject_id));
  await assert.rejects(() => agentic.agenticFlowConversationContext(person("owner", { view_projects: true }), String(thread.subject_id)), /send messages/);
  const start = agentic.agenticFlowTools.find((tool) => tool.name === "agentic_flow_start")!;
  const refused: any = await start.execute(run(owner, "main"), { flow: "blast" });
  assert.match(JSON.stringify(refused), /opens from the people it goes to/);
});

test("blast_fill hands the form a checked message for the blast's channel and sends nothing", async () => {
  await import("../src/app.js").catch(() => null);
  const { blastTools, blastDraftRenderOf } = await import("../comms/blast.js");
  const fill = blastTools.find((tool) => tool.name === "blast_fill")!;
  assert.match(fill.permission!, /send_comms/);
  const owner = person("owner");
  assert.match(String(fill.gate!(run(owner, "main"))), /only for a text or email blast/);
  const sms = run(owner, "agentic-flow:blast:owner.sms.k1");
  const answer: any = await fill.execute(sms, { body: "Hi {{first_name}}, our crews are in your area after the storm.", note: "Kept it to one segment." });
  assert.equal(answer.ok, true);
  assert.equal(answer.channel, "sms");
  assert.equal(answer.segments, 1);
  const render: any = blastDraftRenderOf(sms.renders);
  assert.equal(render.draft.body, "Hi {{first_name}}, our crews are in your area after the storm.");
  assert.equal(render.channel, "sms");
  assert.ok(sms.renders.some((r: any) => r.type === "agentic_widget" && r.widget === "blast" && r.inline));
  assert.equal(sms.changeLog.length, 0, "nothing is saved or sent");
  // The email blast's channel comes from its key, so a subject is required.
  const email = run(owner, "agentic-flow:blast:owner.email.k2");
  const refused: any = await fill.execute(email, { body: "Hello" });
  assert.ok(refused.error || refused.ok === false, JSON.stringify(refused));
  assert.equal(email.renders.length, 0);
  const filled: any = await fill.execute(email, { subject: "After the storm", body: "Hi {{first_name}},\n\nWe can check your roof this week." });
  assert.equal(filled.channel, "email");
  assert.equal((blastDraftRenderOf(email.renders) as any).draft.subject, "After the storm");
});
