// Project and user documents for the paged list tests: every shape the portal's list rules branch on, from a seed.

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STREETS = ["Maple", "Oak", "Cedar", "Birch", "Elm"];
const NAMES = ["Ann Smith", "Bo Chen", "Cy Ortiz", "Di Novak", "Ed Smithson", "N/A", ""];
const DATES = ["2026-03-01T10:00:00Z", "2026-03-01T10:00:00Z", "2026-04-11 08:30:00", "2026-05-20T00:00:00+02:00", "2025-12-31T23:59:59.500Z", "not a date", ""];

/** One project's `data`. `index` only makes values distinct; the shape comes from `random`. */
export function makeProjectData(random: () => number, index: number): Record<string, unknown> {
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)]!;
  const chance = (p: number) => random() < p;
  const data: Record<string, unknown> = {};
  // About one in eight is a draft nothing was written to.
  if (chance(0.12)) {
    if (chance(0.5)) data.photos = [{ id: "top_down_thumbnail", designator: "top_down_thumbnail" }];
    if (chance(0.3)) data.events = [{ id: "e1", status: "cancelled" }];
    if (chance(0.3)) data.branch_id = "north";
    return data;
  }
  if (chance(0.8)) data.address = `${100 + index} ${pick(STREETS)} Street`;
  if (chance(0.3)) data.title = chance(0.2) ? "New Project" : `Job ${index}`;
  if (chance(0.5)) data.branch_id = pick(["north", "south", "default", ""]);
  if (chance(0.6)) data.created_at = pick(DATES);
  if (chance(0.3)) data.updated_at = pick(DATES);
  if (chance(0.2)) data.completed_at = pick(DATES);
  if (chance(0.15)) data.uploaded_at = pick(DATES);
  if (chance(0.15)) data.queued_at = pick(DATES);
  const name = pick(NAMES);
  if (chance(0.5)) { data.customer_name = name; data.primary_contact_name = name; }
  if (chance(0.3)) data.customer_phone = `(555) 01${String(index % 100).padStart(2, "0")}`;
  if (chance(0.3)) data.customer_email = `c${index % 30}@example.test`;
  if (chance(0.4)) {
    data.contacts = [
      { id: `contact_${index}`, name: pick(NAMES), email: chance(0.5) ? `p${index % 20}@example.test` : "", phone: chance(0.5) ? `555-02${String(index % 100).padStart(2, "0")}` : "", primary: true },
      ...(chance(0.3) ? [{ contact_id: `contact_x${index}`, full_name: "Second Person", email_address: `c${index % 30}@example.test` }] : [])
    ];
  }
  if (chance(0.15)) data.resident = chance(0.5) ? "Resident Text" : { name: "Resident Object", phone: "555-0300" };
  if (chance(0.2)) data.project_type = pick(["commercial", "residential", ""]);
  if (chance(0.2)) data.status = pick(["completed", "queued", "rejected", "cancelled"]);
  if (chance(0.2)) data.workflow_state = pick(["proposal_only", "measurement_ordered", "draft", "newly_sold"]);
  if (chance(0.1)) data.proposals = [{ id: "p" }];
  if (chance(0.1)) data.events = [{ id: "e", kind: "sales_appointment", status: pick(["scheduled", "canceled"]) }];
  if (chance(0.1)) data.has_meaningful_activity = true;
  if (chance(0.45)) {
    // An order. Some projects share one (the list shows one row for them); some records name it only by an address.
    const orderId = chance(0.25) ? `order-shared-${index % 6}` : `order-${index}`;
    const raw: Record<string, unknown> = {
      id: orderId, address: `${index} Raw ${pick(STREETS)} Road`, status: pick(["completed", "queued", "awaiting_review"]),
      work_history: [{ at: "2026-01-01", note: "x".repeat(40) }], email_events: [{ id: 1 }], measurement: { id: orderId, nested: true }, measurement_project: { id: orderId, nested: true },
      ...(chance(0.5) ? { created_at: pick(DATES), updated_at: pick(DATES), resident: "Raw Resident", resident_phone: "555-0400" } : {}),
      ...(chance(0.2) ? { manifest: { delivery_hold_status: "holding", delivery_hold_scheduled_release_at: chance(0.5) ? "2099-01-01T00:00:00Z" : "2020-01-01T00:00:00Z" } } : {})
    };
    const measurement: Record<string, unknown> = { ...(chance(0.85) ? { id: orderId } : {}), status: raw.status, submitted_at: chance(0.7) ? pick(DATES) : "", raw,
      ...(chance(0.3) ? { report_url: `/v1/firstmeasure/projects/${orderId}/artifacts/Report.pdf` } : {}) };
    data.measurement_project = measurement;
    data.measurement = chance(0.9) ? structuredClone(measurement) : { ...structuredClone(measurement), status: "different" };
    if (chance(0.3)) data.report_url = `https://example.test/v1/firstmeasure/projects/${orderId}/artifacts/Report.pdf`;
  } else if (chance(0.1)) {
    data.pdf_url = `https://example.test/x/projects/url-only-${index % 4}/Report.pdf`;
    data.status = "complete";
  }
  if (chance(0.05)) { data.platform_project_id = `project_alias_${index % 3}`; }
  return data;
}

export function makeUserData(random: () => number, index: number): Record<string, unknown> {
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)]!;
  const first = pick(["Ana", "Ben", "Cam", "Dan", "Eva", "ana", "Élan"]);
  return {
    name: random() < 0.85 ? `${first} ${pick(["Lopez", "Hanson", "Ng", "Stone"])}` : "",
    email: `user${index}@example.test`,
    ...(random() < 0.4 ? { phone: `555-09${String(index).padStart(2, "0")}` } : {}),
    ...(random() < 0.6 ? { branch_id: pick(["north", "south", "default"]) } : {}),
    ...(random() < 0.25 ? { branch_ids: [pick(["north", "south"]), "east"] } : {})
  };
}
