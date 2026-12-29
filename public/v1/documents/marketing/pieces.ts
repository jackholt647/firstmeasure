/**
 * Marketing pieces (docs/architecture/marketing-suite.md): a design made for one subject (the company, a job, or one
 * or several people) and kept in the Marketing folder, where it is opened, edited and printed. The folder item holds
 * its own copy of the design; `piece` holds whom it is about, its photos and who confirmed they may be used.
 */
import { createHash } from "node:crypto";
import type { PlatformAuthContext } from "../../platform/auth.js";
import { badRequest, conflict, notFound } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { createDocumentFolderItem, ensureDefaultDocumentFolders, listDocumentFolderItems, listDocumentTemplates, MARKETING_FOLDER_ID, patchDocumentFolderItem, readDocumentFolderItem, readDocumentTemplate, readDocumentTemplateVersion } from "../storage.js";
import { photosIn } from "./images.js";
import { choosePhotos, mixedPair, projectPhotos, stockAsFinished, type ProjectPhoto } from "./photos.js";
import { photoWarnings, printMarketing, sizeLabel, type PrintFormat, type PrintWarning } from "./print.js";
import { list, marketingOf, MARKETING_TYPE, obj, photoSlots, printedText, privateWordsIn, publicArea, publicPerson, readPublicPerson, SAMPLE_PERSON, subjectParams, text, type MadeFrom, type PhotoRef, type Subject } from "./public-data.js";
import { marketingData, resolveMarketing } from "./resolve.js";
import { applyVariant, cleanValues, declarationOf, optionsOf, variantId, variantsOf, type Declaration } from "./declaration.js";

export const MAX_PEOPLE = 60;
/** `variant` is the look it was made in and `values` what was chosen for the design's asked options (declaration.ts). */
export type Piece = { product: string; template_id: string; template_version: number; made_from: MadeFrom; project_id: string; user_ids: string[]; photos: Record<string, PhotoRef>; consent: PhotoConsent[]; variant: string; values: Record<string, string> };
/** Who said these photos of someone's home may be used in public, and when. Kept; never edited. */
export type PhotoConsent = { media_ids: string[]; user_id: string; user_name: string; confirmed_at: string; by: "person" | "assistant"; words: string };
export type PhotoPermission = { confirmed: true; by?: "person" | "assistant"; words?: string };
/** What a person confirms, as it is shown to them and kept with their answer. */
export const PERMISSION_WORDS = "The homeowner said we may use these photos, and no house number, license plate or face can be seen.";

export const pieceOf = (item: JsonObject): Piece | null => {
  const piece = obj(item.piece);
  return text(piece.template_id) ? { product: text(piece.product), template_id: text(piece.template_id), template_version: Number(piece.template_version) || 0, made_from: (text(piece.made_from) || "company") as MadeFrom, project_id: text(piece.project_id),
    user_ids: list(piece.user_ids).map(text).filter(Boolean), photos: obj(piece.photos) as Record<string, PhotoRef>, consent: list(piece.consent) as PhotoConsent[],
    variant: text(piece.variant), values: Object.fromEntries(Object.entries(obj(piece.values)).filter(([, value]) => typeof value === "string")) as Record<string, string> } : null;
};

// ---- the suite ----------------------------------------------------------------------------------------------------

/** A design as published, or as it was at `pinned`: the version a piece was made from. */
export async function readDesign(orgId: string, templateId: string, pinned = 0): Promise<{ template: JsonObject; definition: JsonObject; version: number }> {
  const template = await readDocumentTemplate(orgId, templateId).catch(() => null);
  if (!template || text(template.document_type) !== MARKETING_TYPE) throw notFound("marketing_design_not_found", "This design is not in your marketing.");
  const version = pinned > 0 && pinned <= (Number(template.current_version) || 0) ? pinned : Number(template.current_version) || 0;
  const definition = version ? obj(obj(await readDocumentTemplateVersion(orgId, templateId, version)).definition) : {};
  if (!list(definition.pages).length) throw notFound("marketing_design_unpublished", "Publish this design before making something from it.");
  return { template, definition, version };
}

