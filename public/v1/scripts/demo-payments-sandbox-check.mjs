/**
 * Demo organization payments, checked on a running stack (dev.1m8.ai) against
 * Forward's SANDBOX. A demo organization charges through the shared sandbox
 * merchant account and its history comes from dated simulator charges
 * (docs/architecture/payments.md, "A shared sandbox account"). Phases:
 *
 *   ready    readiness passes, the account is the shared one, the merchant
 *            portal is left out, and the history shows (simulator payments,
 *            payouts on past dates).
 *   card     staff Take a payment with Forward's card element and the success
 *            card on a fresh project: one payment recorded with Forward ids;
 *            then refunding it before settlement voids it at Forward.
 *   webhook  Forward's own v2.payment.* event for that card payment reached
 *            this demo organization (not the account's owner): the payment
 *            carries the processor status the webhook writes. Run it again
 *            after replaying the event in Forward's portal: still one payment,
 *            one void, nothing doubled.
 *   refund   a part refund of a settled history payment goes to the
 *            simulator, never to Forward, and is recorded once.
 *   ach      Take a payment's bank option mounts Forward's bank element (the
 *            bank link itself is GrailPay/MoneyKit's window: finish it by
 *            hand with MoneyKit's sandbox Chase, see forward-certification.md).
 *
 *   DEMO_LOGIN=<json file {sandbox, orgId} or {email, password, orgId}> \
 *   WEB_ORIGIN=https://dev.1m8.ai API_ORIGIN=https://dev.1m8.ai \
 *   node scripts/demo-payments-sandbox-check.mjs [phase...]    (from public/v1)
 *
 * Default phases: ready card webhook refund ach. State between runs (the card
 * payment for a later `webhook` run) is kept in DEMO_PAYMENTS_STATE
 * (default ./demo-payments-check/state.json). No keys are read or printed.
 */
