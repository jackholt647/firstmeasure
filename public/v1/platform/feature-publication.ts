import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { canManageOrgAppFlags, canManageTestAppFlags, normalizeAppPlacementInput, rawAppPlacements } from "./app_flags.js";
import type { PlatformAuthContext } from "./auth.js";
import {
  applyCapabilityPreset, capabilityDefinitions, createCapabilityPreset, deleteCapabilityPreset, listCapabilityPresets, presetBaseValues, rawCapabilityValues,
  readCapabilityPreset, readSignupCapabilityPresetId, resolveCapabilities, saveCapabilityValues, setSignupCapabilityPreset, updateCapabilityPreset
} from "./capabilities.js";
import { personAuthor } from "./capability-library.js";
import { badRequest, forbidden } from "./errors.js";
import { registerAction, type ActionDefinition } from "./publication/actions.js";
import type { PublicationContext } from "./publication/contracts.js";
import { backendImplementationDigest } from "./publication/implementation.js";
import { mutateGlobal } from "./storage.js";

/**
 * Settings › Developer Settings for the assistant (GP-789): the switches of the organization, the presets of them and
 * where its apps are. They run the writers of its routes (platform/api.ts) with the routes' own checks: an operator of
 * the organization, and for a preset, which every organization shares, a FirstMate operator. Only the assistant has
 * them: nothing outside FirstMate changes what a company has.
 */
type Value = string | number | boolean;
type Values = Record<string, Value>;
const json = (schema: z.ZodTypeAny) => zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>;
const key = z.string().trim().min(1).max(160), value = z.union([z.boolean(), z.number(), z.string().max(2000)]);
const refuse = () => forbidden("app_flags_operator_only", "Only an authorized operator can change app rollout flags.");
/** The same people who have the page. A client or an app acting for one is not there itself. */
const operator = (ctx: PublicationContext, allowed: (auth: PlatformAuthContext) => boolean = canManageOrgAppFlags) => { if (!ctx.auth || !allowed(ctx.auth)) throw refuse(); return ctx.auth; };
/** Equipment's own switches are set by Equipment, and a permission is no switch of the organization. */
const switches = () => capabilityDefinitions().filter((node) => node.stores_value !== false && node.kind !== "permission" && !node.key.startsWith("equipment."));
const isSwitch = (node: { type?: string | null }) => (node.type || "boolean") === "boolean";
const names = (keys: Iterable<string>) => { const all = new Map(capabilityDefinitions().map((node) => [node.key, node.label])); return [...keys].map((one) => ({ key: one, label: all.get(one) || one })); };

/** What has to be on for `wanted` to work and is not. */
function needed(wanted: string[], values: Values) {
  const nodes = new Map(capabilityDefinitions().map((node) => [node.key, node])), seen = new Set<string>(), out: string[] = [];
  const visit = (at: string) => {
    const node = nodes.get(at);
    if (!node || seen.has(at)) return;
    seen.add(at);
    if (node.stores_value !== false && isSwitch(node) && values[at] === false) out.push(at);
    for (const other of [node.parent, ...node.requires]) if (other) visit(other);
  };
  wanted.forEach(visit);
  return out;
}
/** Saves the switches and says what else that moved. */
async function change(organizationId: string, asked: Values, bringNeeded: boolean) {
  const before = await rawCapabilityValues(organizationId) as Values, open = new Map(switches().map((node) => [node.key, node]));
  const unknown = Object.keys(asked).filter((one) => !open.has(one));
  if (unknown.length) throw badRequest("invalid_capability_values", `There is no feature ${unknown.join(", ")}. platform.features.list has the keys.`);
  const also = bringNeeded ? needed(Object.keys(asked).filter((one) => isSwitch(open.get(one)!) && asked[one] !== false), { ...before, ...asked }).filter((one) => !(one in asked)) : [];
  const { values } = await saveCapabilityValues(organizationId, { ...asked, ...Object.fromEntries(also.map((one) => [one, true])) });
  const was = resolveCapabilities(before).effectiveByKey, now = resolveCapabilities(values as Values);
  const missing = Object.keys(asked).filter((one) => asked[one] !== false && isSwitch(open.get(one)!) && now.effectiveByKey[one] !== true);
  return {
    changed: names(Object.keys(asked)), also_turned_on: names(also),
    also_stopped: names([...open.keys()].filter((one) => !(one in asked) && was[one] === true && now.effectiveByKey[one] !== true)),
    ...(missing.length ? { on_but_not_working: missing.map((one) => ({ ...names([one])[0], reason: now.reasons[one] })) } : {})
  };
}
/** What a preset would change here, without the two switches a preset never decides (applyCapabilityPreset). */
async function presetChanges(organizationId: string, preset: Awaited<ReturnType<typeof readCapabilityPreset>>): Promise<Values> {
  const now = await rawCapabilityValues(organizationId), wants: Record<string, unknown> = { ...presetBaseValues(preset.base), ...preset.values };
  return Object.fromEntries(switches().filter((node) => !["platform.expanded_access", "platform.more_apps"].includes(node.key) && node.key in wants && wants[node.key] !== now[node.key]).map((node) => [node.key, wants[node.key] as Value]));
}

