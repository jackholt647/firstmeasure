// Suggested replies everywhere (GP-553): every conversation with a person gets the shared suggest_replies tool and its
// rule from the runtime, whatever tools the agent has, and the tool draws the one `reply_options` render (GP-310).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

const dir = await mkdtemp(path.join(os.tmpdir(), "suggested-replies-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1", OPENAI_API_KEY: "test-openai-key", V1_LOG_LEVEL: "error" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_suggested_replies";
const person = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default" };

/** One model reply, recording what the runtime sent. */
function mockModel() {
  const original = globalThis.fetch;
  const calls: any[] = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    calls.push(JSON.parse(String(init?.body || "{}")));
    return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: "Which do you mean?" }] }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("every conversation turn offers suggest_replies and its rule, even with no platform tools and a narrow allowTool", async () => {
  const runtime = await import("../agents/runtime.js"), storage = await import("../agents/storage.js");
  const { registerAgent } = await import("../agents/registry.js");
  registerAgent({
    id: "replies_test", title: "Replies test", description: "", platformTools: false, loop: { reportResult: false, maxRounds: 2 },
    model: () => ({ model: "test-model", effort: "low", timeoutMs: 5_000 }),
    systemPrompt: () => "You are a test agent.", allowTool: () => false,
    tools: [{ name: "noop", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({}) }],
    settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any
  } as any);
  const turn = async (options: Record<string, unknown> = {}) => {
    const thread: any = await storage.createAgentThread({ agent_id: "replies_test", organization_id: ORG, subject_id: "t", title: "T", created_by_user_id: "owner" });
    const mock = mockModel();
    try {
      await runtime.runAgentTurn("replies_test", { orgId: ORG, threadId: thread.id, message: "Net sales per lead", ctx: person, actorUserId: "owner", ...options } as any);
    } finally { mock.restore(); }
    const request = mock.calls[0];
    return { tools: request.tools.map((tool: any) => tool.name), prompt: String(request.input[0].content) };
  };

  const offered = await turn();
  assert.deepEqual(offered.tools, ["suggest_replies"], "the shared tool passes allowTool and needs no platform tools");
  assert.match(offered.prompt, /## Suggested replies/);
  assert.match(offered.prompt, /call suggest_replies before you finish/);

  // A team channel posts plain text: nothing to tap, so no tool and no rule.
  const channel = await turn({ suggestedReplies: false });
  assert.deepEqual(channel.tools, []);
  assert.doesNotMatch(channel.prompt, /suggest_replies/);
});

test("suggest_replies draws the shared reply_options render, keeping a document's Undo last", async () => {
  const { SUGGEST_REPLIES_TOOL, replyOptions } = await import("../agents/reply-options.js");
  const flows = await import("../flows/agentic.js");
  assert.equal(flows.replyOptions, replyOptions, "agentic flows and the shared tool use one helper");
  const { agentRuntimeTools } = await import("../platform/publication/agent-actions.js");
  assert.ok(agentRuntimeTools.has("suggest_replies"), "a runtime facility, not a business action");

  const run: any = { renders: [], scratch: {} };
  assert.deepEqual(await SUGGEST_REPLIES_TOOL.execute(run, { suggested_replies: ["Contract value sold", " Cash collected ", ""], placeholder: "Or tell me another way..." }), { ok: true, shown_with_your_reply: true });
  assert.deepEqual(run.renders, [{ type: "reply_options", composer_placeholder: "Or tell me another way...", suggested_replies: ["Contract value sold", "Cash collected"] }]);

  // Called again, it replaces the earlier one; an Undo a tool kept under this reply stays last.
  run.scratch.extraReplies = ["Undo"];
  await SUGGEST_REPLIES_TOOL.execute(run, { suggested_replies: ["A", "B", "C", "D"] });
  assert.deepEqual(run.renders, [{ type: "reply_options", suggested_replies: ["A", "B", "C", "Undo"] }]);

  assert.deepEqual(await SUGGEST_REPLIES_TOOL.execute({ renders: [], scratch: {} } as any, { suggested_replies: [] }), { ok: false, errors: ["Give at least one reply."] });

  // GP-590: the same answer twice (any case or spacing) is one chip.
  const twice: any = { renders: [], scratch: {} };
  await SUGGEST_REPLIES_TOOL.execute(twice, { suggested_replies: ["Sales team", "Project owner", " sales TEAM ", "Leave it unassigned"] });
  assert.deepEqual(twice.renders[0].suggested_replies, ["Sales team", "Project owner", "Leave it unassigned"]);
});

test("a turn ends with the reply that came with report_result, and its last round says where things stand instead of failing", async () => {
  const runtime = await import("../agents/runtime.js"), storage = await import("../agents/storage.js");
  const { registerAgent } = await import("../agents/registry.js");
  registerAgent({
    id: "ending_test", title: "Ending test", description: "", platformTools: false, loop: { maxRounds: 4, replyWithReport: true },
    model: () => ({ model: "test-model", effort: "low", timeoutMs: 5_000 }), systemPrompt: () => "You are a test agent.",
    tools: [{ name: "save_rate", description: "", parameters: { type: "object", properties: { step: { type: "number" } } }, execute: async () => ({ saved: true }) }],
    settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any
  } as any);
  const say = (text: string) => ({ type: "message", content: [{ type: "output_text", text }] }), call = (name: string, args: unknown, id: string) => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
  const turn = async (reply: (round: number, body: any) => unknown[], agent = "ending_test") => {
    const thread: any = await storage.createAgentThread({ agent_id: agent, organization_id: ORG, subject_id: "t", title: "T", created_by_user_id: "owner" });
    const original = globalThis.fetch, bodies: any[] = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => { const body = JSON.parse(String(init?.body || "{}")); bodies.push(body); return new Response(JSON.stringify({ output: reply(bodies.length, body) }), { status: 200, headers: { "Content-Type": "application/json" } }); }) as typeof fetch;
    try { return { bodies, result: await runtime.runAgentTurn(agent, { orgId: ORG, threadId: thread.id, message: "Jamie makes 26 an hour", ctx: person, actorUserId: "owner" } as any) as any }; } finally { globalThis.fetch = original; }
  };
  // Reply and report in one step: no further model call.
  const together = await turn(() => [say("Jamie now makes $26 an hour."), call("report_result", { status: "success", summary: "Saved." }, "r1")]);
  assert.equal(together.bodies.length, 1);
  assert.equal(together.result.assistant_message.content, "Jamie now makes $26 an hour.");
  assert.match(together.bodies[0].tools.find((tool: any) => tool.name === "report_result").description, /in the same step/);
  // Report alone still gets its reply from the next round, as before.
  const apart = await turn((round) => round === 1 ? [call("report_result", { status: "success", summary: "Saved." }, "r1")] : [say("Done.")]);
  assert.equal(apart.bodies.length, 2); assert.equal(apart.result.assistant_message.content, "Done.");
  // The reply alone: only its report is asked for, once, and the reply is kept.
  const bare = await turn((round) => round === 1 ? [say("Nobody worked more than 40 hours.")] : [call("report_result", { status: "success", summary: "Checked." }, "r1")]);
  assert.equal(bare.bodies.length, 2); assert.deepEqual(bare.bodies[1].tool_choice, { type: "function", name: "report_result" });
  assert.equal(bare.result.assistant_message.data.status, "success"); assert.equal(bare.result.assistant_message.content, "Nobody worked more than 40 hours.");
  // Still no report: not a success.
  const never = await turn(() => [say("All done.")]);
  assert.equal(never.bodies.length, 2); assert.equal(never.result.status, "failed");
  // Any other agent reports first and replies next: words beside its report are not taken for the reply.
  registerAgent({
    id: "ending_other", title: "Other", description: "", platformTools: false, model: () => ({ model: "test-model", effort: "low", timeoutMs: 5_000 }), systemPrompt: () => "You are a test agent.",
    tools: [{ name: "noop", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({}) }],
    settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any
  } as any);
  const other = await turn((round) => round === 1 ? [say("Wrapping up."), call("report_result", { status: "success", summary: "Saved." }, "r1")] : [say("Jamie makes $26 now.")], "ending_other");
  assert.equal(other.bodies.length, 2); assert.equal(other.result.assistant_message.content, "Jamie makes $26 now.");
  assert.match(other.bodies[0].tools.find((tool: any) => tool.name === "report_result").description, /^REQUIRED final call before answering\./);
  // Where every reply ends with next steps (loop.repliesRequired, GP-770), the report must bring them, in the same step.
  const required = (sent: any) => sent.bodies[0].tools.find((tool: any) => tool.name === "report_result").parameters.required;
  assert.deepEqual(required(together), ["status", "summary"]);
  registerAgent({
    id: "ending_replies", title: "Replies", description: "", platformTools: false, loop: { maxRounds: 4, replyWithReport: true, repliesRequired: () => true }, model: () => ({ model: "test-model", effort: "low", timeoutMs: 5_000 }), systemPrompt: () => "You are a test agent.",
    tools: [{ name: "noop", description: "", parameters: { type: "object", properties: {} }, execute: async () => ({}) }], settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any
  } as any);
  const steps = await turn(() => [say("Carol owes $900."), call("report_result", { status: "success", summary: "Told.", suggested_replies: ["Remind Carol", "Only overdue ones"] }, "r1")], "ending_replies");
  assert.deepEqual(required(steps), ["status", "summary", "suggested_replies"]);
  assert.equal(steps.bodies.length, 1); assert.deepEqual(steps.result.assistant_message.data.suggested_replies, ["Remind Carol", "Only overdue ones"]);
  // Busy to the end: the last round has no tools and answers with what was done.
  const long = await turn((round, body) => body.tool_choice === "none" ? [say("I set Jamie's rate. The refresh is still to do.")] : [call("save_rate", { step: round }, `c${round}`)]);
  assert.equal(long.bodies.length, 4);
  assert.equal(long.result.status, "success"); assert.equal(long.result.assistant_message.data.status, "needs_input");
  assert.equal(long.result.assistant_message.content, "I set Jamie's rate. The refresh is still to do.");
});

