// Variables in document templates (docs/architecture/document-variables.md): every value in every library template has a
// readable description, every step it offers can be taken, and nothing a person did not choose changes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(path.join(os.tmpdir(), "firstmate-document-variables-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
const signup = await import("../signup-sandbox/service.js");
await signup.ensureSeedData();
const { authContext } = await signup.createTestInstance("swf_instant_full_org");
await (await import("../platform/capabilities.js")).saveCapabilityValues(authContext.orgId, { "platform.documents": true, "documents.templates_studio": true });
await (await import("../platform/app-experience/activation.js")).startOfferedApp(authContext, "project.docs");
const { buildAuthContext } = await import("../platform/auth.js");
const { describeScope, contextFrom, listVariables } = await import("../documents/variables/catalog.js");
const { describe, describeCondition } = await import("../documents/variables/describe.js");
const { changeVariable } = await import("../documents/variables/change.js");
const { VariableBlocks } = await import("../documents/variables/blocks.js");
const { parse, print } = await import("../documents/variables/expression.js");
const { FMDocModel } = await import("../documents/schemas.js");

const ctx = await buildAuthContext(authContext.sessionId, authContext.session);
after(async () => {
  await (await import("./helpers/platform-fixture.js")).closePlatformFixtureStores().catch(() => undefined);
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});
type Scope = Awaited<ReturnType<typeof describeScope>>;
const scopeOf = (context: Record<string, unknown> = {}, documentType = "proposal") => describeScope(ctx, { documentType, context: contextFrom(context as never) });
const library = readdirSync(new URL("../config-library/snapshot/document_template/", import.meta.url)).map((file) => {
  const data = JSON.parse(readFileSync(new URL(`../config-library/snapshot/document_template/${file}`, import.meta.url), "utf8")).data;
  return { file, documentType: String(data.document_type || data.definition?.metadata?.document_type || "generic"), definition: data.definition || data };
});

