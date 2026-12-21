import type { PlatformAuthContext } from "../platform/auth.js";
import { list, save, id, requireObject, immutable } from "./storage.js";
import { manage, connection, definition, saveConnection } from "./service.js";
import { contentHash } from "../platform/publication/validation.js";
import { z } from "zod";
// The built-in services (Settings › Connections lists each one as its own row): `service` is the row's key there, so a
// search in Connections finds them, and the assistant is told not to build a connector for them.
const builtin = (id: string, name: string, service: string, group: string, description: string, aliases: string[], where: string) =>
  ({ id, name, aliases, domain: "", connector: null, status: "builtin", service, group, description, verifiedAt: null,
     instructions: `Built in, not a connector to author. ${where} Do not build a webhook or API connector for ${name}.`, documentation: [], logo: null });
const social = (id: string, name: string, service: string, group: string, aliases: string[] = []) =>
  builtin(id, name, service, group, "Social posts", aliases, `FirstMate's own ${name} connection is in Settings › Connections (${name}); posts are planned and shared from the schedule's social posts.`);
const services = [
  builtin("google-calendar", "Google Calendar", "google_calendar", "Google", "Your FirstMate schedule in Google Calendar, both ways", ["calendar", "gcal", "schedule sync"], "Send the person to Settings › Connections › Google Calendar and its Connect button: each person signs in with their own Google account."),
  builtin("outlook-calendar", "Outlook", "outlook_calendar", "Microsoft", "Your FirstMate schedule in Outlook, both ways", ["outlook", "microsoft 365", "office 365", "exchange", "hotmail", "outlook calendar", "microsoft calendar"], "Send the person to Settings › Connections › Outlook and its Connect button: each person signs in with their own Microsoft account, personal or work."),
  builtin("apple-calendar", "Apple Calendar", "apple_calendar", "Apple", "Your FirstMate schedule in Apple Calendar on iPhone, iPad and Mac, both ways", ["apple", "icloud", "icloud calendar", "iphone calendar", "ical", "caldav"], "Send the person to Settings › Connections › Apple Calendar: each person connects with their Apple ID and an app-specific password they make at account.apple.com for FirstMate (Apple offers no other way for a server to reach iCloud Calendar)."),
  builtin("quickbooks-online", "QuickBooks Online", "quickbooks", "Accounting", "Keeps your books in step with FirstMate", ["quickbooks", "qbo", "intuit", "accounting", "bookkeeping", "invoices"], "Send the person to Settings › Connections › QuickBooks Online and its Connect button. Once connected, read quickbooks.status, quickbooks.records and quickbooks.customers, and show them with the widgets quickbooks.records, quickbooks.customers and quickbooks.settings."),
  builtin("google-ads", "Google Ads", "google_ads", "Google", "Local Services leads and lead form leads from your Google ads", ["google ads leads", "google leads", "lead form webhook", "lead form extension", "google lsa", "local services", "lsa leads", "google guaranteed", "google screened"], "Send the person to Settings › Connections › Google Ads (the same panel is the widget connections.connection with connection google_ads, and the Google Ads tile in Settings › Lead import). Local Services leads (calls, messages, bookings, with call recordings) come in after they sign in with the Google account that runs their ads, or their agency's manager account, and choose the Ads accounts. Lead form leads need no sign-in: they turn on lead forms there and paste the webhook URL and key it shows into each lead form's lead delivery options in Google Ads. Never ask for the key in chat."),
  builtin("facebook-lead-ads", "Facebook Lead Ads", "facebook_lead_ads", "Meta", "Leads from your Facebook and Instagram lead forms", ["meta leads", "facebook leads", "instagram leads", "lead forms"], "Send the person to Settings › Connections › Facebook Lead Ads (also in Settings › Lead Import)."),
  social("facebook", "Facebook", "facebook", "Meta", ["facebook page", "meta"]),
  social("instagram", "Instagram", "instagram", "Meta", ["ig"]),
  social("threads", "Threads", "threads", "Meta"),
  social("tiktok", "TikTok", "tiktok", "Social networks", ["tik tok"]),
  social("google-business-profile", "Google Business Profile", "google", "Google", ["google my business", "gmb", "google business", "google reviews"]),
  social("youtube", "YouTube", "youtube", "Google", ["you tube", "videos"]),
  social("linkedin", "LinkedIn", "linkedin", "Social networks", ["linked in"]),
  social("x", "X", "x", "Social networks", ["twitter"]),
];
// Setup guidance for services a trade business often connects by hand (Custom): never a prebuilt connector, and never
// a claim about the provider's API the assistant has not read in its current official documentation.
const guide = (id: string, name: string, aliases: string[], domain: string, what: string) =>
  ({ id, name, aliases, domain, connector: null, status: "guidance", verifiedAt: null, documentation: [], logo: null,
     instructions: `Setup guidance only; no prebuilt connector. ${what} Find the provider's current official API or developer documentation (ask the person for a link or what their rep sent them) and read it with connections_research before drafting; never assume endpoints, plans or partner access. Ask which account and what they want from it. Collect keys only in the secure form. Start read-only and test with a small preview.` });
