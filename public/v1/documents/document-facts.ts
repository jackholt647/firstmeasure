// What is on a page, for the assistant beside its editor (flows/editor-assistant.ts): plain facts a suggested reply's
// condition asks about ("a proposal whose text has no warranty"), the same for every surface made of DocModel nodes: a
// template, a document, a marketing piece, a presentation, a website or portal page.

import { asArray, asObject, cleanText, type JsonObject } from "../agents/util.js";
import { FMDocModel } from "./schemas.js";

const MAX_TEXT = 40_000;

/**
 * `text`: every word on it, in lower case; `widgets`: the items on it by id, without a version (doc.signature,
 * web.lead_form); then counts: pages, sections (a web page's), words, photos, empty_photos, tables, buttons, hidden.
 */
export function pageFacts(definition: JsonObject) {
  const words: string[] = [], widgets = new Set<string>();
  let photos = 0, emptyPhotos = 0, tables = 0, buttons = 0, hidden = 0, bound = 0;
  FMDocModel.walkNodes(definition, (node: JsonObject) => {
    const props = asObject(node.props), type = cleanText(node.type);
    if (node.visible === false) { hidden += 1; return false; }
    if (type === "text") for (const block of asArray(props.blocks)) words.push(asArray(asObject(block).runs).map((run) => cleanText(asObject(run).text)).join(""));
    if (type === "widget") widgets.add(cleanText(props.widget).split("@")[0]!);
    if (type === "table") { tables += 1; for (const row of asArray(props.rows)) for (const cell of asArray(asObject(row).cells)) words.push(cleanText(asObject(cell).text)); }
    if (type === "image") { photos += 1; const media = asObject(props.media); if (!cleanText(media.media_id) && !cleanText(media.url) && !node.bind) emptyPhotos += 1; }
    if (type === "repeater") bound += 1;
    if (props.link && type === "frame") buttons += 1;
    return true;
  });
  const numbered = asObject(definition.metadata).page_numbers;
  const text = words.filter(Boolean).join("\n").toLowerCase().slice(0, MAX_TEXT);
  return {
    text, widgets: [...widgets], pages: asArray(definition.pages).filter((page) => !asObject(page).popup).length, sections: asArray(asObject(definition.root).children).length, words: text ? text.split(/\s+/).length : 0,
    photos, empty_photos: emptyPhotos, tables, buttons, hidden, repeats: bound,
    page_numbers: widgets.has("doc.page_number") || Boolean(numbered) && asObject(numbered).enabled !== false
  };
}
