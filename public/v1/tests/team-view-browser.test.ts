import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { chromium, type Browser, type Locator } from "playwright-core";
import { company, listen, origin, photo, type Json } from "./helpers/team-company.js";
import { house, HOUSE, openTeam, type Person } from "./helpers/team-page.js";

// The Team page as people use it, against a real server (docs/architecture/feed-views.md, "Team", GP-799): writing, sending
// again, drafts, comments, reactions, pinning, photos, what others do arriving live, the settings, and the page alone.
// CHROME_PATH=... npx tsx --experimental-sqlite --test --test-force-exit tests/team-view-browser.test.ts (TEAM_SHOTS=<folder> keeps pictures)

let browser: Browser;
before(async () => {
  await listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
});
after(() => browser?.close());
const open = (who: Person, org: string, options: Json = {}) => openTeam(browser, origin, who, org, { shots: process.env.TEAM_SHOTS || "", ...options });

test("writing: a post shows at once, says when it could not be sent, and what is being written survives leaving", async () => {
  const { org, employee, project, rows } = await company(), sam = await employee("Sam");
  await project("oak", { title: "Oak Street 14" });
  const { page, context, errors, shot, post } = await open(sam, org, { motion: true });
  await page.locator('.fmvk-empty[data-state="first"]').waitFor();
  await shot("01-first-day");
  // A draft stays through a reload, closed or not.
  await page.click("[data-write]");
  await page.locator(".vkc-words").waitFor();
  assert.equal(await page.locator(".vkc-send").isDisabled(), true);
  await page.keyboard.type("Half a thought");
  await page.waitForTimeout(260); await page.reload();
  await page.locator(".vkt-line.has", { hasText: "Half a thought" }).waitFor();
  await page.click("[data-write]"); await page.locator(".vkc-words", { hasText: "Half a thought" }).waitFor();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Lunch is on us Friday @Oli"); await page.locator(".fm-mention-menu").waitFor(); await shot("02-mention");
  await page.keyboard.press("Enter"); await page.keyboard.type(" is cooking");
  // Photos and a video from this device, one taken off again.
  await page.setInputFiles('[data-from="device"]', [house("front"), house("left"), house("right")]);
  await page.waitForFunction(() => document.querySelectorAll(".vkc-file").length === 3);
  await page.locator(".vkc-file .vkc-x").last().click();
  await page.waitForFunction(() => document.querySelectorAll(".vkc-file").length === 2);
  // The project it is about.
  await page.click('[data-tool="project"]'); await page.locator(".fmvk-pop input").waitFor(); await page.keyboard.type("oak"); await shot("03-project");
  await page.locator(".fmvk-pop").getByText("Oak Street 14").first().click();
  await page.locator(".vkc-chip", { hasText: "Oak Street 14" }).waitFor();
  await shot("04-writing");
  // Files are kept too.
  await page.reload(); await page.click("[data-write]");
  await page.waitForFunction(() => document.querySelectorAll(".vkc-file img").length === 2);
  // The server is away: it says so, keeps everything, and goes on when asked.
  await page.route("**/posts/manual", route => route.abort());
  await page.click(".vkc-send");
  await post("is cooking").locator(".vkt-state.failed").waitFor(); await shot("05-not-sent");
  await page.unroute("**/posts/manual");
  await post("is cooking").getByRole("button", { name: "Try again" }).click();
  await page.waitForFunction(() => !document.querySelector(".is-sending,.vkt-state.failed"));
  assert.equal(await page.locator(".vkt-post").count(), 1);
  await shot("06-posted");
  const [row] = await rows(sam);
  assert.deepEqual([row!.post.text.includes("@Olive Owner"), row!.post.about.title, row!.post.attachments.length], [true, "Oak Street 14", 2]);
  assert.equal(await page.locator(".vkt-line").innerText(), "Share something with the team", "what was sent is not a draft any more");
  await post("is cooking").locator("[data-project]").click(); assert.equal(await page.evaluate("window.__project"), "oak");
  await post("is cooking").locator(".vkt-tile").first().click(); await page.waitForTimeout(500); await shot("07-viewer");
  await page.locator(".fm-photo-modal").waitFor(); 
  assert.deepEqual(errors, []);
  await context.close();
});

