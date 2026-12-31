import { notifySmsCampaignApproved } from "./approval_notifications.js";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";
import path from "node:path";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";

import "./instructions.js";
import { storeMediaUpload, readDocument, readMediaMetadata, readMediaFile, readGlobal, readOrganization, upsertDocument } from "../platform/storage.js";
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { requirePlatformAuth } from "../platform/auth.js";
import { badRequest, conflict, forbidden, notFound, PlatformError } from "../platform/errors.js";
import { env } from "../src/config/env.js";
import { hasLiveSmsRegistration, smsRegistrationIsLive } from "./registration_mode.js";
import { createTelnyxClient, TelnyxError, verifyTelnyxDeliveryWebhookToken, type TelnyxAutorespConfig } from "./telnyx.js";
import { normalizeTelnyxAutoresponseOp, smsAutoresponseFieldsChanged, smsAutoresponsePlan, smsAutoresponsesReady, type DesiredSmsAutoresponse } from "./autoresponses.js";
import { beginProviderOperation, claimPhoneNumberOwnership, closeCommunicationsDatabase, createUsageEvent, endBillingCommitment, findPhoneNumberOwner, findProviderOperation, findUnresolvedProviderOperationByPrefix, finishProviderOperation, listBillingCommitments, listSmsConsentEvents, listSmsConsents, listUsageEvents, listUsageSummaryRows, markProviderOperationFailed, releasePhoneNumberOwnership, resetProviderOperationForRetry, suspendOrganizationSmsDeliveries, updateProviderOperationContext, upsertBillingCommitment, upsertSmsConsent, verifyCommunicationsDatabaseWritable, webhookInboxStats } from "./communications_storage.js";
import {
  communicationCapabilities,
  conversationDetail,
  createConversation,
  listConversations,
  listMessages,
  messageDetail,
  sendCommunication,
  ensureDefaultSenderIdentities,
  simulateInboundCommunication,
  simulateMessageStatus
} from "./communications_service.js";
import { renderCommunicationsDeveloperPage } from "./developer_page.js";
import { deliverableEmailAddress, orgPublicEmailAddress, organizationContactEmail } from "../email/engine.js";
import { campaignEvidenceUrls, campaignMessageFlow, campaignOptInMethods, requireSmsAgreement, smsAgreementDocument, storedSmsAgreement } from "./registration_agreement.js";
import { hostedSmsPolicyProblems, isHostedSmsPolicyUrl, renderHostedSmsPolicyPage, SMS_POLICY_PAGES, usesHostedSmsPolicies, withHostedSmsPolicyLinks } from "./policy_pages.js";
import { createSmsGroup, groupPage, readGroup, groupProjection, sendSmsGroup, sendGroupSchema, replySmsGroupPrivately, privateReplySchema } from "./group_service.js";
import { smsGroup } from "./group_mms.js";
import { requireGroupAccess } from "./group_access.js";
import {
  createConversationSchema,
  sendCommunicationSchema,
  smsConsentSchema,
  smsResubscribeSchema,
  simulateCommunicationStatusSchema,
  simulateInboundCommunicationSchema
} from "./schemas.js";
import {
  appendSmsComplianceEvent,
  commitSmsComplianceProviderSuccess,
  createSmsComplianceProfile,
  ensureMessagingOrganization,
  findSmsComplianceProfiles,
  listSmsComplianceProfiles,
  publicMessagingOrganization,
  publicSmsComplianceProfile,
  readSmsComplianceProfile,
  mutateSmsComplianceProfileAtomically,
  setDefaultSmsComplianceProfile,
  updateSmsComplianceProfile,
  type JsonObject,
  type SmsComplianceProfile
} from "./storage.js";
import { RESUBSCRIBE_CAPABILITY, contactChannelStatus, smsStatus, stopWaitingTexts } from "./opt_out.js";
import { resubscribe, resubscribeDocument } from "./resubscribe.js";
import { refreshParentMessageStatus, startSmsDeliveryWorker, stopSmsDeliveryWorker } from "./delivery_worker.js";
import { isTelnyxWebhookPublicKeyValid, startTelnyxWebhookInbox, storeTelnyxWebhook, verifyTelnyxWebhook } from "./telnyx_webhooks.js";

const objectBodySchema = z.object({}).passthrough();
const LIVE_MODE = () => env.communicationsDeliveryMode === "live";

const BRAND_ENTITY_TYPES = ["PRIVATE_PROFIT", "PUBLIC_PROFIT", "NON_PROFIT", "GOVERNMENT", "SOLE_PROPRIETOR"] as const;
const BRAND_VERTICALS = [
  "AGRICULTURE",
  "COMMUNICATION",
  "CONSTRUCTION",
  "EDUCATION",
  "ENERGY",
  "ENTERTAINMENT",
  "FINANCIAL",
  "GAMBLING",
  "GOVERNMENT",
  "HEALTHCARE",
  "HOSPITALITY",
  "HUMAN_RESOURCES",
  "INSURANCE",
  "LEGAL",
  "MANUFACTURING",
  "NGO",
  "POLITICAL",
  "POSTAL",
  "PROFESSIONAL",
  "REAL_ESTATE",
  "RETAIL",
  "TECHNOLOGY",
  "TRANSPORTATION"
] as const;
const STOCK_EXCHANGES = ["NONE", "NASDAQ", "NYSE", "AMEX", "AMX", "ASX", "B3", "BME", "BSE", "FRA", "ICEX", "JPX", "JSE", "KRX", "LON", "NSE", "OMX", "SEHK", "SSE", "STO", "SWX", "SZSE", "TSX", "TWSE", "VSE"] as const;

const CAMPAIGN_USECASES = [
  "AGENTS_FRANCHISES",
  "ACCOUNT_NOTIFICATION",
  "CUSTOMER_CARE",
  "DELIVERY_NOTIFICATION",
  "FRAUD_ALERT",
  "HIGHER_EDUCATION",
  "LOW_VOLUME",
  "MARKETING",
  "MIXED",
  "LOW_VOLUME",
  "POLLING_VOTING",
  "PUBLIC_SERVICE_ANNOUNCEMENT",
  "SECURITY_ALERT",
  "2FA",
  "SOLE_PROPRIETOR"
] as const;

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as JsonObject) } : {};
}

function providerOperationResponse(operation: unknown) {
  const value = asObject(operation);
  if (value.response && typeof value.response === "object") return asObject(value.response);
  try {
    return asObject(JSON.parse(cleanText(value.response_json) || "{}"));
  } catch {
    return {};
  }
}

function pickFields(value: unknown, fields: readonly string[]) {
  const source = asObject(value);
  return Object.fromEntries(fields.filter((field) => Object.prototype.hasOwnProperty.call(source, field)).map((field) => [field, source[field]]));
}

function payloadHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const EDITABLE_BRAND_FIELDS = [
  "country", "displayName", "email", "entityType", "vertical", "companyName", "ein", "phone", "mobilePhone",
  "street", "address2", "sameAsLegalName", "city", "state", "postalCode", "website", "firstName", "lastName", "businessContactEmail",
  "stockSymbol", "stockExchange", "isReseller", "formattedAddress", "addressAutocompleteSelected", "addressComponents", "lat", "lng"
] as const;
const EDITABLE_CAMPAIGN_FIELDS = [
  "usecase", "description", "messageFlow", "sample1", "sample2", "sample3", "sample4", "sample5",
  "subscriberOptin", "subscriberOptout", "subscriberHelp", "optinKeywords", "optinMessage", "optoutKeywords",
  "optoutMessage", "helpKeywords", "helpMessage", "embeddedLink", "embeddedLinkSample", "embeddedPhone",
  "numberPool", "directLending", "ageGated", "termsAndConditions", "termsAndConditionsLink", "privacyPolicyLink",
  "autoRenewal", "enabledFeatures", "featuresConfirmed", "consentAcknowledged", "standardizationVersion",
  "messageFlowConfirmed", "selectedNumberSearch", "selectedNumberAreaCode", "optInMethod", "optInLocationUrl",
  "optInMethods", "keywordLocationUrl", "optInEvidence", "optInEvidenceUrl", "optInDisclosure", "policyContentConfirmed", "websiteFormConfirmed", "autoSubmitCampaign", "standardWording", "policyPages"
] as const;

function editableBrand(value: unknown, organizationId: string) {
  const editable = { ...pickFields(value, EDITABLE_BRAND_FIELDS), ...(!smsRegistrationIsLive(organizationId) ? pickFields(value, ["mock"]) : {}) };
  // Public profiles intentionally expose only ***last4. Wizard autosave sends
  // its whole visible model, so a mask must never overwrite encrypted legal data.
  if (/^\*{3,}\d{4}$/.test(cleanText(editable.ein))) delete editable.ein;
  return editable;
}

function editableCampaign(value: unknown, organizationId: string) {
  const editable = { ...pickFields(value, EDITABLE_CAMPAIGN_FIELDS), ...(!smsRegistrationIsLive(organizationId) ? pickFields(value, ["brandId", "mock"]) : {}) };
  // FM-585: "firstmate" (FirstMate hosts the policy pages, policy_pages.ts) or "own" (the business's own links).
  if (Object.prototype.hasOwnProperty.call(editable, "policyPages")) editable.policyPages = cleanText(editable.policyPages) === "firstmate" ? "firstmate" : "own";
  return editable;
}

/** A registration's policy links before campaign submission: its hosted pages (FM-585), or public pages on its website. */
async function verifyCampaignPolicyUrls(profile: SmsComplianceProfile) {
  const campaign = asObject(profile.campaign);
  if (usesHostedSmsPolicies(campaign)) {
    const problems = hostedSmsPolicyProblems(profile);
    if (problems.length) throw badRequest("policy_url_invalid", problems[0]!, { issues: problems });
  }
  for (const page of SMS_POLICY_PAGES) {
    if (isHostedSmsPolicyUrl(profile, campaign[page.field], page.id)) continue;
    await verifyPublicPolicyUrl(campaign[page.field], asObject(profile.brand).website, page.id === "privacy" ? "Privacy policy" : "Terms and conditions");
  }
}

/** The company's colour and logo for its hosted policy pages (FM-595), as its documents and website use them. */
async function smsPolicyBranding(orgId: string) {
  try {
    const { organizationBranding, organizationLogoUrl } = await import("../documents/service.js");
    const branding = await organizationBranding(orgId);
    const colors = asObject(branding.colors);
    const organization = await readOrganization(orgId).catch(() => ({}));
    const logoUrl = await organizationLogoUrl(orgId, branding, asObject(organization), false).catch(() => "");
    return { accent: cleanText(colors.primary || colors.accent || branding.primary || branding.accent), logoUrl };
  } catch {
    return {};
  }
}

/**
 * What the company already gave (FM-595): its website from onboarding, to start a registration with. GP-6: and its
 * contact email (saved, else its domain or FirstMate Mail inbox), so the support email is never the owner's login.
 */
export async function smsOrganizationContact(orgId: string, branchId = "default") {
  const [global, branch] = await Promise.all([readGlobal(orgId).catch(() => null), readDocument(orgId, "branch", branchId).catch(() => null)]);
  const data = asObject(global?.data);
  const contact = { ...asObject(asObject(data.legacy_org_snapshot).contact), ...asObject(data.contact) };
  const website = normalizeWebsite(contact.website);
  // Settings › Company saves the company email on the branch.
  const saved = deliverableEmailAddress(asObject(asObject(branch?.data).contact).email) || contact.email;
  const { email } = await organizationContactEmail(orgId, saved).catch(() => ({ email: "" }));
  // GP-149: and the phone and business address Settings › Company saved on the branch, wherever the wizard opens.
  const branchContact = asObject(asObject(branch?.data).contact);
  const phone = cleanText(branchContact.phone);
  const businessAddress = asObject(branchContact.business_address);
  const address = Object.values(businessAddress).some(nonEmpty) ? { business_address: businessAddress } : nonEmpty(branchContact.address) ? { address: cleanText(branchContact.address) } : {};
  return { ...(website ? { website } : {}), ...(email ? { email } : {}), ...(phone ? { phone } : {}), ...address };
}

/**
 * GP-149: a submitted registration's business phone and address become the company's (Settings › Company, the
 * branch contact) only where the company has none saved. A saved phone or address is never replaced, since a
 * registration may use a different one. Read and written at one revision, so a concurrent Company save wins.
 */
export async function fillOrganizationContactFromSmsBrand(orgId: string, branchId: string, brandValue: unknown) {
  const brand = asObject(brandValue);
  const phone = normalizePhone(brand.phone);
  const address = {
    address1: cleanText(brand.street), address2: cleanText(brand.address2), city: cleanText(brand.city),
    state: cleanText(brand.state), postal_code: cleanText(brand.postalCode), country: cleanText(brand.country).toUpperCase() || "US"
  };
  const addressComplete = Boolean(address.address1 && address.city && address.state && address.postal_code);
  if (!phone && !addressComplete) return {};
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const branch = await readDocument(orgId, "branch", branchId).catch(() => null);
    const contact = asObject(asObject(branch?.data).contact);
    const filled: JsonObject = {};
    if (phone && !nonEmpty(contact.phone)) filled.phone = phone;
    if (addressComplete && !nonEmpty(contact.address) && !Object.values(asObject(contact.business_address)).some(nonEmpty)) {
      const locality = [address.city, [address.state, address.postal_code].join(" ")].join(", ");
      filled.address = [address.address1, address.address2, locality, address.country !== "US" ? address.country : ""].filter(Boolean).join(", ");
      filled.business_address = address;
    }
    if (!Object.keys(filled).length) return {};
    try {
      await upsertDocument(orgId, "branch", branch
        ? { id: branchId, data: { contact: { ...contact, ...filled } }, expected_revision: branch.revision }
        : { id: branchId, data: { contact: filled } }, branch ? { mustExist: true } : { createOnly: true });
      return filled;
    } catch (error) {
      if (!(error instanceof PlatformError) || !["revision_conflict", "document_exists", "document_missing"].includes(error.code)) throw error;
    }
  }
  return {};
}

function changesStoredFields(current: unknown, patch: JsonObject) {
  const stored = asObject(current);
  return Object.entries(patch).some(([key, value]) => JSON.stringify(stored[key] ?? null) !== JSON.stringify(value ?? null));
}

function param(params: unknown, key: string) {
  return cleanText(asObject(params)[key]);
}

function normalizeEnum(value: unknown, allowed: readonly string[], fallback = "") {
  const raw = cleanText(value).toUpperCase();
  return allowed.includes(raw) ? raw : fallback;
}

function normalizeBoolean(value: unknown, fallback = false) {
  if (value === true || value === "true" || value === "1" || value === 1) return true;
  if (value === false || value === "false" || value === "0" || value === 0) return false;
  return fallback;
}

function nonEmpty(value: unknown) {
  return cleanText(value).length > 0;
}

