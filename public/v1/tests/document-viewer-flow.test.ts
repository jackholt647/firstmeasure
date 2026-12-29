import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";

// The agentic document viewer (GP-577, documents/viewer-flow.ts): a document opened to look at has its own conversation,
// opened with where the document stands and answers that fit it, with the document in the prompt every turn; looking at a
// draft never makes the viewer the flow remembered on it (a draft still opens in the flow that made it).
const dir = await mkdtemp(path.join(os.tmpdir(), "document-viewer-flow-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(dir, "platform"), PRICEBOOK_STORAGE_ROOT: path.join(dir, "pricebook"), FIRSTMEASURE_STORAGE_ROOT: path.join(dir, "firstmeasure"), FIRSTMEASURE_INDEX_DB_PATH: path.join(dir, "index.sqlite"), PLATFORM_HEARTBEAT_DISABLED: "1" });
after(async () => { await closePlatformFixtureStores(); await rm(dir, { recursive: true, force: true }).catch(() => {}); });

const ORG = "org_document_viewer";
const owner = { orgId: ORG, userId: "owner", role: "owner", permissions: { "*": true }, branchId: "default", capabilities: { effectiveByKey: { "apps.assistant": true } }, applicationAccess: { management: { enabled: true, permissions: { "*": true } } } } as any;

test("the document viewer's conversation: opening, answers and context from the document, never remembered on it", async () => {
  await import("../src/app.js").catch(() => null);
  const platform = await import("../platform/storage.js");
  await platform.createOrganization({ id: ORG, name: "Document viewer" });
  const viewer = await import("../documents/viewer-flow.js");
  const agentic = await import("../flows/agentic.js");
  const { saveFlow } = await import("../flows/service.js");
  await saveFlow(owner, { id: viewer.DOCUMENT_VIEW_FLOW_ID, publish: true, definition: { schema_version: 2, name: "Document", kind: "agentic", start: "help", steps: [{ id: "help", title: "Help with the document", blocks: [] }],
    agent: { title: "Document", instructions: "Help with the document.", open: "preview", subject: "document", opening: [{ content: "What would you like to know?" }], editor: {
      opening: [{ when: { field: "locked", operator: "equals", value: true }, content: "{about} It is locked, so ask me anything about it." }, { content: "{about} Tell me what to change, or ask me anything about it." }],
      suggestions: [{ say: "How do I make a change order?", when: { field: "amendable", operator: "equals", value: true } }, { say: "What's included in the price?", when: { match: "all", rules: [{ field: "locked", operator: "equals", value: true }, { field: "priced", operator: "equals", value: true }] } },
        { say: "Check it for mistakes", when: { field: "locked", operator: "equals", value: false } }, { say: "Send it to the customer", when: { field: "draft", operator: "equals", value: true } }, { say: "Summarize it" }] }, widgets: [{ id: "preview", label: "Document", source: "host" }, { id: "send", label: "Send", source: "host" }] } } as any });
  const service = await import("../documents/service.js");
  const store = await import("../documents/storage.js");
  const lines = [{ id: "line_a", type: "scope_item", name: "Roof replacement", quantity: 2, unit: "sq", unit_price: 500, base_price: 500 }];
  const { document } = await service.createDocumentInstance(ORG, "proj_viewer_1", { document_type: "change_order", template_id: "tpl_change_order_default", title: "Change order: gutters", params: { scope_items: lines } }, owner) as any;
  const id = String(document.id);

  const opened = await agentic.ensureAgenticFlowConversation(owner, viewer.DOCUMENT_VIEW_FLOW_ID, { document_id: id });
  // Looking is not working on it: the draft keeps no viewer flow (else it would open in the viewer's flow from now on).
  assert.equal((await store.readDocumentInstance(ORG, id) as any).metadata?.agentic_flow_id, undefined);
  const [first] = await agentic.agenticOpeningLines(owner, viewer.DOCUMENT_VIEW_FLOW_ID, { document_id: id }, []);
  assert.match(String(first!.content), /Change order: gutters is a change order for \$1,000\.00, a draft/);
  assert.deepEqual(first!.suggested_replies, ["Check it for mistakes", "Send it to the customer", "Summarize it"]);
  const prompt = await agentic.agenticFlowConversationContext(owner, String(opened.thread.subject_id));
  assert.match(prompt, /The open document: "Change order: gutters"/);
  assert.match(prompt, /Roof replacement: 2 sq \$1,000\.00/);
  assert.match(prompt, /Change it when they ask/);

  assert.match(prompt, /Working in an open editor/);

  // A signed one is locked: it answers, and a change goes on a change order.
  await platform.upsertDocument(ORG, "documents", { id, data: { ...(await store.readDocumentInstance(ORG, id) as any), status: "signed" } }, { replace: true });
  const [locked] = await agentic.agenticOpeningLines(owner, viewer.DOCUMENT_VIEW_FLOW_ID, { document_id: id }, []);
  assert.match(String(locked!.content), /signed by the customer\. It is locked/);
  assert.deepEqual(locked!.suggested_replies, ["How do I make a change order?", "What's included in the price?", "Summarize it"]);
  const lockedPrompt = await agentic.agenticFlowConversationContext(owner, String(opened.thread.subject_id));
  assert.match(lockedPrompt, /nothing on it can change/);
  assert.doesNotMatch(lockedPrompt, /Working in an open editor/);
});
