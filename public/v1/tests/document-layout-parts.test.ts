// What the assistant can put on a page beside words and pictures (GP-758): charts, codes, tables that add themselves up,
// page numbers, and wording that keeps its look. Drawn by the real renderer; LAYOUT_PARTS_SHOTS keeps the pictures.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { Browser } from "playwright-core";
import { FMDocModel } from "../documents/schemas.js";
import { asArray, asObject, type JsonObject } from "../agents/util.js";

const shots = process.env.LAYOUT_PARTS_SHOTS || "";
let browser: Browser, storageRoot = "";
let applyLayoutChanges: typeof import("../documents/editing-assistant.js").applyLayoutChanges, applyTextEdits: typeof import("../documents/text-edits.js").applyTextEdits;
let outline: typeof import("../documents/editing-assistant.js").outline, pageFacts: typeof import("../documents/document-facts.js").pageFacts, buildRenderHarnessHtml: typeof import("../documents/render.js").buildRenderHarnessHtml;
before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "layout-parts-"));
  Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: storageRoot, PRICEBOOK_STORAGE_ROOT: path.join(storageRoot, "pricebook"), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_JOB_WORKERS: "0", WORK_SCHEDULER_DISABLED: "1", V1_LOG_LEVEL: "error", OPENAI_API_KEY: "" });
  await import("../src/app.js");
  ({ applyLayoutChanges, applyTextEdits, outline } = await import("../documents/editing-assistant.js"));
  ({ pageFacts } = await import("../documents/document-facts.js"));
  ({ buildRenderHarnessHtml } = await import("../documents/render.js"));
  const { DOCUMENT_BROWSER_ARGS, resolveBrowserExecutablePath } = await import("../documents/pdf.js"), { chromium } = await import("playwright-core");
  browser = await chromium.launch({ executablePath: await resolveBrowserExecutablePath(), args: DOCUMENT_BROWSER_ARGS });
});
after(async () => { await browser?.close(); await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined); });

const heading = { id: "title", type: "text", name: "Title", anchor: "flow", frame: { x: 0, y: 0, w: 480, h: "auto", rot: 0 }, style: {}, props: { blocks: [
  { id: "b1", type: "paragraph", style: "h1", runs: [{ text: "How long roofs last", bold: true }] }, { id: "b2", type: "paragraph", style: "small", align: "center", runs: [{ text: "Years, on average" }] }] } };
const documentWith = (children: JsonObject[]) => { const doc = FMDocModel.createDocument({}) as JsonObject; asObject(asArray(doc.pages)[0]).children = [{ id: "body", type: "frame", name: "Body", frame: { x: 54, y: 54, w: 504, h: "auto", layout: "flow" }, props: { flow: { direction: "column", gap: 12, padding: [0, 0, 0, 0] } }, children: FMDocModel.deepClone(children) }]; return doc; };
const all = (definition: JsonObject) => { const found: JsonObject[] = []; const visit = (value: unknown) => { if (Array.isArray(value)) return value.forEach(visit); if (!value || typeof value !== "object") return; const node = value as JsonObject; if (node.id && node.type) found.push(node); Object.values(node).forEach(visit); }; visit(definition); return found; };

async function draw(definition: JsonObject, name: string, width = 700) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.setContent(await buildRenderHarnessHtml({ resolved_definition: definition, theme: {}, title: name, scope: { params: {}, outputs: {} } } as Parameters<typeof buildRenderHarnessHtml>[0]), { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => (window as Window & { __fmdocReady?: boolean }).__fmdocReady === true, undefined, { timeout: 20_000 });
  if (shots) writeFileSync(`${shots}/${name}.png`, await page.screenshot({ fullPage: true }));
  const boxes = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-node-id]")].map((element) => { const box = element.getBoundingClientRect(); return { id: element.dataset.nodeId || "", x: box.x, y: box.y, w: box.width, h: box.height, text: element.innerText }; }));
  await page.close();
  return new Map(boxes.map((box) => [box.id, box]));
}

const DATA = [{ label: "Metal", value: 50 }, { label: "Tile", value: 100 }, { label: "Asphalt shingles", value: 25 }];

test("a chart is boxes and text drawn to scale, in bars or columns", async () => {
  for (const kind of ["bars", "columns"]) {
    const doc = documentWith([heading]);
    await applyLayoutChanges("org_parts", doc, [{ op: "insert_chart", ...(kind === "bars" ? { after: "title" } : { inside: String(asObject(asArray(doc.pages)[0]).id), x: 54, y: 160 }), kind, data: DATA, title: "Years a roof lasts", after_number: "years" }]);
    const nodes = all(doc), boxes = await draw(doc, `chart-${kind}`);
    const size = (label: string) => { const node = nodes.find((entry) => entry.name === `${label} ${kind === "bars" ? "bar" : "column"}`); assert.ok(node, `${label} has its bar`); const box = boxes.get(String(node.id)); assert.ok(box, `${label} is drawn`); return kind === "bars" ? box.w : box.h; };
    assert.ok(Math.abs(size("Tile") / size("Metal") - 2) < 0.06, `${kind}: 100 is twice 50 (${size("Tile")} and ${size("Metal")})`);
    assert.ok(Math.abs(size("Metal") / size("Asphalt shingles") - 2) < 0.1, `${kind}: 50 is twice 25`);
    assert.ok([...boxes.values()].some((box) => box.text.trim() === "100 years"), "the number is written beside it");
  }
  await assert.rejects(applyLayoutChanges("org_parts", documentWith([heading]), [{ op: "insert_chart", after: "title", data: [{ label: "Only", value: 1 }] }]), /at least two/);
});