test("a voice note with words, the caret back in them after the emoji are closed", async () => {
  const { org, employee, rows } = await company(), sam = await employee("Sam");
  const { page, context, errors, post } = await open(sam, org);
  await page.click("[data-write]"); await page.locator(".vkc-words").waitFor();
  await page.click('[data-tool="emoji"]'); await page.locator(".vkc-emoji input").waitFor(); await page.waitForTimeout(100);
  await page.keyboard.press("Escape"); await page.waitForFunction(() => document.activeElement?.closest(".vkc-words"));
  await page.keyboard.type("Listen to this");
  await page.click('[data-tool="voice"]'); await page.locator('[data-tool="voice"][aria-pressed="true"]').waitFor();
  assert.equal(await page.locator(".vkc-send").isDisabled(), true, "not while it is still recording");
  await page.waitForTimeout(1200); await page.click('[data-tool="voice"]'); await page.waitForFunction(() => !(document.querySelector(".vkc-send") as HTMLButtonElement).disabled);
  await page.click(".vkc-send"); await post("Listen to this").locator("vkt-audio > *").waitFor();
  await page.waitForFunction(() => !document.querySelector(".is-sending"));
  const [row] = await rows(sam); assert.ok(row!.post.metadata.audio_note.duration_seconds > 0); assert.match(row!.post.attachments[0].content_type, /^audio\//);
  assert.deepEqual(errors, []); await context.close();
});

/** The menu of a post or a comment, then one of its choices. */
async function choose(card: Locator, name: string) { await card.hover(); await card.locator("[data-menu]").first().click(); await card.page().locator(".fmvk-pop").getByText(name, { exact: true }).click(); }

test("comments, reactions, editing, pinning and deleting, with two people looking", async () => {
  const { org, feed, owner, ownerId, employee, post, rows } = await company(), sam = await employee("Sam"), boss = { ...owner, id: ownerId };
  await post(sam, { text: "Truck 2 is back" }); await post(owner, { text: "Older news" });
  const [a, b] = await Promise.all([open(sam, org), open(boss, org)]), mine = a.post("Truck 2"), theirs = b.post("Truck 2");
  await Promise.all([mine.waitFor(), theirs.waitFor()]);
  assert.equal(await a.post("Older news").locator("[data-menu]").isVisible(), false, "nothing to do with someone else's post");
  // A reaction and a comment reach the other page by themselves, once.
  await mine.locator("[data-add-react]").click(); await a.page.locator(".vkt-quick button").nth(2).click();
  await theirs.locator(".vkt-pill", { hasText: "1" }).waitFor(); await theirs.locator(".vkt-pill").click(); await mine.locator(".vkt-pill", { hasText: "2" }).waitFor();
  await theirs.locator("[data-talk]").click(); await theirs.locator(".vkc-words").waitFor();
  await mine.locator("[data-talk]").click(); await mine.locator(".vkc-words").waitFor(); await mine.locator(".vkc-words").click();
  await a.page.keyboard.type("Keys are in the box"); await a.page.keyboard.press("Enter");
  await theirs.locator(".vkt-comment", { hasText: "Keys are in the box" }).waitFor();
  await a.page.keyboard.type("And it is full"); await a.page.keyboard.press("Enter");
  await theirs.locator(".vkt-comment").nth(1).waitFor(); await mine.locator(".vkt-reply", { hasText: "2" }).waitFor();
  await a.page.waitForTimeout(500);
  assert.deepEqual([await mine.locator(".vkt-comment").count(), await theirs.locator(".vkt-comment").count()], [2, 2]);
  // What someone is typing stays while the thread changes.
  await theirs.locator(".vkc-words").click(); await b.page.keyboard.type("Thank");
  await choose(mine.locator(".vkt-comment").nth(1), "Edit"); await mine.locator(".vkc[data-kind=edit] .vkc-words").waitFor();
  await a.page.keyboard.type("!"); await mine.locator(".vkc[data-kind=edit] .vkc-send").click();
  await theirs.locator(".vkt-comment", { hasText: "And it is full!" }).waitFor();
  await b.page.keyboard.type(" you"); await b.page.keyboard.press("Enter"); await mine.locator(".vkt-comment", { hasText: "Thank you" }).waitFor();
  await a.shot("10-comments");
  await choose(mine.locator(".vkt-comment").nth(1), "Delete"); await a.page.getByRole("button", { name: "Delete" }).last().click();
  await b.page.waitForFunction(() => ![...document.querySelectorAll(".vkt-comment:not([data-gone])")].some(node => /it is full/.test((node as HTMLElement).innerText)));
  // Editing a post; pinning it for everyone; a manager takes it away.
  await choose(mine, "Edit"); await mine.locator(".vkc[data-kind=edit] .vkc-words").first().waitFor(); await a.page.keyboard.type(" from the shop"); await mine.locator(".vkc[data-kind=edit] .vkc-send").click();
  await b.post("back from the shop").waitFor();
  await choose(theirs, "Pin"); await mine.locator(".vkt-pinned", { hasText: "Pinned" }).waitFor();
  assert.match(await a.page.locator(".vkt-post").first().innerText(), /Truck 2/, "pinned ones come first");
  await b.shot("11-pinned");
  await choose(theirs, "Unpin"); await a.page.waitForFunction(() => !document.querySelector(".vkt-pinned i"));
  await choose(theirs, "Delete"); await b.page.getByRole("button", { name: "Delete" }).last().click();
  await a.page.waitForFunction(() => ![...document.querySelectorAll(".vkt-post:not([data-gone])")].some(node => /Truck 2/.test((node as HTMLElement).innerText)));
  assert.deepEqual((await rows(sam)).map(row => row.post.text), ["Older news"]);
  assert.deepEqual([...a.errors, ...b.errors], []); void feed;
  await a.context.close(); await b.context.close();
});

test("new posts arrive without moving what someone reads, and one opened from outside is shown with its comments", async () => {
  const { org, feed, owner, employee, post } = await company(), sam = await employee("Sam"), ana = await employee("Ana");
  let first = "";
  for (let i = 0; i < 24; i++) { const made = await post(owner, { text: `Post ${String(i).padStart(2, "0")}. ${"More to read here. ".repeat(12)}` }); first ||= made.row.id; }
  await ana.request("POST", `${feed}/posts/${first}/comments`, { text: "The very first" });
  const { page, shot, context, errors } = await open(sam, org), scroll = page.locator(".fmvk-scroll");
  await page.locator(".vkt-post").first().waitFor();
  await scroll.evaluate(node => { node.scrollTop = 900; }); await page.waitForTimeout(400);
  const look = () => page.evaluate(() => { const edge = document.querySelector(".fmvk-scroll")!.getBoundingClientRect().top, node = [...document.querySelectorAll(".vkt-post")].find(one => one.getBoundingClientRect().top > edge)!; return [(node as HTMLElement).dataset.key, Math.round(node.getBoundingClientRect().top)]; });
  const before = await look(), still = async () => { const now = await look(); assert.equal(now[0], before[0]); assert.ok(Math.abs(Number(now[1]) - Number(before[1])) <= 1, `${now[1]} was ${before[1]}`); };
  await post(ana, { text: "Fresh news" });
  await page.locator(".vkt-new button", { hasText: "1 new post" }).waitFor(); await shot("12-new-post");
  await still();
  await post(ana, { text: "Fresher news" }); await page.locator(".vkt-new button", { hasText: "2 new posts" }).waitFor();
  await still();
  await page.locator(".vkt-new button").click(); await page.waitForFunction(() => document.querySelector(".fmvk-scroll")!.scrollTop < 5);
  assert.match(await page.locator(".vkt-post").first().innerText(), /Fresher news/); assert.equal(await page.locator(".vkt-new button").count(), 0);
  // The next page follows on the way down, each post once.
  for (let i = 0; i < 6 && await page.locator(".vkt-post").count() < 26; i++) { await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; }); await page.waitForTimeout(500); }
  const keys = await page.locator(".vkt-post").evaluateAll(nodes => nodes.map(node => (node as HTMLElement).dataset.key)); assert.equal(keys.length, 26); assert.equal(new Set(keys).size, 26);
  // From a notification: that post, its comments open, however old it is.
  await page.evaluate(id => (window as Json).start({ post: id }), first);
  await page.locator(`.vkt-post[data-key="${first}"] .vkt-comment`, { hasText: "The very first" }).waitFor();
  assert.deepEqual(errors, []); await context.close();
});

