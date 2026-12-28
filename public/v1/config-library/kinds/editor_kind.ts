import { z } from "zod";
import type { LibraryKind } from "../contracts.js";

/**
 * What each visual editor is (GP-746, docs/architecture/visual-editors.md): one entry per kind of thing people edit
 * (document_template, document, website_page, workflow, theme, message...). The one frame every editor sits in
 * (libraries/editor-frame) reads it for the icon beside the name, the assistant conversation that opens beside the
 * editor, how wide that is, and where the palette sits. How a kind is drawn and saved is the editor's own code.
 */
export const EDITOR_KIND = "editor_kind";

const schema = z.object({
  title: z.string().trim().min(1).max(40),
  icon: z.string().regex(/^fa-[a-z0-9-]{1,40}$/),
  /** The assistant's conversation for it: a `flow_template` entry. Its suggested replies live there. */
  flow: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/).optional(),
  /** The conversation's share of the width, in percent. */
  chat_width: z.number().int().min(20).max(45).optional(),
  /** Where the things that can be added sit. */
  palette: z.object({ desktop: z.enum(["left", "right"]).optional(), phone: z.enum(["left", "right", "bottom"]).optional() }).strict().optional()
}).strict();
export type EditorKind = z.infer<typeof schema>;

export const editorKindKind: LibraryKind<EditorKind> = {
  kind: EDITOR_KIND,
  title: "Visual editors",
  description: "What each visual editor is: its icon, its assistant conversation and where its tools sit.",
  idPattern: /^[a-z][a-z0-9_]{0,39}$/,
  schema: schema as unknown as LibraryKind<EditorKind>["schema"],
  browser: true,
  titleOf: (data) => data.title
};
