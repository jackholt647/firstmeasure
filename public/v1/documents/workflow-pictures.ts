// A document workflow's picture for the Template Studio (documents/thumbnails.ts): the step a person would recognize it
// by, drawn by the workflow runtime itself (libraries/doc-workflow) with a sample job in it, as it looks on a phone. A
// workflow with no step that has anything to fill in is drawn as its list of steps. The sample job exists only in the
// page the picture is taken of: nothing is written, and the page can reach nothing outside itself.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { withSharedBrowser } from "../platform/shared_browser.js";
import { DOCUMENT_BROWSER_ARGS, resolveBrowserExecutablePath } from "./pdf.js";
import { embeddedFontFaces, escapeInlineScript, escapeJsonPayload, readLibraryFile } from "./render.js";
import { withSamplePhotos } from "./sample-media.js";
import { builtinPreviews } from "./widgets/samples.js";

/** Most proposal workflows open by asking what the job is and for its measurements, and all end in a review: those
 *  steps look the same everywhere, so another step says more about this workflow. */
const SHARED_KINDS = ["piece_select", "piece_picker", "measurements", "review", "generate_document"];
const SIZE = { width: 460, height: 460 };

const kindsOf = (step: JsonObject) => {
  const sections = asArray(step.sections).map(asObject).flatMap((section) => asArray(section.items));
  return (sections.length ? sections : asArray(step.items)).map((item) => cleanText(asObject(item).kind)).filter(Boolean);
};
export const workflowSteps = (definition: JsonObject) => asArray(definition.steps).map(asObject).filter((step) => cleanText(step.id));

/** The step shown: the one chosen, else the first that is this workflow's own, else the first with anything on it. */
export function workflowPictureStep(definition: JsonObject, chosen = ""): JsonObject | null {
  const steps = workflowSteps(definition).filter((step) => kindsOf(step).length);
  return steps.find((step) => cleanText(step.id) === chosen)
    || steps.find((step) => kindsOf(step).some((kind) => !SHARED_KINDS.includes(kind)))
    || steps.find((step) => !kindsOf(step).every((kind) => kind === "review"))
    || null;
}

const line = (id: string, name: string, quantity: number, unit: string, unit_price: number, description = "") => ({
  id, type: "scope_item", name, display_name: name, description, quantity: String(quantity), unit, unit_price, base_price: unit_price, included: false, price_driving: true, selection: { mode: "fixed", selected: true }, children: []
});
const LINES: Record<string, JsonObject[]> = {
  roof_replacement: [line("l1", "Architectural shingles", 28, "sq", 385), line("l2", "Ice and water barrier", 4, "sq", 140), line("l3", "Ridge vent and caps", 46, "ft", 14)],
  gutters: [line("l1", "Seamless 5 inch gutters", 180, "ft", 14), line("l2", "Downspouts", 60, "ft", 12), line("l3", "Gutter guards", 180, "ft", 9)],
  // Any other work (a kitchen, a service visit, a change): lines every job has.
  other: [line("l1", "Materials", 1, "job", 4200), line("l2", "Installation labor", 24, "hours", 95), line("l3", "Cleanup and disposal", 1, "job", 350)],
  siding_replacement: [line("l1", "Vinyl siding", 21, "sq", 620), line("l2", "Weather barrier", 21, "sq", 85), line("l3", "Corner trim", 96, "ft", 11)]
};
const OPTIONS = [["good", "Good", "30 year shingles", 14200], ["better", "Better", "Lifetime shingles", 16755], ["best", "Best", "Impact-resistant shingles", 21100]] as const;

