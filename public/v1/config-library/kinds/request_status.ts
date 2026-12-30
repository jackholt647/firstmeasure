import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * Where a request stands for FirstMate staff (docs/architecture/product-requests.md). A new request takes the first
 * status by order. `closed` ones are left out of the staff page's open view. Never shown to an organization.
 */
export const REQUEST_STATUS = "request_status";
const schema = z.object({
  label: z.string().trim().min(1).max(40),
  tone: z.enum(["neutral", "info", "progress", "success", "muted"]).default("neutral"),
  order: z.number().int().min(0).max(1000).default(100),
  closed: z.boolean().default(false)
}).strict();
export type RequestStatusDefault = z.infer<typeof schema>;

export const requestStatusKind: LibraryKind<RequestStatusDefault> = {
  kind: REQUEST_STATUS,
  title: "Request statuses",
  description: "Where a request sent to FirstMate stands on the staff Requests page.",
  idPattern: /^[a-z][a-z0-9_]{1,39}$/,
  schema: schema as unknown as LibraryKind<RequestStatusDefault>["schema"],
  titleOf: (data) => data.label
};
