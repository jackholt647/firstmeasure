import type { HowToEntry } from "../types.js";

// Connecting an outside agent or program with a personal key (docs/architecture/api-access.md, "Credentials"); the page
// is Settings › API & agents (libraries/apps/settings/api-agents.js). Connecting is never pushed on anyone (Jack,
// 2026-12-14): this entry answers when the person asks, and the assistant never offers it unasked.
export const connectOutsideAgent: HowToEntry = {
  id: "connect_outside_agent",
  title: "Connect your own AI agent (Claude, Codex, Cursor, others) or program to FirstMate",
  use_when: "The user asks how to use FirstMate from Claude, ChatGPT, Codex, Cursor, Antigravity or another agent, for an API key, an MCP server, or how to connect their own program or script.",
  keywords: ["api", "api key", "mcp", "mcp server", "connector", "claude", "claude code", "chatgpt", "codex", "cursor", "antigravity", "agent", "integration", "developer", "token", "revoke key"],
  steps: [
    {
      title: "Explain what a connection is",
      detail: "The person makes a key in Settings › API & agents and pastes the setup it shows into their agent. The agent then acts as them, with their permissions and nothing more: it reads everything they may read, including transactions, pay and payroll when their role shows them (administrators read everything). A key is read only unless they choose \"Read and make changes\" (offered only when their role allows agents to make changes). It lasts 30 days to a year and can be revoked there at any time. The key is shown once."
    },
    {
      title: "Say what agents cannot do",
      detail: "Connected agents cannot send texts, emails or calls, cannot send documents for signature, and cannot take or refund payments or change payments and payroll. They never receive passwords, secrets, tokens, or card and bank account numbers. These are off for every agent; the person does them in FirstMate. ChatGPT cannot use a key yet (its connectors sign in with a Connect button, which is coming); Claude, Codex, Cursor, Antigravity and any MCP client can."
    },
    {
      title: "Show them the page, if they want to go there",
      detail: "When they ask to be taken there, call platform_navigate with target { settings: { section: \"api_access\" } } (the id in ui_context.navigation.settings). Administrators also have the view \"everyone\" there (Everyone's connections, to see and revoke anyone's). If the category is missing from ui_context.navigation.settings, the organization has the API turned off or Settings is not offered to them: say so and that an administrator can help. If the page says their role cannot connect agents, an administrator gives them the \"Connect agents and apps\" permission in People › Roles & access.",
      refs: { tools: ["assistant.platform_navigate"] }
    }
  ],
  notes: [
    "Never make, read or paste a key for the person: only they make one, in the page, and it is shown to them once.",
    "Do not suggest connecting an agent unless the person asked about it."
  ]
};
