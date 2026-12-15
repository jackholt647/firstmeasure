import type { Obj } from "../contracts.js";
import { now } from "../storage.js";
import { clientFor, effectiveSettings, saveAccount } from "./connection.js";
import { seedSampleCompany } from "./client.js";

// The company's own lists, read from QuickBooks for the setup screen: accounts, items, tax codes, payment methods,
// locations and classes. We read them; we never create or change them (docs/architecture/quickbooks.md).

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

export async function refreshReference(org: string, account: Obj) {
  // A sample company made before a list was added to it gets the new rows (seeding never changes an existing row).
  if (account.mode === "sample") await seedSampleCompany(org, text(account.id));
  const client = await clientFor(org, account);
  const safe = async (entity: string) => client.query(entity, "Active = true").catch(() => []);
  const [accounts, items, taxCodes, methods, departments, classes] = await Promise.all(["Account", "Item", "TaxCode", "PaymentMethod", "Department", "Class"].map(safe));
  const reference = {
    at: now(),
    accounts: accounts!.map(a => ({ id: text(a.Id), name: text(a.FullyQualifiedName || a.Name), type: text(a.AccountType), subType: text(a.AccountSubType) })),
    items: items!.filter(i => ["Service", "NonInventory", "Inventory"].includes(text(i.Type))).map(i => ({ id: text(i.Id), name: text(i.FullyQualifiedName || i.Name), type: text(i.Type), sku: text(i.Sku) })),
    taxCodes: taxCodes!.map(t => ({ id: text(t.Id), name: text(t.Name), taxable: t.Taxable === true })),
    paymentMethods: methods!.map(m => ({ id: text(m.Id), name: text(m.Name), type: text(m.Type) })),
    locations: departments!.map(d => ({ id: text(d.Id), name: text(d.FullyQualifiedName || d.Name) })),
    classes: classes!.map(c => ({ id: text(c.Id), name: text(c.FullyQualifiedName || c.Name) })),
  };
  return saveAccount(org, account, { reference, settings: { ...object(account.settings), ...suggestedSettings(account, reference) } });
}

/** First guesses for the choices still unset, from the names and types QuickBooks itself uses. Never overwrites a choice. */
function suggestedSettings(account: Obj, reference: Obj) {
  const current = object(account.settings), accounts = object(current.accounts), items = object(current.items);
  const find = (list: Obj[], test: (row: Obj) => boolean) => text(list.find(test)?.id);
  const acc = reference.accounts as Obj[], its = reference.items as Obj[];
  const cogs = (a: Obj) => a.type === "Cost of Goods Sold";
  const sales = find(its, i => i.type === "Service" && /^services?$/i.test(text(i.name))) || find(its, i => i.type === "Service");
  // What materials cost a job: QuickBooks' own "Supplies & Materials - COGS", then any cost of goods sold account
  // named for materials, then any expense account named for them.
  const materials = find(acc, a => cogs(a) && a.subType === "SuppliesMaterialsCogs") || find(acc, a => cogs(a) && /material|suppl/i.test(text(a.name)))
    || find(acc, a => a.type === "Expense" && /material|suppl/i.test(text(a.name))) || find(acc, cogs);
  // Other costs of a job: a cost of goods sold account named for job costs or other costs, then any.
  const jobCosts = find(acc, a => cogs(a) && /job|other/i.test(text(a.name))) || find(acc, a => cogs(a) && a.subType === "OtherCostsOfServiceCos") || find(acc, cogs)
    || find(acc, a => a.type === "Expense" && /job/i.test(text(a.name)));
  return {
    accounts: {
      deposit: text(accounts.deposit) || find(acc, a => a.subType === "UndepositedFunds"),
      bank: text(accounts.bank) || find(acc, a => a.type === "Bank"),
      fees: text(accounts.fees) || find(acc, a => a.subType === "BankCharges") || find(acc, a => a.type === "Expense" && /fee|bank|merchant/i.test(text(a.name))),
      refunds: text(accounts.refunds) || find(acc, a => a.type === "Bank"),
      purchaseOrders: text(accounts.purchaseOrders) || materials,
      bills: text(accounts.bills) || materials,
      expenses: text(accounts.expenses) || jobCosts,
      expensesPaidFrom: text(accounts.expensesPaidFrom) || find(acc, a => a.type === "Bank"),
    },
    items: {
      sales: text(items.sales) || sales,
      tax: text(items.tax) || find(its, i => /sales tax/i.test(text(i.name))),
      estimates: text(items.estimates) || sales,
    },
  };
}

/** What must be chosen before anything is sent, in the order the setup screen asks. Empty when ready. */
export function setupProblems(account: Obj): string[] {
  const s = effectiveSettings(account), problems: string[] = [];
  if (s.send.invoices && !s.items.sales) problems.push("Choose the QuickBooks item invoice lines are recorded to.");
  if (s.send.invoices && s.tax === "line" && !s.items.tax) problems.push("Choose the QuickBooks item that sales tax lines are recorded to.");
  if (s.send.payments && !s.accounts.deposit) problems.push("Choose the account payments are deposited to (usually Undeposited Funds).");
  if (s.send.deposits && !s.accounts.bank) problems.push("Choose the bank account processor payouts arrive in.");
  if (s.send.deposits && !s.accounts.fees) problems.push("Choose the expense account processing fees are recorded to.");
  if (s.send.refunds && !s.accounts.refunds) problems.push("Choose the account refunds are paid from.");
  return problems;
}

/**
 * Cost-side records waiting on a choice: they are not sent until it is made, and nothing else waits on them, so a
 * connection that was sending before the cost side existed keeps sending (docs/architecture/quickbooks.md).
 */
export function waitingChoices(account: Obj): Array<{ kind: string; message: string }> {
  const s = effectiveSettings(account), waiting: Array<{ kind: string; message: string }> = [];
  if (s.send.estimates && !s.items.estimates) waiting.push({ kind: "estimates", message: "Choose the QuickBooks item estimate lines are recorded to." });
  if (s.send.estimates && !s.estimates.documentTypes.length) waiting.push({ kind: "estimates", message: "Choose which documents are estimates." });
  if (s.send.purchaseOrders && !s.accounts.purchaseOrders) waiting.push({ kind: "purchaseOrders", message: "Choose the cost account purchase orders are recorded to." });
  if (s.send.bills && !s.accounts.bills) waiting.push({ kind: "bills", message: "Choose the cost account supplier bills are recorded to." });
  if (s.send.expenses && !s.accounts.expenses) waiting.push({ kind: "expenses", message: "Choose the cost account project expenses are recorded to." });
  if (s.send.expenses && !s.accounts.expensesPaidFrom) waiting.push({ kind: "expenses", message: "Choose the bank or credit card account project expenses are paid from." });
  return waiting;
}
