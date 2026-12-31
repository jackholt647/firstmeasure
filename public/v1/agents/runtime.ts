import { assertAgentWakeupLease } from "./wakeups.js";
import { invokeAgentAction, agentRuntimeTools } from "../platform/publication/agent-actions.js";
import { platformAgentTools, platformAgentInstructionsFor } from "./platform_tools.js";
import { SUGGEST_REPLIES_TOOL, distinctReplies, suggestRepliesInstructions } from "./reply-options.js";
import { schemaProblem, validateJson } from "../platform/publication/validation.js";
// The shared agent runtime: ONE implementation of the OpenAI Responses tool
// loop (history replay, function-call parsing, per-tool permission gates,
// trace, report_result contract, failure epilogue + revert hook, usage
// accounting, daily caps) executing any registered AgentDefinition.

import { randomUUID } from "node:crypto";
import { env } from "../src/config/env.js";
import {
  isRetryableOpenAIStatus,
  openAIErrorMessage,
  requestOpenAIResponse
} from "../src/openai/responses.js";
import { backgroundAuthContext, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { currentAiUsage } from "../ai-usage/context.js";
import { badRequest, notFound } from "../platform/errors.js";
import { requireAgentDefinition } from "./registry.js";
import { loadAgentSettings } from "./settings.js";
import {
  acquireAgentThread,
  renewAgentThread,
  releaseAgentThread,
  appendAgentMessage,
  countAgentRunsToday,
  createAgentThread,
  listAgentMessages,
  listAgentThreads,
  readAgentThread,
  recordAgentRun,
  updateAgentThread
} from "./storage.js";
import type { AgentDefinition, AgentProgressEvent, AgentRun, AgentTool, AgentTurnResult } from "./types.js";
import { asArray, asObject, cleanText, errorMessage, traceValue, truncateJson, type JsonObject } from "./util.js";

const REPORT_RESULT_TOOL: AgentTool = {
  name: "report_result",
  description: "REQUIRED final call before answering. status 'success': you did what was asked. 'needs_input': you are asking a clarifying question, or you declined or adjusted because of a rule, limit, permission or setting, and nothing broke. 'failed': you tried and could not complete it because of an error; side effects from a failed run are rolled back where possible.",
  parameters: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["success", "needs_input", "failed"] },
      summary: { type: "string", description: "One or two plain-language sentences for the customer." },
      suggested_replies: { type: "array", items: { type: "string" }, description: "Whenever your reply ends with a question or an offer, up to 3 short replies the person can tap to answer it, in their voice (\"Add it to the Sales dashboard\", \"Not now\"). Leave out only when you ask nothing." }
    },
    required: ["status", "summary"],
    additionalProperties: false
  },
  execute: () => ({ acknowledged: true })
};

/** For an agent that answers in the same step (loop.replyWithReport): the turn ends with this call, a step sooner. */
const REPLY_WITH_REPORT_TOOL: AgentTool = { ...REPORT_RESULT_TOOL, description: REPORT_RESULT_TOOL.description.replace("REQUIRED final call before answering.", "REQUIRED final call. Write your whole reply to the person in the same step, as text before this call: the turn then ends at once and they get it sooner.") };

/** The report where every reply ends with next steps to tap (loop.repliesRequired): they come in the same call, so they are never forgotten and cost no step. */
const withReplies = (tool: AgentTool): AgentTool => {
  const schema = asObject(tool.parameters), properties = asObject(schema.properties);
  return { ...tool, parameters: { ...schema, required: [...asArray(schema.required), "suggested_replies"], properties: { ...properties, suggested_replies: { ...asObject(properties.suggested_replies), minItems: 2, maxItems: 3, description: "Always: the 2 or 3 next steps the person would most likely take from here, in their voice, a few words each and naming the real person, job or number. Give them here, not with suggest_replies." } } } };
};

/** `conversation`: a turn in a thread with a person, who can tap suggested replies (GP-553); every agent offers them there. */
function declaredTools(definition: AgentDefinition, run: AgentRun, conversation = false): AgentTool[] {
  const local = typeof definition.tools === "function" ? definition.tools(run) : definition.tools;
  const tools = run.ctx && definition.platformTools !== false ? [...local, ...platformAgentTools] : local;
  const replies = conversation && run.ctx ? [SUGGEST_REPLIES_TOOL] : [];
  const own = definition.loop?.reportResult === false;
  const reportTool = definition.loop?.replyWithReport ? REPLY_WITH_REPORT_TOOL : REPORT_RESULT_TOOL;
  const withReport = [...tools.filter((tool) => (own || tool.name !== "report_result") && tool.name !== SUGGEST_REPLIES_TOOL.name), ...replies, ...(own ? [] : [conversation && definition.loop?.repliesRequired?.(run) ? withReplies(reportTool) : reportTool])];
  const always = new Set(["report_result", SUGGEST_REPLIES_TOOL.name]);
  return definition.allowTool ? withReport.filter((tool) => always.has(tool.name) || definition.allowTool!(run, tool.name)) : withReport;
}

