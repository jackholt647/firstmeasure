/** One sitting read from what its page sent: pure, and the same whatever order the parts came in. */
import type { ActivityEvent } from "./presentation-activity.js";

export type Count = { n: number; ms: number };
export type SittingData = {
  /** In the order they were first seen. `n`: how often it was come back to. */
  slides: Array<{ id: string } & Count>;
  /** The slide they were on when it ended. */
  left: string;
  opens: Array<{ id: string; slide: string } & Count>;
  videos: Array<{ node: string; slide: string } & Count>;
  visuals: Array<{ node: string; slide: string; what: string; value: string; n: number }>;
  /** What was tried, in order; what they ended up with is the customer's. */
  choices: Array<{ what: string; value: string; label: string; n: number }>;
  actions: Array<{ node: string; slide: string; what: string; n: number }>;
  answers: Array<{ node: string; slide: string; what: string; value: string; n: number }>;
};
export const emptySitting = (): SittingData => ({ slides: [], left: "", opens: [], videos: [], visuals: [], choices: [], actions: [], answers: [] });

/** What the presentation itself has: anything else a page names is left out. */
export type SittingNames = { slides: Set<string>; popups: Set<string>; nodes: Set<string>; choices: Map<string, string>; /** Every id written anywhere in it. */ ids: Set<string> };
/** Ids only. A slide, a pop-up, an element and a choice are looked up; what is inside a widget has the shape of an id or is dropped. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:#-]{0,119}$/;
const ACTION = /^[a-z][a-z_]{0,30}$/;
export const choiceId = (what: string, value: string) => `${what}|${value}`;

/** What of a batch is kept: nothing that is not in the presentation, and nothing that could be somebody's words. */
export function knownEvents(events: ActivityEvent[], names: SittingNames): ActivityEvent[] {
  return events.flatMap((event) => {
    const { at, type, ms, more } = event, slide = names.slides.has(event.slide) ? event.slide : "", node = names.nodes.has(event.node || "") ? event.node : undefined;
    const what = event.what && ID.test(event.what) ? event.what : "", value = typeof event.value === "string" ? (ID.test(event.value) ? event.value : "") : event.value === undefined ? "" : String(event.value);
    const base = { at, type, slide, ...(node ? { node } : {}), ...(ms === undefined ? {} : { ms }), ...(more ? { more } : {}) } as ActivityEvent;
    if (type === "end") return [base];
    if (!slide) return [];
    if (type === "slide") return [base];
    if (type === "open") return names.popups.has(what) ? [{ ...base, what }] : [];
    if (type === "video" || type === "draw") return [base];
    if (type === "action") return ACTION.test(what) ? [{ ...base, what }] : [];
    if (type === "choice") return names.choices.has(choiceId(what, value)) ? [{ ...base, what, value }] : [];
    // An answer is one of the answers the slide offers, or a small number. Never what somebody wrote.
    if (type === "answer") return names.ids.has(what) && (!value || names.ids.has(value) || value === "true" || value === "false" || /^-?\d{1,4}(\.\d{1,2})?$/.test(value)) ? [{ ...base, what, ...(value ? { value } : {}) }] : [];
    if (type === "visual") return what ? [{ ...base, what, ...(value ? { value } : {}) }] : [];
    // `close` says nothing `open` does not.
    return [];
  });
}

function counter<T extends Count>(rows: T[], match: (row: T) => boolean, make: () => T, event: ActivityEvent) {
  let row = rows.find(match);
  if (!row) rows.push(row = make());
  row.ms += event.ms || 0;
  return row;
}
export function readSitting(parts: Array<{ part: number; events: ActivityEvent[] }>, options: { glance_ms: number; labels?: Map<string, string> }) {
  const data = emptySitting(), events = [...parts].sort((a, b) => a.part - b.part).flatMap((part) => part.events);
  let ended = false, last = 0;
  // One stay, whole or in pieces, by what it is a stay on.
  const stays = new Map<string, { ms: number; counted: boolean }>();
  const look = (key: string, row: Count, event: ActivityEvent, glance: number) => {
    let stay = event.more ? stays.get(key) : undefined;
    if (!stay) stays.set(key, stay = { ms: 0, counted: false });
    stay.ms += event.ms || 0;
    if (!stay.counted && stay.ms >= glance) { stay.counted = true; row.n += 1; }
  };
  const tally = <T extends { n: number }>(rows: T[], same: (row: T) => boolean, make: T) => { const row = rows.find(same); if (row) row.n += 1; else rows.push(make); };
  for (const event of events) {
    const { slide, node = "", what = "" } = event, value = event.value === undefined ? "" : String(event.value);
    last = Math.max(last, event.at);
    ended = event.type === "end";
    if (event.type === "slide") { look(`s|${slide}`, counter(data.slides, (row) => row.id === slide, () => ({ id: slide, n: 0, ms: 0 }), event), event, options.glance_ms); data.left = slide; }
    else if (event.type === "open") look(`o|${what}`, counter(data.opens, (row) => row.id === what && row.slide === slide, () => ({ id: what, slide, n: 0, ms: 0 }), event), event, 0);
    else if (event.type === "video") look(`v|${node}`, counter(data.videos, (row) => row.node === node && row.slide === slide, () => ({ node, slide, n: 0, ms: 0 }), event), event, 0);
    else if (event.type === "visual") tally(data.visuals, (row) => row.node === node && row.what === what && row.value === value, { node, slide, what, value, n: 1 });
    else if (event.type === "answer") tally(data.answers, (row) => row.node === node && row.what === what && row.value === value, { node, slide, what, value, n: 1 });
    else if (event.type === "choice") tally(data.choices, (row) => row.what === what && row.value === value, { what, value, label: options.labels?.get(choiceId(what, value)) || "", n: 1 });
    else if (event.type === "action" || event.type === "draw") tally(data.actions, (row) => row.node === node && row.what === (what || "draw"), { node, slide, what: what || "draw", n: 1 });
  }
  return { data, ended, last_ms: last, ms: data.slides.reduce((sum, row) => sum + row.ms, 0) };
}
