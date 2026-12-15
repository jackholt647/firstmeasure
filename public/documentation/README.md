# FirstMate API documentation

This directory is the deployable documentation tree for `/documentation/`: the FirstMate API (`apis/firstmate/`, for outside agents and programs) and the FirstMeasure customer API (`apis/firstmeasure/`). It is self-contained apart from the existing brand logo and font assets in `public/images` and `public/fonts`.

The FirstMate API pages render the operation reference, the restricted list, the agent tools and the changelog from the public `GET /v1/api/reference` (never hand-copied). The Connect page shows the same setup snippets as Settings › API & agents (`/libraries/api-access/agent-setup.js`, `window.FirstMateAgentSetup`); `apis/firstmate/setup-notes.js` adds only what the documentation says beyond them (keeping the key out of files, caveats, the REST tab), with the date and the client documentation each was checked against. Customer pages name no internal files or permission ids (a smoke test checks).

The FirstMeasure API explorer is intentionally restricted to `fmk_test_` keys. It targets the same-origin production API path, never persists the key, generates idempotency keys for report creation, polls sandbox report status, and downloads binary artifacts.

Run the documentation checks from the repository root:

```sh
node --check public/documentation/app.js
node --test public/documentation/tests/smoke.mjs
```

Deploy the entire `public/documentation` directory together. The public URL remains `https://app.1m8.ai/documentation/`.