function addDecimal(left: string, right: string) {
  const parts = [left, right].map((value) => cleanText(value || "0").match(/^(-?)(\d+)(?:\.(\d+))?$/));
  if (!parts[0] || !parts[1]) return left || right || "0";
  const scale = Math.max(parts[0][3]?.length || 0, parts[1][3]?.length || 0);
  const integer = (match: RegExpMatchArray) => {
    const sign = match[1] === "-" ? -1n : 1n;
    return sign * BigInt(`${match[2]}${(match[3] || "").padEnd(scale, "0")}`);
  };
  const total = integer(parts[0]) + integer(parts[1]);
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  if (!scale) return `${negative ? "-" : ""}${digits}`;
  return `${negative ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") || "0";
}

export function normalizeWebsite(value: unknown) {
  const raw = cleanText(value);
  if (!raw) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

const NON_PUBLIC_IPV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
] as const) {
  NON_PUBLIC_IPV4.addSubnet(network, prefix, "ipv4");
}

const NON_PUBLIC_IPV6 = new BlockList();
for (const [network, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:2::", 48],
  ["2001:10::", 28],
  ["2001:20::", 28],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8]
] as const) {
  NON_PUBLIC_IPV6.addSubnet(network, prefix, "ipv6");
}

export type PolicyUrlResolvedAddress = {
  address: string;
  family: 4 | 6;
};

type PolicyUrlResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;
type PolicyUrlResponse = { status: number; location?: string };
type PolicyUrlRequester = (url: URL, pinnedAddress: PolicyUrlResolvedAddress) => Promise<number | PolicyUrlResponse>;
type HttpsRequestImplementation = (options: HttpsRequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;

export type PolicyUrlVerificationDependencies = {
  resolve?: PolicyUrlResolver;
  request?: PolicyUrlRequester;
};

export function isPublicPolicyAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !NON_PUBLIC_IPV4.check(address, "ipv4");
  if (family === 6) return !NON_PUBLIC_IPV6.check(address, "ipv6");
  return false;
}

export function requestPinnedPolicyUrl(
  url: URL,
  pinnedAddress: PolicyUrlResolvedAddress,
  requestImpl: HttpsRequestImplementation = httpsRequest as HttpsRequestImplementation
) {
  return new Promise<PolicyUrlResponse>((resolve, reject) => {
    const pinnedLookup = (hostname: string, options: unknown, callbackValue?: unknown) => {
      const callback = (typeof options === "function" ? options : callbackValue) as (...args: unknown[]) => void;
      const lookupOptions = typeof options === "object" && options != null ? options as { all?: boolean } : {};
      if (hostname.toLowerCase() !== url.hostname.toLowerCase()) {
        const error = Object.assign(new Error("Pinned policy request attempted to resolve a different hostname."), { code: "ENOTFOUND" });
        callback(error);
        return;
      }
      if (lookupOptions.all) {
        callback(null, [{ address: pinnedAddress.address, family: pinnedAddress.family }]);
        return;
      }
      callback(null, pinnedAddress.address, pinnedAddress.family);
    };

    let request: ClientRequest;
    try {
      request = requestImpl({
        protocol: "https:",
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        method: "GET",
        path: `${url.pathname}${url.search}`,
        servername: url.hostname,
        rejectUnauthorized: true,
        agent: false,
        family: pinnedAddress.family,
        lookup: pinnedLookup,
        signal: AbortSignal.timeout(8_000),
        headers: {
          Host: url.host,
          Range: "bytes=0-1024",
          "User-Agent": "FirstMate-10DLC-Policy-Validator/1.0"
        }
      }, (response) => {
        resolve({ status: Number(response.statusCode || 0), location: String(response.headers?.location || "") });
        response.destroy();
      });
    } catch (error) {
      reject(error);
      return;
    }
    request.once("error", reject);
    request.end();
  });
}

export async function verifyPublicPolicyUrl(
  value: unknown,
  website: unknown,
  label: string,
  dependencies: PolicyUrlVerificationDependencies = {}
) {
  const normalized = normalizeWebsite(value);
  const businessWebsite = normalizeWebsite(website);
  if (!normalized || !businessWebsite) throw badRequest("policy_url_invalid", `${label} and the business website must be valid public HTTPS URLs.`);
  const url = new URL(normalized);
  const websiteUrl = new URL(businessWebsite);
  if (url.protocol !== "https:" || websiteUrl.protocol !== "https:" || url.hostname !== websiteUrl.hostname
    || url.username || url.password || websiteUrl.username || websiteUrl.password) {
    throw badRequest("policy_url_invalid", `${label} must use HTTPS on the registered business website.`);
  }
  try {
    const resolver = dependencies.resolve || (async (hostname: string) => await lookup(hostname, { all: true, verbatim: true }));
    const resolved = await resolver(url.hostname);
    const addresses = resolved.map((entry) => {
      const family = isIP(entry.address);
      return { address: entry.address, family };
    });
    if (!addresses.length || addresses.some((entry) => (entry.family !== 4 && entry.family !== 6) || !isPublicPolicyAddress(entry.address))) {
      throw badRequest("policy_url_invalid", `${label} must resolve to a public internet address.`);
    }
    const pinnedAddress = addresses[0] as PolicyUrlResolvedAddress;
    const requester = dependencies.request || requestPinnedPolicyUrl;
    let currentUrl = url;
    const visited = new Set<string>();
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      if (visited.has(currentUrl.href)) throw badRequest("policy_url_unreachable", `${label} redirects in a loop.`);
      visited.add(currentUrl.href);
      const result = await requester(currentUrl, pinnedAddress);
      const response = typeof result === "number" ? { status: result, location: "" } : result;
      if (response.status >= 200 && response.status < 300) return;
      if ([301, 302, 303, 307, 308].includes(response.status) && response.location) {
        const nextUrl = new URL(response.location, currentUrl);
        if (nextUrl.origin !== url.origin || nextUrl.username || nextUrl.password) {
          throw badRequest("policy_url_invalid", `${label} redirects outside the registered business website.`);
        }
        currentUrl = nextUrl;
        continue;
      }
      throw badRequest("policy_url_unreachable", `${label} must be publicly accessible before campaign submission.`, { status: response.status });
    }
    throw badRequest("policy_url_unreachable", `${label} redirects too many times.`);
  } catch (error) {
    if (error instanceof PlatformError) throw error;
    throw badRequest("policy_url_unreachable", `${label} could not be verified as publicly accessible.`);
  }
}

export function normalizePhone(value: unknown) {
  const raw = cleanText(value);
  if (!raw) return "";
  const isValidNanp = (digits: string) => /^[2-9]\d{9}$/.test(digits);
  const compact = raw.replace(/[^\d+]/g, "");
  if (/^\+1\d{10}$/.test(compact)) return isValidNanp(compact.slice(2)) ? compact : "";
  if (/^\+[2-9]\d{7,14}$/.test(compact)) return compact;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return isValidNanp(digits) ? `+1${digits}` : "";
  if (digits.length === 11 && digits.startsWith("1")) return isValidNanp(digits.slice(1)) ? `+${digits}` : "";
  return "";
}

function normalizeAreaCode(value: unknown) {
  const digits = cleanText(value).replace(/\D/g, "");
  return /^[2-9]\d{2}$/.test(digits) ? digits : "";
}

function mockAvailableNumbers(areaCode: string) {
  const cityByAreaCode: Record<string, string> = {
    "201": "Jersey City",
    "202": "Washington",
    "206": "Seattle",
    "212": "New York",
    "213": "Los Angeles",
    "312": "Chicago",
    "415": "San Francisco",
    "512": "Austin",
    "602": "Phoenix",
    "702": "Las Vegas",
    "801": "Salt Lake City"
  };
  const city = cityByAreaCode[areaCode] || "Local";
  return [204, 237, 268, 329, 374, 428].map((prefix, index) => {
    const line = String(1000 + (index * 137)).padStart(4, "0");
    const phoneNumber = `+1${areaCode}${prefix}${line}`;
    return {
      phone_number: phoneNumber,
      display_number: `(${areaCode}) ${prefix}-${line}`,
      locality: city,
      region: "US",
      country_code: "US",
      features: ["sms", "mms"],
      monthly_cost: "1.00",
      setup_cost: "0.00",
      mock: true
    };
  });
}

function providerData(payload: unknown) {
  const obj = asObject(payload);
  return asObject(obj.data || obj);
}

function providerId(payload: unknown, keys: string[]) {
  const data = providerData(payload);
  for (const key of keys) {
    const value = cleanText(data[key]);
    if (value) return value;
  }
  return "";
}

function providerStatus(payload: unknown, keys: string[], fallback = "") {
  const data = providerData(payload);
  for (const key of keys) {
    const value = cleanText(data[key]);
    if (value) return value.toLowerCase();
  }
  return fallback;
}

function brandReadyForCampaignStatus(status: unknown) {
  return ["verified", "vetted_verified", "ok", "approved"].includes(cleanText(status).toLowerCase());
}

export function smsComplianceProfileIsMock(profile: SmsComplianceProfile) {
  return !smsRegistrationIsLive(profile.external_organization_id);
}

function requireCarrierRegistrationProfile(profile: SmsComplianceProfile) {
  if (!smsComplianceProfileIsMock(profile) && profile.events.some((event) =>
    ["brand_submitted", "brand_updated", "campaign_submitted"].includes(cleanText(asObject(event).type)) && asObject(event).mock === true)) {
    throw conflict("mock_registration_requires_new_profile", "Create a new registration for the legal business. A simulated carrier registration cannot be converted to a real registration.");
  }
}

function telnyxErrorDetails(error: unknown) {
  return error instanceof TelnyxError
    ? { message: error.message, statusCode: error.statusCode, details: error.details }
    : { message: error instanceof Error ? error.message : String(error) };
}

function comparableBrandField(key: string, value: unknown) {
  if (["phone", "mobilePhone"].includes(key)) return normalizePhone(value);
  if (key === "website") return normalizeWebsite(value).toLowerCase();
  if (key === "ein") return cleanText(value).replace(/\D/g, "");
  if (["email", "businessContactEmail"].includes(key)) return cleanText(value).toLowerCase();
  if (["country", "entityType", "vertical", "state", "stockSymbol", "stockExchange"].includes(key)) return cleanText(value).toUpperCase();
  if (key === "isReseller") return normalizeBoolean(value, false);
  return cleanText(value);
}

async function reconcileAmbiguousBrand(client: ReturnType<typeof createTelnyxClient>, payload: JsonObject, operation: JsonObject) {
  const listed = await client.list10DlcBrands(cleanText(payload.displayName), cleanText(payload.entityType));
  const createdCutoff = Date.parse(cleanText(operation.created_at)) - 10 * 60_000;
  const keys = ["country", "displayName", "email", "entityType", "vertical", "companyName", "ein", "phone", "mobilePhone", "street", "city", "state", "postalCode", "website", "firstName", "lastName", "businessContactEmail", "stockSymbol", "stockExchange", "isReseller"];
  const matches: unknown[] = [];
  for (const summary of listed) {
    const summaryCreated = Date.parse(cleanText(summary.createdAt));
    if (Number.isFinite(summaryCreated) && Number.isFinite(createdCutoff) && summaryCreated < createdCutoff) continue;
    const brandId = providerId(summary, ["brandId", "id"]);
    if (!brandId) continue;
    const response = await client.get10DlcBrand(brandId);
    const candidate = providerData(response);
    const exact = keys.every((key) => {
      if (!Object.prototype.hasOwnProperty.call(payload, key)) return true;
      return comparableBrandField(key, candidate[key]) === comparableBrandField(key, payload[key]);
    });
    if (exact) matches.push(response);
  }
  return matches.length === 1 ? matches[0] : null;
}

export async function recordBrandRegistrationFee(organizationId: string, brandId: string, profileId: string, entityType = "", soleProprietorVerified = false) {
  if (!smsRegistrationIsLive(organizationId) || !brandId) return;
  const soleProprietor = cleanText(entityType).toUpperCase() === "SOLE_PROPRIETOR";
  if (soleProprietor && !soleProprietorVerified) return;
  const amount = soleProprietor
    ? env.telnyxSoleProprietorBrandRegistrationFeeUsd
    : env.telnyxStandardBrandRegistrationFeeUsd;
  (await createUsageEvent({
    organization_id: organizationId, provider: "telnyx", provider_message_id: brandId,
    direction: "brand_registration", segments: 0, amount, currency: "USD",
    event_key: `telnyx:brand_registration:${brandId}`,
    metadata: {
      compliance_profile_id: profileId,
      charge_kind: "10dlc_brand_registration",
      entity_type: soleProprietor ? "SOLE_PROPRIETOR" : cleanText(entityType).toUpperCase(),
      source: "telnyx_documented_fee"
    }
  }));
}

export async function recordCampaignRegistrationFee(organizationId: string, campaignId: string, profileId: string, qualification: unknown, cost: unknown) {
  if (!smsRegistrationIsLive(organizationId) || !campaignId) return;
  const qualificationData = providerData(qualification);
  const costData = providerData(cost);
  const amount = cleanText(qualificationData.quarterlyFee || costData.upFrontCost);
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error("Telnyx did not return the campaign's upfront registration cost; the charge cannot be metered safely.");
  (await createUsageEvent({
    organization_id: organizationId, provider: "telnyx", provider_message_id: campaignId,
    direction: "campaign_subscription_initial", segments: 0, amount, currency: "USD",
    event_key: `telnyx:campaign_registration:${campaignId}`,
    metadata: {
      compliance_profile_id: profileId, charge_kind: "10dlc_campaign_subscription_initial_quarter",
      monthly_fee: qualificationData.monthlyFee || costData.monthlyCost,
      quarterly_fee: qualificationData.quarterlyFee,
      annual_fee: qualificationData.annualFee,
      prepaid_months: 3
    }
  }));
  (await createUsageEvent({
    organization_id: organizationId, provider: "telnyx", provider_message_id: campaignId,
    direction: "campaign_review", segments: 0, amount: env.telnyxCampaignReviewFeeUsd, currency: "USD",
    event_key: `telnyx:campaign_review:initial:${campaignId}`,
    metadata: { compliance_profile_id: profileId, charge_kind: "10dlc_campaign_review", review_kind: "initial" }
  }));
  const monthlyAmount = cleanText(qualificationData.monthlyFee || costData.monthlyCost);
  if (/^\d+(?:\.\d+)?$/.test(monthlyAmount)) {
    const recurringStartsAt = new Date();
    recurringStartsAt.setUTCMonth(recurringStartsAt.getUTCMonth() + 3);
    (await upsertBillingCommitment({
      organization_id: organizationId, provider: "telnyx", resource_type: "campaign", resource_id: campaignId,
      amount: monthlyAmount, currency: "USD", billing_interval: "month", status: "active",
      starts_at: recurringStartsAt.toISOString(),
      metadata: {
        compliance_profile_id: profileId,
        provider_price_source: "10dlc_qualification",
        initial_quarter_prepaid: true,
        requires_invoice_reconciliation: true
      }
    }));
  }
}

function validateBrandDraft(brandInput: JsonObject) {
  const entityType = normalizeEnum(brandInput.entityType || brandInput.entity_type, BRAND_ENTITY_TYPES, "");
  const missing = [];
  if (!entityType) missing.push("entityType");
  for (const key of ["displayName", "email", "vertical", "country"]) {
    if (!nonEmpty(brandInput[key])) missing.push(key);
  }
  // GP-6: carriers reject an address that cannot receive mail (a sandbox login at signup-sandbox.test).
  if (!deliverableEmailAddress(brandInput.email)) missing.push("emailFormat");
  if (!/^[A-Z]{2}$/.test(cleanText(brandInput.country).toUpperCase())) missing.push("countryFormat");
  if (!normalizeEnum(brandInput.vertical, BRAND_VERTICALS, "")) missing.push("vertical");
  if ([cleanText(brandInput.street), cleanText(brandInput.address2)].filter(Boolean).join(", ").length > 100) missing.push("streetMaxLength");
  for (const [key, max] of [["displayName", 100], ["email", 100], ["companyName", 100], ["firstName", 100], ["lastName", 100], ["street", 100], ["city", 100], ["website", 100]] as const) {
    if (cleanText(brandInput[key]).length > max) missing.push(`${key}MaxLength`);
  }
  if (cleanText(brandInput.state) && !/^[A-Za-z]{2}$/.test(cleanText(brandInput.state))) missing.push("stateFormat");
  if (cleanText(brandInput.postalCode) && !/^\d{5}(?:-\d{4})?$/.test(cleanText(brandInput.postalCode))) missing.push("postalCodeFormat");
  if (entityType && entityType !== "SOLE_PROPRIETOR") {
    for (const key of ["companyName", "ein", "street", "city", "state", "postalCode"]) {
      if (!nonEmpty(brandInput[key])) missing.push(key);
    }
    if (!normalizePhone(brandInput.phone)) missing.push("phone");
    if (!normalizeWebsite(brandInput.website)) missing.push("website");
    if (!/^\d{2}-?\d{7}$/.test(cleanText(brandInput.ein))) missing.push("einFormat");
  }
  if (entityType === "SOLE_PROPRIETOR") {
    for (const key of ["firstName", "lastName", "street", "city", "state", "postalCode"]) {
      if (!nonEmpty(brandInput[key])) missing.push(key);
    }
    if (!normalizePhone(brandInput.phone)) missing.push("phone");
    if (!normalizePhone(brandInput.mobilePhone)) missing.push("mobilePhone");
    if (!normalizeWebsite(brandInput.website)) missing.push("website");
  }
  if (entityType === "PUBLIC_PROFIT" && !nonEmpty(brandInput.businessContactEmail)) {
    missing.push("businessContactEmail");
  }
  if (entityType === "PUBLIC_PROFIT" && !deliverableEmailAddress(brandInput.businessContactEmail)) missing.push("businessContactEmailFormat");
  if (entityType === "PUBLIC_PROFIT") {
    if (!nonEmpty(brandInput.stockSymbol)) missing.push("stockSymbol");
    if (!normalizeEnum(brandInput.stockExchange, STOCK_EXCHANGES, "") || cleanText(brandInput.stockExchange).toUpperCase() === "NONE") missing.push("stockExchange");
  }
  return {
    ok: missing.length === 0,
    missing,
    entity_type: entityType
  };
}

function validPublicHttpsUrl(value: unknown) {
  try {
    const url = new URL(cleanText(value));
    return url.protocol === "https:" && Boolean(url.hostname.includes(".")) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function smsNoThirdPartyMarketingSharing(value: unknown) {
  const disclosure = cleanText(value);
  return /\bnot\s+(?:sell\s+or\s+)?share\b[^.]{0,160}\b(?:mobile|phone|SMS|opt[ -]?in)\b[^.]{0,160}\bthird[ -]?part/i.test(disclosure)
    || /\b(?:mobile|phone|SMS|opt[ -]?in)\b[^.]{0,160}\b(?:will|is|are)\s+not\s+(?:be\s+)?(?:sold\s+or\s+)?shared\b[^.]{0,160}\bthird[ -]?part/i.test(disclosure);
}

function validateCampaignDraft(campaignInput: JsonObject, liveRegistration = LIVE_MODE()) {
  const usecase = normalizeEnum(campaignInput.usecase, CAMPAIGN_USECASES, "");
  const missing = [];
  for (const key of ["description", "messageFlow", "sample1", "sample2", "helpMessage", "optoutMessage", "privacyPolicyLink", "termsAndConditionsLink"]) {
    if (!nonEmpty(campaignInput[key])) missing.push(key);
  }
  if (!usecase) missing.push("usecase");
  const enabledFeatures = Array.isArray(campaignInput.enabledFeatures) ? campaignInput.enabledFeatures.map(cleanText) : [];
  if (["AGENTS_FRANCHISES", "MIXED", "LOW_VOLUME", "SOLE_PROPRIETOR"].includes(usecase) && enabledFeatures.length === 0) missing.push("enabledFeatures");
  if (enabledFeatures.includes("customer_growth") && !["AGENTS_FRANCHISES", "MIXED", "LOW_VOLUME", "MARKETING", "SOLE_PROPRIETOR"].includes(usecase)) missing.push("usecaseFeatureMismatch");
  if (enabledFeatures.includes("operations") && !["AGENTS_FRANCHISES", "MIXED", "LOW_VOLUME", "SOLE_PROPRIETOR"].includes(usecase)) missing.push("usecaseFeatureMismatch");
  if (["LOW_VOLUME", "SOLE_PROPRIETOR"].includes(usecase)) {
    const methods = campaignOptInMethods(campaignInput);
    const subUsecases = lowVolumeSubUsecases(enabledFeatures);
    if (usecase === "LOW_VOLUME" && subUsecases.length < 2) missing.push("lowVolumeSubUsecases");
    if (cleanText(campaignInput.description).length < 40 || cleanText(campaignInput.description).length > 600) missing.push("descriptionLength");
    if (cleanText(campaignInput.messageFlow).length < 40 || cleanText(campaignInput.messageFlow).length > 600) missing.push("messageFlowLength");
    if (!methods.length || methods.some(method => !["WEBSITE_FORM", "PAPER_FORM", "VERBAL", "KEYWORD"].includes(method))) missing.push("optInMethod");
    if (methods.includes("WEBSITE_FORM") && !validPublicHttpsUrl(campaignInput.optInLocationUrl)) missing.push("optInLocationUrl");
    if (methods.includes("KEYWORD") && !validPublicHttpsUrl(campaignInput.keywordLocationUrl || (!methods.includes("WEBSITE_FORM") ? campaignInput.optInLocationUrl : "")) && !campaignEvidenceUrls(campaignInput).some(validPublicHttpsUrl)) missing.push("optInLocationUrl");
    if (campaignEvidenceUrls(campaignInput).some(url => !validPublicHttpsUrl(url))) missing.push("optInEvidenceUrl");
    const disclosure = cleanText(campaignInput.optInDisclosure);
    if (disclosure.length > 600) missing.push("optInDisclosureLength");
    if (!/\b(?:SMS|text messages?|texts?)\b/i.test(disclosure) || !/\bSTOP\b/i.test(disclosure) || !/\bHELP\b/i.test(disclosure)
      || !/\b(?:frequency|freq|messages? per|messages? may vary)\b/i.test(disclosure)
      || !/\b(?:message|msg)\b.*\bdata rates\b/i.test(disclosure)
      || !smsNoThirdPartyMarketingSharing(disclosure)) missing.push("optInDisclosure");
    if (enabledFeatures.includes("customer_growth") && (!/marketing|promotional/i.test(cleanText(campaignInput.description))
      || !/marketing|promotional/i.test(cleanText(campaignInput.messageFlow))
      || !/marketing|promotional/i.test(disclosure)
      || !/consent is not a condition of purchase|not required (?:to|for) (?:a )?purchase/i.test(disclosure)
      || !nonEmpty(campaignInput.sample3) || !nonEmpty(campaignInput.sample4)
      || cleanText(campaignInput.sample3) === cleanText(campaignInput.sample4))) missing.push("marketingDescriptionAndSamples");
    if (campaignMessageFlow(campaignInput).length > 2048) missing.push("messageFlowMaxLength");
  }
  if (normalizeBoolean(campaignInput.subscriberOptin, true) && !nonEmpty(campaignInput.optinMessage)) {
    missing.push("optinMessage");
  }
  if (normalizeBoolean(campaignInput.embeddedLink, false) && !nonEmpty(campaignInput.embeddedLinkSample)) {
    missing.push("embeddedLinkSample");
  }
  if (campaignInput.termsAndConditions !== true) missing.push("termsAndConditions");
  if (campaignInput.subscriberOptout !== true) missing.push("subscriberOptout");
  if (campaignInput.subscriberHelp !== true) missing.push("subscriberHelp");
  if (!/\bSTOP\b/i.test(cleanText(campaignInput.optoutKeywords))) missing.push("optoutKeywords");
  if (!/\bHELP\b/i.test(cleanText(campaignInput.helpKeywords))) missing.push("helpKeywords");
  const optinMessage = cleanText(campaignInput.optinMessage);
  const optoutMessage = cleanText(campaignInput.optoutMessage);
  const helpMessage = cleanText(campaignInput.helpMessage);
  const rates = /\b(?:msg|msgs|message|messages)\.?\s*(?:&|and)\s*data rates may apply/i;
  const frequency = /(?:message|msg)\s*(?:frequency|freq)|(?:messages?|msgs?)\s+(?:per|each)|frequency varies|(?:up to\s+)?\d+\s*(?:messages?|msgs?)\s*(?:\/|per)\s*[a-z]+/i;
  const support = /[^\s@]+@[^\s@]+\.[^\s@]+/i;
  const supportPhone = /\+?\d[\d().\s-]{7,}\d/;
  if (!/\bSTOP\b/i.test(optinMessage) || !/\bHELP\b/i.test(optinMessage) || !rates.test(optinMessage) || !frequency.test(optinMessage)) missing.push("optinMessageCompliance");
  if (!/\bSTART\b/i.test(optoutMessage) || !/unsubscribed|opted out|no (?:more|further) messages/i.test(optoutMessage)) missing.push("optoutMessageCompliance");
  if (!/\bSTOP\b/i.test(helpMessage) || (!support.test(helpMessage) && !supportPhone.test(helpMessage)) || !rates.test(helpMessage) || !frequency.test(helpMessage)) missing.push("helpMessageCompliance");
  for (const key of ["sample1", "sample2", "sample3", "sample4", "sample5", "helpMessage", "optinMessage", "optoutMessage"]) {
    if (cleanText(campaignInput[key]).length > 255) missing.push(`${key}MaxLength`);
  }
  if (cleanText(campaignInput.messageFlow).length > 2048) missing.push("messageFlowMaxLength");
  return {
    ok: missing.length === 0,
    missing,
    usecase
  };
}

function brandPayload(profile: SmsComplianceProfile) {
  const brand = asObject(profile.brand);
  const payload: JsonObject = {
    country: cleanText(brand.country || "US").toUpperCase(),
    displayName: cleanText(brand.displayName),
    email: cleanText(brand.email),
    entityType: normalizeEnum(brand.entityType || brand.entity_type, BRAND_ENTITY_TYPES, ""),
    vertical: normalizeEnum(brand.vertical, BRAND_VERTICALS, ""),
    companyName: cleanText(brand.companyName),
    ein: cleanText(brand.ein),
    phone: normalizePhone(brand.phone),
    mobilePhone: normalizePhone(brand.mobilePhone),
    street: [cleanText(brand.street), cleanText(brand.address2)].filter(Boolean).join(", "),
    city: cleanText(brand.city),
    state: cleanText(brand.state).toUpperCase(),
    postalCode: cleanText(brand.postalCode),
    website: normalizeWebsite(brand.website),
    firstName: cleanText(brand.firstName),
    lastName: cleanText(brand.lastName),
    businessContactEmail: cleanText(brand.businessContactEmail),
    stockSymbol: cleanText(brand.stockSymbol).toUpperCase(),
    stockExchange: normalizeEnum(brand.stockExchange, STOCK_EXCHANGES, ""),
    isReseller: normalizeBoolean(brand.isReseller, false),
    webhookURL: env.telnyxWebhookUrl,
    ...(env.telnyxWebhookFailoverUrl ? { webhookFailoverURL: env.telnyxWebhookFailoverUrl } : {}),
    ...(smsComplianceProfileIsMock(profile) ? { mock: true } : {})
  };
  // Drafts may retain company fields when a user changes registration paths.
  // Sole proprietor identity is verified using the individual's name and mobile.
  if (payload.entityType === "SOLE_PROPRIETOR") {
    delete payload.companyName;
    delete payload.ein;
    delete payload.stockSymbol;
    delete payload.stockExchange;
  }
  for (const key of Object.keys(payload)) {
    if (payload[key] === "" || payload[key] == null) delete payload[key];
  }
  return payload;
}

function brandSubmissionContext(profile: SmsComplianceProfile, payload: JsonObject) {
  const refs = asObject(profile.provider_refs);
  const existingBrandId = cleanText(refs.telnyx_brand_id);
  const revision = payloadHash(payload).slice(0, 12);
  if (existingBrandId && /failed|rejected|unverified/.test(cleanText(profile.brand_status).toLowerCase())) {
    return { existingBrandId, correcting: true, revision, operationType: `brand_update_${revision}` };
  }
  const storedOperationType = cleanText(refs.telnyx_brand_submission_operation_type);
  const storedRevision = cleanText(refs.telnyx_brand_submission_revision);
  if (existingBrandId && storedOperationType && storedRevision) {
    return {
      existingBrandId,
      correcting: storedOperationType.startsWith("brand_update_"),
      revision: storedRevision,
      operationType: storedOperationType
    };
  }
  return { existingBrandId, correcting: false, revision, operationType: "brand_submission" };
}

function lowVolumeSubUsecases(enabledFeatures: unknown): string[] {
  const features = Array.isArray(enabledFeatures) ? enabledFeatures.map(cleanText) : [];
  return [
    ...(features.includes("crm_conversations") ? ["CUSTOMER_CARE"] : []),
    ...(features.includes("operations") ? ["ACCOUNT_NOTIFICATION"] : []),
    ...(features.includes("customer_growth") ? ["MARKETING"] : [])
  ];
}

function campaignPayload(profile: SmsComplianceProfile, referenceRevision = "initial") {
  const campaign = asObject(profile.campaign);
  const providerRefs = asObject(profile.provider_refs);
  const brandId = cleanText(campaign.brandId || providerRefs.telnyx_brand_id || providerRefs.tcr_brand_id);
  const usecase = cleanText(campaign.usecase || "CUSTOMER_CARE").toUpperCase();
  const payload: JsonObject = {
    brandId,
    usecase,
    ...(usecase === "LOW_VOLUME" ? { subUsecases: lowVolumeSubUsecases(campaign.enabledFeatures) } : {}),
    description: cleanText(campaign.description),
    messageFlow: campaignMessageFlow(campaign),
    sample1: cleanText(campaign.sample1),
    sample2: cleanText(campaign.sample2),
    sample3: cleanText(campaign.sample3),
    sample4: cleanText(campaign.sample4),
    sample5: cleanText(campaign.sample5),
    subscriberOptin: normalizeBoolean(campaign.subscriberOptin, true),
    subscriberOptout: normalizeBoolean(campaign.subscriberOptout, true),
    subscriberHelp: normalizeBoolean(campaign.subscriberHelp, true),
    optinKeywords: cleanText(campaign.optinKeywords || "START"),
    optinMessage: cleanText(campaign.optinMessage),
    optoutKeywords: cleanText(campaign.optoutKeywords || "STOP"),
    optoutMessage: cleanText(campaign.optoutMessage),
    helpKeywords: cleanText(campaign.helpKeywords || "HELP"),
    helpMessage: cleanText(campaign.helpMessage),
    embeddedLink: normalizeBoolean(campaign.embeddedLink, false),
    embeddedLinkSample: cleanText(campaign.embeddedLinkSample),
    embeddedPhone: normalizeBoolean(campaign.embeddedPhone, false),
    numberPool: normalizeBoolean(campaign.numberPool, false),
    directLending: normalizeBoolean(campaign.directLending, false),
    ageGated: normalizeBoolean(campaign.ageGated, false),
    termsAndConditions: normalizeBoolean(campaign.termsAndConditions, true),
    termsAndConditionsLink: cleanText(campaign.termsAndConditionsLink),
    privacyPolicyLink: cleanText(campaign.privacyPolicyLink),
    referenceId: `fm_${payloadHash(`${profile.external_organization_id}:${profile.id}`).slice(0, 16)}_${cleanText(referenceRevision).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "initial"}`,
    autoRenewal: normalizeBoolean(campaign.autoRenewal, true),
    webhookURL: env.telnyxWebhookUrl,
    ...(env.telnyxWebhookFailoverUrl ? { webhookFailoverURL: env.telnyxWebhookFailoverUrl } : {})
  };
  for (const key of Object.keys(payload)) {
    if (payload[key] === "" || payload[key] == null) delete payload[key];
  }
  return payload;
}

function campaignSubmissionContext(profile: SmsComplianceProfile) {
  const refs = asObject(profile.provider_refs);
  const previousCampaignId = cleanText(refs.telnyx_campaign_id);
  const adverse = /failed|rejected|expired/.test(cleanText(profile.campaign_status).toLowerCase());
  if (previousCampaignId && adverse) {
    const comparable = campaignPayload(profile, "replacement");
    delete comparable.referenceId;
    const revision = payloadHash({ previous_campaign_id: previousCampaignId, campaign: comparable }).slice(0, 12);
    return {
      replacement: true,
      previousCampaignId,
      revision,
      operationType: `campaign_replacement_${revision}`,
      payload: campaignPayload(profile, revision)
    };
  }
  const storedOperationType = cleanText(refs.telnyx_campaign_submission_operation_type);
  const storedRevision = cleanText(refs.telnyx_campaign_submission_revision);
  if (previousCampaignId && storedOperationType && storedRevision) {
    return {
      replacement: storedOperationType.startsWith("campaign_replacement_"),
      previousCampaignId: cleanText(refs.telnyx_campaign_submission_previous_campaign_id),
      revision: storedRevision,
      operationType: storedOperationType,
      payload: campaignPayload(profile, storedRevision)
    };
  }
  return { replacement: false, previousCampaignId: "", revision: "initial", operationType: "campaign_submission", payload: campaignPayload(profile) };
}

function campaignSubmissionProfilePatch(
  profile: SmsComplianceProfile,
  context: ReturnType<typeof campaignSubmissionContext>,
  telnyxCampaignId: string,
  tcrCampaignId = ""
) {
  const refs = asObject(profile.provider_refs);
  const previousTelnyxIds = Array.isArray(refs.previous_telnyx_campaign_ids) ? refs.previous_telnyx_campaign_ids.map(cleanText).filter(Boolean) : [];
  const previousTcrIds = Array.isArray(refs.previous_tcr_campaign_ids) ? refs.previous_tcr_campaign_ids.map(cleanText).filter(Boolean) : [];
  const oldTcrCampaignId = cleanText(refs.tcr_campaign_id);
  return {
    status: "campaign_submitted",
    campaign_status: "submitted",
    phone_number_campaign_status: context.replacement ? "replacement_pending" : "unassigned",
    phone_number_campaign_id: context.replacement ? cleanText(profile.phone_number_campaign_id || context.previousCampaignId) : "",
    provider_refs: {
      telnyx_campaign_id: telnyxCampaignId,
      tcr_campaign_id: tcrCampaignId,
      telnyx_campaign_submission_operation_type: context.operationType,
      telnyx_campaign_submission_revision: context.revision,
      telnyx_campaign_submission_previous_campaign_id: context.previousCampaignId,
      ...(context.replacement ? {
        previous_telnyx_campaign_ids: [...new Set([...previousTelnyxIds, context.previousCampaignId].filter(Boolean))],
        previous_tcr_campaign_ids: [...new Set([...previousTcrIds, oldTcrCampaignId].filter(Boolean))]
      } : {})
    }
  };
}

export function profileValidation(profile: SmsComplianceProfile) {
  const brand = validateBrandDraft(asObject(profile.brand));
  const campaign = validateCampaignDraft(asObject(profile.campaign), !smsComplianceProfileIsMock(profile));
  const selectedNumber = asObject(profile.campaign).selectedNumber;
  return {
    brand,
    campaign,
    number: {
      ok: Boolean(normalizePhone(selectedNumber)),
      selected_number: normalizePhone(selectedNumber)
    },
    ready_for_brand_submission: brand.ok,
    ready_for_campaign_submission: brand.ok && campaign.ok && Boolean(normalizePhone(selectedNumber)) && Boolean(cleanText(asObject(profile.provider_refs).telnyx_brand_id || asObject(profile.provider_refs).tcr_brand_id))
  };
}

export function validateCampaignContent(profile: SmsComplianceProfile) {
  const campaign = asObject(profile.campaign);
  const brandName = cleanText(asObject(profile.brand).displayName || asObject(profile.brand).companyName).toLowerCase();
  const samples = [campaign.sample1, campaign.sample2, campaign.sample3, campaign.sample4, campaign.sample5].map(cleanText).filter(Boolean);
  const issues: string[] = [];
  if (brandName && samples.some((sample) => !sample.toLowerCase().includes(brandName))) issues.push("Every sample message must identify the registered business display name.");
  if (samples.some((sample) => !/\bSTOP\b/i.test(sample))) issues.push("Every sample message must explain how to opt out with STOP.");
  if (!/opt[ -]?in|consent|agree/i.test(cleanText(campaign.messageFlow))) issues.push("The message flow must clearly explain how recipients opt in or consent.");
  if (cleanText(campaign.usecase).toUpperCase() === "LOW_VOLUME") {
    if (brandName && !cleanText(campaign.optInDisclosure).toLowerCase().includes(brandName)) {
      issues.push("The actual opt-in language must identify the registered business name.");
    }
    if (lowVolumeSubUsecases(campaign.enabledFeatures).length > samples.length) {
      issues.push("Provide at least one representative sample for each registered messaging purpose.");
    }
  }
  const autoresponses = smsAutoresponsePlan(profile);
  if (!autoresponses.ok) issues.push(`START/STOP/HELP response requirements are incomplete: ${autoresponses.issues.join(", ")}.`);
  return { ok: issues.length === 0, issues };
}

async function requireSmsSettingsAccess(request: Parameters<typeof requirePlatformAuth>[0], orgId: string, csrf = false) {
  const context = await requirePlatformAuth(request, { orgId, csrf, permission: "manage_company_settings" });
  if (!(await isAppFlagEnabled(orgId, "platform", "sms_settings"))) {
    throw forbidden("app_flag_disabled", "SMS settings are not enabled for this organization.");
  }
  return context;
}

async function profileForRequest(orgId: string, profileId: string) {
  const organization = await ensureMessagingOrganization(orgId);
  const profile = await readSmsComplianceProfile(organization.id, profileId);
  return { organization, profile };
}

function providerProfileName(profile: SmsComplianceProfile) {
  return `FirstMate ${profile.external_organization_id} ${profile.id}`.slice(0, 128);
}

function normalizedAutoresponseConfig(config: TelnyxAutorespConfig) {
  return {
    id: cleanText(config.id),
    op: normalizeTelnyxAutoresponseOp(config.op),
    keywords: [...new Set((Array.isArray(config.keywords) ? config.keywords : []).map((keyword) => cleanText(keyword).toUpperCase()).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right)),
    country_code: cleanText(config.country_code).toUpperCase(),
    resp_text: cleanText(config.resp_text)
  };
}

function autoresponseConfigMatches(config: TelnyxAutorespConfig, desired: DesiredSmsAutoresponse) {
  const normalized = normalizedAutoresponseConfig(config);
  return normalized.op === desired.op
    && normalized.country_code === desired.country_code
    && normalized.resp_text === desired.resp_text
    && JSON.stringify(normalized.keywords) === JSON.stringify(desired.keywords);
}

function autoresponseOperationType(op: DesiredSmsAutoresponse["op"]) {
  return `messaging_autoresponse_${op}`;
}

async function listOrganizationAutoresponses(
  client: ReturnType<typeof createTelnyxClient>,
  messagingProfileId: string
) {
  return (await client.listMessagingProfileAutorespConfigs(messagingProfileId, "US"))
    .map((config) => normalizedAutoresponseConfig(config) as TelnyxAutorespConfig);
}

async function reconcileOrganizationAutoresponses(
  profile: SmsComplianceProfile,
  messagingProfileId: string,
  client: ReturnType<typeof createTelnyxClient>
) {
  const plan = smsAutoresponsePlan(profile);
  if (!plan.ok) {
    throw badRequest(
      "autoresponse_profile_incomplete",
      "START, STOP, and HELP responses must each contain 20–255 characters before the campaign can be submitted.",
      { missing: plan.issues }
    );
  }

  let currentConfigs = await listOrganizationAutoresponses(client, messagingProfileId);
  const configIds: Record<string, string> = {};

  for (const desired of plan.configs) {
    const operationType = autoresponseOperationType(desired.op);
    const requestHash = payloadHash({ messaging_profile_id: messagingProfileId, ...desired });
    let operation = (await beginProviderOperation({
      organization_id: profile.external_organization_id,
      compliance_profile_id: profile.id,
      operation_type: operationType,
      request_hash: requestHash
    }));
    if (operation.state === "conflict") {
      const previousStatus = cleanText(asObject(operation.operation).status);
      if (["succeeded", "failed"].includes(previousStatus)) {
        (await resetProviderOperationForRetry(profile.external_organization_id, profile.id, operationType, {
          code: "autoresponse_configuration_revised",
          message: "The registered auto-response copy changed before campaign submission."
        }));
        operation = (await beginProviderOperation({
          organization_id: profile.external_organization_id,
          compliance_profile_id: profile.id,
          operation_type: operationType,
          request_hash: requestHash
        }));
      }
    }
    if (operation.state === "conflict") {
      throw conflict("provider_operation_conflict", `A different ${desired.op.toUpperCase()} auto-response reconciliation is unresolved.`);
    }
    if (operation.state === "pending") {
      throw conflict("provider_operation_in_progress", `The ${desired.op.toUpperCase()} auto-response is already being reconciled.`);
    }

    let matches = currentConfigs.filter((config) => config.country_code === "US" && normalizeTelnyxAutoresponseOp(config.op) === desired.op);
    const operationId = cleanText(asObject(operation.operation).id);
    if (matches.length > 1) {
      (await finishProviderOperation(operationId, {
        status: "failed",
        error: { code: "duplicate_autoresponse_configs", op: desired.op, config_ids: matches.map((config) => config.id) }
      }));
      throw conflict(
        "duplicate_autoresponse_configs",
        `Multiple Telnyx ${desired.op.toUpperCase()} auto-response settings exist for this organization and require operator reconciliation.`
      );
    }

    let match = matches[0] || null;
    if (match && !autoresponseConfigMatches(match, desired)) {
      let updateError: unknown = null;
      try {
        await client.updateMessagingProfileAutorespConfig(messagingProfileId, match.id, desired);
      } catch (error) {
        updateError = error;
      }
      try {
        currentConfigs = await listOrganizationAutoresponses(client, messagingProfileId);
      } catch (error) {
        if (updateError) throw updateError;
        throw error;
      }
      matches = currentConfigs.filter((config) => config.country_code === "US" && normalizeTelnyxAutoresponseOp(config.op) === desired.op);
      match = matches.length === 1 && autoresponseConfigMatches(matches[0]!, desired) ? matches[0]! : null;
      if (!match) {
        (await finishProviderOperation(operationId, {
          status: "failed",
          error: updateError ? telnyxErrorDetails(updateError) : { code: "autoresponse_update_not_verified", op: desired.op }
        }));
        if (updateError) throw updateError;
        throw conflict("autoresponse_update_not_verified", `Telnyx did not confirm the updated ${desired.op.toUpperCase()} auto-response.`);
      }
    }

    if (!match) {
      if (operation.state === "outcome_unknown") {
        throw conflict(
          "provider_operation_outcome_unknown",
          `The prior ${desired.op.toUpperCase()} auto-response create request is still ambiguous. FirstMate will not create a duplicate.`
        );
      }
      if (operation.state === "succeeded") {
        (await resetProviderOperationForRetry(profile.external_organization_id, profile.id, operationType, {
          code: "autoresponse_config_missing",
          provider_id: cleanText(asObject(operation.operation).provider_id)
        }));
        operation = (await beginProviderOperation({
          organization_id: profile.external_organization_id,
          compliance_profile_id: profile.id,
          operation_type: operationType,
          request_hash: requestHash
        }));
      }
      const createOperationId = cleanText(asObject(operation.operation).id);
      let createError: unknown = null;
      try {
        await client.createMessagingProfileAutorespConfig(messagingProfileId, desired);
      } catch (error) {
        createError = error;
      }
      try {
        currentConfigs = await listOrganizationAutoresponses(client, messagingProfileId);
      } catch (error) {
        const unknown = !createError || (createError instanceof TelnyxError && asObject(createError.details).submission_unknown === true);
        (await finishProviderOperation(createOperationId, {
          status: unknown ? "outcome_unknown" : "failed",
          error: telnyxErrorDetails(createError || error)
        }));
        if (createError && !unknown) throw createError;
        throw conflict("provider_operation_outcome_unknown", `Telnyx accepted the ${desired.op.toUpperCase()} auto-response request but its result could not be verified.`);
      }
      matches = currentConfigs.filter((config) => config.country_code === "US" && normalizeTelnyxAutoresponseOp(config.op) === desired.op);
      match = matches.length === 1 && autoresponseConfigMatches(matches[0]!, desired) ? matches[0]! : null;
      if (!match) {
        const unknown = !createError || (createError instanceof TelnyxError && asObject(createError.details).submission_unknown === true);
        (await finishProviderOperation(createOperationId, {
          status: unknown ? "outcome_unknown" : "failed",
          error: createError ? telnyxErrorDetails(createError) : { code: "autoresponse_create_not_visible", op: desired.op }
        }));
        if (createError && !unknown) throw createError;
        throw conflict(
          "provider_operation_outcome_unknown",
          `The ${desired.op.toUpperCase()} auto-response create request could not be reconciled. FirstMate will not create a duplicate.`
        );
      }
    }

    (await finishProviderOperation(cleanText(asObject(operation.operation).id), {
      status: "succeeded",
      provider_id: match.id,
      response: { id: match.id, op: desired.op, country_code: desired.country_code, configuration_hash: requestHash }
    }));
    configIds[desired.op] = match.id;
  }

  return { ...plan, configIds };
}

export async function ensureOrganizationTelnyxAutoresponses(
  profile: SmsComplianceProfile,
  messagingProfileId: string,
  client: ReturnType<typeof createTelnyxClient> = createTelnyxClient()
) {
  if (!messagingProfileId) {
    throw badRequest("messaging_profile_missing", "Create the organization's Telnyx Messaging Profile before configuring keyword responses.");
  }
  const plan = smsAutoresponsePlan(profile);
  try {
    const reconciled = await reconcileOrganizationAutoresponses(profile, messagingProfileId, client);
    const syncedAt = new Date().toISOString();
    const mutation = await mutateSmsComplianceProfileAtomically(profile, (current) => {
      const currentPlan = smsAutoresponsePlan(current);
      if (!currentPlan.ok || currentPlan.hash !== reconciled.hash) {
        return {
          event: {
            type: "messaging_autoresponses_configuration_changed",
            provider: "telnyx",
            messaging_profile_id: messagingProfileId,
            reconciled_hash: reconciled.hash,
            current_hash: currentPlan.hash
          },
          patch: {
            autoresponse_state: {
              ...asObject(current.autoresponse_state),
              status: "pending",
              desired_hash: currentPlan.hash
            }
          },
          result: { configured: false }
        };
      }
      return {
        event: {
          type: "messaging_autoresponses_verified",
          provider: "telnyx",
          messaging_profile_id: messagingProfileId,
          configuration_hash: reconciled.hash,
          config_ids: reconciled.configIds
        },
        patch: {
          autoresponse_state: {
            status: "configured",
            messaging_profile_id: messagingProfileId,
            desired_hash: reconciled.hash,
            applied_hash: reconciled.hash,
            config_ids: reconciled.configIds,
            synced_at: syncedAt
          }
        },
        result: { configured: true }
      };
    });
    if (!mutation.result.configured) {
      throw conflict("autoresponse_configuration_changed", "Campaign keyword-response copy changed during Telnyx reconciliation. Retry with the latest draft.");
    }
    return mutation.profile;
  } catch (error) {
    const unknown = error instanceof PlatformError && error.code === "provider_operation_outcome_unknown";
    const changed = error instanceof PlatformError && error.code === "autoresponse_configuration_changed";
    await mutateSmsComplianceProfileAtomically(profile, (current) => ({
      event: {
        type: "messaging_autoresponses_sync_failed",
        provider: "telnyx",
        messaging_profile_id: messagingProfileId,
        error: telnyxErrorDetails(error)
      },
      patch: {
        autoresponse_state: {
          ...asObject(current.autoresponse_state),
          status: unknown ? "outcome_unknown" : changed ? "pending" : "failed",
          desired_hash: smsAutoresponsePlan(current).hash,
          last_error: telnyxErrorDetails(error)
        },
        status: cleanText(current.status).toLowerCase() === "active" ? "provider_update_pending" : current.status
      },
      result: { configured: false }
    }));
    throw error;
  }
}

export async function ensureOrganizationTelnyxProfile(
  profile: SmsComplianceProfile,
  client: ReturnType<typeof createTelnyxClient> = createTelnyxClient()
) {
  const existingId = cleanText(asObject(profile.provider_refs).telnyx_messaging_profile_id);
  const configuration = {
    name: providerProfileName(profile),
    enabled: true,
    webhook_url: env.telnyxWebhookUrl,
    ...(env.telnyxWebhookFailoverUrl ? { webhook_failover_url: env.telnyxWebhookFailoverUrl } : {}),
    webhook_api_version: "2",
    whitelisted_destinations: ["US"],
    smart_encoding: true,
    mms_transcoding: true,
    daily_spend_limit_enabled: true,
    daily_spend_limit: env.telnyxDailySpendLimit
  };
  if (existingId) {
    await client.updateMessagingProfile(existingId, configuration);
    return { profile, messagingProfileId: existingId };
  }
  const operation = (await beginProviderOperation({
    organization_id: profile.external_organization_id,
    compliance_profile_id: profile.id,
    operation_type: "messaging_profile_creation",
    request_hash: payloadHash(configuration)
  }));
  if (operation.state === "conflict") {
    throw conflict("provider_operation_conflict", "A different Messaging Profile operation already exists for this SMS registration.");
  }
  if (operation.state === "pending") {
    throw conflict("provider_operation_in_progress", "The organization Messaging Profile is already being created.");
  }

  const operationId = cleanText(asObject(operation.operation).id);
  let operationFinalized = operation.state === "succeeded";
  try {
    let messagingProfileId = "";
    let eventType = "messaging_profile_reconciled";

    if (operation.state === "succeeded") {
      messagingProfileId = cleanText(asObject(operation.operation).provider_id);
      if (!messagingProfileId) {
        throw conflict("provider_operation_incomplete", "The existing Messaging Profile operation is missing its provider identifier and requires operator reconciliation.");
      }
      await client.updateMessagingProfile(messagingProfileId, configuration);
      eventType = "messaging_profile_operation_replayed";
    } else {
      const matches = await client.listMessagingProfilesByName(configuration.name, 100);
      if (matches.length > 1) {
        (await finishProviderOperation(operationId, {
          status: "outcome_unknown",
          error: {
            code: "messaging_profile_reconciliation_ambiguous",
            deterministic_name: configuration.name,
            matching_profile_ids: matches.map((entry) => entry.id)
          }
        }));
        operationFinalized = true;
        throw conflict("provider_operation_outcome_unknown", "Multiple Telnyx Messaging Profiles match this organization. FirstMate will not choose one automatically.");
      }

      const existing = matches[0] || null;
      if (existing) {
        messagingProfileId = existing.id;
        await client.updateMessagingProfile(messagingProfileId, configuration);
        eventType = operation.state === "outcome_unknown" ? "messaging_profile_reconciled" : "messaging_profile_reused";
      } else {
        if (operation.state === "outcome_unknown") {
          throw conflict("provider_operation_outcome_unknown", "The interrupted Messaging Profile request is not yet visible in Telnyx. FirstMate will not create a duplicate automatically.");
        }
        const response = await client.createMessagingProfile(configuration);
        messagingProfileId = providerId(response, ["id"]);
        if (!messagingProfileId) {
          throw new TelnyxError("Telnyx accepted the Messaging Profile request without returning an ID.", 502, { submission_unknown: true });
        }
        eventType = "messaging_profile_created";
      }

      (await finishProviderOperation(operationId, {
        status: "succeeded",
        provider_id: messagingProfileId,
        response: { id: messagingProfileId, name: configuration.name }
      }));
      operationFinalized = true;
    }

    const saved = await appendSmsComplianceEvent(profile, {
      type: eventType,
      provider: "telnyx",
      messaging_profile_id: messagingProfileId,
      deterministic_name: configuration.name
    }, { provider_refs: { telnyx_messaging_profile_id: messagingProfileId } });
    return { profile: saved, messagingProfileId };
  } catch (error) {
    if (!operationFinalized && operation.state === "created") {
      const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
      (await finishProviderOperation(operationId, { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
    }
    throw error;
  }
}

function availableNumberView(entry: unknown) {
  const number = asObject(entry);
  const regions = Array.isArray(number.region_information) ? number.region_information.map(asObject) : [];
  const features = Array.isArray(number.features) ? number.features.map((item) => cleanText(asObject(item).name || item)).filter(Boolean) : [];
  const costs = asObject(number.cost_information);
  const phoneNumber = normalizePhone(number.phone_number);
  return {
    phone_number: phoneNumber,
    display_number: phoneNumber,
    locality: cleanText(number.locality || number.city || regions.find((item) => ["locality", "city", "rate_center"].includes(cleanText(item.region_type).toLowerCase()))?.region_name),
    region: cleanText(regions.find((item) => ["administrative_area", "state"].includes(cleanText(item.region_type)))?.region_name || "US"),
    country_code: "US",
    features,
    monthly_cost: cleanText(costs.monthly_cost),
    setup_cost: cleanText(costs.upfront_cost),
    currency: cleanText(costs.currency || "USD"),
    reservable: number.reservable === true,
    quickship: number.quickship === true,
    mock: false
  };
}

/*
 * A registration's draft, saved the same way by the routes below (the step by step wizard) and by the agentic SMS setup
 * (comms/sms-setup.ts, GP-676): the same editable fields, hosted policy links and locks once it is submitted. The caller
 * has checked who may change it (requireSmsSettingsAccess, or the published action's policy).
 */
export async function createSmsRegistrationDraft(orgId: string, body: JsonObject) {
  const organization = await ensureMessagingOrganization(orgId);
  const profile = await createSmsComplianceProfile(organization, {
    brand: editableBrand(body.brand, orgId),
    campaign: editableCampaign(body.campaign, orgId),
    actor: { source: "platform_settings" }
  });
  const campaign = withHostedSmsPolicyLinks(asObject(profile.campaign), profile);
  const validation = profileValidation({ ...profile, campaign });
  const saved = await updateSmsComplianceProfile(profile, { campaign, validation });
  return { organization, profile: saved };
}

export async function updateSmsRegistrationDraft(orgId: string, profile: SmsComplianceProfile, body: JsonObject) {
  const brandPatch = Object.prototype.hasOwnProperty.call(body, "brand") ? editableBrand(body.brand, orgId) : {};
  const requestedCampaignPatch = Object.prototype.hasOwnProperty.call(body, "campaign") ? editableCampaign(body.campaign, orgId) : {};
  const mutation = await mutateSmsComplianceProfileAtomically(profile, async (current) => {
    // Hosted policy pages (FM-585): the links are always this registration's own hosted URLs, whatever was sent.
    const hostedLinks = withHostedSmsPolicyLinks({ ...asObject(current.campaign), ...requestedCampaignPatch }, current);
    const campaignPatch = Object.prototype.hasOwnProperty.call(body, "campaign") && usesHostedSmsPolicies(hostedLinks)
      ? { ...requestedCampaignPatch, privacyPolicyLink: hostedLinks.privacyPolicyLink, termsAndConditionsLink: hostedLinks.termsAndConditionsLink }
      : requestedCampaignPatch;
    const refs = asObject(current.provider_refs);
    const brandChanged = changesStoredFields(current.brand, brandPatch);
    const campaignChanged = changesStoredFields(current.campaign, campaignPatch);
    const brandCanBeCorrected = /failed|rejected|unverified/.test(cleanText(current.brand_status).toLowerCase());
    const campaignCanBeCorrected = /failed|rejected|expired/.test(cleanText(current.campaign_status).toLowerCase());
    const brandOperation = (await findUnresolvedProviderOperationByPrefix(orgId, current.id, "brand"));
    const campaignOperation = (await findUnresolvedProviderOperationByPrefix(orgId, current.id, "campaign"));
    if (smsRegistrationIsLive(orgId) && cleanText(refs.telnyx_brand_id) && !brandCanBeCorrected && brandChanged) {
      throw conflict("submitted_brand_locked", "Submitted legal brand fields cannot be changed locally. Resolve a rejection first or use a synchronized provider update workflow.");
    }
    if (smsRegistrationIsLive(orgId) && cleanText(refs.telnyx_campaign_id) && !campaignCanBeCorrected && campaignChanged) {
      throw conflict("submitted_campaign_locked", "Submitted campaign fields cannot be changed locally because the registered carrier campaign is immutable.");
    }
    if (smsRegistrationIsLive(orgId) && brandChanged && ["pending", "outcome_unknown"].includes(cleanText(brandOperation?.status))) {
      throw conflict("brand_submission_locked", "Brand fields cannot change while the Telnyx submission is in progress or awaiting reconciliation.");
    }
    if (smsRegistrationIsLive(orgId) && campaignChanged && ["pending", "outcome_unknown"].includes(cleanText(campaignOperation?.status))) {
      throw conflict("campaign_submission_locked", "Campaign fields cannot change while the Telnyx submission is in progress or awaiting reconciliation.");
    }
    const nextBrand = { ...asObject(current.brand), ...brandPatch };
    const nextCampaign = { ...asObject(current.campaign), ...campaignPatch };
    const draft = { ...current, brand: nextBrand, campaign: nextCampaign };
    const autoresponseChanged = smsAutoresponseFieldsChanged(current.campaign, campaignPatch);
    return {
      event: { type: "profile_draft_updated", source: "platform_settings" },
      patch: {
        brand: nextBrand,
        campaign: nextCampaign,
        ...(autoresponseChanged ? {
          autoresponse_state: {
            ...asObject(current.autoresponse_state),
            status: "pending",
            desired_hash: ""
          }
        } : {}),
        validation: profileValidation(draft)
      },
      result: { updated: true }
    };
  });
  return mutation.profile;
}

/** Numbers a business can pick in an area code (simulated where registration is). Looking costs nothing. */
export async function searchSmsNumbers(orgId: string, areaCodeInput: unknown) {
  const areaCode = normalizeAreaCode(areaCodeInput);
  if (!areaCode) {
    throw badRequest("invalid_area_code", "Enter a valid US/Canada three digit area code.");
  }
  if (!smsRegistrationIsLive(orgId)) return { ok: true, mock: true, area_code: areaCode, numbers: mockAvailableNumbers(areaCode) };
  let response: JsonObject;
  try { response = asObject(await createTelnyxClient().searchAvailablePhoneNumbers(areaCode, 20)); }
  catch (error) {
    if (error instanceof TelnyxError && error.statusCode === 400 && /no numbers found/i.test(`${error.message} ${JSON.stringify(error.details)}`)) {
      return { ok: true, mock: false, area_code: areaCode, numbers: [] };
    }
    throw error;
  }
  const numbers = (Array.isArray(response.data) ? response.data : [])
    .map(availableNumberView)
    .filter((number) => number.phone_number && number.features.includes("sms"));
  return { ok: true, mock: false, area_code: areaCode, numbers };
}

function requireDeveloperMessagingSurface() {
  if (env.isProduction || LIVE_MODE()) throw notFound("route_not_found", "This developer messaging route is not available.");
}

export const registerMessagingApi: FastifyPluginAsync = async (app) => {
  app.addHook("onReady", async () => {
    if (hasLiveSmsRegistration()) {
      const missing = [
        !env.telnyxApiKey && "TELNYX_API_KEY",
        !env.telnyxWebhookPublicKey && "TELNYX_WEBHOOK_PUBLIC_KEY",
        env.telnyxWebhookPublicKey && !isTelnyxWebhookPublicKeyValid() && "TELNYX_WEBHOOK_PUBLIC_KEY (valid Ed25519 key)",
        env.messagingEncryptionKey.length < 32 && "MESSAGING_ENCRYPTION_KEY (at least 32 characters)",
        !env.smsRequireConsent && "SMS_REQUIRE_CONSENT=true",
        !env.telnyxWebhookUrl.startsWith("https://") && "TELNYX_WEBHOOK_URL (HTTPS)",
        env.isProduction && !process.env.PUBLIC_BASE_URL && "PUBLIC_BASE_URL",
        env.isProduction && (!process.env.PLATFORM_SESSION_SECRET || process.env.PLATFORM_SESSION_SECRET.length < 32) && "PLATFORM_SESSION_SECRET (explicit, at least 32 characters)",
        env.isProduction && !path.isAbsolute(env.messagingStorageRoot) && "MESSAGING_STORAGE_ROOT (absolute path)"
      ].filter(Boolean);
      if (missing.length) throw new Error(`Live SMS is not safely configured. Missing: ${missing.join(", ")}`);
      const storageHealth = await verifyCommunicationsDatabaseWritable();
      app.log.info({
        database_path: storageHealth.databasePath,
        wal_checkpoint: storageHealth.checkpoint
      }, "Messaging storage is writable and migrated");
      if (LIVE_MODE()) startSmsDeliveryWorker();
    }
  });
  app.addHook("onClose", async () => {
    await stopSmsDeliveryWorker();
    (await closeCommunicationsDatabase());
  });
  app.addHook("onSend", async (request, reply, payload) => {
    if (request.url.includes("/messaging/") || request.url.includes("/sms/")) reply.header("Cache-Control", "no-store");
    return payload;
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      reply.code(400);
      return reply.send({ ok: false, error: "validation_error", issues: error.issues });
    }
    if (error instanceof TelnyxError) {
      reply.code(error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 502);
      return reply.send({ ok: false, error: "telnyx_error", message: error.message, details: error.details });
    }
    if (error instanceof PlatformError) {
      reply.code(error.statusCode);
      return reply.send({ ok: false, error: error.code, message: error.message, details: error.details ?? null });
    }
    app.log.error(error);
    reply.code(500);
    return reply.send({ ok: false, error: "internal_error", message: "An unexpected error occurred." });
  });

  startTelnyxWebhookInbox();
  await app.register(async (webhookApp) => {
    webhookApp.removeContentTypeParser("application/json");
    webhookApp.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 512 * 1024 }, (_request, body, done) => done(null, body));
    webhookApp.post("/webhooks/telnyx", { bodyLimit: 512 * 1024 }, async (request, reply) => {
      const rawBody = Buffer.isBuffer(request.body) ? request.body : Buffer.from(String(request.body ?? ""));
      const verification = verifyTelnyxWebhook(
        rawBody,
        request.headers["telnyx-signature-ed25519"],
        request.headers["telnyx-timestamp"]
      );
      if (!verification.ok) {
        reply.code(401);
        return { ok: false, error: verification.reason };
      }
      let body: unknown;
      try {
        body = JSON.parse(rawBody.toString("utf8"));
      } catch {
        reply.code(400);
        return { ok: false, error: "invalid_json" };
      }
      const query = asObject(request.query);
      const deliveryId = cleanText(query.delivery_id);
      const correlatedDeliveryId = verifyTelnyxDeliveryWebhookToken(deliveryId, cleanText(query.delivery_token)) ? deliveryId : "";
      // Stored, then answered: the event is processed from its stored row (platform/webhook_inbox.ts),
      // by the platform worker in a cluster and by this process otherwise.
      const result = await storeTelnyxWebhook(body, correlatedDeliveryId);
      return { ok: true, ...result };
    });
  });

  app.get("/", async () => ({
    ok: true,
    api: "messaging",
    provider: "telnyx",
    routes: {
      telnyxConfig: "/telnyx/config",
      telnyxHealth: "/telnyx/health",
      setup: "/organizations/:orgId/sms/setup",
      complianceProfiles: "/organizations/:orgId/sms/compliance-profiles",
      capabilities: "/organizations/:orgId/capabilities",
      conversations: "/organizations/:orgId/conversations",
      messages: "/organizations/:orgId/messages",
      developerTestLog: "/developer/test-messages"
    }
  }));

  app.get("/organizations/:orgId/capabilities", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    return { ok: true, ...(await communicationCapabilities(orgId, ctx.branchId)) };
  });

  app.get("/organizations/:orgId/sms/consents", async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings|send_communications" });
    const query = asObject(request.query);
    return { ok: true, consents: (await listSmsConsents(orgId, cleanText(query.status), query.limit)) };
  });

  app.post("/organizations/:orgId/sms/consents", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings|send_communications" });
    const input = smsConsentSchema.parse(request.body ?? {});
    const phoneNumber = normalizePhone(input.phone_number);
    if (!phoneNumber) throw badRequest("invalid_phone_number", "Enter a valid E.164 SMS recipient number.");
    if (input.purposes.includes("marketing")) {
      if (!["web_form", "written", "imported_with_evidence"].includes(input.source)) {
        throw badRequest("marketing_written_consent_required", "Marketing SMS requires documented prior express written consent.");
      }
      const evidence = asObject(input.evidence);
      if (evidence.checkbox !== true && !cleanText(evidence.signed_document_id) && !cleanText(evidence.consent_record_url)) {
        throw badRequest("marketing_consent_evidence_required", "Marketing consent must include an affirmative checkbox, signed document, or durable consent-record reference.");
      }
      if (!cleanText(evidence.disclosure_text) || !Number.isFinite(Date.parse(cleanText(evidence.consent_obtained_at))) || evidence.not_condition_of_purchase !== true) {
        throw badRequest("marketing_consent_disclosure_required", "Marketing consent evidence must include the disclosure text, consent timestamp, and confirmation that consent was not a condition of purchase.");
      }
    }
    // Someone who opted out comes back through the confirmation below (…/sms/resubscribe), never by just saying so here.
    // Where that is off, a STOP is final until they text START; a number this company listed itself can be taken off again.
    const known = input.status === "opted_in" ? await smsStatus(orgId, [phoneNumber]) : null;
    if (known?.can_resubscribe) throw conflict("sms_resubscribe_required", "This person opted out of texts. Confirm that they gave permission first.");
    if (known && ["inbound_stop", "provider_block"].includes(known.source)) {
      throw conflict("sms_start_required", "This person opted out by text. They can get texts again after they text START to your number.");
    }
    const consent = (await upsertSmsConsent({
      organization_id: orgId,
      phone_number: phoneNumber,
      status: input.status,
      consent_id: input.consent_id,
      contact_id: input.contact_id,
      source: input.source,
      evidence: {
        ...asObject(input.evidence),
        purposes: input.purposes,
        disclosure_version: input.disclosure_version,
        recorded_by_user_id: ctx.userId,
        recorded_from_ip: request.ip
      }
    }));
    if (input.status === "opted_out") await stopWaitingTexts(orgId, phoneNumber, "firstmate");
    reply.code(201);
    return { ok: true, consent };
  });

  // Putting back someone who opted out (resubscribe.ts): what has to be confirmed, and the confirmation.
  const resubscribing = (value: unknown[]) => {
    const phoneNumbers = [...new Set(value.map((entry) => normalizePhone(entry)))];
    if (!phoneNumbers.length || phoneNumbers.length > 20 || phoneNumbers.some((entry) => !entry)) throw badRequest("invalid_phone_number", "Enter valid phone numbers.");
    return phoneNumbers;
  };
  app.get("/organizations/:orgId/sms/resubscribe", async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings|send_communications", capability: RESUBSCRIBE_CAPABILITY });
    return { ok: true, confirmation: await resubscribeDocument(orgId, resubscribing(cleanText(asObject(request.query).phone_numbers).split(",").filter((value) => value.trim()))) };
  });
  app.post("/organizations/:orgId/sms/resubscribe", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings|send_communications", capability: RESUBSCRIBE_CAPABILITY });
    const input = smsResubscribeSchema.parse(request.body ?? {}), phoneNumbers = resubscribing(input.phone_numbers);
    await resubscribe({ organization_id: orgId, phone_numbers: phoneNumbers, hash: input.hash, confirmed: input.confirmed, method: input.method, note: input.note,
      by: { user_id: ctx.userId, name: cleanText(ctx.user?.name) || cleanText(ctx.user?.email), email: cleanText(ctx.user?.email), ip: request.ip } });
    return { ok: true, sms_status: await smsStatus(orgId, phoneNumbers) };
  });

  // Whether these numbers can be texted, before there is a conversation: `sms_status` for all of them together (the
  // same shape a conversation carries), and each one's texts and calls.
  app.get("/organizations/:orgId/sms/status", async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "view_comms|send_comms|send_communications|manage_communications|manage_projects|manage_sales|manage_company_settings" });
    const query = asObject(request.query);
    const phoneNumbers = [...new Set(cleanText(query.phone_numbers || query.phone_number).split(",").filter((value) => value.trim()).map((value) => normalizePhone(value)))];
    if (!phoneNumbers.length || phoneNumbers.length > 20 || phoneNumbers.some((value) => !value)) throw badRequest("invalid_phone_number", "Enter valid phone numbers.");
    return { ok: true, sms_status: await smsStatus(orgId, phoneNumbers), numbers: await Promise.all(phoneNumbers.map((phoneNumber) => contactChannelStatus(orgId, phoneNumber))) };
  });

  app.get("/organizations/:orgId/sms/consent-events", async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings|send_communications" });
    const query = asObject(request.query);
    const phoneNumber = cleanText(query.phone_number) ? normalizePhone(query.phone_number) : "";
    if (cleanText(query.phone_number) && !phoneNumber) throw badRequest("invalid_phone_number", "Enter a valid E.164 SMS recipient number.");
    return { ok: true, events: (await listSmsConsentEvents(orgId, phoneNumber, query.limit)) };
  });

  app.get("/organizations/:orgId/sms/usage", async (request) => {
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    const query = asObject(request.query);
    const events = (await listUsageEvents(orgId, query));
    const byCurrency: Record<string, { amount: string; segments: number; events: number }> = {};
    const byDirection: Record<string, Record<string, { amount: string; segments: number; events: number }>> = {};
    for (const event of (await listUsageSummaryRows(orgId, query))) {
      const currency = cleanText(event.currency || "USD") || "USD";
      const current = byCurrency[currency] || { amount: "0", segments: 0, events: 0 };
      byCurrency[currency] = {
        amount: addDecimal(current.amount, cleanText(event.amount || "0")),
        segments: current.segments + Number(event.segments || 0),
        events: current.events + 1
      };
      const direction = cleanText(event.direction || "other") || "other";
      const directionCurrency = byDirection[direction] || {};
      const directionCurrent = directionCurrency[currency] || { amount: "0", segments: 0, events: 0 };
      directionCurrency[currency] = {
        amount: addDecimal(directionCurrent.amount, cleanText(event.amount || "0")),
        segments: directionCurrent.segments + Number(event.segments || 0),
        events: directionCurrent.events + 1
      };
      byDirection[direction] = directionCurrency;
    }
    return { ok: true, summary: { by_currency: byCurrency, by_direction: byDirection }, commitments: (await listBillingCommitments(orgId)), events };
  });

  app.get("/organizations/:orgId/sms/groups", async request => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "view_comms|send_communications|manage_company_settings", capability: "comms.sms" });
    const query = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), cursor: z.string().max(2000).optional(), project_id: z.string().max(180).optional() }).strict().parse(request.query);
    return { ok: true, ...await groupPage(ctx, "conversations", {}, query, query.project_id) };
  });
  app.post("/organizations/:orgId/sms/groups", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "send_communications|send_comms|manage_company_settings", capability: "comms.sms" });
    const query = z.object({ project_id: z.string().max(180).optional() }).strict().parse(request.query);
    const conversation = await createSmsGroup(ctx, request.body, query.project_id);
    reply.code(201);
    return { ok: true, conversation };
  });
  app.get("/organizations/:orgId/sms/groups/:conversationId", async request => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "view_comms|send_communications|manage_company_settings", capability: "comms.sms" });
    return { ok: true, conversation: groupProjection(await readGroup(ctx, param(request.params, "conversationId"))) };
  });
  app.get("/organizations/:orgId/sms/groups/:conversationId/messages", async request => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "view_comms|send_communications|manage_company_settings", capability: "comms.sms" });
    const query = z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), cursor: z.string().max(2000).optional() }).strict().parse(request.query);
    return { ok: true, ...await groupPage(ctx, "messages", { conversation_id: param(request.params, "conversationId") }, query) };
  });
  app.post("/organizations/:orgId/sms/groups/:conversationId/messages", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "send_communications|send_comms|manage_company_settings", capability: "comms.sms" });
    const body = asObject(request.body);
    const key = z.string().trim().min(1).max(500).parse(body.idempotency_key);
    const { idempotency_key: _key, ...input } = body;
    const result = await sendSmsGroup(ctx, sendGroupSchema.parse({ ...input, conversation_id: param(request.params, "conversationId") }), key);
    reply.code(result.created ? 202 : 200);
    return { ok: true, ...result };
  });

  app.post("/organizations/:orgId/sms/groups/:conversationId/private-replies", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "send_communications|send_comms|manage_company_settings", capability: "comms.sms" });
    const { idempotency_key, ...input } = asObject(request.body);
    const key = z.string().trim().min(1).max(500).parse(idempotency_key);
    const result = await replySmsGroupPrivately(ctx, param(request.params, "conversationId"), privateReplySchema.parse(input), key);
    reply.code(result.created ? 202 : 200);
    return { ok: true, ...result };
  });

  app.get("/organizations/:orgId/conversations", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const conversations = [];
    for (const row of await listConversations(orgId, asObject(request.query))) {
      if (smsGroup(row.metadata)) {
        try { await requireGroupAccess(ctx, orgId, row); } catch (error) { if (error instanceof PlatformError && error.statusCode === 403) continue; throw error; }
      }
      conversations.push(row);
    }
    return { ok: true, conversations };
  });

  app.post("/organizations/:orgId/conversations", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const conversation = (await createConversation(orgId, createConversationSchema.parse(request.body ?? {}), ctx));
    reply.code(201);
    return { ok: true, conversation };
  });

  app.get("/organizations/:orgId/conversations/:conversationId", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const conversation = await conversationDetail(orgId, param(request.params, "conversationId"));
    if (smsGroup(asObject(conversation).metadata)) await requireGroupAccess(ctx, orgId, conversation);
    return { ok: true, conversation };
  });

  app.post("/organizations/:orgId/conversations/:conversationId/messages", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const input = sendCommunicationSchema.parse({ ...asObject(request.body), conversation_id: param(request.params, "conversationId") });
    const result = await sendCommunication(orgId, input, ctx);
    reply.code(result.created ? 202 : 200);
    return { ok: true, ...result };
  });

  app.get("/organizations/:orgId/messages", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const messages = [];
    for (const row of await listMessages(orgId, asObject(request.query))) {
      if (smsGroup(row.metadata)) { try { await readGroup(ctx, cleanText(row.conversation_id)); } catch (error) { if (error instanceof PlatformError && error.statusCode === 403) continue; throw error; } }
      messages.push(row);
    }
    return { ok: true, messages };
  });

  app.post("/organizations/:orgId/messages", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const result = await sendCommunication(orgId, sendCommunicationSchema.parse(request.body ?? {}), ctx);
    reply.code(result.created ? 202 : 200);
    return { ok: true, ...result };
  });

  app.get("/organizations/:orgId/messages/:messageId", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, permission: "manage_projects|manage_sales|send_communications|manage_company_settings" });
    const message = await messageDetail(orgId, param(request.params, "messageId"));
    if (smsGroup(message.metadata)) await readGroup(ctx, cleanText(message.conversation_id));
    return { ok: true, message };
  });

  app.get("/developer/test-messages", async (request, reply) => {
    requireDeveloperMessagingSurface();
    const ctx = await requirePlatformAuth(request, { permission: "manage_company_settings" });
    const requestedOrgId = cleanText(asObject(request.query).organization_id || asObject(request.query).organizationId);
    if (requestedOrgId && requestedOrgId !== ctx.orgId) throw forbidden("organization_forbidden", "This session cannot access the requested organization.");
    reply.type("text/html; charset=utf-8");
    return renderCommunicationsDeveloperPage(ctx.orgId);
  });

  app.get("/developer/organizations/:orgId/messages", async (request) => {
    requireDeveloperMessagingSurface();
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    return { ok: true, messages: (await listMessages(orgId, asObject(request.query), true)) };
  });

  app.get("/developer/organizations/:orgId/messages/:messageId", async (request) => {
    requireDeveloperMessagingSurface();
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, permission: "manage_company_settings" });
    return { ok: true, message: (await messageDetail(orgId, param(request.params, "messageId"), true)) };
  });

  app.post("/developer/organizations/:orgId/messages/:messageId/status", async (request) => {
    requireDeveloperMessagingSurface();
    const orgId = param(request.params, "orgId");
    await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    const message = await simulateMessageStatus(orgId, param(request.params, "messageId"), simulateCommunicationStatusSchema.parse(request.body ?? {}));
    return { ok: true, message };
  });

  app.post("/developer/organizations/:orgId/inbound", async (request, reply) => {
    requireDeveloperMessagingSurface();
    const orgId = param(request.params, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    const message = await simulateInboundCommunication(orgId, simulateInboundCommunicationSchema.parse(request.body ?? {}), ctx);
    reply.code(201);
    return { ok: true, message };
  });

  app.get("/telnyx/config", async (request) => {
    await requirePlatformAuth(request, { permission: "manage_company_settings" });
    return {
      ok: true,
      provider: "telnyx",
      configured: Boolean(env.telnyxApiKey),
      live_mode: LIVE_MODE(),
      webhook_url: env.telnyxWebhookUrl,
      webhook_public_key_configured: Boolean(env.telnyxWebhookPublicKey),
      encryption_configured: Boolean(env.messagingEncryptionKey)
    };
  });

  app.get("/telnyx/health", async (request) => {
    await requirePlatformAuth(request, { permission: "manage_company_settings" });
    const client = createTelnyxClient();
    const profiles = await client.listMessagingProfiles(10);
    return {
      ok: true,
      provider: "telnyx",
      connected: true,
      messaging_profile_count: profiles.length,
      webhooks: (await webhookInboxStats("telnyx"))
    };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/evidence", { bodyLimit: 8 * 1024 * 1024 }, async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    if (cleanText(asObject(profile.provider_refs).telnyx_campaign_id)) throw conflict("registration_submitted", "Evidence cannot be changed after campaign submission.");
    const body = z.object({ file_name: z.string().min(1).max(200), data: z.string().max(7 * 1024 * 1024) }).parse(request.body);
    const bytes = Buffer.from(body.data, "base64");
    if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw badRequest("evidence_size", "Choose a file up to 5 MB.");
    const contentType = bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? "image/jpeg" : "";
    if (!contentType) throw badRequest("evidence_type", "Upload a PNG or JPEG screenshot.");
    const token = randomBytes(32).toString("hex");
    const media = await storeMediaUpload(orgId, { ownerType: "sms_registration", ownerId: profile.id, slot: "consent_evidence",
      fileName: body.file_name, contentType, bytes, thumbnails: {enabled:false}, compression: {enabled:false},
      metadata: { source: "sms_consent_evidence", access_hash: createHash("sha256").update(token).digest("hex") } });
    const url = `${env.publicBaseUrl}/v1/messaging/sms/evidence/${encodeURIComponent(orgId)}/${encodeURIComponent(cleanText(media.id))}/${token}`;
    return { ok: true, url, file_name: body.file_name };
  });

  // A scoped bearer link deliberately shares only the evidence explicitly uploaded
  // for carrier review. Normal organization media remains authenticated.
  app.get("/sms/evidence/:orgId/:mediaId/:token", async (request, reply) => {
    const orgId = param(request.params,"orgId"), mediaId = param(request.params,"mediaId"), token = param(request.params,"token");
    if (!/^[a-f0-9]{64}$/.test(token)) throw notFound("evidence_not_found", "Evidence not found.");
    const metadata = asObject(await readMediaMetadata(orgId, mediaId));
    if (asObject(metadata.owner).type !== "sms_registration" || asObject(metadata.metadata).source !== "sms_consent_evidence"
      || asObject(metadata.metadata).access_hash !== createHash("sha256").update(token).digest("hex")) throw notFound("evidence_not_found", "Evidence not found.");
    const file = await readMediaFile(orgId, mediaId);
    reply.header("X-Content-Type-Options","nosniff").header("Content-Security-Policy","sandbox").header("X-Robots-Tag","noindex, nofollow");
    reply.header("Content-Disposition", `inline; filename="sms-consent-evidence.${file.contentType === "application/pdf" ? "pdf" : file.contentType === "image/png" ? "png" : "jpg"}"`);
    return reply.type(file.contentType).send(file.bytes);
  });

  // FM-585: the privacy policy and SMS terms FirstMate hosts for a registration that chose them (policy_pages.ts).
  // Public on purpose (carrier reviewers and customers open them); only such a registration has pages.
  app.get("/sms/policies/:orgId/:profileId/:page", async (request, reply) => {
    const orgId = param(request.params, "orgId"), profileId = param(request.params, "profileId"), page = param(request.params, "page");
    const missing = () => notFound("policy_page_not_found", "Policy page not found.");
    if (page !== "privacy" && page !== "terms") throw missing();
    if (!/^[A-Za-z0-9_-]{1,120}$/.test(orgId) || !/^[A-Za-z0-9_-]{1,120}$/.test(profileId)) throw missing();
    const profile = (await findSmsComplianceProfiles(orgId)).find((candidate) => candidate.id === profileId);
    // FM-584: "contact us" is the company inbox (its domain, else FirstMate Mail), so replies reach Communications.
    const html = profile ? renderHostedSmsPolicyPage(profile, page, { supportEmail: await orgPublicEmailAddress(orgId).catch(() => ""), ...await smsPolicyBranding(orgId) }) : null;
    if (!html) throw missing();
    reply.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
      .header("X-Robots-Tag", "noindex").header("Cache-Control", "no-cache");
    return reply.type("text/html; charset=utf-8").send(html);
  });

  app.get("/sms/10dlc/options", async () => ({
    ok: true,
    brand_entity_types: BRAND_ENTITY_TYPES,
    brand_verticals: BRAND_VERTICALS,
    stock_exchanges: STOCK_EXCHANGES,
    campaign_usecases: CAMPAIGN_USECASES,
    defaults: {
      brand: { country: "US", entityType: "PRIVATE_PROFIT", vertical: "CONSTRUCTION" },
      campaign: {
        usecase: "LOW_VOLUME",
        subscriberOptin: true,
        subscriberOptout: true,
        subscriberHelp: true,
        optinKeywords: "START",
        optoutKeywords: "STOP",
        helpKeywords: "HELP",
        termsAndConditions: true
      }
    }
  }));

  app.get("/organizations/:orgId/sms/setup", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId);
    const organization = await ensureMessagingOrganization(orgId);
    const { phoneRegistration } = await import("../comms/setup.js"), { developmentCallStatus } = await import("../comms/calls/development.js");
    const [profiles, contact, development] = await Promise.all([listSmsComplianceProfiles(organization.id), smsOrganizationContact(orgId, ctx.branchId || "default"), developmentCallStatus(orgId)]);
    return {
      ok: true,
      organization: { ...publicMessagingOrganization(organization), contact },
      // Where the registration stands, in one word (none, draft, submitted, approved, attention), as Communications says it.
      registration: await phoneRegistration(orgId, development),
      profiles: profiles.map((profile) => publicSmsComplianceProfile({
        ...profile,
        validation: profileValidation(profile)
      })),
      telnyx: {
        configured: Boolean(env.telnyxApiKey),
        live_mode: LIVE_MODE(),
        registration_live: smsRegistrationIsLive(orgId),
        webhook_url: env.telnyxWebhookUrl,
        webhook_public_key_configured: Boolean(env.telnyxWebhookPublicKey),
        organization_profiles: true
      }
    };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles", async (request, reply) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const { organization, profile: saved } = await createSmsRegistrationDraft(orgId, body);
    reply.code(201);
    return { ok: true, organization: publicMessagingOrganization(organization), profile: publicSmsComplianceProfile(saved) };
  });

  app.get("/organizations/:orgId/sms/compliance-profiles/:profileId", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    return { ok: true, profile: publicSmsComplianceProfile({ ...profile, validation: profileValidation(profile) }) };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/set-default", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    if (smsRegistrationIsLive(orgId) && cleanText(profile.status).toLowerCase() !== "active") {
      throw conflict("sms_profile_not_active", "Only a fully provisioned SMS compliance profile can become the live default.");
    }
    const organization = await setDefaultSmsComplianceProfile(profile);
    await ensureDefaultSenderIdentities(orgId);
    return { ok: true, organization: publicMessagingOrganization(organization), profile: publicSmsComplianceProfile(profile) };
  });

  app.get("/organizations/:orgId/sms/compliance-profiles/:profileId/available-numbers", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId);
    await profileForRequest(orgId, param(request.params, "profileId"));
    const query = asObject(request.query);
    return searchSmsNumbers(orgId, query.area_code || query.areaCode);
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/select-number", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const { profile: initialProfile } = await profileForRequest(orgId, param(request.params, "profileId"));
    requireCarrierRegistrationProfile(initialProfile);
    const selectedNumber = normalizePhone(body.phone_number || body.phoneNumber);
    if (!selectedNumber) {
      throw badRequest("invalid_phone_number", "Select a valid US/Canada phone number.");
    }
    const existingRefs = asObject(initialProfile.provider_refs);
    const existingNumber = normalizePhone(asObject(initialProfile.campaign).selectedNumber);
    const replacingNumber = smsRegistrationIsLive(orgId) && !!cleanText(existingRefs.telnyx_number_order_id) && existingNumber !== selectedNumber;
    if (smsRegistrationIsLive(orgId) && cleanText(existingRefs.telnyx_number_order_id)) {
      if (existingNumber === selectedNumber) return { ok: true, mock: false, profile: publicSmsComplianceProfile(initialProfile), idempotent_replay: true };
      if (body.replace_number !== true) throw conflict("number_already_ordered", "Confirm that you want to purchase another number. Your previous number remains in your account.");
      if (cleanText(existingRefs.telnyx_campaign_id) || cleanText(initialProfile.phone_number_status) !== "success") {
        throw conflict("number_change_unavailable", "Numbers can be changed after the current order completes and before campaign submission.");
      }
    }
    let profile = initialProfile;
    const campaignForSelection = (inventory: ReturnType<typeof availableNumberView> | null, acceptBodyMetadata: boolean) => {
      const stored = asObject(profile.campaign);
      const storedFeatures = Array.isArray(stored.selectedNumberFeatures) ? stored.selectedNumberFeatures.map(cleanText).filter(Boolean) : [];
      const bodyFeatures = Array.isArray(body.features) ? body.features.map(cleanText).filter(Boolean) : [];
      return {
        ...stored,
        selectedNumber,
        selectedNumberDisplay: inventory?.display_number || cleanText(stored.selectedNumberDisplay) || (acceptBodyMetadata ? cleanText(body.display_number || body.displayNumber) : "") || selectedNumber,
        selectedNumberAreaCode: normalizeAreaCode(inventory ? selectedNumber.slice(2, 5) : stored.selectedNumberAreaCode || (acceptBodyMetadata ? body.area_code || body.areaCode : "") || selectedNumber.slice(2, 5)),
        selectedNumberLocality: inventory?.locality || cleanText(stored.selectedNumberLocality) || (acceptBodyMetadata ? cleanText(body.locality) : ""),
        selectedNumberRegion: inventory?.region || cleanText(stored.selectedNumberRegion) || (acceptBodyMetadata ? cleanText(body.region) : "") || "US",
        selectedNumberFeatures: inventory?.features ?? (storedFeatures.length ? storedFeatures : (acceptBodyMetadata && bodyFeatures.length ? bodyFeatures : ["sms"])),
        selectedNumberMock: !smsRegistrationIsLive(orgId),
        selectedNumberMonthlyCost: inventory?.monthly_cost || cleanText(stored.selectedNumberMonthlyCost) || (acceptBodyMetadata ? cleanText(body.monthly_cost || body.monthlyCost) : ""),
        selectedNumberSetupCost: inventory?.setup_cost || cleanText(stored.selectedNumberSetupCost) || (acceptBodyMetadata ? cleanText(body.setup_cost || body.setupCost) : ""),
        selectedNumberCurrency: inventory?.currency || cleanText(stored.selectedNumberCurrency) || (acceptBodyMetadata ? cleanText(body.currency) : "") || "USD"
      };
    };
    if (!smsRegistrationIsLive(orgId)) {
      const nextCampaign = campaignForSelection(null, true);
      const draft = { ...profile, campaign: nextCampaign };
      const saved = await appendSmsComplianceEvent(profile, {
      type: "mock_number_selected",
      source: "platform_settings",
      mock: true,
      phone_number: selectedNumber,
      display_number: nextCampaign.selectedNumberDisplay
    }, {
      campaign: nextCampaign,
      phone_number_status: "mock_selected",
      provider_refs: {
        mock_phone_number: selectedNumber
      },
      validation: profileValidation(draft)
    });
      return { ok: true, mock: true, profile: publicSmsComplianceProfile(saved) };
    }
    if (!env.telnyxWebhookPublicKey) {
      throw badRequest("webhook_public_key_missing", "Telnyx webhook verification must be configured before purchasing an organization number.");
    }
    const client = createTelnyxClient();
    const provisioned = await ensureOrganizationTelnyxProfile(profile, client);
    profile = provisioned.profile;
    const operation = (await beginProviderOperation({
      organization_id: orgId,
      compliance_profile_id: profile.id,
      operation_type: replacingNumber ? `number_replacement:${cleanText(existingRefs.telnyx_number_order_id)}` : "number_order",
      request_hash: payloadHash({ selectedNumber, messagingProfileId: provisioned.messagingProfileId })
    }));
    if (operation.state === "conflict") {
      throw conflict("provider_operation_conflict", "A different number order already exists for this SMS registration.");
    }
    if (operation.state === "pending") throw conflict("provider_operation_in_progress", "The number order is already in progress.");
    const operationId = cleanText(asObject(operation.operation).id);
    const customerReference = replacingNumber ? `sms-${createHash("sha256").update(`${profile.id}:${selectedNumber}`).digest("hex").slice(0,48)}` : `${profile.external_organization_id}:${profile.id}`.slice(0, 64);
    let response: unknown;
    let knownOrderId = "";
    let nextCampaign = campaignForSelection(null, false);
    if (operation.state === "outcome_unknown") {
      const orders = await client.findNumberOrdersByCustomerReference(customerReference);
      const matches = orders.filter((entry) => Array.isArray(entry.phone_numbers) && entry.phone_numbers.map(asObject).some((item) => normalizePhone(item.phone_number) === selectedNumber));
      if (matches.length !== 1) {
        throw conflict("provider_operation_outcome_unknown", matches.length
          ? "Multiple Telnyx number orders match the ambiguous request and require operator reconciliation."
          : "Telnyx has not exposed the ambiguous number order yet. Retry reconciliation shortly; FirstMate will not risk buying the number twice.");
      }
      knownOrderId = providerId(matches[0], ["id"]);
      response = { data: matches[0] };
    } else if (operation.state === "succeeded") {
      const providerIdValue = cleanText(asObject(operation.operation).provider_id);
      if (!providerIdValue) throw conflict("provider_operation_incomplete", "The existing number order is missing its provider identifier and requires operator reconciliation.");
      knownOrderId = providerIdValue;
      response = await client.getNumberOrder(providerIdValue);
    } else {
      let inventoryResponse: JsonObject;
      try {
        inventoryResponse = asObject(await client.searchAvailablePhoneNumbers(selectedNumber.slice(2, 5), 20));
      } catch (error) {
        (await finishProviderOperation(operationId, { status: "failed", error: telnyxErrorDetails(error) }));
        throw error;
      }
      const confirmedInventory = (Array.isArray(inventoryResponse.data) ? inventoryResponse.data : [])
        .map(availableNumberView)
        .find((number) => number.phone_number === selectedNumber && number.features.includes("sms"));
      if (!confirmedInventory) {
        (await finishProviderOperation(operationId, { status: "failed", error: { code: "phone_number_unavailable", phone_number: selectedNumber } }));
        throw conflict("phone_number_unavailable", "That number is no longer available. Search again and select another number.");
      }
      nextCampaign = campaignForSelection(confirmedInventory, false);
      const ownership = (await claimPhoneNumberOwnership({
        phone_number: selectedNumber,
        organization_id: orgId,
        compliance_profile_id: profile.id,
        messaging_profile_id: provisioned.messagingProfileId,
        status: "pending"
      }));
      if (!ownership.claimed) {
        (await finishProviderOperation(operationId, { status: "failed", error: { code: "phone_number_owned", phone_number: selectedNumber } }));
        throw conflict("phone_number_owned", "This phone number is already assigned to another FirstMate organization.");
      }
      try {
        profile = await appendSmsComplianceEvent(profile, {
          type: "number_order_requested", provider: "telnyx", phone_number: selectedNumber,
          costs: { monthly: nextCampaign.selectedNumberMonthlyCost, setup: nextCampaign.selectedNumberSetupCost, currency: nextCampaign.selectedNumberCurrency }
        }, {
          // Keep the currently owned number authoritative until a replacement
          // order is confirmed. Retries must reconcile the replacement operation.
          campaign: replacingNumber ? profile.campaign : nextCampaign,
          phone_number_status: replacingNumber ? profile.phone_number_status : "ordering",
          validation: profileValidation({ ...profile, campaign: nextCampaign })
        });
      } catch (error) {
        (await finishProviderOperation(operationId, { status: "failed", error: telnyxErrorDetails(error) }));
        (await releasePhoneNumberOwnership(selectedNumber, orgId));
        throw error;
      }
      try {
        response = await client.createNumberOrder(selectedNumber, provisioned.messagingProfileId, customerReference);
      } catch (error) {
        const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
        (await finishProviderOperation(operationId, { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
        if (!unknown) (await releasePhoneNumberOwnership(selectedNumber, orgId));
        throw error;
      }
    }
    const orderId = providerId(response, ["id"]) || knownOrderId;
    if (!orderId) {
      if (operation.state === "created") {
        (await finishProviderOperation(operationId, { status: "outcome_unknown", error: { code: "number_order_id_missing", submission_unknown: true } }));
      }
      throw conflict("provider_operation_outcome_unknown", "Telnyx returned the number order without an identifier; operator reconciliation is required.");
    }
    (await finishProviderOperation(operationId, { status: "succeeded", provider_id: orderId, response: providerData(response) }));
    const orderedOwnership = (await claimPhoneNumberOwnership({
      phone_number: selectedNumber, organization_id: orgId, compliance_profile_id: profile.id,
      messaging_profile_id: provisioned.messagingProfileId, status: "ordered"
    }));
    if (!orderedOwnership.claimed) {
      throw conflict("phone_number_owned", "The purchased number conflicts with another FirstMate ownership record and requires operator reconciliation.");
    }
    const orderData = providerData(response);
    const orderStatus = cleanText(orderData.status || "pending").toLowerCase();
    const saved = await appendSmsComplianceEvent(profile, {
      type: operation.state === "created" ? "number_order_created" : "number_order_reconciled", provider: "telnyx", phone_number: selectedNumber, order_id: orderId,
      costs: { monthly: nextCampaign.selectedNumberMonthlyCost, setup: nextCampaign.selectedNumberSetupCost, currency: nextCampaign.selectedNumberCurrency }
    }, {
      campaign: nextCampaign,
      phone_number_status: orderStatus,
      provider_refs: { telnyx_number_order_id: orderId, telnyx_phone_number: selectedNumber, ...(replacingNumber ? { previous_number_orders: [...(Array.isArray(existingRefs.previous_number_orders) ? existingRefs.previous_number_orders : []), { phone_number: existingNumber, order_id: existingRefs.telnyx_number_order_id }] } : {}) },
      validation: profileValidation({ ...profile, campaign: nextCampaign })
    });
    (await createUsageEvent({
      organization_id: orgId,
      provider: "telnyx",
      provider_message_id: orderId,
      direction: "number_order",
      segments: 0,
      amount: cleanText(nextCampaign.selectedNumberSetupCost || "0") || "0",
      currency: cleanText(nextCampaign.selectedNumberCurrency || "USD"),
      event_key: `telnyx:number_order:${orderId || payloadHash({ orgId, selectedNumber })}`,
      metadata: {
        phone_number: selectedNumber,
        monthly_cost: nextCampaign.selectedNumberMonthlyCost,
        setup_cost: nextCampaign.selectedNumberSetupCost,
        compliance_profile_id: profile.id
      }
    }));
    if (cleanText(nextCampaign.selectedNumberMonthlyCost)) {
      (await upsertBillingCommitment({
        organization_id: orgId,
        provider: "telnyx",
        resource_type: "phone_number",
        resource_id: selectedNumber,
        amount: nextCampaign.selectedNumberMonthlyCost,
        currency: nextCampaign.selectedNumberCurrency,
        billing_interval: "month",
        status: "pending",
        metadata: { number_order_id: orderId, compliance_profile_id: profile.id, provider_price_source: "availability_inventory" }
      }));
    }
    return { ok: true, mock: false, ordered: true, profile: publicSmsComplianceProfile(saved) };
  });

  // A 10DLC campaign may cover several numbers. Keep the original selected
  // (primary) number authoritative; additional purchases have their own durable
  // order and assignment state so a retry cannot replace or rebuy it. Extra
  // numbers can be added once the primary is reserved, before or after carrier
  // approval (FM-596): refresh-status assigns each one to the campaign once the
  // campaign is provisioned, and only assigned numbers become senders.
  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/add-number", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    requireCarrierRegistrationProfile(profile);
    const phoneNumber = normalizePhone(body.phone_number || body.phoneNumber);
    if (!phoneNumber) throw badRequest("invalid_phone_number", "Select a valid US/Canada phone number.");
    if (cleanText(asObject(profile.brand).entityType) === "SOLE_PROPRIETOR") {
      throw conflict("sole_proprietor_number_limit", "Sole proprietor registrations allow one phone number.");
    }
    const live = smsRegistrationIsLive(orgId);
    const refs = asObject(profile.provider_refs);
    const messagingProfileId = cleanText(refs.telnyx_messaging_profile_id);
    const primaryNumber = normalizePhone(asObject(profile.campaign).selectedNumber);
    const statuses = [profile.status, profile.campaign_status, profile.phone_number_status].map((value) => cleanText(value).toLowerCase()).join(" ");
    if (/deactivat|suspend|released/.test(statuses)) {
      throw conflict("number_add_unavailable", "Numbers cannot be added while this SMS service is suspended or deactivated.");
    }
    if (!primaryNumber || (live ? !cleanText(refs.telnyx_number_order_id) || !messagingProfileId : !cleanText(refs.mock_phone_number))) {
      throw conflict("primary_number_required", "Reserve your primary number before adding more.");
    }
    const extra = Array.isArray(refs.additional_numbers) ? refs.additional_numbers.map(asObject) : [];
    if (phoneNumber === primaryNumber || extra.some((item) => normalizePhone(item.phone_number) === phoneNumber)) {
      return { ok: true, idempotent_replay: true, profile: publicSmsComplianceProfile(profile) };
    }
    const ended = (item: JsonObject) => ["failed", "failure", "cancelled", "deleted", "released"].includes(cleanText(item.status).toLowerCase());
    if (extra.filter((item) => !ended(item)).length >= 48) throw conflict("campaign_number_limit", "This campaign already has the maximum of 49 numbers.");
    // One order at a time: the previous extra number's order must have finished
    // (assignment to the campaign may still be waiting for approval).
    if (extra.some((item) => !ended(item) && !["success", "active", "mock_selected"].includes(cleanText(item.status).toLowerCase()))) {
      throw conflict("number_order_in_progress", "Wait for the previous number to finish activating before adding another.");
    }
    if (!live) {
      const saved = await appendSmsComplianceEvent(profile, {
        type: "mock_additional_number_selected", source: "platform_settings", mock: true, phone_number: phoneNumber
      }, {
        provider_refs: { additional_numbers: [...extra, {
          phone_number: phoneNumber, status: "mock_selected", assignment_status: "pending", mock: true,
          locality: cleanText(body.locality), region: cleanText(body.region) || "US",
          monthly_cost: cleanText(body.monthly_cost || body.monthlyCost), setup_cost: cleanText(body.setup_cost || body.setupCost),
          currency: cleanText(body.currency) || "USD"
        }] }
      });
      return { ok: true, mock: true, profile: publicSmsComplianceProfile(saved) };
    }
    if (!env.telnyxWebhookPublicKey) throw badRequest("webhook_public_key_missing", "Telnyx webhook verification must be configured before purchasing an organization number.");
    const client = createTelnyxClient();
    const operationType = `additional_number_order:${phoneNumber}`;
    const operation = await beginProviderOperation({
      organization_id: orgId, compliance_profile_id: profile.id, operation_type: operationType,
      request_hash: payloadHash({ phoneNumber, messagingProfileId })
    });
    if (operation.state === "conflict" || operation.state === "pending") throw conflict("provider_operation_in_progress", "This number order is already in progress.");
    const operationId = cleanText(asObject(operation.operation).id);
    const customerReference = `sms-extra-${createHash("sha256").update(`${profile.id}:${phoneNumber}`).digest("hex").slice(0, 48)}`;
    let orderResponse: unknown;
    let verifiedInventory: ReturnType<typeof availableNumberView> | null = null;
    if (operation.state === "outcome_unknown") {
      const orders = await client.findNumberOrdersByCustomerReference(customerReference);
      const matches = orders.filter((entry) => Array.isArray(entry.phone_numbers) && entry.phone_numbers.map(asObject).some((item) => normalizePhone(item.phone_number) === phoneNumber));
      if (matches.length !== 1) throw conflict("provider_operation_outcome_unknown", "The number order cannot yet be verified with Telnyx. Retry shortly; FirstMate will not risk buying it twice.");
      orderResponse = { data: matches[0] };
    } else if (operation.state === "succeeded") {
      const orderId = cleanText(asObject(operation.operation).provider_id);
      if (!orderId) throw conflict("provider_operation_incomplete", "The number order needs reconciliation.");
      orderResponse = await client.getNumberOrder(orderId);
    } else {
      const inventoryResponse = asObject(await client.searchAvailablePhoneNumbers(phoneNumber.slice(2, 5), 20));
      const inventory = (Array.isArray(inventoryResponse.data) ? inventoryResponse.data : []).map(availableNumberView)
        .find((item) => item.phone_number === phoneNumber && item.features.includes("sms"));
      if (!inventory) {
        await finishProviderOperation(operationId, { status: "failed", error: { code: "phone_number_unavailable", phone_number: phoneNumber } });
        throw conflict("phone_number_unavailable", "That number is no longer available. Search again and choose another.");
      }
      verifiedInventory = inventory;
      await updateProviderOperationContext(operationId, { inventory });
      const ownership = await claimPhoneNumberOwnership({ phone_number: phoneNumber, organization_id: orgId,
        compliance_profile_id: profile.id, messaging_profile_id: messagingProfileId, status: "pending" });
      if (!ownership.claimed) {
        await finishProviderOperation(operationId, { status: "failed", error: { code: "phone_number_owned", phone_number: phoneNumber } });
        throw conflict("phone_number_owned", "This number belongs to another organization.");
      }
      try {
        orderResponse = await client.createNumberOrder(phoneNumber, messagingProfileId, customerReference);
      } catch (error) {
        const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
        await finishProviderOperation(operationId, { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) });
        if (!unknown) await releasePhoneNumberOwnership(phoneNumber, orgId);
        throw error;
      }
    }
    const orderId = providerId(orderResponse, ["id"]);
    if (!orderId) {
      await finishProviderOperation(operationId, { status: "outcome_unknown", error: { code: "number_order_id_missing", submission_unknown: true } });
      throw conflict("provider_operation_outcome_unknown", "Telnyx has not confirmed the number order. Retry shortly.");
    }
    const orderData = providerData(orderResponse);
    const currentRefs = asObject((await profileForRequest(orgId, profile.id)).profile.provider_refs);
    const currentExtras = Array.isArray(currentRefs.additional_numbers) ? currentRefs.additional_numbers.map(asObject) : [];
    const existingEntry = currentExtras.find((item) => normalizePhone(item.phone_number) === phoneNumber);
    const recordedInventory = asObject(providerOperationResponse(operation.operation).inventory);
    const monthlyCost = verifiedInventory?.monthly_cost || cleanText(recordedInventory.monthly_cost || existingEntry?.monthly_cost);
    const setupCost = verifiedInventory?.setup_cost || cleanText(recordedInventory.setup_cost || existingEntry?.setup_cost);
    const currency = verifiedInventory?.currency || cleanText(recordedInventory.currency || existingEntry?.currency || "USD");
    const nextExtras = [...currentExtras.filter((item) => normalizePhone(item.phone_number) !== phoneNumber), {
      phone_number: phoneNumber, order_id: orderId, status: cleanText(orderData.status || "pending").toLowerCase(),
      assignment_status: "pending", locality: verifiedInventory?.locality || cleanText(recordedInventory.locality || existingEntry?.locality), region: verifiedInventory?.region || cleanText(recordedInventory.region || existingEntry?.region),
      monthly_cost: monthlyCost, setup_cost: setupCost, currency
    }];
    const saved = await commitSmsComplianceProviderSuccess(profile, {
      operation_id: operationId, provider_id: orderId, operation_response: orderData,
      event: { type: "additional_number_ordered", provider: "telnyx", phone_number: phoneNumber, order_id: orderId },
      patch: { provider_refs: { additional_numbers: nextExtras } }
    });
    await claimPhoneNumberOwnership({ phone_number: phoneNumber, organization_id: orgId,
      compliance_profile_id: profile.id, messaging_profile_id: messagingProfileId, status: "ordered" });
    await createUsageEvent({ organization_id: orgId, provider: "telnyx", provider_message_id: orderId,
      direction: "number_order", segments: 0, amount: setupCost || "0", currency,
      event_key: `telnyx:number_order:${orderId}`, metadata: { phone_number: phoneNumber, compliance_profile_id: profile.id } });
    if (monthlyCost) await upsertBillingCommitment({ organization_id: orgId, provider: "telnyx",
      resource_type: "phone_number", resource_id: phoneNumber, amount: monthlyCost, currency,
      billing_interval: "month", status: "pending", metadata: { number_order_id: orderId, compliance_profile_id: profile.id, provider_price_source: "availability_inventory" } });
    return { ok: true, ordered: true, profile: publicSmsComplianceProfile(saved) };
  });

  app.patch("/organizations/:orgId/sms/compliance-profiles/:profileId", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const updated = await updateSmsRegistrationDraft(orgId, profile, body);
    return { ok: true, profile: publicSmsComplianceProfile(updated) };
  });

  // The one checkbox on Review: agreeing to everything the registration sends, exactly as it was shown (its hash).
  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/agreement", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId, true);
    const body = z.object({ hash: z.string().trim().min(1).max(128), agreed: z.literal(true) }).strict().parse(request.body ?? {});
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const mutation = await mutateSmsComplianceProfileAtomically(profile, (current) => {
      const document = smsAgreementDocument(current);
      if (document.hash !== body.hash) throw conflict("sms_agreement_changed", "The registration changed since this page showed it. Read it again and agree.", { agreement_hash: document.hash });
      if (storedSmsAgreement(current)?.hash === document.hash) return { result: null };
      const agreement = { ...document, user_id: ctx.userId, ip: request.ip, agreed_at: new Date().toISOString() };
      return { event: { type: "sms_agreement_accepted", ...agreement }, patch: { sms_agreement: agreement }, result: null };
    });
    return { ok: true, profile: publicSmsComplianceProfile(mutation.profile) };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/submit-brand", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const payload = brandPayload(profile);
    requireCarrierRegistrationProfile(profile);
    const isMock = smsComplianceProfileIsMock(profile);
    const validation = validateBrandDraft(payload);
    if (!validation.ok) {
      throw badRequest("brand_profile_incomplete", "The 10DLC brand profile is missing required fields.", { missing: validation.missing });
    }
    if (body.submit !== true || body.dry_run === true) {
      const saved = await updateSmsComplianceProfile(profile, { validation: profileValidation(profile) });
      return { ok: true, dry_run: true, payload, profile: publicSmsComplianceProfile(saved) };
    }
    // Nothing goes to the carriers that the business has not read and agreed to (registration_agreement.ts).
    const agreement = requireSmsAgreement(profile);
    const submissionContext = brandSubmissionContext(profile, payload);
    const { existingBrandId, operationType } = submissionContext;
    const correctingExistingBrand = submissionContext.correcting;
    if (existingBrandId && operationType === "brand_submission" && !cleanText(asObject(profile.provider_refs).telnyx_brand_submission_operation_type)) {
      throw conflict("brand_already_registered", "This profile already references a Telnyx brand. Refresh its status before attempting another registration.");
    }
    const client = createTelnyxClient();
    const operation = (await beginProviderOperation({
      organization_id: orgId,
      compliance_profile_id: profile.id,
      operation_type: operationType,
      request_hash: payloadHash(payload),
      exclusive_operation_prefixes: ["brand_submission", "brand_update"],
      profile_updated_at: profile.updated_at
    }));
    if (operation.state === "profile_changed") throw conflict("profile_changed", "Business registration data changed before submission. Review the latest draft and retry.");
    if (operation.state === "conflict") throw conflict("provider_operation_conflict", "A different brand submission already exists for this SMS registration.");
    if (operation.state === "pending") throw conflict("provider_operation_in_progress", "The brand submission is already in progress.");
    let reconciledBrandResponse: unknown = null;
    if (operation.state === "outcome_unknown" && !correctingExistingBrand) {
      reconciledBrandResponse = await reconcileAmbiguousBrand(client, payload, asObject(operation.operation));
      if (!reconciledBrandResponse) {
        throw conflict("provider_operation_outcome_unknown", "The prior brand request has an ambiguous outcome and could not be matched safely. FirstMate will not create a second chargeable brand automatically.");
      }
    }
    if (operation.state === "succeeded") {
      const providerIdValue = cleanText(asObject(operation.operation).provider_id || existingBrandId);
      const storedResponse = providerOperationResponse(operation.operation);
      const storedStatus = cleanText(storedResponse.status || "pending").toLowerCase();
      let replayProfile = profile;
      if (providerIdValue && cleanText(asObject(profile.provider_refs).telnyx_brand_id) !== providerIdValue) {
        replayProfile = (await commitSmsComplianceProviderSuccess(profile, {
          operation_id: cleanText(asObject(operation.operation).id),
          provider_id: providerIdValue,
          operation_response: storedResponse,
          event: { type: correctingExistingBrand ? "brand_update_reconciled" : "brand_submission_reconciled", provider: "telnyx" },
          patch: {
            provider_refs: {
              telnyx_brand_id: providerIdValue,
              telnyx_brand_submission_operation_type: operationType,
              telnyx_brand_submission_revision: submissionContext.revision
            },
            brand_status: storedStatus,
            status: brandReadyForCampaignStatus(storedStatus) ? "brand_submitted" : "brand_pending"
          },
          side_effect: async () => {
            if (!correctingExistingBrand) (await recordBrandRegistrationFee(orgId, providerIdValue, profile.id, cleanText(asObject(profile.brand).entityType)));
          }
        }));
      } else if (!correctingExistingBrand) {
        (await recordBrandRegistrationFee(orgId, providerIdValue, profile.id, cleanText(asObject(profile.brand).entityType)));
      }
      return { ok: true, submitted: true, idempotent_replay: true, mock: isMock, profile: publicSmsComplianceProfile(replayProfile) };
    }
    let brandProviderAccepted = false;
    try {
      const response = reconciledBrandResponse || (correctingExistingBrand
        ? await client.update10DlcBrand(existingBrandId, payload)
        : await client.create10DlcBrand(payload));
      const responseData = providerData(response);
      const telnyxBrandId = providerId(response, ["brandId", "id", "referenceId"]) || existingBrandId;
      if (!telnyxBrandId) throw new TelnyxError("Telnyx accepted the brand request without returning a brand ID.", 502, { submission_unknown: true });
      const brandStatus = providerStatus(response, ["identityStatus", "status", "brandStatus"], "pending");
      brandProviderAccepted = true;
      const operationResponse = { brand_id: telnyxBrandId, status: brandStatus, provider_response: responseData };
      const saved = (await commitSmsComplianceProviderSuccess(profile, {
        operation_id: cleanText(operation.operation.id),
        provider_id: telnyxBrandId,
        operation_response: operationResponse,
        event: {
          type: correctingExistingBrand ? "brand_updated" : reconciledBrandResponse ? "brand_submission_reconciled" : "brand_submitted",
          provider: "telnyx",
          mock: isMock,
          attestation: { user_id: ctx.userId, ip: request.ip, disclosure_version: cleanText(asObject(profile.campaign).standardizationVersion || "firstmate-crm-10dlc-v2"), agreement_hash: agreement.hash, agreement_version: agreement.version, agreed_by: agreement.user_id, agreed_at: agreement.agreed_at },
          request: payload,
          response: responseData
        },
        patch: {
          status: brandReadyForCampaignStatus(brandStatus) ? "brand_submitted" : "brand_pending",
          brand_status: brandStatus,
          provider_refs: {
            telnyx_brand_id: telnyxBrandId,
            tcr_brand_id: providerId(response, ["tcrBrandId"]) || cleanText(asObject(profile.provider_refs).tcr_brand_id),
            telnyx_brand_submission_operation_type: operationType,
            telnyx_brand_submission_revision: submissionContext.revision
          },
          validation: profileValidation(profile)
        },
        side_effect: async () => {
          if (!correctingExistingBrand) (await recordBrandRegistrationFee(orgId, telnyxBrandId, profile.id, cleanText(asObject(profile.brand).entityType)));
        }
      }));
      // GP-149: the company keeps its own phone and address; it takes the registration's only where it has none.
      const organizationContact = await fillOrganizationContactFromSmsBrand(orgId, ctx.branchId || "default", profile.brand).catch((error) => {
        request.log.warn({ err: error, orgId }, "sms registration could not fill the organization contact");
        return {};
      });
      return { ok: true, submitted: true, mock: isMock, provider_response: isMock ? response : { brandId: telnyxBrandId, status: brandStatus }, profile: publicSmsComplianceProfile(saved), organization_contact: organizationContact };
    } catch (error) {
      if (brandProviderAccepted) throw error;
      const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
      (await finishProviderOperation(cleanText(operation.operation.id), { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
      await appendSmsComplianceEvent(profile, {
        type: "brand_submit_failed",
        provider: "telnyx",
        mock: isMock,
        request: payload,
        error: error instanceof TelnyxError ? { message: error.message, statusCode: error.statusCode, details: error.details } : { message: error instanceof Error ? error.message : String(error) }
      }, {
        status: "brand_submit_failed",
        brand_status: "failed",
        validation: profileValidation(profile)
      });
      throw error;
    }
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/sole-proprietor/otp/request", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    if (cleanText(asObject(profile.brand).entityType).toUpperCase() !== "SOLE_PROPRIETOR") {
      throw badRequest("otp_not_applicable", "SMS OTP verification is only used for sole proprietor brands.");
    }
    const brandId = cleanText(asObject(profile.provider_refs).telnyx_brand_id);
    if (!brandId) throw badRequest("missing_brand_id", "Submit the sole proprietor brand before requesting its OTP.");
    // A simulated registration (a test company) has no carrier behind it: no code is texted, and any code passes below.
    const referenceId = smsComplianceProfileIsMock(profile) ? "simulated" : providerId(await createTelnyxClient().trigger10DlcBrandSmsOtp(brandId), ["referenceId"]);
    const saved = await appendSmsComplianceEvent(profile, {
      type: "sole_proprietor_otp_requested", provider: "telnyx", reference_id: referenceId
    }, {
      brand_status: "otp_pending",
      provider_refs: { telnyx_brand_otp_reference_id: referenceId }
    });
    return { ok: true, reference_id: referenceId, profile: publicSmsComplianceProfile(saved) };
  });

  app.get("/organizations/:orgId/sms/compliance-profiles/:profileId/sole-proprietor/otp/status", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const referenceId = cleanText(asObject(profile.provider_refs).telnyx_brand_otp_reference_id);
    if (!referenceId) throw notFound("otp_not_requested", "No sole proprietor OTP has been requested for this registration.");
    const response = await createTelnyxClient().get10DlcBrandSmsOtp(referenceId);
    const data = providerData(response);
    const deliveryStatus = cleanText(data.deliveryStatus || data.status || "pending").toLowerCase();
    const saved = await appendSmsComplianceEvent(profile, {
      type: "sole_proprietor_otp_status_refreshed", provider: "telnyx", delivery_status: deliveryStatus
    }, { brand_status: deliveryStatus === "verified" ? "verified" : `otp_${deliveryStatus}` });
    return { ok: true, otp: data, profile: publicSmsComplianceProfile(saved) };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/sole-proprietor/otp/verify", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    const body = asObject(request.body);
    const otpPin = cleanText(body.otp_pin || body.otpPin);
    if (!/^\d{4,10}$/.test(otpPin)) throw badRequest("invalid_otp_pin", "Enter the code from the text.");
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const brandId = cleanText(asObject(profile.provider_refs).telnyx_brand_id);
    if (!brandId) throw badRequest("missing_brand_id", "Submit the sole proprietor brand before verifying its OTP.");
    let brandStatus = "verified";
    if (!smsComplianceProfileIsMock(profile)) {
      try { await createTelnyxClient().verify10DlcBrandSmsOtp(brandId, otpPin); }
      catch (error) {
        if (error instanceof TelnyxError && [400, 404, 422].includes(Number(error.statusCode))) throw badRequest("otp_not_accepted", "That code didn’t work. Check the text and try again, or send a new code.");
        throw error;
      }
      brandStatus = providerStatus(await createTelnyxClient().get10DlcBrand(brandId), ["identityStatus", "status"], "verified");
      (await recordBrandRegistrationFee(orgId, brandId, profile.id, "SOLE_PROPRIETOR", true));
    }
    const saved = await appendSmsComplianceEvent(profile, {
      type: "sole_proprietor_otp_verified", provider: "telnyx"
    }, { brand_status: brandStatus === "verified" ? "verified" : brandStatus });
    return { ok: true, profile: publicSmsComplianceProfile(saved) };
  });

  /**
   * The agreement this campaign goes out under. One already with the carriers is only being read again. A business that
   * confirmed its registration before agreements were kept, and is waiting for the campaign to follow by itself, is not
   * stopped halfway; submitting anything new or again asks for one.
   */
  const campaignAgreement = (profile: SmsComplianceProfile, automatic: boolean) => {
    const campaign = asObject(profile.campaign);
    if (cleanText(asObject(profile.provider_refs).telnyx_campaign_id) && !/failed|rejected|expired/.test(cleanText(profile.campaign_status).toLowerCase())) return storedSmsAgreement(profile);
    if (automatic && !storedSmsAgreement(profile) && campaign.messageFlowConfirmed === true && profile.events.some((event) => asObject(event).type === "brand_submitted" && asObject(event).attestation)) return null;
    return requireSmsAgreement(profile);
  };

  const submitCampaignHandler = async (request: FastifyRequest, bodyOverride?: JsonObject, automatic = false) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(bodyOverride ?? request.body ?? {});
    let { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    const currentCampaignStatus = cleanText(profile.campaign_status).toLowerCase();
    if (body.submit === true && body.dry_run !== true && /suspended/.test(currentCampaignStatus)) {
      throw conflict("campaign_suspended", "A suspended campaign cannot be resubmitted or replaced automatically. Refresh its status and follow the carrier remediation instructions.", { campaign_status: currentCampaignStatus });
    }
    if (body.submit === true && body.dry_run !== true && cleanText(asObject(profile.provider_refs).telnyx_campaign_id)
      && /failed|rejected|expired/.test(currentCampaignStatus) && body.replace_rejected_campaign !== true) {
      if (["telnyx_failed", "mno_rejected"].includes(currentCampaignStatus)) {
        throw conflict("campaign_appeal_available", "This native campaign is eligible for manual appeal. Appeal it first, or explicitly authorize a new chargeable replacement campaign.", {
          campaign_status: currentCampaignStatus,
          appeal_endpoint: `/organizations/${orgId}/sms/compliance-profiles/${profile.id}/appeal-campaign`
        });
      }
      throw conflict("campaign_replacement_confirmation_required", "This carrier state requires a new chargeable campaign. Explicitly confirm the paid replacement before submitting it.", { campaign_status: currentCampaignStatus });
    }
    let submissionContext = campaignSubmissionContext(profile);
    let payload = submissionContext.payload;
    requireCarrierRegistrationProfile(profile);
    const validation = validateCampaignDraft(asObject(profile.campaign), !smsComplianceProfileIsMock(profile));
    const isMock = smsComplianceProfileIsMock(profile);
    if (!cleanText(payload.brandId)) {
      throw badRequest("missing_brand_id", "Submit the 10DLC brand before submitting a campaign.");
    }
    if (!validation.ok) {
      throw badRequest("campaign_profile_incomplete", "The 10DLC campaign profile is missing required fields.", { missing: validation.missing });
    }
    if (body.submit !== true || body.dry_run === true) {
      const saved = await updateSmsComplianceProfile(profile, { validation: profileValidation(profile) });
      return { ok: true, dry_run: true, payload, profile: publicSmsComplianceProfile(saved) };
    }
    if (!isMock && !brandReadyForCampaignStatus(profile.brand_status)) {
      const saved = await updateSmsComplianceProfile(profile, {
        status: "brand_pending",
        campaign_status: "waiting_on_brand",
        validation: profileValidation(profile)
      });
      throw badRequest("brand_registration_pending", "The 10DLC brand registration is still pending. Refresh status before submitting the campaign.", {
        brand_status: profile.brand_status || "pending",
        profile: publicSmsComplianceProfile(saved)
      });
    }
    campaignAgreement(profile, automatic);
    if (!isMock) {
      const contentValidation = validateCampaignContent(profile);
      if (!contentValidation.ok) throw badRequest("campaign_content_noncompliant", "The campaign content does not meet FirstMate SMS compliance requirements.", { issues: contentValidation.issues });
    }
    if (!isMock) {
      await verifyCampaignPolicyUrls(profile);
    }
    const client = createTelnyxClient();
    if (!isMock) {
      const messagingProfileId = cleanText(asObject(profile.provider_refs).telnyx_messaging_profile_id);
      const existingCampaignOperation = (await findProviderOperation(orgId, profile.id, submissionContext.operationType));
      try {
        profile = await ensureOrganizationTelnyxAutoresponses(profile, messagingProfileId, client);
      } catch (error) {
        // A campaign that Telnyx already accepted must never be reported as a
        // failed submission merely because its runtime HELP/STOP/START repair
        // still needs attention. Sending remains fail-closed via profile state.
        if (cleanText(existingCampaignOperation?.status) === "succeeded") {
          const providerIdValue = cleanText(existingCampaignOperation?.provider_id);
          let latest = (await profileForRequest(orgId, profile.id)).profile;
          if (providerIdValue && cleanText(asObject(latest.provider_refs).telnyx_campaign_id) !== providerIdValue) {
            latest = await appendSmsComplianceEvent(latest, {
              type: "campaign_submission_reconciled_setup_pending",
              provider: "telnyx",
              setup_error: error instanceof PlatformError ? error.code : "autoresponse_sync_failed"
            }, {
              ...campaignSubmissionProfilePatch(latest, submissionContext, providerIdValue),
              status: "provider_update_pending"
            });
          }
          return {
            ok: true,
            submitted: true,
            idempotent_replay: true,
            setup_pending: true,
            setup_error: {
              code: error instanceof PlatformError ? error.code : "autoresponse_sync_failed",
              message: error instanceof Error ? error.message : "Telnyx keyword-response setup still needs reconciliation."
            },
            profile: publicSmsComplianceProfile(latest)
          };
        }
        throw error;
      }
      const currentValidation = validateCampaignDraft(asObject(profile.campaign), !smsComplianceProfileIsMock(profile));
      if (!currentValidation.ok) {
        throw conflict("profile_changed", "Campaign data changed during compliance preflight. Review the latest draft and retry.", { missing: currentValidation.missing });
      }
      const currentContentValidation = validateCampaignContent(profile);
      if (!currentContentValidation.ok) {
        throw badRequest("campaign_content_noncompliant", "The current campaign content does not meet FirstMate SMS compliance requirements.", { issues: currentContentValidation.issues });
      }
      const currentCampaign = asObject(profile.campaign);
      if (!brandReadyForCampaignStatus(profile.brand_status)) {
        throw conflict("profile_changed", "The brand is no longer ready for campaign submission. Refresh its provider status before retrying.");
      }
      await verifyCampaignPolicyUrls(profile);
    }
    // Read again: the words may have changed while the pages and replies were checked.
    const agreement = campaignAgreement(profile, automatic);
    submissionContext = campaignSubmissionContext(profile);
    payload = submissionContext.payload;
    let campaignOperation: Awaited<ReturnType<typeof beginProviderOperation>> | null = (await beginProviderOperation({
      organization_id: orgId,
      compliance_profile_id: profile.id,
      operation_type: submissionContext.operationType,
      request_hash: payloadHash(payload),
      exclusive_operation_prefixes: ["campaign_submission", "campaign_replacement", "campaign_appeal"],
      profile_updated_at: profile.updated_at
    }));
    if (campaignOperation.state === "profile_changed") throw conflict("profile_changed", "Campaign data changed before submission. Review the latest draft and retry.");
    if (campaignOperation.state === "conflict") throw conflict("provider_operation_conflict", "A different campaign submission already exists for this SMS registration.");
    if (campaignOperation.state === "pending") throw conflict("provider_operation_in_progress", "The campaign submission is already in progress.");
    let campaignProviderAccepted = false;
    try {
      const operationId = cleanText(asObject(campaignOperation.operation).id);
      const storedOperationResponse = providerOperationResponse(campaignOperation.operation);
      if (campaignOperation.state === "succeeded") {
        const providerIdValue = cleanText(asObject(campaignOperation.operation).provider_id);
        const acceptedQualification = asObject(storedOperationResponse.qualification);
        const acceptedUsecaseCost = asObject(storedOperationResponse.usecase_cost);
        if (!isMock && !/^\d+(?:\.\d+)?$/.test(cleanText(acceptedQualification.quarterlyFee || acceptedUsecaseCost.upFrontCost))) {
          throw conflict("campaign_fee_reconciliation_required", "The accepted campaign's immutable Telnyx price quote is missing. FirstMate will not infer a charge from today's price.");
        }
        let replayProfile = profile;
        if (providerIdValue && cleanText(asObject(profile.provider_refs).telnyx_campaign_id) !== providerIdValue) {
          const acceptedProviderResponse = asObject(storedOperationResponse.provider_response);
          replayProfile = (await commitSmsComplianceProviderSuccess(profile, {
            operation_id: operationId,
            provider_id: providerIdValue,
            operation_response: storedOperationResponse,
            event: {
              type: submissionContext.replacement ? "campaign_replacement_reconciled" : "campaign_submission_reconciled",
              provider: "telnyx",
              previous_campaign_id: submissionContext.previousCampaignId
            },
            patch: campaignSubmissionProfilePatch(profile, submissionContext, providerIdValue, providerId(acceptedProviderResponse, ["tcrCampaignId"])),
            side_effect: async () => (await recordCampaignRegistrationFee(orgId, providerIdValue, profile.id, acceptedQualification, acceptedUsecaseCost))
          }));
        } else {
          (await recordCampaignRegistrationFee(orgId, providerIdValue, profile.id, acceptedQualification, acceptedUsecaseCost));
        }
        return { ok: true, submitted: true, idempotent_replay: true, mock: isMock, profile: publicSmsComplianceProfile(replayProfile) };
      }

      let qualification: unknown = storedOperationResponse.qualification || null;
      let usecaseCost: unknown = storedOperationResponse.usecase_cost || null;
      let qualificationError: JsonObject | null = null;
      const storedUpfrontCost = cleanText(providerData(qualification).quarterlyFee || providerData(usecaseCost).upFrontCost);
      if (!storedUpfrontCost) {
        try {
          qualification = await client.qualify10DlcBrandByUsecase(cleanText(payload.brandId), cleanText(payload.usecase));
        } catch (error) {
          if (!isMock) throw error;
          qualificationError = telnyxErrorDetails(error);
        }
      }
      if (!isMock) {
        const qualificationData = providerData(qualification);
        if (!/^\d+(?:\.\d+)?$/.test(cleanText(qualificationData.quarterlyFee))) {
          usecaseCost = await client.get10DlcCampaignUsecaseCost(cleanText(payload.usecase));
        }
        const costData = providerData(usecaseCost);
        if (!/^\d+(?:\.\d+)?$/.test(cleanText(qualificationData.quarterlyFee || costData.upFrontCost))) {
          throw new Error("Telnyx did not provide the campaign's upfront cost, so FirstMate stopped before submitting a chargeable campaign.");
        }
      }
      const operationContext: JsonObject = {
        qualification: providerData(qualification),
        usecase_cost: providerData(usecaseCost),
        qualification_error: qualificationError
      };
      (await updateProviderOperationContext(operationId, operationContext));
      let reconciledCampaignResponse: unknown = null;
      if (campaignOperation.state === "outcome_unknown") {
        const records = await client.list10DlcCampaigns(cleanText(payload.brandId));
        const matches = records.filter((entry) => cleanText(entry.referenceId) === cleanText(payload.referenceId));
        const matchedCampaignId = matches.length === 1 ? providerId(matches[0], ["campaignId", "id"]) : "";
        if (matchedCampaignId) reconciledCampaignResponse = await client.get10DlcCampaign(matchedCampaignId);
        if (!reconciledCampaignResponse) {
          throw conflict("provider_operation_outcome_unknown", "The prior campaign request has an ambiguous outcome and could not be matched safely. FirstMate will not submit a second chargeable campaign automatically.");
        }
      }
      const response = reconciledCampaignResponse || await client.submit10DlcCampaign(payload);
      const telnyxCampaignId = providerId(response, ["campaignId", "id"]);
      if (!telnyxCampaignId) throw new TelnyxError("Telnyx accepted the campaign request without returning a campaign ID.", 502, { submission_unknown: true });
      campaignProviderAccepted = true;
      const operationResponse: JsonObject = {
        ...operationContext,
        campaign_id: telnyxCampaignId,
        status: providerStatus(response, ["campaignStatus", "status"], "submitted"),
        provider_response: providerData(response)
      };
      const saved = (await commitSmsComplianceProviderSuccess(profile, {
        operation_id: operationId,
        provider_id: telnyxCampaignId,
        operation_response: operationResponse,
        event: {
          type: submissionContext.replacement
            ? (reconciledCampaignResponse ? "campaign_replacement_reconciled" : "campaign_replacement_submitted")
            : (reconciledCampaignResponse ? "campaign_submission_reconciled" : "campaign_submitted"),
          provider: "telnyx",
          mock: isMock,
          previous_campaign_id: submissionContext.previousCampaignId,
          request: payload,
          qualification: qualification ? providerData(qualification) : null,
          qualification_error: qualificationError,
          response: providerData(response),
          attestation: { user_id: ctx.userId, ip: request.ip, disclosure_version: cleanText(asObject(profile.campaign).standardizationVersion || "firstmate-crm-10dlc-v2"), ...(agreement ? { agreement_hash: agreement.hash, agreement_version: agreement.version, agreed_by: agreement.user_id, agreed_at: agreement.agreed_at } : {}) }
        },
        patch: {
          ...campaignSubmissionProfilePatch(profile, submissionContext, telnyxCampaignId, providerId(response, ["tcrCampaignId"])),
          validation: profileValidation(profile)
        },
        side_effect: async () => (await recordCampaignRegistrationFee(orgId, telnyxCampaignId, profile.id, qualification, usecaseCost))
      }));
      return { ok: true, submitted: true, mock: isMock, qualification, qualification_error: qualificationError, provider_response: response, profile: publicSmsComplianceProfile(saved) };
    } catch (error) {
      if (campaignProviderAccepted) throw error;
      if (campaignOperation && campaignOperation.state !== "created") throw error;
      if (campaignOperation && campaignOperation.state === "created") {
        const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
        (await finishProviderOperation(cleanText(campaignOperation.operation.id), { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
      }
      await appendSmsComplianceEvent(profile, {
        type: "campaign_submit_failed",
        provider: "telnyx",
        mock: isMock,
        request: payload,
        error: telnyxErrorDetails(error)
      }, {
        status: "campaign_submit_failed",
        campaign_status: "failed",
        validation: profileValidation(profile)
      });
      throw error;
    }
  };
  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/submit-campaign", (request) => submitCampaignHandler(request));

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/appeal-campaign", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId, true);
    const body = objectBodySchema.parse(request.body ?? {});
    const appealReason = cleanText(body.appeal_reason || body.appealReason);
    if (appealReason.length < 20 || appealReason.length > 1000) {
      throw badRequest("invalid_appeal_reason", "Explain in 20-1000 characters what was corrected before requesting another compliance review.");
    }
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    if (smsComplianceProfileIsMock(profile)) throw badRequest("mock_campaign_not_appealable", "Mock campaigns do not enter Telnyx manual review.");
    const refs = asObject(profile.provider_refs);
    const campaignId = cleanText(refs.telnyx_campaign_id);
    if (!campaignId) throw badRequest("missing_campaign_id", "No Telnyx campaign is available to appeal.");
    const submittedOperationType = cleanText(refs.telnyx_campaign_submission_operation_type);
    const submittedRevision = cleanText(refs.telnyx_campaign_submission_revision || "initial");
    const submittedOperation = submittedOperationType ? (await findProviderOperation(orgId, profile.id, submittedOperationType)) : null;
    if (submittedOperation && cleanText(submittedOperation.request_hash) !== payloadHash(campaignPayload(profile, submittedRevision))) {
      throw conflict("campaign_changed_since_submission", "The registered campaign fields changed after the rejected submission. Appeal applies only to the unchanged campaign; explicitly create a corrected replacement instead.");
    }
    const status = cleanText(profile.campaign_status).toLowerCase();
    const appealable = ["telnyx_failed", "mno_rejected"].includes(status);
    const reasonHash = payloadHash({ campaign_id: campaignId, appeal_reason: appealReason }).slice(0, 16);
    const unresolvedAppeal = (await findUnresolvedProviderOperationByPrefix(orgId, profile.id, "campaign_appeal"));
    const unresolvedContext = providerOperationResponse(unresolvedAppeal);
    if (unresolvedAppeal && cleanText(unresolvedContext.appeal_reason_hash) && cleanText(unresolvedContext.appeal_reason_hash) !== reasonHash) {
      throw conflict("provider_operation_conflict", "A prior campaign appeal with a different remediation reason is unresolved.");
    }
    const latestCarrierEvent = [...profile.events].reverse().find((entry) => {
      const event = asObject(entry);
      return cleanText(event.provider_event_type) === "10dlc.campaign.update"
        || ["provider_status_refreshed", "provider_webhook_received"].includes(cleanText(event.type));
    });
    const storedAppealOperationType = cleanText(refs.telnyx_campaign_appeal_operation_type);
    const storedAppealReasonHash = cleanText(refs.telnyx_campaign_appeal_reason_hash);
    const storedAppealGeneration = cleanText(refs.telnyx_campaign_appeal_generation);
    const generation = unresolvedAppeal && cleanText(unresolvedContext.appeal_generation)
      ? cleanText(unresolvedContext.appeal_generation)
      : !appealable && storedAppealOperationType && storedAppealReasonHash === reasonHash
        ? storedAppealGeneration
        : payloadHash({
          campaign_id: campaignId,
          rejection_event: cleanText(asObject(latestCarrierEvent).provider_event_id || asObject(latestCarrierEvent).occurred_at || asObject(latestCarrierEvent).at || profile.updated_at)
        }).slice(0, 12);
    const operationType = unresolvedAppeal
      ? cleanText(unresolvedAppeal.operation_type)
      : !appealable && storedAppealOperationType && storedAppealReasonHash === reasonHash
        ? storedAppealOperationType
        : `campaign_appeal_${generation}_${reasonHash}`;
    const requestPayload = { campaign_id: campaignId, appeal_reason: appealReason, appeal_generation: generation };
    const operation = (await beginProviderOperation({
      organization_id: orgId,
      compliance_profile_id: profile.id,
      operation_type: operationType,
      request_hash: payloadHash(requestPayload),
      exclusive_operation_prefixes: ["campaign_submission", "campaign_replacement", "campaign_appeal"],
      profile_updated_at: profile.updated_at
    }));
    if (operation.state === "profile_changed") throw conflict("profile_changed", "Campaign status changed before the appeal was submitted. Review the latest status and retry.");
    if (operation.state === "conflict") throw conflict("provider_operation_conflict", "A different appeal attempt is unresolved for this campaign.");
    if (operation.state === "pending") throw conflict("provider_operation_in_progress", "This campaign appeal is already being submitted.");
    if (!appealable && !["succeeded", "outcome_unknown"].includes(operation.state)) {
      if (operation.state === "created") {
        (await finishProviderOperation(cleanText(asObject(operation.operation).id), {
          status: "failed",
          error: { code: "campaign_not_appealable", campaign_status: status }
        }));
      }
      throw conflict("campaign_not_appealable", "Only native campaigns in TELNYX_FAILED or MNO_REJECTED status can use this appeal flow.", { campaign_status: status });
    }

    const client = createTelnyxClient();
    const operationId = cleanText(asObject(operation.operation).id);
    if (operation.state === "created") {
      (await updateProviderOperationContext(operationId, {
        campaign_id: campaignId,
        campaign_status: status,
        appeal_reason_hash: reasonHash,
        appeal_generation: generation
      }));
    }
    if (operation.state === "succeeded") {
      const storedResponse = providerOperationResponse(operation.operation);
      let replayProfile = profile;
      if (appealable) {
        replayProfile = (await commitSmsComplianceProviderSuccess(profile, {
          operation_id: operationId,
          provider_id: campaignId,
          operation_response: storedResponse,
          event: { type: "campaign_appeal_reconciled", provider: "telnyx", campaign_id: campaignId },
          patch: {
            status: "provider_update_pending",
            campaign_status: cleanText(storedResponse.campaign_status || "tcr_accepted"),
            provider_refs: {
              telnyx_campaign_appeal_operation_type: operationType,
              telnyx_campaign_appeal_reason_hash: reasonHash,
              telnyx_campaign_appeal_generation: generation,
              telnyx_campaign_appeal_campaign_id: campaignId
            }
          }
        }));
      }
      (await suspendOrganizationSmsDeliveries(orgId, "sms_campaign_not_ready"));
      return { ok: true, appealed: true, idempotent_replay: true, profile: publicSmsComplianceProfile(replayProfile) };
    }

    let providerAccepted = false;
    try {
      let response: unknown = null;
      let reconciled = false;
      if (operation.state === "outcome_unknown") {
        const campaign = await client.get10DlcCampaign(campaignId);
        const providerCampaignStatus = providerStatus(campaign, ["campaignStatus", "status"], status);
        if (["telnyx_failed", "mno_rejected"].includes(providerCampaignStatus)) {
          throw conflict("provider_operation_outcome_unknown", "The prior appeal outcome is still ambiguous. FirstMate will not submit another appeal until Telnyx exposes its result.");
        }
        response = { ...providerData(campaign), reconciled_after_unknown_outcome: true };
        reconciled = true;
      } else {
        response = await client.submit10DlcCampaignAppeal(campaignId, appealReason);
      }
      providerAccepted = true;
      const operationResponse: JsonObject = {
        campaign_id: campaignId,
        campaign_status: "tcr_accepted",
        appeal_reason_hash: reasonHash,
        appeal_generation: generation,
        provider_response: providerData(response)
      };
      const saved = (await commitSmsComplianceProviderSuccess(profile, {
        operation_id: operationId,
        provider_id: campaignId,
        operation_response: operationResponse,
        event: {
          type: reconciled ? "campaign_appeal_reconciled" : "campaign_appealed",
          provider: "telnyx",
          campaign_id: campaignId,
          appeal_reason: appealReason,
          response: providerData(response),
          attestation: { user_id: ctx.userId, ip: request.ip }
        },
        patch: {
          status: "provider_update_pending",
          campaign_status: "tcr_accepted",
          provider_refs: {
            telnyx_campaign_appeal_operation_type: operationType,
            telnyx_campaign_appeal_reason_hash: reasonHash,
            telnyx_campaign_appeal_generation: generation,
            telnyx_campaign_appeal_campaign_id: campaignId
          }
        }
      }));
      (await suspendOrganizationSmsDeliveries(orgId, "sms_campaign_not_ready"));
      return { ok: true, appealed: true, reconciled, provider_response: response, profile: publicSmsComplianceProfile(saved) };
    } catch (error) {
      if (providerAccepted) throw error;
      if (operation.state === "created") {
        const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
        (await finishProviderOperation(operationId, { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
      }
      await appendSmsComplianceEvent(profile, {
        type: "campaign_appeal_failed",
        provider: "telnyx",
        campaign_id: campaignId,
        error: telnyxErrorDetails(error)
      });
      throw error;
    }
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/refresh-status", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId, true);
    let { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    requireCarrierRegistrationProfile(profile);
    if (["deactivation_pending", "deactivated"].includes(cleanText(profile.status).toLowerCase())) {
      throw conflict("sms_service_deactivating", "Provider status repair is disabled while this SMS service is being deactivated.");
    }
    let refs = asObject(profile.provider_refs);
    const client = createTelnyxClient();
    const brandId = cleanText(refs.telnyx_brand_id || refs.tcr_brand_id);
    const campaignId = cleanText(refs.telnyx_campaign_id || refs.tcr_campaign_id);
    const numberOrderId = cleanText(refs.telnyx_number_order_id);
    if (!brandId && !campaignId && !numberOrderId) {
      throw notFound("provider_record_missing", "This compliance profile has not been submitted to Telnyx yet.");
    }
    const messagingProfileId = cleanText(refs.telnyx_messaging_profile_id);
    if (campaignId && messagingProfileId && !smsComplianceProfileIsMock(profile)) {
      profile = await ensureOrganizationTelnyxAutoresponses(profile, messagingProfileId, client);
      refs = asObject(profile.provider_refs);
    }
    const brandResponse = brandId ? await client.get10DlcBrand(brandId) : null;
    const campaignResponse = campaignId ? await client.get10DlcCampaign(campaignId) : null;
    const numberOrderResponse = numberOrderId ? await client.getNumberOrder(numberOrderId) : null;
    const brand = providerData(brandResponse);
    const campaign = providerData(campaignResponse);
    // A simulated one-person business that entered its code stays verified: the test brand behind it never saw the code.
    const simulatedCode = smsComplianceProfileIsMock(profile) && profile.events.some((event) => cleanText(asObject(event).type) === "sole_proprietor_otp_verified");
    const brandStatus = simulatedCode ? "verified" : cleanText(brand.identityStatus || brand.status || profile.brand_status || "pending").toLowerCase();
    const providerCampaignStatus = cleanText(campaign.campaignStatus || campaign.status || profile.campaign_status || "draft").toLowerCase();
    const campaignStatus = cleanText(profile.campaign_status).toLowerCase() === "tcr_expired"
      ? "tcr_expired"
      : providerCampaignStatus;
    const numberOrder = providerData(numberOrderResponse);
    const numberStatus = cleanText(numberOrder.status || profile.phone_number_status || "draft").toLowerCase();
    const selectedNumber = normalizePhone(asObject(profile.campaign).selectedNumber);
    const numberFailed = ["failure", "failed", "cancelled", "deleted"].includes(numberStatus);
    let assignmentResponse: unknown = null;
    let ownedPhoneNumber: JsonObject | null = null;
    let assignmentStatus = cleanText(profile.phone_number_campaign_status).toLowerCase();
    let deactivatedPreviousCampaignIds: string[] = [];
    if (selectedNumber && numberStatus === "success") {
      ownedPhoneNumber = asObject(await client.findOwnedPhoneNumber(selectedNumber));
      if (!cleanText(ownedPhoneNumber.id)) ownedPhoneNumber = null;
    }
    if (selectedNumber && campaignId && numberStatus === "success" && campaignStatus === "mno_provisioned") {
      const getAssignment = async () => {
        try {
          return await client.getPhoneNumberCampaign(selectedNumber);
        } catch (error) {
          if (error instanceof TelnyxError && error.statusCode === 404) return null;
          throw error;
        }
      };
      const assignmentCampaignIds = (value: unknown) => {
        const assignment = providerData(value);
        return [assignment.telnyxCampaignId, assignment.campaignId].map(cleanText).filter(Boolean);
      };
      const assignmentMatches = (value: unknown) => {
        const assignment = providerData(value);
        const status = cleanText(assignment.status || assignment.assignmentStatus || "success").toLowerCase();
        return ["success", "assigned", "active", "added"].includes(status) && assignmentCampaignIds(value).includes(campaignId);
      };
      assignmentResponse = await getAssignment();
      const oldCampaignIds = assignmentCampaignIds(assignmentResponse);
      if (!assignmentMatches(assignmentResponse) && oldCampaignIds.length && !oldCampaignIds.includes(campaignId)) {
        const detachRequest = { selectedNumber, campaign_ids: [...oldCampaignIds].sort() };
        const detachOperationType = `phone_campaign_detach_${payloadHash(detachRequest).slice(0, 16)}`;
        let detachOperation = (await beginProviderOperation({
          organization_id: orgId,
          compliance_profile_id: profile.id,
          operation_type: detachOperationType,
          request_hash: payloadHash(detachRequest)
        }));
        if (detachOperation.state === "conflict") throw conflict("provider_operation_conflict", "A different number-to-campaign detach is unresolved.");
        if (detachOperation.state === "pending") throw conflict("provider_operation_in_progress", "The prior campaign detach is already running.");
        if (detachOperation.state === "succeeded") {
          (await resetProviderOperationForRetry(orgId, profile.id, detachOperationType, { code: "old_assignment_reappeared", campaign_ids: oldCampaignIds }));
          detachOperation = (await beginProviderOperation({
            organization_id: orgId,
            compliance_profile_id: profile.id,
            operation_type: detachOperationType,
            request_hash: payloadHash(detachRequest)
          }));
        }
        let detachError: unknown = null;
        try {
          // DELETE is resource-idempotent. It is safe to repeat after an
          // unknown outcome while GET still proves the old binding exists.
          await client.deletePhoneNumberCampaign(selectedNumber);
        } catch (error) {
          detachError = error;
        }
        assignmentResponse = await getAssignment();
        if (!assignmentResponse || assignmentMatches(assignmentResponse)) {
          (await finishProviderOperation(cleanText(asObject(detachOperation.operation).id), {
            status: "succeeded",
            provider_id: oldCampaignIds.join(","),
            response: providerData(assignmentResponse)
          }));
        } else {
          const unknown = !detachError || (detachError instanceof TelnyxError && asObject(detachError.details).submission_unknown === true);
          (await finishProviderOperation(cleanText(asObject(detachOperation.operation).id), {
            status: unknown ? "outcome_unknown" : "failed",
            error: detachError ? telnyxErrorDetails(detachError) : { code: "old_campaign_assignment_still_present", campaign_ids: assignmentCampaignIds(assignmentResponse) }
          }));
          if (detachError && !unknown) throw detachError;
          throw conflict("campaign_assignment_still_present", "Telnyx still reports the number on the prior campaign; FirstMate will safely retry the idempotent detach.");
        }
      }

      if (!assignmentMatches(assignmentResponse) && !assignmentResponse) {
        const attachRequest = { selectedNumber, campaignId };
        const assignmentOperationType = `phone_campaign_assignment_${payloadHash(attachRequest).slice(0, 16)}`;
        let assignmentOperation = (await beginProviderOperation({
          organization_id: orgId,
          compliance_profile_id: profile.id,
          operation_type: assignmentOperationType,
          request_hash: payloadHash(attachRequest)
        }));
        if (assignmentOperation.state === "conflict") throw conflict("provider_operation_conflict", "A different number-to-campaign assignment is unresolved.");
        if (assignmentOperation.state === "pending") throw conflict("provider_operation_in_progress", "The number-to-campaign assignment is already running.");
        if (assignmentOperation.state === "succeeded") {
          (await resetProviderOperationForRetry(orgId, profile.id, assignmentOperationType, { code: "assignment_drifted", campaign_id: campaignId }));
          assignmentOperation = (await beginProviderOperation({
            organization_id: orgId,
            compliance_profile_id: profile.id,
            operation_type: assignmentOperationType,
            request_hash: payloadHash(attachRequest)
          }));
        }
        let assignmentError: unknown = null;
        try {
          // A phone number has one campaign binding. Repeating the exact same
          // target after GET proves it absent cannot create a second resource.
          await client.assignPhoneNumberToCampaign(selectedNumber, campaignId);
        } catch (error) {
          assignmentError = error;
        }
        assignmentResponse = await getAssignment();
        if (!assignmentMatches(assignmentResponse)) {
          const unknown = !assignmentError || (assignmentError instanceof TelnyxError && asObject(assignmentError.details).submission_unknown === true);
          (await finishProviderOperation(cleanText(asObject(assignmentOperation.operation).id), {
            status: unknown ? "outcome_unknown" : "failed",
            error: assignmentError ? telnyxErrorDetails(assignmentError) : { code: "campaign_assignment_not_visible" }
          }));
          if (assignmentError && !unknown) throw assignmentError;
          throw conflict("provider_operation_outcome_unknown", "The Telnyx number-to-campaign assignment could not be verified. FirstMate will reconcile the unique phone-number binding before activation.");
        }
        (await finishProviderOperation(cleanText(asObject(assignmentOperation.operation).id), {
          status: "succeeded",
          provider_id: campaignId,
          response: providerData(assignmentResponse)
        }));
      } else if (assignmentMatches(assignmentResponse)) {
        const assignmentOperationType = `phone_campaign_assignment_${payloadHash({ selectedNumber, campaignId }).slice(0, 16)}`;
        const existingAssignmentOperation = (await findProviderOperation(orgId, profile.id, assignmentOperationType));
        if (existingAssignmentOperation && ["pending", "outcome_unknown"].includes(cleanText(existingAssignmentOperation.status))) {
          (await finishProviderOperation(cleanText(existingAssignmentOperation.id), {
            status: "succeeded",
            provider_id: campaignId,
            response: providerData(assignmentResponse)
          }));
        }
      }
      const assignment = providerData(assignmentResponse);
      assignmentStatus = cleanText(assignment.status || assignment.assignmentStatus || "pending").toLowerCase();
      if (!assignmentStatus || assignmentStatus === "success") assignmentStatus = "assigned";
      const assignedCampaignIds = [assignment.telnyxCampaignId, assignment.campaignId].map(cleanText).filter(Boolean);
      if (assignmentStatus === "assigned" && (!assignedCampaignIds.length || !assignedCampaignIds.includes(campaignId))) {
        assignmentStatus = assignedCampaignIds.length ? "campaign_mismatch" : "pending_verification";
      }
      if (assignmentStatus === "assigned") {
        const previousCampaignIds = Array.isArray(refs.previous_telnyx_campaign_ids)
          ? refs.previous_telnyx_campaign_ids.map(cleanText).filter((id) => id && id !== campaignId)
          : [];
        const alreadyDeactivated = Array.isArray(refs.deactivated_telnyx_campaign_ids)
          ? refs.deactivated_telnyx_campaign_ids.map(cleanText).filter(Boolean)
          : [];
        for (const previousCampaignId of previousCampaignIds.filter((id) => !alreadyDeactivated.includes(id))) {
          try {
            await client.deactivate10DlcCampaign(previousCampaignId);
          } catch (error) {
            if (!(error instanceof TelnyxError) || error.statusCode !== 404) throw error;
          }
          (await endBillingCommitment("telnyx", "campaign", previousCampaignId));
          deactivatedPreviousCampaignIds.push(previousCampaignId);
        }
        deactivatedPreviousCampaignIds = [...new Set([...alreadyDeactivated, ...deactivatedPreviousCampaignIds])];
      }
    }
    const providerReady = ["ok", "verified", "vetted_verified", "approved"].includes(brandStatus)
      && campaignStatus === "mno_provisioned"
      && numberStatus === "success"
      && Boolean(ownedPhoneNumber)
      && assignmentStatus === "assigned"
      && smsAutoresponsesReady(profile)
      && !["deactivation_pending", "deactivated"].includes(cleanText(profile.status).toLowerCase());
    const mutation = await mutateSmsComplianceProfileAtomically(profile, async (current) => {
      if (cleanText(current.updated_at) !== cleanText(profile.updated_at)) {
        return { result: { conflict: true, active: false } };
      }
      let ownershipClaimed = false;
      if (selectedNumber && !numberFailed) {
        const ownership = (await claimPhoneNumberOwnership({
          phone_number: selectedNumber,
          organization_id: orgId,
          compliance_profile_id: current.id,
          messaging_profile_id: cleanText(asObject(current.provider_refs).telnyx_messaging_profile_id),
          provider_phone_number_id: cleanText(ownedPhoneNumber?.id),
          status: providerReady ? "active" : numberStatus || "pending"
        }));
        ownershipClaimed = ownership.claimed;
      }
      const active = providerReady && ownershipClaimed;
      return {
        event: {
          type: "provider_status_refreshed",
          approval_notification_campaign_id: campaignStatus === "mno_provisioned" ? campaignId : "",
          provider: "telnyx",
          brand: brandResponse ? brand : null,
          campaign: campaignResponse ? campaign : null,
          number_order: numberOrderResponse ? numberOrder : null,
          number_campaign: assignmentResponse ? providerData(assignmentResponse) : null
        },
        patch: {
          status: active ? "active" : cleanText(current.status) === "active" ? "provider_update_pending" : current.status,
          brand_status: brandStatus || current.brand_status,
          campaign_status: campaignStatus || current.campaign_status,
          phone_number_status: numberStatus || current.phone_number_status,
          phone_number_campaign_status: assignmentStatus || current.phone_number_campaign_status,
          phone_number_campaign_id: assignmentStatus === "assigned" ? campaignId : "",
          ...(deactivatedPreviousCampaignIds.length ? { provider_refs: { deactivated_telnyx_campaign_ids: deactivatedPreviousCampaignIds } } : {}),
          ...(numberFailed ? { provider_refs: { telnyx_number_order_id: "", telnyx_phone_number: "" } } : {})
        },
        result: { conflict: false, active }
      };
    });
    if (mutation.result.conflict) {
      throw conflict("provider_state_changed", "Telnyx state changed while this refresh was running. Refresh again to use the newer carrier event.");
    }
    let saved = mutation.profile;
    const active = mutation.result.active;
    if (/failed|rejected/.test(brandStatus)) {
      (await markProviderOperationFailed(orgId, profile.id, "brand_submission", { provider_status: brandStatus, retry_requires_review: true }));
    }
    if (/failed|rejected|suspended/.test(campaignStatus)) {
      (await markProviderOperationFailed(orgId, profile.id, "campaign_submission", { provider_status: campaignStatus, retry_requires_review: true }));
    }
    if (numberFailed) {
      (await resetProviderOperationForRetry(orgId, profile.id, "number_order", { provider_status: numberStatus, retry_requires_new_inventory_selection: true }));
      if (selectedNumber) (await releasePhoneNumberOwnership(selectedNumber, orgId, true));
      if (selectedNumber) (await endBillingCommitment("telnyx", "phone_number", selectedNumber));
    } else if (selectedNumber && numberStatus === "success" && cleanText(asObject(saved.campaign).selectedNumberMonthlyCost)) {
      (await upsertBillingCommitment({
        organization_id: orgId, provider: "telnyx", resource_type: "phone_number", resource_id: selectedNumber,
        amount: cleanText(asObject(saved.campaign).selectedNumberMonthlyCost),
        currency: cleanText(asObject(saved.campaign).selectedNumberCurrency || "USD"),
        billing_interval: "month", status: "active",
        metadata: { number_order_id: numberOrderId, compliance_profile_id: profile.id, provider_price_source: "availability_inventory" }
      }));
    }
    const additionalNumbers = Array.isArray(asObject(saved.provider_refs).additional_numbers)
      ? (asObject(saved.provider_refs).additional_numbers as unknown[]).map(asObject) : [];
    if (additionalNumbers.length) {
      const updated = [];
      for (const entry of additionalNumbers) {
        const number = normalizePhone(entry.phone_number);
        const orderId = cleanText(entry.order_id);
        if (!number || !orderId || ["failed", "cancelled"].includes(cleanText(entry.status))) { updated.push(entry); continue; }
        const order = providerData(await client.getNumberOrder(orderId));
        const status = cleanText(order.status || entry.status).toLowerCase();
        let assignmentStatus = cleanText(entry.assignment_status || "pending").toLowerCase();
        if (status === "success" && campaignId && campaignStatus === "mno_provisioned") {
          const owned = asObject(await client.findOwnedPhoneNumber(number));
          if (cleanText(owned.id)) {
            let binding: unknown;
            try { binding = await client.getPhoneNumberCampaign(number); }
            catch (error) { if (!(error instanceof TelnyxError) || error.statusCode !== 404) throw error; binding = null; }
            const assignedIds = (value: unknown) => {
              const item = providerData(value);
              return [item.telnyxCampaignId, item.campaignId].map(cleanText).filter(Boolean);
            };
            if (binding && !assignedIds(binding).includes(campaignId)) {
              throw conflict("campaign_assignment_mismatch", "An additional number is assigned to a different campaign. Contact support before retrying.");
            }
            if (!binding) {
              const type = `phone_campaign_assignment_${payloadHash({ selectedNumber: number, campaignId }).slice(0, 16)}`;
              let op = await beginProviderOperation({ organization_id: orgId, compliance_profile_id: saved.id,
                operation_type: type, request_hash: payloadHash({ selectedNumber: number, campaignId }) });
              if (op.state === "pending" || op.state === "conflict") throw conflict("provider_operation_in_progress", "The additional number is still being assigned.");
              if (op.state === "succeeded") {
                await resetProviderOperationForRetry(orgId, saved.id, type, { code: "assignment_drifted" });
                op = await beginProviderOperation({ organization_id: orgId, compliance_profile_id: saved.id,
                  operation_type: type, request_hash: payloadHash({ selectedNumber: number, campaignId }) });
              }
              let assignError: unknown = null;
              try { await client.assignPhoneNumberToCampaign(number, campaignId); }
              catch (error) { assignError = error; }
              try { binding = await client.getPhoneNumberCampaign(number); }
              catch (error) { if (!(error instanceof TelnyxError) || error.statusCode !== 404) throw error; binding = null; }
              if (!binding || !assignedIds(binding).includes(campaignId)) {
                const unknown = !assignError || (assignError instanceof TelnyxError && asObject(assignError.details).submission_unknown === true);
                await finishProviderOperation(cleanText(asObject(op.operation).id), { status: unknown ? "outcome_unknown" : "failed",
                  error: assignError ? telnyxErrorDetails(assignError) : { code: "assignment_not_visible" } });
                if (assignError && !unknown) throw assignError;
                throw conflict("provider_operation_outcome_unknown", "Telnyx has not confirmed the additional number assignment. Retry shortly.");
              }
              await finishProviderOperation(cleanText(asObject(op.operation).id), { status: "succeeded", provider_id: campaignId,
                response: providerData(binding) });
            }
            const bindingStatus = cleanText(providerData(binding).status || providerData(binding).assignmentStatus).toLowerCase();
            const carrierAssigned = ["assigned", "success", "active", "added"].includes(bindingStatus);
            const ownership = await claimPhoneNumberOwnership({ phone_number: number, organization_id: orgId,
              compliance_profile_id: saved.id, messaging_profile_id: messagingProfileId,
              provider_phone_number_id: cleanText(owned.id), status: carrierAssigned ? "active" : "ordered" });
            assignmentStatus = ownership.claimed ? (carrierAssigned ? "assigned" : bindingStatus || "pending") : "ownership_conflict";
          }
        }
        if (["failure", "failed", "cancelled", "deleted"].includes(status)) {
          await releasePhoneNumberOwnership(number, orgId, true);
          await endBillingCommitment("telnyx", "phone_number", number);
        } else if (assignmentStatus === "assigned" && cleanText(entry.monthly_cost)) {
          await upsertBillingCommitment({ organization_id: orgId, provider: "telnyx", resource_type: "phone_number",
            resource_id: number, amount: cleanText(entry.monthly_cost), currency: cleanText(entry.currency || "USD"),
            billing_interval: "month", status: "active", metadata: { number_order_id: orderId, compliance_profile_id: saved.id, provider_price_source: "availability_inventory" } });
        }
        updated.push({ ...entry, status, assignment_status: assignmentStatus });
      }
      if (JSON.stringify(updated) !== JSON.stringify(additionalNumbers)) {
        saved = await appendSmsComplianceEvent(saved, { type: "additional_number_status_refreshed", provider: "telnyx" },
          { provider_refs: { additional_numbers: updated } });
      }
    }
    if (asObject(saved.campaign).autoSubmitCampaign === true
      && brandReadyForCampaignStatus(saved.brand_status)
      && !cleanText(asObject(saved.provider_refs).telnyx_campaign_id)
      && !/failed|rejected|suspended|expired/.test(cleanText(saved.campaign_status).toLowerCase())) {
      try {
        const submitted = await submitCampaignHandler(request, { submit: true }, true);
        saved = (await profileForRequest(orgId, saved.id)).profile;
        if (!asObject(submitted).submitted) throw new Error("Automatic campaign submission did not complete.");
      } catch (error) {
        saved = (await profileForRequest(orgId, saved.id)).profile;
        if (!cleanText(asObject(saved.provider_refs).telnyx_campaign_id)) {
          saved = await appendSmsComplianceEvent(saved, {
            type: "automatic_campaign_submission_failed",
            error: error instanceof Error ? error.message : String(error)
          }, { status: "campaign_submit_failed", campaign_status: "auto_submit_failed" });
        }
      }
    }
    await notifySmsCampaignApproved(saved);
    if (active) await setDefaultSmsComplianceProfile(saved);
    await ensureDefaultSenderIdentities(orgId);
    return { ok: true, brand: brandResponse, campaign: campaignResponse, number_order: numberOrderResponse, number_campaign: assignmentResponse, profile: publicSmsComplianceProfile(saved) };
  });

  app.post("/organizations/:orgId/sms/compliance-profiles/:profileId/deactivate", async (request) => {
    const orgId = param(request.params, "orgId");
    const ctx = await requireSmsSettingsAccess(request, orgId, true);
    const body = asObject(request.body);
    if (body.confirm_irreversible !== true || typeof body.release_number !== "boolean") {
      throw badRequest("deactivation_confirmation_required", "Confirm campaign deactivation and choose whether to keep or release the business number. Keeping the number preserves its number rental charges.");
    }
    const { profile: current } = await profileForRequest(orgId, param(request.params, "profileId"));
    const refs = asObject(current.provider_refs);
    const phoneNumber = normalizePhone(asObject(current.campaign).selectedNumber);
    // Simulated extra numbers (FM-596) were never bought, so there is nothing to detach or release.
    const extraNumbers = Array.isArray(refs.additional_numbers) ? refs.additional_numbers.map(asObject).filter((item) => item.mock !== true).map((item) => normalizePhone(item.phone_number)).filter(Boolean) : [];
    const releaseNumber = body.release_number === true;
    const { resource: voiceResource } = await import("../comms/calls/storage.js");
    const voiceLine = phoneNumber ? (await voiceResource(orgId, "number", phoneNumber)) : null;
    if (releaseNumber && voiceLine && voiceLine.status !== "disconnected") {
      throw conflict("number_used_by_voice", "This number is connected to FirstMate phone. Keep the number when disabling SMS, or disconnect its voice route before releasing it.");
    }
    if (releaseNumber) for (const number of extraNumbers) {
      const line = await voiceResource(orgId, "number", number);
      if (line && line.status !== "disconnected") throw conflict("number_used_by_voice", "An additional number is connected to FirstMate phone. Disconnect its voice route before releasing numbers.");
    }
    const campaignId = cleanText(refs.telnyx_campaign_id);
    const messagingProfileId = cleanText(refs.telnyx_messaging_profile_id);
    const requestHash = payloadHash({ phoneNumber, extraNumbers, campaignId, messagingProfileId, releaseNumber });
    const operation = (await beginProviderOperation({
      organization_id: orgId, compliance_profile_id: current.id,
      operation_type: "service_deactivation", request_hash: requestHash
    }));
    if (operation.state === "conflict") throw conflict("provider_operation_conflict", "A different SMS deactivation operation already exists.");
    if (operation.state === "pending") throw conflict("provider_operation_in_progress", "SMS deactivation is already in progress.");
    if (operation.state === "succeeded") {
      return { ok: true, idempotent_replay: true, profile: publicSmsComplianceProfile(current) };
    }
    const pending = await appendSmsComplianceEvent(current, {
      type: "service_deactivation_requested", provider: "telnyx",
      actor: { user_id: ctx.userId, ip: request.ip }, release_number: releaseNumber
    }, { status: "deactivation_pending" });
    for (const delivery of (await suspendOrganizationSmsDeliveries(orgId))) {
      (await refreshParentMessageStatus(orgId, cleanText(delivery.message_id)));
    }
    const client = createTelnyxClient();
    const ignoreMissing = async (call: () => Promise<unknown>) => {
      try { return await call(); } catch (error) {
        if (error instanceof TelnyxError && error.statusCode === 404) return null;
        throw error;
      }
    };
    try {
      if (messagingProfileId) await client.updateMessagingProfile(messagingProfileId, { enabled: false });
      if (phoneNumber && campaignId) await ignoreMissing(() => client.deletePhoneNumberCampaign(phoneNumber));
      if (campaignId) for (const number of extraNumbers) await ignoreMissing(() => client.deletePhoneNumberCampaign(number));
      if (campaignId) await ignoreMissing(() => client.deactivate10DlcCampaign(campaignId));
      if (phoneNumber && releaseNumber) {
        const ownership = (await findPhoneNumberOwner(phoneNumber));
        let phoneNumberId = cleanText(ownership?.provider_phone_number_id);
        if (phoneNumberId) {
          const ownedResponse = providerData(await client.getPhoneNumber(phoneNumberId));
          if (normalizePhone(ownedResponse.phone_number) !== phoneNumber) throw new Error("The stored Telnyx phone-number ID does not match the organization number.");
        } else {
          const ownedNumber = await client.findOwnedPhoneNumber(phoneNumber);
          phoneNumberId = cleanText(ownedNumber?.id);
        }
        if (!phoneNumberId && operation.state !== "outcome_unknown") {
          throw new Error("Telnyx did not return the owned phone-number record; recurring cost tracking remains active pending reconciliation.");
        }
        if (phoneNumberId) await ignoreMissing(() => client.deletePhoneNumber(phoneNumberId));
        (await releasePhoneNumberOwnership(phoneNumber, orgId, true));
        (await endBillingCommitment("telnyx", "phone_number", phoneNumber));
      }
      if (releaseNumber) for (const number of extraNumbers) {
        const ownership = await findPhoneNumberOwner(number);
        let numberId = cleanText(ownership?.provider_phone_number_id);
        if (numberId) {
          const ownedResponse = providerData(await client.getPhoneNumber(numberId));
          if (normalizePhone(ownedResponse.phone_number) !== number) throw new Error("An additional Telnyx number ID does not match its ownership record.");
        } else {
          const owned = await client.findOwnedPhoneNumber(number);
          numberId = cleanText(owned?.id);
        }
        if (!numberId && operation.state !== "outcome_unknown") throw new Error("Telnyx did not return an additional owned number; billing remains active pending reconciliation.");
        if (numberId) await ignoreMissing(() => client.deletePhoneNumber(numberId));
        await releasePhoneNumberOwnership(number, orgId, true);
        await endBillingCommitment("telnyx", "phone_number", number);
      }
      if (campaignId) (await endBillingCommitment("telnyx", "campaign", campaignId));
      (await finishProviderOperation(cleanText(asObject(operation.operation).id), { status: "succeeded", provider_id: campaignId, response: { phone_number_released: Boolean(phoneNumber) && releaseNumber, campaign_deactivated: Boolean(campaignId), messaging_profile_disabled: Boolean(messagingProfileId) } }));
      const saved = await appendSmsComplianceEvent(pending, {
        type: "service_deactivated", provider: "telnyx", phone_number_released: Boolean(phoneNumber) && releaseNumber, campaign_deactivated: Boolean(campaignId)
      }, {
        status: "deactivated", campaign_status: campaignId ? "deactivated" : pending.campaign_status,
        phone_number_status: phoneNumber && releaseNumber ? "released" : pending.phone_number_status,
        phone_number_campaign_status: phoneNumber && campaignId ? "unassigned" : pending.phone_number_campaign_status,
        phone_number_campaign_id: "",
        provider_refs: { additional_numbers: (Array.isArray(refs.additional_numbers) ? refs.additional_numbers.map(asObject) : []).map((item) => ({ ...item, assignment_status: "unassigned", ...(releaseNumber ? { status: "released" } : {}) })) }
      });
      await ensureDefaultSenderIdentities(orgId);
      return { ok: true, profile: publicSmsComplianceProfile(saved) };
    } catch (error) {
      const unknown = error instanceof TelnyxError && asObject(error.details).submission_unknown === true;
      (await finishProviderOperation(cleanText(asObject(operation.operation).id), { status: unknown ? "outcome_unknown" : "failed", error: telnyxErrorDetails(error) }));
      await appendSmsComplianceEvent(pending, { type: "service_deactivation_failed", provider: "telnyx", error: telnyxErrorDetails(error) }, { status: "deactivation_pending" });
      throw error;
    }
  });

  app.get("/organizations/:orgId/sms/compliance-profiles/:profileId/status", async (request) => {
    const orgId = param(request.params, "orgId");
    await requireSmsSettingsAccess(request, orgId);
    const { profile } = await profileForRequest(orgId, param(request.params, "profileId"));
    return {
      ok: true,
      status: profile.status,
      brand_status: profile.brand_status,
      campaign_status: profile.campaign_status,
      provider_refs: profile.provider_refs,
      validation: profileValidation(profile)
    };
  });
};
