/**
 * The App experience registry and the browser's app manifest name the same
 * apps (docs/architecture/app-experience.md). An app a person can open must be
 * in the registry to be given to anyone, and a registry entry must be an app
 * the browser can open.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { appDefinitions } from "../platform/app-experience/registry.js";
import "../platform/capability_defs.js";
import { capabilityDefinition } from "../platform/capabilities.js";
import { DEVICE_TYPES } from "../platform/app-experience/devices.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const libraries = path.resolve(here, "../../libraries");

function manifestApps(definitions: any[] = []) {
  const registered: any[] = [];
  const window: any = { FirstMateEmbeddableApps: { registerManifest: (entry: any) => registered.push(entry), registerApp: (entry: any) => definitions.push(entry), getApp() {} } };
  const context = vm.createContext({ window, document: { currentScript: { src: "https://example.test/libraries/apps/firstmate-apps-manifest.js" } }, URL, console });
  vm.runInContext(readFileSync(path.join(libraries, "apps/firstmate-apps-manifest.js"), "utf8"), context);
  return registered;
}

const OPENABLE_KINDS = new Set(["portal_tab", "project_modal_app"]);

test("every app a person can open is in the registry, and every registry app can be opened", () => {
  const registry = new Map(appDefinitions().map((entry) => [entry.id, entry]));
  const manifest = manifestApps().filter((entry) => OPENABLE_KINDS.has(entry.kind));
  const missing = manifest.filter((entry) => !registry.has(entry.id)).map((entry) => entry.id);
  assert.deepEqual(missing, [], "Add these apps to platform/app-experience/registry.ts");
  const manifestIds = new Set(manifest.map((entry) => entry.id));
  // Contact window views are tabs of the contact window, not runtime apps.
  const unknown = [...registry.keys()].filter((id) => !manifestIds.has(id) && !id.startsWith("contact."));
  assert.deepEqual(unknown, [], "These registry apps have no manifest entry the browser can open");
  for (const entry of manifest) {
    const surface = registry.get(entry.id)!.surface;
    assert.equal(surface, entry.kind === "portal_tab" ? "portal_tab" : "project_modal", `${entry.id} is on the same surface`);
  }
});

test("an app in More apps is listed before its bundle loads", () => {
  // Its bundle loads when it first opens, so the runtime must list it from the manifest alone, or More apps and a
  // link to it (Checklist settings' "See Advanced Controls" for the Automations Hub, GP-72) land on the home tab.
  const definitions: any[] = [];
  const more = manifestApps(definitions).filter((entry) => entry.kind === "portal_tab" && entry.placement === "more").map((entry) => entry.id);
  assert.ok(more.includes("portal.automations_hub"));
  // The company Documents app (GP-69) is in More apps, not pinned; global search opens documents in it.
  assert.ok(more.includes("portal.documents"));
  const hidden = more.filter((id) => definitions.find((entry) => entry.id === id)?.visible !== true);
  assert.deepEqual(hidden, [], "Add these to initialAppDefinitions in firstmate-apps-manifest.js with visible:true");
});

test("the Automations Hub has its own switch, off unless an organization turns it on (GP-618)", () => {
  // It was an experiment: no signup configuration has it, so neither the registry nor the browser may gate it on Projects.
  assert.deepEqual(appDefinitions().find((entry) => entry.id === "portal.automations_hub")?.capabilities, ["apps.automations_hub"]);
  assert.equal(manifestApps().find((entry) => entry.id === "portal.automations_hub")?.access?.capability, "apps.automations_hub");
  const declared = capabilityDefinition("apps.automations_hub");
  assert.equal(declared?.kind, "app");
  assert.ok(declared?.requires.includes("apps.projects"));
  assert.equal(declared?.default, false, "its default (capability_defaults/platform) is off");
});

test("manifest entries do not decide visibility themselves", () => {
  for (const entry of manifestApps()) {
    const access = entry.access || {};
    for (const key of ["applicationsAny", "applicationsAll", "devices", "requireEntitlement", "permissionsAny", "permissionsAll"]) {
      assert.equal(access[key], undefined, `${entry.id} declares access.${key}; App experience decides who sees it`);
    }
  }
});

test("device types are data with one fallback, and every app names known device types", () => {
  const ids = DEVICE_TYPES.map((type) => type.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(DEVICE_TYPES.filter((type) => !Object.keys(type.match).length).length, 1, "exactly one device type has no sorting rules");
  for (const entry of appDefinitions()) {
    assert.ok(entry.devices.length, `${entry.id} exists on some device`);
    for (const device of entry.devices) assert.ok(ids.includes(device), `${entry.id} names ${device}`);
    for (const option of entry.options) assert.ok(option.key && option.param, `${entry.id} option ${option.key} names its parameter`);
  }
});

test("a project's Earnings tab is shown to sales and field roles by app experience, never to managers or the office by default", async () => {
  const { appDefinition } = await import("../platform/app-experience/registry.js");
  const { factoryPersonaDefinitions } = await import("../workforce/access.js");
  const app = appDefinition("project.crew_payouts")!;
  assert.equal(app.surface, "project_modal");
  assert.equal(app.default_visible, false, "nobody sees it unless their role, group, department or own setting says so");
  assert.deepEqual(app.capabilities, ["payroll.self_service_earnings"], "an organization switch, not a permission, gates the app");
  assert.ok(app.devices.includes("desktop") && app.devices.includes("mobile"), JSON.stringify(app.devices));
  const shown = (persona: any) => Object.values(persona.app_defaults?.["project.crew_payouts"]?.visible || {}).some((value) => value === true);
  const personas = new Map(factoryPersonaDefinitions().map((persona: any) => [persona.id, persona]));
  for (const id of ["salesperson", "crew_member", "crew_foreman"]) assert.ok(personas.has(id) && shown(personas.get(id)), `${id} sees the project Earnings tab`);
  for (const id of ["viewer", "manager", "admin", "super_admin"]) if (personas.has(id)) assert.ok(!shown(personas.get(id)), `${id} does not see it by default`);
  // The roofing company's own sales roles have it too (development/roofing-people.ts).
  const roofing = readFileSync(path.resolve(here, "../development/roofing-people.ts"), "utf8");
  assert.match(roofing.match(/const SALES_APPS = \[[^\]]*\]/)![0], /'project\.crew_payouts'/);
});
