import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { chromium, type Browser, type Page } from "playwright-core";

import { TEST_LIBRARY_AUTHOR, useLibraryStore } from "./helpers/config-library.js";

// The financing page a homeowner reads (docs/architecture/financing.md): the tick box, a page for one offer, the form
// each offer's button posts, the page while the lender's opens, and how it looks at every width. Nothing here reaches
// a lender: the offers are made up and every address outside the test is refused.

const LENDER = "https://lender.example.test/c/1/2/3?subId1=abc&subId2=portal";
const OFFER = {
  active: true, order: 10, provider: "Lender Co", product: "Personal loan", type: "personal_loan", headline: "Improve your home with a personal loan.",
  body: "Check your rate in 5 minutes.", facts: [], cta: "Continue to Lender Co", color: "#00ada8",
  tracking_url: "https://lender.example.test/c/1/2/3", tracking_params: { subId1: "click", subId2: "placement" },
  disclosure: "Not all applicants approved. Lender Co, Inc. (NMLS #1) is not a lender. All loans on its marketplace are made by regulated financial institutions. Equal Housing Opportunity.",
  placement_disclosure: "Lender Co (NMLS #1) is not a lender."
};
const HELOC = { ...OFFER, order: 20, provider: "Home Lender", product: "Home equity line of credit", type: "home_equity_line", headline: "Use your home's equity.", cta: "Continue to Home Lender", color: undefined, disclosure: "Home Lender NMLS #2. Equal Housing Opportunity." };
const PLACEMENT = {
  headline: "Financing available", body: "See financing options for your project.", cta: "See financing options",
  scan_hint: "Scan to see financing options", email_line: "Financing options for your project:",
  page: {
    title: "Financing options", intro: "Pay for your project over time. {{company}} uses FirstMate to show you options from lending partners; you apply with the lender directly.",
    footer: ["FirstMate may be compensated by its lending partners when you apply or are funded.", "FirstMate and {{company}} are not lenders."],
    consent: "Tell {{company}} when my loan is funded", consent_note: "They see that you opened, applied and were funded. Never your rate, the amount or a refusal.", moving: "Taking you to {{provider}}…"
  }
};
const LOGO = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let storageRoot = "", browser: Browser;
let page: typeof import("../financing/page.js"), service: typeof import("../financing/service.js");
const shots = process.env.SHOTS || "";

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-financing-page-"));
  Object.assign(process.env, { NODE_ENV: "test", FIRSTMATE_ENV: "test", PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), INTERNAL_STORAGE_ROOT: path.join(storageRoot, "internal"), PUBLIC_BASE_URL: "https://fin.test", V1_LOG_LEVEL: "error" });
  useLibraryStore();
  const { saveLibraryEntry } = await import("../platform/capability-library.js");
  const { putAsset } = await import("../config-library/assets.js");
  const logo = await putAsset({ bytes: LOGO, file_name: "lender.png" }, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_offer", "lender_personal", { ...OFFER, logo: `asset:${logo.sha256}` }, TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_offer", "lender_heloc", JSON.parse(JSON.stringify(HELOC)), TEST_LIBRARY_AUTHOR);
  await saveLibraryEntry("financing_placement", "default", PLACEMENT, TEST_LIBRARY_AUTHOR);
  page = await import("../financing/page.js"); service = await import("../financing/service.js");
  const { resolveBrowserExecutablePath } = await import("../documents/pdf.js");
  browser = await chromium.launch({ executablePath: await resolveBrowserExecutablePath(), headless: true });
});
after(async () => {
  await browser?.close();
  await (await import("../platform/sql_store.js")).closeSqlStoresForTests();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

/** The page as served, and what its form posted. */
async function open(query: { offer?: string; ref?: string; from?: string } = {}, viewport = { width: 1200, height: 900 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const tab: Page = await context.newPage();
  const posted: Array<{ path: string; origin: string; body: Record<string, string> }> = [], outside: string[] = [];
  const headers = { "Content-Security-Policy": page.FINANCING_PAGE_CSP };
  await context.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== "https://fin.test") { outside.push(url.toString()); return route.fulfill({ contentType: "text/html", body: "<h1>Lender</h1>" }); }
    if (url.pathname.startsWith("/v1/config-library/assets/")) return route.fulfill({ contentType: "image/png", body: LOGO });
    if (request.method() === "POST") {
      posted.push({ path: url.pathname, origin: (await request.allHeaders()).origin || "", body: Object.fromEntries(new URLSearchParams(request.postData() || "")) });
      const offer = service.financingOffers().find((entry) => url.pathname.endsWith(`/${entry.id}`))!;
      return route.fulfill({ contentType: "text/html; charset=utf-8", headers, body: page.renderFinancingHandoff({ offer, url: LENDER }) });
    }
    return route.fulfill({ contentType: "text/html; charset=utf-8", headers, body: page.renderFinancingPage("org_1", { name: "Acme Roofing", accent: "#b3261e" }, { from: query.from ?? "portal", ref: query.ref, offer: query.offer })! });
  });
  await tab.goto("https://fin.test/v1/financing/org_1");
  return { tab, posted, outside, close: () => context.close() };
}
const ref = () => service.financingProjectRef("org_1", "project_abc");

