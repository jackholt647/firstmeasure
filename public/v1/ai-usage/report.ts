import { aiUsageStore, flushAiUsage } from "./ledger.js";
import { costOf, priceFor, priceTable } from "./prices.js";

/**
 * The internal AI usage report (docs/architecture/ai-usage.md): calls, counts and cost over a time range, grouped by
 * any of organization, person, app, purpose, model, modality, provider and day, with filters on the same. Counts are
 * summed in the database per group and model (and per long-context tier, the one price that depends on a single
 * call's size), then priced here.
 */
export const GROUPS = {
  organization: "organization_id",
  user: "user_id",
  app: "app",
  purpose: "purpose",
  model: "model",
  modality: "modality",
  provider: "provider",
  endpoint: "endpoint",
  day: "substr(created_at,1,10)",
  month: "substr(created_at,1,7)"
} as const;
export type GroupKey = keyof typeof GROUPS;
export const FILTERS = ["organization_id", "user_id", "app", "purpose", "model", "modality", "provider", "endpoint"] as const;
export type ReportQuery = { from: string; to: string; group: GroupKey[]; filters: Partial<Record<(typeof FILTERS)[number], string>>; limit: number };

const SUMS = ["input_tokens", "cached_input_tokens", "audio_input_tokens", "image_input_tokens", "output_tokens", "reasoning_tokens",
  "audio_output_tokens", "image_output_tokens", "images", "files", "audio_clips", "audio_seconds", "units"] as const;
type Sums = Record<(typeof SUMS)[number], number>;
export type ReportRow = Record<string, string | number | null> & Sums & { calls: number; failed: number; estimated: number; cost_usd: number; unpriced_calls: number };

const zero = (): Sums => Object.fromEntries(SUMS.map((key) => [key, 0])) as Sums;

export async function aiUsageReport(query: ReportQuery) {
  await flushAiUsage();
  const table = priceTable();
  const thresholds = [...new Set(table.map((entry) => entry.price.long_context?.above_input_tokens).filter((value): value is number => !!value))].sort((a, b) => a - b);
  const tier = thresholds.length ? thresholds.map((value) => `CASE WHEN input_tokens > ${Math.floor(value)} THEN 1 ELSE 0 END`).join(" + ") : "0";
  const groups = query.group.length ? query.group : (["organization"] as GroupKey[]);
  const keys = groups.map((group, index) => `${GROUPS[group]} AS g${index}`);
  const where = ["created_at >= ?", "created_at < ?"];
  const values: string[] = [query.from, query.to];
  for (const filter of FILTERS) {
    const value = query.filters[filter];
    if (value === undefined) continue;
    where.push(`${filter} = ?`);
    values.push(value);
  }
  const sql = `SELECT ${[...keys, "provider AS p", "model AS m", `${tier} AS tier`,
    "COUNT(*) AS calls", "SUM(CASE WHEN ok = 1 THEN 0 ELSE 1 END) AS failed", "SUM(estimated) AS estimated",
    ...SUMS.map((key) => `SUM(${key}) AS ${key}`)].join(", ")}
    FROM platform_ai_usage_events WHERE ${where.join(" AND ")}
    GROUP BY ${[...groups.map((_, index) => `g${index}`), "p", "m", "tier"].join(", ")}`;
  const raw = await aiUsageStore().prepare(sql).all(...values);

  const merged = new Map<string, ReportRow>();
  const totals: ReportRow = { calls: 0, failed: 0, estimated: 0, cost_usd: 0, unpriced_calls: 0, ...zero() } as ReportRow;
  const unpriced = new Map<string, { provider: string; model: string; calls: number }>();
  for (const row of raw) {
    const sums = zero();
    for (const key of SUMS) sums[key] = Number(row[key] || 0);
    const calls = Number(row.calls || 0);
    const provider = String(row.p), model = String(row.m);
    const entry = priceFor(table, provider, model);
    const threshold = entry?.price.long_context?.above_input_tokens;
    // A row's tier is how many of the table's thresholds its calls passed; long when this model's own one was passed.
    const long = threshold !== undefined && Number(row.tier || 0) > thresholds.indexOf(threshold);
    const cost = entry ? costOf(entry.price, sums, long) : null;
    const usd = cost ?? 0;
    const priced = cost !== null;
    if (!priced) {
      const key = `${provider}:${model}`;
      unpriced.set(key, { provider, model, calls: (unpriced.get(key)?.calls || 0) + calls });
    }
    const key = groups.map((_, index) => String(row[`g${index}`] ?? "")).join("\u0000");
    const target = merged.get(key) || (() => {
      const created = { calls: 0, failed: 0, estimated: 0, cost_usd: 0, unpriced_calls: 0, ...zero() } as ReportRow;
      groups.forEach((group, index) => { created[group] = String(row[`g${index}`] ?? ""); });
      merged.set(key, created);
      return created;
    })();
    for (const bucket of [target, totals]) {
      bucket.calls += calls;
      bucket.failed += Number(row.failed || 0);
      bucket.estimated += Number(row.estimated || 0);
      bucket.cost_usd += usd;
      if (!priced) bucket.unpriced_calls += calls;
      for (const sum of SUMS) bucket[sum] += sums[sum];
    }
  }
  const rows = [...merged.values()].sort((a, b) => b.cost_usd - a.cost_usd || b.calls - a.calls);
  return {
    from: query.from,
    to: query.to,
    group: groups,
    filters: query.filters,
    totals,
    rows: rows.slice(0, query.limit),
    row_count: rows.length,
    unpriced_models: [...unpriced.values()].sort((a, b) => b.calls - a.calls),
    prices: table.map((entry) => ({ id: entry.id, models: entry.price.models, checked_on: entry.price.checked_on }))
  };
}

/** The latest calls matching the filters, newest first, priced one by one. */
export async function aiUsageCalls(query: Omit<ReportQuery, "group">) {
  await flushAiUsage();
  const table = priceTable();
  const where = ["created_at >= ?", "created_at < ?"];
  const values: Array<string | number> = [query.from, query.to];
  for (const filter of FILTERS) {
    const value = query.filters[filter];
    if (value === undefined) continue;
    where.push(`${filter} = ?`);
    values.push(value);
  }
  const rows = await aiUsageStore().prepare(`SELECT * FROM platform_ai_usage_events WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...values, query.limit);
  return rows.map((row) => {
    const counts = Object.fromEntries(SUMS.map((key) => [key, Number(row[key] || 0)])) as Sums;
    const entry = priceFor(table, String(row.provider), String(row.model));
    return { ...row, ...counts, cost_usd: entry ? costOf(entry.price, counts) : null };
  });
}
