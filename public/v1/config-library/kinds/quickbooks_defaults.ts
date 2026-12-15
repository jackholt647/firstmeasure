import type { LibraryKind } from "../contracts.js";
import { QUICKBOOKS_DEFAULTS_ID, QUICKBOOKS_DEFAULTS_KIND, quickbooksDefaultsSchema, type QuickBooksDefaults } from "../../integrations/quickbooks/defaults.js";
import { documentType } from "../../documents/types/registry.js";

/**
 * What a QuickBooks Online connection does until the organization chooses otherwise (docs/architecture/quickbooks.md,
 * "Setup"): which kinds of record are sent, projects as sub-customers or not, tax as a line or QuickBooks' own, what
 * comes back, and which documents become estimates and when. One entry, `default`. The organization's own choices are
 * on its connection and always win; the items and accounts are guessed from the company's own lists instead.
 */
export const quickbooksDefaultsKind: LibraryKind<QuickBooksDefaults> = {
  kind: QUICKBOOKS_DEFAULTS_KIND,
  title: "QuickBooks defaults",
  description: "What a QuickBooks Online connection sends, and how, until the organization chooses otherwise.",
  idPattern: /^default$/,
  schema: quickbooksDefaultsSchema,
  titleOf: () => "QuickBooks connection defaults",
  validate(data, ctx) {
    const errors = ctx.id === QUICKBOOKS_DEFAULTS_ID ? [] : [`There is one QuickBooks defaults entry, ${QUICKBOOKS_DEFAULTS_ID}.`];
    for (const type of data.estimates.documentTypes) if (!documentType(type)) errors.push(`estimates.documentTypes: ${type} is not a document type.`);
    return errors;
  }
};
