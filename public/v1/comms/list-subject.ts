import { z } from "zod";

// On its own, importing nothing of the app: publications load it while the list stores are still loading.
export const listSubjectSchema = z.object({
  type: z.enum(["project", "contact"]).optional(),
  project_id: z.string().trim().max(200).optional(),
  contact_id: z.string().trim().max(200).optional(),
  title: z.string().trim().max(300).optional()
}).strict();