test("a chart fits a website page at a computer's and a phone's width", async () => {
  const doc = { ...(FMDocModel.createDocument({ kind: "view" }) as JsonObject), root: { id: "root", type: "frame", frame: { x: 0, y: 0, w: 720, h: "auto" }, props: { flow: { direction: "column", gap: 0, padding: [0, 0, 0, 0] } }, children: [
    { id: "section", type: "frame", anchor: "flow", frame: { x: 0, y: 0, w: 720, h: "auto" }, props: { flow: { direction: "column", gap: 12, padding: [32, 40, 32, 40] } }, children: [heading] }] } } as JsonObject;
  await applyLayoutChanges("org_parts", doc, [{ op: "insert_chart", after: "title", data: DATA, title: "Years a roof lasts" }]);
  const nodes = all(doc), id = (label: string) => String(nodes.find((entry) => entry.name === `${label} bar`)?.id);
  for (const width of [1200, 390]) {
    const boxes = await draw(doc, `chart-web-${width}`, width), tile = boxes.get(id("Tile")), metal = boxes.get(id("Metal"));
    assert.ok(tile && metal, "the bars are drawn");
    assert.ok(tile.x + tile.w <= width, `${width}: nothing runs off the side`);
    assert.ok(Math.abs(tile.w / metal.w - 2) < 0.25, `${width}: still to scale (${tile.w} and ${metal.w})`);
  }
});

test("a QR code goes to the address given, or to the company's website", async () => {
  const doc = documentWith([heading]);
  await applyLayoutChanges("org_parts", doc, [{ op: "insert_qr", after: "title" }, { op: "insert_qr", after: "title", link: "https://example.com/estimate" }]);
  const codes = all(doc).filter((node) => asObject(node.props).widget === "doc.qr@1").map((node) => [asObject(asObject(node.props).config).url, asObject(node.bind).if ?? null]);
  assert.deepEqual(codes.sort(), [["https://example.com/estimate", null], ["{{org.website}}", "not_empty(org.website)"]]);
  await assert.rejects(applyLayoutChanges("org_parts", documentWith([heading]), [{ op: "insert_qr", after: "title", link: "example" }]), /whole address/);
});

test("a table can add up its own last row", async () => {
  const doc = documentWith([heading]);
  await applyLayoutChanges("org_parts", doc, [{ op: "insert_table", after: "title", rows: [["Item", "Price"], ["Tear-off", "$500"], ["Shingles", "$1,250.50"], ["Total", ""]], totals: [2] }]);
  const table = all(doc).find((node) => node.type === "table")!, boxes = await draw(doc, "table-total");
  assert.match(boxes.get(String(table.id))!.text, /1,750\.50/);
  await applyLayoutChanges("org_parts", doc, [{ op: "set_table", node_id: table.id, rows: [["Item", "Price"], ["Tear-off", "$700"], ["Shingles", "$1,250.50"], ["Total", ""]], totals: [2] }]);
  assert.match((await draw(doc, "table-total-2")).get(String(table.id))!.text, /1,950\.50/, "and adds up again when a price changes");
});

test("page numbers and the page's color belong to the document", async () => {
  const doc = documentWith([heading]);
  assert.equal(pageFacts(doc).page_numbers, false);
  await applyLayoutChanges("org_parts", doc, [{ op: "page_numbers" }, { op: "page_setup", page_color: "#101828" }]);
  assert.equal(pageFacts(doc).page_numbers, true);
  assert.equal(asObject(doc.settings).page_background, "#101828");
  await applyLayoutChanges("org_parts", doc, [{ op: "page_numbers", visible: false }]);
  assert.equal(pageFacts(doc).page_numbers, false);
});

test("new words keep the look of the line they replace", () => {
  const doc = documentWith([heading]);
  applyTextEdits(doc, [{ node_id: "title", text: "What a roof costs\nIn dollars\nThis year" }]);
  const blocks = asArray(asObject(all(doc).find((node) => node.id === "title")!.props).blocks).map(asObject);
  assert.deepEqual(blocks.map((block) => [asObject(asArray(block.runs)[0]).text, block.style, block.align]), [["What a roof costs", "h1", "left"], ["In dollars", "small", "center"], ["This year", "small", "center"]]);
  assert.equal(asObject(asArray(blocks[0].runs)[0]).bold, true);
});

test("the assistant reads a long text whole", () => {
  const long = "This agreement covers the roof and the gutters. ".repeat(30).trim(), doc = documentWith([heading, { ...heading, id: "terms", props: { blocks: [{ id: "b9", type: "paragraph", runs: [{ text: long }] }] } }]);
  assert.ok(JSON.stringify(outline(doc, doc)).includes(long));
});
