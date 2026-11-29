# AI usage: what each organization's AI calls cost us

Internal only. Every call the server makes to an AI provider (OpenAI, Gemini) is one row in the AI usage ledger,
with what was sent and returned and who it was for. Platform administrators read it as a report of cost by
organization, person, app, purpose, model and modality over any time range. It is never shown to an organization
and is not billing: [platform billing](platform-billing.md) meters still read `agent_runs` and
`chat_ai_usage_events`, which stay as they are.

Code: `public/v1/ai-usage/` (context, ledger, prices, report, api). Tests: `tests/ai-usage.test.ts`.

## What is recorded

One row in `platform_ai_usage_events` (store `platform-ai-usage`) per provider call, failed calls included:

- **provider, endpoint, model**: the model the provider reports (`gpt-5.6-luna-2026-07-09`), else the one requested.
- **tokens**: input (all of it, cached and every modality included), cached input, the audio and image parts of the
  input, output (reasoning included), reasoning, and the audio and image parts of the output.
- **media in the request**: pictures, files (PDFs) and audio clips, audio seconds, and `units` for things priced per
  item (an embedded picture, a voice session).
- **modality**: `text`, `image`, `audio`, `file` or a combination (`text+image`), from the counts above.
- **ok, status, duration_ms**, and `estimated` when the provider returned no usage.
- **attribution**: `organization_id`, `user_id`, `app`, `purpose`, `route`.

Rows are append-only and written in batches about a second after the call, outside any transaction the caller is in
(a rolled-back write still cost us the call). Recording never throws and never delays the call. A process that dies
loses at most its last second of rows.

## Where calls are recorded

- `src/openai/responses.ts` (`requestOpenAIResponse`), the shared OpenAI client. The agent runtime
  (`agents/runtime.ts`: the assistant and every other agent) and the server features (document and receipt extraction,
  photo descriptions, translation, pricebook generation, supplier price sheets, terminology, draft polish, lead email
  extraction, live chat suggestions, the internal data agent) all call it.
- Direct calls that record with `recordAiUsage` themselves: audio transcription (`audio-notes/transcription.ts`),
  structured audio (`audio-structure/processor.ts`, Chat Completions and Realtime), the weather summary
  (`weather/gemini.ts`), the measurement image edit (`firstmeasure/api.ts`), photo search embeddings
  (`media-search/embedder.ts`) and assistant voice sessions (`assistant/voice.ts`).

New code calls providers through `requestOpenAIResponse`, or records each call with `recordAiUsage`. A test fails on a
server file that names a provider's API host without recording.

## Attribution

Who a call is for is carried with the work (`ai-usage/context.ts`), not passed through every caller:

- **A request** opens a scope before its handler runs (a `preValidation` hook: after the body is parsed, so the handler
  stays in it) with its route and app. The app is the route's first segment after `/v1`, or the first two for
  `/v1/platform/...` and `/v1/internal/...` (`firstmeasure`, `platform/assistant`). When the request's session is read
  (`authContextFromRequest`) its organization and person are added.
- **The agent runtime** names the run's organization and person and the purpose `agent:<agent id>`.
- **Features** name their purpose (`receipt_extraction`, `media_description`) in the call's `usage` option.
- **Work with no request** (a worker task, an in-process queue) names its organization with
  `withAiUsage({ organization_id }, run)`. Photo descriptions, inbound lead emails and photo search indexing do. The
  indexer embeds each organization's pictures in their own call so each is charged its own.

A scope that names an organization ends the person: a queue drained inside someone's request charges the queued
organization, never the person who happened to be signed in. Calls with no organization (a background job nobody
attributed) show as `(none)` in the report; attribute them where they start.

## Prices are data

What a model costs is a config library entry of kind `ai_model_price`, one per model, id `<provider>:<model>`
(`openai:gpt-5.6-luna`): USD per million input, cached input and output tokens, optional audio and image token
rates, an optional long-context tier (`long_context.above_input_tokens`, for example OpenAI's 272k), a per-minute
audio rate and a per-unit rate, with `source` and `checked_on`. A name also covers its dated versions
(`gpt-4o-transcribe-2025-03-20`), never another model (`gpt-5.6-luna-mini`).

Cost is computed when the report is read, not stored, so correcting a price corrects every report. Change one on dev
with `node tools/config-library/cli.mjs get ai_model_price openai:gpt-5.6-sol --out p.json`, edit, and `put`. Calls of
a model with no entry are counted and listed under "No price for"; add the entry.

Known gaps:

- **Voice sessions** (`gpt-live-1`): the browser talks to the provider directly, so the server sees only that a session
  started. They are counted (one unit each) but not timed, and stay unpriced.
- **Photo search embeddings** return no usage: each picture is a unit (priced per picture), and search text is
  estimated at four characters a token (`estimated` = 1).
- Cached audio input is priced at the cached text rate.

## The report

`GET /v1/internal/ai-usage/report` is a page; `GET /v1/internal/ai-usage` is the same as JSON and
`GET /v1/internal/ai-usage/calls` lists the latest calls, each priced. All three are `{ staff: "admin" }` in
`internal/route-access.ts` (full staff administrators; see [request security](request-security.md)).

Query: `days` (default 30) or `from`/`to` (dates or ISO times), `group` (one to three of `organization`, `user`, `app`,
`purpose`, `model`, `modality`, `provider`, `endpoint`, `day`, `month`), and filters `organization_id`, `user_id`, `app`,
`purpose`, `model`, `modality`, `provider`, `endpoint`. On the page each grouped value links to the same report
filtered to it, so organization, then app, then purpose is three clicks.

Counts are summed in the database per group and model (and per long-context tier, the only price that depends on a
single call's size), then priced.