/** The system prompt: the agent's own, then the shared platform rules, then suggested replies in a conversation (GP-553). */
async function systemPrompt(definition: AgentDefinition, run: AgentRun, conversation = false) {
  return `${await definition.systemPrompt(run)}${run.ctx && definition.platformTools !== false ? `\n\n${await platformAgentInstructionsFor(run.orgId)}` : ""}${conversation && run.ctx ? `\n\n${suggestRepliesInstructions}` : ""}`;
}

function openAIToolDeclarations(tools: AgentTool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    strict: false
  }));
}

async function executeTool(run: AgentRun, tools: AgentTool[], name: string, args: JsonObject, invocationKey: string, usePermission?: string): Promise<JsonObject> {
  const tool = tools.find((entry) => entry.name === name);
  if (!tool) return { error: `Unknown tool '${name}'.` };
  if (run.ctx) {
    try {
      // Recheck the human principal for local editor tools as well as the shared
      // publication tools. A grant revoked during a model turn cannot linger.
      run.ctx = await backgroundAuthContext(run.orgId, run.userId);
    } catch (error) { return { error: errorMessage(error) }; }
    if (usePermission && !hasPermission(run.ctx, usePermission)) return { error: "This user no longer has access to this agent." };
  }
  // "The agent acts as the user": permission-gated tools require the calling
  // user to hold the permission, exactly like the equivalent HTTP route.
  if (tool.permission) {
    if (run.ctx) {
      if (!hasPermission(run.ctx, tool.permission)) {
        return {
          ok: false,
          errors: [`${run.userName || "This user"} does not have the '${tool.permission.split("|")[0]}' permission, so you cannot do this for them. Suggest they ask an administrator.`]
        };
      }
    } else if (!tool.allowSystem) {
      return { ok: false, errors: ["This tool is not available in automatic runs."] };
    }
  }
  if (tool.gate) {
    const verdict = tool.gate(run);
    if (verdict !== true) return { ok: false, errors: [cleanText(verdict) || "This action is turned off."] };
  }
  try {
    try { validateJson(tool.parameters, args, "agent tool input"); }
    catch (error) { throw new Error(inputProblem(tool, args) || errorMessage(error)); }
    return asObject(agentRuntimeTools.has(name) ? await tool.execute(run, args, invocationKey) : await invokeAgentAction(run, tool, args, invocationKey));
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

/** What is wrong with a tool's input, said so the model can put it right: where, and what is taken there instead. */
export function inputProblem(tool: Pick<AgentTool, "parameters">, args: JsonObject): string {
  const said = schemaProblem(tool.parameters, args);
  return said && `This was not done: agent tool input does not match its declared schema. ${said}.`.slice(0, 1200);
}

/**
 * Provider failures are shown to people in plain language. The provider's own
 * text can include account or key details, so it stays in the internal trace.
 */
function modelFailureMessage(status: number, detail: string) {
  if (status === 429) return "The AI service is busy right now. Please try again in a minute.";
  if (status === 0 && /abort|timed? ?out/i.test(detail)) return "The AI service took too long to respond. Please try again.";
  return "The AI service is unavailable right now. Please try again shortly.";
}

type LoopOutcome = {
  finalText: string;
  reported: { status: string; summary: string; suggested_replies?: string[] } | null;
  loopError: string;
  rounds: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
};

async function executeLoop(
  definition: AgentDefinition,
  run: AgentRun,
  tools: AgentTool[],
  conversation: JsonObject[],
  options: { maxRounds: number; maxOutputTokens: number; retryOnRetryable: boolean; checkLease?: () => void; maxDurationMs?: number; signal?: AbortSignal; wrapUp?: boolean }
): Promise<LoopOutcome> {
  const actionTurnId = randomUUID();
  const model = definition.model(run);
  const maxToolCalls = Math.max(1, definition.loop?.maxToolCalls ?? 64);
  const progress = (event: AgentProgressEvent) => { try { definition.onProgress?.(run, event); } catch { /* reporting never changes the turn */ } };
  const outcome: LoopOutcome = {
    finalText: "",
    reported: null,
    loopError: "",
    rounds: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0
  };
  const toolDeclarations = openAIToolDeclarations(tools);
  let previousCallBatch = "";
  let repeatedBatches = 0;
  let lastWord = false;
  let unreported = "";
  let workedSinceReport = false;
  const requestPayload = () => ({
    model: model.model,
    ...(model.effort ? { reasoning: { effort: model.effort } } : {}),
    input: conversation,
    tools: toolDeclarations,
    tool_choice: lastWord ? "none" as const : unreported ? { type: "function" as const, name: "report_result" } : "auto" as const,
    max_output_tokens: options.maxOutputTokens
  });

  const startedAt = Date.now();
  const maxDurationMs = options.maxDurationMs ?? definition.loop?.maxDurationMs ?? 300_000;
  // Each model call is charged to the run's organization and person, as this agent (docs/architecture/ai-usage.md).
  const aiUsage = { organization_id: run.orgId, user_id: run.userId, app: currentAiUsage().app || "agents", purpose: `agent:${definition.id}` };
  for (let round = 0; round < options.maxRounds; round += 1) {
    options.signal?.throwIfAborted();
    options.checkLease?.();
    if (Date.now() - startedAt >= maxDurationMs) {
      outcome.loopError = "This request took too long and was stopped. Try asking for a smaller piece at a time.";
      break;
    }
    outcome.rounds = round + 1;
    // The last round is for saying where things stand: work already done must never be answered with "was stopped".
    lastWord = options.wrapUp === true && round > 0 && round === options.maxRounds - 1;
    if (lastWord) conversation.push({ role: "system", content: "You have no more tool calls in this turn. Reply to the person now, in plain words: what was done, as the tool results above show it, and what is still left. Claim nothing that no tool result shows. If something is left, offer to go on with it." });
    let result = await requestOpenAIResponse(requestPayload(), { timeoutMs: Math.max(1, Math.min(model.timeoutMs ?? 120_000, maxDurationMs - (Date.now() - startedAt))), signal: options.signal, usage: aiUsage });
    if (!result.ok && options.retryOnRetryable && isRetryableOpenAIStatus(result.status)) {
      result = await requestOpenAIResponse(requestPayload(), { timeoutMs: Math.max(1, Math.min(model.timeoutMs ?? 120_000, maxDurationMs - (Date.now() - startedAt))), signal: options.signal, usage: aiUsage });
    }
    if (!result.ok) {
      const detail = openAIErrorMessage(result, `${definition.title} is unavailable right now.`);
      run.trace.push({ tool: "model", ok: false, status: result.status, error: traceValue(detail.replace(/sk-[A-Za-z0-9_*-]+/g, "sk-…"), 500), at: new Date().toISOString() });
      console.warn(`[agents] ${definition.id} model request failed (${result.status || "network"})`);
      outcome.loopError = modelFailureMessage(result.status, detail);
      break;
    }
    options.signal?.throwIfAborted();
    options.checkLease?.();
    const usage = asObject(asObject(result.json).usage);
    outcome.inputTokens += Math.max(0, Number(usage.input_tokens) || 0);
    outcome.outputTokens += Math.max(0, Number(usage.output_tokens) || 0);

    const output = asArray(asObject(result.json).output);
    const functionCalls = output.filter((item) => cleanText(asObject(item).type) === "function_call");
    const messageText = output
      .filter((item) => cleanText(asObject(item).type) === "message")
      .flatMap((item) => asArray(asObject(item).content))
      .map((part) => cleanText(asObject(part).text))
      .filter(Boolean)
      .join("\n");

    if (!functionCalls.length) {
      outcome.finalText = messageText;
      // "Failed", said before work that then succeeded, is out of date: what was saved must not be shown as failed, or rolled back.
      if (outcome.reported?.status === "failed" && workedSinceReport && messageText && !lastWord && !unreported && (options.wrapUp || definition.loop?.replyWithReport)) outcome.reported = null;
      if (lastWord && messageText && !outcome.reported) outcome.reported = { status: "needs_input", summary: messageText };
      // A reply sent before its report: ask for the report alone, once, and keep the reply, so a good answer is not lost.
      if ((options.wrapUp || definition.loop?.replyWithReport) && messageText && !outcome.reported && !unreported && definition.loop?.reportResult !== false && !definition.loop?.textAnswers?.(run)) {
        unreported = messageText;
        conversation.push(...output.map((item) => asObject(item)), { role: "system", content: "The person has your reply. Call report_result for it now, and nothing else: say it again in no other way." });
        continue;
      }
      if (definition.loop?.reportResult !== false && !outcome.reported && !(messageText && definition.loop?.textAnswers?.(run))) outcome.loopError = "The agent ended without reporting a result.";
      break;
    }
    const callBatch = JSON.stringify(functionCalls.map((call) => {
      const item = asObject(call);
      return [cleanText(item.name), cleanText(item.arguments)];
    }));
    repeatedBatches = callBatch === previousCallBatch ? repeatedBatches + 1 : 0;
    previousCallBatch = callBatch;
    if (repeatedBatches >= 3) {
      outcome.loopError = "The agent repeated the same tool calls and was stopped.";
      break;
    }
    if (messageText) progress({ kind: "text", text: messageText });
    if (outcome.toolCalls + functionCalls.length > maxToolCalls) {
      outcome.loopError = "The agent reached its tool-call limit and was stopped.";
      break;
    }
    conversation.push(...output.map((item) => asObject(item)));
    // Pictures a tool hands back for the model to look at (a rendered preview) follow the round's outputs as one message.
    const pictures: string[] = [];
    for (const call of functionCalls) {
      options.signal?.throwIfAborted();
      options.checkLease?.();
      const callObject = asObject(call);
      const name = cleanText(callObject.name);
      let args: JsonObject = {};
      try {
        args = asObject(JSON.parse(String(callObject.arguments || "{}")));
      } catch {}
      if (name === "report_result") {
        const reportedStatus = cleanText(args.status);
        const replies = distinctReplies(asArray(args.suggested_replies).map((reply) => cleanText(reply).slice(0, 80))).slice(0, 3);
        outcome.reported = { status: ["failed", "needs_input"].includes(reportedStatus) ? reportedStatus : "success", summary: cleanText(args.summary), ...(replies.length ? { suggested_replies: replies } : {}) };
      }
      if (name === "report_result") workedSinceReport = false;
      outcome.toolCalls += 1;
      progress({ kind: "tool_start", name, args });
      const toolOutput = await executeTool(run, tools, name, args, `${actionTurnId}:${cleanText(callObject.call_id) || outcome.toolCalls}`, cleanText(run.scratch.usePermission) || definition.usePermission);
      run.trace.push({
        tool: name,
        args: traceValue(args, 4_000),
        ok: toolOutput.error === undefined && toolOutput.ok !== false,
        ...(toolOutput.error !== undefined || toolOutput.errors !== undefined
          ? { error: traceValue(toolOutput.error ?? toolOutput.errors, 2_000) }
          : {}),
        at: new Date().toISOString()
      });
      if (Array.isArray(toolOutput.model_images)) {
        for (const picture of toolOutput.model_images) if (typeof picture === "string" && /^data:image\/(png|jpeg|webp);base64,/.test(picture) && pictures.length < 4) pictures.push(picture);
        delete toolOutput.model_images;
      }
      if (outcome.reported && !["report_result", SUGGEST_REPLIES_TOOL.name].includes(name) && toolOutput.error === undefined && toolOutput.ok !== false) workedSinceReport = true;
      progress({ kind: "tool_end", name, ok: toolOutput.error === undefined && toolOutput.ok !== false, ...(toolOutput.error !== undefined ? { error: String(traceValue(toolOutput.error, 600)) } : {}), output: toolOutput });
      conversation.push({ type: "function_call_output", call_id: callObject.call_id, output: truncateJson(toolOutput, 80_000) });
    }
    // The reply came with the report: nothing is left to ask the model for.
    if (unreported && outcome.reported) { outcome.finalText = unreported; break; }
    if (definition.loop?.replyWithReport && messageText && outcome.reported && functionCalls.every((call) => ["report_result", SUGGEST_REPLIES_TOOL.name].includes(cleanText(asObject(call).name)))) {
      outcome.finalText = messageText;
      break;
    }
    if (pictures.length) conversation.push({ role: "user", content: [{ type: "input_text", text: "Picture(s) returned by the tool call above." }, ...pictures.map((image_url) => ({ type: "input_image", image_url }))] });
  }
  if (!outcome.finalText && !outcome.loopError && outcome.rounds >= options.maxRounds) {
    outcome.loopError = "The agent reached its turn limit and was stopped.";
  }
  return outcome;
}

export type AgentTurnInput = {
  orgId: string;
  /**
   * The capability this turn runs under, when the route authorized the conversation under another one than the
   * agent's own: the Stats page's conversation under the Stats Agent (platform.stats_agent, GP-326). Server only.
   */
  capability?: string;
  branchId?: string;
  threadId: string;
  message: string;
  /** Validated multimodal parts for the current user turn only. */
  contentParts?: JsonObject[];
  ctx?: PlatformAuthContext | null;
  actorUserId?: string;
  actorName?: string;
  subjectId?: string;
  input?: JsonObject;
  /** Extra system-prompt suffix for this turn only (e.g. references note). */
  turnNote?: string;
  /** Extra tools for this turn only (e.g. channel-context tools). */
  extraTools?: AgentTool[];
  /** false where the reply is posted as plain text with nothing to tap (a team channel): no suggested replies (GP-553). */
  suggestedReplies?: boolean;
  /** Stops the turn between steps when aborted; the caller decides what the conversation then says. */
  signal?: AbortSignal;
};

/**
 * The files a person attached to a message, by media id, so a tool can act on them later in the conversation
 * (GP-595: "file these receipts" hands each picture to receipts.file). The bytes reach the model as content parts.
 */
/** A model now and then ends its words with a slip of its own notation ("{tool?}", a bold never closed, a note to itself like
 * "[Need tool calls suggest_replies then report_result]"): never something to read. */
export function withoutNotation(reply: string) {
  const text = reply.replace(/\s*\{tool\w*\??\}/g, "")
    .replace(/(?:^|\n)[ \t]*[[(][^\]\n]*\b(?:suggest_replies|report_result)\b[^\]\n]*[\])][ \t]*(?=\n|$)/g, "").trim();
  return (text.match(/\*\*/g) || []).length % 2 ? text.replace(/\s*\*\*$/, "") : text;
}

