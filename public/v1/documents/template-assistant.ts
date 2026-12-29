// Document templates in the shared FirstMate assistant.
//
// There is no separate template agent. The global assistant gets these tools, so "let's edit the roof proposal
// template" or "add a warranty section to our contract" work from the dock, any side chat and the Template Studio's
// template workspace alike. A change is saved as the template's draft (documents/template-drafts.ts), which every open
// template widget follows; documents made from the template use it once it is published. document_template_show puts
// the template widgets (documents.template_editor / _document / _panel in platform-widgets/catalog.json) beside the
// conversation; the template workspace (the agentic flow template_edit, documents/template-flow.ts) already shows
// them. Finding a template to start a document from, and building a new one, is documents/template-lookup.ts.

import { panelEnvelope } from "../agents/panels.js";
import { authorizePanelWidget } from "../agents/platform_tools.js";
import { listAgentMessages } from "../agents/storage.js";
import { readMediaFile, readMediaMetadata } from "../platform/storage.js";
import type { AgentRun, AgentTool } from "../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, parseJsonArg, toolError, type JsonObject } from "../agents/util.js";
import { openMadeInTemplates, pushWidgetRender } from "../flows/agentic.js";
import { noteChange, noteDone, registerEditorRestore, rememberEdit, summarized, takeSummary, undoing } from "../flows/editor-assistant.js";
import { can, type PlatformAuthContext } from "../platform/auth.js";
import { forbidden } from "../platform/errors.js";
import { DOCUMENT_CAPABILITIES, documentCapabilityEnabled, documentCapabilityState, requireDocumentTypeEnabled } from "./capability_policy.js";
import { generateTemplateFromExamples } from "./agent/template_from_examples.js";
import { drawnProblems, resized } from "./text-look.js";
import { applyLayoutChanges, applyTextEdits, documentPageImages, fullDefinition, LAYOUT_OPS, layoutChanges, outline, stylesInUse } from "./editing-assistant.js";
import { ensureDefaultDocumentAssets, libraryAssetDefinition } from "./library-copies.js";
import { FMDocModel } from "./schemas.js";
import { createDocumentTemplate, listDocumentTemplates } from "./storage.js";
import { listDocumentTypes } from "./types/registry.js";
import { documentVariableInstructions, documentVariableTools } from "./variables/assistant.js";
import { documentStyles } from "./style-assistant.js";
import { documentWidgetInstructions, documentWidgetTools } from "./widget-assistant.js";
import { sampledWidgetData, sampleParams } from "./widgets/samples.js";
import { findTemplates, publishTemplateDraft, readTemplateForEditing, saveTemplateDraft, TEMPLATE_EDIT_PERMISSION, templateDefinitionProblems, templateRow } from "./template-drafts.js";

// The template workspace's flow registers its context, opening and reopen lines with this import.
import { TEMPLATE_EDIT_FLOW_ID } from "./template-flow.js";

/** The template workspace's conversation: `agentic-flow:template_edit:<template id>` (documents/template-flow.ts). */
export const TEMPLATE_EDIT_SUBJECT = `agentic-flow:${TEMPLATE_EDIT_FLOW_ID}:`;
const VIEWS = ["editor", "document", "settings"];

function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("templates_user", "A signed-in user is required to work with document templates.");
  return run.ctx;
}
const subjectOf = (run: AgentRun) => cleanText(run.scratch.threadSubjectId || run.subjectId);
/** In the template workspace the widgets are already beside the conversation, about this template. */
const workspaceTemplate = (run: AgentRun) => subjectOf(run).startsWith(TEMPLATE_EDIT_SUBJECT) ? subjectOf(run).slice(TEMPLATE_EDIT_SUBJECT.length) : "";

