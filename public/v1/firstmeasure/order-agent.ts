// The agentic report order (GP-342, docs/architecture/flows.md "Ordering a report as an agentic flow"): the flow
// `measurement_order` (config library `flow_template/measurement_order`) orders a FirstMeasure measurement report with the
// agent asking each question and the order workflow itself drawn as widgets beside it (libraries/flows/agentic-order-widgets.js).
// It is about a project and ensures one (`agent.ensure: ["project"]`), so it also opens from the global assistant or a
// contact. This file writes its opening from what it knows (the project, or the contact's projects) and tells the agent,
// on every turn, the project's address and report and what the company may order.

import { asObject, cleanText, type JsonObject } from "../agents/util.js";
import { can, hasPermission, type PlatformAuthContext } from "../platform/auth.js";
import { agenticAskedWith, projectRender, pushWidgetRender, registerAgenticContext, registerAgenticDone, registerAgenticFollowUps, registerAgenticOpening, registerAgenticPresets, replyOptions, agenticAbout, parseAgenticSubject } from "../flows/agentic.js";
import type { AgentRun } from "../agents/types.js";

export const MEASUREMENT_ORDER_FLOW_ID = "measurement_order";

type Project = { id: string; title: string; address: string; hasPin: boolean; type: string; report: string };
async function projectOf(ctx: PlatformAuthContext, projectId: string): Promise<Project | null> {
  if (!projectId || !hasPermission(ctx, "view_projects|manage_projects")) return null;
  const { readDocument } = await import("../platform/storage.js");
  const document = asObject(await readDocument(ctx.orgId, "projects", projectId).catch(() => null));
  if (!cleanText(document.id)) return null;
  const data = asObject(document.data);
  const lat = Number(data.lat ?? data.latitude), lng = Number(data.lng ?? data.longitude);
  return {
    id: cleanText(document.id),
    title: cleanText(data.title || data.project_title || data.customer_name || data.address) || "this project",
    address: cleanText(data.address || data.project_address),
    hasPin: Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0),
    type: cleanText(data.project_type),
    report: await reportStatus(ctx, data)
  };
}
/** The project's FirstMeasure report as the agent says it: "" (none), or its status from the order's manifest. */
async function reportStatus(ctx: PlatformAuthContext, data: JsonObject) {
  const measurement = asObject(data.measurement_project || data.measurement), raw = asObject(measurement.raw);
  const id = cleanText(measurement.id || measurement.project_id || raw.id || raw.project_id || data.measurement_project_id);
  if (!id) return "";
  try {
    const { readManifest } = await import("./storage.js");
    const manifest = asObject(await readManifest(id));
    if (cleanText(asObject(manifest.organization_ref).id) !== ctx.orgId) return "";
    return cleanText(manifest.status) || "ordered";
  } catch { return cleanText(measurement.status) || "ordered"; }
}
/** What the company and person may order (the flags the order workflow reads, and the permission). */
async function ordering(ctx: PlatformAuthContext) {
  const [reports, exteriors] = await Promise.all([can(ctx, "firstmeasure.report_orders").catch(() => true), can(ctx, "firstmeasure.exteriors").catch(() => false)]);
  return { reports: reports !== false, exteriors: exteriors === true, permitted: hasPermission(ctx, "order_reports") };
}
const DONE = new Set(["cancelled", "canceled", "rejected"]);
/** A contact the person may see, with its projects (up to 8). */
async function contactOf(ctx: PlatformAuthContext, contactId: string) {
  if (!contactId || !hasPermission(ctx, "view_contacts|manage_contacts")) return null;
  const { readContact, contactProjectIds } = await import("../contacts/records.js");
  const contact = asObject(await readContact(ctx.orgId, contactId).catch(() => null));
  if (!cleanText(contact.id)) return null;
  const name = cleanText(contact.display_name || contact.name || [contact.first_name, contact.last_name].map(cleanText).filter(Boolean).join(" ")) || "this contact";
  const projects = (await Promise.all((await contactProjectIds(ctx.orgId, contactId).catch(() => [] as string[])).slice(0, 8).map((id) => projectOf(ctx, id)))).filter((entry): entry is Project => !!entry);
  return { id: cleanText(contact.id), name, projects };
}
const at = (project: Project) => project.address && project.address !== project.title ? ` at ${project.address}` : "";

