import type { PlatformAuthContext } from "../platform/auth.js";
import { notFound } from "../platform/errors.js";
import { queryDocuments, readDocument, type JsonObject } from "../platform/storage.js";
import { listFinancing } from "../financing/records.js";
import { financingOffers } from "../financing/service.js";
import { devConsoleAccess } from "./console.js";

const text = (value: unknown) => String(value ?? "").trim();
const PROJECTS = 40;

/**
 * What the dev console's Financing section draws (docs/architecture/dev-console.md): the offers a homeowner could have
 * opened, some projects to try it on, and how far the chosen project's loans got. The steps themselves go to
 * `POST /v1/financing/simulate`, which records them as a lender's notice would. Reads only.
 */
export async function devFinancing(ctx: PlatformAuthContext, projectId: string) {
  const { sections } = await devConsoleAccess(ctx);
  if (!sections.financing) throw notFound("financing_off", "Financing is off for this organization.");
  const { documents } = await queryDocuments(ctx.orgId, "projects", { limit: PROJECTS });
  const named = (id: string, data: JsonObject) => ({ id, title: text(data.title || data.project_title || data.project_name || data.address || data.customer_name) || "Untitled project" });
  const projects = documents.map((item) => named(item.id, item.data as JsonObject));
  if (projectId && !projects.some((project) => project.id === projectId)) {
    const found = await readDocument(ctx.orgId, "projects", projectId).catch(() => null);
    if (found) projects.unshift(named(projectId, found.data as JsonObject));
  }
  const records = projectId ? (await listFinancing(ctx.orgId, projectId)).map(({ id, offer_id, product, state }) => ({ id, offer_id, product, state })) : [];
  return { ok: true, offers: financingOffers().map(({ id, provider, product }) => ({ id, provider, product })), projects, records };
}
