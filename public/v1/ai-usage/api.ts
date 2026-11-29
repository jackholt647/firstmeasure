import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { readOrganization } from "../platform/storage.js";
import { aiUsageCalls, aiUsageReport, FILTERS, GROUPS, type GroupKey, type ReportQuery } from "./report.js";

/**
 * The internal AI usage report, under /v1/internal/ai-usage (docs/architecture/ai-usage.md). Full staff
 * administrators only (`{ staff: "admin" }` in internal/route-access.ts): what an organization costs us is never
 * shown to the organization.
 *
 *   GET /v1/internal/ai-usage?from=&to=&group=organization,app&organization_id=&app=&...   JSON totals per group
 *   GET /v1/internal/ai-usage/calls?from=&to=&organization_id=&...                          the latest calls
 *   GET /v1/internal/ai-usage/report?...                                                    the same, as a page
 */
const DAY = 86_400_000;
const filterShape = Object.fromEntries(FILTERS.map((key) => [key, z.string().trim().max(200).optional()])) as Record<(typeof FILTERS)[number], z.ZodOptional<z.ZodString>>;
const querySchema = z.object({
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  days: z.coerce.number().int().min(1).max(3660).optional(),
  group: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
  ...filterShape
}).strict();

function isoDate(value: string | undefined, fallback: Date) {
  if (!value) return fallback.toISOString();
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) throw Object.assign(new Error(`"${value}" is not a date.`), { statusCode: 400 });
  return date.toISOString();
}

export function parseReportQuery(raw: unknown, defaultLimit = 200): ReportQuery {
  const query = querySchema.parse(raw ?? {});
  const to = isoDate(query.to, new Date(Date.now() + 60_000));
  const from = isoDate(query.from, new Date(Date.parse(to) - (query.days ?? 30) * DAY));
  const group = (query.group || "organization").split(",").map((value) => value.trim()).filter(Boolean);
  for (const key of group) if (!(key in GROUPS)) throw Object.assign(new Error(`group is one or more of ${Object.keys(GROUPS).join(", ")}.`), { statusCode: 400 });
  const filters: ReportQuery["filters"] = {};
  for (const key of FILTERS) if (query[key] !== undefined) filters[key] = query[key];
  return { from, to, group: [...new Set(group)].slice(0, 3) as GroupKey[], filters, limit: query.limit ?? defaultLimit };
}

async function organizationNames(ids: string[]) {
  const names: Record<string, string> = {};
  await Promise.all([...new Set(ids.filter(Boolean))].slice(0, 300).map(async (id) => {
    const org = await readOrganization(id).catch(() => null) as Record<string, unknown> | null;
    if (org?.name) names[id] = String(org.name);
  }));
  return names;
}

