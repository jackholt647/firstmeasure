/**
 * Builds the demo report corpus in dev's FirstMeasure store from completed reports in one city. Development only;
 * run by hand on a dev host (README.md), never at boot. Reads source reports and never changes them.
 *
 * Each corpus entry is a new internal FirstMeasure project (`demo_corpus_<hash>`, no organization, `internal_only`)
 * holding the property, the drawn model, the aerial images and the editor's saved state, all passed through the
 * allowlists in sanitize.ts and checked for emails, phone numbers and every name the source order mentions. Its PDFs
 * are rendered fresh by the worker with FirstMeasure's default branding; the source PDFs are never read.
 */
import { createHash } from "node:crypto";
import { env } from "../../src/config/env.js";
import { DEMO_CORPUS_MARK, demoReportAddresses, queueDemoReportRender } from "./index.js";
import { DEMO_REPORT_FILES, assertNoPersonalData, namesInManifest, reportFigures, sanitizedAppMetadata, sanitizedManifestInput, sanitizedPdfState } from "./sanitize.js";

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
export const CORPUS_VERSION = 1;

/** A report worth showing as an ordinary house: a sensible size and pitch. */
export function usableFigures(figures: ReturnType<typeof reportFigures>) {
  const rise = Number(String(figures.pitch || "").split("/")[0]);
  return !!figures.squares && figures.squares >= 8 && figures.squares <= 65 && rise >= 2 && rise <= 14 && (figures.facets ?? 0) <= 45;
}

export type BuildResult = { key: string; sourceHash: string; corpusId?: string; skipped?: string };

/**
 * Source ids in the order their keys are given (`<prefix>-001`, ...). Keys follow a hash of the source id, so the
 * order is stable and mixes neighbourhoods and dates. Already-built entries are kept.
 */
export async function buildDemoReportCorpus(sourceIds: string[], options: { prefix: string; city: string; render?: boolean; log?: (line: string) => void }) {
  if (env.isProduction || env.dataEnvironment !== "development") throw new Error("The demo report corpus is development data.");
  const storage = await import("../../firstmeasure/storage.js");
  const log = options.log || (() => undefined);
  const hash = (id: string) => createHash("sha256").update(`demo-corpus:${id}`).digest("hex").slice(0, 24);
  const ordered = [...new Set(sourceIds)].sort((a, b) => hash(a).localeCompare(hash(b)));
  const results: BuildResult[] = [];
  // Keys are never reused: a new entry takes the next number no entry has.
  const used = new Set((await demoReportAddresses()).map((entry) => entry.key));
  let next = 1;
  const nextKey = () => { while (used.has(`${options.prefix}-${String(next).padStart(3, "0")}`)) next++; const key = `${options.prefix}-${String(next).padStart(3, "0")}`; used.add(key); return key; };
  for (const sourceId of ordered) {
    const sourceHash = hash(sourceId), corpusId = `demo_corpus_${sourceHash}`;
    const result: BuildResult = { key: "", sourceHash };
    try {
      const existing = await storage.readManifest(corpusId).catch(() => null);
      if (existing && obj(existing[DEMO_CORPUS_MARK]).key) { result.key = String(obj(existing[DEMO_CORPUS_MARK]).key); result.corpusId = corpusId; results.push(result); continue; }
      const source = obj(await storage.readManifest(sourceId));
      if (source.status !== "completed" || source.project_type !== "residential" || String(obj(source.components).city || "").toLowerCase() !== options.city.toLowerCase()) throw new Error("not a completed residential report in the city");
      const names = namesInManifest(source);
      const state = obj(JSON.parse((await storage.readArtifact(sourceId, "pdf_state.json")).content.toString("utf8")));
      const figures = reportFigures(state);
      if (!usableFigures(figures)) throw new Error("unusual size or pitch");
      const files: Array<[string, Buffer]> = [];
      for (const name of DEMO_REPORT_FILES) {
        const artifact = await storage.readArtifact(sourceId, name).catch(() => null);
        if (!artifact?.content?.length) continue;
        let content = Buffer.from(artifact.content);
        if (name === "pdf_state.json") content = Buffer.from(JSON.stringify(sanitizedPdfState(state, corpusId)));
        if (name === "app_metadata.json") content = Buffer.from(JSON.stringify(sanitizedAppMetadata(obj(JSON.parse(content.toString("utf8"))))));
        if (/\.(json|xml)$/.test(name)) assertNoPersonalData(name, content.toString("utf8"), names);
        files.push([name, content]);
      }
      for (const required of ["model_data.xml", "pdf_state.json"]) if (!files.some(([name]) => name === required)) throw new Error(`missing ${required}`);
      const input = sanitizedManifestInput(source);
      assertNoPersonalData("manifest", JSON.stringify(input), names);
      const key = nextKey();
      if (!existing) await storage.createProject({ ...input, id: corpusId, address: String(input.address), status: "development_copying", report_mode: "full", organization_ref: {}, owner_ref: {}, issuer: {}, resident: {} } as Obj & { address: string });
      for (const [name, content] of files) await storage.saveArtifact(corpusId, name, content);
      const manifest = await storage.readManifest(corpusId);
      // Checked before it is marked: an entry that fails stays out of the corpus.
      const next = {
        ...manifest, ...input, status: "completed", submission_status: "submitted", delivery_hold_status: "released",
        internal_only: true, hidden_from_queue: true, report_release_hold_enabled: false,
        [DEMO_CORPUS_MARK]: { key, version: CORPUS_VERSION, city: options.city, ...figures, gutters_lf: source.include_gutter_measurements === true ? figures.eaves_lf : null }
      };
      assertNoPersonalData("stored manifest", JSON.stringify(next), names);
      await storage.saveManifest(corpusId, next);
      if (options.render !== false) await queueDemoReportRender(corpusId);
      result.key = key; result.corpusId = corpusId;
      log(`${key} ${corpusId} ${figures.squares} sq ${figures.pitch}`);
    } catch (error) {
      result.skipped = error instanceof Error ? error.message : String(error);
      log(`skip ${sourceHash}: ${result.skipped}`);
    }
    results.push(result);
  }
  return results;
}
