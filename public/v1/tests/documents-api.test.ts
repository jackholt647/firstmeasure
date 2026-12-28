import { putProjectContacts } from "./helpers/project-contacts.js";
import { nextTestPhone, enableExpandedPlatformFixture, closePlatformFixtureStores, operatorFixtureClient } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

let app: any = null;
let storageRoot = "";

async function signingConsent(client: ReturnType<typeof createSessionClient>, token: string) {
  const review = await client.request("POST", `/v1/documents/public/${token}/signing/prepare`, {});
  return { challenge: review.challenge, content_hash: review.content_hash, consent: { intent: true, electronic_records: true, can_access_and_retain: true, disclosure_hash: review.disclosure.hash } };
}

function readCookie(setCookie: string[] | string | undefined, name: string) {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = values.find((value) => value.startsWith(`${name}=`));
  return match?.split(";")[0] || "";
}

function createSessionClient() {
  let cookie = "";
  let csrf = "";
  const raw = async (method: string, url: string, payload?: unknown) => {
    return await (app.inject as any)({
      method,
      url,
      payload,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(csrf && !["GET", "HEAD"].includes(method.toUpperCase()) ? { "x-platform-csrf": csrf } : {})
      }
    });
  };
  const request = async (method: string, url: string, payload?: unknown) => {
    if (method === "POST" && url.endsWith("/send")) payload = { consent_contact: "support@example.test", ...(payload as object || {}) };
    const response = await raw(method, url, payload);
    const setCookie = response.headers["set-cookie"];
    const sessionCookie = readCookie(setCookie, "fm_platform_session");
    const csrfCookie = readCookie(setCookie, "fm_platform_session_csrf");
    if (sessionCookie || csrfCookie) {
      cookie = [sessionCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session=")) || "", csrfCookie || cookie.split("; ").find((part) => part.startsWith("fm_platform_session_csrf=")) || ""]
        .filter(Boolean)
        .join("; ");
      csrf = decodeURIComponent((csrfCookie || "").split("=")[1] || csrf);
    }
    const json = response.body ? JSON.parse(response.body) : null;
    assert.ok(response.statusCode < 400, `${method} ${url} failed: ${response.statusCode} ${response.body}`);
    return json;
  };
  return { request, raw };
}

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-documents-test-"));
  process.env.NODE_ENV = "test";
  process.env.FIRSTMEASURE_JOB_WORKERS = "0";
  process.env.WORK_SCHEDULER_DISABLED = "1";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  process.env.CRM_STORAGE_ROOT = path.join(storageRoot, "crm");
  process.env.FIRSTMEASURE_STORAGE_ROOT = path.join(storageRoot, "firstmeasure");
  process.env.FIRSTMEASURE_INDEX_DB_PATH = path.join(storageRoot, "firstmeasure", "projects_index.sqlite");
  process.env.PRICEBOOK_STORAGE_ROOT = path.join(storageRoot, "pricebook");
  process.env.EMAIL_OUTBOUND_DISABLED = "1";
  process.env.V1_LOG_LEVEL = "error";

  const { buildApp } = await import("../src/app.js");
  app = await buildApp();
  // The documents API is mounted centrally by the integrator in src/app.ts;
  // until that lands the test registers the plugin itself.
  const appSource = await readFile(new URL("../src/app.ts", import.meta.url), "utf8").catch(() => "");
  const alreadyMounted = appSource.includes("registerDocumentsApi");
  if (!alreadyMounted) {
    const { registerDocumentsApi } = await import("../documents/api.js");
    await app.register(registerDocumentsApi, { prefix: "/v1/documents" });
  }
  await app.ready();
});

after(async () => {
  if (app) await app.close();
  await closePlatformFixtureStores();
  if (storageRoot) {
    try {
      await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error: any) {
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
    }
  }
});

/**
 * Document payments charge through the processor; nothing is recorded as paid
 * without one. Tests that pay a document board the in-process simulator and
 * pay with one of its card tokens.
 */
async function readyToTakePayments(orgId: string) {
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "platform.money": true, "money.take_payment": true, "money.merchant_processing": true }
  });
  const { upsertMerchantConfig } = await import("../payments/merchant_config.js");
  await upsertMerchantConfig(orgId, {
    provider: "mock",
    forward: { account_id: "acct_mock_documents", boarding_status: "APPROVED", processing_enabled: true }
  }, { skipFlag: true });
  const { createMockAdapter } = await import("../payments/providers/mock.js");
  const intent = await createMockAdapter(orgId).createPaymentMethodIntent({
    type: "card",
    card: { number: "4242424242424242", exp_month: 12, exp_year: 2032, cvc: "123" }
  });
  return intent.payment_method_id;
}

async function registerOrg(client: ReturnType<typeof createSessionClient>) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const data = await client.request("POST", "/v1/platform/auth/register", {
    phone: nextTestPhone(),
    email: `owner-${suffix}@example.test`,
    password: "correct horse battery staple",
    name: "Owner User",
    company: "Documents Test Org",
    organization_id: `org_documents_${suffix}`
  });
  await enableExpandedPlatformFixture(data.organization.id);
  const orgId = data.organization.id as string;
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: {
      "platform.documents": true,
      "documents.templates_studio": true,
      "documents.workflow_authoring": true,
      "documents.theme_authoring": true,
      "documents.advanced_definition_editing": true,
      "documents.custom_folders": true,
      "documents.designer_profile": true,
      "documents.esign": true,
      "documents.payments": true,
      "documents.agent": true,
      "documents.ingestion": true,
      "platform.customer_portal": true,
      "customer_portal.payments": true,
      "platform.money": true,
      "money.take_payment": true
    }
  });
  return { orgId };
}

async function createProject(client: ReturnType<typeof createSessionClient>, orgId: string, projectId: string) {
  await client.request("PUT", `/v1/platform/organizations/${orgId}/projects/${projectId}`, {
    data: {
      id: projectId,
      address: "100 Document Lane",
      title: "Jane Homeowner",
      project_type: "residential",
      photos: []
    },
    metadata: { kind: "platform_project" }
  });
  await putProjectContacts(client, orgId, projectId, [{ name: "Jane Homeowner", email: "jane@example.test", phone: "555-111-2222" }]);
}

const SCOPE_ITEMS = [
  { id: "item_roof", name: "Roof replacement", description: "Tear-off and re-shingle", quantity: 1, unit: "job", unit_price: 12500 },
  { id: "item_gutter", name: "Gutter guards", description: "Leaf protection", quantity: 2, unit: "run", unit_price: 500 }
];

function findWidgetRows(widgetData: Record<string, any>) {
  for (const value of Object.values(widgetData || {})) {
    if (value && typeof value === "object" && Array.isArray((value as any).rows)) {
      return value as any;
    }
  }
  return null;
}

function walkDefinitionNodes(definition: any, visit: (node: any) => void) {
  const visitNode = (node: any) => {
    if (!node || typeof node !== "object") return;
    visit(node);
    for (const child of Array.isArray(node.children) ? node.children : []) visitNode(child);
  };
  for (const page of Array.isArray(definition?.pages) ? definition.pages : []) {
    for (const child of Array.isArray(page.children) ? page.children : []) visitNode(child);
  }
}

function findNodeByType(definition: any, type: string) {
  let found: any = null;
  walkDefinitionNodes(definition, (node) => {
    if (!found && node.type === type) found = node;
  });
  return found;
}

/** First repeater stamping the given component (documents can carry several). */
function findRepeaterFor(definition: any, component: string) {
  let found: any = null;
  walkDefinitionNodes(definition, (node) => {
    if (!found && node.type === "repeater" && node.props?.component === component) found = node;
  });
  return found;
}

/** Per-block joined text (runs concatenated), for glyph+label assertions. */
// The generic cover / details / pricing / signature proposal layout, with the
// seeded pricing adjustments. It is no longer in an organization's library;
// the kitchen remodel scope issues it by id, and so do the tests of the
// engine behavior it exercises.
const GENERIC_PROPOSAL = "tpl_kitchen_estimate";
const RETIRED_TEMPLATES = ["tpl_proposal_default", "tpl_one_page_legal", "tpl_three_option_proposal", "tpl_roofing_good_better_best_workflow", "tpl_kitchen_estimate", "tpl_kitchen_selections", "tpl_same_day_service_authorization"];
const SALES_TEMPLATES = ["tpl_instant_roofing_detailed", "tpl_instant_roofing_onepage", "tpl_instant_roofing_options", "tpl_instant_roofing_gutters"];

function collectBlockTexts(definition: any): string[] {
  const texts: string[] = [];
  walkDefinitionNodes(definition, (node) => {
    if (node.type !== "text") return;
    for (const block of Array.isArray(node.props?.blocks) ? node.props.blocks : []) {
      texts.push((Array.isArray(block.runs) ? block.runs : []).map((run: any) => run.text ?? "").join(""));
    }
  });
  return texts;
}

function collectTextRuns(definition: any): string[] {
  const texts: string[] = [];
  walkDefinitionNodes(definition, (node) => {
    if (node.type !== "text") return;
    for (const block of Array.isArray(node.props?.blocks) ? node.props.blocks : []) {
      for (const run of Array.isArray(block.runs) ? block.runs : []) {
        if (typeof run.text === "string") texts.push(run.text);
      }
    }
  });
  return texts;
}