test("the settings behind the gear, and a page that follows them", async () => {
  const { org, feed, owner, ownerId, employee, post } = await company(), sam = await employee("Sam");
  await post(owner, { text: "Welcome" });
  const [a, b] = await Promise.all([open({ ...owner, id: ownerId }, org), open(sam, org)]);
  await Promise.all([a.post("Welcome").waitFor(), b.page.locator("[data-write]").waitFor()]);
  assert.equal(await b.page.locator("[data-team-gear]").count(), 0);
  await a.page.click("[data-team-gear]"); await a.page.getByText("Who can post").waitFor(); await a.shot("13-settings");
  await a.page.getByText("Managers", { exact: true }).click();
  await b.page.waitForFunction(() => !document.querySelector("[data-write]"));
  await a.page.getByText("Everyone", { exact: true }).click(); await b.page.locator("[data-write]").waitFor();
  assert.equal((await owner.request("GET", `${feed}/settings`)).settings.who_can_post, "everyone");
  // What is posted by itself, and all of it off and on again.
  const saved = async (test: (settings: Json) => boolean) => { for (let i = 0; i < 40; i++) { const answer = await owner.request("GET", `${feed}/settings`); if (test(answer)) return; await a.page.waitForTimeout(200); } assert.fail("not saved"); };
  const flip = (name: string) => a.page.locator(".fmst-row", { hasText: name }).last().locator(".fmst-switch").click();
  await flip("Sale won"); await saved(answer => answer.automatic.find((one: Json) => one.id === "sale_won").on === false);
  await flip("Team posts"); await saved(answer => answer.settings.enabled === false); await a.shot("16-settings-off");
  await b.page.waitForFunction(() => !document.querySelector(".vkt-post,[data-write]"));
  await flip("Team posts"); await saved(answer => answer.settings.enabled === true); await b.post("Welcome").waitFor();
  assert.deepEqual([...a.errors, ...b.errors], []); await a.context.close(); await b.context.close();
});

test("the box alone: what the assistant wrote, sent by the person", async () => {
  const { org, employee, project, rows } = await company(), sam = await employee("Sam");
  await project("oak", { title: "Oak Street 14" });
  const pictures = await Promise.all(HOUSE.slice(0, 2).map(async name => photo(org, "oak", {}, "photos", await readFile(house(name)), "image/jpeg")));
  const { page, shot, errors, context } = await open(sam, org, { width: 420, height: 700, host: { surface: "widget", only: "composer", tools: null, settings: false, draft: { text: "Roof is on at Oak Street", project_id: "oak", media_ids: pictures } } });
  await page.locator(".vkc-chip", { hasText: "Oak Street 14" }).waitFor(); await shot("14-assistant");
  assert.deepEqual(await rows(sam), [], "nothing is posted before the person presses Post");
  await page.click(".vkc-send"); await page.locator(".vkt-post", { hasText: "Roof is on" }).waitFor(); await shot("15-assistant-sent");
  const [row] = await rows(sam); assert.deepEqual([row!.post.author.name, row!.post.photos.map((one: Json) => one.id), row!.project_id], ["Sam", pictures, "oak"]);
  assert.deepEqual(errors, []); await context.close();
});
