import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `GET /v1/api/install.md`: how to install the FirstMate MCP server, written for an agent that was asked to install
 * it. The commands come from the one setup module the documentation and Settings › Connections › API & agents use
 * (`public/libraries/api-access/agent-setup.js`), so this text cannot drift from them. Built once per origin.
 */
type Step = { text: string; code?: string; language?: string; link?: string };
type Install = { id: string; title: string; who: "agent" | "person"; steps: Step[]; signIn: Step[]; key: Step[] };
type AgentSetup = {
  setups(input: { client: string; origin: string }): { id: string; steps: Step[] }[];
  installs(input: { origin: string }): Install[];
  mcpUrl(origin: string): string;
  cursorInstallLink(origin: string): string;
};

const require = createRequire(import.meta.url);
function loadAgentSetup(): AgentSetup {
  const candidates = [
    fileURLToPath(new URL("../../libraries/api-access/agent-setup.js", import.meta.url)),
    fileURLToPath(new URL("../../../libraries/api-access/agent-setup.js", import.meta.url)),
    path.resolve(process.cwd(), "../libraries/api-access/agent-setup.js"),
    path.resolve(process.cwd(), "public/libraries/api-access/agent-setup.js")
  ];
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try { return require(candidate) as AgentSetup; } catch (error) { lastError = error; }
  }
  throw new Error(`Unable to load public/libraries/api-access/agent-setup.js: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}
let agentSetup: AgentSetup | null = null;
const setupModule = () => (agentSetup ||= loadAgentSetup());

const cache = new Map<string, string>();

function steps(list: Step[]) {
  const out: string[] = [];
  list.forEach((step, index) => {
    out.push(`${index + 1}. ${step.text}`);
    if (step.code) out.push("", "```" + (step.language || "text"), step.code, "```", "");
    if (step.link) out.push(`   [Add to Cursor](${step.link}) (opens Cursor and asks the person to install it)`, "");
  });
  return out;
}

export function installMarkdown(origin: string) {
  const cached = cache.get(origin);
  if (cached) return cached;
  const setup = setupModule();
  const url = setup.mcpUrl(origin);
  const docs = `${origin}/documentation/apis/firstmate`;
  const installs = setup.installs({ origin });
  const byAgent = installs.filter((entry) => entry.who === "agent");
  const byPerson = installs.filter((entry) => entry.who === "person");
  const text = [
    "# Install the FirstMate MCP server",
    "",
    "> For an agent asked to install FirstMate. Run the command for the client you are running in, then ask the person to approve the connection. You cannot approve it for them.",
    "",
    `- Server URL: ${url}`,
    "- Transport: Streamable HTTP (in client settings: `http`, `streamable-http` or a plain `url`).",
    "- Server name: `firstmate`.",
    "- Sign-in: OAuth. The client opens FirstMate in the person's browser; they sign in, see what the agent may do, and choose Allow. No key is needed.",
    "- Or a key: the person makes one in FirstMate under Settings › Connections › API & agents and gives it to you; send it as `Authorization: Bearer fmpk_...`. Never guess, invent or reuse a key, and never write one into a file that is committed.",
    "- The connection acts as that person, with exactly their permissions in FirstMate. Connecting is always the person's choice.",
    "",
    "## Which client are you?",
    "",
    ...installs.map((entry) => `- ${entry.title}: ${entry.who === "agent" ? "you can add it yourself" : "the person adds it in the app; tell them the steps"} (#${entry.id})`),
    "",
    ...byAgent.flatMap((entry) => [
      `## ${entry.title} {#${entry.id}}`,
      "",
      ...steps(entry.steps),
      "",
      "Sign in:",
      "",
      ...steps(entry.signIn),
      "",
      ...(entry.key.length ? ["With a key instead (only if the person gives you one):", "", ...steps(entry.key), ...(entry.id === "claude-code" ? ["With a key, use the default (local) or user scope, never --scope project: project scope writes the key into .mcp.json, which is usually committed. To share a project setup, use the .mcp.json form that reads ${FIRSTMATE_API_KEY} from the environment: " + `${docs}/connect.html#client=claude-code`] : []), ""] : [])
    ]),
    ...byPerson.flatMap((entry) => [
      `## ${entry.title} {#${entry.id}}`,
      "",
      "An agent cannot add this connector. Give the person these steps:",
      "",
      ...steps([...entry.steps, ...entry.signIn]),
      "",
      ...(entry.key.length ? ["With a key instead:", "", ...steps(entry.key), ""] : [])
    ]),
    "## Check it works",
    "",
    "Once connected, call the `firstmate_read` tool with id `organization.profile` (the organization's id and name); the result names the company. If a tool answers 401, the sign-in was not finished or the key is wrong, expired or revoked.",
    "",
    "Your own session will not list a server added during it until the client restarts. To check at once, call the server over HTTP with a key (the person's key from Settings › Connections › API & agents; replace fmpk_YOUR_KEY):",
    "",
    ...steps(setup.setups({ client: "other", origin }).find((entry) => entry.id === "curl")?.steps || []),
    "",
    "## More",
    "",
    `- [Install page for people](${docs}/install.html)`,
    `- [Connect your agent](${docs}/connect.html): every client in detail, with troubleshooting`,
    `- [FirstMate API for agents](${origin}/v1/api/llms.txt): how to use the tools once connected`,
    `- [What agents cannot do](${docs}/limits.html)`,
    ""
  ].join("\n");
  if (cache.size < 16) cache.set(origin, text);
  return text;
}