test("a button in the lender's own colour always carries white text at 4.5:1", () => {
  const contrast = (hex: string) => { const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) as [number, number, number]; return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05); };
  for (const own of ["#00ada8", "#00918c", "#ffff00", "#ffffff", "#123456", undefined, "red"]) assert.ok(contrast(page.financingButtonColor(own)) >= 4.5, String(own));
  assert.equal(page.financingButtonColor("#123456"), "#123456", "a colour that reads is left alone");
});

test("the tick box is off until ticked, and what it says goes with the offer that was chosen", async () => {
  const { tab, posted, outside, close } = await open({ ref: ref() });
  const tell = tab.getByRole("checkbox", { name: /Tell Acme Roofing when my loan is funded/ });
  assert.equal(await tell.isChecked(), false);
  assert.equal(await tab.getByRole("checkbox").count(), 1, "one for the page");
  // Enter on the tick box goes nowhere.
  await tell.focus(); await tab.keyboard.press("Enter"); await tab.waitForTimeout(100);
  assert.deepEqual(posted, []);
  await tab.keyboard.press("Space");
  assert.equal(await tell.isChecked(), true);
  await tab.getByRole("button", { name: "Continue to Home Lender" }).click();
  await tab.getByRole("status").waitFor();
  assert.deepEqual(posted, [{ path: "/v1/financing/org_1/go/lender_heloc", origin: "https://fin.test", body: { placement: "portal", p: ref(), tell: "1" } }]);
  assert.equal(await tab.getByRole("status").innerText(), "Taking you to Home Lender…");
  assert.equal(await tab.getByRole("link", { name: "Continue to Home Lender" }).getAttribute("href"), LENDER);
  assert.match(await tab.locator(".disclosure").innerText(), /Home Lender NMLS #2/);
  await tab.waitForURL(LENDER, { timeout: 5000 });
  assert.deepEqual(outside, [LENDER], "by itself, with no script");
  await close();
});

test("not ticked: nothing is said about telling anyone", async () => {
  const { tab, posted, close } = await open({ ref: ref(), from: "email" });
  await tab.getByRole("button", { name: "Continue to Lender Co" }).click();
  await tab.getByRole("status").waitFor();
  assert.deepEqual(posted[0]!.body, { placement: "email", p: ref() });
  await close();
});

test("without a project of ours there is nothing to agree to", async () => {
  for (const bad of [undefined, "project_abc.made-up", `project_other.${ref().split(".")[1]}`]) {
    const html = page.renderFinancingPage("org_1", { name: "Acme Roofing" }, { ref: bad })!;
    assert.doesNotMatch(html, /type="checkbox"/, String(bad));
    assert.match(html, /name="p" value=""/);
  }
});

test("a page for one offer shows only that offer; an offer that isn't there has no page", async () => {
  const { tab, close } = await open({ ref: ref(), offer: "lender_heloc" });
  assert.equal(await tab.locator(".offer").count(), 1);
  assert.equal(await tab.locator(".offer h2").innerText(), "Use your home's equity.");
  assert.doesNotMatch(await tab.locator("body").innerText(), /Lender Co/);
  assert.equal(await tab.getByRole("checkbox").count(), 1);
  assert.equal(page.renderFinancingPage("org_1", { name: "Acme" }, { offer: "nope" }), null);
  await close();
});

test("a lender with no logo is its name in plain type; every disclosure is on screen", async () => {
  const { tab, close } = await open({ ref: ref() });
  assert.equal(await tab.getByRole("img", { name: "Lender Co" }).count(), 1);
  const name = tab.locator(".provider .name");
  assert.equal(await name.innerText(), "Home Lender");
  assert.equal(await name.evaluate((el) => getComputedStyle(el).color), "rgb(29, 36, 51)");
  for (const text of [OFFER.disclosure, HELOC.disclosure]) assert.ok(await tab.getByText(text, { exact: true }).isVisible());
  await close();
});

for (const width of [1200, 820, 390, 360]) test(`the page and the page after it fit ${width}px`, async () => {
  const { tab, close } = await open({ ref: ref() }, { width, height: 820 });
  const fits = () => tab.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, cut: [...document.querySelectorAll("button,label,a,h1,h2,p")].filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth).map((el) => el.textContent) }));
  assert.deepEqual(await fits(), { over: 0, cut: [] });
  assert.ok((await tab.locator(".go").first().boundingBox())!.height >= 44);
  const buttons = await tab.locator(".go").evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
  if (width > 800) assert.equal(buttons[0], buttons[1], "side by side, the buttons are in line");
  if (shots) await tab.screenshot({ path: `${shots}/page-${width}.png`, fullPage: true });
  await tab.setContent(page.renderFinancingHandoff({ offer: service.financingOffers()[0]!, url: LENDER }).replace(/<meta http-equiv="refresh"[^>]*>/, ""));
  assert.deepEqual(await fits(), { over: 0, cut: [] });
  await tab.waitForTimeout(500);
  if (shots) await tab.screenshot({ path: `${shots}/moving-${width}.png` });
  await close();
});

