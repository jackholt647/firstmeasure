// platform_move_assistant (GP-338): the assistant moves itself to the left or the right of the page.
//
// Where the docked assistant sits is the organization's setting `platform.assistant_side` ("tray" is the classic window
// at the top right; "left" and "right" dock it beside the page, and the top bar's assistant button moves with it). The
// tool saves the setting through the ordinary capability writer, which records the change, and adds an
// `assistant_side` render that the page plays as the reply arrives: the conversation and its button slide across.

import { hasPermission } from "../platform/auth.js";
import { capabilityValuesForUser, saveCapabilityValues } from "../platform/capabilities.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { cleanText, toolError } from "../agents/util.js";

export const ASSISTANT_SIDE_KEY = "platform.assistant_side";
export type AssistantSide = "tray" | "left" | "right";

export function normalizeAssistantSide(value: unknown): AssistantSide {
  const side = cleanText(value).toLowerCase();
  return side === "left" || side === "right" ? side : "tray";
}

/** The organization's assistant placement, as the person's page reads it. */
export async function readAssistantSide(orgId: string, userId?: string): Promise<AssistantSide> {
  try { return normalizeAssistantSide((await capabilityValuesForUser(orgId, userId))[ASSISTANT_SIDE_KEY]); }
  catch { return "tray"; }
}

export const placementTools: AgentTool[] = [{
  name: "platform_move_assistant",
  description: "Move yourself (the docked assistant panel and its top bar button) to the left or the right of the page for everyone in this company, when the person asks (\"move the agent to the right\", \"put the assistant on the left\"). It slides across as your reply arrives. Only while the assistant is docked (the system prompt says where it is now); a company administrator's setting.",
  parameters: {
    type: "object",
    properties: { side: { type: "string", enum: ["left", "right"], description: "Where the assistant goes." } },
    required: ["side"],
    additionalProperties: false
  },
  gate: (run) => run.ctx ? true : "Moving the assistant needs a person looking at the screen.",
  async execute(run, args) {
    const side = normalizeAssistantSide(args.side);
    if (side === "tray") return toolError("side must be left or right.");
    if (!run.ctx || !hasPermission(run.ctx, "manage_company_settings")) return toolError("Only someone who manages company settings can move the assistant for the company. Tell the person that.");
    const current = await readAssistantSide(run.orgId, run.userId);
    if (current === "tray") return toolError("The assistant is the classic tray here, not docked beside the page, so it cannot be moved. Docking it is a FirstMate setting (platform.assistant_side) that FirstMate staff turn on.");
    if (current !== side) await saveCapabilityValues(run.orgId, { [ASSISTANT_SIDE_KEY]: side });
    run.renders.push({ type: "assistant_side", id: `assistant_side_${run.renders.length + 1}`, side });
    return { ok: true, side, previous: current, status: current === side ? "already_there" : "moving", message: current === side ? `You are already on the ${side}.` : `Saved for the company. The panel and its button slide to the ${side} as your reply arrives; say so in present tense ("Moving to the ${side}…").` };
  }
}];

/** One line of the system prompt: where the assistant is now, and that it can move. */
export async function placementInstructions(run: Pick<AgentRun, "orgId" | "userId">) {
  const side = await readAssistantSide(run.orgId, run.userId);
  if (side === "tray") return "## Where you are on screen\nYou are the classic assistant tray at the top right of the page.";
  return `## Where you are on screen\nYou are docked on the ${side} of the page: a column beside the app the person has open, under its header, with your button in the top bar ${side === "left" ? "beside the app's title" : "beside the notifications bell"}. When they ask you to move (to the other side, "over there"), call platform_move_assistant; it slides you across for everyone in the company.`;
}
