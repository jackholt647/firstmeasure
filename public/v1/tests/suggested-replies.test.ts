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
