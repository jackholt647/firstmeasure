import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * What a person can send FirstMate (docs/architecture/product-requests.md): an idea, a problem, a question. The form,
 * the assistant and the staff page all read these; the entry's id is what is stored on a request, so an entry is never
 * renamed to mean something else. `emails_support` also sends the request to support@1m8.ai so someone can reply.
 */
export const REQUEST_TYPE = "request_type";
const schema = z.object({
  label: z.string().trim().min(1).max(40),
  /** Several of them, for the staff filters ("Ideas"). */
  plural: z.string().trim().min(1).max(40),
  /** What the empty box says. */
  placeholder: z.string().trim().min(1).max(120),
  /** For the assistant and outside agents: when a request is this type. */
  description: z.string().trim().min(1).max(240),
  icon: z.string().regex(/^fa-(solid|regular) fa-[a-z0-9-]{1,40}$/),
  order: z.number().int().min(0).max(1000).default(100),
  emails_support: z.boolean().default(false)
}).strict();
export type RequestTypeDefault = z.infer<typeof schema>;

export const requestTypeKind: LibraryKind<RequestTypeDefault> = {
  kind: REQUEST_TYPE,
  title: "Request types",
  description: "What people can send FirstMate from the product (an idea, a problem, a question): label, icon, the empty box's words and whether support is emailed.",
  idPattern: /^[a-z][a-z0-9_]{1,39}$/,
  schema: schema as unknown as LibraryKind<RequestTypeDefault>["schema"],
  titleOf: (data) => data.label,
  browser: true
};
