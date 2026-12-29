/** Putting a payment where it belongs, for a person who may change the money on both sides (payments/corrections.ts does it). */
import type { z } from "zod";

import { movePayment, wasCharged, type movePaymentSchema } from "../payments/corrections.js";
import { requireBranch, requireInvoicing, requireProject } from "../payments/receivables_access.js";
import { readPayment, setPaymentUncleared } from "../payments/storage.js";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";

/** The payment, for someone who may change it; one of another branch does not exist for them. */
async function own(auth: PlatformAuthContext, paymentId: string) {
  await requireInvoicing(auth.orgId);
  const payment = await readPayment(auth.orgId, paymentId);
  requireBranch(auth, payment.branch_id, "manage");
  return payment;
}
export async function movePaymentAs(auth: PlatformAuthContext, paymentId: string, input: z.infer<typeof movePaymentSchema>) {
  await own(auth, paymentId);
  await requireProject(auth, input.project_id, "manage");
  return movePayment(auth.orgId, paymentId, input, auth);
}
export async function unclearPaymentAs(auth: PlatformAuthContext, paymentId: string) {
  if (wasCharged(await own(auth, paymentId))) throw badRequest("payment_processor_charge", "The processor says when this payment cleared.");
  return { payment: await setPaymentUncleared(auth.orgId, paymentId, auth) };
}
