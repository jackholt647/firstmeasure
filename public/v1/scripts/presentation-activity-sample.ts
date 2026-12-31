/**
 * Made-up sittings for a test organization, so the Activity page has something to show and its sums can be checked:
 *
 *   npx tsx scripts/presentation-activity-sample.ts --org <id> [--customers 300] [--days 75]
 *   npx tsx scripts/presentation-activity-sample.ts --org <id> --remove
 *
 * They go in by the same door as real ones (recordActivity) and carry the mark "made_up", which --remove takes out again.
 * Never for an organization of a real company: it refuses one that does not belong to development.
 */
import { pathToFileURL } from "node:url";
import { env } from "../src/config/env.js";
import { listDocuments, type JsonObject } from "../platform/storage.js";
import type { ActivityEvent } from "../documents/modules/presentation-activity.js";
import { recordActivity, removeMarkedActivity } from "../documents/modules/presentation-activity-service.js";
import { makeActivityTotals } from "../documents/modules/presentation-activity-totals.js";
import { getRecord, MODULES, records, VERSIONS } from "../documents/modules/storage.js";

export const MADE_UP = "made_up";
const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown): JsonObject[] => Array.isArray(value) ? value.map(object) : [];

/** The same numbers every time for the same seed. */
export function dice(seed: number) {
  let state = seed >>> 0;
  const next = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, whole: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)), pick: <T>(items: T[]) => items[Math.floor(next() * items.length)]!, chance: (part: number) => next() < part,
    /** Most near `middle`, a few much longer, as times are. */
    long: (middle: number, spread = 0.7) => middle * Math.exp(spread * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())) };
}