function attachmentNote(message: JsonObject) {
  if (cleanText(message.role) !== "user") return "";
  const files = (Array.isArray(asObject(message.data).attachments) ? asObject(message.data).attachments as unknown[] : [])
    .map(asObject).filter((file) => cleanText(file.media_id)).slice(0, 5);
  if (!files.length) return "";
  return `\n\n[Attached files: ${files.map((file) => `${cleanText(file.file_name) || "file"} (${cleanText(file.content_type) || "unknown type"}, media_id ${cleanText(file.media_id)})`).join("; ")}]`;
}

export async function runAgentTurn(agentId: string, turn: AgentTurnInput): Promise<AgentTurnResult> {
  const token = randomUUID();
  if (!await acquireAgentThread(agentId, turn.orgId, turn.threadId, token)) {
    if (!await readAgentThread(agentId, turn.orgId, turn.threadId)) throw notFound("agent_thread_not_found", "This conversation was not found.");
    throw badRequest("agent_thread_busy", "This conversation is already working on a request.");
  }
  let valid = true;
  let renewal: Promise<void> | undefined;
  const checkLease = () => { assertAgentWakeupLease(); if (!valid) throw new Error("The agent conversation lease was lost; the turn was stopped."); };
  const timer = setInterval(() => {
    if (renewal) return;
    renewal = renewAgentThread(agentId, turn.orgId, turn.threadId, token)
      .then(renewed => { if (!renewed) valid = false; })
      .catch(() => { valid = false; })
      .finally(() => { renewal = undefined; });
  }, 30_000);
  timer.unref?.();
  try { return await runClaimedAgentTurn(agentId, turn, checkLease); }
  finally {
    clearInterval(timer);
    await renewal;
    await releaseAgentThread(agentId, turn.orgId, turn.threadId, token);
  }
}

