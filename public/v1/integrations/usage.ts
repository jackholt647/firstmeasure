import { contentHash } from "../platform/publication/validation.js";
import { db, list, save } from "./storage.js";
import { object, type Obj } from "./contracts.js";
/**
 * Called at authoring boundaries, never on publication reads. References are declarations, not guessed code behavior.
 * `unindexed`: the caller knows no index row can exist for this owner (it was just created, or its previous content,
 * indexed by the same call on every write, declared no connection), so with nothing found there is nothing to delete
 * and the round trip is skipped. Starting a scope saves dozens of nodes, and this delete was one per save.
 */
export async function indexConnectionUses(
  org: string,
  owner: string,
  value: Obj,
  options: { unindexed?: boolean } = {},
) {
  const found = connectionUsesIn(owner, value);
  // A single owner record makes removals and republishing atomic.
  if (found.length) await save(org, "usage-owner", owner, { uses: found });
  else if (!options.unindexed)
    await db()
      .prepare(
        "DELETE FROM integration_objects WHERE organization_id=? AND kind=? AND id=?",
      )
      .run(org, "usage-owner", owner);
}
/** Whether a value declares any connection use (what indexConnectionUses would store for it). */
export function declaresConnectionUses(value: Obj) {
  return connectionUsesIn("", value).length > 0;
}
function connectionUsesIn(owner: string, value: Obj) {
  const found: Obj[] = [];
  function visit(node: any, path: string, depth: number, inherited: Obj = {}) {
    if (depth > 30 || !node || typeof node !== "object") return;
    const meta = {
      title: String(node.title || node.name || inherited.title || owner),
      description: String(
        node.description || node.explainer || inherited.description || "",
      ),
      events:
        node.events ||
        (node.event
          ? [node.event]
          : inherited.events?.length
            ? inherited.events
            : null) ||
        (path.includes("/automation_bindings/")
          ? [path.split("/automation_bindings/")[1]!.split("/")[0]]
          : []),
      conditions: node.conditions || inherited.conditions || {},
      enabled:
        inherited.enabled !== false &&
        node.enabled !== false &&
        !["archived", "canceled"].includes(node.status),
      projectId: node.project_id || node.projectId || inherited.projectId || "",
    };
    const bindings = object(node.bindings);
    const connectionIds = [
      ...new Set(
        Object.values(bindings)
          .map((b) => {
            const v = object(b);
            return String(
              v.kind === "data"
                ? object(v.source).provider
                : object(v.action).action,
            ).match(/^external\.(conn_[a-f0-9]+)(?:\.|$)/)?.[1];
          })
          .filter(Boolean),
      ),
    ];
    if (connectionIds.length)
      found.push({
        id: `use_${contentHash({ owner, path })}`,
        owner,
        path,
        connections: connectionIds,
        ...meta,
        source: String(node.source || ""),
        bindings,
        revision: contentHash({ node, meta }),
      });
    for (const [key, child] of Object.entries(node))
      if (key !== "bindings") visit(child, `${path}/${key}`, depth + 1, meta);
  }
  visit(value, "", 0);
  return found;
}
export async function connectionUses(org: string, key: string) {
  return (await list(org, "usage-owner"))
    .flatMap((x) => x.uses)
    .filter((u) => u.connections.includes(key));
}
