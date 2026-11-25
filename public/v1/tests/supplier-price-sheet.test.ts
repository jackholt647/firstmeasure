import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { normalizePriceSheetRows, priceSheetReadSchema, xlsxToText } from "../materials/supplier-price-sheet.js";

/** A minimal .xlsx: a zip of deflated parts, as Office writes them. */
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text)), nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(text.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(text.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data); centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

test("an .xlsx price sheet is read as its cells, shared strings and numbers in their columns", () => {
  const bytes = zip({
    "xl/workbook.xml": `<workbook><sheets><sheet name="Roofing" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/sharedStrings.xml": `<sst><si><t>Item</t></si><si><t>Description</t></si><si><t>Price</t></si><si><t>GAF Timberline HDZ &amp; more</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row><row r="2"><c r="A2"><v>10442</v></c><c r="B2" t="s"><v>3</v></c><c r="D2"><v>38.5</v></c></row></sheetData></worksheet>`
  });
  assert.equal(xlsxToText(bytes), "Sheet Roofing:\nItem\tDescription\tPrice\n10442\tGAF Timberline HDZ & more\t\t38.5");
});

test("rows keep only price book items the editor sent, each matched once, and prices become cents", () => {
  const { rows, warnings } = normalizePriceSheetRows({
    rows: [
      { name: "Timberline HDZ", sku: "10442", unit: "BDL", price: 38.5, item_id: "gaf_hdz", confidence: 0.92, note: "" },
      { name: "Timberline HDZ (again)", sku: "", unit: "BDL", price: 39, item_id: "gaf_hdz", confidence: 0.5, note: "" },
      { name: "Made-up item", sku: "X", unit: "EA", price: null, item_id: "not_in_book", confidence: 0.9, note: "" },
      { name: "", sku: "", unit: "", price: 1, item_id: "", confidence: 0, note: "" }
    ],
    warnings: ["Page 2 was blurry"]
  }, new Set(["gaf_hdz"]));
  assert.deepEqual(rows.map((row) => [row.name, row.item_id, row.price_cents]), [["Timberline HDZ", "gaf_hdz", 3850], ["Timberline HDZ (again)", "", 3900], ["Made-up item", "", null]]);
  assert.equal(rows[2]?.confidence, 0);
  assert.deepEqual(warnings, ["Page 2 was blurry"]);
});

test("a price sheet read needs a file", () => {
  assert.throws(() => priceSheetReadSchema.parse({ file: { name: "sheet.csv" } }));
  assert.equal(priceSheetReadSchema.parse({ file: { name: "sheet.csv", text: "a,b" } }).items.length, 0);
});
