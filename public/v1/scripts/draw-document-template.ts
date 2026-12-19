// Pictures of a document template's pages with a sample job, as a PDF is drawn, to look at while a library template is
// being written: npx tsx scripts/draw-document-template.ts <entry.json> <out folder> [theme id...]
// Widgets named fm.* come from the config library (WIDGET_DRAFTS=<folder of <name>-<version>.json> adds ones not in it yet).
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const [file, out, ...themes] = process.argv.slice(2);
if (!file || !out) throw new Error("Give the template entry and a folder for the pictures.");
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: await mkdtemp(path.join(os.tmpdir(), "draw-template-")), PLATFORM_HEARTBEAT_DISABLED: "1", FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
await import("../platform/publication/bootstrap.js"); // first: it settles the order modules load in
const orgId = String((await (await import("../platform/storage.js")).createOrganization({ name: "Brightline Roofing" })).id);
const { applyLibraryChange, libraryEntries } = await import("../config-library/library.js");
libraryEntries("document_widget");
if (process.env.WIDGET_DRAFTS) for (const name of await readdir(process.env.WIDGET_DRAFTS)) if (/-\d+\.json$/.test(name)) {
  const { documentWidgetDefinitionSchema } = await import("../documents/widgets/definition.js");
  applyLibraryChange({ kind: "document_widget", id: name.slice(0, -5), revision: 1, sha256: "draft", title: name, data: documentWidgetDefinitionSchema.parse(JSON.parse(await readFile(path.join(process.env.WIDGET_DRAFTS, name), "utf8"))) } as never);
}
const { documentPageImages } = await import("../documents/editing-assistant.js");
const { sampledWidgetData, sampleParams } = await import("../documents/widgets/samples.js");
await (await import("../platform/capabilities.js")).saveCapabilityValues(orgId, { "platform.expanded_access": true, "documents.esign": true });
await (await import("../documents/library-copies.js")).ensureThemeCopies(orgId);
// The sample photos are the portal's files; here they are read from this checkout.
const photos = async (value: unknown): Promise<unknown> => typeof value === "string" ? (/^\/portal\/samples\/.+\.jpg$/.test(value) ? `data:image/jpeg;base64,${(await readFile(path.join(import.meta.dirname, "../..", value))).toString("base64")}` : value)
  : Array.isArray(value) ? Promise.all(value.map(photos)) : value && typeof value === "object" ? Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await photos(item)] as const))) : value;
const entry = JSON.parse(await readFile(file, "utf8")), definition = (entry.data || entry).definition;
for (const theme of themes.length ? themes : ["thm_margin"]) {
  const rendered = await documentPageImages(orgId, { document_type: "proposal", status: "draft", title: "Sample", theme_ref: { theme_id: theme }, params: await photos(sampleParams(definition)) } as never, [1, 2, 3, 4], { ...definition, theme_ref: { theme_id: theme } }, (data, resolved) => sampledWidgetData(orgId, definition, resolved, data));
  if (rendered.error) console.error(rendered.error);
  for (const { page, image } of rendered.images as Array<{ page: number; image: unknown }>) {
    const data = /base64,([^"]+)/.exec(JSON.stringify(image))?.[1];
    if (data) await writeFile(path.join(out, `${theme}-${page}.png`), Buffer.from(data, "base64"));
  }
  console.log(theme, rendered.pageCount, "pages");
}
process.exit(0);
