/**
 * Decoder `flow@1` (docs/architecture/flows.md, "The old-definition decoder"): a v1 flow (no `schema_version`, as
 * stored in `flow_versions` and `flow_template` entries before 2026-11-27) read as schema 2. Pure and deterministic:
 * the same stored bytes give the same flow, and nothing is written back. v1 blocks are schema-2 blocks unchanged;
 * a `call` flow's style is `call_script` (what the call surface drew); a workflow names no style, so each surface plays
 * it in its own default (`modal` for the New menu, `panel` in the CRM worklist), as v1 did. Metadata is untouched; a
 * run of a stored v1 flow records the decoder it used in its `started` event (`decodedFrom`).
 *
 * A decoder only grows: a change that would decode a stored v1 flow differently is `FLOW_V1_DECODER` + 1, with the old
 * behaviour kept for runs that pinned it.
 */
export const FLOW_V1_DECODER = 1;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function decodeFlowV1(stored: unknown): Record<string, unknown> {
  const flow = object(stored);
  const { schema_version: _ignored, ...rest } = flow;
  return {
    ...rest,
    schema_version: 2,
    ...(flow.kind === "call" ? { style: { id: "call_script", params: {} } } : {})
  };
}