const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const usd = (value: number) => (value >= 100 ? `$${value.toFixed(0)}` : value >= 1 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`);
const num = (value: number) => Math.round(value).toLocaleString("en-US");

function reportPage(request: FastifyRequest, report: Awaited<ReturnType<typeof aiUsageReport>>, names: Record<string, string>) {
  const params = new URLSearchParams(request.query as Record<string, string>);
  const link = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) value === null ? next.delete(key) : next.set(key, value);
    return `?${next.toString()}`;
  };
  const filterKey: Partial<Record<GroupKey, string>> = { organization: "organization_id", user: "user_id", app: "app", purpose: "purpose", model: "model", modality: "modality", provider: "provider", endpoint: "endpoint" };
  const cell = (group: GroupKey, value: string) => {
    const label = group === "organization" && names[value] ? `${names[value]} <small>${escapeHtml(value)}</small>` : escapeHtml(value || "(none)");
    const filter = filterKey[group];
    return filter ? `<a href="${escapeHtml(link({ [filter]: value, group: null }))}">${label}</a>` : label;
  };
  const head = ["Calls", "Failed", "Cost (USD)", "Input tokens", "Cached", "Output tokens", "Images", "Files", "Audio", "Unpriced calls"];
  const rows = report.rows.map((row) => `<tr>${report.group.map((group) => `<td>${cell(group, String(row[group] ?? ""))}</td>`).join("")}
    <td>${num(row.calls)}</td><td>${num(row.failed)}</td><td><b>${usd(row.cost_usd)}</b></td><td>${num(row.input_tokens)}</td><td>${num(row.cached_input_tokens)}</td>
    <td>${num(row.output_tokens)}</td><td>${num(row.images)}</td><td>${num(row.files)}</td><td>${num(row.audio_clips)}</td><td>${row.unpriced_calls ? num(row.unpriced_calls) : ""}</td></tr>`).join("");
  const groupLinks = Object.keys(GROUPS).map((group) => `<a href="${escapeHtml(link({ group }))}"${report.group.join(",") === group ? ' class="on"' : ""}>${group}</a>`).join(" ");
  const active = Object.entries(report.filters).map(([key, value]) => `<span class="chip">${escapeHtml(key)} = ${escapeHtml(key === "organization_id" && names[value!] ? names[value!] : value)} <a href="${escapeHtml(link({ [key]: null }))}">×</a></span>`).join(" ");
  const unpriced = report.unpriced_models.length
    ? `<p class="warn">No price for: ${report.unpriced_models.map((entry) => `${escapeHtml(entry.provider)}:${escapeHtml(entry.model)} (${num(entry.calls)} calls)`).join(", ")}. Add an <code>ai_model_price</code> entry to the config library.</p>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>AI usage (internal)</title>
<style>body{font:14px system-ui,sans-serif;margin:24px;color:#1d2433}table{border-collapse:collapse;margin-top:12px}td,th{padding:5px 10px;border-bottom:1px solid #e3e6ec;text-align:right;white-space:nowrap}
td:first-child,th:first-child,td.l{text-align:left}th{background:#f4f6f9;position:sticky;top:0}a{color:#2456c7;text-decoration:none}a.on{font-weight:700;text-decoration:underline}
small{color:#7a8194}.chip{background:#eef2fb;border-radius:10px;padding:2px 8px}.warn{color:#9a5b00}.tot td{font-weight:700;background:#fafbfc}form{display:inline}</style></head><body>
<h1>AI usage <small>internal: platform administrators only</small></h1>
<p>${escapeHtml(report.from.slice(0, 16).replace("T", " "))} to ${escapeHtml(report.to.slice(0, 16).replace("T", " "))} UTC ·
<a href="${escapeHtml(link({ days: "1", from: null, to: null }))}">1 day</a> · <a href="${escapeHtml(link({ days: "7", from: null, to: null }))}">7 days</a> ·
<a href="${escapeHtml(link({ days: "30", from: null, to: null }))}">30 days</a> · <a href="${escapeHtml(link({ days: "90", from: null, to: null }))}">90 days</a></p>
<p>Group by: ${groupLinks}</p>${active ? `<p>Only: ${active}</p>` : ""}${unpriced}
<table><tr>${report.group.map((group) => `<th>${escapeHtml(group)}</th>`).join("")}${head.map((label) => `<th>${label}</th>`).join("")}</tr>
<tr class="tot"><td class="l" colspan="${report.group.length}">All (${num(report.row_count)} groups)</td><td>${num(report.totals.calls)}</td><td>${num(report.totals.failed)}</td><td>${usd(report.totals.cost_usd)}</td>
<td>${num(report.totals.input_tokens)}</td><td>${num(report.totals.cached_input_tokens)}</td><td>${num(report.totals.output_tokens)}</td><td>${num(report.totals.images)}</td><td>${num(report.totals.files)}</td><td>${num(report.totals.audio_clips)}</td><td>${report.totals.unpriced_calls ? num(report.totals.unpriced_calls) : ""}</td></tr>
${rows}</table>
<p><small>Cost is computed from the counts with the config library's <code>ai_model_price</code> entries as they stand now. Photo search embeddings report no usage (pictures counted, text estimated); a voice session is counted, not timed. JSON: <a href="${escapeHtml(`../ai-usage${link({})}`)}">this table</a>, <a href="${escapeHtml(`calls${link({ group: null })}`)}">latest calls</a>.</small></p>
</body></html>`;
}

export const registerAiUsageApi: FastifyPluginAsync = async (app) => {
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof z.ZodError ? 400 : Number((error as { statusCode?: number }).statusCode) || 500;
    if (status >= 500) app.log.error({ err: error }, "AI usage report failed");
    return reply.code(status).send({ ok: false, error: status === 400 ? "invalid_query" : "ai_usage_error", message: status >= 500 ? "The AI usage report is unavailable." : (error as Error).message });
  });
  app.get("/", async (request) => {
    const report = await aiUsageReport(parseReportQuery(request.query));
    const names = report.group.includes("organization") ? await organizationNames(report.rows.map((row) => String(row.organization ?? ""))) : {};
    return { ok: true, ...report, organization_names: names };
  });
  app.get("/calls", async (request) => {
    const { from, to, filters, limit } = parseReportQuery({ ...(request.query as object), group: undefined }, 100);
    return { ok: true, from, to, filters, calls: await aiUsageCalls({ from, to, filters, limit: Math.min(limit, 1000) }) };
  });
  app.get("/report", async (request, reply) => {
    const report = await aiUsageReport(parseReportQuery(request.query));
    const names = await organizationNames([
      ...(report.group.includes("organization") ? report.rows.map((row) => String(row.organization ?? "")) : []),
      report.filters.organization_id || ""
    ]);
    return reply.header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store").send(reportPage(request, report, names));
  });
};