/** The template a tool is about: its id or name, else the workspace's template. */
async function templateArg(run: AgentRun, args: JsonObject) {
  const wanted = cleanText(args.template) || workspaceTemplate(run);
  if (!wanted) throw new Error("Say which template: call document_templates_list and pass its id or name as template.");
  const found = await findTemplates(run.orgId, wanted);
  if (!found.length) throw new Error(`There is no template "${wanted}". Call document_templates_list.`);
  if (found.length > 1) throw new Error(`More than one template matches "${wanted}": ${found.slice(0, 8).map((template) => `${cleanText(template.name)} (${cleanText(template.id)})`).join(", ")}. Ask which one, or pass its id.`);
  return cleanText(found[0]!.id);
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name,
    description,
    parameters: { type: "object", properties: write ? summarized(properties) : properties, required, additionalProperties: false },
    permission: TEMPLATE_EDIT_PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try {
        if (run.ctx && !(await can(run.ctx, DOCUMENT_CAPABILITIES.studio).catch(() => false))) return toolError("Editing document templates is not available to this user.");
        return await execute(run, write ? takeSummary(run, args) : args, key);
      } catch (error) {
        return toolError(errorMessage(error));
      }
    }
  };
}

const templateProp = { type: "string", description: "The template's id or name. Leave out in the template workspace, which is about one template." };

/** Puts the template widgets beside the conversation (in the template workspace they already are), drawn in `theme` when one is being shown. */
async function present(run: AgentRun, templateId: string, title: string, view: string, theme = "") {
  if (workspaceTemplate(run) === templateId) {
    pushWidgetRender(run, { widget: "template", open: true, set: { ...(theme ? { theme } : {}), view: view === "settings" ? "template_settings" : "document" } });
    return "The template is already on screen.";
  }
  const id = view === "document" ? "documents.template_document" : view === "settings" ? "documents.template_panel" : "documents.template_editor";
  const config: JsonObject = { template_id: templateId, ...(theme ? { theme } : {}) };
  const key = `template-${view}-${theme ? `${theme}-` : ""}${templateId}`.slice(0, 80);
  if (run.renders.some((render) => asObject(render).key === key)) return "Already shown.";
  const widget = await authorizePanelWidget(run, { id, version: "1", target: { scope: "organization", organizationId: run.orgId }, config });
  run.renders.push(panelEnvelope({ title, key }, [widget]));
  return "Shown beside the conversation.";
}

/** A template just made: in New the picker beside the conversation gives way to its editor; anywhere else it opens beside it. */
export async function openMadeTemplate(run: AgentRun, templateId: string, name: string) {
  noteDone(run, `Made the template ${name}.`);
  if (!openMadeInTemplates(run, "template", templateId, name)) await present(run, templateId, name, "editor");
}

const themeProp = { type: "string", description: "A theme's id or name (document_template_themes), or \"default\" for the company default." };
/** The theme named, as its id; "" is the company default. */
async function themeArg(run: AgentRun, value: unknown) {
  const wanted = cleanText(value), themes = await documentStyles(run.orgId);
  if (/^(the )?(company |organization )?default$/i.test(wanted)) return { id: "", name: "Company default" };
  const found = themes.find((theme) => theme.id === wanted) || themes.find((theme) => theme.name.toLowerCase() === wanted.toLowerCase());
  if (!found) throw new Error(`There is no theme "${wanted}". The themes: ${themes.map((theme) => `${theme.name} (${theme.id})`).join(", ")}, or default.`);
  return { id: found.id, name: found.name };
}

/** The PDFs and photos the person attached to this conversation, newest message first: their own uploads only. */
async function attachedExamples(run: AgentRun) {
  const threadId = cleanText(run.scratch.threadId), user = cleanText(run.ctx?.userId);
  const messages = threadId ? (await listAgentMessages("assistant", run.orgId, threadId, { limit: 40 })).map(asObject) : [];
  const attached = messages.filter((message) => cleanText(message.role) === "user").reverse().map((message) => asArray(asObject(message.data).attachments).map(asObject)).find((files) => files.length) || asArray(run.input.attachments).map(asObject);
  const files: JsonObject[] = [];
  for (const file of attached.slice(0, 5)) {
    const mediaId = cleanText(file.media_id), record = asObject(await readMediaMetadata(run.orgId, mediaId).catch(() => null)), owner = asObject(record.owner);
    if (cleanText(owner.type) !== "assistant_user" || cleanText(owner.id) !== user) continue;
    const { bytes, fileName, contentType } = await readMediaFile(run.orgId, mediaId);
    if (/^(application\/pdf|image\/(jpeg|png|webp))$/.test(contentType)) files.push({ file_name: fileName, content_type: contentType, data_base64: bytes.toString("base64") });
  }
  return files;
}

