import { closePlatformFixtureStores } from "./helpers/platform-fixture.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";

/** When a checkout offers Apple Pay and Google Pay (docs/architecture/payments.md): the form is tests/payment-intake-wallets-browser.test.mjs. */
const storageRoot = await mkdtemp(path.join(os.tmpdir(), "firstmate-payments-wallets-test-"));
Object.assign(process.env, { NODE_ENV: "test", PLATFORM_HEARTBEAT_DISABLED: "1", PLATFORM_STORAGE_ROOT: path.join(storageRoot, "platform"), MESSAGING_STORAGE_ROOT: path.join(storageRoot, "messaging"),
  FORWARD_APPLE_PAY_DOMAINS: "", FORWARD_GOOGLE_PAY_MERCHANT_ID: "", FORWARD_GOOGLE_PAY_DOMAINS: "" });
after(async () => {
  await closePlatformFixtureStores();
  await rm(storageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
});

test("wallets are off until set up, and then only for a customer paying by card through Forward", async () => {
  const { createOrganization } = await import("../platform/storage.js"), { checkoutWallets } = await import("../payments/intake.js"), { upsertMerchantConfig } = await import("../payments/merchant_config.js"), { env } = await import("../src/config/env.js");
  await createOrganization({ id: "org_wallets", name: "Summit Roofing" } as any);
  const checkout = { organization_id: "org_wallets", provider: "forward", method: "card", channel: "portal" }, setup = env as any;
  assert.equal(await checkoutWallets(checkout), null);

  setup.forwardGooglePayMerchantId = "BCR2TEST";
  assert.equal(await checkoutWallets(checkout), null, "a merchant id without a registered domain is not enough");
  setup.forwardGooglePayDomains = ["app.1m8.ai"];
  assert.equal(await checkoutWallets(checkout), null, "the company's Digital wallets switch is off");
  await upsertMerchantConfig("org_wallets", { provider: "forward", forward: { enabled_rails: { wallets: true } } } as any, { skipFlag: true });
  assert.deepEqual(await checkoutWallets(checkout), { label: "Summit Roofing", google_pay: { merchant_id: "BCR2TEST", domains: ["app.1m8.ai"] } });
  setup.forwardApplePayDomains = ["app.1m8.ai"];
  assert.deepEqual(await checkoutWallets({ ...checkout, channel: "partner" }), { label: "Summit Roofing", apple_pay: { domains: ["app.1m8.ai"] }, google_pay: { merchant_id: "BCR2TEST", domains: ["app.1m8.ai"] } });

  for (const other of [{ channel: "staff" }, { channel: "field" }, { channel: "autopay" }, { method: "bank" }, { provider: "mock" }]) assert.equal(await checkoutWallets({ ...checkout, ...other }), null, JSON.stringify(other));
});
