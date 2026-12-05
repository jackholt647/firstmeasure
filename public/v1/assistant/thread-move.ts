// A conversation moves with the person (GP-559): the portal's assistant, a project window's Agent tray and a contact
// window's Agent can each hold any of the person's own conversations, in both directions (portal ↔ project ↔ contact,
// project → another project). See docs/architecture/global-assistant.md, "Moving a conversation".
//
// A thread keeps its home (subject): the main thread stays the main thread wherever it is open. Only a project's own
// conversation (`project:<id>`) changes when it leaves its project: it becomes `transferred-project:<id>`, as the voice
// transfer always did, so that project's window starts a new conversation of its own. Where the thread is open is sent
// with every turn (ui_context surface, projectId, contactId) and checked there (project-context.ts,
// conversationPlaceContext): moving grants nothing.

import { badRequest, forbidden } from "../platform/errors.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { readThreadForAgent } from "../agents/runtime.js";
import { updateAgentThread } from "../agents/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asObject, cleanText, errorMessage, toolError, type JsonObject } from "../agents/util.js";
import { requireContact, requireProject } from "./project-context.js";

const AGENT_ID = "assistant";
export type ConversationPlace = { to: "portal" } | { to: "project"; project_id: string } | { to: "contact"; contact_id: string };

/** The person's own conversations that are not tied to one workspace: the main thread, side chats, project chats. */
export function movableSubject(subject: string) {
  return subject === "" || subject === "main" || subject.startsWith("project:") || subject.startsWith("transferred-project:");
}

export function conversationPlace(value: unknown): ConversationPlace {
  const raw = asObject(value), to = cleanText(raw.to);
  if (to === "portal" || to === "global") return { to: "portal" };
  if (to === "project" && cleanText(raw.project_id)) return { to: "project", project_id: cleanText(raw.project_id).slice(0, 160) };
  if (to === "contact" && cleanText(raw.contact_id)) return { to: "contact", contact_id: cleanText(raw.contact_id).slice(0, 160) };
  throw badRequest("conversation_place_invalid", "Choose portal, a project (project_id) or a contact (contact_id).");
}

/**
 * Moves one of the person's own conversations to `place`, after checking they may open it. `inTurn`: the agent moves
 * the conversation it is answering in (the thread is working on this very turn); a person's move waits for the turn.
 */
export async function moveConversation(ctx: PlatformAuthContext, threadId: string, place: ConversationPlace, options: { inTurn?: boolean } = {}) {
  const { thread } = await readThreadForAgent(AGENT_ID, ctx.orgId, threadId, ctx.userId);
  // A shared conversation (no owner: a document's agentic flow, Materials settings) stays where everyone finds it.
  if (cleanText(thread.created_by_user_id) !== cleanText(ctx.userId)) throw forbidden("conversation_not_yours", "Only your own conversations can move.");
  const subject = cleanText(thread.subject_id);
  if (!movableSubject(subject)) throw badRequest("conversation_not_movable", "This conversation belongs to its workspace and stays there.");
  if (thread.status === "working" && !options.inTurn) throw badRequest("agent_busy", "Wait for the current agent action to finish before moving the conversation.");
  // What the person calls the place, for "What changed".
  let label = "";
  if (place.to === "project") { const data = asObject(asObject(await requireProject(ctx, place.project_id)).data); label = cleanText(data.title || data.address); }
  if (place.to === "contact") { const contact = asObject(await requireContact(ctx, place.contact_id)); label = cleanText(contact.name || [contact.first_name, contact.last_name].map(cleanText).filter(Boolean).join(" ")); }
  const home = subject.startsWith("project:") ? subject.slice("project:".length) : "";
  const leaving = !!home && !(place.to === "project" && place.project_id === home);
  return { thread: leaving ? await updateAgentThread(AGENT_ID, ctx.orgId, threadId, { subject_id: `transferred-project:${home}` }) : thread, place, label };
}

export const threadMoveTools: AgentTool[] = [{
  name: "move_conversation",
  description: "Take this conversation with the person to another place, so you keep talking there: to: 'project' (project_id) opens that project's window with this conversation in its Agent tray; 'contact' (contact_id) opens the contact's window with this conversation in its Agent; 'portal' puts it back in the portal's assistant. Use it whenever you take the person somewhere to keep working there (\"go to Kevin's project and add a material\", \"take this to the Smith contact\", \"back to the main assistant\"), with platform_navigate for the tab they should see. Then keep working in the same reply: you keep every tool, and act on that project or contact by its id.",
  parameters: {
    type: "object",
    properties: { to: { type: "string", enum: ["project", "contact", "portal"] }, project_id: { type: "string" }, contact_id: { type: "string" } },
    required: ["to"],
    additionalProperties: false
  },
  gate: (run) => run.ctx ? true : "Moving a conversation needs a person looking at the screen.",
  async execute(run: AgentRun, args: JsonObject) {
    const threadId = cleanText(run.scratch.threadId);
    if (!run.ctx || !threadId) return toolError("This conversation cannot move from here.");
    let place: ConversationPlace, label = "";
    try { place = conversationPlace(args); label = (await moveConversation(run.ctx, threadId, place, { inTurn: true })).label; }
    catch (error) { return toolError(errorMessage(error)); }
    // One reply moves once: the last call wins.
    const render: JsonObject = { type: "conversation_move", ...place };
    const existing = run.renders.findIndex((entry) => entry.type === "conversation_move");
    if (existing >= 0) run.renders.splice(existing, 1, render); else run.renders.push(render);
    run.changeLog.push(place.to === "project" ? `Moved this conversation to the project ${label || place.project_id}` : place.to === "contact" ? `Moved this conversation to ${label || "the contact"}` : "Moved this conversation to the portal assistant");
    return {
      ok: true,
      status: "will_move",
      ...place,
      message: place.to === "portal"
        ? "When your reply arrives this conversation continues in the portal's assistant. There is no current project there unless the person names one."
        : `When your reply arrives the page opens the ${place.to} with this conversation in its Agent. Keep doing what was asked now, in this reply, with your tools and its id; from the next turn it is "this ${place.to}".`
    };
  }
}];

export const threadMoveInstructions = `## The conversation goes where the person goes
This conversation can be open in the portal's assistant, a project window's Agent tray or a contact window's Agent, and it can move between them. When you take the person into a project or a contact to keep working there, or they say to carry on somewhere else, call move_conversation (with platform_navigate for the tab to show) and then do the work in the same reply: going somewhere never takes a tool away from you. Never tell the person you cannot do something "from this session" or "from here": act on the project or contact by its id, or move the conversation there.`;