async function runClaimedAgentTurn(agentId: string, turn: AgentTurnInput, checkLease: () => void): Promise<AgentTurnResult> {
  const definition = requireAgentDefinition(agentId);
  const capability = turn.capability || definition.capability;
  if (capability && !(await (await import("../platform/capabilities.js")).isCapabilityEnabled(turn.orgId, capability))) {
    throw badRequest("agent_capability_disabled", "This agent is not available for this organization.");
  }
  const startedAt = Date.now();
  const thread = (await readAgentThread(agentId, turn.orgId, turn.threadId));
  if (!thread) throw notFound("agent_thread_not_found", "This conversation was not found.");

  const branchId = cleanText(thread.branch_id || turn.branchId || "default") || "default";
  const settings = await loadAgentSettings(agentId, turn.orgId, branchId);
  if (settings.enabled === false) {
    throw badRequest("agent_disabled", `${definition.title} is turned off for this company.`);
  }
  if (definition.dailyOrgLimit && (await countAgentRunsToday(agentId, turn.orgId)) >= definition.dailyOrgLimit) {
    throw badRequest("agent_daily_limit", `${definition.title} has reached its daily usage limit for this company.`);
  }

  const run: AgentRun = {
    agentId,
    orgId: turn.orgId,
    branchId,
    userId: cleanText(turn.actorUserId || turn.ctx?.userId),
    userName: cleanText(turn.actorName),
    ctx: turn.ctx ?? null,
    settings,
    subjectId: cleanText(turn.subjectId || thread.subject_id),
    input: asObject(turn.input),
    changeLog: [],
    actions: [],
    trace: [],
    renders: [],
    // The person's own words this turn: tools that act only on an explicit yes (test mode's publish) read them here.
    scratch: { threadId: cleanText(turn.threadId), threadSubjectId: cleanText(thread.subject_id), userMessage: cleanText(turn.message) }
  };

  const presetFirst = !!definition.presetReply && !!(await definition.presetFirst?.(run));
  if (!presetFirst && definition.prepare) await definition.prepare(run);
  const loop = definition.loop ?? {};
  const maxRounds = Math.max(1, loop.maxRounds ?? 16);
  // A message the agent can answer itself (GP-315) skips the model: the message it answers, read before this one is stored.
  const attached = asObject(turn.input).attachments;
  const presetCandidate = definition.presetReply && !turn.contentParts?.length && !(Array.isArray(attached) && attached.length)
    ? asObject((await listAgentMessages(agentId, turn.orgId, turn.threadId, { limit: 1 }))[0])
    : null;

  checkLease();
  const userMessage = (await appendAgentMessage(agentId, turn.orgId, turn.threadId, {
    role: "user",
    content: cleanText(turn.message),
    data: asObject(turn.input)
  }));
  (await updateAgentThread(agentId, turn.orgId, turn.threadId, { status: "working" }));

  if (presetCandidate && definition.presetReply) {
    const previous = cleanText(presetCandidate.role) === "assistant" ? presetCandidate : null;
    let preset: { content: string } | null = null;
    try { preset = await definition.presetReply(run, cleanText(turn.message), previous); } catch { preset = null; }
    if (preset && cleanText(preset.content)) return finishPresetTurn(agentId, turn, thread, run, userMessage, preset.content, startedAt, checkLease);
    // One it could not finish goes to the model, which reads the defaults afresh; its renders are not the model's.
    run.changeLog = []; run.renders = []; run.actions = [];
  }

  // A conversation whose canned answers come first prepares the prompt's context only for the model (GP-356).
  if (presetFirst && definition.prepare) await definition.prepare(run);
  const tools = [...declaredTools(definition, run, turn.suggestedReplies !== false), ...(turn.extraTools ?? [])];

  const history = (await listAgentMessages(agentId, turn.orgId, turn.threadId, { limit: loop.historyLimit ?? 40 }))
    .map((message) => asObject(message))
    .filter((message) => ["user", "assistant"].includes(cleanText(message.role)))
    .map((message) => ({ role: cleanText(message.role), content: String(message.content || "") + attachmentNote(message) }));
  const last = history[history.length - 1];
  if (last && cleanText(turn.turnNote) && last.role === "user") {
    last.content = `${last.content}${turn.turnNote}`;
  }
  if (last && last.role === "user" && turn.contentParts?.length) {
    (last as { role: string; content: string | JsonObject[] }).content = [
      { type: "input_text", text: last.content },
      ...turn.contentParts
    ];
  }

  const conversation: JsonObject[] = [
    { role: "system", content: await systemPrompt(definition, run, turn.suggestedReplies !== false) },
    ...history
  ];

  const { finalText: loopText, reported, loopError, rounds, toolCalls: toolCallCount, inputTokens, outputTokens } =
    await executeLoop(definition, run, tools, conversation, {
      maxRounds,
      maxOutputTokens: loop.maxOutputTokens ?? 8_000,
      retryOnRetryable: loop.retryOnRetryable !== false,
      wrapUp: true,
      checkLease,
      ...(turn.signal ? { signal: turn.signal } : {})
    });
  let finalText = loopError ? "" : loopText;
  if (finalText && definition.finishReply) finalText = await definition.finishReply(run, finalText);
  finalText = withoutNotation(finalText);

  const failed = loopError !== "" || (reported ? reported.status === "failed" : false);
  let reverted: string[] = [];
  if (failed && definition.revert) {
    try {
      reverted = [...await definition.revert(run)];
    } catch {
      // Best effort — report whatever state remains.
    }
  }
  if (!finalText) {
    finalText = failed
      ? (reported?.summary || loopError || "I wasn't able to complete that. Anything I changed along the way has been rolled back where possible.")
      : (reported?.summary || "Done.");
  }

  checkLease();
  const assistantMessage = (await appendAgentMessage(agentId, turn.orgId, turn.threadId, {
    role: "assistant",
    content: finalText,
    data: {
      status: failed ? "failed" : reported?.status === "needs_input" ? "needs_input" : "success",
      changes: run.changeLog,
      actions: failed ? [] : run.actions,
      renders: failed ? [] : run.renders,
      reverted,
      trace: run.trace,
      // Replies the agent offered for its closing question; the chat shows them on the last message.
      ...(!failed && reported?.suggested_replies?.length ? { suggested_replies: reported.suggested_replies } : {})
    }
  }));
  (await updateAgentThread(agentId, turn.orgId, turn.threadId, {
    status: "idle",
    title: cleanText(thread.title) || cleanText(turn.message).slice(0, 60)
  }));
  (await recordAgentRun({
    agent_id: agentId,
    organization_id: turn.orgId,
    branch_id: branchId,
    thread_id: turn.threadId,
    user_id: run.userId,
    status: failed ? "failed" : "success",
    rounds,
    tool_calls: toolCallCount,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    duration_ms: Date.now() - startedAt
  }));

  return {
    thread: (await readAgentThread(agentId, turn.orgId, turn.threadId)),
    user_message: userMessage,
    assistant_message: assistantMessage,
    status: failed ? "failed" : "success",
    changes: run.changeLog,
    actions: failed ? [] : run.actions,
    renders: failed ? [] : run.renders,
    reverted
  };
}