test("document capability boundaries gate APIs and mark unavailable catalog elements disabled", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);

  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: {
      "documents.workflow_authoring": false,
      "documents.theme_authoring": false,
      "documents.esign": false,
      "documents.payments": false,
      "documents.ingestion": false,
      "documents.enabled_types": "invoice"
    }
  });

  const catalog = await client.request("GET", `/v1/documents/organizations/${orgId}/catalog`);
  assert.deepEqual(catalog.types.map((entry: any) => entry.id), ["invoice"]);
  assert.equal(catalog.widgets.find((entry: any) => entry.id === "doc.signature")?.disabled, true);
  assert.equal(catalog.widgets.filter((entry: any) => entry.id === "doc.pay_now" || entry.id === "doc.payment_schedule").every((entry: any) => entry.disabled === true), true);
  assert.equal(catalog.item_kinds.filter((entry: any) => entry.id === "signature" || entry.id === "payment").every((entry: any) => entry.disabled === true), true);
  assert.equal(catalog.sources.filter((entry: any) => String(entry.id).startsWith("payments.")).every((entry: any) => entry.disabled === true), true);

  const workflowDenied = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows`, {});
  assert.equal(workflowDenied.statusCode, 403);
  const themeDenied = await client.raw("POST", `/v1/documents/organizations/${orgId}/themes`, {});
  assert.equal(themeDenied.statusCode, 403);
  const ingestionDenied = await client.raw("POST", `/v1/documents/organizations/${orgId}/documents/ingest`, {});
  assert.equal(ingestionDenied.statusCode, 403);

  await createProject(client, orgId, "project_capability_boundaries");
  const typeDenied = await client.raw("POST", `/v1/documents/organizations/${orgId}/projects/project_capability_boundaries/documents`, {
    document_type: "proposal"
  });
  assert.equal(typeDenied.statusCode, 403);

  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, { values: { "platform.documents": false } });
  const appDenied = await client.raw("GET", `/v1/documents/organizations/${orgId}/catalog`);
  assert.equal(appDenied.statusCode, 403);
});

test("presets seed on first list: three themes and three showcase templates that validate", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);

  const themes = await client.request("GET", `/v1/documents/organizations/${orgId}/themes`);
  const themeIds = themes.themes.map((theme: any) => theme.id);
  for (const id of ["thm_margin", "thm_triangles", "thm_clean"]) {
    assert.ok(themeIds.includes(id), `seeded theme ${id} is present`);
  }

  const templates = await client.request("GET", `/v1/documents/organizations/${orgId}/templates`);
  const templateIds = templates.templates.map((template: any) => template.id);
  for (const id of [...SALES_TEMPLATES, "tpl_invoice_default", "tpl_change_order_default", "tpl_roofing_completion_certificate"]) {
    assert.ok(templateIds.includes(id), `seeded template ${id} is present`);
  }

  const { FMDocModel } = await import("../documents/schemas.js");
  for (const id of [...SALES_TEMPLATES, "tpl_invoice_default", "tpl_change_order_default", "tpl_roofing_completion_certificate"]) {
    const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/${id}`);
    assert.ok(detail.template.definition, `${id} has a published definition`);
    const result = FMDocModel.validateDocument(detail.template.definition);
    assert.ok(result.ok, `${id} definition validates: ${JSON.stringify(result.errors.slice(0, 3))}`);
    assert.ok(Number(detail.template.current_version) >= 1, `${id} has current_version >= 1`);
  }

  for (const id of ["tpl_roofing_selection_to_document", "tpl_roofing_signature_payment", "tpl_roofing_good_better_best_document", ...RETIRED_TEMPLATES]) {
    assert.ok(!templateIds.includes(id), `retired preset ${id} is no longer seeded`);
  }

  // Seeded pages hold one body region fitted to the page style's margins;
  // content inside it carries no page coordinates.
  const proposalPreset = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/tpl_instant_roofing_detailed`);
  for (const page of proposalPreset.template.definition.pages) {
    assert.equal(page.children.length, 1, `${page.name} has a single body region`);
    const region = page.children[0];
    assert.equal(region.props.page_region, "body");
    assert.deepEqual(
      { x: region.frame.x, w: region.frame.w },
      { x: 104, w: 460 },
      "proposal pages sit inside the Margin style's safe area"
    );
    assert.ok(region.children.every((node: any) => node.frame.x === 0 && node.frame.y === 0), `${page.name} content flows inside the region`);
  }
  const cleanTheme = (await client.request("GET", `/v1/documents/organizations/${orgId}/themes/thm_clean`)).theme.definition;
  // The style lays the page out when it renders: the template's own frame gives way to the style's margins,
  // widened where its artwork (Clean's header bar) claims the top.
  const refit: any = FMDocModel.applyThemeLayout(proposalPreset.template.definition, cleanTheme);
  assert.deepEqual(
    { x: refit.pages[1].children[0].frame.x, y: refit.pages[1].children[0].frame.y, w: refit.pages[1].children[0].frame.w },
    { x: 48, y: 80, w: 516 },
    "another page style lays the body region out in its margins"
  );

  const catalog = await client.request("GET", `/v1/documents/organizations/${orgId}/catalog`);
  const widgetIds = catalog.widgets.map((widget: any) => widget.id);
  for (const id of ["doc.line_items", "doc.payment_schedule", "doc.pay_now", "doc.signature", "doc.form_field", "doc.workflow_field", "doc.choice_group", "doc.qr", "doc.photo", "doc.photo_grid", "doc.page_number", "doc.video"]) {
    assert.ok(widgetIds.includes(id), `catalog lists ${id}`);
  }
  assert.ok(catalog.types.some((type: any) => type.id === "proposal"), "catalog lists the proposal type");
  assert.ok(catalog.types.some((type: any) => type.id === "completion_certificate"), "catalog lists the completion certificate type");
  assert.ok(catalog.fonts.includes("Montserrat") && catalog.fonts.length === 8, "catalog lists the 8 font families");

  // Workflow layer additions: seeded workflows + item kinds + named sources.
  for (const id of ["wfl_instant_roofing_detailed", "wfl_instant_roofing_onepage", "wfl_instant_roofing_options", "wfl_instant_roofing_gutters", "wfl_roofing_completion_signoff"]) {
    assert.ok(catalog.workflows.some((workflow: any) => workflow.id === id), `catalog lists seeded workflow ${id}`);
  }
  for (const id of ["wfl_roofing_proposal_intake", "wfl_one_page_legal", "wfl_three_option_proposal", "wfl_roofing_customer_workflow", "wfl_kitchen_selections", "wfl_same_day_service_field"]) {
    assert.ok(!catalog.workflows.some((workflow: any) => workflow.id === id), `retired workflow ${id} is no longer seeded`);
  }
  for (const id of ["text", "select", "measurements", "piece_picker", "piece_select", "line_items_review", "choice_group", "content_blocks", "review", "signature", "payment"]) {
    assert.ok(catalog.item_kinds.some((kind: any) => kind.id === id), `catalog lists item kind ${id}`);
  }
  for (const id of ["measurements.project", "pricebook.category", "materials.order_lines", "payments.obligations"]) {
    assert.ok(catalog.sources.some((source: any) => source.id === id), `catalog lists source ${id}`);
  }
  const proposalType = catalog.types.find((type: any) => type.id === "proposal");
  assert.ok(!proposalType.default_workflow_id, "each proposal template pins its own workflow; the type names none");
});

test("template create, publish, version listing, and optimistic publish conflict", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const { FMDocModel } = await import("../documents/schemas.js");

  const definition = FMDocModel.createDocument({ first_page_role: "body" });
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/templates`, {
    id: "tpl_custom_test",
    name: "Custom Template",
    document_type: "generic",
    definition
  });
  assert.equal(created.template.id, "tpl_custom_test");
  assert.equal(Number(created.template.current_version), 1, "create with definition publishes v1");

  const republished = await client.request("POST", `/v1/documents/organizations/${orgId}/templates/tpl_custom_test/publish`, {
    definition,
    expected_version: 1
  });
  assert.equal(Number(republished.template.current_version), 2, "publish bumps current_version");

  const versions = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/tpl_custom_test/versions`);
  assert.equal(versions.count, 2, "both immutable versions are listed");
  assert.ok(versions.versions.every((version: any) => version.checksum), "versions carry checksums");

  const conflict = await client.raw("POST", `/v1/documents/organizations/${orgId}/templates/tpl_custom_test/publish`, {
    definition,
    expected_version: 1
  });
  assert.equal(conflict.statusCode, 409, "stale expected_version publish is rejected");
});

test("templates with disabled payment elements still publish and launch with those elements annotated", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const { FMDocModel } = await import("../documents/schemas.js");
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, { values: { "documents.payments": false } });

  const definition: any = FMDocModel.createDocument({ first_page_role: "body" });
  const payNow: any = FMDocModel.createNode("widget", { frame: { x: 48, y: 80, w: 260, h: 120 } });
  payNow.props.widget = "doc.pay_now@1";
  payNow.props.config = { output_key: "payment" };
  definition.pages[0].children.push(payNow);
  definition.outputs.payment = { type: "payment", required: true, label: "Payment" };

  const template = await client.request("POST", `/v1/documents/organizations/${orgId}/templates`, {
    id: "tpl_disabled_payment",
    name: "Payment template",
    document_type: "generic",
    definition
  });
  assert.equal(Number(template.template.current_version), 1);
  await createProject(client, orgId, "project_disabled_payment");
  const launched = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/project_disabled_payment/documents`, {
    document_type: "generic",
    template_id: "tpl_disabled_payment"
  });
  assert.equal(launched.document.output_defs.payment.disabled, true);
  assert.deepEqual(launched.missing_params, []);
  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${launched.document.id}/resolve`, {});
  const node = resolved.resolved_definition.pages[0].children.find((entry: any) => entry.props?.widget === "doc.pay_now@1");
  assert.equal(node.props.disabled, true);
  assert.equal(node.props.disabled_capability, "documents.payments");
});

test("Kitchen finish selections workflow can be copied while document payments are disabled", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  await (await import("../documents/library-copies.js")).ensureLibraryTemplate(orgId, "tpl_kitchen_selections");
  const seeded = await client.request("GET", `/v1/documents/organizations/${orgId}/workflows/wfl_kitchen_selections`);
  assert.equal(seeded.workflow.name, "Kitchen finish selections");
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, { values: { "documents.payments": false } });
  const copied = await client.request("POST", `/v1/documents/organizations/${orgId}/workflows`, {
    name: "Kitchen finish selections copy",
    definition: seeded.workflow.definition
  });
  assert.equal(Number(copied.workflow.current_version), 1);
  assert.equal(copied.workflow.name, "Kitchen finish selections copy");
});

test("new and seeded Doc Studio themes snapshot the company palette and document font", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const palette = ["#123456", "#234567", "#345678", "#456789", "#56789A", "#6789AB"];
  await client.request("PUT", `/v1/platform/organizations/${orgId}/branch/default/modules/presentation_style`, {
    data: {
      branding: { colors: { primary: palette[0], secondary: palette[1], accent: palette[0], palette } },
      proposal_defaults: { font_family: "Poppins" }
    }
  });

  // The automatically-created presets use a creation-time snapshot too.
  const listedThemes = await client.request("GET", `/v1/documents/organizations/${orgId}/themes`);
  assert.ok(listedThemes.themes.every((theme: any) => theme.definition?.tokens), "theme list carries current definitions for accurate Doc Studio cards");
  const preset = await client.request("GET", `/v1/documents/organizations/${orgId}/themes/thm_margin`);
  assert.equal(preset.theme.definition.tokens.colors.primary, palette[0]);
  assert.equal(preset.theme.definition.tokens.colors.secondary, palette[1]);
  assert.equal(preset.theme.definition.tokens.colors.accent, palette[1]);
  assert.deepEqual(
    palette.map((_, index) => preset.theme.definition.tokens.colors[`palette_${index + 1}`]),
    palette,
    "all six company palette colors are available as theme tokens"
  );
  assert.equal(preset.theme.definition.tokens.fonts.display, "Poppins");
  assert.equal(preset.theme.definition.tokens.fonts.body, "Poppins");
  assert.deepEqual(
    preset.theme.definition.page_masters[0].content_inset,
    { top: 48, left: 104, right: 48, bottom: 48 },
    "margin preset reserves extra room beyond its left rail"
  );
  const trianglesPreset = await client.request("GET", `/v1/documents/organizations/${orgId}/themes/thm_triangles`);
  assert.deepEqual(
    trianglesPreset.theme.definition.page_masters.find((master: any) => master.match?.role === "*").content_inset,
    { top: 104, left: 64, right: 64, bottom: 104 },
    "triangle body pages reserve a larger safe area on every side"
  );

  await client.request("PUT", `/v1/platform/organizations/${orgId}/branch/default/modules/presentation_style`, {
    data: {
      branding: { colors: { primary: palette[0], secondary: palette[1], accent: palette[0], palette }, typography: { document_font_family: "Lato" } },
      proposal_defaults: { font_family: "Poppins" }
    }
  });

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/themes`, {
    id: "thm_company_defaults_test",
    name: "Company defaults",
    definition: {
      tokens: {
        colors: { primary: "#FFFFFF", accent: "#EEEEEE", text: "#111827" },
        fonts: { display: "Inter", body: "Inter" }
      },
      page_masters: [],
      type_styles: {},
      widget_skins: {}
    }
  });
  const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/themes/${created.theme.id}`);
  assert.equal(detail.theme.definition.tokens.colors.primary, palette[0]);
  assert.equal(detail.theme.definition.tokens.colors.accent, palette[1]);
  assert.equal(detail.theme.definition.tokens.fonts.display, "Lato", "the saved Brand Kit font takes precedence for new themes");
  assert.equal(detail.theme.definition.tokens.fonts.body, "Lato");

  const cloned = await client.request("POST", `/v1/documents/organizations/${orgId}/themes`, {
    id: "thm_exact_clone_test",
    name: "Exact clone",
    definition: detail.theme.definition,
    use_company_defaults: false
  });
  const clonedDetail = await client.request("GET", `/v1/documents/organizations/${orgId}/themes/${cloned.theme.id}`);
  assert.deepEqual(clonedDetail.theme.definition, detail.theme.definition, "theme duplication preserves the source definition exactly");

  // Publishing edits does not re-apply Company Settings; themes remain freeform.
  const editedDefinition = structuredClone(detail.theme.definition);
  editedDefinition.tokens.colors.primary = "#ABCDEF";
  editedDefinition.tokens.fonts.display = "Lato";
  await client.request("POST", `/v1/documents/organizations/${orgId}/themes/${created.theme.id}/publish`, {
    definition: editedDefinition,
    expected_version: 1
  });
  const edited = await client.request("GET", `/v1/documents/organizations/${orgId}/themes/${created.theme.id}`);
  assert.equal(edited.theme.definition.tokens.colors.primary, "#ABCDEF");
  assert.equal(edited.theme.definition.tokens.fonts.display, "Lato");
});

test("explicit Blank opts out of a type default and resolves a word-processing scaffold", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_blank_document_test";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    template_id: null,
    workflow_id: null,
    title: "Test"
  });
  assert.equal(created.document.template_ref, null, "Blank does not silently select the proposal default template");

  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/resolve`, {});
  assert.equal(resolved.resolved_definition.settings.paper.size, "letter");
  assert.equal(resolved.resolved_definition.chains.body.auto_pages, true);
  assert.deepEqual(resolved.resolved_definition.pages[0].children.map((node: any) => node.props.page_region), ["header", "body", "footer"]);
});

