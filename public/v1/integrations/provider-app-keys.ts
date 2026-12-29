import { randomBytes } from "node:crypto";
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "zod";
import { requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { PlatformError, badRequest, forbidden } from "../platform/errors.js";
import { recordSecurityEvent } from "../platform/security/impersonation.js";
import { PROVIDER_APPS, providerAppConfig, serverConfig, type ProviderApp } from "./provider-apps.js";

// Provider app keys (docs/architecture/provider-apps.md, "Entering an app's keys").
//
// The one place a platform administrator enters the client id, secret and webhook token of an app FirstMate registered
// with a provider. It is write-only: nothing here answers with a stored key, part of one, or a digest of one. The page
// stands alone (no portal scripts), so session replay and the live layer never run where a key is typed.

type Field = { key: string; label: string; options?: { value: string; label: string }[] };
type Entry = { app: ProviderApp; title: string; note?: string; fields: Field[] };
/**
 * An app that signs in through its own code rather than the provider-app framework (Microsoft: Outlook calendar sync,
 * integrations/outlook-calendar.ts). Its keys are entered here like any other; `config` says whether they are set.
 */
type Standalone = { id: string; name: string; idKey: string; secretKey: string; config: () => Promise<{ redirectUri: string; oauthConfigured: boolean }> };
const STANDALONE: Record<string, Standalone> = {
  microsoft: { id: "microsoft", name: "Microsoft", idKey: "microsoft_client_id", secretKey: "microsoft_client_secret",
    config: async () => (await import("./outlook-calendar.js")).outlookCalendarConfig() },
};

/** A service FirstMate calls with one key of its own: nobody signs in, so there is no client id or redirect address. */
const API_KEYS: Record<string, { name: string; key: string }> = {
  anthropic: { name: "Anthropic", key: "firstmeasure_auto_draft_api_key" },
  openai: { name: "OpenAI", key: "firstmeasure_photo_search_openai_key" },
};

/** Google is left out: its client is also Gmail's and Google Calendar's sign-in, so it is not changed from here. */
const LISTED: { id: string; title: string; note?: string; labels?: Record<string, string>; extra?: Field[] }[] = [
  {
    id: "intuit", title: "Intuit (QuickBooks)",
    note: "Development keys only connect to Intuit's sandbox companies. Production keys connect to real ones.",
    labels: { intuit_webhook_verifier: "Webhook verifier token" },
    extra: [{ key: "intuit_environment", label: "Which keys are these?", options: [{ value: "sandbox", label: "Development (sandbox)" }, { value: "production", label: "Production" }] }],
  },
  { id: "linkedin", title: "LinkedIn" },
  { id: "x", title: "X" },
  { id: "tiktok", title: "TikTok", labels: { tiktok_client_key: "Client key" } },
  { id: "meta", title: "Meta (Facebook and Instagram)", labels: { meta_app_id: "App ID", meta_app_secret: "App secret", meta_login_config_id: "Login configuration ID", meta_webhook_verify_token: "Webhook verify token" } },
  { id: "threads", title: "Threads", labels: { threads_app_id: "App ID", threads_app_secret: "App secret" } },
  { id: "microsoft", title: "Microsoft (Outlook)", note: "The FirstMate app in Microsoft Entra. Outlook calendar sync signs in through it.", labels: { microsoft_client_id: "Application (client) ID", microsoft_client_secret: "Client secret value" } },
  { id: "anthropic", title: "Anthropic (auto draft)", note: "The key FirstMeasure's auto draft uses. A saved key is used from the next order; nothing needs a restart.", labels: { firstmeasure_auto_draft_api_key: "API key" } },
  { id: "openai", title: "OpenAI (listing photo search)", note: "The key FirstMeasure's listing photo search uses in Model tests. A saved key is used from the next search; nothing needs a restart.", labels: { firstmeasure_photo_search_openai_key: "API key" } },
];

function entryOf(listed: (typeof LISTED)[number]): Entry {
  const own = STANDALONE[listed.id], single = API_KEYS[listed.id];
  const app: ProviderApp = single
    ? { id: listed.id, name: single.name, authorizationUrl: "", tokenUrl: "", tokenAuth: "body", pkce: false, scopes: [], config: { clientId: [], clientSecret: [single.key] }, context: [] } as unknown as ProviderApp
    : own
    ? { id: own.id, name: own.name, authorizationUrl: "", tokenUrl: "", tokenAuth: "body", pkce: true, scopes: [], config: { clientId: [own.idKey], clientSecret: [own.secretKey] }, context: [] } as unknown as ProviderApp
    : PROVIDER_APPS[listed.id]!;
  const declared: [string | undefined, string][] = [
    [app.config.clientId[0], "Client ID"],
    [app.config.clientSecret[0], "Client secret"],
    [app.config.webhookSecret?.[0], "Webhook secret"],
    ...Object.values(app.authorizeConfig || {}).map((keys): [string | undefined, string] => [keys[0], "Sign-in configuration"]),
    [app.webhook?.subscribeToken?.[0], "Webhook verify token"],
  ];
  const fields: Field[] = [];
  // One key can serve twice (Meta signs its webhooks with the app secret): it is asked for once.
  for (const [key, label] of declared)
    if (key && !fields.some((field) => field.key === key)) fields.push({ key, label: listed.labels?.[key] || label });
  return { app, title: listed.title, ...(listed.note ? { note: listed.note } : {}), fields: [...fields, ...(listed.extra || [])] };
}

/** Full platform administrators of FirstMate, from the signed-in identity's own staff record; never an organization's. */
async function requireKeysAdministrator(request: Parameters<typeof requirePlatformAuth>[0], csrf: boolean) {
  const auth = await requirePlatformAuth(request, { csrf });
  const { isPlatformAdministrator } = await import("../payments/disputes.js");
  if (!(await isPlatformAdministrator(auth))) throw forbidden("platform_admin_required", "Only FirstMate platform administrators can open this page.");
  return auth;
}

/** Which keys are set. A choice (sandbox or production) is not a key and is shown. */
async function appStatus(entry: Entry) {
  const own = STANDALONE[entry.app.id], single = API_KEYS[entry.app.id];
  const config = single ? { configured: !!(await serverConfig(single.key)), redirectUri: "", webhookUrl: "" } : own ? await own.config().then((c) => ({ configured: c.oauthConfigured, redirectUri: c.redirectUri, webhookUrl: "" })) : await providerAppConfig(entry.app.id);
  return {
    id: entry.app.id,
    title: entry.title,
    note: entry.note || "",
    configured: config.configured,
    signs_in: !single,
    redirect_uri: config.redirectUri,
    webhook_url: entry.app.webhook ? config.webhookUrl : "",
    fields: await Promise.all(entry.fields.map(async (field) => {
      const value = await serverConfig(field.key);
      return { key: field.key, label: field.label, set: !!value, ...(field.options ? { options: field.options, value: field.options.some((option) => option.value === value) ? value : "" } : {}) };
    })),
  };
}
export const providerAppKeysStatus = () => Promise.all(LISTED.map((listed) => appStatus(entryOf(listed))));

const bodySchema = z.object({ values: z.record(z.string().max(80), z.string().max(4000)) }).strict();

export async function saveProviderAppKeys(auth: PlatformAuthContext, appId: string, body: unknown) {
  const listed = LISTED.find((item) => item.id === appId);
  if (!listed) throw badRequest("provider_app", "Unknown provider app.");
  const entry = entryOf(listed), { values } = bodySchema.parse(body);
  const changes: { key: string; value: string }[] = [];
  for (const [key, raw] of Object.entries(values)) {
    const field = entry.fields.find((item) => item.key === key);
    if (!field) throw badRequest("provider_app_key", "That is not one of this app's keys.");
    const value = raw.trim();
    if (!value) continue; // Left blank: what is saved stays.
    // Messages name the field, never what was typed.
    if (field.options ? !field.options.some((option) => option.value === value) : !/^[\x21-\x7e]{1,1000}$/.test(value))
      throw badRequest("provider_app_key_value", `${field.label} does not look right. Copy it again, without spaces.`);
    changes.push({ key, value });
  }
  if (!changes.length) throw badRequest("provider_app_keys_empty", "Nothing was entered.");
  const changing = (key: string) => changes.some((change) => change.key === key);
  const idKey = entry.app.config.clientId[0], secretKey = entry.app.config.clientSecret[0]!;
  if (idKey && changing(idKey) && !changing(secretKey)) throw badRequest("provider_app_keys_pair", "A new ID needs its own secret. Enter both.");
  for (const field of entry.fields)
    if (field.options && !changing(field.key) && !(await serverConfig(field.key))) throw badRequest("provider_app_choice", `Choose an answer for "${field.label}"`);

  const { saveInternalDocument } = await import("../internal/storage.js");
  for (const { key, value } of changes) await saveInternalDocument("server_config", key, { data: { key, value } }, { replace: true });
  await recordSecurityEvent("provider_app_keys_changed", { app: entry.app.id, keys: changes.map((change) => change.key), by: String((auth.identity as { email?: unknown } | undefined)?.email || auth.userId) });
  return appStatus(entry);
}

const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const STYLE = `:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--line:#dfe3ea;--text:#1d2433;--muted:#5f6b80;--ok:#17713c;--bad:#b3261e;--btn:#2456c7}
@media (prefers-color-scheme:dark){:root{--bg:#14171d;--card:#1d222b;--line:#353c49;--text:#eceff4;--muted:#a3adbe;--ok:#6fd093;--bad:#ff9a92;--btn:#3d6fe0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,sans-serif}main{max-width:680px;margin:0 auto;padding:32px 16px 64px}
h1{font-size:22px;margin:0 0 4px}p{margin:0 0 8px;color:var(--muted)}details{background:var(--card);border:1px solid var(--line);border-radius:10px;margin-top:12px}
summary{display:flex;justify-content:space-between;gap:12px;padding:14px 16px;cursor:pointer;font-weight:600}summary span{font-weight:400;color:var(--muted)}summary span.ok,.set{color:var(--ok)}
form{padding:0 16px 16px}label{display:flex;justify-content:space-between;gap:12px;margin:12px 0 4px;font-weight:600}label span{font-weight:400;color:var(--muted)}label span.set{color:var(--ok)}
input,select{width:100%;min-height:40px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--text);font:inherit}input{-webkit-text-security:disc}
button{min-height:40px;margin-top:16px;padding:8px 18px;border:0;border-radius:8px;background:var(--btn);color:#fff;font:inherit;font-weight:600;cursor:pointer}button:disabled{opacity:.6}
output{display:block;margin-top:10px;min-height:22px}output.ok{color:var(--ok)}output.bad{color:var(--bad)}.url{font-size:13px;overflow-wrap:anywhere}`;

function sendPage(reply: FastifyReply, status: number, body: string, script = "") {
  const nonce = randomBytes(16).toString("base64");
  return reply.code(status)
    .header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store").header("x-frame-options", "DENY").header("referrer-policy", "same-origin")
    .header("content-security-policy", `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`)
    .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Provider app keys</title><style nonce="${nonce}">${STYLE}</style></head><body><main><h1>Provider app keys</h1>${body}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`);
}

const statusText = (configured: boolean, signsIn = true) => (configured ? (signsIn ? "Ready to connect" : "Ready") : "Not set up");
function appForm(app: Awaited<ReturnType<typeof appStatus>>) {
  const fields = app.fields.map((field) => {
    const id = escapeHtml(field.key);
    const control = field.options
      ? `<select id="${id}" name="${id}"><option value="">Choose…</option>${field.options.map((option) => `<option value="${escapeHtml(option.value)}"${option.value === field.value ? " selected" : ""}>${escapeHtml(option.label)}</option>`).join("")}</select>`
      : `<input id="${id}" name="${id}" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-lpignore="true">`;
    return `<label for="${id}">${escapeHtml(field.label)}<span data-set="${id}"${field.set ? ' class="set"' : ""}>${field.set ? "Set" : "Not set"}</span></label>${control}`;
  }).join("");
  const urls = !app.signs_in ? "" : app.redirect_uri ? `<p class="url">Redirect URI: ${escapeHtml(app.redirect_uri)}${app.webhook_url ? `<br>Webhook: ${escapeHtml(app.webhook_url)}` : ""}</p>` : "<p>This server has no public address for connections yet.</p>";
  return `<details${app.id === "intuit" ? " open" : ""}><summary>${escapeHtml(app.title)}<span data-status${app.configured ? ' class="ok"' : ""}>${statusText(app.configured, app.signs_in)}</span></summary>
<form data-app="${escapeHtml(app.id)}">${app.note ? `<p>${escapeHtml(app.note)}</p>` : ""}${urls}${fields}<button type="submit">Save</button><output aria-live="polite"></output></form></details>`;
}

const pageScript = (csrf: string) => `
const csrf=${JSON.stringify(csrf).replace(/</g, "\\u003c")};
for(const form of document.querySelectorAll("form[data-app]"))form.addEventListener("submit",async event=>{
  event.preventDefault();
  const out=form.querySelector("output"),button=form.querySelector("button"),values={};
  for(const el of form.querySelectorAll("input,select"))if(el.value.trim())values[el.name]=el.value;
  button.disabled=true;out.className="";out.textContent="Saving…";
  try{
    const response=await fetch("provider-keys/"+encodeURIComponent(form.dataset.app),{method:"PUT",credentials:"same-origin",headers:{"content-type":"application/json","x-platform-csrf":csrf},body:JSON.stringify({values})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.message||"The keys could not be saved.");
    for(const el of form.querySelectorAll("input"))el.value="";
    for(const field of data.app.fields){const mark=form.querySelector('[data-set="'+field.key+'"]');mark.textContent=field.set?"Set":"Not set";mark.className=field.set?"set":"";}
    const status=form.parentElement.querySelector("[data-status]");status.textContent=data.app.configured?(data.app.signs_in?${JSON.stringify(statusText(true))}:${JSON.stringify(statusText(true, false))}):${JSON.stringify(statusText(false))};status.className=data.app.configured?"ok":"";
    out.className="ok";out.textContent="Saved.";
  }catch(error){out.className="bad";out.textContent=error.message;}
  button.disabled=false;
});`;

export const registerProviderAppKeys: FastifyPluginAsync = async (app) => {
  app.get("/provider-keys", async (request, reply) => {
    let auth: PlatformAuthContext;
    try {
      auth = await requireKeysAdministrator(request, false);
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error;
      return sendPage(reply, error.statusCode, `<p>${error.statusCode === 401 ? "Sign in to FirstMate in this browser, then open this page again." : escapeHtml(error.message)}</p>`);
    }
    const apps = await providerAppKeysStatus();
    return sendPage(reply, 200, `<p>The keys for apps FirstMate has registered with other services. Saved keys are never shown. A field left blank keeps what is saved.</p><p>Every organization on this server signs in through these apps. Switching to a different app means they have to connect again.</p>${apps.map(appForm).join("")}`, pageScript(auth.csrfToken));
  });
  app.put("/provider-keys/:appId", { bodyLimit: 32768 }, async (request, reply) => {
    const auth = await requireKeysAdministrator(request, true);
    reply.header("cache-control", "no-store");
    return { app: await saveProviderAppKeys(auth, String((request.params as { appId?: string }).appId || ""), request.body) };
  });
};
