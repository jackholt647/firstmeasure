import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const root = await mkdtemp(path.join(os.tmpdir(), "fm-marketing-logo-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_STORAGE_ROOT: root, PLATFORM_HEARTBEAT_DISABLED: "1", SIGNUP_SANDBOX_STORAGE_ROOT: path.join(root, "sandbox"), FIRSTMEASURE_DATA_ENVIRONMENT: "development" });
after(() => rm(root, { recursive: true, force: true }).catch(() => {}));
const { logoMarks } = await import("../documents/marketing/logo.js"), { resolveMarketing } = await import("../documents/marketing/resolve.js"), { printedText } = await import("../documents/marketing/public-data.js");
const storage = await import("../platform/storage.js");
const { ensureSeedData, createTestInstance } = await import("../signup-sandbox/service.js");
await ensureSeedData();
const { authContext } = await createTestInstance("swf_instant_full_org") as any, orgId = String(authContext.orgId);

const picture = async (svg: string) => `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString("base64")}`;
const svg = (w: number, h: number, inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inside}</svg>`;
const WIDE = svg(900, 400, `<rect x="100" y="150" width="700" height="100" fill="none" stroke="#16213a" stroke-width="20"/><rect x="200" y="180" width="500" height="40" fill="#16213a"/>`);
const SQUARE = svg(400, 400, `<rect width="400" height="400" fill="#101c3d"/><rect x="80" y="150" width="240" height="90" fill="#fff"/>`);
const WHITE = svg(700, 200, `<rect x="20" y="20" width="660" height="60" fill="#fff"/><rect x="100" y="120" width="500" height="40" fill="#fff"/>`);

test("a wide logo with nothing behind it gets a plate only where it cannot be read, in its own shape", async () => {
  const marks = (await logoMarks(await picture(WIDE), "#1d4ed8"))!;
  assert.equal(marks.paper.plate, "");
  assert.equal(marks.tint.plate, "");
  assert.equal(marks.deep.plate, "#ffffff");
  assert.equal(marks.photo.plate, "#ffffff");
  assert.ok(Math.abs(marks.photo.aspect - 720 / 120) < 0.35, `the empty edge of the file is left out: ${marks.photo.aspect}`);
  assert.ok(marks.photo.trim.y > 0.3 && marks.photo.trim.h < 0.4);
});

test("a logo with its own background never gets a second box", async () => {
  const marks = (await logoMarks(await picture(SQUARE), "#1d4ed8"))!;
  assert.deepEqual(Object.values(marks).map((mark) => mark.plate), ["", "", "", "", ""]);
  assert.ok(Math.abs(marks.photo.aspect - 1) < 0.01);
});

test("a white logo stands on dark and brand colors as it is, and gets a dark plate on white paper", async () => {
  const marks = (await logoMarks(await picture(WHITE), "#15803d"))!;
  assert.deepEqual([marks.paper.plate, marks.brand.plate, marks.deep.plate, marks.photo.plate], ["#17202c", "", "", "#17202c"]);
  assert.equal((await logoMarks(await picture(WHITE), "#ffe14d"))!.brand.plate, "#17202c", "white on a pale brand color cannot be read");
});

test("a logo saved on white paper keeps an even edge and no more", async () => {
  const marks = (await logoMarks(await picture(svg(900, 900, `<rect width="900" height="900" fill="#fff"/><rect x="150" y="400" width="600" height="100" fill="#1d4ed8"/>`)), "#1d4ed8"))!;
  assert.ok(marks.photo.aspect > 4.5 && marks.photo.aspect < 6, String(marks.photo.aspect));
  assert.equal(marks.deep.plate, "");
});

// The designs are data on dev (config library, `document_template`): put their entries in a folder and name it to check them all.
//   MARKETING_DESIGNS=<folder of tpl_marketing_*.json>
const { readdirSync, readFileSync } = await import("node:fs"), folder = process.env.MARKETING_DESIGNS || "";
const designs = folder ? readdirSync(folder).filter((file) => file.startsWith("tpl_marketing_")).map((file) => { const entry = JSON.parse(readFileSync(path.join(folder, file), "utf8")); return { id: file.replace(".json", ""), definition: (entry.data || entry).definition }; }) : [];
const none = !designs.length && "MARKETING_DESIGNS is not set";
const PERSON = { name: "Alex Martinez", title: "Production Manager", phone: "", email: "" };
async function words(definition: any, contact: Record<string, string>) {
  await storage.saveGlobal(orgId, { data: { contact: { phone: "", email: "", website: "", address: "", ...contact } } });
  await storage.patchOrganization(orgId, { name: "Quillfeather Roofing" });
  const forPerson = definition.metadata.marketing.made_from === "user";
  const { resolved_definition } = await resolveMarketing(orgId, definition, { subject: { area: "", person: forPerson ? PERSON : null, photos: {} } });
  return { whole: printedText(resolved_definition), pages: (resolved_definition as any).pages.map((page: any) => printedText({ pages: [page] })) as string[] };
}

test("with no phone, website or email nothing asks for a call, and the name is not put in their place", { skip: none }, async () => {
  assert.equal(designs.length, 15);
  for (const { id, definition } of designs) {
    const { whole, pages } = await words(definition, {});
    assert.doesNotMatch(whole, /\bcall us\b|\bget in touch\b|\bscan to\b|add your phone/i, id);
    for (const page of pages) assert.ok(page.split("Quillfeather Roofing").length <= 2, `${id}: the name once on a side\n${page}`);
  }
});

test("a company is reached by whichever detail it has", { skip: none }, async () => {
  for (const { id, definition } of designs) for (const [contact, found] of [[{ phone: "5135550142" }, "(513) 555-0142"], [{ website: "quillfeather.com" }, "quillfeather.com"], [{ email: "hello@quillfeather.com" }, "hello@quillfeather.com"]] as const) {
    const { whole } = await words(definition, contact);
    assert.ok(whole.includes(found), `${id} with ${JSON.stringify(contact)}`);
  }
});

const block = (text: string) => ({ blocks: [{ type: "paragraph", runs: [{ text }] }] });
const SMALL = {
  schema_version: 1, theme_ref: { theme_id: "thm_clean" }, metadata: { document_type: "marketing", marketing: { made_from: "company", product: "Flyer" } }, params: {},
  settings: { paper: { size: { w_pt: 400, h_pt: 300 } }, print: { bleed_pt: 9, safe_pt: 9, min_dpi: 200 } },
  pages: [{ id: "front", name: "Front", children: [
    { id: "band", type: "shape", frame: { x: 0, y: 200, w: 400, h: 100 }, props: { shape: "rect" }, style: { fill: "#101828" } },
    { id: "logo", type: "image", frame: { x: 20, y: 210, w: 200, h: 80 }, props: { media: null, fit: "contain", focal: { x: 0, y: 0.5 }, plate_pad: 6 }, bind: { if: "not_empty(org.logo_url)", props: { "props.media": "{{org.logo_url}}", "props.mark": "{{params.logo_on.deep}}" } } },
    { id: "phone", type: "text", frame: { x: 240, y: 230, w: 150, h: 40 }, props: block("{{org.phone | phone}}"), bind: { if: "not_empty(org.phone)" } }
  ] }]
};
async function company(logo: string, contact: Record<string, string> = {}) {
  const id = `logo_${Math.random().toString(36).slice(2, 8)}`;
  await storage.storeMediaUpload(orgId, { id, ownerType: "organization", ownerId: orgId, fileName: "logo.png", contentType: "image/png", bytes: await sharp(Buffer.from(logo)).png().toBuffer() } as any);
  const branding = { colors: { primary: "#1d4ed8" }, logo_media_id: id };
  await storage.patchOrganization(orgId, { name: "Quillfeather Roofing", branding });
  await storage.saveGlobal(orgId, { data: { contact: { phone: "", email: "", website: "", address: "", ...contact }, branding } });
}

test("a piece carries what its logo needs, and the spot for a phone is gone without one", async () => {
  await company(WIDE);
  const node = (definition: any, id: string) => definition.pages[0].children.find((child: any) => child.id === id);
  let { resolved_definition } = await resolveMarketing(orgId, SMALL as any, {});
  assert.ok(node(resolved_definition, "logo").props.mark.aspect > 4);
  assert.equal(node(resolved_definition, "phone"), undefined);
  assert.doesNotMatch(printedText(resolved_definition as any), /Quillfeather|phone/i);
  await company(SQUARE, { phone: "5135550142" });
  ({ resolved_definition } = await resolveMarketing(orgId, SMALL as any, {}));
  assert.equal(node(resolved_definition, "logo").props.mark.plate, "");
  assert.match(printedText(resolved_definition as any), /\(513\) 555-0142/);
});

test("the plate is the logo's own shape with the same edge on every side", { skip: !process.env.CHROME_PATH && "CHROME_PATH is not set" }, async () => {
  const { marketingPagesInput } = await import("../documents/marketing/resolve.js"), { drawDocumentPages } = await import("../documents/editing-assistant.js") as any;
  const drawn = async () => {
    const input = await marketingPagesInput(orgId, SMALL as any, {}), result = await drawDocumentPages(input.input, input.paper, "logo", { scale: 2 });
    const raw = result.images[0].image?.bytes || result.images[0].image?.data || result.images[0].image;
    const { data, info } = await sharp(Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw).replace(/^data:[^,]+,/, ""), "base64")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const per = info.width / 400, at = (x: number, y: number) => { const i = (Math.round(y * per) * info.width + Math.round(x * per)) * info.channels; return [data[i]!, data[i + 1]!, data[i + 2]!]; };
    return at;
  };
  await company(WIDE);
  const at = await drawn(), bright = (rgb: number[]) => rgb.every((value) => value > 240), dark = (rgb: number[]) => rgb[0]! < 40 && rgb[1]! < 50;
  // 200 wide less 6 on each side, and a sixth as tall: about 31 points of logo and 43 of plate in the 80 there are.
  assert.ok(bright(at(23, 250)), "plate left of the logo"); assert.ok(bright(at(120, 232)), "and above it");
  assert.ok(dark(at(120, 222)), "no plate where there is no logo"); assert.ok(dark(at(120, 278)));
  await company(SQUARE);
  const square = await drawn();
  assert.ok([16, 28, 61].every((value, i) => Math.abs(square(24, 214)[i]! - value) < 6), "the logo's own corner, at the box's edge");
  assert.ok(dark(square(110, 250)), "and nothing beside it");
});