test("roofing sign-and-pay template applies its percentage schedule to preview and payment", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_template_percentage_schedule";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    template_id: GENERIC_PROPOSAL,
    workflow_id: null,
    title: "Percentage Schedule Agreement",
    params: {
      customer: { name: "Schedule Customer", email: "schedule@example.test" },
      scope_items: SCOPE_ITEMS,
      tax_percent: 0
    }
  });
  assert.deepEqual(
    created.document.params.payment_schedule.map((row: any) => [row.label, row.percent, row.due_rule]),
    [["Deposit", 30, "on_signature"], ["Final payment", 70, "project_completion"]],
    "the published template default is copied onto the instance"
  );

  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/resolve`, {});
  const widgets = Object.values(resolved.widget_data || {}) as any[];
  const payNow = widgets.find((value) => Number(value?.amount_due_cents || 0) > 0);
  const schedule = widgets.find((value) => Array.isArray(value?.rows) && value.rows.some((row: any) => /deposit/i.test(row.label)));
  assert.equal(payNow?.amount_due_cents, 405000, "Pay resolves the 30% deposit instead of zero");
  assert.equal(schedule?.rows.find((row: any) => /deposit/i.test(row.label))?.amount_cents, 405000);

  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/issue`, {});
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/send`, {
    recipients: [{ name: "Schedule Customer", email: "schedule@example.test", role: "customer" }]
  });
  const unpaid = await client.raw("POST", `/v1/documents/public/${sent.snapshot.public_token}/outputs/deposit_payment`, {
    value: { payment_method: "ach", amount_cents: 0 },
    evidence: { timezone: "America/Los_Angeles", locale: "en-US" }
  });
  assert.equal(unpaid.statusCode, 409, "without payment setup nothing is recorded as paid");
  const token = await readyToTakePayments(orgId);
  const paid = await client.request("POST", `/v1/documents/public/${sent.snapshot.public_token}/outputs/deposit_payment`, {
    value: { payment_method: "card", amount_cents: 0, payment_method_id: token },
    evidence: { timezone: "America/Los_Angeles", locale: "en-US" }
  });
  assert.equal(paid.snapshot.outputs.deposit_payment.amount_cents, 405000, "server charges the scheduled percentage amount");
  assert.ok(paid.snapshot.outputs.deposit_payment.payment_id, "payment produces a transaction record");
});

test("document lifecycle: create → resolve (bindings + widget data) → overrides survive republish → send → public sign/pay → locked", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_documents_test";
  await createProject(client, orgId, projectId);

  // Org branding colors: seeded themes must pick these up instead of the
  // hardcoded fallback palette (branch presentation_style layers over org
  // branding exactly like proposals/invoices).
  await client.request("PUT", `/v1/platform/organizations/${orgId}/branch/default/modules/presentation_style`, {
    data: { branding: { colors: { primary: "#C83232", secondary: "#F4B7B2" } } }
  });

  // --- create from the seeded proposal template with params -----------------
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    template_id: GENERIC_PROPOSAL,
    title: "Roof Replacement Proposal",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: SCOPE_ITEMS,
      deposit_cents: 250000,
      tax_percent: 7,
      payment_schedule: [
        { label: "Deposit", amount_cents: 250000, due_rule: "at_signing" },
        { label: "Final payment", amount_cents: 1194500, due_rule: "on_completion" }
      ]
    }
  });
  const documentId = created.document.id as string;
  assert.equal(created.document.status, "draft");
  assert.equal(created.document.template_ref.template_id, GENERIC_PROPOSAL);
  assert.deepEqual(created.missing_params, [], "required params satisfied at create");

  // --- resolve: bindings applied + repeater instances + computed totals -----
  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  const resolvedJson = JSON.stringify(resolved.resolved_definition);
  assert.ok(resolvedJson.includes("Jane Homeowner"), "customer binding resolved into the document text");
  const textRuns = collectTextRuns(resolved.resolved_definition);
  assert.ok(textRuns.length > 0, "resolved definition carries text runs");
  assert.ok(textRuns.every((text) => !text.includes("{{")), "no unresolved tokens remain in text runs");
  assert.ok(Array.isArray(resolved.resolved_definition.pages) && resolved.resolved_definition.pages.length >= 4, "proposal template has cover/pricing/signature/fine print pages");

  // The pricing page migrated from the doc.line_items widget to a repeater
  // over li_row component instances (spec §3.4). (findRepeaterFor: the
  // Project details content-blocks repeater now precedes it in page order.)
  const repeater = findRepeaterFor(resolved.resolved_definition, "li_row");
  assert.ok(repeater, "pricing page uses a repeater");
  assert.equal(repeater.children.length, 2, "one resolved instance per scope item");
  assert.equal(repeater.props.resolved_count, 2, "repeater records its resolved count");
  assert.ok(repeater.children.every((child: any) => child.component === "li_row"), "instances carry the component marker");
  assert.ok(repeater.children.every((child: any) => typeof child.repeater_index === "number"), "instances carry repeater_index");
  const instancesJson = JSON.stringify(repeater.children);
  assert.ok(instancesJson.includes("$12,500.00"), "row amount = quantity * unit_price rendered as money");
  assert.ok(instancesJson.includes("$1,000.00"), "second row amount rendered as money");
  assert.equal(repeater.props.break_rules.repeat_header, true, "repeater keeps its break rules");
  assert.ok(resolvedJson.includes("\"component\":\"li_header\""), "header resolves as a li_header component instance");
  assert.ok(resolvedJson.includes("\"component\":\"li_totals\""), "totals resolve as a li_totals component instance");

  // doc.computed totals from params.scope_items + params.tax_percent.
  const computed = resolved.resolved_definition.computed_values;
  assert.equal(computed.subtotal_cents, 1350000, "computed subtotal from enriched scope items");
  assert.equal(computed.tax_cents, Math.round(1350000 * 0.07), "computed tax");
  assert.equal(computed.total_cents, 1350000 + Math.round(1350000 * 0.07), "computed total");
  assert.ok(resolvedJson.includes("$14,445.00"), "totals component renders the computed total");

  // Widget resolvers still run for behavior widgets (payment schedule).
  const scheduleData = findWidgetRows(resolved.widget_data);
  assert.ok(scheduleData, "payment schedule widget data resolved");
  assert.ok(Object.keys(resolved.theme_vars).length > 0, "theme variables resolved");

  // Theme vars derive from org branding: primary AND secondary.
  assert.equal(resolved.theme_vars["--fm-color-primary"], "#C83232", "primary comes from org branding");
  assert.equal(resolved.theme_vars["--fm-primary"], "#C83232", "primary alias matches org branding");
  assert.equal(resolved.theme_vars["--fm-color-accent"], "#F4B7B2", "accent comes from org secondary branding");
  assert.equal(resolved.theme_vars["--fm-color-secondary"], "#F4B7B2", "secondary comes from org branding");

  // Font vars carry full fallback stacks, never bare family names.
  assert.ok(resolved.theme_vars["--fm-font-display"].includes("Montserrat"), "display font keeps its family");
  assert.ok(resolved.theme_vars["--fm-font-display"].includes(","), "display font var is a fallback stack");
  assert.ok(resolved.theme_vars["--fm-body-font"].includes(","), "body font alias is a fallback stack");

  // Cover renders real names: customer (prepared for) and org (prepared by).
  assert.ok(resolvedJson.includes("Documents Test Org"), "org name binding resolved into the cover");

  // --- instance overrides survive a template republish ----------------------
  const templateDetail = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/${GENERIC_PROPOSAL}`);
  const coverNodes = templateDetail.template.definition.pages[0].children[0].children as any[];
  const textNode = coverNodes.find((node) => node.type === "text");
  assert.ok(textNode, "cover page has a text node to override");
  await client.request("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    overrides: [{ op: "node.set", node_id: textNode.id, prop: "props.blocks.0.runs.0.text", value: "OVERRIDDEN_COVER_TEXT" }]
  });
  const afterOverride = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  assert.ok(JSON.stringify(afterOverride.resolved_definition).includes("OVERRIDDEN_COVER_TEXT"), "override applies");

  await client.request("POST", `/v1/documents/organizations/${orgId}/templates/${GENERIC_PROPOSAL}/publish`, {
    definition: templateDetail.template.definition,
    expected_version: Number(templateDetail.template.current_version)
  });
  const afterRepublish = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  assert.ok(JSON.stringify(afterRepublish.resolved_definition).includes("OVERRIDDEN_COVER_TEXT"),
    "override survives template republish (instance stays pinned to its version)");

  // --- issue + send: snapshot + public token --------------------------------
  const issued = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/issue`, {});
  assert.equal(issued.document.status, "issued");
  assert.deepEqual(issued.missing_params, []);

  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test", role: "customer" }]
  });
  assert.equal(sent.document.status, "sent");
  const token = (sent.signing?.invitations.find((i: any) => i.signer_id === "customer")?.token || sent.snapshot.public_token) as string;
  assert.ok(token, "send created a public token");
  assert.equal(sent.document.delivery.current_snapshot_id, sent.snapshot.id);
  assert.equal(sent.snapshot.locked, true, "snapshot is frozen");

  const snapshots = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/snapshots`);
  assert.equal(snapshots.count, 1);

  // --- public GET + view ----------------------------------------------------
  const publicView = await client.request("GET", `/v1/documents/public/${token}`);
  assert.equal(publicView.document.id, documentId);
  assert.equal(publicView.document.document_type, "proposal");
  assert.ok(publicView.snapshot.resolved_definition.pages.length >= 4, "public snapshot carries the frozen definition");
  assert.ok(findWidgetRows(publicView.snapshot.widget_data), "public snapshot carries frozen widget data");
  const frozenRepeater = findRepeaterFor(publicView.snapshot.resolved_definition, "li_row");
  assert.ok(frozenRepeater && frozenRepeater.children.length === 2, "frozen snapshot carries the expanded repeater instances");

  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "documents.esign": false, "documents.payments": false }
  });
  const disabledPublicView = await client.request("GET", `/v1/documents/public/${token}`);
  const disabledWidgets: string[] = [];
  walkDefinitionNodes(disabledPublicView.snapshot.resolved_definition, (node) => {
    const widget = String(node?.props?.widget || node?.props?.widget_id || "").split("@")[0];
    if (widget) disabledWidgets.push(widget);
  });
  assert.equal(disabledWidgets.includes("doc.signature"), true, "disabled e-signature widgets remain visible in existing public snapshots");
  assert.equal(disabledWidgets.includes("doc.pay_now"), true, "disabled payment widgets remain visible in existing public snapshots");
  assert.equal(Object.values(disabledPublicView.snapshot.output_defs).filter((def: any) => def?.type === "signature" || def?.type === "payment").every((def: any) => def?.disabled === true), true);
  const disabledSignature = await client.raw("POST", `/v1/documents/public/${token}/outputs/sig_customer`, {
    value: { type: "typed", text: "Jane Homeowner", signer_name: "Jane Homeowner" }
  });
  assert.equal(disabledSignature.statusCode, 403, "public signature collection stops when e-sign is disabled");
  const disabledPayment = await client.raw("POST", `/v1/documents/public/${token}/outputs/deposit_payment`, {
    value: { method: "card" }
  });
  assert.equal(disabledPayment.statusCode, 403, "public document payments stop when payments are disabled");
  const disabledPricing = await client.raw("POST", `/v1/documents/public/${token}/pricing`, { checkout: { payment_method: "card" } });
  assert.equal(disabledPricing.statusCode, 403, "document checkout pricing stops when payments are disabled");
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "documents.esign": true, "documents.payments": true }
  });

  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "customer_portal.payments": false }
  });
  const portalPaymentsOff = await client.request("GET", `/v1/documents/public/${token}`);
  assert.equal(Object.values(portalPaymentsOff.snapshot.output_defs).filter((def: any) => def?.type === "payment").every((def: any) => def?.disabled === true), true,
    "portal payment requirements remain visible but disabled while customer-portal payments are disabled");
  const portalPaymentDenied = await client.raw("POST", `/v1/documents/public/${token}/outputs/deposit_payment`, {
    value: { method: "card" }
  });
  assert.equal(portalPaymentDenied.statusCode, 403);
  await (await operatorFixtureClient(app, orgId)).request("PUT", `/v1/platform/organizations/${orgId}/capabilities`, {
    values: { "customer_portal.payments": true }
  });

  const viewed = await client.request("POST", `/v1/documents/public/${token}/view`, { session_id: "sess_1" });
  assert.equal(viewed.document.status, "viewed");

  // --- signature output → signed (not completed: deposit gate) --------------
  const signedResult = await client.request("POST", `/v1/documents/public/${token}/outputs/sig_customer`, {
    ...(await signingConsent(client, token)),
    value: { type: "typed", text: "Jane Homeowner", signer_name: "Jane Homeowner", style: "style-classic" },
    evidence: { timezone: "America/Los_Angeles", locale: "en-US" }
  });
  assert.equal(signedResult.document.status, "signed", "signature satisfies the required signature output");

  const afterSign = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  assert.equal(afterSign.document.status, "signed");
  assert.ok(afterSign.document.outputs.sig_customer.signed_at, "signature value records signed_at");
  assert.ok(afterSign.document.outputs.sig_customer.receipt_id, "signature value references immutable evidence");

  // unknown output key is rejected
  const unknownOutput = await client.raw("POST", `/v1/documents/public/${token}/outputs/not_a_real_output`, { value: 1 });
  assert.equal(unknownOutput.statusCode, 400);

  // --- required-output gating: completed only after the payment output ------
  const events1 = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/events`);
  const types1 = events1.events.map((event: any) => event.type);
  assert.ok(types1.includes("document.sent"), "document.sent event appended");
  assert.ok(types1.includes("document.viewed"), "document.viewed event appended");
  assert.ok(types1.includes("document.output.recorded"), "output.recorded event appended");
  assert.ok(types1.includes("document.signed"), "document.signed event appended");
  assert.ok(!types1.includes("document.completed"), "not completed before the deposit payment output");

  const intentOnlyPayment = await client.raw("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/outputs/deposit_payment`, {
    value: { intent: "pay", amount_cents: 250000 }
  });
  assert.equal(intentOnlyPayment.statusCode, 400, "opening checkout does not count as a completed payment");

  const lifecycleToken = await readyToTakePayments(orgId);
  const paid = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/outputs/deposit_payment`, {
    value: { amount_cents: 250000, method: "card", reference: "pay_test_1", payment_method_id: lifecycleToken }
  });
  assert.equal(paid.status, "completed", "payment output completes the document");

  const events2 = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/events`);
  const types2 = events2.events.map((event: any) => event.type);
  assert.ok(types2.includes("document.payment.received"), "payment.received event appended");
  assert.ok(types2.includes("document.completed"), "document.completed event appended");

  // --- signed/completed instances are locked --------------------------------
  const lockedPatch = await client.raw("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    title: "Sneaky edit"
  });
  assert.equal(lockedPatch.statusCode, 409, "PATCH on a signed document is rejected");
  assert.equal(JSON.parse(lockedPatch.body).error, "document_locked_signed");

  // explicit void is still allowed on a locked document
  const voided = await client.request("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    status: "void"
  });
  assert.equal(voided.document.status, "void");
});

