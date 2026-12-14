// A Stats dashboard widget's place on the shared dashboard grid (docs/architecture/dashboards.md): `span`, the
// number of the grid's 12 columns it takes, and `minimized`. Views saved before the grid have `size` (sm|md|lg|xl):
// it is still read, as the span it drew as (sm a quarter, md a half, lg and xl the whole row), and every save writes
// `span` and drops `size`.
//
// A widget may be unbound: a type with no metric yet (a table someone added from the library by hand). It saves,
// draws as "not set up", and the assistant binds it by id (update_widget).

type JsonObject = Record<string, unknown>;

export const GRID_COLUMNS = 12;
export const SIZE_SPANS: Record<string, number> = { sm: 3, md: 6, lg: 12, xl: 12 };
export const DEFAULT_SPAN = 6;

const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};

/** A whole number of columns, 1..12, or null when the value is not one. */
export function parseSpan(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= GRID_COLUMNS ? number : null;
}

/** The widget's span: its own, else its legacy size's, else the default. */
export function widgetSpan(widget: JsonObject): number {
  return parseSpan(widget.span) ?? SIZE_SPANS[String(widget.size ?? "").trim()] ?? DEFAULT_SPAN;
}

/** Whether the widget has something to show: a metric, or a metrics array. */
export function isBound(widget: JsonObject): boolean {
  if (Array.isArray(widget.metrics) && widget.metrics.length) return true;
  return widget.metric !== undefined && widget.metric !== null && !(typeof widget.metric === "object" && !Object.keys(asObject(widget.metric)).length);
}

/** The widget as saved: `span` instead of `size`, `minimized` only when true, an empty metric left out. */
export function normalizeWidgetLayout(raw: unknown): JsonObject {
  const widget = { ...asObject(raw) };
  if (!Object.keys(widget).length) return widget;
  const validSpan = parseSpan(widget.span);
  // An invalid span is kept as given so validation can name it; otherwise the span is resolved from size.
  if (widget.span === undefined || widget.span === null || widget.span === "" || validSpan !== null) widget.span = widgetSpan(widget);
  if (validSpan !== null || SIZE_SPANS[String(widget.size ?? "").trim()] || widget.size === undefined) delete widget.size;
  if (widget.minimized === true) widget.minimized = true; else if (widget.minimized === false || widget.minimized === null) delete widget.minimized;
  if (!isBound(widget)) { delete widget.metric; if (Array.isArray(widget.metrics) && !widget.metrics.length) delete widget.metrics; }
  return widget;
}

/** A view definition with every widget normalized. */
export function normalizeDefinitionLayout(definition: JsonObject): JsonObject {
  if (!Array.isArray(definition.widgets)) return definition;
  return { ...definition, widgets: definition.widgets.map(normalizeWidgetLayout) };
}
