import type { LibraryKind } from "../contracts.js";
import { documentWidgetDefinitionSchema, widgetDefinitionProblems, type DocumentWidgetDefinition } from "../../documents/widgets/definition.js";

/**
 * Widgets every template can use (docs/architecture/document-widgets.md). One entry is one version of one widget:
 * `line_items-1` is placed as `fm.line_items@1`. A version never changes once it is in the library, because templates
 * and sent documents name it; a change is a new entry with the next number. Only `retired` may be edited. Saving
 * checks the definition; `deepCheck` also runs every sample with every look in the sandbox.
 */
export const documentWidgetKind: LibraryKind<DocumentWidgetDefinition> = {
  kind: "document_widget",
  title: "Document widgets",
  description: "Widgets a document template can use: what each reads, the sandboxed code that draws it, its settings and looks, and its sample situations.",
  idPattern: /^[a-z][a-z0-9_]{0,59}-[1-9][0-9]{0,3}$/,
  schema: documentWidgetDefinitionSchema as unknown as LibraryKind<DocumentWidgetDefinition>["schema"],
  appendOnly: true,
  compatible(previous, next) {
    const same = (value: DocumentWidgetDefinition) => JSON.stringify({ ...value, retired: undefined });
    return same(previous) === same(next) ? [] : ["A published widget version never changes: templates name it. Save the change as the next version (a new entry)."];
  },
  validate: (data) => widgetDefinitionProblems(data),
  deepCheck: async (data) => (await import("../../documents/widgets/run.js")).checkWidget(data),
  titleOf: (data, id) => `${data.title} (version ${id.slice(id.lastIndexOf("-") + 1)})`
};
