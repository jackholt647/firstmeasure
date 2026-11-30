import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores, enableExpandedPlatformFixture } from "./helpers/platform-fixture.js";

// GP-393: delivering a proposal from the agentic proposal flow (documents/proposal-delivery.ts): the payment schedule,
// payments, e-signature and portal link asked once each before the send screen, and the reusable sub-workflows
// (flows/agentic.ts "Sub-workflows") the tools hand the agent: payments and notifications.
const dir = await mkdtemp(path.join(os.tmpdir(), "proposal-delivery-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_proposal_delivery";
const person = (userId: string, permissions: Record<string, boolean> = { "*": true }) => ({ orgId: ORG, userId, role: permissions["*"] ? "owner" : "member", permissions, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true, "platform.documents": true } }, applicationAccess: { management: { enabled: true, permissions } } }) as any;
const run = (ctx: any, subject: string): any => ({ agentId: "assistant", orgId: ORG, branchId: "default", userId: ctx.userId, ctx, subjectId: subject, input: {}, scratch: { threadSubjectId: subject }, settings: { allow_actions: true }, actions: [], changeLog: [], renders: [], trace: [] });
const ENTRY = new URL("./fixtures/proposal-generate-flow.json", import.meta.url);
/** The message a reply was tapped under: its renders (reply_options with the marks it carries). */
const under = (renders: any[]) => ({ role: "assistant", data: { renders } });
const replies = (renders: any[]) => renders.filter((render) => render.type === "reply_options").at(-1)?.suggested_replies || [];

let agentic: typeof import("../flows/agentic.js");
let storage: typeof import("../documents/storage.js");
const owner = person("owner");
async function proposal(id: string) {
  await storage.saveDocumentInstance(ORG, id, { id, organization_id: ORG, branch_id: "default", document_type: "proposal", title: "Proposal", status: "draft", revision: 1,
    params: { measurements: { roofSquares: 20, wastePercent: 10 }, scope_items: [] } }, { createOnly: true });
  return `agentic-flow:proposal_generate:${id}`;
}

test("setup", async () => {
  await import("../assistant/capabilities.js");
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Proposal delivery" });
  // People with an account, as notification preferences are saved for (background context).
  for (const id of ["owner", "someone"]) {
    const identity = await platform.createIdentity({ email: `${id}@proposal-delivery.test`, name: id });
    await platform.addIdentityMembership(String(identity.id), ORG, id, "owner");
    await platform.upsertDocument(ORG, "users", { id, data: { identity_id: identity.id, name: id, status: "active", role: "owner", org_permissions: { level: "owner", items: {} } } });
  }
  await (await import("../pricebook/storage.js")).getOrganizationPricebook(ORG);
  const { saveFlow } = await import("../flows/service.js");
  const entry = JSON.parse(await readFile(ENTRY, "utf8"));
  // The payments form as a widget of the flow (the config library entry names it).
  entry.definition.agent.widgets.push({ id: "payments_setup", label: "Payments", icon: "fa-credit-card", source: "host", description: "The payments form." });
  await saveFlow(owner, { id: "proposal_generate", definition: entry.definition, publish: true });
  agentic = await import("../flows/agentic.js");
  storage = await import("../documents/storage.js");
  await import("../documents/proposal-assistant.js");
});

test("payment schedules: the usual ones, checked, in words", async () => {
  const delivery = await import("../documents/proposal-delivery.js");
  assert.equal(delivery.scheduleWords(delivery.scheduleRows(delivery.SCHEDULE_REPLIES["40/30/30"]!)), "40% at signing, 30% (when work starts), 30% when it's done");
  assert.equal(delivery.scheduleWords(delivery.scheduleRows([{ amount: 2000, when: "signing" }, { percent: 100, when: "completion" }])), "$2,000 at signing, 100% when it's done");
  assert.throws(() => delivery.scheduleRows([{ percent: 30 }, { percent: 30 }]), /add up to 60%, not 100%/);
  assert.throws(() => delivery.scheduleRows([{ percent: 80 }, { percent: 40 }]), /more than the whole total/);
  assert.throws(() => delivery.scheduleRows([]), /at least one payment/);
});