test("documents without a required template param stay draft with missing_params", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_missing_params";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    template_id: GENERIC_PROPOSAL,
    title: "Empty Proposal"
  });
  assert.ok(created.missing_params.includes("scope_items"), "scope_items reported missing");

  const issued = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/issue`, {});
  assert.ok(issued.missing_params.includes("scope_items"), "issue reports missing params");
  assert.equal(issued.document.status, "draft", "status stays draft until required params resolve");

  // No explicit params.customer: the cover binding falls back to the primary
  // project contact through the top-level customer scope entity.
  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/resolve`, {});
  assert.ok(JSON.stringify(resolved.resolved_definition).includes("Jane Homeowner"),
    "prepared-for binding falls back to the project contact name");
});

test("ingest stores the upload and creates a needs_review instance with extraction stubbed", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_ingest";
  await createProject(client, orgId, projectId);

  const pdfBytes = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n", "ascii");
  const ingested = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/ingest`, {
    file_name: "signed-proposal-2024.pdf",
    content_type: "application/pdf",
    data_base64: pdfBytes.toString("base64"),
    project_id: projectId
  });
  assert.equal(ingested.document.status, "needs_review");
  assert.equal(ingested.document.source, "uploaded");
  assert.equal(ingested.document.document_type, "proposal", "file-name heuristic classified the type");
  assert.ok(ingested.media_id, "upload landed in the media store");
  assert.ok(ingested.document.ingestion.media_id, "instance references the stored media");

  const events = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${ingested.document.id}/events`);
  assert.ok(events.events.some((event: any) => event.type === "document.ingested"), "document.ingested event appended");
});

test("render harness HTML inlines the three libraries and the frozen payload (no browser launched)", async () => {
  const { buildRenderHarnessHtml } = await import("../documents/render.js");
  const { FMDocModel } = await import("../documents/schemas.js");
  const definition = FMDocModel.createDocument({ first_page_role: "body" });
  const html = await buildRenderHarnessHtml({
    resolved_definition: definition as any,
    theme: { tokens: { colors: { primary: "#2563EB" } } },
    themeContext: { branding: {}, overrides: {} },
    widgetData: { node_test: { rows: [] } },
    scope: { params: { marker_param: "HARNESS_MARKER_VALUE" }, outputs: {} },
    title: "Harness Test"
  });
  assert.ok(html.startsWith("<!doctype html>"), "harness is a complete html document");
  assert.ok(html.includes("FMDocModel"), "doc-model library inlined");
  assert.ok(html.includes("FMDocRenderer.render"), "renderer boot call present");
  assert.ok(html.includes("FMDocWidgets"), "doc-widgets library inlined");
  assert.ok(html.includes("fmdoc-payload"), "payload script tag present");
  assert.ok(html.includes("HARNESS_MARKER_VALUE"), "scope payload injected as JSON");
  assert.ok(html.includes("__fmdocReady"), "readiness flag wiring present");
  assert.ok(html.includes("@page"), "print page size rule present");
  assert.ok(!html.includes("</script>Z"), "inline scripts are escaped safely");
});

