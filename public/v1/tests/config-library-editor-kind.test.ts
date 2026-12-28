import assert from "node:assert/strict";
import test from "node:test";

// What each visual editor is, as data (config-library/kinds/editor_kind.ts, docs/architecture/visual-editors.md).
process.env.CONFIG_LIBRARY_SOURCE = "snapshot";
const { registerAllLibraryKinds } = await import("../config-library/kinds/index.js");
const { checkEntry } = await import("../config-library/writes.js");
const { libraryKind } = await import("../config-library/kinds.js");
registerAllLibraryKinds();
const errors = (id: string, data: unknown) => checkEntry("editor_kind", id, data, null).errors.join(" ");
const template = { title: "Document template", icon: "fa-file-lines", flow: "template_edit", chat_width: 26, palette: { desktop: "right", phone: "bottom" } };

test("an editor is described by its icon, its conversation and where its tools sit, and pages may read it", () => {
  assert.equal(errors("document_template", template), "");
  assert.equal(errors("message", { title: "Message", icon: "fa-envelope" }), "", "only a title and an icon are needed");
  assert.equal(libraryKind("editor_kind")!.browser, true);
});

test("it holds nothing else: no markup, code or access", () => {
  assert.notEqual(errors("document_template", { ...template, icon: "<i>" }), "");
  assert.notEqual(errors("document_template", { ...template, permission: "x" }), "");
  assert.notEqual(errors("document_template", { ...template, palette: { desktop: "middle" } }), "");
  assert.notEqual(errors("document_template", { ...template, chat_width: 90 }), "");
});
