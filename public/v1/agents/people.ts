/** Who a person means by a name ("Sam", "Dana Chen", "Heritage"): the assignees they may see, for tools that need an id. */
import type { AgentRun } from "./types.js";
import { asArray, asObject, cleanText } from "./util.js";
import { backgroundAuthContext } from "../platform/auth.js";
import { initializePublication } from "../platform/publication/bootstrap.js";
import { userPublicationContext } from "../platform/publication/context.js";
import { readPublishedData } from "../platform/publication/providers.js";

/** `id` is the assignee key (`organization_user:<id>`), `assignee_id` the bare id. */
export type FoundPerson = { id: string; kind: string; assignee_id: string; name: string };
const words = (value: string) => value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Rows whose name has every word asked for (the start of one is enough); a whole name wins over a part of one. */
export function matchPeople(rows: FoundPerson[], name: string): FoundPerson[] {
  const wanted = words(name);
  if (!wanted.length) return [];
  const whole = rows.filter((row) => words(row.name).join(" ") === wanted.join(" "));
  return whole.length ? whole : rows.filter((row) => { const has = words(row.name); return wanted.every((word) => has.some((part) => part.startsWith(word))); });
}

/** Read as the person asking, so branches and permissions decide who can be found; nobody when they may not read the directory. */
export async function findPeople(run: AgentRun, name: string): Promise<FoundPerson[]> {
  if (!run.ctx || !run.userId || !words(name).length) return [];
  initializePublication();
  const ctx = userPublicationContext(await backgroundAuthContext(run.orgId, run.userId), { executionKind: "agent", mode: "evaluate" });
  const result = await readPublishedData(ctx, { provider: "assignee-directory", export: "assignees", target: { scope: "organization", organizationId: run.orgId } });
  if (result.status !== "ready") return [];
  const rows = asArray(result.value).map(asObject).filter((row) => cleanText(row.status || "active") === "active")
    .map((row) => ({ id: cleanText(row.id), kind: cleanText(row.kind), assignee_id: cleanText(row.assignee_id), name: cleanText(row.name) }));
  return matchPeople(rows, name);
}
