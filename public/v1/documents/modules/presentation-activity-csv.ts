/** What the page shows, as a file for a spreadsheet. */
import { file, money } from "../../financials/csv.js";
import type { ActivityPresentation, ActivitySummary, Figures } from "./presentation-activity-reports.js";

const minutes = (ms: number | null) => ms == null ? "" : (ms / 60_000).toFixed(1), seconds = (ms: number | null) => ms == null ? "" : String(Math.round(ms / 1000)), of = (value: number | null) => value == null ? "" : value.toFixed(1);
const FIGURES = ["Times shown", "Customers", "Signed", "Signed %", "Typical minutes", "Total minutes", "Signed amount"];
const cells = (row: Figures) => [row.sittings, row.customers, row.signed, of(row.signed_share), minutes(row.typical_ms), minutes(row.ms), money(row.signed_cents)];

export const summaryCsv = (summary: ActivitySummary, what: "presentations" | "people" | "days") =>
  what === "days" ? file(["Date", "In person", "By link"], summary.days.map((row) => [row.day, row.in_person, row.link]))
    : what === "people" ? file(["Person", ...FIGURES, "Last shown", "Times shown before"], summary.people.map((row) => [row.name, ...cells(row), row.last_day, row.previous_sittings]))
      : file(["Presentation", ...FIGURES, "Last shown"], summary.presentations.map((row) => [row.name, ...cells(row), row.last_day]));

export const presentationCsv = (report: ActivityPresentation, what: "slides" | "used" | "choices") =>
  what === "slides" ? file(["Slide", "Name", "Seen", "Seen %", "Typical seconds", "Total minutes", "Ended here", "Ended here %", "Signed: typical seconds", "Not signed: typical seconds"],
    [...report.slides, ...report.removed_slides].map((row) => [row.index || "", row.name, row.seen, of(row.seen_share), seconds(row.typical_ms), minutes(row.ms), row.left, of(row.left_share), seconds(row.signed.typical_ms), seconds(row.not_signed.typical_ms)]))
    : what === "choices" ? file(["Choice", "Option", "Tried", "Chosen", "Chosen %", "Signed", "Signed amount"], report.choices.flatMap((group) => group.options.map((row) => [group.name || "Extras", row.name, row.tried, row.chosen, of(row.chosen_share), row.signed, money(row.signed_cents)])))
      : file(["Kind", "Name", "Slide", "Presentations", "Presentations %", "Times", "Total minutes", "Signed %", "Not signed %"],
        ([["Pop-up", report.opened], ["Video", report.videos], ["Picture", report.looked_at], ["Button", report.used], ["Answer", report.answers]] as const).flatMap(([kind, rows]) => rows.map((row) => [kind, row.name, row.slide_name, row.sittings, of(row.share), row.times, row.ms ? minutes(row.ms) : "", of(row.signed_share), of(row.not_signed_share)])));
