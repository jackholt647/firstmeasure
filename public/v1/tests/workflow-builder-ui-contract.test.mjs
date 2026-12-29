import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const studio = await readFile(new URL("../../libraries/apps/documents/studio.js", import.meta.url), "utf8");
const workflowEditor = await readFile(new URL("../../libraries/doc-workflow/firstmate-workflow-editor.js", import.meta.url), "utf8");
const workflowLines = await readFile(new URL("../../libraries/doc-workflow/workflow-lines.js", import.meta.url), "utf8");
const flowEditor = await readFile(new URL("../../libraries/flows/flow-editor.js", import.meta.url), "utf8");
const canvas = await readFile(new URL("../../libraries/flows/workflow-canvas.js", import.meta.url), "utf8");
const visualEditor = await readFile(new URL("../../libraries/visual-editor/firstmate-visual-editor.js", import.meta.url), "utf8");
const runtime = await readFile(new URL("../../libraries/doc-workflow/firstmate-doc-workflow.js", import.meta.url), "utf8");
const renderer = await readFile(new URL("../../libraries/doc-renderer/firstmate-doc-renderer.js", import.meta.url), "utf8");
const widgets = await readFile(new URL("../../libraries/doc-widgets/firstmate-doc-widgets.js", import.meta.url), "utf8");
const docEditor = await readFile(new URL("../../libraries/doc-editor/firstmate-doc-editor.js", import.meta.url), "utf8");
const webEditor = await readFile(new URL("../../libraries/apps/web-editor/app.js", import.meta.url), "utf8");

