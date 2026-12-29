/**
 * Money records are named by type and id where they are listed (`invoice:inv_1`, financials/records.ts) and by the id
 * alone where they are changed. Whoever reads the list and then acts, the assistant above all, gives back what it read,
 * so the actions of these domains take both.
 */
const DOMAINS = new Set(["payments", "receipts"]);
const NAMED = /^(?:invoice|scheduled|payment|refund|credit|payout|dispute|bill|expense|receipt):(.+)$/;
const plain = (value: unknown): unknown => (typeof value === "string" ? value.trim().replace(NAMED, "$1") : Array.isArray(value) ? value.map((item) => (typeof item === "string" ? plain(item) : withPlainIds(item))) : withPlainIds(value));

function withPlainIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withPlainIds);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "id" || /_ids?$/.test(key) ? plain(item) : withPlainIds(item)]));
}

export const takesNamedRecords = (domain: string) => DOMAINS.has(domain);
export const plainRecordIds = <T>(value: T): T => withPlainIds(value) as T;