/** A turn the agent answered itself (GP-315): stored and reported like a model turn, with no model rounds. */
async function finishPresetTurn(agentId: string, turn: AgentTurnInput, thread: JsonObject, run: AgentRun, userMessage: JsonObject | null, content: string, startedAt: number, checkLease: () => void): Promise<AgentTurnResult> {
  checkLease();
  const assistantMessage = (await appendAgentMessage(agentId, turn.orgId, turn.threadId, {
    role: "assistant",
    content: cleanText(content),
    data: { status: "success", preset: true, changes: run.changeLog, actions: run.actions, renders: run.renders, reverted: [], trace: run.trace }
  }));
  (await updateAgentThread(agentId, turn.orgId, turn.threadId, { status: "idle", title: cleanText(thread.title) || cleanText(turn.message).slice(0, 60) }));
  (await recordAgentRun({
    agent_id: agentId, organization_id: turn.orgId, branch_id: run.branchId, thread_id: turn.threadId, user_id: run.userId,
    status: "success", rounds: 0, tool_calls: 0, input_tokens: 0, output_tokens: 0, duration_ms: Date.now() - startedAt
  }));
  return {
    thread: (await readAgentThread(agentId, turn.orgId, turn.threadId)),
    user_message: userMessage,
    assistant_message: assistantMessage,
    status: "success",
    changes: run.changeLog,
    actions: run.actions,
    renders: run.renders,
    reverted: []
  };
}