export const OFFERED = {
  groups: [
    { id: "package", label: "Package", options: [{ id: "good", title: "Good", price_cents: 1_180_000 }, { id: "better", title: "Better", price_cents: 1_460_000 }, { id: "best", title: "Best", price_cents: 1_920_000 }] },
    { id: "shingle", label: "Shingle color", options: [{ id: "charcoal", title: "Charcoal", price_cents: 0 }, { id: "weathered_wood", title: "Weathered Wood", price_cents: 0 }, { id: "slate", title: "Slate", price_cents: 0 }] }
  ],
  optional: [{ id: "gutters", title: "New gutters", price_cents: 240_000 }, { id: "skylight", title: "Skylight", price_cents: 185_000 }]
};
type Sent = { instance: JsonObject; how: "in_person" | "link"; person: string; began: number; parts: Array<{ part: number; events: ActivityEvent[] }>; outcome: string };
/** Everything sent, returned so a test can add it up by hand. */
export async function makeUp(orgId: string, options: { customers?: number; days?: number; seed?: number; now?: number; people?: string[]; projects?: string[]; modules?: string[]; /** Late ones too: a real device may be only two weeks late. */ } = {}): Promise<Sent[]> {
  const die = dice(options.seed ?? 807), now = options.now ?? Date.now(), days = options.days ?? 75, sent: Sent[] = [];
  const people = options.people || (await listDocuments(orgId, "users")).map((row) => row.id).slice(0, 6), projects = options.projects || (await listDocuments(orgId, "projects")).map((row) => row.id);
  const decks = [];
  for (const module of (await records(orgId, MODULES)).filter((row) => row.kind === "presentation" && row.status !== "archived" && (!options.modules || options.modules.includes(text(row.id))))) {
    const layout = object(object((await getRecord(orgId, VERSIONS, `${text(module.id)}_${text(module.version)}`)).definition).renderer), pages = list(layout.pages);
    const slides = pages.filter((page) => !page.popup), nodes: Array<{ id: string; slide: string; config: JsonObject; widget: string }> = [];
    const walk = (value: unknown, slide: string) => { for (const node of list(value)) { const props = object(node.props); nodes.push({ id: text(node.id), slide, config: object(props.config), widget: text(props.widget) }); walk(node.children, slide); } };
    for (const page of slides) walk(page.children, text(page.id));
    if (slides.length > 1) decks.push({ module, layout, slides: slides.map((page) => text(page.id)), popups: pages.filter((page) => page.popup).map((page) => text(page.id)), pictures: nodes.filter((node) => node.widget.startsWith("doc.visual")) });
  }
  if (!decks.length || !people.length || !projects.length) throw new Error("The organization needs a presentation, a person and a project.");
  for (let index = 0; index < (options.customers ?? 300); index += 1) {
    // A few people present most; one of them stopped a month ago.
    const deck = decks[Math.min(decks.length - 1, Math.floor(die.next() ** 2 * decks.length))]!, who = Math.min(people.length - 1, Math.floor(die.next() ** 1.5 * people.length)), project = die.pick(projects);
    const stopped = people.length > 2 && who === people.length - 1, first = now - (stopped ? die.whole(35, days) : die.whole(0, days)) * 86_400_000 - die.whole(1, 9) * 3_600_000;
    const signs = die.chance(0.38), instance: JsonObject = {
      id: `presentation_${MADE_UP}_${options.seed ?? 807}_${index}`, revision: 1, moduleId: text(deck.module.id), version: text(deck.module.version), projectId: project, view: deck.layout, customerView: deck.layout,
      outputs: structuredClone({ offered: OFFERED, pricing: { totals: { total_cents: 0 } } }) as JsonObject, presentation: { source: { documentId: `doc_${MADE_UP}_${options.seed ?? 807}_${index}` }, shares: [], createdBy: people[who]! }
    };
    const offered = object(object(instance.outputs).offered), chosen: Record<string, string> = { package: die.pick(signs ? ["better", "better", "best", "good"] : ["good", "better", "best"]), shingle: die.pick(["charcoal", "weathered_wood", "slate"]), gutters: String(die.chance(0.4)), skylight: String(die.chance(0.12)) };
    let total = 0;
    for (const group of list(offered.groups)) for (const option of list(group.options)) if (option.id === chosen[text(group.id)]) { option.selected = true; total += Number(option.price_cents); }
    for (const option of list(offered.optional)) { option.selected = chosen[text(option.id)] === "true"; if (option.selected) total += Number(option.price_cents); }
    object(object(object(instance.outputs).pricing).totals).total_cents = total;
    const visits = 1 + (die.chance(0.45) ? 1 : 0) + (die.chance(0.2) ? 1 : 0), signedAt = first + (visits - 1) * 30 * 3_600_000 + 7_200_000;
    for (let visit = 0; visit < visits; visit += 1) {
      const how = visit === 0 && die.chance(0.8) ? "in_person" as const : "link" as const, began = Math.min(first + visit * 30 * 3_600_000, now - 60_000), events: ActivityEvent[] = [];
      let at = 0;
      const last = signs && visit === visits - 1 ? deck.slides.length : Math.max(1, Math.round(deck.slides.length * Math.min(1, 0.35 + die.next())));
      for (let slide = 0; slide < last; slide += 1) {
        const id = deck.slides[slide]!, start = at, base = (how === "in_person" ? 62_000 : 16_000) * (slide % 4 === 2 ? 2.1 : 1) * (signs && slide % 4 === 2 ? 1.6 : 1);
        const ms = Math.round(Math.min(1_500_000, Math.max(400, die.long(base)))), push = (event: Omit<ActivityEvent, "at" | "slide">, part: number) => events.push({ at: Math.round(start + ms * part), slide: id, ...event } as ActivityEvent);
        if (deck.popups.length && die.chance(0.25)) push({ type: "open", what: die.pick(deck.popups), ms: Math.round(ms * 0.3) }, 0.5);
        for (const picture of deck.pictures.filter((node) => node.slide === id)) { const { samplePart } = object(picture.config) as { samplePart?: string[] }; for (const what of samplePart || []) if (die.chance(signs ? 0.6 : 0.3)) push({ type: "visual", node: picture.id, what }, 0.6); }
        if (slide === Math.floor(deck.slides.length / 2)) { for (const [what, value] of Object.entries(chosen)) if (die.chance(0.7) && value !== "false") push({ type: "choice", what, value }, 0.7); if (die.chance(0.3)) push({ type: "choice", what: "package", value: die.pick(["good", "better", "best"]) }, 0.4); }
        // A long stay is said in pieces, as the page says it.
        if (ms > 40_000) { events.push({ at: start + 20_000, type: "slide", slide: id, ms: 20_000 }); events.push({ at: start + ms, type: "slide", slide: id, ms: ms - 20_000, more: true }); } else events.push({ at: start + ms, type: "slide", slide: id, ms });
        at += ms;
      }
      events.push({ at, type: "end", slide: "" });
      const parts: Sent["parts"] = [];
      for (let from = 0; from < events.length; from += 12) parts.push({ part: parts.length + 1, events: events.slice(from, from + 12) });
      const document = { id: text(object(object(instance.presentation).source).documentId), status: signs ? "signed" : die.chance(0.2) ? "declined" : "sent", delivery: { signed_at: signs ? new Date(signedAt).toISOString() : "" }, updated_at: new Date(signedAt).toISOString() };
      for (const part of parts) await recordActivity({ orgId, instance, how, personId: people[who]!, ...(how === "link" ? { shareId: `share_${index}` } : {}), branchId: "default", made_up: { mark: MADE_UP, document }, now: Math.min(now, began + at + 1000) }, { sitting: `${MADE_UP}_${index}_${visit}`.padEnd(20, "0"), part: part.part, how, began: new Date(began).toISOString(), events: part.events });
      sent.push({ instance, how, person: people[who]!, began, parts, outcome: document.status });
    }
  }
  return sent;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const value = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? "" : process.argv[at + 1] || ""; }, orgId = value("org");
  if (!orgId) throw new Error("Name the organization: --org <id>.");
  if (env.dataEnvironment === "production") throw new Error("Made-up sittings are for development.");
  if (process.argv.includes("--remove")) console.log(`Taken out: ${await removeMarkedActivity(orgId, MADE_UP)}`);
  else console.log(`Sittings made: ${(await makeUp(orgId, { customers: Number(value("customers")) || 300, days: Number(value("days")) || 75 })).length}`);
  while (await makeActivityTotals(500, 0)) { /* every day that changed */ }
  process.exit(0);
}
