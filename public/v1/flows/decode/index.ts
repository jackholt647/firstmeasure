import { decodeFlowV1, FLOW_V1_DECODER } from "./flow-v1.js";
import { decodeGuidedSteps, GUIDED_STEPS_V1_DECODER } from "./guided-steps-v1.js";
import { decodeDocumentWorkflow, DOCUMENT_WORKFLOW_V1_DECODER } from "./document-workflow-v1.js";
import { decodeForm, FORM_V1_DECODER } from "./form-v1.js";

/**
 * Decoder dispatch (docs/architecture/flows.md, "The old-definition decoder"): a stored definition, keyed by what it is
 * and its schema version, read as a schema-2 flow. Decoders are pure; nothing they read is ever rewritten. Later phases
 * add here (`guided_steps@1` is phase 2, `form@1` phase 3, `document_workflow@1` phase 4).
 */
export type DecodedFrom = { key: string; version: number; decoder: number };
export const DECODERS: Record<string, { version: number; decoder: number; decode: (stored: unknown) => Record<string, unknown> }> = {
  "flow@1": { version: 1, decoder: FLOW_V1_DECODER, decode: decodeFlowV1 },
  /** A modal or agentic guided experience as resolved for one person (setups, phase 2): never a stored flow version. */
  "guided_steps@1": { version: 1, decoder: GUIDED_STEPS_V1_DECODER, decode: decodeGuidedSteps },
  /** A stored document workflow definition (phase 4): published versions, module workflows, library entries. */
  "document_workflow@1": { version: 1, decoder: DOCUMENT_WORKFLOW_V1_DECODER, decode: (stored) => decodeDocumentWorkflow(stored) },
  /** A website form definition (phase 3): drafts and published versions, read as a public flow; forms/service.ts decodes with the form's name and module. */
  "form@1": { version: 1, decoder: FORM_V1_DECODER, decode: (stored) => decodeForm(stored) }
};

/** The stored schema version of a flow definition: 2 when it says so, 1 for a v1 flow (which has none). */
export function storedFlowVersion(stored: unknown) {
  const version = stored && typeof stored === "object" ? (stored as Record<string, unknown>).schema_version : undefined;
  return version === undefined || version === null || version === 1 ? 1 : Number(version);
}

/** A stored flow as schema 2: unchanged when it is schema 2, decoded when it is older; unknown versions pass through to fail validation. */
export function decodeFlow(stored: unknown): unknown {
  const version = storedFlowVersion(stored);
  if (version === 2) return stored;
  const decoder = DECODERS[`flow@${version}`];
  return decoder ? decoder.decode(stored) : stored;
}

/** Which decoder reads a stored definition (null for schema 2): what a run records when it starts. */
export function decodedFrom(stored: unknown): DecodedFrom | null {
  const version = storedFlowVersion(stored);
  const decoder = DECODERS[`flow@${version}`];
  return version === 2 || !decoder ? null : { key: "flow", version, decoder: decoder.decoder };
}