test("workflow assets: create/publish with kind+writes validation, versioning, publish conflict", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);

  const definition = {
    schema_version: 1,
    name: "Intake test",
    contract: {
      params: { crew_notes: { type: "text" } },
      outputs: { sig: { type: "signature", required: true } }
    },
    steps: [
      {
        id: "st_one",
        title: "Notes",
        items: [{ kind: "text", writes: "params.crew_notes", label: "Crew notes" }]
      },
      {
        id: "st_sign",
        title: "Sign",
        audience: ["internal", "customer"],
        items: [{ kind: "signature", writes: "outputs.sig" }]
      }
    ],
    audiences: { internal: {}, customer: {} }
  };

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/workflows`, {
    id: "wfl_custom_test",
    name: "Intake test",
    definition
  });
  assert.equal(created.workflow.id, "wfl_custom_test");
  assert.equal(Number(created.workflow.current_version), 1, "create with definition publishes v1");

  // unknown item kind is rejected at publish validation
  const badKind = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/publish`, {
    definition: { ...definition, steps: [{ id: "st_bad", items: [{ kind: "not_a_kind", writes: "params.crew_notes" }] }] },
    expected_version: 1
  });
  assert.equal(badKind.statusCode, 400, "unknown item kind rejected");
  assert.ok(JSON.stringify(JSON.parse(badKind.body).issues).includes("Unknown workflow item kind"), "validation names the bad kind");

  // signature items may only write outputs.*
  const badWrites = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/publish`, {
    definition: { ...definition, steps: [{ id: "st_bad", items: [{ kind: "signature", writes: "params.crew_notes" }] }] },
    expected_version: 1
  });
  assert.equal(badWrites.statusCode, 400, "signature writing params.* rejected");

  // writes must target declared contract keys
  const undeclared = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/publish`, {
    definition: { ...definition, steps: [{ id: "st_bad", items: [{ kind: "text", writes: "params.not_declared" }] }] },
    expected_version: 1
  });
  assert.equal(undeclared.statusCode, 400, "undeclared contract param rejected");

  const republished = await client.request("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/publish`, {
    definition,
    expected_version: 1
  });
  assert.equal(Number(republished.workflow.current_version), 2, "publish bumps current_version");

  const versions = await client.request("GET", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/versions`);
  assert.equal(versions.count, 2, "immutable versions listed");
  assert.ok(versions.versions.every((version: any) => version.checksum), "versions carry checksums");

  const conflictResponse = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test/publish`, {
    definition,
    expected_version: 1
  });
  assert.equal(conflictResponse.statusCode, 409, "stale expected_version publish is rejected");

  const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/workflows/wfl_custom_test`);
  assert.equal(detail.workflow.definition.name, "Intake test", "workflow detail returns the current definition");
});

test("instances attach the default workflow; workflow routes serve state and audience-filtered public views", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_workflow_test";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    title: "Workflow Proposal",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: SCOPE_ITEMS,
      tax_percent: 7
    }
  });
  const documentId = created.document.id as string;
  assert.equal(created.document.template_ref.template_id, "tpl_instant_roofing_detailed", "a proposal made by type alone is the itemized roofing proposal");
  assert.equal(created.document.workflow_ref.workflow_id, "wfl_instant_roofing_detailed", "its template's workflow is attached");
  assert.ok(Number(created.document.workflow_ref.version) >= 1, "workflow version pinned at creation");
  assert.equal(created.document.workflow_state.current_step, "measure", "state starts at the first step");
  assert.deepEqual(created.document.workflow_state.completed_steps, []);

  // Internal workflow view: definition + state + contract + resolved sources.
  const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow`);
  assert.equal(detail.workflow.name, "Roof replacement · Itemized proposal");
  assert.deepEqual(detail.workflow.steps.map((step: any) => step.id), ["measure", "details", "items", "terms", "review", "choose", "sign", "pay"]);
  assert.deepEqual(
    detail.workflow.steps.map((step: any) => (step.items || []).map((item: any) => item.kind)),
    [["measurements", "text"], ["content_blocks"], ["line_items_review"], ["payment_schedule"], ["review"], ["choice_group"], ["signature"], ["payment"]],
    "native step kinds: measurements → content_blocks → line_items_review → payment_schedule → review, then the customer's choice_group → signature → payment"
  );
  assert.ok(detail.contract.params.scope_items, "contract params exposed");
  assert.ok(detail.contract.params.scope_pieces, "contract declares the piece selection param");
  assert.ok(detail.contract.outputs.sig_customer, "contract outputs exposed");
  assert.equal(detail.state.current_step, "measure");
  assert.ok(detail.sources && typeof detail.sources === "object", "workflow sources resolved server-side");
  // The customer's choices derive from params.scope_items (options_from
  // "scope_items"), not a detached pricebook-category source — no source rows
  // are expected for it.
  const optionsStep = detail.workflow.steps.find((step: any) => step.id === "choose");
  assert.equal(optionsStep.items[0].options_from, "scope_items", "customer options derive from the scope's choice groups");

  // State updates: complete a step (advances), jump explicitly, reject unknown.
  const advanced = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow/state`, {
    complete_step: "measure"
  });
  assert.equal(advanced.state.current_step, "details", "completing a step advances to the next");
  assert.deepEqual(advanced.state.completed_steps, ["measure"]);
  const jumped = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow/state`, {
    current_step: "review"
  });
  assert.equal(jumped.state.current_step, "review");
  const badStep = await client.raw("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow/state`, {
    current_step: "st_nope"
  });
  assert.equal(badStep.statusCode, 400, "unknown step id rejected");

  // Workflow writes flow through the existing PATCH params route (no second write path).
  await client.request("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    params: { measurements: { roofSquares: 24 } }
  });
  const afterWrite = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  assert.equal(afterWrite.document.params.measurements.roofSquares, 24, "workflow item writes land on instance params");

  // Public: the customer audience sees only its own steps; the salesperson's
  // are internal.
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test" }]
  });
  const token = (sent.signing?.invitations.find((i: any) => i.signer_id === "customer")?.token || sent.snapshot.public_token) as string;
  const publicWorkflow = await client.request("GET", `/v1/documents/public/${token}/workflow`);
  assert.deepEqual(publicWorkflow.workflow.steps.map((step: any) => step.id), ["choose", "sign", "pay"], "internal steps filtered for the portal wizard");
  assert.equal(publicWorkflow.document.id, documentId);
  assert.ok(publicWorkflow.state, "public view includes navigation state");
  assert.equal(publicWorkflow.params.measurements.roofSquares, 24, "public workflow includes bound params for data-driven choices");
  assert.deepEqual(publicWorkflow.outputs, {}, "public workflow includes resumable output state");
  assert.ok(!JSON.stringify(publicWorkflow.workflow.audiences).includes("hide_steps") || !publicWorkflow.workflow.audiences.internal, "internal audience config not leaked");

  // Documents without a workflow 404 on the public workflow route.
  const plain = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "generic",
    title: "Plain Doc"
  });
  const plainSent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${plain.document.id}/send`, {});
  const noWorkflow = await client.raw("GET", `/v1/documents/public/${plainSent.snapshot.public_token}/workflow`);
  assert.equal(noWorkflow.statusCode, 404, "no workflow -> 404-style ok:false");
  assert.equal(JSON.parse(noWorkflow.body).ok, false);
});

test("conditional pricing: checkout-driven rows, formula fees, discounts, days_since gating, public pricing preview, and authoritative payment amounts", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_conditional_pricing";
  await createProject(client, orgId, projectId);

  const BASE_SUBTOTAL = 1350000; // SCOPE_ITEMS: 12500.00 + 2 * 500.00 dollars
  const conditionalItems = [
    ...SCOPE_ITEMS,
    {
      id: "item_card_fee",
      name: "Card processing fee",
      condition: 'checkout.payment_method == "card"',
      pricing: { formula: "round(rows_subtotal_cents * checkout.processing_fee_percent / 100)" },
      badge: "Card payments only",
      quantity: 1,
      unit: "ea",
      unit_price: 0
    },
    {
      id: "item_ach_discount",
      name: "ACH discount",
      condition: 'checkout.payment_method == "ach"',
      pricing: { formula: "0 - round(rows_subtotal_cents * 2 / 100)" },
      discount: true
    },
    {
      id: "item_early_discount",
      name: "Early signing discount",
      condition: "days_since(doc.sent_at) < 7",
      quantity: 1,
      unit: "ea",
      unit_price: -500,
      badge: "Sign within 7 days",
      discount: true
    }
  ];

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    title: "Conditional Pricing Proposal",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: conditionalItems,
      deposit_cents: 100000,
      tax_percent: 0,
      // Opt out of the seeded default pricing_adjustments so this test stays
      // focused on IN-SCOPE conditional rows (the defaults have their own test).
      pricing_adjustments: []
    }
  });
  const documentId = created.document.id as string;

  // --- no checkout: every conditional row excluded, base subtotal only ------
  const plain = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  assert.equal(plain.resolved_definition.computed_values.subtotal_cents, BASE_SUBTOTAL, "conditional rows excluded without checkout/sent_at");
  assert.equal(plain.scope.checkout.payment_method, null, "checkout defaults to no payment method");
  assert.equal(plain.scope.checkout.processing_fee_percent, 3, "processing fee percent defaults to 3");
  const plainConditional = plain.scope.params.conditional_rows as any[];
  assert.equal(plainConditional.length, 3, "all condition-bearing rows are inventoried");
  assert.ok(plainConditional.every((row) => row.included === false), "every conditional row evaluates excluded");
  assert.ok(plainConditional.every((row) => typeof row.condition === "string" && row.condition.length > 0), "conditional rows keep their expressions for client re-evaluation");
  assert.equal((plain.scope.params.scope_rows as any[]).length, 2, "flat projection drops excluded conditional rows");
  const earlyRow = plainConditional.find((row) => row.id === "item_early_discount");
  assert.equal(earlyRow.badge, "Sign within 7 days", "badge survives enrichment");
  assert.equal(earlyRow.discount, true, "discount flag survives enrichment");

  // --- card checkout: 3% fee formula row included, computed cents exact -----
  const card = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {
    checkout: { payment_method: "card" }
  });
  const cardFeeCents = Math.round(BASE_SUBTOTAL * 3 / 100);
  assert.equal(card.resolved_definition.computed_values.subtotal_cents, BASE_SUBTOTAL + cardFeeCents, "card fee lands in the computed subtotal");
  const cardRows = card.scope.params.scope_rows as any[];
  const cardFeeRow = cardRows.find((row) => row.id === "item_card_fee");
  assert.ok(cardFeeRow, "card fee row appears in the flat projection");
  assert.equal(cardFeeRow.amount_cents, cardFeeCents, "formula result is cents (3% of the base subtotal)");
  assert.equal(cardFeeRow.condition_met, true, "included conditional rows are marked condition_met");
  assert.ok(!cardRows.some((row) => row.id === "item_ach_discount"), "ach discount stays excluded under card");

  // --- ach checkout: negative formula row reduces the computed total --------
  const ach = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {
    checkout: { payment_method: "ach" }
  });
  const achDiscountCents = -Math.round(BASE_SUBTOTAL * 2 / 100);
  assert.equal(ach.resolved_definition.computed_values.subtotal_cents, BASE_SUBTOTAL + achDiscountCents, "negative ACH row reduces the computed subtotal");
  assert.ok(ach.resolved_definition.computed_values.subtotal_cents < BASE_SUBTOTAL, "ach total is below the base subtotal");
  const achRow = (ach.scope.params.scope_rows as any[]).find((row) => row.id === "item_ach_discount");
  assert.equal(achRow.amount_cents, achDiscountCents, "discount amount is negative cents");

  // --- send: doc.sent_at set, days_since gating flips the early discount ----
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test" }]
  });
  const token = (sent.signing?.invitations.find((i: any) => i.signer_id === "customer")?.token || sent.snapshot.public_token) as string;
  const afterSend = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  assert.ok(afterSend.scope.doc.sent_at, "doc scope carries delivery.sent_at");
  const earlyDiscountCents = -50000; // 1 * -$500
  assert.equal(afterSend.resolved_definition.computed_values.subtotal_cents, BASE_SUBTOTAL + earlyDiscountCents,
    "days_since(doc.sent_at) < 7 includes the early-signing discount after send");

  // --- public pricing preview: authoritative retotaling per payment method --
  const previewCard = await client.request("POST", `/v1/documents/public/${token}/pricing`, {
    checkout: { payment_method: "card" }
  });
  assert.equal(previewCard.totals.total_cents, BASE_SUBTOTAL + earlyDiscountCents + cardFeeCents, "card preview retotals with fee + early discount");
  assert.ok((previewCard.rows as any[]).some((row) => row.id === "item_card_fee"), "card preview rows include the fee");
  assert.equal((previewCard.conditional_rows as any[]).length, 3, "preview returns the conditional inventory");
  const previewAch = await client.request("POST", `/v1/documents/public/${token}/pricing`, {
    checkout: { payment_method: "ach" }
  });
  assert.equal(previewAch.totals.total_cents, BASE_SUBTOTAL + earlyDiscountCents + achDiscountCents, "ach preview retotals with the discounts");
  assert.notEqual(previewCard.totals.total_cents, previewAch.totals.total_cents, "card and ach previews produce different totals");
  assert.equal(previewCard.totals.base_subtotal_cents, BASE_SUBTOTAL, "base subtotal excludes every conditional row");

  // --- payment: amount recomputed server-side, never trusted ----------------
  const conditionalToken = await readyToTakePayments(orgId);
  await client.request("POST", `/v1/documents/public/${token}/outputs/deposit_payment`, {
    value: { amount_cents: 1, payment_method: "card", reference: "pay_conditional_1", payment_method_id: conditionalToken }
  });
  const afterPay = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  assert.equal(afterPay.document.outputs.deposit_payment.amount_cents, 100000,
    "payment amount is the server-computed deposit, not the client-sent cents");
  assert.ok(afterPay.document.outputs.deposit_payment.pricing_totals, "payment records the evaluated pricing totals");
  assert.equal(afterPay.document.outputs.deposit_payment.checkout.payment_method, "card", "payment records the evaluated checkout state");
});

test("option groups: per-option enrichment (rows + total_cents) and option_choice solidifies params.scope_items", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_option_groups";
  await createProject(client, orgId, projectId);

  const { FMDocModel } = await import("../documents/schemas.js");
  const definition = FMDocModel.createDocument({ first_page_role: "body" }) as any;
  definition.params = {
    proposal_options: { type: "list", label: "Proposal options" },
    scope_items: { type: "list", label: "Line items" }
  };
  definition.outputs = { option_choice: { type: "select", required_for: "signed" } };
  await client.request("POST", `/v1/documents/organizations/${orgId}/templates`, {
    id: "tpl_option_groups_test",
    name: "Option Groups Test",
    document_type: "generic",
    definition
  });

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "generic",
    template_id: "tpl_option_groups_test",
    title: "Good/Best Proposal",
    params: {
      proposal_options: [
        {
          id: "opt_good",
          label: "Good",
          summary: "Architectural shingles",
          items: [{ id: "item_good_roof", name: "Good roof", quantity: 1, unit: "job", unit_price: 10000 }]
        },
        {
          id: "opt_best",
          label: "Best",
          summary: "Designer shingles + ridge vent",
          items: [
            { id: "item_best_roof", name: "Best roof", quantity: 1, unit: "job", unit_price: 15000 },
            { id: "item_ridge_vent", name: "Ridge vent", quantity: 1, unit: "ea", unit_price: 500 }
          ]
        }
      ]
    }
  });
  const documentId = created.document.id as string;

  // --- enrichment: per-option rows + total_cents on the SAME param ----------
  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  const options = resolved.scope.params.proposal_options as any[];
  assert.equal(options.length, 2, "both options survive enrichment");
  assert.equal(options[0].total_cents, 1000000, "good option total (cents)");
  assert.equal(options[1].total_cents, 1550000, "best option total (cents)");
  assert.equal(options[0].rows.length, 1, "good option flat projection");
  assert.equal(options[1].rows.length, 2, "best option flat projection");
  assert.equal(options[1].items[0].amount_cents, 1500000, "option items are enriched like scope_items");
  assert.equal(options[1].id, "opt_best", "option identity intact");

  // --- option_choice recording derives params.scope_items -------------------
  const recorded = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/outputs/option_choice`, {
    value: "opt_best"
  });
  assert.ok(recorded.document, "output recorded");
  const after = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}`);
  assert.equal(after.document.outputs.option_choice, "opt_best", "choice stored on outputs");
  const solidified = after.document.params.scope_items as any[];
  assert.equal(solidified.length, 2, "scope_items derived from the chosen option");
  assert.equal(solidified[0].name, "Best roof", "chosen option items become the document scope");
  assert.equal((after.document.params.proposal_options as any[]).length, 2, "original options stay intact");
  const events = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/events`);
  const outputEvent = events.events.find((event: any) => event.type === "document.output.recorded" && event.payload?.output_key === "option_choice");
  assert.ok(outputEvent, "output.recorded event appended");
  assert.equal(outputEvent.payload.option_id, "opt_best", "event records the solidified option");

  // Post-solidify resolution prices the derived scope_items.
  const afterResolve = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  assert.equal((afterResolve.scope.params.scope_rows as any[]).length, 2, "derived scope_items get the flat projection");
});

