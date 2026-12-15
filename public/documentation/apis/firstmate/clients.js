/*
 * How to connect each client to the FirstMate API, as plain data. The documentation's Connect page renders it, and
 * any other FirstMate page that shows setup steps can load this same file: it has no imports and sets
 * window.FirstMateClients. Each entry was checked against the client's own documentation on 2026-12-14
 * (the `source` link). Update the date and the entry together.
 *
 * snippet({ url, key }) returns blocks: { label, language, text }. `key` is a placeholder unless the reader
 * pasted their own key into the page; nothing here stores it.
 */
(function (root) {
  "use strict";

  const ENV = "FIRSTMATE_API_KEY";
  const shellEnv = (key) => [
    { label: "macOS or Linux", language: "sh", text: `export ${ENV}="${key}"` },
    { label: "Windows PowerShell", language: "powershell", text: `$env:${ENV} = "${key}"` }
  ];

  const clients = [
    {
      id: "claude-code",
      label: "Claude Code",
      auth: "key",
      checked: "2026-12-14",
      source: "https://code.claude.com/docs/en/mcp",
      steps: [
        "Run this command in a terminal. It adds FirstMate for you in every project.",
        "Start Claude Code and type /mcp to check that firstmate is connected.",
        "To share the setup with a team without sharing a key, commit the .mcp.json form instead and have each person set FIRSTMATE_API_KEY."
      ],
      snippet: ({ url, key }) => [
        { label: "Terminal", language: "sh", text: `claude mcp add --transport http --scope user firstmate ${url} \\\n  --header "Authorization: Bearer ${key}"` },
        { label: ".mcp.json in a project (key from the environment)", language: "json", text: JSON.stringify({ mcpServers: { firstmate: { type: "http", url, headers: { Authorization: "Bearer ${" + ENV + "}" } } } }, null, 2) },
        ...shellEnv(key)
      ]
    },
    {
      id: "claude-app",
      label: "Claude Desktop and claude.ai",
      auth: "key",
      checked: "2026-12-14",
      source: "https://claude.com/docs/connectors/custom/remote-mcp",
      steps: [
        "In Claude, open Customize, then Connectors, then Add, then Add custom connector. On a Team or Enterprise plan an Owner does this in Organization settings, then Connectors.",
        "Name it FirstMate and paste the server URL below.",
        "For sign-in, choose API key, send it as Authorization: Bearer, and paste your key. If you only see Request headers, add an authorization header with the value shown below.",
        "Save. The connector works in claude.ai, Claude Desktop and the Claude mobile apps.",
        "On Team and Enterprise plans everyone in the workspace shares the key the Owner entered, so every member acts as that person. Use a personal plan, or wait for Connect with FirstMate sign-in, if that is not what you want.",
        "A saved key cannot be edited. To change it, remove the connector and add it again."
      ],
      snippet: ({ url, key }) => [
        { label: "Server URL", language: "text", text: url },
        { label: "API key", language: "text", text: key },
        { label: "Or, as a request header", language: "text", text: `authorization: Bearer ${key}` }
      ]
    },
    {
      id: "codex",
      label: "Codex",
      auth: "key",
      checked: "2026-12-14",
      source: "https://developers.openai.com/codex/mcp",
      steps: [
        "Set FIRSTMATE_API_KEY in the shell that starts Codex. Codex reads the key from it, so it is never written to a file.",
        "Add the server with the command, or put the lines in ~/.codex/config.toml.",
        "Start Codex and type /mcp to check that firstmate is listed."
      ],
      snippet: ({ url, key }) => [
        ...shellEnv(key),
        { label: "Terminal", language: "sh", text: `codex mcp add firstmate --url ${url} --bearer-token-env-var ${ENV}` },
        { label: "~/.codex/config.toml", language: "toml", text: `[mcp_servers.firstmate]\nurl = "${url}"\nbearer_token_env_var = "${ENV}"` }
      ]
    },
    {
      id: "cursor",
      label: "Cursor",
      auth: "key",
      checked: "2026-12-14",
      source: "https://cursor.com/docs/context/mcp",
      steps: [
        "Open ~/.cursor/mcp.json (every project) or .cursor/mcp.json (one project) and add the firstmate entry.",
        "Set FIRSTMATE_API_KEY before you start Cursor. Cursor fills in ${env:FIRSTMATE_API_KEY} from it.",
        "Open Cursor Settings, then MCP, and check that firstmate shows its tools."
      ],
      snippet: ({ url, key }) => [
        { label: "~/.cursor/mcp.json", language: "json", text: JSON.stringify({ mcpServers: { firstmate: { url, headers: { Authorization: "Bearer ${env:" + ENV + "}" } } } }, null, 2) },
        ...shellEnv(key)
      ]
    },
    {
      id: "antigravity",
      label: "Antigravity",
      auth: "key",
      checked: "2026-12-14",
      source: "https://antigravity.google/docs/mcp",
      steps: [
        "In the agent side panel, open the … menu, then MCP Servers, then Manage MCP Servers, then View raw config.",
        "Add the firstmate entry and save. Antigravity uses serverUrl for a remote server.",
        "Antigravity has no way to read the key from the environment for a remote server, so the key is stored in this file. Keep the file out of any repository."
      ],
      snippet: ({ url, key }) => [
        { label: "mcp_config.json", language: "json", text: JSON.stringify({ mcpServers: { firstmate: { serverUrl: url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2) }
      ]
    },
    {
      id: "chatgpt",
      label: "ChatGPT",
      auth: "oauth",
      checked: "2026-12-14",
      source: "https://developers.openai.com/api/docs/guides/developer-mode",
      steps: [
        "ChatGPT connects to outside servers only with a sign-in (OAuth), not with a key.",
        "When Connect with FirstMate is available: in ChatGPT, open Plugins, choose +, then Add custom MCP server. Paste the server URL, choose OAuth, and sign in to FirstMate when asked.",
        "Until then, use ChatGPT's Codex, or another client on this page."
      ],
      snippet: ({ url }) => [
        { label: "Server URL", language: "text", text: url }
      ]
    },
    {
      id: "http",
      label: "Plain HTTP",
      auth: "key",
      checked: "2026-12-14",
      source: "",
      steps: [
        "Any program can call the API with an Authorization header. Keep the key on a server, never in a browser or an app you hand out.",
        "Search the catalog, read data, and run actions with an Idempotency-Key. Calling the API directly has every route."
      ],
      snippet: ({ url, key }) => {
        const base = url.replace(/\/mcp$/, "");
        return [
          { label: "Search the catalog", language: "sh", text: `curl "${base}/catalog?q=contacts" \\\n  -H "Authorization: Bearer ${key}"` },
          { label: "Read the company profile", language: "sh", text: `curl -X POST "${base}/data/read" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{ "id": "company-profile.profile" }'` },
          { label: "Or speak MCP over HTTP", language: "sh", text: `curl -X POST "${url}" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream" \\\n  -d '{ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }'` }
        ];
      }
    }
  ];

  root.FirstMateClients = { clients, envName: ENV, keyPlaceholder: "fmpk_YOUR_KEY" };
})(typeof window !== "undefined" ? window : globalThis);