/** The first questions, from the project (its address), or which project it is (a contact's, or any). */
registerAgenticOpening(MEASUREMENT_ORDER_FLOW_ID, async (ctx, subject, lines) => {
  const may = await ordering(ctx);
  if (!may.reports) return [{ content: "Measurement reports aren't turned on for your company, so I can't order one here. You can enter the measurements by hand instead." }];
  if (!may.permitted) return [{ content: "You don't have permission to order measurement reports. Someone in your company who does can order it, or you can enter the measurements by hand." }];
  const project = await projectOf(ctx, cleanText(subject.project_id));
  if (project) {
    if (project.report && !DONE.has(project.report)) return [{ content: `${project.title} already has a measurement report ordered (${project.report}). Here it is.`, widgets: ["report_status"], suggested_replies: ["Order another one", "That's all"] }];
    if (!project.address) return [{ content: `Let's order a measurement report for ${project.title}.` }, { content: "What's the property's address?", composer_placeholder: "Type the address...", widgets: ["order_map"] }];
    const opening = { content: `Let's order a measurement report for ${project.title}${project.address && project.address !== project.title ? ` at ${project.address}` : ""}.` };
    // A project that already has a type (an earlier order or proposal) keeps it and goes on (GP-380): the report choice
    // where it is offered (a residential property, exteriors on), otherwise the pins.
    const type = TYPE_NAMES[project.type.toLowerCase().replace(/[^a-z]/g, "")];
    if (type) {
      const next = type === TYPE_NAMES.residential && may.exteriors ? "report" : "pins";
      return [opening, { content: `${type}, as before. ${next === "report" ? "Do you want a roof report, or a full exterior?" : "Place a pin on each building you want measured on the map, then check the box."}`, widgets: [`order_${next}`], composer_placeholder: ORDER_NEXT[next]!.placeholder }];
    }
    return [opening, { content: "What kind of property is it?", widgets: ["order_type"], composer_placeholder: "Or type it..." }];
  }
  // No project yet: the contact's, or which one.
  const contact = await contactOf(ctx, cleanText(subject.contact_id));
  if (contact) {
    const { name, projects } = contact;
    if (projects.length === 1) return [{ content: `Sure. We've got one project for ${name}: ${projects[0]!.title}${at(projects[0]!)}. Should we order the report on that?`, suggested_replies: [YES, NEW], composer_placeholder: "Or tell me which project..." }];
    if (projects.length) return [{ content: `Sure. ${name} has ${projects.length} projects: ${projects.map((entry) => entry.title).join(", ")}. Which one is this for, or is it a new project?`, widgets: ["project_picker"], suggested_replies: [...projects.slice(0, 3).map((entry) => entry.title.slice(0, 60)), NEW], composer_placeholder: "Or tell me which project..." }];
    return [{ content: `Sure. ${name} doesn't have a project yet, so this will be a new one. What's the property's address?`, composer_placeholder: "Type the address..." }];
  }
  return lines.length ? lines : [{ content: "Sure. Which project is this for? Pick it from the list, or tell me and I'll find it.", widgets: ["project_picker"], suggested_replies: [NEW], composer_placeholder: "Or tell me which project..." }];
});
const YES = "Yes, that one", NEW = "It's a new one";
const TYPE_NAMES: Record<string, string> = { residential: "Residential", commercial: "Commercial", multifamily: "Multi-Family" };

/** On every turn: the project, its address and report, and what the company may order. */
registerAgenticContext(MEASUREMENT_ORDER_FLOW_ID, async (ctx, about) => {
  const may = await ordering(ctx);
  const lines = [
    `What this company may order: measurement reports ${may.reports ? "on" : "OFF (say so; offer entering measurements by hand)"}; full exterior reports ${may.exteriors ? "offered for the property types the order offers them for (the options widget shows the choice)" : "not offered: roof reports only, do not ask about exteriors"}. This person ${may.permitted ? "may" : "may NOT (say so and stop)"} order reports.`
  ];
  const contact = !about.project_id ? await contactOf(ctx, cleanText(about.contact_id)) : null;
  if (contact) lines.push(`Opened from the contact ${contact.name} (contact_id ${contact.id}). Their projects: ${contact.projects.length ? contact.projects.map((entry) => `${entry.title}${at(entry)} (project_id ${entry.id})`).join("; ") : "none yet"}. A new project for them is linked to them.`);
  const project = about.project_id ? await projectOf(ctx, cleanText(about.project_id)) : null;
  if (project) lines.push(`The project: ${project.title}; address ${project.address || "none yet (ask it; the map widget has the address field)"}${project.address && !project.hasPin ? " (not placed on the map yet: the map widget asks them to confirm it)" : ""}; property type ${project.type || "not chosen"}; report ${project.report ? `ordered, ${project.report}` : "not ordered yet"}.`);
  return lines.join("\n");
});

/** Canned answers: "Yes, that one" to the contact's only project goes on about it at once. */
registerAgenticPresets(MEASUREMENT_ORDER_FLOW_ID, async (run: AgentRun, said) => {
  if (said.toLowerCase() !== YES.toLowerCase() || !run.ctx) return null;
  const parsed = parseAgenticSubject(cleanText(run.scratch.threadSubjectId || run.subjectId));
  const about = parsed ? agenticAbout({ agent: { subject: "project" } } as never, parsed.record) : {};
  const contact = await contactOf(run.ctx, cleanText(about.contact_id));
  if (contact?.projects.length !== 1) return null;
  projectRender(run, contact.projects[0]!);
  return { content: `Great, ${contact.projects[0]!.title} it is.` };
});

