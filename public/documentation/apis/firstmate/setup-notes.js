/*
 * What the documentation adds to the shared setup snippets (window.FirstMateAgentSetup, the same text Settings ›
 * API & agents shows): ways to keep the key out of a file where the client allows it, caveats, and the plain REST
 * tab. Keyed by the shared setup's id. Checked against each client's documentation on 2026-12-14 (`source`).
 *
 * blocks({ url, key }) returns [{ label, language, text }].
 */
(function (root) {
  "use strict";

  const ENV = "FIRSTMATE_API_KEY";
  const shellEnv = (key) => [
    { label: "Set the key: macOS or Linux", language: "sh", text: `export ${ENV}="${key}"` },
    { label: "Set the key: Windows PowerShell", language: "powershell", text: `$env:${ENV} = "${key}"` }
  ];

  const notes = {
    "claude-code": {
      source: "https://code.claude.com/docs/en/mcp",
      notes: [
        "Start Claude Code and type /mcp to check that firstmate is connected.",
        "To share the setup with a team without sharing a key, commit a .mcp.json like the one below and have each person set FIRSTMATE_API_KEY."
      ],
      blocks: ({ url, key }) => [
        { label: ".mcp.json in a project (key read from the environment)", language: "json", text: JSON.stringify({ mcpServers: { firstmate: { type: "http", url, headers: { Authorization: "Bearer ${" + ENV + "}" } } } }, null, 2) },
        ...shellEnv(key)
      ]
    },
    "claude-app": {
      source: "https://claude.com/docs/connectors/custom/remote-mcp",
      notes: [
        "If you only see Request headers, choose No sign-in and add an authorization header whose value is Bearer followed by your key.",
        "The connector then works in claude.ai, Claude Desktop and the Claude mobile apps.",
        "On Team and Enterprise plans an Owner adds the connector in Organization settings, and every member then acts as the person whose key it is. Use a personal key only on a personal plan, or wait for Connect with FirstMate sign-in.",
        "A saved key cannot be edited. To change it, remove the connector and add it again."
      ],
      blocks: ({ key }) => [{ label: "Request header value", language: "text", text: `Bearer ${key}` }]
    },
    codex: {
      source: "https://developers.openai.com/codex/mcp",
      notes: [
        "Start Codex and type /mcp to check that firstmate is listed.",
        "To keep the key out of the file, let Codex read it from an environment variable instead:"
      ],
      blocks: ({ url, key }) => [
        { label: "~/.codex/config.toml (key read from the environment)", language: "toml", text: `[mcp_servers.firstmate]\nurl = "${url}"\nbearer_token_env_var = "${ENV}"` },
        { label: "Or add it from a terminal", language: "sh", text: `codex mcp add firstmate --url ${url} --bearer-token-env-var ${ENV}` },
        ...shellEnv(key)
      ]
    },
    cursor: {
      source: "https://cursor.com/docs/context/mcp",
      notes: [
        "Open Cursor Settings, then MCP, and check that firstmate shows its tools.",
        "To keep the key out of the file, Cursor can read it from an environment variable:"
      ],
      blocks: ({ url, key }) => [
        { label: "~/.cursor/mcp.json (key read from the environment)", language: "json", text: JSON.stringify({ mcpServers: { firstmate: { url, headers: { Authorization: "Bearer ${env:" + ENV + "}" } } } }, null, 2) },
        ...shellEnv(key)
      ]
    },
    antigravity: {
      source: "https://antigravity.google/docs/mcp",
      notes: [
        "To open the file: in the agent side panel open the … menu, then MCP Servers, then Manage MCP Servers, then View raw config.",
        "Antigravity cannot read the key from the environment for a remote server, so the key is stored in this file. Keep it out of any repository."
      ],
      blocks: () => []
    },
    chatgpt: {
      source: "https://developers.openai.com/api/docs/guides/developer-mode",
      notes: [
        "When Connect with FirstMate is available: in ChatGPT open Plugins, choose +, then Add custom MCP server, paste the server URL, choose OAuth, and sign in to FirstMate when asked."
      ],
      blocks: ({ url }) => [{ label: "Server URL", language: "text", text: url }]
    },
    mcp: { notes: [], blocks: () => [] },
    curl: { notes: ["The server answers JSON on POST only. It keeps no sessions, so each call stands on its own."], blocks: () => [] }
  };

  /** The REST routes, which the shared setup does not cover. */
  const rest = {
    id: "http",
    title: "Your own program (REST)",
    steps: [
      "Any program can call the API with the same key. Keep the key on a server, never in a web page or an app you hand out.",
      "Search the catalog, read data, and run actions with an Idempotency-Key. Calling the API directly lists every route."
    ],
    blocks: ({ url, key }) => {
      const base = url.replace(/\/mcp$/, "");
      return [
        { label: "Search the catalog", language: "sh", text: `curl "${base}/catalog?q=contacts" \\\n  -H "Authorization: Bearer ${key}"` },
        { label: "Read the company profile", language: "sh", text: `curl -X POST "${base}/data/read" \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{ "id": "company-profile.profile" }'` }
      ];
    }
  };

  root.FirstMateSetupNotes = { notes, rest, checked: "2026-12-14", envName: ENV };
})(typeof window !== "undefined" ? window : globalThis);