type Given = { id: string; description: string; input: z.ZodTypeAny; read?: boolean; everyCompany?: boolean; run: (ctx: PublicationContext, input: any, auth: PlatformAuthContext) => Promise<unknown> };
const none = z.object({}).strict();
const ACTIONS: Given[] = [
  { id: "platform.features.list", read: true, input: z.object({ search: z.string().trim().max(120).optional() }).strict(),
    description: "The features and apps of the organization (Settings › Developer Settings › Features): key, name, whether it is on, whether it works and what it still needs. `search` keeps those whose name or description has the words.",
    run: async (ctx, { search }) => {
      const values = await rawCapabilityValues(ctx.organizationId), { effectiveByKey, reasons } = resolveCapabilities(values), words = String(search || "").toLowerCase().split(/\s+/).filter(Boolean);
      return { features: switches().filter((node) => words.every((word) => `${node.key} ${node.label} ${node.description || ""}`.toLowerCase().includes(word))).map((node) => ({
        key: node.key, label: node.label, ...(node.description ? { description: node.description } : {}), ...(node.category ? { category: node.category } : {}), ...(node.parent ? { part_of: node.parent } : {}),
        value: values[node.key], works: effectiveByKey[node.key] === true, ...(String(reasons[node.key] || "").startsWith("requires ") ? { needs: String(reasons[node.key]).slice(9) } : {}),
        ...(isSwitch(node) ? {} : { type: node.type, ...(node.options.length ? { options: node.options } : {}) })
      })) };
    } },
  { id: "platform.features.set", input: z.object({ values: z.record(key, value).refine((all) => Object.keys(all).length > 0 && Object.keys(all).length <= 300, "Name the features to change."), with_needed: z.boolean().optional() }).strict(),
    description: "Turn features or apps of the organization on or off, or set one that is a choice or a number (Settings › Developer Settings). `values` is { key: value } with keys from platform.features.list; the others stay as they are. Turning one on also turns on what it needs (with_needed: false leaves that). Tell the person what also_turned_on and also_stopped name; ask first when turning one off stops others.",
    run: (ctx, input) => change(ctx.organizationId, input.values, input.with_needed !== false) },
  { id: "platform.presets.list", read: true, input: none,
    description: "The feature presets (Settings › Developer Settings › Presets): what each would change for this organization, and which one new companies start with.",
    run: async (ctx) => ({ new_companies_start_with: await readSignupCapabilityPresetId() || null, presets: await Promise.all((await listCapabilityPresets()).map(async (preset) => {
      const changes = await presetChanges(ctx.organizationId, preset);
      return { id: preset.id, name: preset.name, description: preset.description, builtin: preset.builtin, in_use: Object.keys(changes).length === 0, changes };
    })) }) },
  { id: "platform.presets.apply", input: z.object({ preset_id: key, leave_out: z.array(key).max(300).optional() }).strict(),
    description: "Make the organization's features what a preset says. It replaces every switch, so first say what turns on and off (platform.presets.list) and get a yes. leave_out keeps the named features as they are.",
    run: async (ctx, input, auth) => {
      const preset = await readCapabilityPreset(input.preset_id), changes = await presetChanges(ctx.organizationId, preset), keep = new Set<string>(input.leave_out || []);
      const changed = Object.fromEntries(Object.entries(changes).filter(([one]) => !keep.has(one)));
      // The whole of it also takes back what the flag console had set, as the preset route does, for whom that route is open.
      if (!keep.size && canManageTestAppFlags(auth)) await applyCapabilityPreset(ctx.organizationId, preset.id);
      else if (Object.keys(changed).length) await saveCapabilityValues(ctx.organizationId, changed);
      return { preset: { id: preset.id, name: preset.name }, changed: names(Object.keys(changed)) };
    } },
  { id: "platform.presets.save", everyCompany: true, input: z.object({ preset_id: key.optional(), name: z.string().trim().min(1).max(120).optional(), description: z.string().trim().max(400).optional() }).strict().refine((input) => !!input.preset_id || !!input.name, "Name the new preset."),
    description: "Keep the features this organization has on now as a preset every company can be given: a new one with a name, or preset_id to replace what one of ours holds. Built-in presets cannot be replaced.",
    run: async (ctx, input, auth) => {
      const values = await rawCapabilityValues(ctx.organizationId), author = personAuthor(auth.identity?.email), words = { ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}) };
      const { preset } = input.preset_id ? await updateCapabilityPreset(input.preset_id, { ...words, values }, author) : await createCapabilityPreset({ name: input.name, description: input.description, values }, author);
      return { preset: { id: preset.id, name: preset.name, description: preset.description } };
    } },
  { id: "platform.presets.delete", everyCompany: true, input: z.object({ preset_id: key }).strict(),
    description: "Delete a preset we made. Companies that were given it keep their features. Get a yes first.",
    run: async (_ctx, input, auth) => deleteCapabilityPreset(input.preset_id, personAuthor(auth.identity?.email)) },
  { id: "platform.presets.new-companies.set", everyCompany: true, input: z.object({ preset_id: key.nullable() }).strict(),
    description: "Which preset every new company starts with; null for none.",
    run: async (_ctx, input, auth) => setSignupCapabilityPreset(input.preset_id || "", personAuthor(auth.identity?.email)) },
  { id: "platform.app-places.set", input: z.object({ places: z.record(key, z.enum(["sidebar", "more", "settings", "hidden"])).refine((all) => Object.keys(all).length > 0, "Name an app.") }).strict(),
    description: "Where apps are for the organization (Settings › Developer Settings › Where apps are): { app id: sidebar (left column), more (the apps menu), settings or hidden }, e.g. portal.crm. The others stay where they are; the answer has them all.",
    run: async (ctx, input) => {
      const places = normalizeAppPlacementInput(input.places);
      const wrong = Object.keys(input.places).filter((one) => !(one.toLowerCase() in places));
      if (wrong.length) throw badRequest("app_placement_invalid", `${wrong.join(", ")} is not the id of an app.`);
      await mutateGlobal(ctx.organizationId, (global) => ({ data: { app_placements: { ...normalizeAppPlacementInput((global.data as Record<string, unknown> | undefined)?.app_placements), ...places } } }));
      return { places: await rawAppPlacements(ctx.organizationId) };
    } }
];

let registered = false;
export function registerFeaturePublication() {
  if (registered) return;
  registered = true;
  for (const one of ACTIONS) {
    const allowed = one.everyCompany ? canManageTestAppFlags : canManageOrgAppFlags;
    const definition: ActionDefinition = {
      id: one.id, version: "1", domain: "platform-features", implementation: backendImplementationDigest(), description: one.description,
      inputSchema: json(one.input), outputSchema: { type: "object" }, effect: one.read ? "read" : "write", executionKinds: ["agent"], idempotency: one.read ? "none" : "required",
      policy: { scopes: ["organization"], permissions: ["manage_company_settings"], authorize: (ctx) => { operator(ctx, allowed); } },
      validateInput: (input) => { one.input.parse(input); },
      execute: (ctx, _target, input) => one.run(ctx, one.input.parse(input), operator(ctx, allowed))
    };
    registerAction(definition);
  }
}