test("workflow kind content_blocks: params-only registration accepted at publish", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);

  const definition = {
    schema_version: 1,
    name: "Content blocks intake",
    contract: {
      params: { content_blocks: { type: "list" } },
      outputs: {}
    },
    steps: [
      {
        id: "st_content",
        title: "Project details",
        items: [{ kind: "content_blocks", writes: "params.content_blocks", label: "Content blocks" }]
      }
    ],
    audiences: { internal: {} }
  };
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/workflows`, {
    id: "wfl_content_blocks_test",
    name: "Content blocks intake",
    definition
  });
  assert.equal(Number(created.workflow.current_version), 1, "content_blocks workflow publishes");

  // content_blocks is params-only: outputs.* writes are rejected.
  const badWrites = await client.raw("POST", `/v1/documents/organizations/${orgId}/workflows/wfl_content_blocks_test/publish`, {
    definition: {
      ...definition,
      contract: { params: { content_blocks: { type: "list" } }, outputs: { sig: { type: "signature" } } },
      steps: [{ id: "st_bad", items: [{ kind: "content_blocks", writes: "outputs.sig" }] }]
    },
    expected_version: 1
  });
  assert.equal(badWrites.statusCode, 400, "content_blocks writing outputs.* rejected");
});

test("source registry: repeaters over 'source:<id>' resolve rows server-side and freeze into params.__sources", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_sources_test";
  await createProject(client, orgId, projectId);

  const { registerDocumentSource } = await import("../documents/sources/registry.js");
  registerDocumentSource("test.rows", {
    shape: { rows: ["label", "amount_cents"] },
    resolve: async () => [
      { label: "Row A", amount_cents: 12345 },
      { label: "Row B", amount_cents: 500 }
    ]
  });

  const { FMDocModel } = await import("../documents/schemas.js");
  const definition = FMDocModel.createDocument({ first_page_role: "body" }) as any;
  definition.components = {
    srow: {
      params: { item: { type: "pricebook_line" } },
      root: {
        id: "cmp_srow_root",
        type: "text",
        frame: { x: 0, y: 0, w: 400, h: 20 },
        props: {
          blocks: [{
            id: "cmp_srow_blk",
            type: "paragraph",
            align: "left",
            runs: [
              { text: "", bind: "item.label" },
              { text: "  " },
              { text: "", bind: "item.amount_cents | money" }
            ]
          }]
        }
      }
    }
  };
  definition.pages[0].children = [
    {
      id: "nd_source_repeater",
      type: "repeater",
      frame: { x: 40, y: 40, w: 400, h: 400 },
      props: {
        source: "source:test.rows",
        component: "srow",
        as: "row",
        layout: { direction: "column", columns: 1, gap_pt: 4 }
      }
    }
  ];

  await client.request("POST", `/v1/documents/organizations/${orgId}/templates`, {
    id: "tpl_source_test",
    name: "Source Test",
    document_type: "generic",
    definition
  });
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "generic",
    template_id: "tpl_source_test",
    title: "Source Doc"
  });

  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/resolve`, {});
  assert.ok(Array.isArray(resolved.sources["test.rows"]), "resolve response exposes the resolved source rows");
  assert.equal(resolved.sources["test.rows"].length, 2);
  const repeater = findNodeByType(resolved.resolved_definition, "repeater");
  assert.ok(repeater, "repeater survives resolution");
  assert.equal(repeater.props.source, "{{params.__sources['test.rows']}}", "source sugar rewritten to the scope expression");
  assert.equal(repeater.children.length, 2, "one component instance per source row");
  const instancesJson = JSON.stringify(repeater.children);
  assert.ok(instancesJson.includes("Row A") && instancesJson.includes("Row B"), "rows bound into component instances");
  assert.ok(instancesJson.includes("$123.45"), "source row money formatted");

  // Snapshots freeze the resolved rows like widget data.
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/send`, {});
  assert.ok(Array.isArray(sent.snapshot.sources["test.rows"]), "snapshot freezes resolved sources");
  const frozen = findNodeByType(sent.snapshot.resolved_definition, "repeater");
  assert.equal(frozen.children.length, 2, "frozen definition carries the expanded instances");
});

test("showcase seeds: the roofing sales and completion templates validate; workflows republish through kind validation", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  await client.request("GET", `/v1/documents/organizations/${orgId}/templates`); // lazy-seed

  const { FMDocModel } = await import("../documents/schemas.js");
  for (const id of SALES_TEMPLATES) {
    const sales = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/${id}`);
    assert.equal(sales.template.document_type, "proposal");
    assert.ok(FMDocModel.validateDocument(sales.template.definition).ok, `${id} validates`);
    assert.equal(sales.template.metadata.default_workflow_id, id.replace("tpl_", "wfl_"), `${id} pins its own workflow`);
    assert.equal(sales.template.metadata.customer_presentation.mode, "hybrid", `${id} gives the customer the choose / approve / pay steps beside the document`);
    assert.equal(sales.template.metadata.default === true, id === "tpl_instant_roofing_detailed", "the itemized proposal is the type's default");
  }
  const onePage = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/tpl_instant_roofing_onepage`);
  assert.equal(onePage.template.definition.pages.length, 1, "the one-page proposal is authored as a single page");
  const completion = await client.request("GET", `/v1/documents/organizations/${orgId}/templates/tpl_roofing_completion_certificate`);
  assert.equal(completion.template.document_type, "completion_certificate");
  assert.equal(completion.template.metadata.customer_presentation.tab.id, "sign_off");
  assert.equal(completion.template.metadata.customer_presentation.mode, "hybrid");
  assert.equal(completion.template.metadata.default_workflow_id, "wfl_roofing_completion_signoff");
  assert.ok(FMDocModel.validateDocument(completion.template.definition).ok, "completion certificate validates");
  assert.ok(completion.template.definition.pages[0].children[0].children.length >= 8, "completion certificate seed contains its certificate content");
  assert.ok(JSON.stringify(completion.template.definition).includes("params.amount_due_cents"), "completion pay-now card binds the remaining balance");

  // Republishing the seeded workflow definitions through the API proves every
  // step item passes the registered kind + writes validation.
  for (const id of ["wfl_instant_roofing_detailed", "wfl_instant_roofing_onepage", "wfl_instant_roofing_options", "wfl_instant_roofing_gutters", "wfl_roofing_completion_signoff"]) {
    const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/workflows/${id}`);
    assert.ok(Number(detail.workflow.current_version) >= 1, `${id} published at seed time`);
    const republished = await client.request("POST", `/v1/documents/organizations/${orgId}/workflows/${id}/publish`, {
      definition: detail.workflow.definition,
      expected_version: Number(detail.workflow.current_version)
    });
    assert.equal(Number(republished.workflow.current_version), Number(detail.workflow.current_version) + 1, `${id} republishes cleanly (kinds + writes validate)`);
  }
});