// What gives a formula away: braces, pipes, snake case, dotted paths, function calls and the names of the scope.
const RAW = /[{}|_]|\b(params|computed|coalesce|not_empty|filter_by|cents|undefined|null|NaN)\b|\b[a-z]+\.[a-z]|\w\(/;
const readable = (words: string, where: string) => {
  assert.ok(words && words.trim(), `${where}: says nothing`);
  // "(s)" and text a person typed inside quotes or typographic quotes are theirs.
  assert.doesNotMatch(words.replace(/[“"][^”"]*[”"]/g, ""), RAW, `${where}: "${words}"`);
};

const attempt = <T>(where: string, run: () => T): T => { try { return run(); } catch (error) { throw new Error(`${where}: ${(error as Error).message}`); } };

test("every value in every library template has a readable description, and every step it offers can be taken", async () => {
  assert.ok(library.length > 15);
  let values = 0, choices = 0;
  const done = new Set<string>();
  for (const { file, documentType, definition } of library) {
    for (const use of VariableBlocks.uses(definition)) {
      const context = { params: definition.params, computed: definition.computed, rows: use.rows };
      const scope = await scopeOf(context, documentType), where = `${file} ${use.node} ${use.expr}`;
      const ast = parse(use.expr);
      assert.ok(ast, `${where}: cannot be read`);
      assert.deepEqual(parse(print(ast)), ast, `${where}: is not written back as it was`);
      values += 1;
      if (use.where === "condition") { readable(describeCondition(use.expr, scope), where); continue; }
      const told = describe(use.expr, scope);
      readable(told.title, where); readable(told.summary, where);
      assert.match(told.title, /^[^a-z]/, `${where}: "${told.title}" starts with a small letter`);
      const key = `${documentType} ${use.expr} ${JSON.stringify(use.rows)}`;
      if (done.has(key)) continue;
      done.add(key);
      for (const step of told.steps) {
        readable(step.label, where); readable(step.value, where);
        for (const choice of step.choices) {
          readable(choice.label, `${where} ${step.id}`);
          const next = attempt(`${where} ${step.id}=${choice.id}`, () => changeVariable(use.expr, { at: "", step: step.id, choice: choice.id }, scope));
          const now = describe(next.expr, next.definition_patch ? await scopeOf(VariableBlocks.applyPatch(context as never, next.definition_patch), documentType) : scope);
          readable(now.title, `${where} ${step.id}=${choice.id}`); readable(now.summary, `${where} ${step.id}=${choice.id}`);
          if (choice.selected) assert.equal(now.sample, told.sample, `${where}: choosing what is already chosen changed ${step.label}`);
          choices += 1;
        }
      }
      for (const format of told.format?.choices || []) {
        readable(format.label, where);
        const next = changeVariable(use.expr, { at: "", format: format.id }, scope);
        if (format.selected) assert.equal(describe(next.expr, scope).sample, told.sample, where);
        assert.equal(describe(next.expr, scope).format?.choices.find((choice) => choice.selected)?.id, format.id, `${where}: format ${format.id} did not take`);
      }
    }
  }
  assert.ok(values > 300 && choices > 1000, `${values} values, ${choices} choices`);
});

test("a name is first only in one choice, an empty text is a setting, and the rest stays", async () => {
  const scope = await scopeOf(), name = "coalesce(params.customer.name, customer.name, 'Customer')";
  const told = describe(name, scope);
  assert.equal(told.title, "Customer name");
  assert.equal(told.empty?.text, "Customer");
  const first = told.format!.choices.find((choice) => /first/i.test(choice.label))!;
  assert.ok(first, "there is a first name choice");
  const changed = changeVariable(name, { at: "", format: first.id }, scope);
  assert.equal(describe(changed.expr, scope).sample, told.sample!.split(" ")[0]);
  assert.equal(describe(changed.expr, scope).empty?.text, "Customer", "what prints when empty is kept");
  const emptied = changeVariable(changed.expr, { at: "", empty: "Homeowner" }, scope);
  assert.equal(describe(emptied.expr, scope).empty?.text, "Homeowner");
  assert.equal(describe(emptied.expr, scope).format?.choices.find((choice) => choice.selected)?.id, first.id);
  assert.throws(() => changeVariable(name, { at: "", step: "field", choice: "no_such_choice" }, scope));
});

test("choosing another agreement changes what the document is about, not the printed words", async () => {
  const order = library.find((entry) => JSON.stringify(entry.definition).includes("params.account.contract_title"))!;
  assert.ok(order, "a library template prints the agreement it amends");
  const context = { params: order.definition.params, computed: order.definition.computed }, scope = await scopeOf(context, order.documentType), expr = "params.account.contract_title";
  const told = describe(expr, scope), which = told.steps.find((step) => step.choices.some((choice) => choice.id === "latest_signed"))!;
  assert.ok(which, "which document is a step of its own");
  const changed = changeVariable(expr, { at: "", step: which.id, choice: "latest_signed" }, scope);
  assert.equal(changed.expr, expr, "the value itself stays");
  assert.match(JSON.stringify(changed.definition_patch), /latest_signed/);
  const after = describe(expr, await scopeOf(VariableBlocks.applyPatch(context as never, changed.definition_patch), order.documentType));
  assert.notEqual(after.steps.find((step) => step.id === which.id)!.value, which.value);
});

test("costs and notes are marked, and what a person may not see is not offered", async () => {
  const scope = await scopeOf(), groups = listVariables(scope);
  const items = groups.flatMap((group) => group.items);
  for (const item of items) { readable(item.title, item.expr); if (item.hint) readable(item.hint, item.expr); }
  assert.equal(new Set(items.map((item) => item.expr)).size, items.length, "nothing is listed twice");
  for (const label of ["Customer", "Project", "Your company"]) assert.ok(groups.some((group) => group.label === label), label);
  assert.equal(describe("coalesce(customer.name, 'x') ? internal.cost : 1", scope).title.includes("internal.cost"), false);
  const found = VariableBlocks.search(groups, "customer phone");
  assert.equal(found[0]?.items[0]?.title, "Customer phone");
  assert.ok(VariableBlocks.search(groups, "zzqq").every((group) => !group.items.length));
});

test("a formula that has no steps still gets an honest description", async () => {
  const scope = await scopeOf({ params: { a: { type: "number", label: "Squares" }, rate: { type: "number", label: "Rate" } } });
  for (const expr of ["params.a * params.rate + 5", "params.a > 3 ? 'Big' : 'Small'", "concat(customer.name, ' at ', project.address)", "mystery.deep_value.x1", "sum(params.unknown_list[].amount_cents) | money"]) {
    const told = describe(expr, scope);
    readable(told.title, expr); readable(told.summary, expr);
  }
  assert.ok(describe("params.a * params.rate", scope).parts.length === 2);
});

test("text and variables change places and the formatting stays", () => {
  const blocks = [{ type: "p", runs: [{ text: "Dear " }, { text: "John Smith", bold: true, color: "#c00" }, { text: ", thank you" }] }] as any[];
  const wrapped = VariableBlocks.wrap(blocks, { block: 0, from: 5, to: 15 }, "customer.name");
  const run = (wrapped.blocks[0]!.runs as any[]).find((entry: any) => JSON.stringify(entry).includes("customer.name"))!;
  assert.equal(run.bold, true); assert.equal(run.color, "#c00");
  assert.equal(VariableBlocks.plain(wrapped.blocks, () => "[name]"), "Dear [name], thank you");
  assert.equal(VariableBlocks.plain(blocks, () => "?"), "Dear John Smith, thank you", "the text given is not changed");
  const back = VariableBlocks.toText(wrapped.blocks, VariableBlocks.runs(wrapped.blocks)[0]!, "Homeowner");
  assert.equal(VariableBlocks.plain(back, () => "?"), "Dear Homeowner, thank you");
  assert.ok((back[0]!.runs as any[]).some((entry: any) => entry.text.includes("Homeowner") && entry.bold === true));
});

test("the assistant finds, reads, puts in, changes and turns into words, on the draft only", async () => {
  const drafts = await import("../documents/template-drafts.js"), { documentTemplateEditingTools: tools } = await import("../documents/template-assistant.js");
  const [template] = await drafts.findTemplates(ctx.orgId, "invoice"), id = String(template!.id);
  const run = async (name: string, args: Record<string, unknown>): Promise<any> => await (tools.find((tool) => tool.name === name) as any).execute({ ctx, orgId: ctx.orgId, scratch: {}, renders: [], pending_renders: [], changeLog: [] }, { template: id, ...args });
  const definition = structuredClone((await drafts.readTemplateForEditing(ctx.orgId, id)).definition) as any;
  definition.pages[0].children.push({ id: "var_test", type: "text", frame: { x: 40, y: 40, w: 300, h: 40 }, props: { blocks: [{ type: "p", runs: [{ text: "Dear " }, { text: "John", bold: true }, { text: ", hello" }] }] } });
  await drafts.saveTemplateDraft(ctx, id, definition);
  const text = async () => { const found: any[] = []; VariableBlocks.walk((await drafts.readTemplateForEditing(ctx.orgId, id)).definition, (node: any) => { if (node.id === "var_test") found.push(node); }); return found[0].props.blocks; };

  const found = await run("document_template_variables_find", { query: "customer name" });
  const name = found.found.find((entry: any) => entry.name === "Customer name");
  assert.ok(name, JSON.stringify(found).slice(0, 600));
  const put = await run("document_template_variable_insert", { node_id: "var_test", variable: name.variable, replace: "John" });
  assert.equal(put.name, "Customer name", JSON.stringify(put));
  assert.equal(VariableBlocks.plain(await text(), () => "[x]"), "Dear [x], hello");
  assert.ok((await text())[0].runs.some((entry: any) => entry.bind && entry.bold));
  const refused = await run("document_template_variable_insert", { node_id: "var_test", variable: "params.not_there" });
  assert.match(JSON.stringify(refused), /Nothing was saved/);

  const read = await run("document_template_variables_read", { node_id: "var_test" });
  const variable = read.template_variables[0], format = variable.formats.find((entry: any) => /first/i.test(entry.label));
  assert.doesNotMatch(variable.comes_from, RAW);
  const changed = await run("document_template_variable_change", { node_id: "var_test", variable: "Customer name", format: format.id });
  assert.ok(!changed.error, JSON.stringify(changed));
  const now = (await run("document_template_variables_read", { node_id: "var_test" })).template_variables[0];
  assert.match(String(now.sample), /^\S+$/);
  // Plain text: the words it shows now, with its look, as ordinary text. It is no longer a variable and prints as it is.
  const plain = await run("document_template_variable_change", { node_id: "var_test", variable: now.name, plain_text: true });
  assert.ok(!plain.error, JSON.stringify(plain)); assert.equal(plain.now_text, now.sample);
  const fixed = await text();
  assert.equal(VariableBlocks.runs(fixed).length, 0, "no variable left");
  assert.equal(VariableBlocks.plain(fixed, () => "[x]"), `Dear ${now.sample}, hello`);
  assert.ok(fixed[0].runs.some((entry: any) => entry.text.includes(now.sample) && entry.bold === true), "its formatting stays");
  const printed = FMDocModel.resolveBindings({ version: 1, pages: [{ id: "p1", children: [{ id: "t1", type: "text", frame: { x: 0, y: 0, w: 300, h: 40 }, props: { blocks: fixed } }] }] }, { customer: { name: "Someone Else", first_name: "Someone" } }) as any;
  assert.equal(VariableBlocks.plain(printed.pages[0].children[0].props.blocks, () => "?"), `Dear ${now.sample}, hello`, "the PDF prints the fixed words, whatever the job");
  const told = await run("document_template_variable_insert", { node_id: "var_test", variable: name.variable, replace: now.sample });
  assert.ok(!told.error, JSON.stringify(told));
  await run("document_template_variable_change", { node_id: "var_test", variable: "Customer name", to_words: "Homeowner" });
  assert.equal(VariableBlocks.plain(await text(), () => "[x]"), "Dear Homeowner, hello");
});

test("the agreement a template is about sets its title and its amounts together, and no choice is what it always was", async () => {
  const { saveDocumentInstance } = await import("../documents/storage.js"), { projectAccount } = await import("../documents/account.js");
  const project = "prj_variables", base = { organization_id: ctx.orgId, project_id: project, branch_id: "default", revision: 1, status: "signed" };
  await saveDocumentInstance(ctx.orgId, "doc_var_roof", { ...base, id: "doc_var_roof", document_type: "proposal", title: "Roof replacement", params: { amount_cents: 1_000_000 }, delivery: { signed_at: "2026-11-01T12:00:00.000Z" } } as any, { createOnly: true });
  await saveDocumentInstance(ctx.orgId, "doc_var_gutters", { ...base, id: "doc_var_gutters", document_type: "contract", title: "Gutters", params: { amount_cents: 250_000 }, delivery: { signed_at: "2026-12-01T12:00:00.000Z" } } as any, { createOnly: true });
  const of = async (pick?: string) => { const account = await projectAccount(ctx.orgId, project, { pick }) as any; return [account.contract_title, account.contract_cents, account.total_cents]; };
  assert.deepEqual(await of("latest_signed"), ["Gutters", 250_000, 250_000]);
  assert.deepEqual(await of("first_signed"), ["Roof replacement", 1_000_000, 1_000_000]);
  assert.deepEqual(await of("latest_signed_proposal"), ["Roof replacement", 1_000_000, 1_000_000]);
  assert.deepEqual(await of(""), await of(undefined));
  const made = await projectAccount(ctx.orgId, project, { pick: "latest_signed", sourceDocumentId: "doc_var_roof" }) as any;
  assert.equal(made.contract_title, "Roof replacement", "a change order made for one agreement stays with it");
});
