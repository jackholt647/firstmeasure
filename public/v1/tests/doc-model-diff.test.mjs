// The ops that turn one version of a document into another (FMDocModel.diffDocument): how one document's own changes
// are saved (docs/architecture/document-as-sent-editing.md).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const M = createRequire(import.meta.url)("../../libraries/doc-model/firstmate-doc-model.js");
const text = (id, words) => ({ id, type: "text", frame: { x: 0, y: 0, w: 100, h: "auto" }, style: { fill: "#fff" }, props: { blocks: [{ id: `b_${id}`, type: "paragraph", runs: [{ text: words }] }] }, bind: { props: { "props.media": "{{org.logo_url}}" } } });
const base = () => ({ id: "d", kind: "document", settings: { paper: "letter", columns: 1 }, pages: [
  { id: "p1", role: "body", children: [{ id: "body", type: "frame", props: { flow: { gap: 4 } }, children: [text("a", "One"), text("b", "Two"), text("c", "Three")] }] },
  { id: "p2", role: "body", children: [text("x", "Back")] }
] });
const check = (after, options) => {
  const before = base(), ops = M.diffDocument(before, after, options), done = M.applyOverrides(before, ops);
  assert.equal(done.skipped.length, 0);
  assert.ok(M.sameValue(done.document.pages, after.pages), "the ops give the other version");
  assert.deepEqual(before, base(), "the first version is left as it is");
  return ops;
};

test("nothing changed is nothing to save", () => assert.deepEqual(check(base()), []));

test("each setting is its own op", () => {
  const after = base(), a = after.pages[0].children[0].children[0];
  a.style.fill = "#000"; a.props.blocks[0].runs[0].text = "Uno"; after.settings.columns = 2;
  assert.deepEqual(check(after).map((op) => [op.op, op.node_id || "", op.prop]), [["doc.set", "", "settings.columns"], ["node.set", "a", "style.fill"], ["node.set", "a", "props.blocks"]]);
});

test("a binding whose key is a path is set whole", () => {
  const after = base();
  after.pages[0].children[0].children[0].bind.props["props.media"] = "";
  assert.deepEqual(check(after).map((op) => op.prop), ["bind.props"]);
  assert.deepEqual(M.applyOverrides(base(), check(after)).document.pages[0].children[0].children[0].bind, { props: { "props.media": "" } });
});

test("parts added, moved and removed", () => {
  const after = base(), body = after.pages[0].children[0];
  body.children = [body.children[2], text("n", "New"), body.children[0]];
  const ops = check(after);
  assert.ok(ops.some((op) => op.op === "node.insert" && op.node.id === "n"));
  assert.ok(ops.some((op) => op.op === "node.remove" && op.node_id === "b"));
});

test("a group around what was there, and taken apart again", () => {
  const after = base(), body = after.pages[0].children[0];
  body.children = [{ id: "g", type: "frame", children: [body.children[0], body.children[1]] }, body.children[2]];
  check(after);
  const back = M.diffDocument(after, base());
  assert.ok(M.sameValue(M.applyOverrides(after, back).document.pages, base().pages));
});

test("pages added, moved and removed, with what moved off them", () => {
  const after = base();
  after.pages[1].children = [];
  after.pages = [{ id: "p3", role: "body", children: [text("y", "Front")] }, after.pages[0]];
  after.pages[1].children.push(text("x", "Back"));
  check(after);
});

test("settings saved elsewhere are left out", () => {
  const after = Object.assign(base(), { data: { price: 4 }, theme_ref: { theme_id: "t" } });
  assert.deepEqual(M.diffDocument(base(), after, { skip: ["data", "theme_ref"] }), []);
});
