/**
 * Marketing in the shared assistant (docs/architecture/marketing-suite.md, "The assistant"): what can be made, making a
 * piece for the company, a job or people, choosing its photos, changing it, its file to print, and a new kind of piece.
 * A design itself is a document template, so the document_template_* tools change it. Photos of a real home need the
 * person's own word in this conversation, checked here against what they wrote; the model cannot give it for them.
 */
import type { AgentRun, AgentTool } from "../../agents/types.js";
import { asArray, asObject, cleanText, errorMessage, toolError, type JsonObject } from "../../agents/util.js";
import { can, type PlatformAuthContext } from "../../platform/auth.js";
import { forbidden } from "../../platform/errors.js";
import { DOCUMENT_CAPABILITIES } from "../capability_policy.js";
import { applyLayoutChanges, drawDocumentPages, find, LAYOUT_OPS, layoutChanges, outline, paragraphBlocks, photoPicture, replaceInBlocks, stylesInUse } from "../editing-assistant.js";
import { FMDocModel } from "../schemas.js";
import { readTemplateForEditing, saveTemplateDraft, templateRow } from "../template-drafts.js";
import { createDocumentTemplate, listDocumentThemes, MARKETING_FOLDER_ID, patchDocumentFolderItem } from "../storage.js";
import { changePiece, checkPiece, createPiece, findJobs, findPeople, listDesigns, listPieces, MAX_PEOPLE, PERMISSION_WORDS, pieceDetail, pieceOf, previewDesign, printPiece, readDesign, readPiece, subjectsOf, type Asked, type PhotoPermission } from "./pieces.js";
import { PRINT_FORMATS, type PrintFormat } from "./print.js";
import { MADE_FROM, marketingOf, photoSlots, sampleSubject, type PhotoRef } from "./public-data.js";
import { refit } from "./refit.js";
import { marketingPagesInput } from "./resolve.js";

const PERMISSION = "manage_company_settings";
const MADE_FOR: Record<string, string> = { company: "nothing: it is about the company", project: "a project (its photos and the city)", user: "one or more people on the team (name, job title, phone, email, photo)" };
function auth(run: AgentRun): PlatformAuthContext {
  if (!run.ctx) throw forbidden("marketing_user", "A signed-in user is required to work with marketing.");
  return run.ctx;
}

// ---- permission for photos ------------------------------------------------------------------------------------------

