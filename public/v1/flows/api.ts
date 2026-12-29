import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import { hasPermission, requirePlatformAuth } from "../platform/auth.js";
import { PlatformError, forbidden } from "../platform/errors.js";
import { abandonRun, advanceRun, archiveFlow, backRun, canEditFlows, flowActions, flowLibrary, flowTemplates, forwardRun, jumpRun, listFlows, newMenuFlows, previewStep, pushRuns, readFlow, readRunView, rollbackRun, runButtonAction, runEvents, runsFor, saveFlow, startRun } from "./service.js";

/**
 * Flow routes (docs/architecture/flows.md). Every route needs a signed-in person of the organization; what they may do
 * is checked in the service (editing: company settings or communications; playing: project access). A run is only
 * readable and playable by whoever started it, or someone who may edit flows.
 */
const param = (request: FastifyRequest, key: string) => String((request.params as Record<string, unknown>)[key] ?? "").trim();
const query = (request: FastifyRequest, key: string) => String((request.query as Record<string, unknown> | undefined)?.[key] ?? "").trim();

export const registerFlowsApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) { reply.code(400); return reply.send({ ok: false, error: "validation_error", message: error.issues[0]?.message || "Invalid request.", issues: error.issues }); }
    if (error instanceof PlatformError) { reply.code(error.statusCode); return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null }); }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });
  const auth = (request: FastifyRequest) => requirePlatformAuth(request, { orgId: param(request, "orgId"), csrf: !["GET", "HEAD"].includes(request.method) });

  app.get("/", async () => ({ ok: true, api: "flows" }));

  app.get("/organizations/:orgId/flows", async (request) => {
    const ctx = await auth(request);
    // `kind`: only these (`call`, `workflow`, `agentic`, comma separated). `compiled=0`: without the flows call scripts made.
    const kinds = query(request, "kind").split(",").map((kind) => kind.trim()).filter(Boolean);
    return { ok: true, flows: await listFlows(ctx, { includeArchived: query(request, "archived") === "1", kinds, compiled: query(request, "compiled") !== "0" }), can_edit: canEditFlows(ctx), templates: canEditFlows(ctx) ? flowTemplates() : [], actions: canEditFlows(ctx) ? flowActions() : [],
      ...(canEditFlows(ctx) ? flowLibrary() : {}) };
  });
  // The block kinds and styles (with their parameters) a player, the editor and edit mode draw from.
  app.get("/organizations/:orgId/flows/library", async (request) => { const ctx = await auth(request); return { ok: true, can_edit: canEditFlows(ctx), ...flowLibrary() }; });
  app.get("/organizations/:orgId/flows/new-menu", async (request) => ({ ok: true, flows: await newMenuFlows(await auth(request)) }));
  app.post("/organizations/:orgId/flows/preview", async (request) => {
    const ctx = await auth(request);
    const input = z.object({ definition: z.unknown(), step_id: z.string().optional(), answers: z.record(z.unknown()).optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...previewStep(input.definition, input, ctx) };
  });
  app.get("/organizations/:orgId/flows/:flowId", async (request) => {
    const ctx = await auth(request);
    const version = Number(query(request, "version")) || undefined;
    return { ok: true, flow: await readFlow(ctx.orgId, param(request, "flowId"), { ...(version ? { version } : {}), latest: query(request, "latest") === "1" && canEditFlows(ctx) }) };
  });
  // test_draft (the assistant's large view, global-assistant.md "Large view"): the save is an unpublished version that the
  // person's test draft then points at, as flows_save_draft does, so editing a workflow the assistant built in test mode
  // never publishes it.
  const saveBody = z.object({ definition: z.unknown(), publish: z.boolean().optional(), expected_version: z.number().int().min(0).optional(), test_draft: z.boolean().optional() }).strict();
  async function save(ctx: Awaited<ReturnType<typeof auth>>, input: z.infer<typeof saveBody> & { id?: string }) {
    const { test_draft: testDraft, ...rest } = input;
    if (!testDraft) return saveFlow(ctx, rest);
    const { saveFlowInTestDraft } = await import("./authoring.js");
    return saveFlowInTestDraft(ctx, rest);
  }
  app.post("/organizations/:orgId/flows", async (request, reply) => {
    const input = saveBody.extend({ id: z.string().max(80).optional() }).parse(request.body ?? {});
    const ctx = await auth(request);
    reply.code(201);
    return { ok: true, flow: await save(ctx, input) };
  });
  app.put("/organizations/:orgId/flows/:flowId", async (request) => {
    const input = saveBody.parse(request.body ?? {});
    return { ok: true, flow: await save(await auth(request), { ...input, id: param(request, "flowId") }) };
  });
  // Launch points (GP-320, flows.md "Launch points"): a place that opens a flow, its candidates and which one launches.
  // Routes declare their access in their options (as /v1/platform's slots), ready for when /v1/flows is a covered prefix.
  const access = { config: { access: "customer_or_staff" as const } };
  app.get("/organizations/:orgId/launch-points", access, async (request) => {
    const ctx = await auth(request);
    const { LAUNCH_POINTS, taggedLaunchPoints } = await import("./launch-points.js");
    // `tagged`: the points that have flow candidates (a launch with one candidate of its own skips the point's read).
    return { ok: true, launch_points: LAUNCH_POINTS, tagged: await taggedLaunchPoints(ctx.orgId) };
  });
  app.get("/organizations/:orgId/launch-points/:pointId", access, async (request) => {
    const { readLaunchPoint } = await import("./launch-points.js");
    return { ok: true, ...(await readLaunchPoint(await auth(request), param(request, "pointId"), query(request, "offered").split(",").filter(Boolean).slice(0, 40))) };
  });
  app.put("/organizations/:orgId/launch-points/:pointId", access, async (request) => {
    const input = z.object({ candidate_id: z.string().trim().min(1).max(120).nullable(), expected_revision: z.number().int().min(0).optional() }).strict().parse(request.body ?? {});
    const { saveLaunchDefault } = await import("./launch-points.js");
    return { ok: true, ...(await saveLaunchDefault(await auth(request), param(request, "pointId"), input)) };
  });
  app.get("/organizations/:orgId/launch-points/:pointId/history", access, async (request) => {
    const { launchDefaultHistory } = await import("./launch-points.js");
    return { ok: true, history: await launchDefaultHistory(await auth(request), param(request, "pointId")) };
  });
  app.post("/organizations/:orgId/flows/:flowId/conversation", async (request) => {
    const { ensureFlowConversation } = await import("./assistant.js");
    return { ok: true, thread: await ensureFlowConversation(await auth(request), param(request, "flowId")) };
  });
  // An agentic flow's conversation (GP-317, flows.md "Agentic flows"): kept with the record it is about (GP-331).
  app.post("/organizations/:orgId/agentic/:flowId/conversation", async (request) => {
    // `continue_thread`: a chained flow goes on in the conversation of the flow before it (GP-317), not a new one.
    // `reopen`: the workspace opening it (not refreshing it), so the agent asks how it can help (GP-331).
    // `restart` (development tools audience, GP-363): the conversation is set aside, so it starts again from the opening.
    // `switch` (GP-390): the carried conversation switched to another document flow, so it takes that flow's title.
    const input = z.object({ document_id: z.string().trim().max(160).optional(), project_id: z.string().trim().max(160).optional(), contact_id: z.string().trim().max(160).optional(), form_id: z.string().trim().max(160).optional(), theme_id: z.string().trim().max(160).optional(), template_id: z.string().trim().max(160).optional(), call_script_id: z.string().trim().max(160).optional(), workflow_id: z.string().trim().max(160).optional(), page_id: z.string().trim().max(160).optional(), item_id: z.string().trim().max(160).optional(), piece_id: z.string().trim().max(160).optional(), presentation_id: z.string().trim().max(160).optional(), automation_key: z.string().trim().max(120).optional(), blast_key: z.string().trim().max(120).optional(), connection_key: z.string().trim().max(120).optional(), message_key: z.string().trim().max(120).optional(), continue_thread: z.string().trim().max(160).optional(), reopen: z.boolean().optional(), restart: z.boolean().optional(), switch: z.boolean().optional() }).strict().parse(request.body ?? {});
    const ctx = await auth(request);
    const { ensureAgenticFlowConversation, AUTOMATION_CONVERSATION_PERMISSION } = await import("./agentic.js");
    if (input.document_id) {
      // The document must be one the person may see (its department), as the documents routes check.
      const [{ readDocumentInstance }, { requireDocumentDepartmentAccess }] = await Promise.all([import("../documents/storage.js"), import("../documents/service.js")]);
      requireDocumentDepartmentAccess(ctx, await readDocumentInstance(ctx.orgId, input.document_id), "view_projects");
    }
    // A project's conversation is everyone's who may see projects (GP-331).
    if (input.project_id && !hasPermission(ctx, "view_projects|manage_projects")) throw forbidden("permission_denied", "Project access is required.");
    // A form's (GP-584, the form builder): whoever may change the company's forms, about a form of this organization.
    if (input.form_id) {
      if (!hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required.");
      await (await import("../forms/service.js")).getForm(ctx, input.form_id);
    }
    // A document theme's (documents/theme-flow.ts): whoever may change the company's themes, about a theme of this organization.
    if (input.theme_id) {
      const { readThemeForEditing, requireThemeEditing } = await import("../documents/theme-drafts.js");
      await requireThemeEditing(ctx);
      await readThemeForEditing(ctx.orgId, input.theme_id);
    }
    // A document template's (documents/template-flow.ts): whoever may change the company's templates, about one of them.
    if (input.template_id) {
      const { readTemplateForEditing, requireTemplateEditing } = await import("../documents/template-drafts.js");
      await requireTemplateEditing(ctx);
      await readTemplateForEditing(ctx.orgId, input.template_id);
    }
    // A call script's (comms/calls/script-agent.ts, GP-706): whoever may edit call scripts, about one of this organization's.
    if (input.call_script_id) await (await import("../comms/calls/script-agent.js")).requireCallScriptEditing(ctx, input.call_script_id);
    // A document workflow's (documents/workflows/workflow-flow.ts, GP-709): whoever may author workflows, about one of this organization's.
    if (input.workflow_id) await (await import("../documents/workflows/workflow-flow.js")).requireWorkflowEditing(ctx, input.workflow_id);
    // A website or portal page's (websites/page-flow.ts): whoever may change the company's websites, about one of its pages.
    if (input.page_id) await (await import("../websites/page-flow.js")).requireWebPageEditing(ctx, input.page_id);
    // A marketing piece's (documents/marketing/piece-flow.ts) and a presentation's (documents/modules/presentation-editing.ts):
    // whoever may change them, about one of this organization's (GP-755).
    if (input.item_id) await (await import("../documents/folder-assistant.js")).requireFolderDocumentEditing(ctx, input.item_id);
    if (input.piece_id) await (await import("../documents/marketing/piece-flow.js")).requirePieceEditing(ctx, input.piece_id);
    if (input.presentation_id) await (await import("../documents/modules/presentation-editing.js")).requirePresentationEditing(ctx, input.presentation_id);
    // The automation editor's (automation-editor.md): whoever may change the company's automations, and whoever may see
    // leads, to ask about one read only (its fill tool needs manage_company_settings and refuses a read-only editor).
    if (input.automation_key && !hasPermission(ctx, AUTOMATION_CONVERSATION_PERMISSION)) throw forbidden("permission_denied", "Project access is required.");
    // A blast's (blasts.md): whoever may send messages to customers.
    if (input.blast_key && !hasPermission(ctx, "send_comms|send_communications|manage_communications|manage_company_settings")) throw forbidden("permission_denied", "Permission to send messages to customers is required.");
    // A custom connection's (external-connections.md, "Custom connections"): whoever may change company settings.
    if (input.connection_key && !hasPermission(ctx, "manage_company_settings")) throw forbidden("permission_denied", "Company settings permission is required.");
    const { restart, ...about } = input;
    // A chained conversation with a subject of its own (GP-377) restarts in a new one with that subject.
    const restarted = restart ? await (await import("./agentic-editor.js")).restartAgenticConversation(ctx, param(request, "flowId"), about) : "";
    return { ok: true, ...(await ensureAgenticFlowConversation(ctx, param(request, "flowId"), restart ? { ...about, ...(restarted ? { continue_thread: restarted } : {}), reopen: false } : about)) };
  });
  // The agentic flow editor's conversation and beginning conditions (GP-363, flows.md "Dev mode"): development, and the
  // development tools audience only (agentic-editor.ts checks both).
  app.post("/organizations/:orgId/agentic/:flowId/editor/conversation", access, async (request) => {
    const input = z.object({ fresh: z.boolean().optional() }).strict().parse(request.body ?? {});
    const { ensureEditorConversation } = await import("./agentic-editor.js");
    return { ok: true, ...(await ensureEditorConversation(await auth(request), param(request, "flowId"), input)) };
  });
  // Roll the conversation back to a message (GP-466, flows.md "Dev mode"): later messages go and the flow run goes back.
  app.post("/organizations/:orgId/agentic/:flowId/rollback", access, async (request) => {
    const input = z.object({ thread_id: z.string().trim().min(1).max(160), message_id: z.string().trim().min(1).max(160) }).strict().parse(request.body ?? {});
    const { rollbackAgenticConversation } = await import("./agentic-editor.js");
    return { ok: true, ...(await rollbackAgenticConversation(await auth(request), param(request, "flowId"), input)) };
  });
  app.get("/organizations/:orgId/agentic/:flowId/beginning", access, async (request) => {
    const ctx = await auth(request);
    const about = Object.fromEntries(["document_id", "project_id", "contact_id", "form_id", "theme_id", "template_id", "call_script_id", "workflow_id", "page_id", "item_id", "piece_id", "presentation_id"].map((key) => [key, query(request, key).slice(0, 160)]).filter(([, value]) => value));
    if (about.project_id && !hasPermission(ctx, "view_projects|manage_projects")) throw forbidden("permission_denied", "Project access is required.");
    const { agenticBeginning } = await import("./agentic-editor.js");
    return { ok: true, beginning: await agenticBeginning(ctx, param(request, "flowId"), about) };
  });
  app.post("/organizations/:orgId/flows/:flowId/push", async (request) => {
    const input = z.object({ run_ids: z.array(z.string().min(1).max(80)).max(500).optional(), open: z.boolean().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await pushRuns(await auth(request), param(request, "flowId"), input)) };
  });
  app.post("/organizations/:orgId/flows/:flowId/archive", async (request) => {
    const input = z.object({ archived: z.boolean().default(true) }).strict().parse(request.body ?? {});
    return { ok: true, ...(await archiveFlow(await auth(request), param(request, "flowId"), input.archived)) };
  });

  app.get("/organizations/:orgId/runs", async (request) => ({ ok: true, runs: await runsFor(await auth(request), { flow_id: query(request, "flow_id"), project_id: query(request, "project_id") }) }));
  app.post("/organizations/:orgId/runs", async (request, reply) => {
    const input = z.object({ flow_id: z.string().min(1).max(80), source: z.unknown().optional() }).strict().parse(request.body ?? {});
    reply.code(201);
    return { ok: true, ...(await startRun(await auth(request), input)) };
  });
  app.get("/organizations/:orgId/runs/:runId", async (request) => ({ ok: true, ...(await readRunView(await auth(request), param(request, "runId"))) }));
  app.post("/organizations/:orgId/runs/:runId/steps/:stepId", async (request) => {
    const input = z.object({ answers: z.record(z.unknown()).default({}), revision: z.number().int().positive().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await advanceRun(await auth(request), param(request, "runId"), { step_id: param(request, "stepId"), ...input })) };
  });
  // A button action on the current step (closeout's Finalize, Cancel the rest, Close out): runs it and stays.
  app.post("/organizations/:orgId/runs/:runId/steps/:stepId/blocks/:blockId", async (request) => {
    const input = z.object({ answers: z.record(z.unknown()).default({}), reason: z.string().max(1000).optional(), row: z.string().max(200).optional(), revision: z.number().int().positive().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await runButtonAction(await auth(request), param(request, "runId"), { step_id: param(request, "stepId"), block_id: param(request, "blockId"), ...input })) };
  });
  app.post("/organizations/:orgId/runs/:runId/back", async (request) => ({ ok: true, ...(await backRun(await auth(request), param(request, "runId"))) }));
  // Free navigation (the rail's step list): straight to a step the run knows, never past a step that does something.
  app.post("/organizations/:orgId/runs/:runId/jump", async (request) => {
    const input = z.object({ step_id: z.string().min(1).max(80), revision: z.number().int().positive().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await jumpRun(await auth(request), param(request, "runId"), input)) };
  });
  app.post("/organizations/:orgId/runs/:runId/forward", async (request) => {
    const input = z.object({ revision: z.number().int().positive().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await forwardRun(await auth(request), param(request, "runId"), input)) };
  });
  app.post("/organizations/:orgId/runs/:runId/rollback", async (request) => {
    const input = z.object({ to_event: z.number().int().positive(), reason: z.string().max(500).optional(), revision: z.number().int().positive().optional() }).strict().parse(request.body ?? {});
    return { ok: true, ...(await rollbackRun(await auth(request), param(request, "runId"), input)) };
  });
  // A run read back (flows.md "Reading a run back"): what was answered, step by step, with who, when and the outcome.
  // Who may read it is decided by the run's own subject (readback.ts); a run the person may not read answers 404.
  app.get("/organizations/:orgId/runs/:runId/readback", access, async (request) => {
    const { readRunReadback } = await import("./readback.js");
    return { ok: true, readback: await readRunReadback(await auth(request), param(request, "runId")) };
  });
  // The latest finished run of a flow about a subject (a visit's disposition): null when there is none.
  app.get("/organizations/:orgId/readback", access, async (request) => {
    const ctx = await auth(request);
    const input = z.object({ flow_id: z.string().trim().min(1).max(120), project_id: z.string().trim().max(160).optional(), event_id: z.string().trim().max(160).optional(), contact_id: z.string().trim().max(160).optional() })
      .parse(Object.fromEntries(["flow_id", "project_id", "event_id", "contact_id"].map((key) => [key, query(request, key) || undefined])));
    const { latestRunReadback } = await import("./readback.js");
    return { ok: true, readback: await latestRunReadback(ctx, input) };
  });
  app.get("/organizations/:orgId/runs/:runId/events", async (request) => ({ ok: true, events: await runEvents(await auth(request), param(request, "runId")) }));
  app.post("/organizations/:orgId/runs/:runId/abandon", async (request) => ({ ok: true, ...(await abandonRun(await auth(request), param(request, "runId"))) }));
};