const CONTRACT_SCOPE_TREE = [{
  id: "scope_roof",
  name: "Roof Replacement",
  description: "Complete sloped roof replacement scope assembled from reusable price book items.",
  quantity: 1,
  unit: "ea",
  unit_price: 0,
  children: [
    { id: "row_tearoff", pricebook_ref: { item_id: "tearoff" }, name: "Remove Existing Roofing", description: "Tear-off and disposal of existing roofing", quantity: 20, unit: "sq", unit_price: 85, included: true },
    { id: "row_ridge_vent", pricebook_ref: { item_id: "ridge_vent" }, name: "Ridge Vent", quantity: 40, unit: "lf", unit_price: 12, included: true },
    { id: "row_tiger_paw", pricebook_ref: { item_id: "gaf_tiger_paw" }, name: "GAF Tiger Paw", description: "Premium synthetic underlayment", quantity: 20, unit: "sq", unit_price: 30, included: true },
    { id: "row_shingle", pricebook_ref: { item_id: "gaf_hd" }, name: "GAF HDZ", description: "Architectural laminate shingle", quantity: 20, unit: "sq", unit_price: 398 },
    { id: "row_gutter", pricebook_ref: { item_id: "gutter_replace" }, name: "K-Style Gutter", quantity: 100, unit: "lf", unit_price: 9 }
  ]
}];

test("contracts derive their specification checks from the scope tree", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_legal_spec_derived";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "contract",
    // The one-page agreement that printed these checks is retired; the
    // derivation runs for any contract with a scope.
    template_id: null,
    title: "Derived Agreement",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: CONTRACT_SCOPE_TREE
    }
  });
  const documentId = created.document.id as string;

  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  const derived = resolved.scope.params.spec_derived as Record<string, unknown>;
  assert.ok(derived, "resolution computes params.spec_derived for contracts");
  assert.equal(derived.tear_off, true, "tear-off derives from the tearoff row");
  assert.equal(derived.haul_debris, true, "debris disposal derives from the tear-off description");
  assert.equal(derived.ridge_vent, true, "ridge vent derives from its row");
  assert.equal(derived.install_shingle_system, true, "shingle system derives from the shingle row");
  assert.equal(derived.gutters_5in, true, "gutters derive from the gutter row");
  assert.equal(derived.underlayment, "tiger_paw", "underlayment type derives from the Tiger Paw row");
  assert.ok(!derived.flashing_pipes, "absent scope rows derive unchecked");
  assert.ok(!derived.gutter_covers, "gutter covers not derived from plain gutter rows");

  // Rows the scope does not select stay out of the derivation's input.
  assert.ok((resolved.scope.params.scope_rows as any[]).length > 0, "derivation reads the flat projection of the scope");
});

test("draft re-template: template_ref/workflow_ref patch merges defs, keeps params, resets workflow state; non-draft rejected", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_retemplate";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    title: "Convertible Proposal",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: SCOPE_ITEMS,
      tax_percent: 7
    }
  });
  const documentId = created.document.id as string;
  assert.equal(created.document.template_ref.template_id, "tpl_instant_roofing_detailed", "starts on the itemized proposal");
  assert.equal(created.document.workflow_ref.workflow_id, "wfl_instant_roofing_detailed");

  // Complete a step on the OLD workflow so pruning is observable after switch.
  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow/state`, {
    complete_step: "measure"
  });

  // Convert flow: write params and repoint template + workflow in one PATCH.
  // The option slots ride along to show slot params still synthesize options.
  const patched = await client.request("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    params: {
      option_a_items: SCOPE_ITEMS,
      option_a_label: "Option A",
      option_b_items: SCOPE_ITEMS,
      option_b_label: "Option B"
    },
    template_ref: { template_id: "tpl_instant_roofing_quick" },
    workflow_ref: { workflow_id: "wfl_instant_roofing_quick" }
  });
  assert.equal(patched.document.template_ref.template_id, "tpl_instant_roofing_quick", "template ref switched");
  assert.ok(Number(patched.document.template_ref.version) >= 1, "template version pinned to the published version");
  assert.equal(patched.document.workflow_ref.workflow_id, "wfl_instant_roofing_quick", "workflow ref switched");
  assert.ok(Number(patched.document.workflow_ref.version) >= 1, "workflow version pinned");
  assert.equal(patched.document.workflow_state.current_step, "scope", "workflow state resets to the new first step");
  assert.deepEqual(patched.document.workflow_state.completed_steps, [], "completed steps pruned to surviving step ids");
  // Existing param VALUES survive; new slot params land.
  assert.equal((patched.document.params.scope_items as any[]).length, 2, "scope_items preserved through the switch");
  assert.equal(patched.document.params.tax_percent, 7, "unrelated params untouched");
  assert.equal((patched.document.params.option_b_items as any[]).length, 2, "slot params from the same PATCH land");
  // Defs merged from the new template (template wins over stale defs).
  assert.ok(patched.document.param_defs.rate_cents, "new template param defs merged into param_defs");
  assert.ok(patched.document.param_defs.roof_squares, "all of the new template's defs present");
  assert.ok(patched.document.output_defs.sig_customer, "new template output defs merged into output_defs");

  // The workflow route follows the new ref.
  const detail = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/workflow`);
  assert.deepEqual(detail.workflow.steps.map((step: any) => step.id), ["scope", "review"], "workflow detail serves the new template's definition");

  // Resolution synthesizes proposal_options from the two filled slots.
  const resolved = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {});
  const options = resolved.scope.params.proposal_options as any[];
  assert.equal(options.length, 2, "filled slots synthesize options after the switch");
  assert.deepEqual(options.map((option) => option.label), ["Option A", "Option B"]);

  // Unknown target template is rejected.
  const badTpl = await client.raw("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    template_ref: { template_id: "tpl_does_not_exist" }
  });
  assert.ok(badTpl.statusCode >= 400, "unknown template rejected");

  // Non-draft documents cannot switch.
  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/issue`, {});
  const locked = await client.raw("PATCH", `/v1/documents/organizations/${orgId}/documents/${documentId}`, {
    template_ref: { template_id: "tpl_instant_roofing_detailed" }
  });
  assert.equal(locked.statusCode, 409, "re-template on a non-draft conflicts");
  assert.equal(JSON.parse(locked.body).error, "document_not_draft");
});

test("seeded pricing adjustments: default rows respond to checkout in resolve and the public pricing preview", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_default_adjustments";
  await createProject(client, orgId, projectId);

  const BASE = 1350000; // SCOPE_ITEMS base subtotal
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "proposal",
    template_id: GENERIC_PROPOSAL,
    title: "Adjustments Demo",
    params: {
      customer: { name: "Jane Homeowner", email: "jane@example.test" },
      scope_items: SCOPE_ITEMS,
      tax_percent: 0
      // no pricing_adjustments -> template default (ACH / card / early rows)
    }
  });
  const documentId = created.document.id as string;
  const seededRows = created.document.params.pricing_adjustments as any[];
  assert.equal(seededRows.length, 3, "default pricing_adjustments seeded onto the instance params");
  assert.deepEqual(seededRows.map((row) => row.id), ["disc_ach", "fee_card", "disc_early"]);

  // Card checkout: 3% processing fee, computed via rows_subtotal_cents.
  const card = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {
    checkout: { payment_method: "card" }
  });
  const cardFee = Math.round(BASE * 0.03);
  const cardRows = card.scope.params.pricing_rows as any[];
  assert.equal(cardRows.length, 1, "only the card fee row survives the flat projection under card");
  assert.equal(cardRows[0].id, "fee_card");
  assert.equal(cardRows[0].amount_cents, cardFee, "card fee formula evaluates against the scope base subtotal");
  assert.equal(cardRows[0].badge, "3% card fee", "badge carries through for the row chip");
  assert.equal(card.resolved_definition.computed_values.adjustments_cents, cardFee, "computed adjustments pick up the fee");
  assert.equal(card.resolved_definition.computed_values.total_cents, BASE + cardFee, "computed total includes the adjustment");
  assert.equal((card.scope.params.scope_rows as any[]).length, 2, "scope rows stay unpolluted by adjustments");
  assert.ok(JSON.stringify(card.resolved_definition).includes("Card processing fee"), "adjustments repeater renders the fee row");

  // ACH checkout: 2% discount (negative cents).
  const ach = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/resolve`, {
    checkout: { payment_method: "ach" }
  });
  const achDiscount = -Math.round(BASE * 0.02);
  assert.equal(ach.resolved_definition.computed_values.adjustments_cents, achDiscount, "ACH discount reduces the computed totals");
  assert.equal((ach.scope.params.pricing_rows as any[])[0].id, "disc_ach");
  assert.equal((ach.scope.params.pricing_rows as any[])[0].amount_cents, achDiscount);

  // Public pricing preview (portal pay flow): early-signing discount joins
  // after send; totals respond per payment method.
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {});
  const token = (sent.signing?.invitations.find((i: any) => i.signer_id === "customer")?.token || sent.snapshot.public_token) as string;
  const earlyDiscount = -Math.round(BASE * 0.03);
  const previewCard = await client.request("POST", `/v1/documents/public/${token}/pricing`, { checkout: { payment_method: "card" } });
  assert.equal(previewCard.totals.total_cents, BASE + cardFee + earlyDiscount, "card preview = base + fee + early discount");
  assert.equal(previewCard.totals.adjustments_cents, cardFee + earlyDiscount, "preview reports the adjustment subtotal");
  const previewAch = await client.request("POST", `/v1/documents/public/${token}/pricing`, { checkout: { payment_method: "ach" } });
  assert.equal(previewAch.totals.total_cents, BASE + achDiscount + earlyDiscount, "ach preview = base + discount + early discount");
  assert.notEqual(previewCard.totals.total_cents, previewAch.totals.total_cents, "payment method changes the authoritative total");
  const adjustmentInventory = (previewCard.conditional_rows as any[]).filter((row) => ["disc_ach", "fee_card", "disc_early"].includes(row.id));
  assert.equal(adjustmentInventory.length, 3, "preview inventories every adjustment row with its expression");
  assert.ok(adjustmentInventory.every((row) => typeof row.condition === "string" && row.condition.length > 0));
});

