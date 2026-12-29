import { z } from "zod";

import { mutateGlobal, readGlobal } from "./storage.js";

/**
 * How an app that is made of parts is laid out (AppChrome groups, Communications' settings › Layout): which part it
 * opens on, and for each part whether it is a tab in the app, a line of its own in the main menu, both or neither.
 */
const id = z.string().regex(/^[a-z][a-z0-9._-]{0,79}$/);
export const appGroupSchema = z.object({
  default: z.union([id, z.literal("")]),
  members: z.record(id, z.enum(["group", "standalone", "both", "hidden"]))
}).strict().refine(value => Object.keys(value.members).length > 0 && Object.keys(value.members).length <= 50 &&
  (value.default ? ["group", "both"].includes(value.members[value.default] || "") :
    !Object.values(value.members).some(placement => ["group", "both"].includes(placement))),
  "The default app must be included in the group.");

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export async function readAppGroups(orgId: string) {
  return object(object((await readGlobal(orgId)).data).app_groups);
}

export async function saveAppGroup(orgId: string, group: unknown, input: unknown) {
  const groupId = id.parse(group), configuration = appGroupSchema.parse(input);
  await mutateGlobal(orgId, global => ({ data: {
    app_groups: { ...object(object(global.data).app_groups), [groupId]: configuration }
  } }));
  return configuration;
}
