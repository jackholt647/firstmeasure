/* public/libraries/api-access/agent-setup.js
 *
 * FirstMateAgentSetup: the ready-to-paste setup for connecting each agent to the FirstMate API
 * (docs/architecture/api-access.md, "Documentation"). One module, so Settings › API & agents and the API documentation
 * show the same text. Works in the browser (window.FirstMateAgentSetup) and in Node (module.exports).
 *
 *   setups({ client, origin, key, name }) -> [{ id, client, title, primary, steps: [{ text, code, language }] }]
 *   mcpUrl(origin)                        -> origin + "/v1/api/mcp"
 *   installs({ origin })                  -> [{ id, title, who, steps, signIn, key }] the sign-in (OAuth) install for each
 *                                            client, for the install page and /v1/api/install.md; who is "agent" when an
 *                                            agent can run it, "person" when only the person can add it in an app
 *   cursorInstallLink(origin)             -> Cursor's MCP install deeplink (cursor://anysphere.cursor-deeplink/mcp/install)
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
 *
 * Install with sign-in (installs), checked 2026-12-15:
 *   Claude Code      claude mcp add --transport http NAME URL; claude mcp login NAME (OAuth cannot run in claude -p)
 *   Codex            codex mcp add NAME --url URL starts the OAuth sign-in itself; codex mcp login NAME later
 *                    (https://learn.chatgpt.com/docs/extend/mcp?surface=cli, codex-rs/cli/src/mcp_cmd.rs)
 *   Cursor           { url } alone signs in (dynamic client registration); deeplink config = base64 of the server object
 *   Antigravity      agy mcp add --type http NAME URL, or { serverUrl }; /mcp › Authenticate (https://antigravity.google/docs/mcp)
 *   Claude apps      customize › connectors › Add custom connector, sign-in automatic (support.claude.com 11175166)
 *   ChatGPT          Plugins › Add custom MCP server, OAuth (help.openai.com 12584461)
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
    setup_curl_3: 'Read your company’s name: this calls one tool, as an agent would.',
    setup_keep_secret: 'Keep the key private: anyone with it can act as you in FirstMate.',
    setup_chatgpt_2: 'ChatGPT cannot use a key. Add FirstMate as a custom MCP server in ChatGPT and sign in with FirstMate instead, or use the key with another agent or your own program.',
    install_claude_code_1: 'Run this in a terminal (or, as Claude Code, run it yourself). Add --scope user to use FirstMate in every project, or --scope project to share it in .mcp.json.',
    install_claude_code_sign_1: 'Run this, or type /mcp in Claude Code and choose firstmate › Authenticate. FirstMate opens in the browser; the person signs in and chooses Allow. Sign-in cannot finish inside claude -p.',
    install_codex_1: 'Run this in a terminal (or, as Codex, run it yourself). Codex finds FirstMate’s sign-in and opens it in the browser.',
    install_codex_sign_1: 'The person signs in to FirstMate and chooses Allow. If the browser did not open, or to sign in again later, run:',
    install_cursor_1: 'Add this to .cursor/mcp.json in the project (or ~/.cursor/mcp.json for every project). If the file already has mcpServers, add the firstmate entry to it. Or click Add to Cursor:',
    install_cursor_sign_1: 'Open Cursor Settings › MCP and sign in next to firstmate. FirstMate opens in the browser; the person signs in and chooses Allow.',
    install_antigravity_1: 'Run this in a terminal (or, as Antigravity, run it yourself):',
    install_antigravity_2: 'Or add this to ~/.gemini/config/mcp_config.json (every workspace) or .agents/mcp_config.json (one workspace):',
    install_antigravity_sign_1: 'In Antigravity type /mcp, choose firstmate (it shows Auth Needed) and Authenticate. The person signs in to FirstMate, chooses Allow, and pastes the code back if asked.',
    install_claude_app_1: 'On claude.ai or in Claude Desktop, open Customize › Connectors, choose Add, then Add custom connector. On Team and Enterprise plans an Owner adds it in Organization settings › Connectors.',
    install_claude_app_2: 'Name it FirstMate and paste this server URL. Leave sign-in on the automatic choice and choose Add.',
    install_claude_app_sign_1: 'Choose Connect next to FirstMate. FirstMate opens; sign in and choose Allow. Claude Code can also add it to the person’s claude.ai account with this command; they still choose Connect:',
    install_chatgpt_1: 'In ChatGPT open Plugins, choose Add custom MCP server, name it FirstMate and paste this server URL. (Older accounts: Settings › Apps › Create.) Custom servers need a plan that allows them.',
    install_chatgpt_2: 'Choose OAuth for authentication, accept the warning, and create it.',
    install_chatgpt_sign_1: 'Choose Connect. FirstMate opens; sign in and choose Allow.',
    install_other_1: 'Give your MCP client this URL with the Streamable HTTP (http) transport. A client that supports MCP sign-in finds FirstMate’s sign-in from the server’s first answer and opens it in the browser.',
    install_other_sign_1: 'The person signs in to FirstMate and chooses Allow. A client without MCP sign-in sends a key instead: Authorization: Bearer fmpk_...'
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
    const read = { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'firstmate_read', arguments: { id: 'organization.profile' } } };
    return [
      { text: T('setup_curl_1'), language: 'bash', code: `curl -sS ${url} \\\n${headers} \\\n  -d ${shellQuote(JSON.stringify(initialize))}` },
      { text: T('setup_curl_2'), language: 'bash', code: `curl -sS ${url} \\\n${headers} \\\n  -H "MCP-Protocol-Version: ${CURL_PROTOCOL_VERSION}" \\\n  -d ${shellQuote(JSON.stringify(list))}` },
      { text: T('setup_curl_3'), language: 'bash', code: `curl -sS ${url} \\\n${headers} \\\n  -H "MCP-Protocol-Version: ${CURL_PROTOCOL_VERSION}" \\\n  -d ${shellQuote(JSON.stringify(read))}` }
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
        { text: T('setup_chatgpt_2') }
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

  function base64(text) {
    if (typeof btoa === 'function') return btoa(unescape(encodeURIComponent(text)));
    return Buffer.from(text, 'utf8').toString('base64');
  }
  /** Cursor's install deeplink: `config` is the base64 of the server object alone; the name is its own parameter. */
  function cursorInstallLink(origin) {
    return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(base64(JSON.stringify({ url: mcpUrl(origin) })))}`;
  }

  /**
   * Install with sign-in: no key, the client signs in with FirstMate (OAuth) and the person approves in the browser.
   * `key` repeats the key setup from setups() for clients that also take one, so there is one copy of each snippet.
   */
  function installs(input) {
    const options = input || {};
    const url = mcpUrl(options.origin || (typeof window !== 'undefined' && window.location ? window.location.origin : ''));
    const keyed = {};
    for (const setup of setups({ client: 'other', origin: options.origin })) keyed[setup.id] = setup;
    const key = (id) => (keyed[id] ? keyed[id].steps : []);
    return [
      { id: 'claude-code', who: 'agent', title: T('setup_claude_code'),
        steps: [{ text: T('install_claude_code_1'), language: 'bash', code: `claude mcp add --transport http ${SERVER_NAME} ${url}` }],
        signIn: [{ text: T('install_claude_code_sign_1'), language: 'bash', code: `claude mcp login ${SERVER_NAME}` }],
        key: key('claude-code') },
      { id: 'codex', who: 'agent', title: T('setup_codex'),
        steps: [{ text: T('install_codex_1'), language: 'bash', code: `codex mcp add ${SERVER_NAME} --url ${url}` }],
        signIn: [{ text: T('install_codex_sign_1'), language: 'bash', code: `codex mcp login ${SERVER_NAME}` }],
        key: key('codex') },
      { id: 'cursor', who: 'agent', title: T('setup_cursor'),
        steps: [{ text: T('install_cursor_1'), language: 'json', code: json({ mcpServers: { [SERVER_NAME]: { url } } }), link: cursorInstallLink(options.origin) }],
        signIn: [{ text: T('install_cursor_sign_1') }],
        key: key('cursor') },
      { id: 'antigravity', who: 'agent', title: T('setup_antigravity'),
        steps: [
          { text: T('install_antigravity_1'), language: 'bash', code: `agy mcp add --type http ${SERVER_NAME} ${url}` },
          { text: T('install_antigravity_2'), language: 'json', code: json({ mcpServers: { [SERVER_NAME]: { serverUrl: url } } }) }
        ],
        signIn: [{ text: T('install_antigravity_sign_1') }],
        key: key('antigravity') },
      { id: 'claude-app', who: 'person', title: T('setup_claude_app'),
        steps: [{ text: T('install_claude_app_1') }, { text: T('install_claude_app_2'), language: 'text', code: url }],
        signIn: [{ text: T('install_claude_app_sign_1'), language: 'bash', code: `claude mcp add --web ${SERVER_NAME} ${url}` }],
        key: key('claude-app') },
      { id: 'chatgpt', who: 'person', title: T('setup_chatgpt'),
        steps: [{ text: T('install_chatgpt_1'), language: 'text', code: url }, { text: T('install_chatgpt_2') }],
        signIn: [{ text: T('install_chatgpt_sign_1') }],
        key: [] },
      { id: 'mcp', who: 'agent', title: T('setup_mcp_json'),
        steps: [{ text: T('install_other_1'), language: 'text', code: url }],
        signIn: [{ text: T('install_other_sign_1') }],
        key: key('mcp') }
    ];
  }

  return { setups, installs, mcpUrl, cursorInstallLink, KEY_PLACEHOLDER, SERVER_NAME, MCP_PATH, STRINGS, keepSecret: () => T('setup_keep_secret') };
});
