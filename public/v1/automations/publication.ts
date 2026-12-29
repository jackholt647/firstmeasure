import { registerDataProvider } from "../platform/publication/providers.js";
import { contentHash } from "../platform/publication/validation.js";

/**
 * The automations inventory, published read-only (docs/architecture/automations-app.md): what the widgets
 * automations.inventory and automations.detail say they read, so an agent may find and show them. Same reader and same
 * access as the app's own route; changing one stays with the inventory's own writers.
 */
const str = { type: "string" };
const item = { type: "object", required: ["ref", "title", "description", "where", "topic", "enabled"], properties: { ref: str, title: str, description: str, where: str, topic: str, trigger: str, enabled: { type: "boolean" } }, additionalProperties: false };
const text = (value: unknown) => String(value ?? "").trim();

export function registerAutomationsPublication() {
  registerDataProvider({ id: "automations", version: "1", apps: ["settings"], exports: {
    inventory: {
      description: "Every automation the company runs, in plain English, with how many there are (total, on, off: say these, never count the rows). Each has its code (ref, like A-7K3Q), title, what it does, where it lives (where), what starts it, its topic and whether it is on. Filter with topic or text. Show it with the widget automations.inventory, one automation with automations.detail.",
      schema: { type: "object", required: ["total", "on", "off", "automations"], properties: { total: { type: "integer" }, on: { type: "integer" }, off: { type: "integer" }, automations: { type: "array", items: item } }, additionalProperties: false }, schemaVersion: "1",
      argsSchema: { type: "object", properties: { topic: { enum: ["messages", "tasks", "pipeline", "notifications", "payments", "documents", "feedback", "other"] }, text: { type: "string", maxLength: 120 } }, additionalProperties: false },
      access: { scopes: ["organization"], permissions: ["manage_company_settings"], capabilities: [], systemKinds: [] },
      read: async (ctx, ref) => {
        const { readAutomationInventory } = await import("./inventory.js");
        const { entries } = await readAutomationInventory(ctx.organizationId, text(ref.target.branchId) || "default", { topic: text(ref.args?.topic), text: text(ref.args?.text) });
        const automations = entries.map((entry) => ({ ref: entry.ref, title: entry.title, description: entry.description, where: [entry.group.label, entry.group.stage_title].filter(Boolean).join(", "), topic: entry.topic, trigger: entry.trigger.label, enabled: entry.enabled }));
        const on = automations.filter((entry) => entry.enabled).length;
        const value = { total: automations.length, on, off: automations.length - on, automations };
        return { value, revision: contentHash(value) };
      }
    }
  } });
}
