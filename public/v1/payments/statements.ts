import { createHash } from "node:crypto";

import { renderTemplatedArtifact } from "../documents/artifacts.js";
import { sendOrganizationTransactionalEmail } from "../email/organization_outbound.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, notFound } from "../platform/errors.js";
import { listDocuments, readDocument, readOrganization, type JsonObject } from "../platform/storage.js";
import { cents, day, list, object, text, view } from "./project_money.js";
import { readReceivables, type Charge } from "./receivable_lines.js";
import { PAYMENT_INVOICE_COLLECTION, recordPaymentEvent } from "./storage.js";

/**
 * A customer's statement (docs/architecture/payments.md, "Statements"): what was charged, paid, refunded and credited
 * over a period, for one project or for everything billed to one contact, and how old what is still owed is.
 */
export type StatementTarget = { project_id?: string; contact_id?: string; from?: string; through?: string };
type Line = { date: string; type: string; id: string; label: string; detail: string; project_id: string; charge_cents: number; credit_cents: number; balance_cents: number };

const agingKey = (days: number) => days <= 0 ? "current" : days <= 30 ? "days_1_30" : days <= 60 ? "days_31_60" : days <= 90 ? "days_61_90" : "days_over_90";
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value / 100);
const shortDate = (value: string) => value ? new Date(`${value}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }) : "";
const escapeHtml = (value: unknown) => text(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function projectCustomer(project: JsonObject) {
  const contacts = list(project.contacts).map(object), customer = object(project.customer);
  const primary = object(contacts.find((contact) => contact.primary === true || text(contact.role).toLowerCase() === "primary") || contacts[0]);
  return {
    contact_id: text(primary.contact_id || primary.id || customer.contact_id || customer.id || project.primary_contact_id),
    name: text(primary.name || customer.name || project.customer_name) || "Customer",
    email: text(primary.email || customer.email || project.customer_email).toLowerCase(),
    address: text(primary.address || customer.address || project.address)
  };
}

/** The projects a statement covers and who it is for. A contact's are those they are the customer of, or were billed for. */
async function statementScope(orgId: string, target: StatementTarget, sees: (branchId: unknown) => boolean) {
  const projectId = text(target.project_id), contactId = text(target.contact_id);
  if (!!projectId === !!contactId) throw badRequest("statement_target_required", "Choose a project or a contact.");
  if (projectId) {
    const document = await readDocument(orgId, "projects", projectId).catch(() => null), project = object(object(document).data);
    if (!document || !sees(project.branch_id)) throw notFound("project_not_found", "Project was not found.");
    return { projects: new Map<string, JsonObject>([[projectId, { ...project, id: projectId }]]), customer: projectCustomer(project), branchId: text(project.branch_id) || "default" };
  }
  const { resolveContactId } = await import("../contacts/records.js");
  const resolved = await resolveContactId(orgId, contactId).catch(() => contactId) || contactId;
  const [projects, invoices] = await Promise.all([listDocuments(orgId, "projects"), listDocuments(orgId, PAYMENT_INVOICE_COLLECTION)]);
  const billed = new Set(invoices.map(view).filter((invoice) => text(invoice.status) !== "void" && [contactId, resolved].includes(text(object(invoice.customer).contact_id || object(invoice.customer).id))).map((invoice) => text(invoice.project_id)));
  const found = projects.map(view).filter((project) => sees(project.branch_id) && (billed.has(text(project.id)) || [contactId, resolved].includes(projectCustomer(project).contact_id)));
  const own = found.find((project) => [contactId, resolved].includes(projectCustomer(project).contact_id));
  if (!found.length) throw notFound("statement_empty", "This contact has no projects to put on a statement.");
  const invoice = invoices.map(view).find((item) => [contactId, resolved].includes(text(object(item.customer).contact_id || object(item.customer).id)));
  const customer = own ? projectCustomer(own) : { contact_id: resolved, name: text(object(invoice?.customer).name) || "Customer", email: text(object(invoice?.customer).email).toLowerCase(), address: text(object(invoice?.customer).address) };
  return { projects: new Map(found.map((project) => [text(project.id), project])), customer, branchId: text((own || found[0])!.branch_id) || "default" };
}

const openAsOf = (charge: Charge, through: string) => Math.max(0, charge.amount_cents - charge.settlements.filter((row) => row.date <= through).reduce((sum, row) => sum + row.amount_cents, 0));

export async function customerStatement(orgId: string, target: StatementTarget, sees: (branchId: unknown) => boolean = () => true) {
  const { projects, customer, branchId } = await statementScope(orgId, target, sees);
  const { charges, movements, today } = await readReceivables(orgId, (projectId) => projects.has(projectId));
  const from = day(target.from), through = day(target.through) || today;
  if ((text(target.from) && !from) || (text(target.through) && !day(target.through)) || (from && from > through)) throw badRequest("statement_period_invalid", "Choose a start date on or before the end date.");
  const title = (projectId: string) => text(projects.get(projectId)?.title) || text(projects.get(projectId)?.address) || "Project";
  const words: Record<string, string> = { payment: "Payment", refund: "Refund", credit: "Credit", writeoff: "Adjustment" };
  const rows = [
    ...charges.map((charge) => ({
      date: charge.date, type: charge.type as string, id: charge.id, project_id: charge.project_id,
      label: charge.type === "invoice" ? `Invoice ${charge.label}` : charge.label,
      detail: charge.retained_cents > 0 ? `Without ${money(charge.retained_cents)} retainage` : "", charge_cents: charge.amount_cents, credit_cents: 0
    })),
    ...movements.map((item) => ({
      date: item.date, type: item.type as string, id: item.id, project_id: item.project_id, label: words[item.type]!, detail: item.method.charAt(0).toUpperCase() + item.method.slice(1),
      charge_cents: item.type === "refund" ? item.amount_cents : 0, credit_cents: item.type === "refund" ? 0 : item.amount_cents
    }))
  ].filter((row) => row.date <= through && (row.charge_cents || row.credit_cents)).sort((a, b) => a.date.localeCompare(b.date) || Number(a.credit_cents > 0) - Number(b.credit_cents > 0) || a.id.localeCompare(b.id));
  let balance = rows.filter((row) => from && row.date < from).reduce((sum, row) => sum + row.charge_cents - row.credit_cents, 0);
  const opening = balance;
  const lines: Line[] = rows.filter((row) => !from || row.date >= from).map((row) => ({ ...row, detail: [projects.size > 1 ? title(row.project_id) : "", row.detail].filter(Boolean).join(" · "), balance_cents: balance += row.charge_cents - row.credit_cents }));
  const total = (types: string[], key: "charge_cents" | "credit_cents") => lines.filter((line) => types.includes(line.type)).reduce((sum, line) => sum + line[key], 0);
  const aging = { current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_over_90: 0 };
  const open = charges.filter((charge) => charge.date <= through).map((charge) => ({ charge, open: openAsOf(charge, through) })).filter((row) => row.open > 0);
  for (const row of open) aging[agingKey(daysBetween(row.charge.due_date || row.charge.date, through)) as keyof typeof aging] += row.open;
  const owed = open.reduce((sum, row) => sum + row.open, 0);
  const upTo = charges.filter((charge) => charge.date <= through);
  const held = upTo.reduce((sum, charge) => sum + charge.retained_cents, 0)
    - upTo.filter((charge) => list(charge.invoice?.obligation_ids).some((id) => text(id).startsWith("payment_obligation_retainage_"))).reduce((sum, charge) => sum + charge.amount_cents, 0);
  return {
    target: text(target.project_id) ? { type: "project", id: text(target.project_id) } : { type: "contact", id: text(target.contact_id) },
    customer, branch_id: branchId, projects: [...projects.values()].map((project) => ({ id: text(project.id), title: title(text(project.id)), address: text(project.address) })),
    from, through, currency: "USD", opening_balance_cents: opening, lines,
    totals: {
      charged_cents: total(["invoice", "payment_due"], "charge_cents"), paid_cents: total(["payment"], "credit_cents"),
      refunded_cents: total(["refund"], "charge_cents"), credited_cents: total(["credit", "writeoff"], "credit_cents")
    },
    closing_balance_cents: balance, aging,
    // Money and credits not used on anything yet: what is owed less this is the closing balance.
    unapplied_cents: Math.max(0, owed - balance), retained_cents: Math.max(0, held),
    open_items: open.map(({ charge, open: amount }) => ({ type: charge.type, id: charge.id, label: charge.type === "invoice" ? `Invoice ${charge.label}` : charge.label, project_id: charge.project_id, due_date: charge.due_date, open_cents: amount, days_past_due: Math.max(0, daysBetween(charge.due_date || charge.date, through)) }))
  };
}
export type CustomerStatement = Awaited<ReturnType<typeof customerStatement>>;

export async function renderStatementPdf(orgId: string, statement: CustomerStatement, actorUserId: string) {
  const key = createHash("sha256").update(`${statement.target.type}\u0000${statement.target.id}`).digest("hex").slice(0, 24);
  const projectId = statement.projects.length === 1 ? statement.projects[0]!.id : "";
  const rendered = await renderTemplatedArtifact({
    orgId, documentId: `doc_customer_statement_${key}`, documentType: "customer_statement", templateId: "tpl_customer_statement_default",
    projectId, branchId: statement.branch_id, actorUserId, title: `Statement ${shortDate(statement.through)}`, fileName: `statement-${statement.through}.pdf`,
    params: {
      customer: statement.customer, project: statement.projects.length === 1 ? statement.projects[0] : { title: `${statement.projects.length} projects`, address: "" },
      period: statement.from ? `${shortDate(statement.from)} to ${shortDate(statement.through)}` : `Through ${shortDate(statement.through)}`,
      through: statement.through, closing_balance_cents: statement.closing_balance_cents,
      lines: [
        ...(statement.from ? [{ date: shortDate(statement.from), label: "Opening balance", detail: "", amount: "", balance: money(statement.opening_balance_cents) }] : []),
        ...statement.lines.map((line) => ({ date: shortDate(line.date), label: line.label, detail: line.detail, amount: money(line.charge_cents - line.credit_cents), balance: money(line.balance_cents) }))
      ],
      aging: statement.aging, retained_cents: statement.retained_cents
    },
    metadata: { source_system: "payments", customer_statement: true }
  });
  return { bytes: rendered.bytes, fileName: rendered.fileName, contentType: "application/pdf" };
}

/** Emails the statement, with its PDF, to the customer or to the address given. */
export async function emailStatement(orgId: string, statement: CustomerStatement, input: { recipient?: string; subject?: string; message?: string; request_id?: string }, ctx: PlatformAuthContext) {
  const recipient = text(input.recipient || statement.customer.email).toLowerCase();
  if (!recipient) throw badRequest("statement_email_required", "This customer has no email address.");
  const pdf = await renderStatementPdf(orgId, statement, ctx.userId), organization = object(await readOrganization(orgId).catch(() => ({})));
  const company = text(organization.name) || "Company";
  const message = text(input.message) || `Your statement through ${shortDate(statement.through)} is attached. Balance: ${money(statement.closing_balance_cents)}.`;
  const sent = await sendOrganizationTransactionalEmail({
    organizationId: orgId, branchId: statement.branch_id, to: recipient, subject: text(input.subject) || `Statement from ${company}`,
    textBody: message, htmlBody: message.split(/\n{2,}/).map((part) => `<p>${escapeHtml(part).replace(/\n/g, "<br>")}</p>`).join(""),
    purpose: "billing", ...(statement.projects.length === 1 ? { projectId: statement.projects[0]!.id } : {}), tags: ["customer-statement"],
    source: { type: "user", id: "statement_delivery", user_id: ctx.userId }, metadata: { statement_target: `${statement.target.type}:${statement.target.id}`, through: statement.through },
    ...(text(input.request_id) ? { idempotencyKey: `statement_email:${statement.target.id}:${text(input.request_id)}` } : {}),
    attachments: [{ name: pdf.fileName, content: pdf.bytes, contentType: pdf.contentType }]
  }, ctx);
  await recordPaymentEvent(orgId, "statement.emailed", { project_id: statement.projects.length === 1 ? statement.projects[0]!.id : "", contact_id: statement.customer.contact_id, recipient, sent: sent.ok === true, from: statement.from, through: statement.through }, ctx);
  return { sent: sent.ok === true, recipient, statement };
}
