import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const publicRoot = path.resolve(import.meta.dirname, "..", "..");
const source = await readFile(path.join(publicRoot, "libraries/apps/checklists/app.js"), "utf8");

// FM-446: on a phone the Completes and customer access panels ran past the card (and off the screen),
// and the two switches in the Completes panel touched each other.
test("checklist Completes switches keep a gap and wrap", () => {
  assert.match(source, /\.fmcl-assignment-top\{[^}]*flex-wrap:wrap;[^}]*gap:/);
});

test("on phones the checklist dropdowns span the card instead of overflowing it", () => {
  const phone = source.match(/@media\(max-width:760px\)\{(.*)\}/)?.[1] || "";
  assert.match(phone, /\.fmcl-card-actions\{[^}]*position:relative/);
  assert.match(phone, /\.fmcl-card-actions \.fmcl-menu-wrap\{position:static\}/);
  assert.match(phone, /\.fmcl-assignment,\.fmcl-customer\{right:0;width:auto;box-sizing:border-box\}/);
});

// GP-418: on a phone the tab scrolled sideways: grids that hold a card's rows had an `auto` column, which cannot
// shrink below its widest row (a shopping item's quantity and tools, a supplier address, the note toolbar).
test("checklist row grids size their column minmax(0,1fr) so nothing pushes a card past the screen", () => {
  for (const rule of [".fmcl-items", ".fmcl-card-body", ".fmcl-drawer", ".fmcl-evidence-drawer.open", ".fmcl-requirement-grid"]) {
    const escaped = rule.replace(/[.]/g, "\\.");
    assert.match(source, new RegExp(`${escaped}\\{[^}]*grid-template-columns:minmax\\(0,1fr\\)`), rule);
  }
  assert.doesNotMatch(source, /\.fmcl-card\.detail \.fmcl-items\{grid-template-columns:1fr\}/);
});

test("on phones shopping and rating items take a second line instead of widening the row", () => {
  assert.match(source, /\.fmcl-shop-item \.fmcl-item-main\{display:grid;grid-template-columns:auto auto minmax\(0,1fr\) auto auto;/);
  assert.match(source, /\.fmcl-item:not\(\.is-todo\)>\.fmcl-item-main\{display:grid;grid-template-columns:minmax\(0,1fr\) auto auto;/);
  assert.match(source, /\.fmcl-md-toolbar\{flex-wrap:wrap;/);
  assert.match(source, /\.fmcl-content\{overflow-x:hidden;/);
});

// GP-434: "All checklists" is a desktop view. On a phone the view strip has no All tab and the tab opens the first
// checklist where it would have shown them all; crossing the phone width draws the strip again.
test("on phones there is no All checklists view: the first checklist opens instead", () => {
  assert.match(source, /const phone = narrow\(\);/);
  assert.match(source, /lists\.find\(\(checklist\) => checklist\.id === activeView\) \|\| \(phone \? lists\[0\] : null\)/);
  assert.match(source, /\$\{phone \? '' : `<button class="fmcl-tab [^`]*data-fmcl-view="all"/);
  assert.match(source, /if \(narrow\(\) !== wasNarrow\) \{/);
});
