// Resubscribing someone who opted out of texts (GP-745; docs/architecture/sms-compliance.md, "Resubscribing").
//
// The customer texting START is the ordinary way back. While `comms.sms_resubscribe` is on, a person here may also put
// a number back by confirming that the customer gave permission: the document below is what they confirm, in the words
// that are stored. With the flag off nothing here can lift a STOP. Nothing automatic, and no assistant, may call this.
//
// It clears FirstMate's own list only. Telnyx blocks a number that texted STOP by itself and lifts that for START alone
// (it has no way for a sender to lift it), so `carrier_block` says when texts will still be refused.

import { createHash } from "node:crypto";
import { conflict, forbidden } from "../platform/errors.js";
import { isCapabilityEnabled } from "../platform/capabilities.js";
import { readOrganization } from "../platform/storage.js";
import { RESUBSCRIBE_SOURCE, markFirstNoticeDue, readSmsConsent, readSmsConsentsFor, upsertSmsConsent, withCommunicationsTransaction, type CommunicationsJson as Json } from "./communications_storage.js";
import { RESUBSCRIBE_METHODS } from "./schemas.js";
import { RESUBSCRIBE_CAPABILITY, carrierBlocks, optOutSource, type SmsStatus } from "./opt_out.js";

const clean = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};

/** Raised when the statements change: a stored confirmation always says which words it was. */
export const SMS_RESUBSCRIBE_VERSION = "2026-12-30";
export type ResubscribeMethod = typeof RESUBSCRIBE_METHODS[number];

const STATEMENTS = (business: string) => [
  { id: "permission", text: `After opting out, this person clearly told us they want texts from ${business} again.` },
  { id: "service_only", text: "They will be texted about their own work with us. This is not permission for marketing." },
  { id: "responsible", text: `This is true, I may confirm it for ${business}, and ${business} is responsible for it.` }
];

export type ResubscribeNumber = { phone_number: string; source: SmsStatus["source"]; opted_out_at: string; carrier_block: boolean };
export type ResubscribeDocument = {
  version: string;
  /** Of the words, the numbers and their opt-outs: a STOP that comes in meanwhile makes it another document. */
  hash: string;
  business: string;
  statements: Array<{ id: string; text: string }>;
  methods: readonly ResubscribeMethod[];
  numbers: ResubscribeNumber[];
};

export async function assertResubscribeOn(organizationId: string) {
  if (!(await isCapabilityEnabled(organizationId, RESUBSCRIBE_CAPABILITY))) throw forbidden("sms_resubscribe_off", "They can get texts again after they text START to your number.");
}

function documentOf(organizationId: string, business: string, phoneNumbers: string[], consents: Map<string, Json>): ResubscribeDocument {
  const out = phoneNumbers.map((phoneNumber) => consents.get(phoneNumber)).filter((consent): consent is Json => clean(consent?.status) === "opted_out");
  const numbers = out.map((consent) => ({ phone_number: clean(consent.phone_number), source: optOutSource(consent), opted_out_at: clean(consent.opted_out_at), carrier_block: carrierBlocks(consent) }));
  const statements = STATEMENTS(business);
  const hash = createHash("sha256").update(JSON.stringify([SMS_RESUBSCRIBE_VERSION, organizationId, statements, out.map((consent) => [clean(consent.phone_number), clean(consent.updated_at)])])).digest("hex");
  return { version: SMS_RESUBSCRIBE_VERSION, hash, business, statements, methods: RESUBSCRIBE_METHODS, numbers };
}

const businessName = async (organizationId: string) => clean((await readOrganization(organizationId))?.name) || "our company";

/** What a person has to confirm before these numbers get texts again. Numbers that did not opt out are not in it. */
export async function resubscribeDocument(organizationId: string, phoneNumbers: string[]) {
  await assertResubscribeOn(organizationId);
  return documentOf(organizationId, await businessName(organizationId), phoneNumbers, await readSmsConsentsFor(organizationId, phoneNumbers));
}

/**
 * Puts the numbers back, all or none. The confirmation is stored whole with each number: the words, who confirmed them,
 * when, from where, how the customer gave permission, and the opt-out it answers. The opt-out itself stays in the
 * consent events, which are only ever added to.
 */
export async function resubscribe(input: {
  organization_id: string; phone_numbers: string[]; hash: string; confirmed: string[]; method: ResubscribeMethod; note: string;
  by: { user_id: string; name: string; email: string; ip: string };
}) {
  const organizationId = input.organization_id;
  await assertResubscribeOn(organizationId);
  const business = await businessName(organizationId);
  await withCommunicationsTransaction(async () => {
    const consents = await readSmsConsentsFor(organizationId, input.phone_numbers), shown = documentOf(organizationId, business, input.phone_numbers, consents);
    if (!shown.numbers.length) return;
    if (input.hash !== shown.hash) throw conflict("sms_resubscribe_changed", "Something changed since you opened this. Read it again.");
    if (shown.statements.some((statement) => !input.confirmed.includes(statement.id))) throw conflict("sms_resubscribe_unconfirmed", "Confirm every statement first.");
    for (const number of shown.numbers) {
      const before = object(consents.get(number.phone_number));
      await upsertSmsConsent({
        organization_id: organizationId, phone_number: number.phone_number, status: "opted_in", source: RESUBSCRIBE_SOURCE, consent_id: `resubscribe_${shown.hash.slice(0, 24)}`,
        evidence: {
          purposes: ["customer_care"],
          attestation: { version: shown.version, hash: shown.hash, business, statements: shown.statements, method: input.method, note: input.note },
          confirmed_by: input.by, carrier_block: number.carrier_block,
          overrides: { source: clean(before.source), opted_out_at: clean(before.opted_out_at), evidence: object(before.evidence) }
        }
      });
      if (clean((await readSmsConsent(organizationId, number.phone_number))?.status) !== "opted_in") throw conflict("sms_resubscribe_changed", "Something changed since you opened this. Read it again.");
      // They are told again how to stop, on the next text.
      await markFirstNoticeDue(organizationId, number.phone_number);
    }
  }, organizationId);
}