import { chromium } from "playwright-core";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const WEB = process.env.WEB_ORIGIN || "https://dev.1m8.ai";
const API = process.env.API_ORIGIN || WEB;
const OUT = process.env.DEMO_PAYMENTS_OUT || path.resolve("demo-payments-check");
const STATE = process.env.DEMO_PAYMENTS_STATE || path.join(OUT, "state.json");
await mkdir(OUT, { recursive: true });
if (!process.env.DEMO_LOGIN) {
  console.log("DEMO_LOGIN is required: a JSON file with {sandbox, orgId} (signup sandbox) or {email, password, orgId}.");
  process.exit(2);
}
const login = JSON.parse(await readFile(process.env.DEMO_LOGIN, "utf8"));
const phases = process.argv.slice(2).length ? process.argv.slice(2) : ["ready", "card", "webhook", "refund", "ach"];
const state = await readFile(STATE, "utf8").then(JSON.parse).catch(() => ({}));
const SUCCESS_VISA = "4242424242424242";
const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : "  " + JSON.stringify(detail)}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function apiClient() {
  const jar = new Map();
  let csrf = "";
  return {
    async req(method, url, body) {
      const res = await fetch(API + url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Origin: WEB,
          ...(jar.size ? { cookie: [...jar.values()].join("; ") } : {}),
          ...(csrf && !["GET", "HEAD"].includes(method) ? { "x-platform-csrf": csrf } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      for (const raw of res.headers.getSetCookie?.() || []) {
        const pair = raw.split(";")[0];
        jar.set(pair.split("=")[0], pair);
        if (/^fm_platform_session(_[a-z]+)?_csrf=/.test(pair)) csrf = decodeURIComponent(pair.split("=")[1] || "");
      }
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { /* raw */ }
      if (res.status >= 400) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 300)}`);
      return data;
    }
  };
}

async function signIn(api) {
  if (login.sandbox) return api.req("POST", `/v1/signup-sandbox/test-orgs/${login.sandbox}/login`, {});
  return api.req("POST", "/v1/platform/auth/login", { email: login.email, password: login.password, organization_id: login.orgId });
}

const org = login.orgId;
const api = apiClient();
await signIn(api);
const money = (path) => `/v1/payments/organizations/${org}${path}`;

async function browserPath() {
  const candidates = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"];
  for (const candidate of candidates) { try { await access(candidate); return candidate; } catch { /* next */ } }
  throw new Error("no Chrome/Edge found");
}

let browser = null;
async function page() {
  if (!browser) browser = await chromium.launch({ executablePath: await browserPath(), headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tab = await context.newPage();
  tab.on("pageerror", (error) => console.log("pageerror:", error.message));
  await tab.goto(`${WEB}/portal/login.php`, { waitUntil: "domcontentloaded" });
  await tab.evaluate(async ({ api, login }) => {
    const url = login.sandbox ? `${api}/v1/signup-sandbox/test-orgs/${login.sandbox}/login` : `${api}/v1/platform/auth/login`;
    const body = login.sandbox ? "{}" : JSON.stringify({ email: login.email, password: login.password, organization_id: login.orgId });
    await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body });
  }, { api: API, login });
  return tab;
}

async function freshProject() {
  const suffix = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const projectId = `project_paycheck_${suffix}`;
  await api.req("PUT", `/v1/platform/organizations/${org}/projects/${projectId}`, {
    data: { id: projectId, title: `Payments check ${suffix}`, address: "233 South Wacker Drive, Chicago, IL 60606" },
    metadata: { kind: "platform_project" }
  });
  await api.req("PUT", `/v1/platform/organizations/${org}/projects/${projectId}/contacts`, {
    contacts: [{ id: `contact_paycheck_${suffix}`, role: "customer", name: "Jordan Smith", email: `jordan-${suffix}@example.test`, phone: "3125550100", primary: true }]
  });
  return projectId;
}

/** A project opens in its own window frame (?projectWindow=); its Money tab and payment form live there. */
async function openTakePayment(tab, projectId) {
  await tab.goto(`${WEB}/portal/?project=${encodeURIComponent(projectId)}&projectTab=money`, { waitUntil: "domcontentloaded" });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const scopes = [tab.frames().find((frame) => frame.url().includes("projectWindow=")), tab.mainFrame()].filter(Boolean);
    for (const scope of scopes) {
      const opened = await scope.evaluate(() => {
        if (document.querySelector("[data-money-payment-intake] .fmpi-modal")) return true;
        const button = document.querySelector("[data-money-take-payment]");
        if (button && !button.disabled) button.click();
        else [...document.querySelectorAll('[data-tab="money"]')].find((tab) => !tab.classList.contains("active"))?.click();
        return false;
      }).catch(() => false);
      if (opened) return scope;
    }
    await tab.waitForTimeout(1500);
  }
  return null;
}

async function fillForwardCard(scope, pan, zip = "60606") {
  const frame = scope.frameLocator("iframe[data-forward-element]");
  await frame.getByPlaceholder("1234 1234 1234 1234").waitFor({ timeout: 30000 });
  const type = async (field, value) => { await field.click(); await field.pressSequentially(value, { delay: 15 }); };
  await type(frame.getByPlaceholder("1234 1234 1234 1234"), pan);
  await type(frame.getByPlaceholder("MM / YY"), "1230");
  await type(frame.getByPlaceholder("CVC"), "123");
  await frame.locator("select").first().selectOption({ label: "United States" }).catch(() => frame.locator("select").first().selectOption("US"));
  await type(frame.getByPlaceholder(/postal code/i), zip);
  await scope.waitForFunction(() => document.querySelector("[data-fmpi-submit]") && !document.querySelector("[data-fmpi-submit]").disabled, null, { timeout: 15000 });
}

async function waitOutcome(scope) {
  return scope.waitForFunction(() => {
    if (document.querySelector(".fmpi-success h3")) return { ok: true };
    const error = document.querySelector("[data-fmpi-forward-error]:not([hidden]), .fmpi-error:not([hidden])");
    if (error && error.textContent.trim()) return { ok: false, error: error.textContent.trim() };
    return false;
  }, null, { timeout: 45000 }).then((handle) => handle.jsonValue());
}

async function phaseReady() {
  const config = await api.req("GET", money("/payment-intake-config"));
  check("ready: the organization can take a payment now", config.ready === true, { reason: config.reason });
  check("ready: payments use Forward's own element", config.tokenization?.mode === "forward", { mode: config.tokenization?.mode });
  const merchant = (await api.req("GET", money("/merchant-config"))).merchant_config;
  check("ready: charges go through the shared sandbox account", merchant.provider === "forward" && merchant.forward.shared_account === true && /^acct_/.test(merchant.forward.account_id), { account: merchant.forward.account_id });
  check("ready: Forward's merchant portal is left out", merchant.forward.merchant_portal_hidden === true);
  const payouts = (await api.req("GET", money("/payouts"))).payouts || [];
  const oldest = payouts.map((payout) => payout.created_at).sort()[0] || "";
  check("ready: history has payouts on past dates", payouts.length > 0 && Date.parse(oldest) < Date.now() - 30 * 86_400_000, { payouts: payouts.length, oldest });
  const summary = await api.req("GET", money("/finance-summary"));
  console.log("finance summary:", JSON.stringify(summary.summary || summary).slice(0, 400));
}

async function phaseCard() {
  const projectId = await freshProject();
  const tab = await page();
  const win = await openTakePayment(tab, projectId);
  check("card: Take a payment opens", !!win);
  if (!win) return;
  await win.evaluate(() => document.querySelector('[data-fmpi-method="card"]').click());
  await win.evaluate(() => { const input = document.querySelector("[data-fmpi-custom-amount]"); input.value = "5.00"; input.dispatchEvent(new Event("input", { bubbles: true })); });
  await tab.waitForTimeout(1500);
  await fillForwardCard(win, SUCCESS_VISA);
  await win.evaluate(() => document.querySelector("[data-fmpi-submit]").click());
  const paid = await waitOutcome(win);
  await tab.screenshot({ path: path.join(OUT, "card-paid.png") });
  check("card: Forward's sandbox takes the success card", paid.ok === true, paid);
  const payments = (await api.req("GET", money(`/projects/${projectId}/payments`))).payments || [];
  const payment = payments.find((entry) => entry.amount_cents === 500);
  check("card: one $5.00 payment recorded with Forward ids", payments.length === 1 && payment?.provider === "forward" && /^pmt_/.test(payment?.processor?.provider_payment_id || ""), payment?.processor);
  if (!payment) return;
  state.card = { projectId, paymentId: payment.id, intentId: payment.processor?.provider_intent_id, at: new Date().toISOString() };
  const voided = await api.req("POST", money(`/payments/${payment.id}/refunds`), { reason: "requested_by_customer" });
  check("card: refunding before settlement voids it at Forward", voided.provider_action === "voided" && voided.payment?.status === "voided", { action: voided.provider_action, status: voided.payment?.status });
}

async function phaseWebhook() {
  if (!state.card?.paymentId) { check("webhook: a card payment from the card phase", false, "run the card phase first"); return; }
  let payment = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    payment = (await api.req("GET", money(`/payments/${state.card.paymentId}`))).payment;
    if (payment?.provider_status) break;
    await sleep(3000);
  }
  check("webhook: Forward's payment event reached this demo organization", !!payment?.provider_status, { provider_status: payment?.provider_status, status: payment?.status });
  const payments = (await api.req("GET", money(`/projects/${state.card.projectId}/payments`))).payments || [];
  const inbound = payments.filter((entry) => entry.direction === "inbound");
  const refunds = payments.filter((entry) => entry.kind === "customer_refund");
  check("webhook: events (and replays) change nothing twice: one payment, one void", inbound.length === 1 && refunds.length <= 1 && inbound[0]?.status === "voided", { inbound: inbound.length, refunds: refunds.length, status: inbound[0]?.status });
}

async function phaseRefund() {
  const payouts = (await api.req("GET", money("/payouts"))).payouts || [];
  let target = null;
  for (const payout of payouts.slice(0, 20)) {
    const detail = await api.req("GET", money(`/payouts/${payout.id}`));
    target = (detail.transactions || detail.payout?.transactions || []).find((entry) => entry.provider === "mock" && entry.status === "settled" && entry.amount_cents >= 200);
    if (target) break;
  }
  check("refund: a settled history payment to refund", !!target);
  if (!target) return;
  const refunded = await api.req("POST", money(`/payments/${target.id}/refunds`), { amount_cents: 100, reason: "requested_by_customer" });
  check("refund: a part refund of a history payment is made at the simulator", refunded.provider_action === "refunded" && refunded.payment?.status === "partially_refunded", { action: refunded.provider_action, status: refunded.payment?.status });
}

async function phaseAch() {
  const projectId = await freshProject();
  const tab = await page();
  const win = await openTakePayment(tab, projectId);
  check("ach: Take a payment opens", !!win);
  if (!win) return;
  const bank = await win.evaluate(() => {
    const option = document.querySelector('[data-fmpi-method="bank"], [data-fmpi-method="ach"]');
    option?.click();
    return !!option;
  });
  check("ach: the bank option is offered", bank);
  const mounted = await win.waitForSelector("iframe[data-forward-element]", { timeout: 30000 }).then(() => true).catch(() => false);
  await tab.screenshot({ path: path.join(OUT, "ach-element.png") });
  check("ach: Forward's bank element mounts", mounted);
  console.log("ach: finish the bank link by hand (MoneyKit sandbox Chase) to take a sandbox debit; see docs/forward-certification.md ACH00.");
}

const PHASES = { ready: phaseReady, card: phaseCard, webhook: phaseWebhook, refund: phaseRefund, ach: phaseAch };
try {
  for (const phase of phases) {
    if (!PHASES[phase]) { check(`unknown phase ${phase}`, false); continue; }
    console.log(`\n── ${phase}`);
    await PHASES[phase]().catch((error) => check(`${phase}: ran without error`, false, String(error?.message || error)));
  }
} finally {
  await writeFile(STATE, JSON.stringify(state, null, 2));
  if (browser) await browser.close();
}
const failed = results.filter((result) => !result.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