const UNDO_KIND = "document_template";
registerEditorRestore(UNDO_KIND, async (run, templateId, definition) => {
  const { revision } = await readTemplateForEditing(run.orgId, templateId);
  await saveTemplateEdit(run, templateId, definition, revision, "");
  return { revision };
});

/** Saves what a tool changed as the template's draft, on the revision it read: a person's save in between wins. */
export async function saveTemplateEdit(run: AgentRun, templateId: string, definition: JsonObject, revision: number, note: string) {
  const before = (await readTemplateForEditing(run.orgId, templateId)).definition, offer = undoing(run, UNDO_KIND, templateId, revision);
  const saved = await saveTemplateDraft(auth(run), templateId, definition, { expected_revision: revision || undefined });
  await rememberEdit(run, UNDO_KIND, templateId, before, saved.revision, offer);
  noteChange(run, note);
  return { ok: true, template_id: templateId, published: false, note: "Saved as the template's draft; the open editor shows it. Documents use it once it is published." };
}

export const documentTemplateEditingTools: AgentTool[] = [
  tool("document_templates_list", "List this company's document templates (the proposals, contracts, invoices and other documents new ones are made from), with which have a draft not published yet. To start a document for a job from a template use document_templates_find instead.", {}, [], false, async (run) => {
    await ensureDefaultDocumentAssets(run.orgId);
    const templates = (await listDocumentTemplates(run.orgId)).filter((template) => cleanText(template.status) !== "archived");
    return { templates: templates.map(templateRow).map((template) => ({ template_id: cleanText(template.id), name: cleanText(template.name), type: cleanText(template.document_type), status: cleanText(template.status), version: Number(template.current_version || 0), has_draft: template.has_draft === true })) };
  }),
  tool("document_template_show",
    "Open a document template for editing beside the conversation: view \"editor\" (the default) is the document in the full editor, filled with a sample job, where clicking an item opens its settings; \"document\" only the document; \"settings\" only the template's own settings (tags, departments, who may change what, the details it asks for, its calculations). Use it whenever someone wants to edit, open or look at a template (\"let's edit the roof proposal template\"). Not needed to change one: the other document_template_* tools work without it, and an open editor follows them.",
    { template: templateProp, view: { type: "string", enum: VIEWS } }, [], false,
    async (run, args) => {
      const templateId = await templateArg(run, args);
      const editing = await readTemplateForEditing(run.orgId, templateId);
      const name = cleanText(editing.template.name) || "Template";
      const note = await present(run, templateId, name, VIEWS.includes(cleanText(args.view)) ? cleanText(args.view) : "editor");
      return { ok: true, template_id: templateId, name, has_draft: editing.has_draft, note };
    }),
  tool("document_template_read", "Read a document template as it is being edited (its unpublished draft included): its pages and every node on them (id, type, text as written with its {{bindings}}, font, widgets), the data it asks for (params), what it produces (outputs) and the styles it uses. detail:\"full\" adds the complete definition.", { template: templateProp, detail: { type: "string", enum: ["outline", "full"] } }, [], false, async (run, args) => {
    const templateId = await templateArg(run, args);
    const { template, definition, has_draft: hasDraft } = await readTemplateForEditing(run.orgId, templateId);
    const paper = FMDocModel.paperDimensions(definition);
    return {
      template_id: templateId, name: cleanText(template.name), type: cleanText(template.document_type), version: Number(template.current_version || 0), has_draft: hasDraft,
      paper: { ...asObject(asObject(definition.settings).paper), w_pt: paper.w_pt, h_pt: paper.h_pt },
      params: asObject(definition.params), outputs: asObject(definition.outputs),
      ...stylesInUse(definition),
      pages: outline(definition, definition),
      ...(cleanText(args.detail) === "full" ? fullDefinition(definition) : {})
    };
  }),
  tool("document_template_view", "Look at a document template's pages (its unpublished draft included) as pictures, drawn exactly as a PDF is, with a sample job in it: sample lines, photos, payments and totals, none of which are in the template (up to 4 pages per call). Look after every visual change.", { template: templateProp, pages: { type: "array", items: { type: "integer" }, description: "Page numbers (1-based). Default: the first 4." }, theme: { ...themeProp, description: `Look at it in this theme instead of its own, without changing it. ${themeProp.description}` } }, [], false, async (run, args) => {
    const { template, definition, default_theme_id: standard } = await readTemplateForEditing(run.orgId, await templateArg(run, args));
    const themeId = (cleanText(args.theme) ? (await themeArg(run, args.theme)).id : cleanText(asObject(definition.theme_ref).theme_id)) || standard;
    const wanted = asArray(args.pages).map(Number).filter((page) => page >= 1).slice(0, 4);
    const sample: JsonObject = { document_type: cleanText(template.document_type) || "generic", status: "draft", title: cleanText(template.name), params: sampleParams(definition), theme_ref: { theme_id: themeId } };
    const rendered = await documentPageImages(run.orgId, sample, wanted.length ? wanted : [1, 2, 3, 4], definition, (data, resolved) => sampledWidgetData(run.orgId, definition, resolved, data));
    if (!rendered.images.length) return toolError(rendered.error || "The template has no pages to show.");
    return { pages: rendered.pageCount, shown: rendered.images.map((entry) => entry.page), ...(rendered.error ? { render_note: rendered.error } : {}), ...drawnProblems(run, rendered), model_images: rendered.images.map((entry) => entry.image) };
  }),
  tool("document_template_edit_text", "Change a document template's wording. Each edit names a text node (document_template_read) and either find/replace (keeps everything else in it) or text (the whole new text; paragraphs separated by blank lines, the node's style kept). Keep the {{bindings}} in the text: they are where each job's own details go.", {
    template: templateProp,
    edits: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }
  }, ["edits"], true, async (run, args) => {
    const templateId = await templateArg(run, args);
    const { definition: stored, revision } = await readTemplateForEditing(run.orgId, templateId);
    const definition = FMDocModel.deepClone(stored);
    applyTextEdits(definition, asArray(args.edits));
    return await saveTemplateEdit(run, templateId, definition, revision, "Changed a document template's wording.");
  }),
  tool("document_template_layout", `Change a document template's layout. Changes apply in order; node ids come from document_template_read (new nodes' ids are returned). Ops:
${LAYOUT_OPS}`, { template: templateProp, changes: layoutChanges }, ["changes"], true, async (run, args) => {
    const templateId = await templateArg(run, args);
    const { definition: stored, revision } = await readTemplateForEditing(run.orgId, templateId);
    const definition = FMDocModel.deepClone(stored);
    const changes = asArray(args.changes).map(asObject).slice(0, 40);
    if (!changes.length) return toolError("Say what to change.");
    const { created, sizes } = await applyLayoutChanges(run.orgId, definition, changes);
    return { ...(await saveTemplateEdit(run, templateId, definition, revision, "Changed a document template's layout.")), ...(created.length ? { new_ids: created } : {}), ...resized(run, sizes), look: "Now look at the pages you changed with document_template_view and fix anything that looks off before you reply." };
  }),
  tool("document_template_themes", "List the themes (document styles) a template can be drawn in: the company default, which new documents follow when no theme is chosen for the template, and each theme; with the one this template has now.", { template: templateProp }, [], false, async (run, args) => {
    const { definition, default_theme_id: standard } = await readTemplateForEditing(run.orgId, await templateArg(run, args));
    const themes = await documentStyles(run.orgId), chosen = cleanText(asObject(definition.theme_ref).theme_id), named = (id: string) => themes.find((theme) => theme.id === id)?.name || id;
    return { current: chosen ? { theme: chosen, name: named(chosen) } : { theme: "default", name: "Company default" }, company_default: { theme_id: standard, name: named(standard) }, themes: themes.map(({ id, name }) => ({ theme_id: id, name })) };
  }),
  tool("document_template_theme_show", "Show a template drawn in another theme, beside the conversation, without changing it (\"show me this in Triangles\"). The person can use it from there or go back. Look at it yourself with document_template_view and the same theme.", { template: templateProp, theme: themeProp }, ["theme"], false, async (run, args) => {
    const templateId = await templateArg(run, args), theme = await themeArg(run, args.theme), { template } = await readTemplateForEditing(run.orgId, templateId);
    await present(run, templateId, cleanText(template.name) || "Template", "editor", theme.id || "default");
    return { ok: true, shown: theme.name, changed: false };
  }),
  tool("document_template_theme_set", "Give a template a theme, or the company default again, as choosing it in the editor's Theme list does. Documents already made keep the theme they have; new ones get it once the template is published.", { template: templateProp, theme: themeProp }, ["theme"], true, async (run, args) => {
    const templateId = await templateArg(run, args), theme = await themeArg(run, args.theme);
    const { definition: stored, revision } = await readTemplateForEditing(run.orgId, templateId);
    const metadata: JsonObject = { ...asObject(stored.metadata) };
    delete metadata.theme_disabled;
    const definition = { ...FMDocModel.deepClone(stored), theme_ref: theme.id ? { theme_id: theme.id } : null, metadata };
    return { ...(await saveTemplateEdit(run, templateId, definition, revision, `Changed a document template's theme to ${theme.name}.`)), theme: theme.name };
  }),
  tool("document_template_set_data", "Change the data a document template asks for (params: what a document needs when it is made, e.g. { \"start_date\": { \"type\": \"date\", \"label\": \"Start date\" } }) and what it produces (outputs). Gives only what changes: each key is added or replaced, and null removes it. Text uses a param as {{params.<key>}}.", {
    template: templateProp,
    params: { type: "object", additionalProperties: true }, outputs: { type: "object", additionalProperties: true }
  }, [], true, async (run, args) => {
    const templateId = await templateArg(run, args);
    const { definition: stored, revision } = await readTemplateForEditing(run.orgId, templateId);
    const definition = FMDocModel.deepClone(stored);
    for (const group of ["params", "outputs"] as const) {
      const next: JsonObject = { ...asObject(definition[group]) };
      for (const [key, value] of Object.entries(asObject(args[group]))) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key)) return toolError(`"${key}" must be letters, numbers and underscores. Nothing was saved.`);
        if (value === null) delete next[key]; else next[key] = asObject(value);
      }
      definition[group] = next;
    }
    return await saveTemplateEdit(run, templateId, definition, revision, "Changed the data a document template asks for.");
  }),
  tool("document_template_create", "Make a new document template, as New in Templates does, and open it for editing. from: \"examples\" recreates the paperwork the person attached to this conversation (PDFs or photos of their own proposal, contract, invoice) as a template, with each job's names, dates and prices as fields; a template's id or name starts from a copy of it; \"blank\" is one empty page to build on with document_template_layout. A letter, certificate, notice or agreement made of words: document_template_build instead, which comes out designed. Prefer a copy of the closest template over blank.", {
    name: { type: "string", description: "What the template is called." },
    from: { type: "string", description: "examples, blank, or the id or name of the template to start from (a library one from document_templates_find too)." },
    document_type: { type: "string", enum: listDocumentTypes().map((type) => type.id), description: "What kind of document. Left out, a copy keeps its own." },
    notes: { type: "string", description: "With examples: what the person asked to be different or careful with." }
  }, ["name", "from"], true, async (run, args) => {
    const name = cleanText(args.name).slice(0, 200), from = cleanText(args.from), kind = cleanText(args.document_type);
    if (!name) return toolError("Give the template a name.");
    const ctx = auth(run), state = await documentCapabilityState(run.orgId);
    let made: JsonObject, notes = "";
    if (/^examples?$/i.test(from)) {
      if (!documentCapabilityEnabled(state, DOCUMENT_CAPABILITIES.ingestion) || !documentCapabilityEnabled(state, DOCUMENT_CAPABILITIES.agent)) return toolError("Making a template from examples is turned off for this company.");
      const files = await attachedExamples(run);
      if (!files.length) return toolError("Nothing is attached in this conversation. Ask the person to attach a PDF or photos of it with the paperclip.");
      if (kind) requireDocumentTypeEnabled(state, kind);
      const result = await generateTemplateFromExamples(run.orgId, { name, files, ...(kind ? { document_type: kind } : {}), ...(cleanText(args.notes) ? { notes: cleanText(args.notes).slice(0, 4000) } : {}) } as never, ctx);
      made = asObject(result.template); notes = cleanText(result.notes);
    } else {
      // A library template this company never took (document_templates_find lists it) is a start like any other.
      const library = /^blank$/i.test(from) || (await findTemplates(run.orgId, from)).length ? null : await libraryAssetDefinition("template", run.orgId, from);
      const source = library ? { definition: library.definition, template: library.data } : /^blank$/i.test(from) ? null : await readTemplateForEditing(run.orgId, await templateArg(run, { template: from }));
      const type = kind || cleanText(source?.template.document_type) || "generic";
      requireDocumentTypeEnabled(state, type);
      const definition = source ? FMDocModel.deepClone(source.definition) : FMDocModel.createBlankDocument({ first_page_role: "body" }) as JsonObject;
      definition.metadata = { ...asObject(definition.metadata), document_type: type };
      made = await createDocumentTemplate(run.orgId, { name, document_type: type, definition }, ctx);
    }
    const templateId = cleanText(made.id);
    await openMadeTemplate(run, templateId, name);
    return { ok: true, template_id: templateId, name, ...(notes ? { notes } : {}), next: "It is open for editing. Look at it with document_template_view and put right what is off." };
  }),
  tool("document_template_replace", "Replace a document template's whole definition, for changes the other document_template_* tools cannot express. Start from document_template_read with detail full and keep everything you were not asked to change. Returns {ok:false, errors} to fix and retry.", { template: templateProp, definition: { type: "string", description: "The full definition as a JSON string." } }, ["definition"], true, async (run, args) => {
    const templateId = await templateArg(run, args);
    const definition = parseJsonArg(args.definition, "definition");
    const errors = templateDefinitionProblems(definition);
    if (errors.length) return { ok: false, errors };
    const { revision } = await readTemplateForEditing(run.orgId, templateId);
    return await saveTemplateEdit(run, templateId, definition, revision, "Changed a document template.");
  }),
  tool("document_template_publish", "Publish a document template's draft: new documents and unsent drafts made from the template use it from then on. Only when the person asks to publish.", { template: templateProp }, [], true, async (run, args) => {
    const templateId = await templateArg(run, args);
    const editing = await readTemplateForEditing(run.orgId, templateId);
    if (!editing.has_draft) return { ok: true, template_id: templateId, note: "There was no draft to publish." };
    const published = await publishTemplateDraft(auth(run), templateId);
    return { ok: true, template_id: templateId, version: Number(published.template.current_version || 0) };
  }),
  // What a template prints from the job: find, describe, put in and change one step (documents/variables/assistant.ts).
  ...documentVariableTools({
    tool, templateProp, templateArg, save: saveTemplateEdit,
    read: async (run, templateId) => {
      const { template, definition, revision } = await readTemplateForEditing(run.orgId, templateId);
      return { definition, revision, documentType: cleanText(template.document_type) };
    }
  }),
  // The items on a template: set one up, copy and change one, or build one (documents/widget-assistant.ts).
  ...documentWidgetTools({
    tool, templateProp, templateArg, save: saveTemplateEdit, onScreen: workspaceTemplate,
    read: async (run, templateId) => {
      const { definition, revision } = await readTemplateForEditing(run.orgId, templateId);
      return { definition, revision };
    }
  })
];

export const documentTemplateEditingInstructions = `## Editing document templates
A template is what new proposals, contracts, invoices and other documents are made from; a document is one made for a job. "Edit the roof proposal template" is a template: open it with document_template_show (the document in its editor, filled with a sample job), and change it with document_template_edit_text (wording), document_template_layout (sections, pages, photos, styles) and document_template_set_data (what it asks for). Make a new one with document_template_create, from paperwork they attached, a copy or a blank page. Read it first with document_template_read; look at it with document_template_view after a visual change. Its theme is document_template_themes, _theme_show (shown, not changed) and _theme_set. No editor has to be open for a change. Every change is saved as the template's draft; nothing customers see changes until it is published, which you do only when they say so (document_template_publish). Colors, fonts and margins of every document belong to its theme (document_theme_change), not to one template. Keep every {{binding}}: it is where each job's details go.

${documentVariableInstructions}

${documentWidgetInstructions}`;