/** The sample job a workflow is drawn with: the template samples, in the shapes the workflow's own steps write. */
export function workflowSampleParams(definition: JsonObject): JsonObject {
  const declared = asObject(asObject(definition.contract).params);
  const params = asObject(builtinPreviews().scope({ params: declared }).params);
  const pieces = workflowSteps(definition).flatMap((step) => asArray(step.items).map(asObject)).flatMap((item) => asArray(item.pieces).map(asObject));
  // A workflow's own starting values (its options, its pieces) say more about it than the sample's.
  for (const [key, raw] of Object.entries(declared)) {
    const value = asObject(raw).default;
    if (Array.isArray(value) && value.length) params[key] = structuredClone(value);
  }
  const first = cleanText(asObject(asArray(params.scope_pieces)[0]).template_id) || cleanText(asObject(pieces[0]).id);
  const choices = asArray(params.scope_pieces).some((piece) => cleanText(asObject(piece).variant) === "options");
  const lines = choices
    ? OPTIONS.map(([id, name, description, price]) => ({ ...line(id, name, 1, "job", price, description), selection: { mode: "choice", group_id: "sample_options", selected: id === "better", selectable_by: ["internal", "customer"] } }))
    : LINES[first] || (/roof|shingle/i.test(JSON.stringify(definition.steps ?? [])) ? LINES.roof_replacement! : LINES.other!);
  for (const [key, raw] of Object.entries(declared)) {
    const items = cleanText(asObject(asObject(raw).items).type);
    if (items === "pricebook_line" && !asArray(asObject(raw).default).length) params[key] = structuredClone(lines);
  }
  if (!declared.scope_items) params.scope_items = structuredClone(lines);
  params.account = { ...asObject(params.account), bill_options: [
    { id: "deposit", value: "deposit", label: "Deposit", description: "Due when they signed", price_cents: 502650 },
    { id: "final", value: "final", label: "Final payment", description: "Due on completion", price_cents: 1172850 },
    { id: "other", value: "other", label: "Something else" }
  ] };
  params.bill = "deposit";
  // A choice from a fixed list shows one of its own options.
  for (const step of workflowSteps(definition)) for (const raw of [...asArray(step.items), ...asArray(step.sections).map(asObject).flatMap((section) => asArray(section.items))]) {
    const item = asObject(raw), key = /^params\.([A-Za-z]\w*)$/.exec(cleanText(item.writes))?.[1];
    const options = asArray(item.options).map((option) => typeof option === "string" ? option : cleanText(asObject(option).value) || cleanText(asObject(option).id)).filter(Boolean);
    if (key && cleanText(item.kind) === "select" && options.length && !options.includes(cleanText(params[key]))) params[key] = options[0];
  }
  return params;
}

const PIECES = [
  { id: "roof_replacement", name: "Roof replacement", description: "Roof covering, flashing and accessories.", icon: "fa-house-chimney" },
  { id: "gutters", name: "Gutters", description: "Gutters, downspouts and guards.", icon: "fa-water" },
  { id: "siding_replacement", name: "Siding", description: "Wall covering, trim and weather barrier.", icon: "fa-layer-group" }
];

export type WorkflowPicture = { definition: JsonObject; step: string; audience: string; params: JsonObject; titles: string[]; primary: string };
/** Everything the picture depends on. */
export function workflowPicture(definition: JsonObject, brand: JsonObject, chosen = ""): WorkflowPicture {
  const step = workflowPictureStep(definition, chosen);
  const audiences = asArray(step?.audience).map(cleanText);
  const primary = cleanText(asObject(brand.colors).primary) || cleanText(brand.primary);
  return {
    definition, step: cleanText(step?.id), audience: audiences.includes("internal") || !audiences.length ? "internal" : audiences[0]!, params: workflowSampleParams(definition),
    titles: workflowSteps(definition).map((entry) => cleanText(entry.navigation_title) || cleanText(entry.title) || cleanText(entry.id)).slice(0, 6),
    primary: /^#[0-9a-f]{3,8}$/i.test(primary) ? primary : "#1f2937"
  };
}

let icons: Promise<string> | null = null;
/** The icon font the portal's icons come from, put in the page (it has no address to load one from). */
const iconCss = () => icons ||= (async () => {
  const { readFile } = await import("node:fs/promises");
  const { browserLibraryFile } = await import("./widgets/samples.js");
  const kit = browserLibraryFile("../app-kit/v1/", new URL("./widgets/samples.ts", import.meta.url).href);
  const [css, font] = await Promise.all([readFile(`${kit}/icons.css`, "utf8"), readFile(`${kit}/fonts/fa-solid-900.woff2`)]);
  return `${css}\n@font-face{font-family:"Font Awesome 6 Free";font-style:normal;font-weight:900;src:url(data:font/woff2;base64,${font.toString("base64")}) format("woff2")}`;
})().catch(() => "");

