# FirstMate in the official MCP Registry (draft, not published)

`server.json` is the entry FirstMate would publish to the official MCP Registry
(registry.modelcontextprotocol.io, still in preview). Nothing has been submitted.
Publishing needs Jack's go-ahead.

Checked against the registry's documentation on 2026-12-15
(github.com/modelcontextprotocol/registry, `docs/modelcontextprotocol-io/`
`remote-servers.mdx`, `authentication.mdx`, `quickstart.mdx`, and the schema
named in `$schema`).

## What the entry says

- `name` is reverse DNS of a domain FirstMate controls: `ai.1m8/firstmate`
  proves control of `1m8.ai`. The registry checks the namespace, not the
  server URL.
- `description` is at most 100 characters (schema limit).
- `remotes` has one Streamable HTTP server and no `headers`: clients sign in
  with OAuth (FirstMate's protected resource metadata, dynamic client
  registration, PKCE), so the registry does not ask anyone for a key.
- The URL is the production placeholder `https://app.1m8.ai/v1/api/mcp`. It
  works only once the FirstMate API and its OAuth are released to production
  (production nginx also needs the OAuth well-known block; see
  `docs/architecture/api-access.md`, "OAuth").
- `version` is the entry's own version. Bump it for every republish (a version
  can be published once).

## What publishing needs

1. Production: the API, OAuth and the documentation live on `app.1m8.ai`.
2. Domain proof for `1m8.ai`, one of:
   - HTTP: serve `https://1m8.ai/.well-known/mcp-registry-auth` (the marketing
     site's host) containing `v=MCPv1; k=ed25519; p=<base64 public key>`, then
     `MCP_PRIVATE_KEY=<hex private key> mcp-publisher login http --domain 1m8.ai`.
   - DNS: a TXT record on the apex `1m8.ai` with the same
     `v=MCPv1; k=ed25519; p=<base64 public key>` value, then
     `mcp-publisher login dns --domain 1m8.ai --private-key <hex>`.
   The private key stays with whoever publishes; never commit it.
3. Jack's go-ahead, then from this folder: `mcp-publisher publish`.
4. Check: `curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=ai.1m8/firstmate"`.