test("lifecycle safety: signer party enforced on the public link, empty signatures never satisfy, void revokes tokens and blocks outputs", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_void_guard";
  await createProject(client, orgId, projectId);

  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "contract",
    title: "Void Guard Contract",
    params: { body: "Agreement body", effective_date: "2026-08-01" }
  });
  const documentId = created.document.id as string;
  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/issue`, {});
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test", role: "customer" }]
  });
  const token = (sent.signing?.invitations.find((i: any) => i.signer_id === "customer")?.token || sent.snapshot.public_token) as string;
  assert.ok(token, "send minted a public token");

  const { saveCapabilityValues } = await import("../platform/capabilities.js");
  await saveCapabilityValues(orgId, { "platform.expanded_access": false });
  const disabledOutput = await client.raw("POST", `/v1/documents/public/${token}/outputs/sig_customer`, { value: {} });
  assert.equal(disabledOutput.statusCode, 403, "rollout revocation blocks new public document responses");
  assert.equal((await client.raw("GET", `/v1/documents/public/${token}`)).statusCode, 200, "previously issued documents remain readable");
  await saveCapabilityValues(orgId, { "platform.expanded_access": true });

  // Company-party signatures can never be recorded through the customer link.
  const companyViaPublic = await client.raw("POST", `/v1/documents/public/${token}/outputs/sig_company`, {
    value: { type: "typed", text: "Sneaky Customer", signer_name: "Sneaky Customer" }
  });
  assert.equal(companyViaPublic.statusCode, 403, "public surface rejects internal-signer outputs");

  // ...but the internal surface may record them.
  const companyViaInternal = await client.raw("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/outputs/sig_company`, {
    value: { type: "typed", text: "Owner User", signer_name: "Owner User" }
  });
  assert.equal(companyViaInternal.statusCode, 403, "an internal session still needs an explicit signer assignment");

  // An empty signature payload records but never satisfies the requirement.
  const emptySig = await client.raw("POST", `/v1/documents/public/${token}/outputs/sig_customer`, { value: {} });
  assert.equal(emptySig.statusCode, 400, "bare signatures are rejected");

  const realSig = await client.request("POST", `/v1/documents/public/${token}/outputs/sig_customer`, {
    ...(await signingConsent(client, token)),
    value: { type: "typed", text: "Jane Homeowner", signer_name: "Jane Homeowner" }
  });
  assert.equal(realSig.document.status, "completed", "a real signature signs the contract (no payment gate, so it completes)");

  // --- void: second document, cancel it, links + outputs go dead ------------
  const second = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, {
    document_type: "contract",
    title: "Superseded Contract",
    params: { body: "Old terms", effective_date: "2026-08-01" }
  });
  const secondId = second.document.id as string;
  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${secondId}/issue`, {});
  const secondSent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${secondId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test", role: "customer" }]
  });
  const secondToken = secondSent.snapshot.public_token as string;

  const voided = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${secondId}/void`, {
    reason: "Customer requested a new estimate",
    customer_visibility: "hidden"
  });
  assert.equal(voided.document.status, "void");
  assert.equal(voided.document.cancellation.customer_visibility, "hidden");
  assert.equal(voided.document.cancellation.reason, "Customer requested a new estimate");
  assert.ok(voided.document.cancellation.canceled_at, "cancellation timestamp recorded");

  // The old link no longer resolves and outputs are rejected everywhere.
  const deadLink = await client.raw("GET", `/v1/documents/public/${secondToken}`);
  assert.equal(deadLink.statusCode, 404, "public token is revoked after void");
  const deadOutput = await client.raw("POST", `/v1/documents/public/${secondToken}/outputs/sig_customer`, {
    value: { type: "typed", text: "Jane Homeowner", signer_name: "Jane Homeowner" }
  });
  assert.equal(deadOutput.statusCode, 404, "outputs through the revoked token are rejected");
  const internalOutput = await client.raw("POST", `/v1/documents/organizations/${orgId}/documents/${secondId}/outputs/sig_customer`, {
    value: { type: "typed", text: "Jane Homeowner", signer_name: "Jane Homeowner" }
  });
  assert.equal(internalOutput.statusCode, 403, "an unassigned internal user cannot submit a signature on a void document");

  // Voiding emits a real work-engine event and stays terminal.
  const events = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${secondId}/events`);
  assert.ok(events.events.some((event: any) => event.type === "document.voided"), "document.voided event recorded");
});

test("document delivery settings migrate per branch, apply to sends, and freeze portal messages", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const { saveBranchModule, readBranchModule } = await import("../platform/storage.js");
  const branchId = "settings_branch";
  await saveBranchModule(orgId, branchId, "presentation_style", { data: { proposal_defaults: { send_include_pdf: false, send_include_portal: false, completion_message: "Thanks from {{company}}" } } }, { replace: true });
  const url = `/v1/documents/organizations/${orgId}/settings?branch_id=${branchId}`;
  const legacy = await client.request("GET", url);
  assert.equal(legacy.settings.send_include_pdf, false);
  assert.equal(legacy.settings.completion_message, "Thanks from {{company}}");
  await assert.rejects(() => readBranchModule(orgId, branchId, "document_settings"), { statusCode: 404 }, "reading must not create a module");
  await saveBranchModule(orgId, branchId, "document_settings", { data: { send_include_pdf: false, send_include_portal: false, completion_message: "Document complete, {{company}}", required_documents: [{ key: "permit", label: "Permit" }] } }, { replace: true });
  const settings = await client.request("GET", url);
  assert.equal(settings.settings.completion_message, "Document complete, {{company}}");
  const other = await client.request("GET", `/v1/documents/organizations/${orgId}/settings`);
  assert.equal(other.settings.send_include_pdf, true, "branch settings do not leak to default branch");
  const projectId = "settings_project";
  await createProject(client, orgId, projectId);
  await (await import("../platform/storage.js")).upsertDocument(orgId, "projects", { id: projectId, data: { branch_id: branchId } });
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, { document_type: "generic", title: "General document" });
  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/send`, {});
  assert.equal(sent.document.delivery.include_pdf, false);
  assert.equal(sent.document.delivery.include_portal, false);
  assert.equal(sent.snapshot.customer_completion_message, "Document complete, {{company}}");
  await saveBranchModule(orgId, branchId, "document_settings", { data: { completion_message: "Changed later" } }, { replace: true });
  const publicView = await client.request("GET", `/v1/documents/public/${sent.snapshot.public_token}`);
  assert.equal(publicView.workflow.completion_message, "Document complete, Documents Test Org");
  const denied = await app.inject({ method: "GET", url });
  assert.equal(denied.statusCode, 401);
});

test("GP-747: a document is texted only with a message the person wrote; the email goes either way", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_send_text_words";
  await createProject(client, orgId, projectId);
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, { document_type: "generic", title: "Text Doc" });
  const send = (body: Record<string, unknown>) => client.request("POST", `/v1/documents/organizations/${orgId}/documents/${created.document.id}/send`, { recipients: [{ name: "Jane Homeowner", email: "jane@example.test", phone: "+15125550148", role: "customer" }], include_pdf: false, ...body });
  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  const texts = async () => (await listMessageRecords(orgId, { project_id: projectId, channel: "sms" })).map((message: any) => String(message.text_body));

  const silent = await send({});
  assert.deepEqual(silent.texted, [{ phone: "+15125550148", ok: false, error: "no_message" }], "said, not left out without a word");
  assert.equal(silent.emailed.length, 1);
  assert.deepEqual(await texts(), []);

  await send({ message: "Here is the plan we talked about." });
  const sent = await texts();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /^Here is the plan we talked about\. http/);
  assert.doesNotMatch(sent[0]!, /ready to review/);
});

test("GP-27: a sent project document's email is on the project's Communications email thread, from the company inbox, as the send dialog previews it", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const projectId = "project_send_email_thread";
  await createProject(client, orgId, projectId);
  const created = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/${projectId}/documents`, { document_type: "generic", title: "Thread Doc" });
  const documentId = created.document.id;

  const preview = await client.request("GET", `/v1/documents/organizations/${orgId}/documents/${documentId}/send/preview`);
  assert.match(preview.subject, /Thread Doc$/);
  assert.ok(preview.text.includes("{name}") && preview.text.includes("{message}") && preview.text.includes("{link}"), "the dialog fills the recipient's name, the note and their link");
  assert.equal(typeof preview.email.on, "boolean");
  assert.ok(preview.from.name, "the company's name is who it is from");

  const sent = await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, {
    recipients: [{ name: "Jane Homeowner", email: "jane@example.test", role: "customer" }],
    message: "Here is the plan we talked about.",
    include_pdf: false
  });
  assert.equal(sent.emailed.length, 1);
  assert.notEqual(sent.emailed[0].ok, false, JSON.stringify(sent.emailed[0]));

  const { listMessageRecords } = await import("../messaging/communications_storage.js");
  const { projectEmailThreads } = await import("../comms/service.js");
  const { orgPublicEmailAddress } = await import("../email/engine.js");
  const messages = (await listMessageRecords(orgId, { project_id: projectId, channel: "email" })).filter((message: any) => (message.tags || []).includes("document-send"));
  assert.equal(messages.length, 1);
  const message = messages[0] as any;
  assert.ok(message.conversation_id, "on a project thread, not a loose message");
  assert.equal(message.purpose, "transactional");
  assert.equal(message.subject, preview.subject);
  assert.match(message.text_body, /^Hi Jane Homeowner,\n\nHere is the plan we talked about\.\n\nReview and respond here: http/);
  assert.equal(message.sender.address, await orgPublicEmailAddress(orgId), "sent from the company's own address");
  const threads = await projectEmailThreads(orgId, projectId);
  assert.ok(threads.some((thread: any) => thread.id === message.conversation_id && thread.subject === preview.subject), "the project's Email shows it");

  // Sent again: one more email, on its own thread; the first is not sent twice.
  await client.request("POST", `/v1/documents/organizations/${orgId}/documents/${documentId}/send`, { recipients: [{ name: "Jane Homeowner", email: "jane@example.test", role: "customer" }] });
  assert.equal((await listMessageRecords(orgId, { project_id: projectId, channel: "email" })).filter((entry: any) => (entry.tags || []).includes("document-send")).length, 2);
});

test("GP-27: the paper-copy contact a signer is given is the company's email, never a login that cannot receive mail", async () => {
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  const { companyConsentContact } = await import("../documents/signing/service.js");
  const { upsertDocument } = await import("../platform/storage.js");
  // The owner signed up as owner-…@example.test: a reserved name mail never reaches, so it is not the contact.
  assert.doesNotMatch(await companyConsentContact(orgId), /@example\.test$/);
  // Settings › Company saves the company's email on the branch: that is who signers contact.
  await upsertDocument(orgId, "branch", { id: "default", data: { contact: { email: "office@acmeroofing.com", phone: "555-010-0000" } } });
  assert.equal(await companyConsentContact(orgId), "office@acmeroofing.com");
});

test("the company list (scope=organization) has every document, on any project or none, each naming its project", async () => {
  // GP-69: the company Documents app and global search read one list across projects.
  const client = createSessionClient();
  const { orgId } = await registerOrg(client);
  await createProject(client, orgId, "project_company_a");
  await createProject(client, orgId, "project_company_b");
  const first = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/project_company_a/documents`, { document_type: "proposal", template_id: GENERIC_PROPOSAL, title: "Company list A" });
  const second = await client.request("POST", `/v1/documents/organizations/${orgId}/projects/project_company_b/documents`, { document_type: "proposal", template_id: GENERIC_PROPOSAL, title: "Company list B" });
  const loose = await client.request("POST", `/v1/documents/organizations/${orgId}/documents`, { document_type: "proposal", template_id: GENERIC_PROPOSAL, title: "Company list draft" });

  const all = await client.request("GET", `/v1/documents/organizations/${orgId}/documents?scope=organization`);
  const ids = all.documents.map((doc: any) => doc.id);
  for (const doc of [first.document, second.document, loose.document]) assert.ok(ids.includes(doc.id), `${doc.title} is listed`);
  const listedA = all.documents.find((doc: any) => doc.id === first.document.id);
  assert.equal(listedA.project.id, "project_company_a");
  assert.ok(listedA.project.title, "the project's title comes with the document");
  assert.equal(all.documents.find((doc: any) => doc.id === loose.document.id).project, undefined);

  // Without the scope the list is still only the documents that have no project (the Drafts view).
  const standalone = await client.request("GET", `/v1/documents/organizations/${orgId}/documents`);
  assert.deepEqual(standalone.documents.map((doc: any) => doc.id), [loose.document.id]);
});
