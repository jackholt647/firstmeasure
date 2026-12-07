// platform_move_assistant (GP-338): the docked assistant moves itself left or right for the company, and only while it
// is docked; the page plays the `assistant_side` render.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

const ORG = "org_placement";
let storageRoot = "";
let placement: typeof import("../assistant/placement.js");
let capabilities: typeof import("../platform/capabilities.js");

before(async () => {
  storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-assistant-placement-"));
  process.env.NODE_ENV = "test";
  process.env.PLATFORM_HEARTBEAT_DISABLED = "1";
  process.env.PLATFORM_STORAGE_ROOT = path.join(storageRoot, "platform");
  await import("../platform/capability_defs.js");
  capabilities = await import("../platform/capabilities.js");
  placement = await import("../assistant/placement.js");
  await (await import("../platform/storage.js")).createOrganization({ id: ORG, name: "Placement Co" });
});
after(async () => { await rm(storageRoot, { recursive: true, force: true }); });

const tool = () => placement.placementTools.find((entry) => entry.name === "platform_move_assistant")!;
const run = (permissions: Record<string, boolean> = { manage_company_settings: true }) => ({
  orgId: ORG, userId: "user_admin",
  ctx: { role: "admin", permissions, accessProfile: { roles: [] }, user: { id: "user_admin" } },
  input: {}, renders: [] as Record<string, unknown>[]
}) as any;

test("the setting is a select whose first option, the classic tray, is everyone's default", () => {
  const node = capabilities.capabilityDefinition(placement.ASSISTANT_SIDE_KEY) as any;
  assert.ok(node, "platform.assistant_side is declared");
  assert.deepEqual(node.options.map((option: string[]) => option[0]), ["tray", "left", "right"]);
  assert.equal(placement.normalizeAssistantSide("LEFT"), "left");
  assert.equal(placement.normalizeAssistantSide("middle"), "tray");
});

test("the classic tray cannot be moved; docked, the assistant moves and the page gets a render", async () => {
  const classic = run();
  const refused = await tool().execute(classic, { side: "left" }) as any;
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(classic.renders.length, 0);
  assert.match(await placement.placementInstructions(classic), /classic assistant tray/);

  await capabilities.saveCapabilityValues(ORG, { [placement.ASSISTANT_SIDE_KEY]: "left" });
  assert.match(await placement.placementInstructions(classic), /docked on the left/);
  const turn = run();
  const moved = await tool().execute(turn, { side: "right" }) as any;
  assert.equal(moved.ok, true, JSON.stringify(moved));
  assert.equal(moved.status, "moving");
  assert.deepEqual(turn.renders.map((render: any) => [render.type, render.side]), [["assistant_side", "right"]]);
  assert.equal(await placement.readAssistantSide(ORG), "right");
  const again = await tool().execute(run(), { side: "right" }) as any;
  assert.equal(again.status, "already_there");
});

test("only someone who manages company settings moves it", async () => {
  const turn = run({});
  const refused = await tool().execute(turn, { side: "left" }) as any;
  assert.equal(refused.ok, false);
  assert.equal(turn.renders.length, 0);
  assert.equal(await placement.readAssistantSide(ORG), "right");
});

// GP-353: the dock keeps an app's header above its column only when the header carries [data-app-header] and the rest of
// the app follows it as siblings; without the marker the whole tab moves over, header and all.
test("Scheduling's desktop header row is the app header, with the calendar and rail after it", async () => {
  const app = await readFile(new URL("../../libraries/apps/scheduling/app.js", import.meta.url), "utf8");
  assert.match(app, /<div class="dash-toolbar" data-app-header>/);
  assert.match(app, /<div class="dash-shell">\$\{toolbarHtml\(\)\}<div class="dash-body /);
});

// GP-607: a dialog an app opens over its own tab (role=dialog, aria-modal) is above the docked column: the column steps
// out of its way while it is open (a Financials entry's details opened under the project agent).
test("the docked column steps aside while the open app shows a modal dialog", async () => {
  const source = await readFile(new URL("../../libraries/platform-assistant/platform-assistant.js", import.meta.url), "utf8");
  assert.match(source, /function dialogOver\(panel\)\{\n\s+for \(const element of panel\.querySelectorAll\('\[role="dialog"\]\[aria-modal="true"\]'\)\)/);
  assert.match(source, /const covered = show && dialogOver\(panel\);/);
  assert.match(source, /\[data-fma-dock-covered\]\{opacity:0;visibility:hidden;pointer-events:none;/);
});