const examples = [
  guide("abc-supply", "ABC Supply", ["abc", "supplier", "roofing supply", "material orders"], "abcsupply.com", "A roofing and building supplier: usually ordering, order status, pricing or account data, where the supplier grants the company API access."),
  guide("srs-distribution", "SRS Distribution", ["srs", "supplier", "roof hub", "material orders"], "srsdistribution.com", "A roofing distributor: usually ordering, order status and pricing, where the distributor grants the company API access."),
  guide("eagleview", "EagleView", ["eagle view", "measurements", "roof reports", "aerial"], "eagleview.com", "A measurement report service: usually ordering reports and reading finished reports and their measurements."),
  guide("hover", "Hover", ["hover", "measurements", "3d model", "exterior measurements"], "hover.to", "A measurement service: usually jobs, their measurements and photos."),
  guide("financing-provider", "A financing provider", ["financing", "loans", "lender", "consumer financing"], "", "A consumer financing provider's API: usually applications and their status. Never send a homeowner's details anywhere they did not agree to; FirstMate's own financing offers are in Settings › Financing."),
  guide("zapier-make", "Zapier or Make webhooks", ["zapier", "make", "integromat", "webhook", "zap", "automation"], "", "Another tool sends FirstMate events by webhook (a Zap's or a Make scenario's HTTP step), or FirstMate reads from it. Configure a webhook with a secret (HMAC or a header or body token), show the person the webhook URL and the secret to paste in the other tool, and preview a redacted sample."),
];
const builtins = [
  ...services,
  ...examples,
  {id:"custom-lead-source",name:"Custom lead source",aliases:["lead aggregator","lead import","leads","webhook","polling"],domain:"",connector:null,status:"guidance",verifiedAt:null,
   instructions:"Determine the provider's official delivery/authentication contract and stable lead identity. Prefer a signed webhook or authenticated API polling through Connections. Configure leadImport mapping and preview a redacted sample. Use API resources with stable IDs and pagination for polling. Header/body tokens and HMAC-SHA256 are supported; unsupported signature or verification-handshake protocols require a host adapter, not tenant code. Register subscriptions only through declared authorized provider operations or explain the provider-side step. Never collect secrets in chat.",documentation:[],logo:null},
  {
    id: "custom-api",
    name: "Custom API",
    aliases: ["rest", "json", "http"],
    domain: "",
    connector: null,
    status: "guidance",
    verifiedAt: null,
    instructions:
      "Ask for the API base URL, documentation or a redacted sample, desired data/actions and authentication method. Use public HTTPS only. Start with a read-only draft and a small preview. Flexible response schemas are permitted. Describe observed fields as observations. Configure paging, stable record identities, error handling and resource mapping from actual responses. Never request secrets in chat.",
    documentation: [],
    logo: null,
  },
];
export async function searchLibrary(org: string, query = "") {
  const q = query.toLowerCase();
  return [
    ...(await list(org, "connector-package")),
    ...(await list(org, "playbook")),
    ...builtins,
  ]
    .filter(
      (e) =>
        !q ||
        JSON.stringify([e.name, e.aliases, e.domain, (e as { description?: string }).description || ""]).toLowerCase().includes(q),
    )
    .slice(0, 60);
}
/** Packages contain reviewed definitions, never credentials, grants or live account state. */
export async function savePackage(ctx: PlatformAuthContext, raw: unknown) {
  manage(ctx);
  const input = z
    .object({
      connectionId: z.string(),
      name: z.string().min(1).max(120),
      instructions: z.string().max(30000).default(""),
      aliases: z.array(z.string()).max(20).default([]),
    })
    .strict()
    .parse(raw);
  const c = await connection(ctx, input.connectionId),
    d = await definition(ctx.orgId, c, c.draftVersion);
  const version = contentHash(d),
    key = `package_${contentHash({ name: input.name, version })}`;
  await immutable(ctx.orgId, "package-version", `${key}:${version}`, {
    definition: d,
  });
  return save(ctx.orgId, "connector-package", key, {
    name: input.name,
    aliases: input.aliases,
    domain: new URL(d.baseUrl).hostname,
    instructions: input.instructions,
    connector: `${key}@${version}`,
    status: "connector",
    author: ctx.userId,
  });
}
export async function installPackage(
  ctx: PlatformAuthContext,
  reference: string,
) {
  manage(ctx);
  const [key, version, ...extra] = reference.split("@");
  if (!key || !version || extra.length)
    throw new Error("Choose a versioned connector package.");
  const pkg = await requireObject(
    ctx.orgId,
    "package-version",
    `${key}:${version}`,
  );
  return saveConnection(ctx, { definition: pkg.definition });
}
export async function savePlaybook(ctx: PlatformAuthContext, raw: unknown) {
  manage(ctx);
  const value = z
    .object({
      id: z.string().optional(),
      name: z.string().min(1).max(120),
      aliases: z.array(z.string()).max(20).default([]),
      domain: z.string().max(250).default(""),
      instructions: z.string().max(30000),
      documentation: z.array(z.string().url()).max(20).default([]),
      connector: z.string().nullable().default(null),
      expectedRevision: z.number().optional(),
    })
    .strict()
    .parse(raw);
  return save(
    ctx.orgId,
    "playbook",
    value.id || id("playbook"),
    {
      ...value,
      status: value.connector ? "connector" : "guidance",
      verifiedAt: null,
      author: ctx.userId,
    },
    value.expectedRevision,
  );
}
