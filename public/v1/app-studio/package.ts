import { createHash } from "node:crypto";
import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import { createApp, readApp } from "./apps.js";
import { LIMITS, MANIFEST_PATH, appDetailsSchema, fileChangeSchema, parseManifest } from "./contracts.js";
import { readFiles } from "./repository.js";

/**
 * An app as a package: its details and every file of one commit, with nothing of the organization it came from
 * (docs/architecture/app-studio.md, "Packages"). No grants, stored data, keys, conversations or history travel with
 * it. Importing makes a new, unpublished app in the importing organization: its own people then build, review and
 * publish it under their own permissions, exactly like an app they wrote. This is the unit a marketplace would list.
 */
export const PACKAGE_FORMAT = "firstmate-app@1";

export const packageSchema = z.object({
  format: z.literal(PACKAGE_FORMAT),
  app: appDetailsSchema,
  kit: z.string().regex(/^[1-9][0-9]{0,2}$/),
  files: z.array(z.object({ path: z.string(), encoding: z.enum(["utf8", "base64"]), content: z.string() }).strict()).min(1).max(LIMITS.files),
  /** A fingerprint of the files, so two packages can be told apart and an import can say what it came from. */
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  exported_at: z.string().max(40).optional(),
  listing: z.object({ summary: z.string().max(600).optional(), publisher: z.string().max(120).optional(), version: z.string().max(40).optional() }).strict().optional()
}).strict();
export type AppPackage = z.infer<typeof packageSchema>;

const digestOf = (files: { path: string; encoding: string; content: string }[]) =>
  createHash("sha256").update(JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path)).map((file) => [file.path, file.encoding, file.content]))).digest("hex");

export async function exportPackage(organizationId: string, appId: string, commitId?: string): Promise<AppPackage> {
  const app = await readApp(organizationId, appId);
  const files = (await readFiles(organizationId, appId, commitId || app.head_commit_id)).map((file) => ({ path: file.path, encoding: file.encoding, content: file.content }));
  const manifest = parseManifest(files.find((file) => file.path === MANIFEST_PATH)?.content || "").manifest;
  if (!manifest) throw badRequest("app_package_invalid", "This app's app.json is not valid, so it cannot be packaged.");
  return { format: PACKAGE_FORMAT, app: { title: app.title, description: app.description, icon: app.icon, color: app.color }, kit: manifest.kit, files, digest: digestOf(files), exported_at: new Date().toISOString() };
}

export async function importPackage(auth: PlatformAuthContext, input: unknown) {
  const parsed = packageSchema.parse(input);
  if (digestOf(parsed.files) !== parsed.digest) throw badRequest("app_package_changed", "This package's files do not match its fingerprint.");
  const files = z.array(fileChangeSchema).parse(parsed.files);
  if (!parsed.files.some((file) => file.path === MANIFEST_PATH)) throw badRequest("app_package_invalid", "This package has no app.json.");
  return createApp(auth, { details: parsed.app, surfaces: [], files, origin: { package: { format: parsed.format, digest: parsed.digest, ...(parsed.listing || {}) } } });
}