// ── Threadless runs (auto-responses, external-conversation agents) ─────────

export type AgentOnceInput = {
  signal?: AbortSignal;
  maxDurationMs?: number;
  checkLease?: () => void;
  orgId: string;
  branchId?: string;
  /** The full conversation to run over ({role, content} entries). */
  messages: { role: string; content: string }[];
  ctx?: PlatformAuthContext | null;
  actorUserId?: string;
  actorName?: string;
  subjectId?: string;
  input?: JsonObject;
  /** Pre-resolved settings (e.g. per-project overrides); loaded when omitted. */
  settings?: JsonObject;
  /** Extra tools for this run only (e.g. propose_reply in auto-responses). */
  extraTools?: AgentTool[];
  maxRounds?: number;
  /** Skip the enabled check (callers that gate themselves). Default false. */
  skipEnabledCheck?: boolean;
};

/**
 * Run an agent over a caller-supplied conversation with no thread storage:
 * used for auto-responses and agents that live inside external conversations
 * (live chat). Usage is still recorded in agent_runs; daily caps still apply.
 */
export async function runAgentOnce(agentId: string, input: AgentOnceInput) {
  const definition = requireAgentDefinition(agentId);
  if (definition.capability && !(await (await import("../platform/capabilities.js")).isCapabilityEnabled(input.orgId, definition.capability))) {
    throw badRequest("agent_capability_disabled", "This agent is not available for this organization.");
  }
  const startedAt = Date.now();
  const branchId = cleanText(input.branchId || "default") || "default";
  const settings = input.settings ?? await loadAgentSettings(agentId, input.orgId, branchId);
  if (!input.skipEnabledCheck && settings.enabled === false) {
    throw badRequest("agent_disabled", `${definition.title} is turned off for this company.`);
  }
  if (definition.dailyOrgLimit && (await countAgentRunsToday(agentId, input.orgId)) >= definition.dailyOrgLimit) {
    throw badRequest("agent_daily_limit", `${definition.title} has reached its daily usage limit for this company.`);
  }

  const run: AgentRun = {
    agentId,
    orgId: input.orgId,
    branchId,
    userId: cleanText(input.actorUserId || input.ctx?.userId),
    userName: cleanText(input.actorName),
    ctx: input.ctx ?? null,
    settings,
    subjectId: cleanText(input.subjectId),
    input: asObject(input.input),
    changeLog: [],
    actions: [],
    trace: [],
    renders: [],
    scratch: {}
  };
  if (definition.prepare) await definition.prepare(run);

  const tools = [...declaredTools(definition, run), ...(input.extraTools ?? [])];
  const loop = definition.loop ?? {};
  const conversation: JsonObject[] = [
    { role: "system", content: await systemPrompt(definition, run) },
    ...input.messages.map((message) => ({ role: cleanText(message.role) || "user", content: String(message.content ?? "") }))
  ];

  const outcome = await executeLoop(definition, run, tools, conversation, {
    maxRounds: Math.max(1, input.maxRounds ?? loop.maxRounds ?? 16),
    maxOutputTokens: loop.maxOutputTokens ?? 8_000,
    signal: input.signal,
    maxDurationMs: input.maxDurationMs,
    checkLease: () => { assertAgentWakeupLease(); input.checkLease?.(); },
    retryOnRetryable: loop.retryOnRetryable !== false
  });
  const failed = outcome.loopError !== "" || (outcome.reported ? outcome.reported.status === "failed" : false);
  (await recordAgentRun({
    agent_id: agentId,
    organization_id: input.orgId,
    branch_id: branchId,
    thread_id: "",
    user_id: run.userId,
    status: failed ? "failed" : "success",
    rounds: outcome.rounds,
    tool_calls: outcome.toolCalls,
    input_tokens: outcome.inputTokens,
    output_tokens: outcome.outputTokens,
    duration_ms: Date.now() - startedAt
  }));
  return {
    run,
    finalText: outcome.finalText,
    reported: outcome.reported,
    loopError: outcome.loopError,
    failed,
    rounds: outcome.rounds,
    inputTokens: outcome.inputTokens,
    outputTokens: outcome.outputTokens
  };
}

