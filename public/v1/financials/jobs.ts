/** Every job's money, one row each: what the Jobs screen and its export show. */
import type { ProjectMoney } from "./facts.js";
import { projectFigures } from "./figures.js";
import type { JOB_SORTS } from "./query.js";
import { page } from "./records.js";
import { dayIn, sum, text } from "./values.js";

export type JobRow = {
  id: string; project: { id: string; title: string; address: string }; party: { name: string; contact_id?: string } | null; branch_id: string;
  state: "open" | "closed"; window: { start: string; end: string; scheduled: boolean };
  contract_cents: number; collected_cents: number; owed_cents: number; overdue_cents: number; to_invoice_cents: number;
  /** Null, with `cost_known` false: nobody has recorded or planned a cost, so what it makes is not known either. */
  cost_cents: number | null; cost_to_date_cents: number | null; cost_known: boolean; profit_cents: number | null; margin: number | null;
  /** Kinds of cost with work listed and no price yet ("Materials"): the profit is high by them. */
  unpriced: string[];
  /** Under way with nothing planned: the cost is only what was spent until now. */
  so_far: boolean;
};
export type JobsQuery = { state?: "open" | "closed" | ""; result?: "profit" | "loss" | "unknown" | ""; scheduled?: boolean | null; from?: string; through?: string; q?: string; sort?: typeof JOB_SORTS[number]; dir?: "asc" | "desc"; limit?: number; cursor?: string };

/**
 * A job is finished when its project is closed, or when nothing is left of it: the work is behind it and all of its
 * money came and went. Few companies close a project, and one that is over must not stay among the open ones for good.
 */
export function jobRow(money: ProjectMoney, today: string): JobRow {
  const project = money.project!, figures = projectFigures(money, today), at = (value: string) => dayIn(value, money.timeZone);
  const settled = figures.contract_cents > 0 && figures.collected_cents > 0 && !figures.remaining_cents && !figures.to_pay_cents;
  const over = settled && (!project.window.scheduled || at(project.window.end) < today);
  return {
    id: project.id, project: { id: project.id, title: project.title, address: project.address }, party: project.customer || project.contact_id ? { name: project.customer, ...(project.contact_id ? { contact_id: project.contact_id } : {}) } : null, branch_id: project.branch_id,
    state: project.open && !over ? "open" : "closed", window: { start: at(project.window.start), end: at(project.window.end), scheduled: project.window.scheduled },
    contract_cents: figures.contract_cents, collected_cents: figures.collected_cents, owed_cents: figures.owed_cents, overdue_cents: figures.overdue_cents, to_invoice_cents: figures.to_invoice_cents,
    cost_cents: figures.cost_cents, cost_to_date_cents: figures.cost_to_date_cents, cost_known: figures.cost_known, profit_cents: figures.profit_cents, margin: figures.margin, unpriced: figures.unpriced.map((cost) => cost.label), so_far: figures.so_far
  };
}
const KEYS: Record<typeof JOB_SORTS[number], (row: JobRow) => string | number | null> = {
  name: (row) => row.project.title.toLowerCase(), start: (row) => row.window.start || null, end: (row) => row.window.end || null, contract: (row) => row.contract_cents, collected: (row) => row.collected_cents,
  owed: (row) => row.owed_cents, cost: (row) => row.cost_cents, profit: (row) => row.profit_cents, margin: (row) => row.margin
};
/** `from` and `through` keep the jobs whose dates touch the period. Totals are of every job that matches, not of the page. */
export function answerJobs(monies: ProjectMoney[], today: string, query: JobsQuery) {
  const words = text(query.q).toLowerCase().split(/\s+/).filter(Boolean);
  const wide = monies.filter((money) => money.project).map((money) => jobRow(money, today)).filter((row) => {
    const said = `${row.project.title}\n${row.project.address}\n${row.party?.name || ""}`.toLowerCase();
    return words.every((word) => said.includes(word)) && (query.scheduled == null || row.window.scheduled === query.scheduled)
      && (!query.from || (!!row.window.end && row.window.end >= query.from)) && (!query.through || (!!row.window.start && row.window.start <= query.through))
      && (!query.result || (query.result === "unknown" ? row.profit_cents == null : row.profit_cents != null && (query.result === "loss") === (row.profit_cents < 0)));
  });
  const rows = wide.filter((row) => !query.state || row.state === query.state), known = rows.filter((row) => row.cost_known), sort = query.sort || "start";
  const shown = page(rows, (row) => ({ key: KEYS[sort](row), id: row.id }), query.dir || (sort === "name" ? "asc" : "desc"), query.limit || 100, query.cursor), add = (of: (row: JobRow) => number) => sum(rows, of);
  return {
    items: shown.items, next_cursor: shown.next_cursor, count: rows.length,
    totals: {
      contract_cents: add((row) => row.contract_cents), collected_cents: add((row) => row.collected_cents), owed_cents: add((row) => row.owed_cents),
      // Of the jobs whose costs are known; `cost_unknown` says how many are not in it.
      cost_cents: known.length ? sum(known, (row) => row.cost_cents || 0) : null, profit_cents: known.length ? sum(known, (row) => row.profit_cents || 0) : null, cost_unknown: rows.length - known.length,
      /** Of the known ones, how many have something not priced. */
      unpriced: known.filter((row) => row.unpriced.length).length,
      /** And how many have only what was spent so far. */
      so_far: known.filter((row) => row.so_far).length
    },
    counts: { open: wide.filter((row) => row.state === "open").length, closed: wide.filter((row) => row.state === "closed").length }
  };
}