/*
 * The order's answers, said by its parts in the conversation (GP-364, libraries/flows/agentic-order-widgets.js): a tap
 * on a part is the person's message, and the order says in that message's ui_context what it asks next (`order_next`,
 * from what it offers now: exteriors, add-ons, delivery speeds) with the price and the person's credit. The next part
 * follows at once, with no model call. Only a message that is exactly what the part said is answered here; anything
 * typed goes to the model. A part's answers to tap (GP-378: "No add-ons", "Both", the delivery speeds, "No notes",
 * Continue) are the order's own, in the person's language: it sends them with the message (`order_replies`, one per
 * line) and answers a tap on one itself, so they are offered here as they came.
 */
type OrderNext = { content: (ui: JsonObject) => string; widget?: string; open?: boolean; replies?: string[]; placeholder?: string; offered?: boolean };
const PLACE = "Yes, place it", NOT_YET = "Not yet";
const ORDER_NEXT: Record<string, OrderNext> = {
  type: { content: () => "What kind of property is it?", widget: "order_type", placeholder: "Or type it..." },
  report: { content: () => "Do you want a roof report, or a full exterior?", widget: "order_report", placeholder: "Or type it..." },
  pins: { content: () => "Okay, place a pin on each building you want measured on the map, then check the box.", widget: "order_pins", placeholder: "Or tell me when the pins are placed..." },
  addons: { content: () => "Do you want any add-ons?", widget: "order_addons", placeholder: "Or tell me which...", offered: true },
  delivery: { content: () => "How fast do you need it?", widget: "order_delivery", placeholder: "Or tell me how fast...", offered: true },
  notes: { content: () => "Anything I should tell the technician?", widget: "order_notes", placeholder: "Or type the note...", offered: true },
  cc: { content: () => "Do you want to CC anybody else on this report?", widget: "order_cc", placeholder: "Or type their email...", offered: true },
  walkaround: { content: () => "Now the walkaround, on the right: record or upload a video of the whole house (or skip it), then check the photos, add any notes for the technician and place the order there.", placeholder: "Ask me anything..." },
  review: {
    content: (ui) => {
      const price = cleanText(ui.order_price), balance = cleanText(ui.order_balance);
      const head = `Here's the order${price ? `: ${price}` : ""}. Press Order when it looks right.`;
      return ui.order_short === "1" && balance ? `${head} You have ${balance} in credit, so Order opens the checkout to top up first; you'll come back here after.` : head;
    },
    widget: "order_review", placeholder: "Or ask me anything..."
  },
  placed: { content: () => "Okay, that's ordered. What do you want to do next?", widget: "report_status", open: true, replies: ["That's all"], placeholder: "Or tell me what's next..." },
  topped_up: {
    content: (ui) => `I see your credits are topped up${cleanText(ui.order_balance) ? ` (you have ${cleanText(ui.order_balance)})` : ""}. Should I place the order now?`,
    widget: "order_resume", replies: [PLACE, NOT_YET], placeholder: "Or tell me what to change..."
  }
};
const said = (value: unknown) => cleanText(value).replace(/\s+/g, " ");
/** The order is placed (or the project already had one) when the message shows the report's status (GP-370). */
registerAgenticDone(MEASUREMENT_ORDER_FLOW_ID, (_ctx, _about, data) => agenticAskedWith(data).some((render) => render.type === "agentic_widget" && cleanText(render.widget) === "report_status") || null);
registerAgenticFollowUps(MEASUREMENT_ORDER_FLOW_ID, async (run: AgentRun, message, { previous }) => {
  const ui = asObject(run.input?.ui_context);
  const data = asObject(previous.data);
  // After a top-up: "Yes, place it" places the order that waited (the resume part does, in the browser).
  const offered = (Array.isArray(data.renders) ? data.renders : []).map(asObject).some((render) => render.type === "agentic_widget" && render.widget === "order_resume");
  if (offered && said(message).toLowerCase() === PLACE.toLowerCase()) {
    pushWidgetRender(run, { widget: "order_resume", set: { place: true } });
    return { content: "Placing it now." };
  }
  if (offered && said(message).toLowerCase() === NOT_YET.toLowerCase()) return { content: "Okay. It's waiting here: press Place order when you're ready." };
  if (cleanText(ui.flow_id) !== MEASUREMENT_ORDER_FLOW_ID || !said(ui.order_said) || said(ui.order_said) !== said(message)) return null;
  const next = ORDER_NEXT[cleanText(ui.order_next)];
  if (!next) return null;
  if (next.widget) pushWidgetRender(run, { widget: next.widget, ...(next.open ? { open: true } : { inline: true }) });
  const chips = next.offered ? cleanText(ui.order_replies).split("\n").map(said).filter(Boolean).slice(0, 4) : [];
  if (next.replies || chips.length || next.placeholder) replyOptions(run, next.replies || chips, next.placeholder || "");
  return { content: next.content(ui) };
});