const diagram = (picture: WorkflowPicture) => `<ol class="steps">${picture.titles.map((title, index) => `<li><b>${index + 1}</b><span>${title.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</span></li>`).join("")}</ol>`;

export async function drawWorkflowPicture(picture: WorkflowPicture): Promise<string> {
  const [model, widgets, runtime, fonts, fontAwesome] = await Promise.all([
    readLibraryFile("doc-model/firstmate-doc-model.js"), readLibraryFile("doc-widgets/firstmate-doc-widgets.js"), readLibraryFile("doc-workflow/firstmate-doc-workflow.js"), embeddedFontFaces(), iconCss()
  ]);
  const script = (source: string) => `<script>${escapeInlineScript(source)}</script>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${fonts}\n${fontAwesome}
:root{--primary:${picture.primary};--fm-primary:${picture.primary}}
*,*::before,*::after{animation:none!important;transition:none!important}
body{margin:0;background:#fff;color:#111827;font-family:Montserrat,Arial,sans-serif;overflow:hidden}
#host{height:${SIZE.height}px;display:flex}
/* What is filled in, not the buttons that edit it: at a card's size they only crowd the step's title. */
.fmdw-foot,.fmdw-lir-stale,.fmdw-lir-settings-btn,[data-fmdw-lir-generate],[data-fmdw-lir-pricebook],[data-fmdw-lir-add],.fmdw-lir .fmdw-icon-btn{display:none!important}
.steps{list-style:none;margin:0;padding:34px 30px;width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:14px}
.steps li{display:flex;align-items:center;gap:16px;border:1px solid #e4e7ec;border-radius:14px;padding:15px 18px;font-size:19px;font-weight:700}
.steps b{flex:none;width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:var(--primary);color:#fff;font-size:16px}
</style></head><body><div id="host">${diagram(picture)}</div>
<script type="application/json" id="data">${escapeJsonPayload(await withSamplePhotos({ ...picture, pieces: PIECES }))}</script>
${picture.step ? `${script(model)}${script(widgets)}${script(runtime)}${script(`(function(){
  var host=document.getElementById("host"), fallback=host.innerHTML;
  try {
    var data=JSON.parse(document.getElementById("data").textContent), ids=data.definition.steps.map(function(step){return step.id;});
    host.innerHTML="";
    FMDocWorkflow.mount(host,{ workflow:data.definition, audience:data.audience, flows:false, showWorkflowTitle:false,
      state:{ params:data.params, outputs:{}, current_step:data.step, completed_steps:ids.slice(0,ids.indexOf(data.step)) },
      scope:{ project:data.params.project||{}, customer:data.params.customer||{} }, onWrite:function(){},
      services:{ pieceCatalog:function(){return Promise.resolve(data.pieces);}, pricebook:{ pick:function(){return Promise.resolve([]);}, category:function(){return [];}, getState:function(){return {items:[]};} }, media:{ photos:function(){return [];}, url:function(){return "";} } } });
    if(!host.querySelector("[data-fmdw-items]")||!host.querySelector("[data-fmdw-items]").children.length) throw new Error("empty");
  } catch(error) { host.innerHTML=fallback; }
})();`)}` : ""}</body></html>`;
  return withSharedBrowser({ executablePath: await resolveBrowserExecutablePath(), args: DOCUMENT_BROWSER_ARGS }, async (browser) => {
    const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 1.2, isMobile: false, reducedMotion: "reduce" });
    try {
      await page.route("**/*", (route) => /^(data:|blob:|about:)/.test(route.request().url()) ? route.continue() : route.abort());
      await page.setContent(html, { waitUntil: "domcontentloaded" });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      const bytes = await page.screenshot({ type: "jpeg", quality: 82 });
      return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}