// ── Thread helpers shared by every agent's API ─────────────────────────────

export async function createThreadForAgent(agentId: string, input: {
  orgId: string; branchId?: string; subjectId?: string; actorUserId?: string; title?: string;
}) {
  requireAgentDefinition(agentId);
  return (await createAgentThread({
    agent_id: agentId,
    organization_id: input.orgId,
    branch_id: cleanText(input.branchId || "default") || "default",
    subject_id: cleanText(input.subjectId),
    title: cleanText(input.title),
    created_by_user_id: cleanText(input.actorUserId)
  }));
}

export async function listThreadsForAgent(agentId: string, orgId: string, options: { actorUserId?: string; subjectId?: string; limit?: number } = {}) {
  const definition = requireAgentDefinition(agentId);
  return (await listAgentThreads(agentId, orgId, {
    ...(definition.threadScope === "user" ? { created_by_user_id: cleanText(options.actorUserId) } : {}),
    ...(options.subjectId !== undefined ? { subject_id: options.subjectId } : {}),
    ...(options.limit ? { limit: options.limit } : {})
  }));
}

export async function readThreadForAgent(agentId: string, orgId: string, threadId: string, actorUserId?: string) {
  const definition = requireAgentDefinition(agentId);
  const thread = (await readAgentThread(agentId, orgId, threadId));
  if (!thread) throw notFound("agent_thread_not_found", "This conversation was not found.");
  if (definition.threadScope === "user") {
    const owner = cleanText(thread.created_by_user_id);
    if (owner && owner !== cleanText(actorUserId)) {
      throw notFound("agent_thread_not_found", "This conversation was not found.");
    }
  }
  return { thread, messages: (await listAgentMessages(agentId, orgId, threadId)) };
}
