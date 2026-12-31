import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, toolError, type JsonObject } from "../../agents/util.js";
import { invokePublishedAction } from "../../agents/platform_tools.js";
import { showPoolWidget } from "../../platform/dashboards/tools.js";
import { PlatformError } from "../../platform/errors.js";
import { ACTIVITY_INPUT, PHOTOS_INPUT } from "./publication.js";

// The assistant's hands in Photos, Activity and Team (docs/architecture/feed-views.md, "The assistant"; GP-800). Finding is
// the published reads, as the person; showing is the dashboard widget, live in the conversation; a post is written into the
// composer and the person presses Post. Changing or saving the view on screen is crm_show and crm_save_view (crm/assistant.ts).

const inputOf = (schema: JsonObject) => ({ type: "object", properties: { ...asObject(schema.properties), ...SHOW }, required: [], additionalProperties: false });
/** A refusal in plain words (no such person, more than one Sam) is an answer to work with, not a crash. */
async function told<T>(work: () => Promise<T>) {
  try { return await work(); } catch (error) { if (error instanceof PlatformError && error.statusCode < 500) return toolError(error.message); throw error; }
}

async function findAndShow(run: AgentRun, id: string, args: JsonObject, byDefault: boolean) {
  const { show: wanted, title, ...input } = args, found = asObject((await invokePublishedAction(run, id, input)).value), { show, ...answer } = found;
  if (!(wanted === undefined ? byDefault : wanted === true) || !Number(answer.count)) return answer;
  const widget = asObject(show), shown = await showPoolWidget(run, { kind: cleanText(widget.kind), title: cleanText(title).slice(0, 80) || cleanText(widget.title), options: asObject(widget.options) }, asObject(widget.scope));
  return { ...answer, shown: shown.ok === true ? "It is drawn with your reply." : cleanText(shown.error) };
}

const SHOW = { show: { type: "boolean", description: "Draw it in the conversation. photos_find does unless false; activity_find only when true." }, title: { type: "string", description: "A short title for what is drawn: Oak Street chimney." } };

export const photosTools: AgentTool[] = [
  {
    name: "photos_find", permission: "view_projects",
    description: "Photos and videos of the company's projects, by what is in them, project, person, day or tag, drawn in the conversation as pictures to press. Gives the count, who took them and where. For every question about photos.",
    parameters: inputOf(PHOTOS_INPUT),
    execute: (run, args) => told(() => findAndShow(run, "photos.find", args, true))
  },
  {
    name: "activity_find", permission: "view_projects",
    description: "What happened: work done, documents sent and signed, money received, appointments, by project, person, day or subject, with names and amounts. For \"what happened on the Miller job this week\" and \"what did Dana do today\".",
    parameters: inputOf(ACTIVITY_INPUT),
    execute: (run, args) => told(() => findAndShow(run, "activity.find", args, false))
  },
  {
    name: "team_post_draft", permission: "view_projects",
    description: "Write a post for the team (the Team view everyone in the company reads) and put it in front of the person, ready to change. They press Post; you never post it.",
    parameters: { type: "object", properties: { text: { type: "string", description: "The post, in their voice, short." }, project_id: { type: "string", description: "The job it is about." }, media_ids: { type: "array", items: { type: "string" }, description: "Photos to put on it, from photos_find." } }, required: ["text"], additionalProperties: false },
    async execute(run, args) {
      const text = cleanText(args.text).slice(0, 5000), project = cleanText(args.project_id), media = [...new Set(asArray(args.media_ids).map(cleanText).filter(Boolean))].slice(0, 20);
      if (!text) return toolError("Give the words of the post.");
      const { kindOffered } = await import("./index.js");
      if (!run.ctx || !await kindOffered(run.ctx, "team")) return toolError("Team posts are turned off for this company.");
      const shown = await showPoolWidget(run, { kind: "team_posts", title: "Post", options: { draft: { text, ...(project ? { project_id: project } : {}), ...(media.length ? { media_ids: media } : {}) } } }, {});
      return shown.ok === true ? { ok: true, status: "draft_shown", posted: false, note: "It waits for them to press Post." } : shown;
    }
  }
];

export const photosInstructions = `## Photos, activity and team posts
Questions about photos go to photos_find, and about what happened or what someone did to activity_find, not to stats, crm_rows or list_activity. "The crew" is everyone: leave person out and say who from by_person. A job goes in project as they said it, a person in person, and words is only what is in the picture. count, by_person and by_project are the figures; never count the list yourself, and at_least true means "more than". Tell what happened by what matters (money, signed, scheduled, done) in a sentence or three, not as a log. Do not also navigate to photos you have drawn. The exception: when they have Photos open (ui_context.navigation where.app is photos_feed) and want that page narrowed ("only show Hughes here", "just the videos", "filter this to last week"), do it on the page instead of drawing: platform_navigate to app photos_feed with every place it needs in one step, photosView always, photosFind for a job, a customer or what is in the picture, photosWhen, photosKind, and user for a person; all of them left out shows everything again. A post or an announcement for the team is team_post_draft, written from what you found; it needs no channel, so do not ask which.`;
