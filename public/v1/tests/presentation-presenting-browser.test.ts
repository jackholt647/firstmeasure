// Presenting an estimate from its Present card, and the customer looking through the link on a phone, against the real
// server (GP-808): the pages people use, with the deck a new company has.
import assert from "node:assert/strict";
import { test } from "node:test";
import { APP_FILES, newPage, organization, portalStub, SHOTS, type PageOptions } from "./helpers/document-editor-page.js";

type Json = Record<string, any>;
const PHONE = { width: 390, height: 844 }, LAPTOP = { width: 1366, height: 768 };
const FILES = [...APP_FILES.filter((file) => file !== "flows/agentic.js"), "doc-parts/firstmate-doc-parts.js", "visuals/firstmate-visuals.js", "doc-present/firstmate-present-actions.js", "doc-present/firstmate-doc-present.js"];

let made: Promise<any> | null = null;
/** The company and a draft proposal whose workflow names the roofing presentation, with something to choose. */
const world = () => (made ||= (async () => {
  const org = await organization();
  const { invokeAction } = await import("../platform/publication/actions.js"), { userPublicationContext } = await import("../platform/publication/context.js");
  (await import("../platform/publication/bootstrap.js")).initializePublication();
  await (await import("../documents/library-copies.js")).ensureDefaultDocumentAssets(org.ctx.orgId, org.ctx, { refresh: true });
  const roof = (await invokeAction(userPublicationContext(org.ctx, { executionKind: "api" }), { action: "pricebook.scope.generate", target: { scope: "organization", organizationId: org.ctx.orgId } },
    { templateId: "roof_replacement", measurements: { roofSquares: 25.5, wastePercent: 10, eavesLf: 120.4, rakesLf: 80 } })).value;
  const modules = async (method: string, url: string, payload?: Json) => {
    const answer = await org.app.inject({ method, url: `/v1/document-modules/organizations/${org.ctx.orgId}${url}`, headers: org.headers, ...(payload ? { payload } : {}) });
    assert.ok(answer.statusCode < 400, `${method} ${url}: ${answer.statusCode} ${answer.body.slice(0, 300)}`);
    return answer.json() as Json;
  };
  return { ...org, modules, draft: () => org.create({ document_type: "proposal", template_id: "tpl_instant_roofing_detailed", title: "Roof replacement", params: { scope_items: [roof] } }) };
})());
const of = async (org: Json, documentId: string) => (await org.modules("GET", `/documents/${documentId}/presentation`)).presentations as Json[];

async function card(options: PageOptions, run: (at: { page: any; org: Json; documentId: string; shot(name: string): Promise<unknown>; said(): Promise<Json[]> }) => Promise<void>) {
  const org = await world(), draft = await org.draft();
  // The proposal's workspace is the assistant's; only its Present card is looked at here.
  const stub = `${portalStub(org, { agent: false })}<script>window.FirstMateAgenticFlow={open:(host,flow)=>{window.flow=flow;return {opened:[],refresh(){},close(){},destroy(){}}}};</script>`;
  const { page, errors } = await newPage(org, FILES, stub, options);
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}${options.dark ? "-dark" : ""}.png` }) : Promise.resolve();
  try {
    await page.evaluate(async ([id, orgId, projectId]: string[]) => {
      const w = window as any, root = document.querySelector("#host")!, answer = await w.DocumentsAPI.documents.get(orgId, id);
      w.app = w.docsApp.mount({ root, panelRoot: root, orgId, projectId, project: { id: projectId, organization_id: orgId, title: "Whitfield residence" }, active: true, params: { embed: { enabled: true, history: false, onReady: (service: any) => { w.docs = service; } } } });
      void w.docs.openProposalBuilder(answer.document || answer);
    }, [draft.id, org.ctx.orgId, org.projectId]);
    await page.waitForFunction(() => (window as any).flow?.widgets?.present);
    await page.evaluate(() => { const host = document.querySelector("#host")!, el = document.createElement("div"); el.style.cssText = "position:fixed;inset:0;overflow:auto;background:var(--fm-surface,#fff);z-index:50"; host.append(el); (window as any).flow.widgets.present.mount(el); });
    await page.locator("[data-pb-launch]").waitFor();
    await run({ page, org, documentId: draft.id, shot, said: () => page.evaluate(() => (window as any).__said) });
  } catch (error) { console.error(errors.join("\n"), await page.evaluate(() => (window as any).__said).catch(() => "")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}

test("the Present card: present, choose, leave a slide out, and come back to the card", async () => {
  await card({ viewport: LAPTOP }, async ({ page, org, documentId, shot }) => {
    await shot("card-laptop");
    await page.locator("[data-pb-launch]").click();
    await page.locator(".fmdx-present-overlay .fmdoc-page").first().waitFor();
    await shot("present-laptop");
    await page.waitForTimeout(1500);
    const [started] = await of(org, documentId);
    assert.ok(started, "the presentation has started");
    await page.keyboard.press("g");
    await page.locator(".fmdp-sheet .fmdp-card").first().waitFor();
    await page.waitForTimeout(SHOTS ? 1500 : 100);
    await shot("menu-laptop");
    await page.locator(".fmdp-sheet .fmdp-keep").nth(1).click();
    await page.locator(".fmdp-card[data-kept]").first().waitFor();
    for (let tries = 0; tries < 40 && !((await org.modules("GET", `/presentations/${started!.id}`)).presentation.hidden_slides || []).length; tries++) await page.waitForTimeout(100);
    assert.equal((await org.modules("GET", `/presentations/${started!.id}`)).presentation.hidden_slides.length, 1, "this customer is not shown it");
    await page.keyboard.press("Escape");
    await page.locator(".fmdp-sheet").waitFor({ state: "detached" });
    // The browser's own Escape leaves full screen first; a test's key press does not.
    await page.evaluate(async () => { if (document.fullscreenElement) await document.exitFullscreen(); });
    await page.keyboard.press("Escape");
    await page.locator(".fmdx-present-overlay").waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement)?.matches("[data-pb-launch]")), true, "back where it was pressed");
  });
});

test("the card on a phone, and sending from it: a link the customer opens", async () => {
  let url = "";
  await card({ viewport: PHONE, touch: true, dark: true }, async ({ page, shot }) => {
    await shot("card-phone");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator("[data-pb-share]").tap();
    await page.locator(".fmpsend [data-do=send]").waitFor();
    await page.waitForTimeout(350);
    await shot("send-phone");
    await page.locator(".fmpsend [data-do=send]").tap();
    await page.locator(".fmpsend-qr svg").waitFor();
    await shot("link-phone");
    url = await page.locator(".fmpsend-url").innerText();
    await page.locator(".fmpsend [data-do=close]").tap();
    await page.locator(".fmpsend").waitFor({ state: "detached" });
  });
  assert.match(url, /\/l\/|presentation\.html/);
});

/** The customer's page at a link, with nobody signed in. */
async function customer(how: Json, options: PageOptions, run: (at: { page: any; org: Json; id: string; shot(name: string): Promise<unknown> }) => Promise<void>) {
  const org = await world(), draft = await org.draft(), { presentation } = await org.modules("POST", "/presentations", { documentId: draft.id });
  const { token } = await org.modules("POST", `/presentations/${presentation.id}/shares`, { expectedRevision: presentation.revision, access: "choose", contract: { signer: "customer" }, ...how });
  const { page, errors } = await newPage({ ...org, headers: {} }, [], "", { ...options, path: `/customer_portal/presentation.html#${encodeURIComponent(token)}${how.slide ? `?slide=${how.slide}` : ""}` });
  const shot = (name: string) => SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : Promise.resolve();
  try {
    await page.waitForFunction(() => (window as any).presentation);
    await page.evaluate(() => (window as any).presentation.ready());
    await run({ page, org, id: presentation.id, shot });
  } catch (error) { console.error(errors.join("\n"), await page.locator("body").innerText().catch(() => "")); await shot("failed"); throw error; } finally { await page.close(); }
  assert.deepEqual(errors, []);
}

