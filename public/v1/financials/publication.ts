/**
 * The Financials reads as published data (docs/architecture/financials-app.md): what the assistant, outside agents,
 * widgets and custom code read. Each is the same function the app's own route calls, as the same person, so an answer in
 * a conversation is the figure on the screen. A project target reads that project only.
 */
import { z } from "zod";
import { registerDataProvider, type DataExport } from "../platform/publication/providers.js";
import type { AccessPolicy, PublicationContext, SourceRef } from "../platform/publication/contracts.js";
import { contentHash } from "../platform/publication/validation.js";
import { badRequest, forbidden } from "../platform/errors.js";
import { readDocument } from "../platform/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { zodToJsonSchema } from "zod-to-json-schema";
import * as reads from "./reads.js";
import { ATTENTION_KINDS, RECORD_STATES, RECORD_TYPES } from "./query.js";

const json = (schema: z.ZodTypeAny) => { const { $schema: _schema, ...rest } = zodToJsonSchema(schema, { $refStrategy: "none" }) as Record<string, unknown>; return rest; };
const text = z.string(), cents = z.number(), known = z.number().nullable(), open = (fields: Record<string, z.ZodTypeAny>) => z.object(fields).passthrough();
const project = open({ id: text, title: text }).nullable(), party = open({ name: text }).nullable();

const recordSchema = open({
  id: text, type: z.enum(RECORD_TYPES), direction: z.enum(["in", "out"]), title: text, number: text, party, project, date: text, due_date: text, days_late: cents, state: z.enum(RECORD_STATES),
  amount_cents: known, open_cents: cents, currency: text, can: z.array(text)
});
const recordsSchema = open({ records: z.array(recordSchema), next_cursor: text.nullable().optional(), count: cents, totals: open({ amount_cents: known, open_cents: known }) });
const detailSchema = open({ record: recordSchema, lines: z.array(open({})), allocations: z.array(open({})), history: z.array(open({})), files: z.array(open({})), links: z.array(open({})) });
const summarySchema = open({ today: text, figures: z.record(z.unknown()), used: z.record(z.boolean()), currency: text });
const attentionSchema = open({ total: cents, counts: z.record(cents), unavailable: z.array(text), items: z.array(open({ id: text, kind: z.enum(ATTENTION_KINDS), title: text, record_id: text, amount_cents: known, act: text })) });
const jobsSchema = open({ items: z.array(open({ id: text, project, contract_cents: cents, collected_cents: cents, owed_cents: cents, cost_cents: known, profit_cents: known, margin: known })), next_cursor: text.nullable().optional(), count: cents, totals: open({}) });

