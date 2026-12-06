/* public/libraries/platform-offline/contracts/core.js
 *
 * The core contract: routes the worker never saves, answers or queues, whatever an app contract says. Nothing
 * here belongs to one app. A pattern without a method covers every method.
 */
FMOffline.contracts.add({
  id: 'core',
  deny: [
    // Sign-in, sign-out, sessions and account switching: always the server's answer.
    '/v1/platform/auth/**',
    // The realtime stream and its poll fallback are never intercepted; nor is any other stream.
    '/v1/**/events/stream',
    '/v1/**/events/poll',
    '/v1/**/stream',
    '/v1/**/collab/**',
    // Payments: checkout, saved cards and processor data are never kept on the device. The one exception is below.
    '/v1/payments/**',
    '/v1/platform-billing/**',
    // Session replay: recorder chunks and the administrators' viewer.
    '/v1/session-replay/**',
    '/v1/platform/session-replay/**',
    // Assistant and agent conversations answer as they are generated.
    '/v1/assistant/**',
    '/v1/agents/**',
    // Offline's own endpoints: the asset manifest is the kill switch and must be the server's.
    '/v1/platform/offline/**',
    // Development tooling. (The config library's public reads, /v1/config-library/read/..., are saved: the app
    // reads its terminology and tab defaults from them at start.)
    '/v1/development/**'
  ],
  // The only exception to the payments deny (docs/architecture/offline.md, "Receipt photos"): a crew member's receipt
  // upload may be queued with its photo, because the photo is taken where there is no signal and is lost if it
  // cannot be kept. Only this POST: no payments read is saved, and no card, bank or processor data is kept. Which
  // uploads are queued is the crew contract's `crew.receipt.upload`; every other upload here passes through.
  allow: [
    'POST /v1/payments/organizations/:org/receipts'
  ]
});