test("a customer on a phone reads down, chooses, and sees the price the server gives", async () => {
  await customer({}, { viewport: PHONE, touch: true }, async ({ page, org, id, shot }) => {
    await shot("customer-1");
    const seen: string[] = [];
    let chosen = "";
    for (let step = 0; step < 30; step++) {
      const at = await page.evaluate(() => (window as any).presentation.position());
      if (!seen.includes(at.page_id)) {
        seen.push(at.page_id);
        await page.waitForTimeout(SHOTS ? 900 : 60);
        await shot(`customer-${seen.length}`);
        const wide = await page.evaluate(() => { const s = document.querySelector(".fmdp-slide[data-on]")!; return [s.scrollWidth, s.clientWidth]; });
        assert.ok(wide[0]! <= wide[1]! + 1, `${at.page_id} is as wide as the phone: ${wide}`);
        const option = page.locator('.fmdp-slide[data-on] [data-part-role="option"]:not([data-part-selected]):visible').first();
        if (!chosen && await option.count()) {
          const before = (await org.modules("GET", `/presentations/${id}`)).presentation;
          await option.tap();
          for (let tries = 0; tries < 60 && !chosen; tries++) { const now = (await org.modules("GET", `/presentations/${id}`)).presentation; if (now.revision !== before.revision) chosen = at.page_id; else await page.waitForTimeout(100); }
          await page.waitForTimeout(300);
          await shot(`customer-${seen.length}-chosen`);
        }
      }
      const next = page.locator(".fmdp-thumb [data-fmdp=next]");
      if (!await next.isEnabled()) break;
      await next.tap();
      await page.waitForTimeout(SHOTS ? 700 : 250);
    }
    assert.ok(seen.length >= 4, `through all of it: ${seen}`);
    assert.ok(chosen, "a choice was made and reached the server");
    const bare = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("[data-bare-card]")).map((card) => ({ tall: card.offsetHeight, wanted: parseFloat(card.style.getPropertyValue("--bare-of")) - parseFloat(card.style.getPropertyValue("--bare")) })));
    assert.ok(bare.length && bare.every((card: { tall: number; wanted: number }) => Math.abs(card.tall - card.wanted) < 2), `a choice without a photo keeps no room for one: ${JSON.stringify(bare)}`);
  });
});

test("sideways it is the slide, and a link can open at one", async () => {
  const org = await world(), draft = await org.draft(), { presentation } = await org.modules("POST", "/presentations", { documentId: draft.id });
  const third = presentation.layout.pages.filter((entry: Json) => !entry.popup)[2].id;
  await customer({ slide: third }, { viewport: { width: 844, height: 390 }, touch: true }, async ({ page, shot }) => {
    assert.equal(await page.evaluate(() => (window as any).presentation.position().page_id), third);
    assert.equal(await page.locator(".fmdp[data-column]").count(), 0);
    await shot("customer-sideways");
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.locator(".fmdp[data-column]").waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => (window as any).presentation.position().page_id), third, "turned, it stays where it was");
    await shot("customer-tablet");
  });
});
