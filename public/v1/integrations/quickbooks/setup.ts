import type { Obj } from "../contracts.js";
import { now } from "../storage.js";
import { clientFor, effectiveSettings, saveAccount } from "./connection.js";

// The company's own lists, read from QuickBooks for the setup screen: accounts, items, tax codes, payment methods,
// locations and classes. We read them; we never create or change them (docs/architecture/quickbooks.md).

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};

export async function refreshReference(org: string, account: Obj) {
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
  return {
    accounts: {
      deposit: text(accounts.deposit) || find(acc, a => a.subType === "UndepositedFunds"),
      bank: text(accounts.bank) || find(acc, a => a.type === "Bank"),
      fees: text(accounts.fees) || find(acc, a => a.subType === "BankCharges") || find(acc, a => a.type === "Expense" && /fee|bank|merchant/i.test(text(a.name))),
      refunds: text(accounts.refunds) || find(acc, a => a.type === "Bank"),
    },
    items: {
      sales: text(items.sales) || find(its, i => i.type === "Service" && /^services?$/i.test(text(i.name))) || find(its, i => i.type === "Service"),
      tax: text(items.tax) || find(its, i => /sales tax/i.test(text(i.name))),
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