test("a note the model wrote to itself is never part of the reply (GP-775)", async () => {
  const { withoutNotation } = await import("../agents/runtime.js");
  assert.equal(withoutNotation("Shall I save it?\n\n[Need tool calls suggest_replies then report_result]"), "Shall I save it?");
  assert.equal(withoutNotation("Done. {tool?}"), "Done.");
  assert.equal(withoutNotation("Moved to **Thursday**. **"), "Moved to **Thursday**.");
  assert.equal(withoutNotation("See [the job](https://a.b/c) and [2 more]."), "See [the job](https://a.b/c) and [2 more].");
});

test("work that succeeds after a \"failed\" report is not shown as failed, nor rolled back (GP-775)", async () => {
  const runtime = await import("../agents/runtime.js"), storage = await import("../agents/storage.js");
  const { registerAgent } = await import("../agents/registry.js");
  let saved = 0, reverted = 0;
  registerAgent({
    id: "early_report_test", title: "Early report", description: "", platformTools: false, loop: { maxRounds: 6 },
    model: () => ({ model: "test-model", effort: "low", timeoutMs: 5_000 }), systemPrompt: () => "You are a test agent.",
    tools: [{ name: "save_it", description: "", parameters: { type: "object", properties: {} }, execute: async () => { saved += 1; return { ok: true }; } }],
    revert: async () => { reverted += 1; return []; },
    settings: { defaults: () => ({}), normalize: (value: unknown) => value || {} } as any
  } as any);
  const turn = async (script: any[]) => {
    const thread: any = await storage.createAgentThread({ agent_id: "early_report_test", organization_id: ORG, subject_id: "t", title: "T", created_by_user_id: "owner" });
    const original = globalThis.fetch; let step = 0;
    globalThis.fetch = (async () => {
      const said = script[Math.min(step, script.length - 1)]; step += 1;
      const output = typeof said === "string" ? { type: "message", content: [{ type: "output_text", text: said }] } : { type: "function_call", call_id: `c${step}`, name: said[0], arguments: JSON.stringify(said[1] || {}) };
      return new Response(JSON.stringify({ output: [output] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    try { await runtime.runAgentTurn("early_report_test", { orgId: ORG, threadId: thread.id, message: "Yes", actorUserId: "owner" } as any); } finally { globalThis.fetch = original; }
    const kept: any = await storage.listAgentMessages("early_report_test", ORG, thread.id);
    return { steps: step, last: kept[kept.length - 1] };
  };
  const failed = ["report_result", { status: "failed", summary: "Not saved" }], fine = ["report_result", { status: "success", summary: "Saved" }];
  const early = await turn([failed, ["save_it"], "It is saved.", fine]);
  assert.deepEqual([early.last.data.status, early.last.content, saved, reverted, early.steps], ["success", "It is saved.", 1, 0, 4]);
  const real = await turn([["save_it"], failed, "It could not be done."]);
  assert.deepEqual([real.last.data.status, reverted], ["failed", 1], "a report that comes last still counts");
});