test("sending the first proposal: schedule, e-signature with the notification check, portal link, then the send screen", async () => {
  const subject = await proposal("doc_send_1");
  const sending = run(owner, subject);
  const first = await agentic.agenticFlowPresetReply(sending, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(first!.content, /^Before I send it, one question\.\n\nWhat's your usual payment schedule\?/);
  assert.deepEqual(replies(sending.renders), ["50/50", "40/30/30", "30% down, rest when done", "Paid in full when done"]);

  // 40/30/30: on this proposal and the company's default; on to the e-signature (payments are not on here: nothing to ask).
  const scheduled = run(owner, subject);
  const second = await agentic.agenticFlowPresetReply(scheduled, "40/30/30", under(sending.renders));
  assert.match(second!.content, /^Great, I updated that on the proposal, and I'll use it for your proposals from now on\./);
  assert.match(second!.content, /sign it right from the link, which works as an e-signature\. Do you want to leave that on/);
  const doc = await storage.readDocumentInstance(ORG, "doc_send_1");
  assert.deepEqual((doc.params as any).payment_schedule.map((row: any) => [row.percent, row.due_rule]), [[40, "on_signature"], [30, "manual"], [30, "project_completion"]]);
  const { readProposalDelivery } = await import("../documents/proposal-delivery.js");
  assert.equal((await readProposalDelivery(ORG)).payment_schedule?.length, 3);

  // Yes: their notifications for a signed document are off, so the notifications sub-workflow asks to turn them on.
  await enableExpandedPlatformFixture(ORG, { "apps.notifications": true });
  const esign = run(owner, subject);
  const third = await agentic.agenticFlowPresetReply(esign, "Yes, leave it on", under(scheduled.renders));
  assert.match(third!.content, /^Great\. You'll just need to turn on your notifications so I can let you know when the signature comes through\.$/);
  assert.deepEqual(replies(esign.renders), ["Turn them on", "Not now"]);
  const turnOn = run(owner, subject);
  const fourth = await agentic.agenticFlowPresetReply(turnOn, "Turn them on", under(esign.renders));
  assert.match(fourth!.content, /^Done: your notifications are on, so I'll let you know\./);
  // ...and the flow goes on by itself: the first send asks how to send it.
  assert.match(fourth!.content, /how I like to send it is a link to your customer portal/);
  const { notificationReach } = await import("../platform/notifications/reach.js");
  assert.equal((await notificationReach(ORG, "owner", "default", { event: "document.signed" })).on, true);

  const mode = run(owner, subject);
  const fifth = await agentic.agenticFlowPresetReply(mode, "Send the portal link", under(turnOn.renders));
  assert.match(fifth!.content, /^Great, the portal link it is\.\n\nHere's the send screen/);
  assert.ok(mode.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "send"));
  const { readDocumentDeliveryDefaults } = await import("../documents/settings.js");
  assert.deepEqual(await readDocumentDeliveryDefaults(ORG), { send_include_pdf: false, send_include_portal: true, completion_message: "{{company}} will reach out with next steps." });

  // The next proposal: everything is known, so sending goes straight to the send screen, with the usual schedule on it.
  const next = await proposal("doc_send_2");
  const generated = await agentic.agenticFlowPresetReply(run(owner, next), "Shingles", under([{ type: "reply_options", suggested_replies: ["Shingles"] }]));
  assert.ok(generated);
  assert.equal(((await storage.readDocumentInstance(ORG, "doc_send_2")).params as any).payment_schedule.length, 3);
  const straight = run(owner, next);
  const send = await agentic.agenticFlowPresetReply(straight, "Send it as it is", under([{ type: "reply_options", suggested_replies: ["Send it as it is"] }]));
  assert.match(send!.content, /^Here's the send screen/);
});

test("payments before sending: not started, started, waiting; skip goes on, set up opens the form, a reminder tomorrow", async () => {
  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  const { upsertMerchantConfig } = await import("../payments/merchant_config.js");
  const { paymentsSetupState } = await import("../payments/setup.js");
  assert.equal((await paymentsSetupState(ORG)).state, "unavailable");
  await enableExpandedPlatformFixture(ORG, { "platform.money": true, "money.take_payment": true, "money.merchant_processing": false });
  await saveCapabilityValues(ORG, { "platform.money": true, "money.take_payment": true, "money.merchant_processing": false });
  assert.equal((await paymentsSetupState(ORG)).state, "not_started");

  const subject = await proposal("doc_pay_1");
  const sending = run(owner, subject);
  const asked = await agentic.agenticFlowPresetReply(sending, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.equal(asked!.content, "Now, we can make it so the customer can pay this proposal directly when I send it to them, but we'll need to set up payments.");
  assert.deepEqual(replies(sending.renders), ["Set up payments", "Skip for now", "Remind me tomorrow"]);
  // Skipped: "Great." and on to the send screen (the e-signature and the send mode were asked already).
  const skipped = run(owner, subject);
  const skip = await agentic.agenticFlowPresetReply(skipped, "Skip for now", under(sending.renders));
  assert.match(skip!.content, /^Great\.\n\nHere's the send screen/);
  // Asked once per proposal: sending it again does not ask again.
  const again = await agentic.agenticFlowPresetReply(run(owner, subject), "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(again!.content, /^Here's the send screen/);

  // Set up: online processing turned on as the person, the payments form opened full width with its own replies.
  const subject2 = await proposal("doc_pay_2");
  const asking = run(owner, subject2);
  await agentic.agenticFlowPresetReply(asking, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  const setting = run(owner, subject2);
  const form = await agentic.agenticFlowPresetReply(setting, "Set up payments", under(asking.renders));
  assert.match(form!.content, /^Great, let me load up the payments form\. This is the setup for payments through our partner/);
  assert.ok(setting.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "payments_setup" && render.open));
  assert.deepEqual(replies(setting.renders), ["I'm done", "Skip for now"]);
  const { isCapabilityEnabled } = await import("../platform/capabilities.js");
  assert.equal(await isCapabilityEnabled(ORG, "money.merchant_processing"), true);
  // Not submitted yet: "I'm done" says so and stays.
  const earlyTurn = run(owner, subject2);
  const early = await agentic.agenticFlowPresetReply(earlyTurn, "I'm done", under(setting.renders));
  assert.match(early!.content, /doesn't look submitted yet/);
  // ...with its replies again, so the form can still be finished or skipped with a tap (GP-396).
  assert.deepEqual(replies(earlyTurn.renders), ["I'm done", "Skip for now"]);
  // Submitted (the form's own message): waiting for approval, so it goes without the payment link, and on to sending.
  await upsertMerchantConfig(ORG, { provider: "mock", forward: { application_id: "app_1", boarding_status: "UNDER_REVIEW" } });
  assert.equal((await paymentsSetupState(ORG)).state, "waiting");
  const submitted = run(owner, subject2);
  const done = await agentic.agenticFlowPresetReply(submitted, "I submitted the payments application", under(setting.renders));
  assert.match(done!.content, /^Thanks, it's submitted\. Our partner reviews it/);
  assert.match(done!.content, /Here's the send screen/);
  assert.ok(submitted.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "payments_setup" && render.close));
  // "I'm done" tapped once it is submitted (waiting for approval) is still the sub-workflow's to answer (GP-396), not the model's.
  const tappedDone = await agentic.agenticFlowPresetReply(run(owner, await proposal("doc_pay_2b")), "I'm done", under(setting.renders));
  assert.match(tappedDone!.content, /^Thanks, it's submitted\. Our partner reviews it/);

  // Started and not finished: the other words; waiting says its line and asks nothing.
  await upsertMerchantConfig(ORG, { forward: { boarding_status: "DRAFT" } });
  assert.equal((await paymentsSetupState(ORG)).state, "started");
  const subject3 = await proposal("doc_pay_3");
  const started = run(owner, subject3);
  const finish = await agentic.agenticFlowPresetReply(started, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(finish!.content, /^I see you already started setting up payments, but it's not finished\./);
  assert.deepEqual(replies(started.renders), ["Finish setting up payments", "Skip for now", "Remind me tomorrow"]);
  // A reminder tomorrow morning: a one-time personal agent; on to sending without the payment link.
  const reminding = run(owner, subject3);
  const remind = await agentic.agenticFlowPresetReply(reminding, "Remind me tomorrow", under(started.renders));
  assert.match(remind!.content, /^Okay, I'll remind you tomorrow morning to set up payments\./);
  assert.match(remind!.content, /Here's the send screen/);
  const { listAssistantAgents } = await import("../assistant/agent/agents.js") as any;
  if (listAssistantAgents) assert.ok((await listAssistantAgents(ORG, "owner")).some((agent: any) => /Payments/.test(agent.title)));

  await upsertMerchantConfig(ORG, { forward: { boarding_status: "UNDER_REVIEW" } });
  const subject4 = await proposal("doc_pay_4");
  const waiting = await agentic.agenticFlowPresetReply(run(owner, subject4), "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(waiting!.content, /^It looks like your payments account hasn't been fully approved yet, so I'll send this one without the payment link for now\.\n\nHere's the send screen/);

  // Waiting for approval is said once per proposal (GP-396), not again before the e-signature, the send mode and the send screen.
  const platform = await import("../platform/storage.js");
  const kept = (await import("../documents/proposal-delivery.js")).readProposalDelivery;
  await platform.saveBranchModule(ORG, "default", "proposal_delivery", { data: { ...(await kept(ORG)), asked: { schedule: "2026-11-30" } } as any }, { replace: true });
  const subject6 = await proposal("doc_pay_6");
  const noted = run(owner, subject6);
  const once = await agentic.agenticFlowPresetReply(noted, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(once!.content, /^It looks like your payments account hasn't been fully approved yet[^]*Do you want to leave that on/);
  const signedOn = run(owner, subject6);
  const twice = await agentic.agenticFlowPresetReply(signedOn, "Yes, leave it on", under(noted.renders));
  assert.match(twice!.content, /^Great, your notifications are on[^]*Last thing: we can send it as a PDF/);
  assert.doesNotMatch(twice!.content, /fully approved/);
  const sent = await agentic.agenticFlowPresetReply(run(owner, subject6), "Send it as a PDF", under(signedOn.renders));
  assert.match(sent!.content, /^Got it: the PDF goes attached[^]*Here's the send screen/);
  assert.doesNotMatch(sent!.content, /fully approved/);

  // Someone who may not set up payments is not asked.
  const seller = person("seller", { view_projects: true, view_documents: true });
  await upsertMerchantConfig(ORG, { forward: { boarding_status: "DRAFT" } });
  const subject5 = await proposal("doc_pay_5");
  const theirs = await agentic.agenticFlowPresetReply(run(seller, subject5), "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  assert.match(theirs!.content, /^Here's the send screen/);
});

test("sub-workflows in tool answers: the agent sees the default flow, runs it as written or in its own words", async () => {
  const checks = await import("../assistant/agent/notification-checks.js");
  const someone = person("someone");
  const subject = await proposal("doc_sub_1");
  const turn = run(someone, subject);
  const checked = await checks.notificationCheck(turn, { event: "document.signed" }, "the signature comes through") as any;
  assert.equal(checked.notifications.on, false);
  const [needs] = checked.needs;
  assert.equal(needs.subflow, "notifications");
  assert.equal(needs.default_opening, "You'll just need to turn on your notifications so I can let you know when the signature comes through.");
  assert.deepEqual(needs.suggested_replies, ["Turn them on", "Not now"]);
  assert.ok(needs.steps.length >= 3 && /agentic_subflow_start/.test(needs.how));
  // Run as the agent words it: its own opening, the sub-workflow's replies, and a tap is the sub-workflow's to answer.
  const start = checks.notificationCheckTools.find((tool) => tool.name === "agentic_subflow_start")!;
  const started = await start.execute(turn, { subflow: "notifications", input: needs.input, opening: "One thing first: your notifications are off." }, "s1") as any;
  assert.equal(started.say, "One thing first: your notifications are off.");
  const render = turn.renders.find((entry: any) => entry.type === "reply_options");
  assert.equal(render.subflow.id, "notifications");
  const tapped = await agentic.agenticFlowPresetReply(run(someone, subject), "Not now", under(turn.renders));
  assert.match(tapped!.content, /^Okay\. You can turn them on any time in Settings, Notifications\./);
  // Nothing needed: the tool says so.
  const on = checks.notificationCheckTools.find((tool) => tool.name === "notifications_turn_on")!;
  assert.equal((await on.execute(run(someone, subject), { event: "document.signed" }, "t1") as any).on, true);
  assert.equal((await start.execute(run(someone, subject), { subflow: "notifications", input: needs.input }, "s2") as any).not_needed, true);
});

test("the agent's own words: a schedule it writes, and the next step from the delivery tool", async () => {
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  const tool = (name: string) => proposalBuilderTools.find((entry) => entry.name === name)!;
  const subject = await proposal("doc_words_1");
  const wrong = await tool("proposal_builder_payment_schedule").execute(run(owner, subject), { payments: [{ percent: 25, when: "signing" }, { percent: 50, when: "completion" }] }, "p1") as any;
  assert.match(String(wrong.error || JSON.stringify(wrong)), /add up to 75%, not 100%/);
  const only = await tool("proposal_builder_payment_schedule").execute(run(owner, subject), { payments: [{ percent: 25, when: "signing" }, { percent: 75, when: "completion" }], only_this_proposal: true }, "p2") as any;
  assert.equal(only.schedule, "25% at signing, 75% when it's done");
  assert.equal(only.kept_as_default, false);
  const { readProposalDelivery } = await import("../documents/proposal-delivery.js");
  assert.equal((await readProposalDelivery(ORG)).payment_schedule?.[0]?.percent, 40);
  // A generated proposal keeps its own schedule.
  const state = await tool("proposal_builder_delivery").execute(run(owner, subject), {}, "d1") as any;
  assert.equal(state.schedule.on_proposal, "25% at signing, 75% when it's done");
  const nextTurn = run(owner, subject);
  const next = await tool("proposal_builder_delivery").execute(nextTurn, { next: true }, "d2") as any;
  assert.match(next.say, /Here's the send screen|I see you already started/);
});

test("off-script answers (GP-396): a schedule before sending, the e-signature in words, PDF, and the question again after a side question", async () => {
  const { proposalBuilderTools } = await import("../documents/proposal-assistant.js");
  const { isSending, readProposalDelivery } = await import("../documents/proposal-delivery.js");
  const tool = (name: string) => proposalBuilderTools.find((entry) => entry.name === name)!;
  // A schedule typed at the first preview: saved, then back to the preview's question; nothing about sending yet.
  const subject = await proposal("doc_off_1");
  const typed = run(owner, subject);
  const schedule = await tool("proposal_builder_payment_schedule").execute(typed, { payments: [{ percent: 25, when: "signing" }, { percent: 25, when: "start" }, { percent: 50, when: "completion" }] }, "o1") as any;
  assert.equal(schedule.next_step, "Anything else you'd like to change, or does the rest look good?");
  assert.match(schedule.note, /Do not call proposal_builder_delivery until they ask to send it/);
  assert.deepEqual(replies(typed.renders).slice(0, 3), ["Looks good, send it to the customer", "Present it to the customer", "Download it"]);
  assert.equal(await isSending(ORG, "doc_off_1"), false);

  // Sending: payments were started here, so they are asked; a side question, then the same question again with its replies.
  const asked = run(owner, subject);
  const next = await tool("proposal_builder_delivery").execute(asked, { next: true }, "o2") as any;
  assert.match(next.say, /^I see you already started setting up payments/);
  const again = run(owner, subject);
  const repeated = await tool("proposal_builder_delivery").execute(again, { again: true }, "o3") as any;
  assert.match(repeated.say, /^I see you already started setting up payments/);
  assert.deepEqual(replies(again.renders), replies(asked.renders));
  assert.equal(again.renders.find((render: any) => render.type === "reply_options").subflow.id, "payments");
  // "Let's finish setting up payments" in words: the flow's payments form opens with its replies (not another setup).
  await import("../assistant/agent/definition.js");
  const { requireAgentDefinition } = await import("../agents/registry.js");
  const opening = run(owner, subject);
  const tools = requireAgentDefinition("assistant").tools;
  const opener = (typeof tools === "function" ? tools(opening) : tools).find((entry) => entry.name === "open_payment_setup")!;
  const opened = await opener.execute(opening, {}, "o2b") as any;
  assert.match(opened.say, /^Great, let me load up the payments form/);
  assert.ok(opening.renders.some((render: any) => render.type === "agentic_widget" && render.widget === "payments_setup" && render.open));
  assert.deepEqual(replies(opening.renders), ["I'm done", "Skip for now"]);

  // "Keep the signature" in their own words: the same notification check as the tap (theirs are off here).
  const platform = await import("../platform/storage.js");
  const identity = await platform.createIdentity({ email: "signer@proposal-delivery.test", name: "signer" });
  await platform.addIdentityMembership(String(identity.id), ORG, "signer", "owner");
  await platform.upsertDocument(ORG, "users", { id: "signer", data: { identity_id: identity.id, name: "signer", status: "active", role: "owner", org_permissions: { level: "owner", items: {} } } });
  const signer = person("signer");
  const keep = run(signer, subject);
  const on = await tool("proposal_builder_delivery").execute(keep, { e_signature: "on" }, "o4") as any;
  assert.match(on.say, /^Great\. You'll just need to turn on your notifications so I can let you know when the signature comes through\.$/);
  assert.deepEqual(replies(keep.renders), ["Turn them on", "Not now"]);
  const off = await tool("proposal_builder_delivery").execute(run(signer, subject), { e_signature: "off" }, "o5") as any;
  assert.match(off.say, /^Okay\. Proposals always go out ready to sign/);
  assert.ok((await readProposalDelivery(ORG)).asked?.esign);

  // "PDF only": saved as the PDF with the link, and the answer says so.
  const pdf = await tool("proposal_builder_delivery").execute(run(owner, subject), { send_mode: "pdf", next: true }, "o6") as any;
  assert.match(pdf.sends, /the link always goes/);
});

test("opened again in the middle of sending (GP-396): the open delivery question is asked again with its replies, though the proposal has lines", async () => {
  const subject = await proposal("doc_reopen_send");
  await storage.saveDocumentInstance(ORG, "doc_reopen_send", { ...(await storage.readDocumentInstance(ORG, "doc_reopen_send")), params: { scope_items: [{ id: "line_1", name: "Shingles", quantity: 20, unit: "sq", unit_price: 300 }] } });
  const reopen = () => agentic.ensureAgenticFlowConversation(owner, "proposal_generate", { document_id: "doc_reopen_send", reopen: true });
  const id = String((await reopen()).thread.id);
  const agents = await import("../agents/storage.js");
  const messages = async () => (await agents.listAgentMessages("assistant", ORG, id)) as any[];
  // The payments question (a sub-workflow), as "Send it" asks it.
  const asking = run(owner, subject);
  const asked = await agentic.agenticFlowPresetReply(asking, "Send it", under([{ type: "reply_options", suggested_replies: ["Send it"] }]));
  await agents.appendAgentMessage("assistant", ORG, id, { role: "user", content: "Send it" });
  await agents.appendAgentMessage("assistant", ORG, id, { role: "assistant", content: asked!.content, data: { renders: asking.renders } });
  await reopen();
  let last = (await messages()).at(-1);
  assert.equal(last.content, asked!.content);
  assert.deepEqual(replies(last.data.renders), replies(asking.renders));
  // The send screen is the end: opened again after it, how it can help.
  await agents.appendAgentMessage("assistant", ORG, id, { role: "user", content: "Skip for now" });
  await agents.appendAgentMessage("assistant", ORG, id, { role: "assistant", content: "Here's the send screen", data: { renders: [{ type: "agentic_widget", widget: "send", open: true }, { type: "reply_options", suggested_replies: ["Present it instead", "Download it"] }] } });
  await reopen();
  last = (await messages()).at(-1);
  assert.equal(last.content, "How can I help you edit this?");
});