type Read = { description: string; schema: z.ZodTypeAny; args: z.AnyZodObject; scopes: AccessPolicy["scopes"]; read: (auth: PlatformAuthContext, args: never, ref: SourceRef) => Promise<unknown> };
const READS: Record<string, Read> = {
  records: {
    description: "Money records, one row each: invoices, amounts to invoice (`scheduled`), payments, refunds, credits and write-offs, payouts and card disputes coming in; bills, expenses and receipts going out. This is the list the Financials app shows: read it for who owes money, what is due or overdue, what was paid, spent or not yet invoiced. Filter by `direction`, `types` and `states` (lists), `q`, `from`, `through` (with `date_field` due for due dates), `party`, `category`; `sort` and `dir` order it. `totals` count every match, not only the page; an amount there is null when the rows are different kinds of money that do not add up (an invoice and its payment). Amounts are cents; what lowers a list is negative; `amount_cents` null is not known yet, never zero. `open_cents` is what is still owed. `can` names what may be done with that record now. `financing` is a customer's loan (opened, submitted, funded, check, paid): it has no amount, and a funded one is money the customer has, never money received. For the company, or one project with a project target.",
    schema: recordsSchema, args: reads.recordsArgs, scopes: ["organization", "project"], read: (auth, args) => reads.readRecords(auth, args)
  },
  record: {
    description: "One money record in full: target.id is its `id` from financials.records, such as invoice:inv_123. Its lines, what paid it or what it paid (`allocations`), its history (sent, opened, reminded, paid, QuickBooks), files and related records, with what can be done with it (`record.can`). A customer's loan (financing:...) adds `financing`: when it was opened, applied for and funded, who said so, and `owed_cents` the project still owes; `record.next_id` is the invoice or scheduled payment to ask the customer for.",
    schema: detailSchema, args: reads.recordDetailArgs, scopes: ["organization", "project"],
    read: async (auth, args, ref) => {
      if (!ref.target.id) throw badRequest("financial_record_required", "Choose the money record.");
      const detail = await reads.readRecordDetail(auth, ref.target.id, args);
      if (ref.target.scope === "project" && detail.record.project?.id !== ref.target.projectId) throw forbidden("financials_project_denied", "This record belongs to another project.");
      return detail;
    }
  },
  summary: {
    description: "The figures at the top of Financials, in cents. For the company: owed_cents and overdue_cents (what customers owe), to_pay_cents and to_pay_overdue_cents (bills), cash_cents now and cash_projected_cents on cash_projected_on, and collected, spent and profit for `from`..`through`. With a project target: contract, collected, owed, to invoice, cost planned and to date, profit expected and to date, `costs` by kind and `next_due`; `financing` lists the customer's loans and how far each got. Null is not known (`cash_unknown` says why), never zero. Say these figures as they are: do not add records up yourself.",
    schema: summarySchema, args: reads.summaryArgs, scopes: ["organization", "project"], read: (auth, args) => reads.readSummary(auth, args)
  },
  attention: {
    description: `Everything about money that waits on a person, worst first: read this first when asked what needs doing in Financials. Kinds: ${ATTENTION_KINDS.join(", ")}. Each item names its record (\`record_id\`) and the action that settles it (\`act\`). A kind in \`unavailable\` could not be read: say so, it does not mean none. financing_funded is a customer's loan that came through and nobody has asked for the money since: send the invoice, or invoice what is next. financing_check is one the lender took back: ask the customer. For the company, or one project with a project target.`,
    schema: attentionSchema, args: reads.attentionArgs, scopes: ["organization", "project"], read: (auth, args) => reads.readAttentionList(auth, args)
  },
  jobs: {
    description: "What each project makes: contract, collected, owed, to invoice, cost, profit and margin, with totals over every match. `result` loss finds the ones losing money, unknown the ones with no cost entered; `state` open, or closed (closed out, or over with everything paid); `sort` profit, margin, owed, collected, cost, contract, start or name. A cost or profit that is null is not known, never zero.",
    schema: jobsSchema, args: reads.jobsArgs, scopes: ["organization"], read: (auth, args) => reads.readJobs(auth, args)
  },
  cash_flow: {
    description: "Money in and out by day over `from`..`through`, past and expected, with the bank balance where a balance to start from is set: the cash chart of Financials.",
    schema: open({}), args: reads.cashFlowArgs, scopes: ["organization", "project"], read: (auth, args) => reads.readCashFlow(auth, args)
  }
};

let registered = false;
export function registerFinancialsPublication() {
  if (registered) return;
  registered = true;
  const exports: Record<string, DataExport> = {};
  for (const [name, entry] of Object.entries(READS)) {
    // A filter with a wrong name is refused, not ignored: an answer to another question would be taken for this one.
    const args = entry.args.strict();
    const load = async (ctx: PublicationContext, ref: SourceRef) => {
      if (!ctx.auth) throw forbidden("financials_principal", "A current authorized user is required.");
      const parsed = args.safeParse(ref.args || {});
      if (!parsed.success) throw badRequest("financials_args_invalid", parsed.error.issues.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`).join("; "));
      const given = parsed.data as Record<string, unknown>, projectId = ref.target.scope === "project" ? ref.target.projectId! : "";
      if (projectId && given.project_id && given.project_id !== projectId) throw forbidden("financials_project_denied", "The filters cannot name another project than the target.");
      return entry.read(ctx.auth, (projectId && name !== "record" ? { ...given, project_id: projectId } : given) as never, ref);
    };
    exports[name] = {
      description: entry.description, schema: json(entry.schema), schemaVersion: "2", argsSchema: json(args), units: { amount_cents: "currency minor units", open_cents: "currency minor units" },
      access: {
        scopes: entry.scopes, permissions: ["view_financials"], scopedPermissions: true, capabilities: ["platform.money"],
        authorize: async (ctx, target) => { if (!ctx.auth) throw forbidden("financials_principal", "A current authorized user is required."); if (target.scope === "project") await readDocument(ctx.organizationId, "projects", target.projectId!); }
      },
      read: async (ctx, ref) => { const value = JSON.parse(JSON.stringify(await load(ctx, ref))); return { value, revision: contentHash(value), provenance: { domain: "financials", viewerUserId: ctx.auth?.userId || "" } }; },
      authorizeSnapshot: (ctx, _ref, result) => { if ((result.provenance as Record<string, unknown>).viewerUserId !== ctx.auth?.userId) throw forbidden("financials_snapshot_subject", "These figures were read by someone else, who may see other projects."); }
    };
  }
  registerDataProvider({ id: "financials", version: "1", apps: ["financials"], exports });
}