export type Design = { id: string; name: string; description: string; made_from: MadeFrom; product: string; size: string; pages: number; photos: Array<{ key: string; label: string }>; version: number } & Pick<Declaration, "options" | "variants">;
export const designRow = (template: JsonObject, definition: JsonObject, version = Number(template.current_version) || 0): Design => {
  const declared = declarationOf(definition);
  return { id: text(template.id), name: text(template.name), description: text(template.description), made_from: declared.made_from, product: declared.product, size: sizeLabel(definition),
    pages: list(definition.pages).length, photos: photoSlots(definition).map(({ key, label }) => ({ key, label })), version, options: declared.options, variants: declared.variants };
};
export async function listDesigns(orgId: string): Promise<Array<{ template: JsonObject; design: Design }>> {
  const rows = (await listDocumentTemplates(orgId, { document_type: MARKETING_TYPE })).filter((row) => text(row.status) !== "archived" && Number(row.current_version));
  const order = (row: JsonObject) => Number(obj(obj(row.metadata).marketing).order) || 999;
  const found = await Promise.all(rows.map(async (template) => { const read = await readDesign(orgId, text(template.id)).catch(() => null); return read ? { template, design: designRow(template, read.definition) } : null; }));
  return found.filter((row): row is NonNullable<typeof row> => !!row).sort((a, b) => order(a.template) - order(b.template) || a.design.name.localeCompare(b.design.name));
}

// ---- subjects -----------------------------------------------------------------------------------------------------

async function readProject(ctx: PlatformAuthContext, projectId: string) {
  return (await (await import("../../projects/access.js")).readProjectForAccess(ctx, projectId, "view_projects")).data;
}
/** The job a piece is about, for checks only. Read as the organization: the piece is already theirs to open. */
async function projectFor(orgId: string, projectId: string): Promise<JsonObject> {
  return projectId ? obj(obj(await (await import("../../platform/storage.js")).readDocument(orgId, "projects", projectId).catch(() => null)).data) : {};
}
/** One subject per person; one for everything else. People who are gone are left out. */
export async function subjectsOf(orgId: string, piece: Pick<Piece, "made_from" | "project_id" | "user_ids" | "photos"> & { values?: Record<string, string> }): Promise<Subject[]> {
  const area = piece.made_from === "project" ? publicArea(await projectFor(orgId, piece.project_id)) : "", photos = piece.photos, values = piece.values || {};
  if (piece.made_from !== "user") return [{ area, person: null, photos, values }];
  const people = (await Promise.all(piece.user_ids.map((id) => readPublicPerson(orgId, id)))).filter((person): person is JsonObject => !!person);
  return (people.length ? people : [SAMPLE_PERSON]).map((person) => ({ area, person, photos, values }));
}

/** A job as the person choosing it knows it; only its area is ever printed. */
const jobOf = (orgId: string, data: JsonObject) => {
  const photos = projectPhotos(orgId, data);
  return { id: text(data.id), name: text(data.name || data.title || data.project_name) || text(data.address), address: text(data.address || data.project_address), area: publicArea(data), photos: photos.length, thumb_url: photos.at(-1)?.thumb_url || "" };
};