// The document block (doc.financing): the same box in every style, on paper and online, at half and full width.
test("the document block reads in every style, printed and online, whatever the company's color", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (file: string) => readFile(new URL(file, import.meta.url), "utf8");
  const json = async (file: string) => JSON.parse(await read(`../config-library/snapshot/${file}.json`)).data.definition;
  const themes = await Promise.all(["thm_clean", "thm_margin", "thm_triangles"].map((id) => json(`document_theme/${id}`)));
  const template = await json("document_template/tpl_change_order_default");
  const block = (id: string, x: number, y: number, w: number) => ({ id, type: "widget", name: "", frame: { x, y, w, h: 220, rotation: 0, z: 0, layout: "absolute" }, style: {}, locks: {}, bind: null, visible: true, props: { widget: "doc.financing@1", config: {} }, children: [] });
  template.pages = [{ ...template.pages[0], children: [block("full", 40, 100, 532), block("half", 40, 330, 258), block("one", 314, 330, 258)] }];
  const all = { url: `https://fin.test/v1/financing/org_1?from=document_print&ref=${ref()}`, headline: PLACEMENT.headline, body: PLACEMENT.body, cta: PLACEMENT.cta, scan_hint: PLACEMENT.scan_hint, disclosures: [OFFER.disclosure, HELOC.disclosure] };
  const one = { ...all, headline: "Pay for life's big expenses with a Home Equity Line of Credit", body: "", cta: "Continue to Home Lender", disclosures: [HELOC.disclosure] };
  const tab = await browser.newPage({ viewport: { width: 900, height: 1100 } });
  await tab.setContent('<!doctype html><body><div id="stage"></div>');
  for (const file of ["doc-model/firstmate-doc-model.js", "doc-widgets/firstmate-doc-widgets.js", "doc-renderer/firstmate-doc-renderer.js"]) await tab.addScriptTag({ content: await read(`../../libraries/${file}`) });
  const drawn = await tab.evaluate(`(async () => {
    const { themes, template, all, one } = ${JSON.stringify({ themes, template, all, one })}, out = [];
    const light = (css) => { const [r, g, b] = css.match(/[\\d.]+/g).map((v) => v / 255).map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
    for (const theme of themes) for (const mode of ["static", "interactive"]) for (const brand of ["#0f766e", "#facc15", "#f97316", "#d93025"]) {
      const stage = document.getElementById("stage"); stage.innerHTML = "";
      await FMDocRenderer.render(stage, { document: template, theme, themeContext: { branding: { colors: { primary: brand, secondary: "#99f6e4" } } }, mode, scale: 1, widgetData: { full: all, half: all, one } }).ready();
      for (const box of stage.querySelectorAll(".fmdoc-financing")) {
        const act = box.querySelector(".fmdoc-financing-button, .fmdoc-financing-hint"), css = getComputedStyle(act), inside = box.getBoundingClientRect();
        out.push({ mode, brand, link: act.href || "", qr: !!box.querySelector("svg"), act: contrast(css.color, act.matches(".fmdoc-financing-button") ? css.backgroundColor : "rgb(255,255,255)"),
          height: Math.round(inside.height / 4 * 3), said: [...box.querySelectorAll(".fmdoc-financing-disclosures p")].map((p) => p.textContent),
          small: parseFloat(getComputedStyle(box.querySelector(".fmdoc-financing-disclosures p")).fontSize) * 0.75,
          out: [...box.querySelectorAll("p, div, a, span, svg")].filter((el) => { const r = el.getBoundingClientRect(); return r.right > inside.right + 1 || r.bottom > inside.bottom + 1; }).length });
      }
    }
    return out;
  })()`) as Array<{ mode: string; brand: string; link: string; qr: boolean; act: number; height: number; said: string[]; small: number; out: number }>;
  assert.equal(drawn.length, 3 * 2 * 4 * 3);
  for (const box of drawn) {
    const label = `${box.mode} ${box.brand}`;
    assert.ok(box.act >= 4.5, `${label}: ${box.act}`);
    assert.ok(box.small >= 7.4 && box.said.length, `${label}: the disclosures are there and can be read`);
    assert.equal(box.out, 0, `${label}: nothing runs out of the box`);
    assert.ok(box.height <= 220, `${label}: ${box.height}pt fits the block's own frame`);
    assert.equal(box.qr, box.mode === "static"); assert.equal(box.link, box.mode === "static" ? "" : all.url);
  }
  await tab.close();
});
