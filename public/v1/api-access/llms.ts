import { MCP_INSTRUCTIONS, MCP_TOOLS } from "./mcp.js";
import { referenceOperations } from "./reference.js";

/**
 * `GET /v1/api/llms.txt`: the FirstMate API explained to a language model in plain text (the llms.txt convention:
 * a title, a one-paragraph summary, then sections of links and facts). Everything here comes from the same sources
 * as the MCP server and the reference, so it cannot drift from them. Built once per origin per process.
 */
const cache = new Map<string, string>();
const stabilityTag = (lifecycle: unknown) => {
  const value = (lifecycle || {}) as { stability?: string; deprecated?: { sunset?: string; replacement?: string } };
  if (value.deprecated) return ` [deprecated, sunset ${value.deprecated.sunset}${value.deprecated.replacement ? `, use ${value.deprecated.replacement}` : ""}]`;
  return value.stability === "stable" ? " [stable]" : "";
};

export function llmsText(origin: string, options: { full?: boolean } = {}) {
  const cacheKey = `${options.full ? "full" : "short"} ${origin}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const operations = referenceOperations();
  const docs = `${origin}/documentation/apis/firstmate`;
  const areas = new Map<string, typeof operations>();
  for (const operation of operations) areas.set(operation.area, [...(areas.get(operation.area) || []), operation]);
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const text = [
    "# FirstMate API",
    "",
    "> FirstMate runs home-improvement and trades businesses: projects, contacts and leads, schedules, documents, materials, assignees, payments, payroll and more. The FirstMate API lets an agent or a program use FirstMate as one person in one organization, with exactly that person's permissions. It is an MCP server and a plain HTTP API over the same operations.",
    "",
    "Every call acts as the person who made the key. A connection can never do more than that person can do in FirstMate, and revoking the key, the person's role or the organization's API switch stops it at the next call.",
    "",
    "## Connect",
    "",
    `- MCP endpoint (Streamable HTTP, JSON responses, no sessions): ${origin}/v1/api/mcp`,
    "- Authentication: OAuth (the client opens FirstMate in the person's browser and they choose Allow), or a key sent as `Authorization: Bearer fmpk_...`. A person makes a key in FirstMate under Settings > Connections > API & agents. Keys are shown once; keep them out of committed files.",
    "- A key's scope is `read` or `read_write`. A `read` key can read and search but runs no action that changes anything.",
    `- To install the server in an agent, follow ${origin}/v1/api/install.md: the exact command for each client. Clients that support it sign in with OAuth (the person approves in their browser); otherwise send a key.`,
    `- Setup for Claude Code, Claude Desktop, Codex, Cursor, Antigravity, ChatGPT and plain HTTP: ${docs}/connect.html`,
    "",
    "## How to work (the tool loop)",
    "",
    MCP_INSTRUCTIONS,
    "",
    "## MCP tools",
    "",
    ...MCP_TOOLS.map((tool) => `- ${tool.name}${tool.readOnly ? "" : " (changes data)"}: ${line(tool.description)}`),
    "",
    "## HTTP",
    "",
    `Base: ${origin}/v1/api. Every route takes the same bearer key. Errors are JSON: { "ok": false, "error": "<code>", "message": "<sentence>" }.`,
    "",
    "- GET /catalog?q=words&kind=data|action&available=1: what this connection can see, with availability",
    "- GET /operations/{data|action}/{id}?version=: one operation's schemas and availability",
    "- POST /data/read { id, target?, args?, version? }: read one data export",
    "- POST /data/list { id, target?, args?, limit?, cursor? }: page through a listable export; the result has items and, when there are more, nextCursor (send it back as cursor)",
    "- A read or list that reaches the operation answers ok: true with result.status ready, missing, pending, denied or error (with code and message); only a malformed request, a bad key or a refused action answers ok: false with an HTTP error.",
    "- POST /actions/invoke { action, input, target?, version? } with header Idempotency-Key: run an action",
    "- Example, sending FirstMate an idea, a problem or a question for the person: POST /actions/invoke { \"action\": \"product-requests.submit\", \"input\": { \"type\": \"idea\", \"title\": \"QR code on invoices\", \"text\": \"Print a QR code on invoices that opens the payment page.\" } }",
    "- GET /how-tos?q=, GET /how-tos/{id}: checked recipes for multi-step business tasks",
    "- Targets: organization scope is the default; project data needs { \"scope\": \"project\", \"projectId\": \"...\" }.",
    "- Rate limit: 180 calls a minute per connection.",
    "",
    "## Availability",
    "",
    "Each operation is available, read_only (the key or role cannot make changes), restricted (off for connected agents until FirstMate support turns it on for the organization) or not_permitted (the person's role does not allow it). Restricted today: sending texts, emails, calls and messages; sending documents for signature; every change to payments and payroll. Tell the person when something is unavailable; never work around it. Reads follow the person: an agent reads everything its person may read (pay rates need the Manage payroll permission). Passwords, secrets, tokens and card or bank account numbers are never returned.",
    "",
    "## Versions",
    "",
    "Operations are versioned (id@version). Without a version you get the newest stable version, or the newest version when none is stable. A stable version never changes incompatibly; a deprecated one keeps working until its sunset date (at least 6 months out) and names its replacement.",
    "",
    "## Docs",
    "",
    `- [Overview](${docs}/index.html): what the API is`,
    `- [Install the MCP server](${docs}/install.html): the command for each client ([as Markdown](${origin}/v1/api/install.md))`,
    `- [Connect your agent](${docs}/connect.html): setup for each client`,
    `- [Keys and permissions](${docs}/keys.html)`,
    `- [What agents cannot do](${docs}/limits.html)`,
    `- [Calling the API directly](${docs}/http.html)`,
    `- [Versions and deprecation](${docs}/versions.html)`,
    `- [Operation reference](${docs}/reference.html)`,
    `- [Changelog](${docs}/changelog.html)`,
    `- [Reference as JSON](${origin}/v1/api/reference): every operation with schemas; ?summary=1 for ids and descriptions only`,
    "",
    ...(options.full ? [
      "## Operations",
      "",
      `${operations.length} operations. Descriptions only; call firstmate_describe (or GET /operations/...) for schemas. [restricted] means off for connected agents; [stable] versions never change incompatibly; everything else is beta.`,
      "",
      ...[...areas.entries()].flatMap(([area, entries]) => [
        `### ${area}`,
        "",
        ...entries.map((entry) => `- ${entry.kind} ${entry.id}${entry.effect === "read" ? "" : ` (${entry.effect})`}${entry.exposure === "restricted" ? " [restricted]" : ""}${stabilityTag(entry.lifecycle)}: ${line(entry.description) || "No description yet."}`),
        ""
      ])
    ] : [
      "## Operations",
      "",
      `${operations.length} operations in ${areas.size} areas. Find what you need with firstmate_search (or GET /catalog?q=...), which also says what this connection may use. Every operation with its description: ${origin}/v1/api/llms-full.txt`,
      "",
      ...[...areas.entries()].map(([area, entries]) => `- ${area} (${entries.length}): ${entries.slice(0, 4).map((entry) => entry.id).join(", ")}${entries.length > 4 ? ", ..." : ""}`),
      ""
    ])
  ].join("\n");
  if (cache.size < 16) cache.set(cacheKey, text);
  return text;
}