/** Jobs to make a piece from, for the person choosing: those with photos first, then the newest. */
export async function findJobs(ctx: PlatformAuthContext, search: string, limit = 24) {
  const [{ queryDocuments }, { canViewProject }] = await Promise.all([import("../../platform/storage.js"), import("../../projects/access.js")]);
  const found = (await queryDocuments(ctx.orgId, "projects", { search, limit: 80 })).documents.map((row) => ({ ...obj(row.data), id: text(row.id) }) as JsonObject);
  const rows = found.filter((data) => !data.deleted_at && !data.trashed_at && !data.in_trash && canViewProject(ctx, data)).map((data) => jobOf(ctx.orgId, data));
  return [...rows.filter((row) => row.photos), ...rows.filter((row) => !row.photos)].slice(0, limit);
}
/** People a card can be made for, with what is missing from their profile. */
export async function findPeople(ctx: PlatformAuthContext, search: string, limit = 100) {
  const { pagedCollectionList } = await import("../../platform/api.js"), result = await pagedCollectionList(ctx, ctx.orgId, "users", { search, limit });
  return list(obj(result).documents).map(obj).filter((row) => obj(row.data).deleted !== true).map((row) => {
    const person = publicPerson(text(row.id), obj(row.data));
    return { id: text(person.id), name: text(person.name), title: text(person.title), phone: text(person.phone), email: text(person.email), photo: text(person.photo), missing: (["title", "phone", "email", "photo"] as const).filter((key) => !text(person[key])) };
  }).filter((person) => person.name);
}

/** What making a piece asks: whom it is about, its photos, its look (`variant`) and the design's other options (`values`). */
export type Asked = { project_id?: string; user_ids?: string[]; photos?: Record<string, PhotoRef>; variant?: string; values?: Record<string, string> };
const cleanPhotos = (definition: JsonObject, asked: Record<string, PhotoRef> | undefined, offered: (id: string) => boolean): Record<string, PhotoRef> => {
  const out: Record<string, PhotoRef> = {};
  for (const slot of photoSlots(definition)) {
    const photo = obj(asked?.[slot.key]), id = text(photo.media_id), focal = obj(photo.focal);
    if (id && !offered(id)) throw badRequest("marketing_photo_not_offered", "That photo cannot be used here.");
    if (id) out[slot.key] = { media_id: id, ...(Number.isFinite(Number(focal.x)) && Number.isFinite(Number(focal.y)) && text(focal.x) ? { focal: { x: Number(focal.x), y: Number(focal.y) } } : {}) };
  }
  return out;
};

