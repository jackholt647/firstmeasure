import type { LibraryKind } from "../contracts.js";
import { LIST_ACTION_ID, LIST_ACTION_KIND, listActionSchema, type ListAction } from "../../platform/list-actions/contracts.js";

/**
 * The platform's list actions (docs/architecture/list-actions.md): what can be done to a set of leads, projects or
 * contacts, and which surfaces' default menus list each one. Pages get them through the organization's list-actions
 * route with its own actions and menus, so `browser: false`. Organizations hold their own actions and menu layers,
 * never copies. An id once shipped is never reused for something else: menus and automations name it.
 */
export const listActionKind: LibraryKind<ListAction> = {
  kind: LIST_ACTION_KIND,
  title: "List actions",
  description: "What can be done to a set of leads, projects or contacts (text, email, call list, to-do, tag), and the default menu of each surface.",
  idPattern: LIST_ACTION_ID,
  schema: listActionSchema,
  titleOf: (data, id) => typeof data.label === "string" ? data.label : data.label.fallback || id,
  validate(data, ctx) {
    const problems: string[] = [];
    if (data.id !== ctx.id) problems.push(`id is ${data.id}, but the entry is ${ctx.id}.`);
    if (data.run.kind === "published_action" && !ctx.registries.action(data.run.action)) problems.push(`${data.run.action} is not a published action.`);
    if (data.run.kind === "flow" && !ctx.registries.entry("flow_template", data.run.flow_id)) problems.push(`${data.run.flow_id} is not a flow template.`);
    if (data.count?.min && data.count?.max && data.count.min > data.count.max) problems.push("count.min is more than count.max.");
    const before = ctx.previous?.data as ListAction | undefined;
    if (before && before.run.kind !== data.run.kind) problems.push(`${ctx.id} ran a ${before.run.kind}; an action id is never reused for something else.`);
    return problems;
  }
};
