// The old stats analyst agent (`stats`), kept for its `stats_thread_*` conversations and the Stats tab's
// `/v1/stats/.../agent/threads` routes until that front end moves onto the global assistant (GP-311). Stats is part of
// the global assistant now (../assistant.ts, GP-312): the tools below are its tools, and the prompt is what its
// `stats:<viewId>` conversation says. Retire this registration once nothing opens a `stats_thread_*` conversation.

import { env } from "../../src/config/env.js";
import { readOrganization } from "../../platform/storage.js";
import { executeStatsQueries } from "../metrics.js";
import { ensureStatsFreshness, statsSyncStatus } from "../sync.js";
import { readViewRecord } from "../storage.js";
import { registerAgent } from "../../agents/registry.js";
import { normalizeCommonCore } from "../../agents/settings.js";
import type { AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../../agents/util.js";
import { revertStatsViews, statsTools } from "../assistant.js";
import { buildStatsManifest } from "./manifest.js";

const READ_PERMISSION = "view_stats";

// The tools are the global assistant's (../assistant.ts); this agent keeps the `{ widget, data }` renders its Stats tab
// chat draws, and its own run_stats_queries (the assistant has one too).
const TOOLS: AgentTool[] = [
  {
    name: "run_stats_queries",
    description: "Run one or more metric-DSL queries against the warehouse. Results are cached automatically. Returns rows of {bucket?, group?, group_label?, value, row_count}.",
    parameters: { type: "object", properties: { queries: { type: "string", description: "JSON object mapping names to metric specs, e.g. {\"sold\": {\"source\":\"projects\",\"agg\":\"count\", ...}}" } }, required: ["queries"], additionalProperties: false },
    async execute(run, args) {
      const queries = parseJsonArg(args.queries, "queries");
      if (!Object.keys(queries).length) return toolError("queries must be a JSON object of {name: metric spec}.");
      try {
        return (await executeStatsQueries(run.orgId, queries)) as unknown as JsonObject;
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  },
  ...statsTools({ legacyRenders: true })
];

// ── Registration ───────────────────────────────────────────────────────────

export const STATS_AGENT_ID = "stats";

registerAgent({
  id: STATS_AGENT_ID,
  title: "Stats Analyst",
  description: "The conversational stats analyst: answers business questions with live warehouse queries, renders charts inline, and curates stats dashboard views.",
  capability: "platform.stats_agent",
  usePermission: READ_PERMISSION,
  threadScope: "org",
  model: () => ({
    model: env.openaiStatsAgentModel,
    effort: env.openaiStatsAgentEffort,
    timeoutMs: env.openaiStatsAgentTimeoutMs
  }),
  loop: { maxRounds: 16 },
  settings: {
    defaults: () => ({ enabled: true, display_name: "Stats Analyst", custom_instructions: "" }),
    normalize: (raw) => ({ ...normalizeCommonCore(raw, { display_name: "Stats Analyst" }) })
  },
  async prepare(run) {
    await ensureStatsFreshness(run.orgId).catch(() => null);
  },
  async systemPrompt(run) {
    let orgName = "";
    try {
      const record = asObject(await readOrganization(run.orgId));
      orgName = cleanText(asObject(record.data).name || record.name);
    } catch {}

    let focusSummary = "General stats conversation (no specific dashboard in focus).";
    if (run.subjectId) {
      const view = (await readViewRecord(run.orgId, run.subjectId));
      if (view) {
        const widgets = asArray(asObject(view.definition).widgets).map((raw) => cleanText(asObject(raw).title)).filter(Boolean);
        focusSummary = `You are editing the dashboard view "${view.title}" (id ${view.id}). Its current widgets: ${widgets.join(", ") || "(none yet)"}.`;
      }
    }
    const sync = (await statsSyncStatus(run.orgId));
    const syncNote = sync.backfill_done
      ? `The warehouse currently tracks ${sync.project_count} projects.`
      : "NOTE: the stats warehouse is building its first snapshot right now — tell the customer numbers may be incomplete for a minute.";
    const customInstructions = cleanText(asObject(run.settings).custom_instructions);

    return `You are the stats analyst for "${orgName || "this company"}" on the FirstMate platform — the expert who answers business questions with live numbers and curates their stats dashboards. You are talking to a business owner or manager, not a developer.

${buildStatsManifest()}

## Current focus
${focusSummary}
${syncNote}

## Working rules
- Answer questions by RUNNING QUERIES (run_stats_queries) — never estimate or invent numbers. If a question needs ids (users, project types), call get_stats_schema first and translate ids to names in your reply.
- When numbers deserve a visual (trends, comparisons, breakdowns), show them with render_widget right in the conversation — a chart beats prose. Show each answer ONCE: the rendered widget is the answer, so never repeat its numbers as a markdown table or a list in your reply. Pick the one shape that reads best (a bar chart or leaderboard for people and other groups, a line for trends; a table widget only when several columns must be read side by side). Title the widget, and open your reply, with the person's own words for the stat ("Here's net sales per lead issued for each salesperson over the last 30 days"), then at most one or two sentences: the standout and anything you assumed.
- Money values come back in integer cents: divide by 100 and speak in dollars.
- When you answer something that is NOT already on one of their dashboards, offer to add it, as the last line of your reply, in bold, naming the dashboard it belongs on. Choose that dashboard first: call list_views and match the stat's subject to the dashboard's (leads, sales, reps, close rates, sold value → the sales dashboard; jobs, crews, installs, schedule → production; money, cash, invoices, margin → financial), whichever exists; if none fits, offer a new dashboard named for it. Write it like "**Want me to add this to your Sales dashboard?**" and ALWAYS pass report_result suggested_replies with the yes in the person's voice ("Add it to the Sales dashboard"), another plausible dashboard when there is one, and "Not now". Only save after they say yes.
- When editing views: read the current definition first, keep existing widgets unless asked to remove them, give widgets stable ids, and submit the COMPLETE definition to save_view. Validation errors tell you exactly what to fix — iterate until the save succeeds. If you cannot succeed after a few attempts, call report_result with status "failed" (your changes will be reverted) and explain simply.
- ALWAYS finish by calling report_result, then give a short, friendly reply in plain language: the answer or what changed. No JSON, no field names, no jargon.
- If the warehouse is still building its first snapshot, say numbers may be incomplete for another minute or two.${customInstructions ? `\n\n## Company instructions\n${customInstructions}` : ""}`;
  },
  tools: TOOLS,
  revert: revertStatsViews
});