/** Checks what a design is asked to be made from, and fills in the photos not chosen. */
async function prepare(ctx: PlatformAuthContext, definition: JsonObject, asked: Asked) {
  const { made_from } = marketingOf(definition), slots = photoSlots(definition);
  const user_ids = made_from === "user" ? [...new Set((asked.user_ids || []).map(text).filter(Boolean))] : [];
  if (user_ids.length > MAX_PEOPLE) throw badRequest("marketing_too_many_people", `Choose up to ${MAX_PEOPLE} people at a time.`);
  const project_id = made_from === "user" ? "" : text(asked.project_id), project = project_id ? await readProject(ctx, project_id) : null;
  const available: ProjectPhoto[] = project ? projectPhotos(ctx.orgId, project) : [];
  const own = new Set(available.map((photo) => photo.media_id));
  const offered = new Set<string>(); for (const photo of Object.values(asked.photos || {})) { const id = text(obj(photo).media_id); if (id && (own.has(id) || await isOwnUpload(ctx, id))) offered.add(id); }
  const photos = asked.photos ? cleanPhotos(definition, asked.photos, (id) => offered.has(id)) : made_from === "project" && project ? await choosePhotos(ctx, project_id, available, slots) : {};
  return { piece: { made_from, project_id, user_ids, photos, variant: variantId(definition, asked.variant), values: cleanValues(definition, asked.values) }, available, slots };
}
/** A picture this person may open that was added for marketing or another job, checked the way the Photos app does. */
async function isOwnUpload(ctx: PlatformAuthContext, mediaId: string) {
  const media = obj(await (await import("../../platform/storage.js")).readMediaMetadata(ctx.orgId, mediaId).catch(() => null)), owner = obj(media.owner);
  if (!text(media.id) || !/^image\//.test(text(media.content_type)) || /satellite|street_?view/i.test([mediaId, obj(media.metadata).source].join(" "))) return false;
  if (["document_folder_item", "document_template", "document"].includes(text(owner.type))) return true;
  return await (await import("../../channels/feed.js")).resolveFeedSource(ctx, { kind: "media", id: mediaId, project_id: text(obj(media.metadata).project_id) || (owner.type === "project" ? text(owner.id) : "") }).then(() => true, () => false);
}

// ---- permission for photos ----------------------------------------------------------------------------------------

/** Every real photo a piece prints: its chosen ones and any put in by hand. Not the library's, the logo or a portrait. */
export async function realPhotos(orgId: string, definition: JsonObject, piece: Pick<Piece, "made_from" | "project_id" | "user_ids" | "photos">): Promise<string[]> {
  const subjects = await subjectsOf(orgId, piece), resolved = await resolveMarketing(orgId, definition, { subject: subjects[0]! });
  const portraits = new Set(subjects.map((subject) => text(subject.person?.photo)));
  const logo = text(obj(resolved.scope.org).logo_url), known = (media: JsonObject) => {
    const url = text(media.url), id = /\/media\/([^/?]+)\/file/.exec(url)?.[1];
    // A picture put in by its address or its bytes has no id of its own, and is asked about all the same.
    return id ? decodeURIComponent(id) : url ? `url_${createHash("sha256").update(url).digest("hex").slice(0, 24)}` : "";
  };
  return [...new Set(photosIn(resolved.resolved_definition).filter((photo) => !photo.stock && !(logo && text(photo.media.url) === logo)).map((photo) => photo.media_id || known(photo.media)).filter((id) => id && !portraits.has(id)))];
}
export const unconfirmed = (photos: string[], consent: PhotoConsent[]) => { const said = new Set(consent.flatMap((entry) => entry.media_ids)); return photos.filter((id) => !said.has(id)); };
export const permissionNeeded = (mediaIds: string[]) => conflict("photo_permission_needed", "Before using photos of someone's home, confirm the homeowner agreed and that no house number, license plate or face can be seen.", { media_ids: mediaIds, confirm: PERMISSION_WORDS });
const confirmation = (ctx: PlatformAuthContext, media_ids: string[], permission: PhotoPermission): PhotoConsent => ({
  media_ids, user_id: ctx.userId, user_name: text(obj(ctx.user).name || obj(ctx.user).display_name || obj(ctx.user).email), confirmed_at: new Date().toISOString(), by: permission.by || "person", words: (permission.words || PERMISSION_WORDS).slice(0, 500)
});
async function withPermission(ctx: PlatformAuthContext, definition: JsonObject, piece: Piece, permission?: PhotoPermission): Promise<Piece> {
  const open = unconfirmed(await realPhotos(ctx.orgId, definition, piece), piece.consent);
  if (!open.length) return piece;
  if (permission?.confirmed !== true) throw permissionNeeded(open);
  return { ...piece, consent: [...piece.consent, confirmation(ctx, open, permission)] };
}

// ---- making and changing ------------------------------------------------------------------------------------------

/**
 * What a design looks like for a subject before anything is saved, for the setup window and the assistant. `tiles`:
 * each look, and each choice of an option asked with choices, drawn the same way, for the window's small pictures.
 * Nothing is written.
 */
export async function previewDesign(ctx: PlatformAuthContext, templateId: string, asked: Asked, { tiles = false, definition: given, version = 0 }: { tiles?: boolean; definition?: JsonObject; version?: number } = {}) {
  const read = given ? { definition: given, template: { id: templateId, name: "" } as JsonObject } : await readDesign(ctx.orgId, templateId, version), { template } = read;
  const prepared = await prepare(ctx, read.definition, asked), subjects = await subjectsOf(ctx.orgId, prepared.piece), subject = subjects[0]!;
  const definition = applyVariant(read.definition, prepared.piece.variant);
  const resolved = await resolveMarketing(ctx.orgId, definition, { subject });
  const drawn = tiles ? await drawTiles(ctx.orgId, read.definition, prepared.piece, subject) : undefined;
  return { design: designRow(template, read.definition), ...prepared, subjects, resolved, definition, ...(drawn ? { tiles: drawn } : {}) };
}
/** The first page of each look and of each choice, the rest as chosen. */
async function drawTiles(orgId: string, design: JsonObject, piece: Pick<Piece, "variant" | "values">, subject: Subject) {
  const firstPage = async (variant: string, values: Record<string, string>) => {
    const resolved = await resolveMarketing(orgId, applyVariant(design, variant), { subject: { ...subject, values } });
    return { document: { ...resolved.resolved_definition, pages: list(resolved.resolved_definition.pages).slice(0, 1) }, theme: resolved.theme, themeContext: { overrides: resolved.theme_vars }, widgetData: resolved.widget_data };
  };
  const out: Array<{ option: string; value: string; label: string; drawn: JsonObject }> = [], variants = variantsOf(design);
  if (variants.length > 1) for (const entry of variants) out.push({ option: "variant", value: entry.id, label: entry.name, drawn: await firstPage(entry.id, piece.values) });
  for (const option of optionsOf(design)) if (option.kind === "choice") for (const choice of option.choices) out.push({ option: option.key, value: choice.value, label: choice.label, drawn: await firstPage(piece.variant, { ...piece.values, [option.key]: choice.value }) });
  return out;
}

export async function createPiece(ctx: PlatformAuthContext, templateId: string, asked: Asked & { name?: string }, permission?: PhotoPermission) {
  const { template, definition, version } = await readDesign(ctx.orgId, templateId), prepared = await prepare(ctx, definition, asked);
  if (prepared.piece.made_from === "user" && !prepared.piece.user_ids.length) throw badRequest("marketing_person_needed", "Choose whose card this is.");
  if (prepared.piece.made_from === "project" && !prepared.piece.project_id) throw badRequest("marketing_project_needed", "Choose the project this is about.");
  const copy = applyVariant(definition, prepared.piece.variant);
  const piece = await withPermission(ctx, copy, { product: marketingOf(definition).product, template_id: templateId, template_version: version, consent: [], ...prepared.piece }, permission);
  const subjects = await subjectsOf(ctx.orgId, piece);
  await ensureDefaultDocumentFolders(ctx.orgId);
  const about = piece.made_from === "user" ? (subjects.length > 1 ? `${subjects.length} people` : text(subjects[0]!.person?.name)) : subjects[0]!.area;
  const item = await createDocumentFolderItem(ctx.orgId, MARKETING_FOLDER_ID, { item_type: "document", name: text(asked.name) || [text(template.name), about].filter(Boolean).join(", "), definition: copy, piece: piece as unknown as JsonObject }, ctx, { piece: true });
  await draw(ctx.orgId, text(item.id));
  return item;
}
const draw = async (orgId: string, id: string, wait = 0) => (await import("../thumbnails.js")).scheduleThumbnail(orgId, "item", id, wait);

export async function readPiece(orgId: string, itemId: string): Promise<{ item: JsonObject; piece: Piece; definition: JsonObject }> {
  const item = await readDocumentFolderItem(orgId, itemId), piece = pieceOf(item);
  if (!piece || text(item.status) === "archived") throw notFound("marketing_piece_not_found", "This piece is not in your marketing.");
  return { item, piece, definition: obj(item.definition) };
}

/** The version of its design a piece was made from: its looks and options are that version's, whatever was published since. */
async function pinnedDesign(orgId: string, piece: Piece): Promise<JsonObject> {
  const pinned = obj(obj(await readDocumentTemplateVersion(orgId, piece.template_id, piece.template_version).catch(() => null)).definition);
  return list(pinned.pages).length ? pinned : {};
}

/**
 * Changes whom it is about, its photos, its look, its options or its name. Photos not confirmed before must be
 * confirmed with it. A new look is drawn again from the design's version the piece was made from; when the piece was
 * edited since, that replaces the edits, so it is refused unless `replace_edits` says the person knows.
 */
export async function changePiece(ctx: PlatformAuthContext, itemId: string, change: Asked & { name?: string; expected_revision?: number; replace_edits?: boolean }, permission?: PhotoPermission) {
  const { item, piece, definition } = await readPiece(ctx.orgId, itemId);
  const design = change.variant !== undefined || change.values !== undefined ? await pinnedDesign(ctx.orgId, piece) : {};
  const relook = change.variant !== undefined && list(design.pages).length > 0 && variantId(design, change.variant) !== (piece.variant || variantsOf(design)[0]!.id);
  if (change.variant !== undefined && !list(design.pages).length) throw badRequest("marketing_design_gone", "The design this was made from is gone, so its look cannot be changed.");
  if (relook && !change.replace_edits && JSON.stringify(applyVariant(design, piece.variant)) !== JSON.stringify(definition)) throw conflict("marketing_piece_edited", "This piece was changed in the editor. A new look starts it again from the design, and those changes are replaced.");
  const next: JsonObject = relook ? applyVariant(design, change.variant) : definition;
  const asked = change.project_id !== undefined || change.user_ids !== undefined || change.photos !== undefined;
  // A new job brings its own photos unless they are named too.
  const photos = change.photos ?? (change.project_id !== undefined && change.project_id !== piece.project_id ? undefined : piece.photos);
  const prepared = asked ? (await prepare(ctx, next, { project_id: change.project_id ?? piece.project_id, user_ids: change.user_ids ?? piece.user_ids, photos })).piece : piece;
  if (prepared.made_from === "user" && !prepared.user_ids.length) throw badRequest("marketing_person_needed", "Choose whose card this is.");
  const values = change.values !== undefined ? { ...piece.values, ...cleanValues(list(design.pages).length ? design : definition, change.values) } : piece.values;
  const looked = { ...piece, ...prepared, values, variant: relook ? variantId(design, change.variant) : piece.variant };
  const saved = asked || permission || relook ? await withPermission(ctx, next, looked, permission) : looked;
  const result = await patchDocumentFolderItem(ctx.orgId, itemId, { ...(change.name ? { name: change.name } : {}), ...(relook ? { definition: next } : {}), piece: saved as unknown as JsonObject,
    expected_revision: change.expected_revision || Number(item.revision) || undefined }, ctx, { piece: true });
  await draw(ctx.orgId, itemId, 500);
  return result;
}

/** What the editor fills the piece in with, and what the person may choose. */
export async function pieceDetail(ctx: PlatformAuthContext, itemId: string) {
  const { item, piece, definition } = await readPiece(ctx.orgId, itemId), subjects = await subjectsOf(ctx.orgId, piece);
  const data = await marketingData(ctx.orgId, definition, subjects[0]!, "interactive"), project = piece.project_id ? await readProject(ctx, piece.project_id).catch(() => null) : null;
  const open = unconfirmed(await realPhotos(ctx.orgId, definition, piece), piece.consent), { marketingTheme } = await import("../service.js");
  const [{ theme, theme_vars }, design] = await Promise.all([marketingTheme(ctx.orgId, data.branding), pinnedDesign(ctx.orgId, piece)]);
  // What can still be chosen: the options and looks of the version it was made from.
  const declared = list(design.pages).length ? declarationOf(design) : { ...declarationOf(definition), variants: [] };
  // Words typed over on the page are no longer filled in from here: a box that would change nothing is not offered.
  const asked = JSON.stringify([definition.pages, definition.page_master]), filled = (key: string) => new RegExp(`\\bparams\\.${key.replace(/\W/g, "\\$&")}\\b`).test(asked);
  declared.options = declared.options.filter((option) => option.kind !== "words" || filled(option.key));
  return { item, piece: { ...piece, variant: piece.variant || declared.variants[0]?.id || "" }, size: sizeLabel(definition), declaration: declared, edited: !!declared.variants.length && JSON.stringify(applyVariant(design, piece.variant)) !== JSON.stringify(definition), data: { org: data.org, params: data.params }, theme, theme_vars, photos: photoFields(ctx.orgId, definition, subjects[0]!), available: project ? projectPhotos(ctx.orgId, project) : [], job: project ? jobOf(ctx.orgId, { ...project, id: piece.project_id! }) : null, people: subjects.length, permission_needed: open, confirm: PERMISSION_WORDS };
}
export const photoFields = (orgId: string, definition: JsonObject, subject: Subject) => { const values = subjectParams(orgId, definition, subject); return photoSlots(definition).map(({ key, label, role }) => ({ key, label, role, photo: obj(values[key]) })); };

/** What to know before it is printed, and what stands in the way. */
export async function checkPiece(orgId: string, itemId: string): Promise<{ warnings: PrintWarning[]; permission_needed: string[]; private_words: string[]; size: string; pages: number; people: number }> {
  const { item, piece, definition } = await readPiece(orgId, itemId), subjects = await subjectsOf(orgId, piece), project = await projectFor(orgId, piece.project_id);
  const first = await resolveMarketing(orgId, definition, { subject: subjects[0]!, target: "static", dpi: 300 });
  const org = obj(first.scope.org), allowed = [org.name, org.phone, org.email, org.address, ...subjects.flatMap((subject) => Object.values(subject.person || {}))];
  const pair: PrintWarning[] = mixedPair(photoSlots(definition), piece.photos) ? [{ kind: "photo_pair", text: "The before and after photos are of two different homes." }]
    : stockAsFinished(photoSlots(definition), piece.photos) ? [{ kind: "stock_as_finished", text: "This shows a stock photo as a roof you finished. Choose photos of the job before you print it." }] : [];
  // A card says how to reach its person; everything else says how to reach the company.
  const reachable = piece.made_from === "user" ? subjects.every((subject) => text(obj(subject.person).phone) || text(obj(subject.person).email)) : !!(text(org.phone) || text(org.website) || text(org.email));
  const contact: PrintWarning[] = reachable ? [] : [{ kind: "no_contact", text: piece.made_from === "user" ? "Someone here has no phone number or email in their profile." : "The company has no phone number, website or email saved, so nobody could reach you from this." }];
  return { warnings: [...contact, ...pair, ...photoWarnings(definition, first.photos)], permission_needed: unconfirmed(await realPhotos(orgId, definition, piece), piece.consent), private_words: privateWordsIn(`${printedText(first.resolved_definition)}\n${text(item.name)}`, project, allowed),
    size: sizeLabel(definition), pages: list(first.resolved_definition.pages).length * subjects.length, people: subjects.length };
}

/** The file to print. Refused while a photo is not confirmed or something of the customer's is written on it. */
export async function printPiece(orgId: string, itemId: string, format: PrintFormat) {
  const { item, piece, definition } = await readPiece(orgId, itemId), check = await checkPiece(orgId, itemId);
  if (check.permission_needed.length) throw permissionNeeded(check.permission_needed);
  if (check.private_words.length) throw conflict("marketing_private_words", `This is public, and it has something of the customer's on it: ${check.private_words.join(", ")}. Take it out first.`, { words: check.private_words });
  return { ...await printMarketing(orgId, definition, await subjectsOf(orgId, piece), { format, title: text(item.name) }), warnings: check.warnings };
}

export async function listPieces(orgId: string): Promise<JsonObject[]> {
  return (await listDocumentFolderItems(orgId, MARKETING_FOLDER_ID)).map((item) => obj(item)).filter((item) => pieceOf(item));
}
