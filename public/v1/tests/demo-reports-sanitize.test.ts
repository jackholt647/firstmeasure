import assert from "node:assert/strict";
import test from "node:test";

import { assertNoPersonalData, namesInManifest, reportFigures, sanitizedAppMetadata, sanitizedManifestInput, sanitizedPdfState } from "../development/demo-reports/sanitize.js";
import { usableFigures } from "../development/demo-reports/build-corpus.js";

// The demo report corpus (development/demo-reports): a copied report keeps the property and its drawing and loses
// everyone behind the original order.

const source = {
  id: "abc", address: "1 Main St, Cincinnati, OH 45249, USA", project_type: "residential", lat: 39.2, lng: -84.3,
  pins: [{ lat: 39.2, lng: -84.3, label: "x" }], complexity: 3, include_gutter_measurements: true,
  components: { street_number: "1", route: "Main Street", city: "Cincinnati", state_short: "OH", zip: "45249", owner: "Pat Quill" },
  resident: { name: "Pat Quill", email: "pat@example.com", phone: "513-555-0100" },
  issuer: { name: "Robin Roofer", email: "robin@roofco.example" }, owner_ref: { id: "u1", email: "robin@roofco.example" },
  organization_ref: { id: "org_source" }, tech_notes: "call Pat", qa_approved_by_name: "Casey Checker",
  workflow: { history: [{ actor: { name: "Drew Drafter", email: "drew@example.com" } }] }
};

test("a corpus manifest keeps the property and nothing about who ordered it", () => {
  const input = sanitizedManifestInput(source);
  assert.equal(input.address, source.address);
  assert.deepEqual(input.pins, [{ lat: 39.2, lng: -84.3 }]);
  assert.deepEqual(Object.keys(input.components as object).sort(), ["city", "route", "state_short", "street_number", "zip"]);
  for (const key of ["resident", "issuer", "owner_ref", "organization_ref", "tech_notes", "workflow", "qa_approved_by_name"]) assert.equal(key in input, false, key);
  assert.doesNotThrow(() => assertNoPersonalData("manifest", JSON.stringify(input), namesInManifest(source)));
});

test("the saved editor state names no homeowner and carries no branding", () => {
  const state = sanitizedPdfState({ folderId: "abc", brandingOverrides: { logoDataUrl: "data:image/png;base64,AAAA" }, finalizeSources: { images: [] },
    report: { resident: { name: "Pat Quill", email: "", phone: "" }, materials: {} } }, "demo_corpus_1");
  assert.equal(state.folderId, "demo_corpus_1");
  assert.equal("brandingOverrides" in state, false);
  assert.equal("finalizeSources" in state, false);
  assert.deepEqual((state.report as any).resident, { name: "", email: "", phone: "" });
  const meta = sanitizedAppMetadata({ geometry: { points: [] }, submission_sources: [{ by: "x" }], pdfConfig: { brandingOverrides: {}, customLabels: [] } });
  assert.equal("submission_sources" in meta, false);
  assert.deepEqual(meta.pdfConfig, { customLabels: [] });
});

test("a copy that still mentions a person is refused", () => {
  const names = namesInManifest(source);
  assert.ok(names.includes("Pat Quill") && names.includes("Casey Checker") && names.includes("Drew Drafter"));
  assert.throws(() => assertNoPersonalData("x", '{"note":"for Pat Quill"}', names), /name/);
  assert.throws(() => assertNoPersonalData("x", '{"to":"someone@roofco.example"}', []), /email/);
  assert.throws(() => assertNoPersonalData("x", '{"phone":"(513) 555-0100"}', []), /phone/);
  // Coordinates and embedded imagery are not people.
  assert.doesNotThrow(() => assertNoPersonalData("x", '{"x":513.5550100,"img":"data:image/jpeg;base64,UGF0IFF1aWxs"}', names));
});

test("figures come from the completed report's saved totals", () => {
  const figures = reportFigures({ manualTotalFacets: 12, structures: [{}], report: { materials: { totalSquares: 24.31, squares: { "4/12": 3, "8/12": 21.3 }, linear: { eave: 180.04, rake: 96 } } } });
  assert.deepEqual(figures, { squares: 24.3, pitch: "8/12", eaves_lf: 180, rakes_lf: 96, facets: 12, structures: 1 });
  assert.equal(usableFigures(figures), true);
  assert.equal(usableFigures({ ...figures, pitch: "60/12" }), false);
  assert.equal(usableFigures({ ...figures, squares: 4 }), false);
});