// GP-746: a document's workflow and a call script are edited in the editor every workflow has (libraries/flows/flow-editor.js),
// as cards of lines. What a person can do there is proven in workflow-editor-cards-browser, workflow-editor-field-card-browser,
// workflow-sample-values-browser and editor-one-tray-browser; this says who owns what.
test("workflow builder is a thin wrapper around the one workflow editor", () => {
  assert.match(studio, /FMWorkflowEditor\.mount\(canvas/);
  assert.match(workflowEditor, /FirstMateFlowEditor\.mount\(container/);
  assert.match(flowEditor, /FirstMateWorkflowCanvas\.mount\(host, adapter\)/);
  for (const own of [/FMVisualEditor/, /contenteditable/i, /data-fme-undo/, /EF\.head|\.head\(\{/, /createDocument/]) assert.doesNotMatch(workflowEditor, own, `it draws no editor of its own (${own})`);
  assert.doesNotMatch(studio, /fmdx-wf-page-canvas/);
  assert.doesNotMatch(studio, /application\/x-firstmate-workflow-kind/);
});

test("workflow preview plays in the documents' own player and does not persist preview answers", () => {
  assert.match(workflowEditor, /players\.mount\(el, \{ workflow: definition, state: \{ params: \{\}, outputs: \{\} \}, [^\n]*sample: true/);
  assert.doesNotMatch(workflowEditor, /onWrite/);
  assert.match(runtime, /data-fmdw-back title="[^>]*" Previous"/);
  assert.match(runtime, /'Submit'/);
});

test("workflow pages are kept as lines, a page drawn before is read as the lines it held", () => {
  assert.match(workflowEditor, /need\('workflow-lines\.js', 'FMWorkflowLines'\)/);
  assert.match(workflowEditor, /lines\.sections\(step\)/);
  assert.match(workflowLines, /function sectionsOfDesign\(step\)/);
  assert.match(workflowLines, /workflow_section/);
});

test("workflow field editing is direct, with no formula or key to read", () => {
  assert.doesNotMatch(widgets, /workflow-field-tools/);
  assert.doesNotMatch(widgets, /\["⋮", "↳", "⚙"\]/);
  assert.match(canvas, /data-add-answer/);
  assert.match(canvas, /class="wfc-tools" role="toolbar"/);
  assert.match(flowEditor, /const whenHtml|function whenHtml/);
  assert.match(widgets, /itemLabel: "Choice"/);
  assert.match(widgets, /itemFields: \[/);
});

test("workflow fields support descriptive and type-specific presentation", () => {
  assert.match(widgets, /fmdoc-workflow-field-description/);
  assert.match(widgets, /border-left: 3pt solid var\(--fmdoc-primary/);
  assert.match(widgets, /width: min\(100%,260pt\)/);
  assert.match(widgets, /fmdoc-workflow-input-shell/);
  assert.match(widgets, /kind === "currency" \? "0\.00"/);
  assert.match(widgets, /Collect payment/);
  assert.match(widgets, /key: "description", label: .*"Description"\)/);
  assert.match(docEditor, /case "textarea": control = textareaField/);
  assert.match(flowEditor, /const aboutField = \(block, at\)/);
  assert.match(flowEditor, /const lookField = \(block, at\)/);
  assert.match(workflowEditor, /set\(line, 'description', clean\(block\.description\)\)/);
});

test("runtime renders conditional workflow sections with entrance transitions", () => {
  assert.match(runtime, /function stepSections/);
  assert.match(runtime, /whenPasses\(section\.when/);
  assert.match(runtime, /fmdw-enter-grow/);
  assert.match(runtime, /presentation\.style/);
});

test("disabled template elements remain visible and non-interactive", () => {
  assert.match(runtime, /fmdw-capability-disabled/);
  assert.match(runtime, /item\.disabled === true/);
  assert.match(renderer, /fmdoc-capability-disabled/);
  assert.match(renderer, /documents\.payments/);
  assert.match(renderer, /aria-disabled/);
});

// GP-709, GP-746: a workflow (and a call script) opens in the editor frame's workspace, the assistant beside it, and what it
// has to set is closed until it is asked for. The palette's four places are still the page editors'.
test("the workflow workspace is the editor frame's, and the page editors' palette can be placed", () => {
  assert.match(studio, /EF\.workspace\([\s\S]*?flowId: scriptOpen\(\) \? CALL_SCRIPT_FLOW : WORKFLOW_FLOW/);
  assert.match(flowEditor, /class="fme-body efr-under"/);
  assert.match(docEditor, /const panelClosed = openShell && \(shell\.panel === "closed" \|\| panelOnSelection\);/);
  assert.match(docEditor, /if \(trayOn \|\| panelClosed\) state\.inspectorCollapsed = true;/);
  assert.match(visualEditor, /const PALETTE_PLACES = \['left', 'right', 'top', 'bottom'\];/);
  assert.match(visualEditor, /placePalette\(chromeOpts\.palette\);/);
  assert.match(visualEditor, /handle\.setPalette = placePalette;/);
  assert.match(visualEditor, /\.fmve-palette-right \.fmde-body > \.fmwe-ch-rail \{ order: 9; \}/);
});

// GP-726: the website page workspace matches the workflow workspace: palette on the right, a rail of icons only (its
// words are tooltips), the header and footer behind one menu, and a tablet preview between phone and desktop.
test("the website page workspace puts an icon-only palette on the right and previews a tablet", () => {
  assert.match(webEditor, /palette: EF\(\)\.palette\(kindOf\(\)\)/);
  assert.match(visualEditor, /\.fmde-shell-open \{ --fmwe-open-rail: 56px; \}/);
  assert.match(visualEditor, /\.fmde-shell-open \.fmde-body > \.fmwe-ch-rail \.fmwe-ch-railbtn span \{ display: none; \}/);
  assert.match(visualEditor, /data-ch-tab="\$\{esc\(tab\.id\)\}" title="\$\{esc\(tab\.label\)\}" aria-label="\$\{esc\(tab\.label\)\}"/);
  assert.match(docEditor, /"data-ed-site-chrome-menu": ""/);
  assert.doesNotMatch(docEditor, /el\("select", \{ class: "fmde-site-chrome-select"/);
  assert.match(docEditor, /\["tablet", "fa-tablet-alt", "Tablet preview"\]/);
  assert.match(webEditor, /state\.device === 'tablet' \? 820 : null/);
  assert.match(visualEditor, /const DEFAULT_DEVICE_PRESET = \{ mobile: 'iphone-15', tablet: 'ipad-air' \};/);
  assert.match(visualEditor, /return width > 0 && width <= 600;/);
});
