import type { Obj } from "../contracts.js";
import { now } from "../storage.js";
import { clientFor, effectiveSettings, saveAccount } from "./connection.js";
import { QuickBooksError, requestIdFor, seedSampleCompany } from "./client.js";
import { badRequest } from "../../platform/errors.js";

// The company's own lists, read from QuickBooks for the setup screen: accounts, items, tax codes, payment methods,
// locations and classes. We read them and never change them; the one thing setup adds, only when a person asks for it,
// is the item sales tax lines are recorded to (`createTaxItem`, docs/architecture/quickbooks.md).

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

const TAX_ACCOUNT = "Sales Tax Collected", TAX_ITEM = "Sales Tax";
/**
 * Adds the item our sales tax lines are recorded to, for a company that has none, and chooses it. Tax collected is
 * owed, not earned, so the item points at a liability account of its own: QuickBooks keeps its agency accounts
 * ("... Payable") for tax it works out itself. A company that already has either keeps and uses it.
 */
export async function createTaxItem(org: string, account: Obj) {
  const client = await clientFor(org, account), key = text(account.id), day = now().slice(0, 10);
  try {
    const items = await client.query("Item", "Active = true");
    if (!items.some(i => ["Service", "NonInventory"].includes(text(i.Type)) && /sales tax/i.test(text(i.Name)))) {
      const named = (await client.query("Account", "Active = true")).find(a => text(a.Name).toLowerCase() === TAX_ACCOUNT.toLowerCase() && /liability/i.test(text(a.AccountType)));
      const liability = named || await client.create("Account", { Name: TAX_ACCOUNT, AccountType: "Other Current Liability", AccountSubType: "OtherCurrentLiabilities" }, requestIdFor("tax-account", org, key, day));
      await client.create("Item", { Name: TAX_ITEM, Type: "Service", IncomeAccountRef: { value: text(liability.Id) }, Taxable: false }, requestIdFor("tax-item", org, key, text(liability.Id), day));
    }
  } catch (error) {
    if (error instanceof QuickBooksError) throw badRequest("quickbooks_tax_item", `QuickBooks could not add the item: ${error.message}`.slice(0, 400));
    throw error;
  }
  return refreshReference(org, account);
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
      billsPaidFrom: text(accounts.billsPaidFrom) || text(accounts.expensesPaidFrom) || find(acc, a => a.type === "Bank"),
    },
    items: {
      sales: text(items.sales) || sales,
      tax: text(items.tax) || find(its, i => /sales tax/i.test(text(i.name))),
      estimates: text(items.estimates) || sales,
      writeOffs: text(items.writeOffs) || find(its, i => /write.?off|bad debt/i.test(text(i.name))),
      retainage: text(items.retainage) || find(its, i => /retain(age|er held)/i.test(text(i.name))),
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
  if (s.send.bills && !s.accounts.expensesPaidFrom) waiting.push({ kind: "receipts", message: "Choose the bank or credit card account receipts are paid from." });
  if (s.send.billPayments && !s.accounts.billsPaidFrom) waiting.push({ kind: "billPayments", message: "Choose the bank or credit card account supplier bills are paid from." });
  if (s.send.expenses && !s.accounts.expenses) waiting.push({ kind: "expenses", message: "Choose the cost account project expenses are recorded to." });
  if (s.send.expenses && !s.accounts.expensesPaidFrom) waiting.push({ kind: "expenses", message: "Choose the bank or credit card account project expenses are paid from." });
  return waiting;
}
