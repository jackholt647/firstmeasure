/* public/libraries/api-access/agent-setup.js
 *
 * FirstMateAgentSetup: the ready-to-paste setup for connecting each agent to the FirstMate API
 * (docs/architecture/api-access.md, "Documentation"). One module, so Settings › API & agents and the API documentation
 * show the same text. Works in the browser (window.FirstMateAgentSetup) and in Node (module.exports).
 *
 *   setups({ client, origin, key, name }) -> [{ id, client, title, primary, steps: [{ text, code, language }] }]
 *   mcpUrl(origin)                        -> origin + "/v1/api/mcp"
 *
 * `key` may be omitted (documentation): the placeholder KEY_PLACEHOLDER is used instead.
 *
 * Checked against each vendor's documentation on 2026-12-14; re-check when a client changes its configuration:
 *   Claude Code      https://code.claude.com/docs/en/mcp  (claude mcp add --transport http NAME URL --header "...")
 *   Claude apps      https://support.claude.com/en/articles/11175166  (custom connector, API key sent as Authorization: Bearer)
 *   Codex            https://learn.chatgpt.com/docs/extend/mcp?surface=cli  ([mcp_servers.NAME] url, http_headers)
 *   Cursor           .cursor/mcp.json or ~/.cursor/mcp.json  ({ url, headers })
 *   Antigravity      https://antigravity.google/docs/mcp  (~/.gemini/config/mcp_config.json, { serverUrl, headers })
 *   ChatGPT          https://developers.openai.com/api/docs/guides/developer-mode  (OAuth or no auth only: no key)
 *   curl             MCP Streamable HTTP, handshake era (initialize, then tools/list); server versions in api-access/mcp.ts
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FirstMateAgentSetup = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function () {
  'use strict';
  const NS = 'api-access';
  const KEY_PLACEHOLDER = 'fmpk_YOUR_KEY';
  const SERVER_NAME = 'firstmate';
  const MCP_PATH = '/v1/api/mcp';
  /** The MCP protocol version the curl example asks for; the server answers with one it supports (api-access/mcp.ts). */
  const CURL_PROTOCOL_VERSION = '2025-06-18';

  const STRINGS = {
    setup_claude_code: 'Claude Code',
    setup_claude_code_1: 'Run this in a terminal. Add --scope user to use FirstMate in every project.',
    setup_claude_app: 'Claude Desktop and claude.ai',
    setup_claude_app_1: 'In Claude, open Settings › Connectors and choose Add custom connector.',
    setup_claude_app_2: 'Name it FirstMate and paste this server address:',
    setup_claude_app_3: 'Under sign-in choose API key, paste your key, and send it as “Authorization: Bearer”.',
    setup_codex: 'Codex',
    setup_codex_1: 'Add this to ~/.codex/config.toml (or .codex/config.toml in a project), then restart Codex.',
    setup_cursor: 'Cursor',
    setup_cursor_1: 'Add this to ~/.cursor/mcp.json (every project) or .cursor/mcp.json (one project). If the file already has mcpServers, add the firstmate entry to it.',
    setup_antigravity: 'Antigravity',
    setup_antigravity_1: 'In Antigravity open the MCP servers panel, choose to edit the raw config (~/.gemini/config/mcp_config.json) and add this.',
    setup_chatgpt: 'ChatGPT',
    setup_chatgpt_1: 'ChatGPT cannot send a key yet: its custom connectors sign in with a “Connect” button, which FirstMate is adding. Until then, use the key with another agent, or with your own program as shown below.',
    setup_mcp_json: 'Any MCP client',
    setup_mcp_json_1: 'Most agents that speak MCP take a server address and a header. The address and header are:',
    setup_curl: 'Test with curl',
    setup_curl_1: 'Start a session. This should answer with FirstMate’s server details.',
    setup_curl_2: 'List the tools your agent will see.',
    setup_keep_secret: 'Keep the key private: anyone with it can act as you in FirstMate.'
  };
  function T(key, values) {
    const fallback = STRINGS[key] == null ? key : STRINGS[key];
    const language = typeof window !== 'undefined' ? window.PlatformLanguage : null;
    try { if (language && typeof language.text === 'function') return String(language.text(NS, key, fallback, values || {})); } catch (_) { /* English */ }
    return fallback;
  }
  const trimOrigin = (origin) => String(origin || '').replace(/\/+$/, '');
  const mcpUrl = (origin) => trimOrigin(origin) + MCP_PATH;
  const json = (value) => JSON.stringify(value, null, 2);
  const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

  function curlSteps(url, key) {
    const headers = `  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream"`;
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: CURL_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'curl', version: '1.0' } } };
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
    return [
      { text: T('setup_curl_1'), language: 'bash', code: `curl -sS ${url} \\\n${headers} \\\n  -d ${shellQuote(JSON.stringify(initialize))}` },
      { text: T('setup_curl_2'), language: 'bash', code: `curl -sS ${url} \\\n${headers} \\\n  -H "MCP-Protocol-Version: ${CURL_PROTOCOL_VERSION}" \\\n  -d ${shellQuote(JSON.stringify(list))}` }
    ];
  }

  /** Every setup, the chosen client's first and marked `primary`. */
  function setups(input) {
    const options = input || {};
    const client = String(options.client || 'other');
    const key = String(options.key || KEY_PLACEHOLDER);
    const url = mcpUrl(options.origin || (typeof window !== 'undefined' && window.location ? window.location.origin : ''));
    const bearer = `Bearer ${key}`;
    const all = [
      { id: 'claude-code', client: 'claude', title: T('setup_claude_code'), steps: [
        { text: T('setup_claude_code_1'), language: 'bash', code: `claude mcp add --transport http ${SERVER_NAME} ${url} \\\n  --header "Authorization: ${bearer}"` }
      ] },
      { id: 'claude-app', client: 'claude', title: T('setup_claude_app'), steps: [
        { text: T('setup_claude_app_1') },
        { text: T('setup_claude_app_2'), language: 'text', code: url },
        { text: T('setup_claude_app_3') }
      ] },
      { id: 'codex', client: 'codex', title: T('setup_codex'), steps: [
        { text: T('setup_codex_1'), language: 'toml', code: `[mcp_servers.${SERVER_NAME}]\nurl = "${url}"\nhttp_headers = { "Authorization" = "${bearer}" }` }
      ] },
      { id: 'cursor', client: 'cursor', title: T('setup_cursor'), steps: [
        { text: T('setup_cursor_1'), language: 'json', code: json({ mcpServers: { [SERVER_NAME]: { url, headers: { Authorization: bearer } } } }) }
      ] },
      { id: 'antigravity', client: 'antigravity', title: T('setup_antigravity'), steps: [
        { text: T('setup_antigravity_1'), language: 'json', code: json({ mcpServers: { [SERVER_NAME]: { serverUrl: url, headers: { Authorization: bearer } } } }) }
      ] },
      { id: 'chatgpt', client: 'chatgpt', title: T('setup_chatgpt'), steps: [
        { text: T('setup_chatgpt_1') }
      ] },
      { id: 'mcp', client: 'other', title: T('setup_mcp_json'), steps: [
        { text: T('setup_mcp_json_1'), language: 'text', code: `${url}\nAuthorization: ${bearer}` }
      ] },
      { id: 'curl', client: 'other', title: T('setup_curl'), steps: curlSteps(url, key) }
    ];
    const firstIndex = all.findIndex((setup) => setup.client === client);
    const primaryIndex = firstIndex >= 0 ? firstIndex : all.findIndex((setup) => setup.id === 'mcp');
    const ordered = [all[primaryIndex], ...all.filter((setup, index) => index !== primaryIndex && setup.client === client), ...all.filter((setup) => setup.client !== client && setup !== all[primaryIndex])];
    return ordered.map((setup, index) => ({ ...setup, primary: index === 0 }));
  }

  return { setups, mcpUrl, KEY_PLACEHOLDER, SERVER_NAME, MCP_PATH, STRINGS, keepSecret: () => T('setup_keep_secret') };
});