const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|confirmed?|they did|they agreed|they said|go ahead|i do|we do|i have|we have|correct|approved?|all good|good to go)\b/i;
const NO = /\b(no|nope|not|didn't|don't|haven't|hasn't|wait|hold on|stop|later|unsure|never)\b/i;
/** The question itself, put by the assistant or answered unasked. */
const ABOUT_HOME = /\b(home ?owner|owner|customer|permission|agreed|okayed)\b/i;
const squash = (value: string) => value.toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
/** "No numbers can be seen" is a yes to this question, not a no. */
const refuses = (said: string) => NO.test(said.replace(/\bno (?:house |license )?(?:numbers?|plates?|faces?|people)\b/g, " "));
/** Their own statement that the owner agreed, with nothing asked first. */
const STATES = /\b(homeowner|home owner|owner|customer|they|she|he)\b.*\b(agreed|okayed|approved|permission|said yes|said (?:it's|its|that's) (?:ok|okay|fine)|is (?:ok|okay|fine) with)\b|\bhave (?:the )?(?:homeowner's |owner's |customer's |their |her |his )?permission\b/i;

/** Whether the person's latest message says the photos may be used: quoted word for word, and a yes to that question. */
export function photoWordProblem(message: string, asked: string, quote: string): string | null {
  const said = squash(message), quoted = squash(quote);
  if (!said || !quoted || !said.includes(quoted)) return "photo_permission must quote the person's latest message word for word.";
  if (refuses(said)) return "The person's latest message does not say yes.";
  if (STATES.test(said) && !/\?\s*$/.test(message.trim())) return null;
  if (YES.test(said) && ABOUT_HOME.test(asked)) return null;
  return "The person has not said the homeowner agreed.";
}
async function permissionFrom(run: AgentRun, args: JsonObject): Promise<PhotoPermission | undefined> {
  const quote = cleanText(args.photo_permission);
  if (!quote) return undefined;
  const { listAgentMessages } = await import("../../agents/storage.js");
  const thread = cleanText(run.scratch.threadId), before = thread ? await listAgentMessages(run.agentId, run.orgId, thread, { limit: 6 }).catch(() => []) : [];
  const asked = [...before].reverse().map((entry) => asObject(entry)).find((entry) => cleanText(entry.role) === "assistant");
  const problem = photoWordProblem(cleanText(run.scratch.userMessage), cleanText(asked?.content), quote);
  if (problem) throw new Error(`${problem} Ask them: "${PERMISSION_WORDS} Is that right?" Then do it on their yes.`);
  return { confirmed: true, by: "assistant", words: `${PERMISSION_WORDS} "${quote}"` };
}
const errorCode = (error: unknown) => cleanText(asObject(error).code || asObject(asObject(error).body).error);

/** A photo needs the person's word: nothing was saved; the model sees the photos and asks. */
async function askFirst(run: AgentRun, error: unknown) {
  const ids = asArray(asObject(asObject(error).details).media_ids).map(cleanText).filter(Boolean).slice(0, 4);
  const pictures = (await Promise.all(ids.map((id) => photoPicture(run.orgId, id)))).filter(Boolean);
  return { saved: false, needs_permission: true, photos: ids, ask_the_person: `${PERMISSION_WORDS} Is that right?`,
    next: "Look at these photos yourself: if you can read a house number or plate, or see a face, say so and choose another. Then ask the person, in one sentence, and stop. On their yes, call this again with photo_permission quoting their words. Or pass library_photos true to use our own photos instead.",
    ...(pictures.length ? { model_images: pictures } : {}) };
}

// ---- helpers ------------------------------------------------------------------------------------------------------------

const says = (value: unknown) => squash(cleanText(value));
async function designArg(run: AgentRun, wanted: string) {
  const rows = (await listDesigns(run.orgId)).map((row) => row.design), want = says(wanted);
  const exact = rows.filter((row) => row.id === wanted || says(row.name) === want);
  const found = exact.length ? exact : rows.filter((row) => want && want.split(" ").every((word) => says(`${row.name} ${row.product}`).includes(word)));
  if (found.length === 1) return found[0]!;
  if (!rows.length) throw new Error("Marketing is not on for this company.");
  throw new Error(found.length ? `More than one design fits: ${found.map((row) => `${row.name} (${row.id})`).join(", ")}. Choose the one that suits what they asked, by id.` : `There is no design "${wanted}". Call marketing_list.`);
}
async function pieceArg(run: AgentRun, wanted: string) {
  const rows = await listPieces(run.orgId), want = says(wanted);
  const exact = rows.filter((row) => cleanText(row.id) === wanted || says(row.name) === want), found = exact.length ? exact : rows.filter((row) => want && says(row.name).includes(want));
  if (found.length === 1) return cleanText(found[0]!.id);
  throw new Error(found.length ? `More than one piece fits: ${found.slice(0, 8).map((row) => `${cleanText(row.name)} (${cleanText(row.id)})`).join(", ")}. Pass its id.` : `There is no piece "${wanted}". Call marketing_list.`);
}
/** People by id or name. */
async function peopleArg(run: AgentRun, wanted: unknown[]) {
  const names = wanted.map(cleanText).filter(Boolean);
  if (!names.length) return undefined;
  const everyone = await findPeople(auth(run), "", 500), ids: string[] = [];
  for (const name of names.slice(0, MAX_PEOPLE)) {
    if (/^(everyone|all|the whole team)$/i.test(name)) { ids.push(...everyone.map((person) => person.id)); continue; }
    const found = everyone.filter((person) => person.id === name || says(person.name) === says(name)), near = found.length ? found : everyone.filter((person) => says(person.name).includes(says(name)));
    if (near.length !== 1) throw new Error(near.length ? `More than one person matches "${name}": ${near.slice(0, 6).map((person) => person.name).join(", ")}.` : `There is nobody called "${name}" on the team.`);
    ids.push(near[0]!.id);
  }
  return [...new Set(ids)].slice(0, MAX_PEOPLE);
}
async function styleArg(run: AgentRun, wanted: unknown) {
  const name = cleanText(wanted);
  if (!name) return undefined;
  const themes = (await listDocumentThemes(run.orgId)).filter((theme) => cleanText(theme.status) !== "archived"), found = themes.find((theme) => cleanText(theme.id) === name || says(theme.name) === says(name));
  if (!found) throw new Error(`There is no style "${name}". Styles: ${themes.map((theme) => cleanText(theme.name)).join(", ")}.`);
  return cleanText(found.id);
}
const photosArg = (args: JsonObject): Record<string, PhotoRef> | undefined => args.library_photos === true ? {} : args.photos
  ? Object.fromEntries(Object.entries(asObject(args.photos)).filter(([, id]) => cleanText(id)).map(([key, id]) => [key, /^(ours|stock|library)$/i.test(cleanText(id)) ? {} : { media_id: cleanText(id) }])) : undefined;
async function askedFrom(run: AgentRun, args: JsonObject): Promise<Asked> {
  const people = await peopleArg(run, asArray(args.people)), style = await styleArg(run, args.style), photos = photosArg(args);
  return { ...(cleanText(args.project_id) ? { project_id: cleanText(args.project_id) } : {}), ...(people ? { user_ids: people } : {}), ...(photos ? { photos } : {}), ...(style ? { theme_id: style } : {}), ...(cleanText(args.name) ? { name: cleanText(args.name).slice(0, 200) } : {}) };
}
const openAt = (id: string) => `/portal/?tab=documents_studio&studioSection=folder&studioFolder=${MARKETING_FOLDER_ID}&studioDocument=${encodeURIComponent(id)}`;
const pdfAt = (orgId: string, id: string, format: string) => `/v1/documents/organizations/${encodeURIComponent(orgId)}/marketing/pieces/${encodeURIComponent(id)}/pdf?format=${format}`;

async function showPiece(run: AgentRun, id: string, pages: number[] = []) {
  const { item, piece, definition } = await readPiece(run.orgId, id), subjects = await subjectsOf(run.orgId, piece);
  const { input, paper } = await marketingPagesInput(run.orgId, definition, { subject: subjects[0]! });
  const [drawn, check] = await Promise.all([
    drawDocumentPages(input, paper as Parameters<typeof drawDocumentPages>[1], cleanText(item.name), { pages: pages.length ? pages : [1, 2] }),
    checkPiece(run.orgId, id)
  ]);
  return { piece_id: id, name: cleanText(item.name), product: marketingOf(definition).product, size: check.size, pages: check.pages, people: check.people, open: openAt(id), ...(check.warnings.length ? { warnings: check.warnings.map((warning) => warning.text) } : {}),
    ...(piece.photos && photoSlots(definition).length ? { photos: Object.fromEntries(photoSlots(definition).map((slot) => [slot.key, piece.photos[slot.key]?.media_id || "ours"])) } : {}),
    ...(drawn.layoutProblems?.length ? { to_fix: drawn.layoutProblems } : {}), model_images: drawn.images.map((entry) => entry.image) };
}

const fieldsIn = (text: string) => [...new Set([...text.matchAll(/\{\{\s*([a-z_]+(?:\.[a-z_]+)+)/gi)].map((match) => match[1]!))];
/** A line shown only when its value is there goes by the value it now has: a phone line given a person's number no longer waits for the company's. */
function followFields(node: JsonObject, was: string[], now: string[], text: string) {
  const bind = asObject(node.bind), rule = cleanText(bind.if);
  if (!rule || rule.startsWith("!") || was.join() === now.join()) return;
  const { if: _if, ...rest } = bind, only = !text.replace(/\{\{[^}]*\}\}/g, "").trim();
  node.bind = now.length ? { ...rest, if: now.map((path) => `not_empty(${path})`).join(only ? " || " : " && ") } : Object.keys(rest).length ? rest : null;
}
/** Words changed in place. A whole new text keeps the look each of its lines had, so a heading over a smaller line stays one. */
function editText(definition: JsonObject, edits: JsonObject[]): string | null {
  for (const edit of edits) {
    const id = cleanText(edit.node_id), node = find(definition, id)?.node;
    if (!node || cleanText(node.type) !== "text") return `${id} is not text here. Nothing was saved.`;
    const props = asObject(node.props), current = asArray(props.blocks).map(asObject);
    if (cleanText(edit.find)) {
      const replaced = replaceInBlocks(current, String(edit.find), String(edit.replace ?? ""));
      if (!replaced.count) return `"${cleanText(edit.find)}" is not in ${id} as written: use text. Nothing was saved.`;
      node.props = { ...props, blocks: replaced.blocks };
    } else {
      const written = current.flatMap((block) => asArray(block.runs).map((entry) => String(asObject(entry).text ?? ""))).join("\n"), text = String(edit.text ?? "");
      followFields(node, fieldsIn(written), fieldsIn(text), text);
      node.props = { ...props, blocks: paragraphBlocks(text, node).map((block, index) => {
        const like = current[Math.min(index, current.length - 1)], { text: _text, bind: _bind, ...look } = asObject(asArray(like?.runs)[0]), align = cleanText(like?.align);
        return { ...block, ...(align ? { align } : {}), runs: block.runs.map((entry) => ({ ...look, ...entry })) };
      }) };
    }
  }
  return null;
}
/** A design as it is being edited, drawn with the company in it and somebody made up. */
async function drawDesign(run: AgentRun, definition: JsonObject, name: string) {
  const { input, paper } = await marketingPagesInput(run.orgId, definition, { subject: sampleSubject(definition) });
  const drawn = await drawDocumentPages(input, paper as Parameters<typeof drawDocumentPages>[1], name, { pages: [1, 2] });
  return { ...(drawn.layoutProblems?.length ? { to_fix: drawn.layoutProblems } : {}), model_images: drawn.images.map((entry) => entry.image) };
}

function tool(name: string, description: string, properties: JsonObject, required: string[], write: boolean, execute: AgentTool["execute"]): AgentTool {
  return {
    name, description, parameters: { type: "object", properties, required, additionalProperties: false }, permission: PERMISSION,
    ...(write ? { gate: (run: AgentRun) => run.settings.allow_actions === false || run.scratch.actionsAllowed === false ? "Assistant actions are disabled." : true as const } : { publication: { effect: "read" as const } }),
    async execute(run, args, key) {
      try {
        if (run.ctx && !(await can(run.ctx, DOCUMENT_CAPABILITIES.studio).catch(() => false))) return toolError("Marketing is not available to this user.");
        return await execute(run, args, key);
      } catch (error) {
        if (errorCode(error) === "photo_permission_needed") return await askFirst(run, error);
        return toolError(errorMessage(error));
      }
    }
  };
}

const choices: JsonObject = {
  project_id: { type: "string", description: "The job it is made from (marketing_jobs). Only its photos and its neighborhood or city are used." },
  people: { type: "array", items: { type: "string" }, description: "Whose card: names or user ids, or [\"everyone\"]. One file holds them all." },
  photos: { type: "object", additionalProperties: { type: "string" }, description: "Which photo goes where: the design's photo key to a media id of the job (marketing_jobs with project_id), or \"ours\" for one of our stock photos in that place. Leave out and the best ones are chosen." },
  library_photos: { type: "boolean", description: "Use our own stock photos of homes and roofs in every place instead of the job's. Needs no permission. For one place only, use photos." },
  style: { type: "string", description: "The document style (theme) to draw it in: its name or id." },
  photo_permission: { type: "string", description: "The person's own words, quoted from their latest message, that the homeowner agreed to these photos being used. Never write this yourself." }
};
const pieceProp: JsonObject = { type: "string", description: "The piece's id or name." };

export const marketingTools: AgentTool[] = [
  tool("marketing_list", "The company's marketing: the designs something can be made from (postcards, flyers, door hangers, business cards, yard sign and more, with size, photos and what each is made from), and the pieces already made.", {}, [], false, async (run) => {
    const { marketingSuiteOn } = await import("./suite.js");
    if (!await marketingSuiteOn(run.orgId)) return { on: false, note: "Marketing designs are not on for this company." };
    const [designs, pieces] = await Promise.all([listDesigns(run.orgId), listPieces(run.orgId)]);
    return { designs: designs.map(({ template, design }) => ({ design: design.id, name: design.name, product: design.product, size: design.size, about: design.description, needs: MADE_FOR[design.made_from], photos: design.photos, sides: design.pages,
      ...(asObject(asObject(template.metadata).marketing).order ? {} : { made_by_the_company: true, changed_at: cleanText(template.updated_at), ...(templateRow(template).has_draft ? { changes_not_published: true } : {}) }) })),
      pieces: pieces.map((item) => ({ piece_id: cleanText(item.id), name: cleanText(item.name), product: pieceOf(item)?.product, updated_at: cleanText(item.updated_at), open: openAt(cleanText(item.id)) })) };
  }),
  tool("marketing_jobs", "Find a job to make marketing from (those with photos first), or with project_id its photos: what may be offered, and which would be chosen for a design. look: up to 4 media ids to see.", { search: { type: "string" }, project_id: { type: "string" }, design: { type: "string", description: "With project_id: the design to choose photos for." }, look: { type: "array", items: { type: "string" } } }, [], false, async (run, args) => {
    const ctx = auth(run), projectId = cleanText(args.project_id);
    if (!projectId) {
      const search = cleanText(args.search), jobs = await findJobs(ctx, search);
      // "the Lincoln Ave job" is saved as "Lincoln Avenue".
      const plain = search.split(/\s+/).filter((word) => !/^(the|job|project|house|home|ave|avenue|st|street|rd|road|dr|drive|ln|lane)\.?$/i.test(word)).join(" ");
      const found = jobs.length || !plain || plain === search ? jobs : await findJobs(ctx, plain);
      return { jobs: found.map(({ id, name, address, area, photos }) => ({ project_id: id, name, address, city_shown: area, photos })), note: "The name and address are for finding the job. They are never put on a piece." };
    }
    const design = cleanText(args.design) ? await designArg(run, cleanText(args.design)) : (await listDesigns(run.orgId)).map((row) => row.design).find((row) => row.made_from === "project");
    if (!design) return toolError("There is no design made from a project.");
    const view = await previewDesign(ctx, design.id, { project_id: projectId }), known = new Set(view.available.map((photo) => photo.media_id));
    const look = asArray(args.look).map(cleanText).filter((id) => known.has(id)).slice(0, 4), images = (await Promise.all(look.map((id) => photoPicture(run.orgId, id)))).filter(Boolean);
    return { design: design.name, photo_places: design.photos, would_use: Object.fromEntries(Object.entries(view.piece.photos).map(([key, photo]) => [key, photo.media_id])), photos: view.available.slice(0, 80).map(({ thumb_url: _thumb, ...photo }) => photo), city_shown: view.subjects[0]!.area,
      ...(view.available.length ? {} : { note: "This job has no photos that can be used, so it is made with our own." }), ...(images.length ? { shown: look, model_images: images } : {}) };
  }),
  tool("marketing_make", "Make a piece from a design and save it in Marketing: for the company, about a job (project_id), or for people (business cards). Answers with its pictures; look at them and fix what is off before you reply.", { design: { type: "string", description: "The design's id or name (marketing_list)." }, name: { type: "string" }, ...choices }, ["design"], true, async (run, args) => {
    const design = await designArg(run, cleanText(args.design)), asked = await askedFrom(run, args);
    if (design.made_from === "project" && !asked.project_id) return toolError("This design is about a job. Find it with marketing_jobs and pass project_id; ask which one if it is not clear.");
    if (design.made_from === "user" && !asked.user_ids?.length) return toolError("This design is for people. Pass people: names, or [\"everyone\"].");
    const item = await createPiece(auth(run), design.id, asked, await permissionFrom(run, args));
    run.changeLog.push(`Made ${cleanText(item.name)} in Marketing.`);
    return { ok: true, ...await showPiece(run, cleanText(item.id)) };
  }),
  tool("marketing_view", "Look at a piece (pictures of its sides, exactly as printed), with what to know before printing, its photos, and the text and parts on it by id for marketing_edit.", { piece: pieceProp, pages: { type: "array", items: { type: "integer" } } }, ["piece"], false, async (run, args) => {
    const id = await pieceArg(run, cleanText(args.piece)), detail = await pieceDetail(auth(run), id), definition = asObject(detail.item.definition);
    return { ...await showPiece(run, id, asArray(args.pages).map(Number).filter((page) => page >= 1).slice(0, 4)), made_from: detail.piece.made_from, photos: detail.photos.map(({ key, label, photo }) => ({ key, label, media_id: cleanText(asObject(photo).media_id) || "ours" })), ...(detail.available.length ? { job_photos: detail.available.slice(0, 40).map(({ media_id, label, taken_at }) => ({ media_id, label, taken_at })) } : {}),
      confirmed_by: detail.piece.consent.map((entry) => `${entry.user_name}, ${entry.confirmed_at.slice(0, 10)}`), parts: outline(definition, definition), ...stylesInUse(definition) };
  }),
  tool("marketing_change", "Change what a piece is about or looks like: another job, other people, other photos, another style, or its name. Photos given replace those; the rest stay.", { piece: pieceProp, name: { type: "string" }, ...choices }, ["piece"], true, async (run, args) => {
    const id = await pieceArg(run, cleanText(args.piece)), { piece } = await readPiece(run.orgId, id), asked = await askedFrom(run, args);
    if (asked.photos && args.library_photos !== true) asked.photos = { ...(asked.project_id && asked.project_id !== piece.project_id ? {} : piece.photos), ...asked.photos };
    await changePiece(auth(run), id, asked, await permissionFrom(run, args));
    run.changeLog.push("Changed a marketing piece.");
    return { ok: true, ...await showPiece(run, id) };
  }),
  tool("marketing_edit", `Change the words and layout of a piece (ids from marketing_view) or of a design (its template id and the part ids marketing_new_design gave), all in one call; it answers with the picture. text: edits that find and replace, or give a node's whole new text. layout: changes applied in order:
${LAYOUT_OPS}
It is printed and handed to strangers: no customer name, street address, price or job note, and no claim the company has not entered (reviews, ratings, years, licenses, warranties, discounts). Keep words inside the safe line and out of the hole, stamp and address areas. In a design, text may hold fields: {{org.name}}, {{org.phone | phone}}, {{org.website}}, {{params.area}}, {{params.person_name}}, {{params.person_title}}, {{params.person_phone | phone}}, {{params.person_email}}.`, { piece: pieceProp, design: { type: "string", description: "A design's template id, instead of piece. Saved as its draft." },
    text: { type: "array", items: { type: "object", properties: { node_id: { type: "string" }, find: { type: "string" }, replace: { type: "string" }, text: { type: "string" } }, required: ["node_id"], additionalProperties: false } }, layout: layoutChanges }, [], true, async (run, args) => {
    if (cleanText(args.design)) {
      const designId = cleanText(args.design), editing = await readTemplateForEditing(run.orgId, designId), draft = FMDocModel.deepClone(editing.definition) as JsonObject;
      if (cleanText(editing.template.document_type) !== "marketing") return toolError(`${designId} is not a marketing design.`);
      const wrong = editText(draft, asArray(args.text).map(asObject).slice(0, 40));
      if (wrong) return toolError(wrong);
      const moves = asArray(args.layout).map(asObject).slice(0, 40), added = moves.length ? (await applyLayoutChanges(run.orgId, draft, moves)).created : [];
      await saveTemplateDraft(auth(run), designId, draft, { expected_revision: editing.revision || undefined });
      run.changeLog.push("Edited a marketing design.");
      return { ok: true, design: designId, published: false, ...(added.length ? { new_ids: added } : {}), open: `/portal/?tab=documents_studio&studioSection=folder&studioFolder=${MARKETING_FOLDER_ID}`, ...await drawDesign(run, draft, cleanText(editing.template.name)) };
    }
    const id = await pieceArg(run, cleanText(args.piece)), { item, definition: stored } = await readPiece(run.orgId, id), definition = FMDocModel.deepClone(stored) as JsonObject;
    const problem = editText(definition, asArray(args.text).map(asObject).slice(0, 40));
    if (problem) return toolError(problem);
    const changes = asArray(args.layout).map(asObject).slice(0, 40), created = changes.length ? (await applyLayoutChanges(run.orgId, definition, changes)).created : [];
    await patchDocumentFolderItem(run.orgId, id, { definition, expected_revision: Number(item.revision) || undefined }, auth(run));
    run.changeLog.push("Edited a marketing piece.");
    const check = await checkPiece(run.orgId, id);
    return { ok: true, ...(created.length ? { new_ids: created } : {}), ...(check.private_words.length ? { take_out: check.private_words, why: "This is public and these are the customer's. It cannot be printed until they are gone." } : {}), ...await showPiece(run, id) };
  }),
  tool("marketing_print", "A piece's PDF to print: format trim (exact size), bleed (what most print shops ask for; the default) or marks (bleed and crop marks). Gives the link, its exact size and any photo that is too small. Refused while a photo is not confirmed or something of the customer's is on it.", { piece: pieceProp, format: { type: "string", enum: [...PRINT_FORMATS] }, photo_permission: choices.photo_permission }, ["piece"], true, async (run, args) => {
    const id = await pieceArg(run, cleanText(args.piece)), format = (PRINT_FORMATS.includes(args.format as PrintFormat) ? args.format : "bleed") as PrintFormat, permission = await permissionFrom(run, args);
    if (permission) await changePiece(auth(run), id, {}, permission);
    const check = await checkPiece(run.orgId, id), file = await printPiece(run.orgId, id, format);
    return { ok: true, pdf_link: pdfAt(run.orgId, id, format), file_name: file.fileName, format, size: check.size, pages: check.pages, ...(check.people > 1 ? { people: check.people } : {}), ...(file.warnings.length ? { warnings: file.warnings.map((warning) => warning.text) } : {}), note: "Give the link as \"Download the PDF\"." };
  }),
  tool("marketing_new_design", "Start a new kind of marketing (another size or product) from the design closest to it. It becomes a template in Marketing with the others, already fitted to its new size, and answers with a picture and its parts (ids and words). Then one marketing_edit with design: every word and every part changed at once, and it answers with the picture. Fix what is off the same way, then say what it is and ask whether to publish it (document_template_publish).", { from: { type: "string", description: "The design to start from." }, name: { type: "string" }, product: { type: "string", description: "What it is, in a word or two: Banner, Truck magnet." }, width_in: { type: "number" }, height_in: { type: "number" }, made_from: { type: "string", enum: [...MADE_FROM], description: "What one is filled in from. user: it carries somebody on the team (an estimator's name and number, a card for a person), and each one made asks who. project: it is about one job. company: neither." } }, ["from", "name", "product"], true, async (run, args) => {
    const source = await designArg(run, cleanText(args.from)), definition = FMDocModel.deepClone((await readDesign(run.orgId, source.id)).definition) as JsonObject;
    const settings = asObject(definition.settings), before = FMDocModel.paperDimensions(definition), inch = (value: unknown, fallback: number) => { const size = Number(value); return Number.isFinite(size) && size > 0 ? Math.min(60, Math.max(1, size)) * 72 : fallback; };
    const w_pt = inch(args.width_in, before.w_pt), h_pt = inch(args.height_in, before.h_pt), resized = w_pt !== before.w_pt || h_pt !== before.h_pt, made_from = MADE_FROM.find((from) => from === args.made_from) || source.made_from;
    if (resized) refit(definition, before, { w_pt, h_pt });
    definition.settings = { ...settings, paper: { size: { w_pt, h_pt } }, ...(resized ? { print: { ...asObject(settings.print), keep_clear: [] } } : {}) };
    const said = (points: number) => `${Math.round(points / 0.72) / 100}`;
    definition.metadata = { ...asObject(definition.metadata), document_type: "marketing", marketing: { ...asObject(asObject(definition.metadata).marketing), made_from, product: cleanText(args.product).slice(0, 60), ...(resized ? { size: `${said(w_pt)} x ${said(h_pt)} in` } : {}) } };
    const params = { ...asObject(definition.params) };
    if (made_from === "project") params.area ??= { type: "string", label: "Neighborhood or city" };
    if (made_from === "user") for (const [key, type, label] of [["person_name", "string", "Name"], ["person_title", "string", "Job title"], ["person_phone", "phone", "Phone"], ["person_email", "email", "Email"]] as const) params[key] ??= { type, label };
    definition.params = params;
    const template = await createDocumentTemplate(run.orgId, { name: cleanText(args.name).slice(0, 200), document_type: "marketing", description: "", definition }, auth(run));
    run.changeLog.push(`Started a new marketing design, ${cleanText(args.name)}.`);
    return { ok: true, template_id: cleanText(template.id), remember: "Put this template_id in report_result's summary: a later \"publish it\" means this one, the newest with changes_not_published in marketing_list.", size_pt: { w: w_pt, h: h_pt }, parts: outline(definition, definition), ...(made_from === "user" ? { person_fields: "params.person_name, params.person_title, params.person_phone and params.person_email are already here, filled in from each person's profile. Write them in text as {{params.person_name}} and {{params.person_phone | phone}}; do not add fields of your own for them." } : {}),
      keep: `Background photos and color run 9 points past every edge; words stay ${Number(asObject(settings.print).safe_pt) || 9} points or more inside it.`, ...await drawDesign(run, definition, cleanText(args.name)) };
  })
];

export const marketingInstructions = `## Marketing
Postcards, flyers, door hangers, business cards, yard signs and the like: marketing_list shows the designs and what is made. "Make a door hanger for the Lincoln Ave job": find the job (marketing_jobs), then marketing_make. "Business cards for the sales team": marketing_make with people. When more than one job fits, ask only which one; permission is asked later, by the tool. Say what you made in a sentence, link it (open) and offer the print file (marketing_print). They are public: never the customer's name, street, price or notes, only the neighborhood or city, and no claim the company has not entered.
Photos of a real home need the person's word first: when a tool answers needs_permission, ask them its one question and stop. photo_permission is a quote of their answer, never your own words. Asking for the piece is not permission.`;
