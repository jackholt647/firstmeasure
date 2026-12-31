// Platform automation runs separately from FirstMeasure report workers and HTTP replicas.
// Import configuration only after selecting the process role.
process.env.PLATFORM_PROCESS_ROLE = "worker";

const [{ default: Fastify }, { env }, { runPlatformTask }] = await Promise.all([
  import("fastify"), import("./config/env.js"), import("../platform/worker_tasks.js")
]);
const { validateRuntimeTopology, inspectRuntimeReadiness } = await import("./runtime_health.js");
validateRuntimeTopology();
const readiness = await inspectRuntimeReadiness({ fresh: true });
if (!readiness.ok) throw new Error(`Platform worker dependencies are unavailable: ${readiness.error || "readiness check failed"}`);

// Initialize shared core schemas before a platform transaction borrows the
// bounded pool. This also works with one connection per process.
const { isFirstMeasurePostgresEnabled } = await import("./database/postgres.js");
if (isFirstMeasurePostgresEnabled()) {
  const { ensurePostgresPlatformStorage } = await import("../platform/storage_postgres.js");
  await ensurePostgresPlatformStorage();
}
const app = Fastify({ logger: { level: env.logLevel } });
// Development: defaults come from the live config library store (docs/architecture/config-library.md).
await (await import("../config-library/library.js")).startLibrarySync().catch((error) => app.log.warn({ err: error }, "Config library sync did not start; serving the snapshot."));
const [work, payroll, channels, agents, appointments, stats, sms, calls] = await Promise.all([
  import("../work/scheduler.js"), import("../payroll/service.js"), import("../channels/service.js"),
  import("../channels/agent.js"), import("../appointments/service.js"), import("../stats/sync.js"),
  import("../messaging/delivery_worker.js"), import("../comms/calls/worker.js")
]);
// Voice and SMS already have item-level durable claims; their short polling loops
// remain responsive while reporting or an automation is doing longer work.
await Promise.all([import("../assistant/agent/definition.js"), import("../stats/agent/definition.js"), import("../scopes/agent/definition.js"), import("../insights/definition.js")]);
calls.startCallWorker(app);
sms.startSmsDeliveryWorker();
// Work events are claimed per event too (work/storage.ts claimEvents): every worker process drains the queue
// itself, beside the single-owner `work-scheduler` task that emits what is due.
const workEvents = await import("../work/engine.js");
workEvents.startWorkEventWorker();

const jobs: Array<{ name: string; interval: number; run: () => Promise<unknown> }> = [
  { name: 'integration-sync', interval: 5000, run: async () => (await import('../integrations/jobs.js')).integrationSyncTick() },
  { name: 'integration-leads', interval: 5000, run: async () => (await import('../integrations/jobs.js')).integrationLeadTick() },
  { name: 'integrations', interval: 5000, run: async () => (await import('../integrations/jobs.js')).integrationTick() },
  { name: 'integration-descriptions', interval: 60000, run: async () => (await import('../integrations/summaries.js')).summaryTick() },
  // Host adapters with their own lanes (integrations/jobs.ts startIntegrationScheduler runs them outside a cluster).
  { name: 'google-ads', interval: 60000, run: async () => (await import('../integrations/google-ads.js')).googleAdsTick() },
  { name: 'google-calendar', interval: 30000, run: async () => (await import('../integrations/google-calendar.js')).googleCalendarTick() },
  { name: 'outlook-calendar', interval: 30000, run: async () => (await import('../integrations/outlook-calendar.js')).outlookCalendarTick() },
  { name: 'apple-calendar', interval: 30000, run: async () => (await import('../integrations/apple-calendar.js')).appleCalendarTick() },
  { name: 'quickbooks', interval: 30000, run: async () => (await import('../integrations/quickbooks/sync.js')).quickbooksTick() },
  { name: "collaboration-events", interval: 5000, run: async () => { const events=await import("../collaboration/events.js");events.registerCollaborationEvents();await events.drainCollaborationEvents(); } },
  { name: "collaboration-payments", interval: 15000, run: async () => (await import("../collaboration/payments.js")).reconcilePartnerPayments() },
  { name: "collaboration-contacts", interval: 15000, run: async () => (await import("../collaboration/service.js")).repairCollaborationContacts() },
  { name: "notification-delivery", interval: 2000, run: async () => (await import("../platform/notifications/delivery.js")).drainNotifications() },
  // Lanes that HTTP processes run themselves outside a cluster (platform/runtime.ts platformTimersRunOnWorker).
  { name: "platform-heartbeat", interval: 10000, run: async () => (await import("../platform/api.js")).runPlatformHeartbeatOnce(app.log) },
  { name: "signing-outbox", interval: 10000, run: async () => (await import("../documents/signing/service.js")).drainSigningOutbox() },
  { name: "assistant-agents", interval: 15000, run: async () => { if (String(env.openaiApiKey || "").trim() && process.env.ASSISTANT_AGENT_LANE_DISABLED !== "1") await (await import("../assistant/agent/agents.js")).runAssistantAgentLane(); } },
  { name: "payments-autopay", interval: 3600000, run: async () => { if (process.env.PAYMENT_AUTOPAY_DISABLED !== "1") await (await import("../payments/autopay.js")).runAutopayTick(); } },
  // Payments and payouts compared with the processor's own lists, for notices that never came (payments/provider_reconcile.ts).
  { name: "payments-provider-reconcile", interval: 3600000, run: async () => { const failed = await (await import("../payments/provider_reconcile.js")).runProviderReconcileTick(); if (failed.length) app.log.warn({ failed }, "Some merchant accounts could not be compared with the processor"); } },
  // Stored provider events (platform/webhook_inbox.ts): HTTP processes store and answer, these process. The
  // interval is under the 1 s tick so each runs every tick: an inbound text or a payment event waits about a second.
  { name: "webhook-inbox-telnyx", interval: 500, run: async () => (await import("../messaging/telnyx_webhooks.js")).drainTelnyxWebhookInbox() },
  { name: "webhook-inbox-forward", interval: 500, run: async () => (await import("../payments/webhooks_forward.js")).drainForwardWebhookInbox() },
  { name: "webhook-inbox-impact", interval: 500, run: async () => (await import("../financing/notices.js")).drainImpactInbox() },
  { name: "webhook-inbox-email", interval: 500, run: async () => (await import("../email/api.js")).drainInboundEmailInbox() },
  // Loans Impact changed lately, in case a notice never came (financing/notices.ts); nothing without its API credentials.
  { name: "financing-notices-poll", interval: 3600000, run: async () => (await import("../financing/notices.js")).pollImpactActions() },
  { name: "platform-billing", interval: 3600000, run: async () => (await import("../platform-billing/metering.js")).sweepBilling() },
  // Projects with an address and no point yet (projects/location.ts); the first run after a start fills in old ones.
  { name: "project-locations", interval: 3600000, run: async () => (await import("../projects/location.js")).sweepProjectLocations() },
  // Unsent documents made before they pinned their theme and branding versions (documents/style-pins.ts), pinned once.
  { name: "document-style-pins", interval: 86400000, run: async () => { const totals = await (await import("../documents/style-pins.js")).sweepUnpinnedDocuments(); if (totals.failed) app.log.warn({ totals }, "Some documents could not be pinned to their theme"); } },
  { name: "assignee-tracking-retention", interval: 86400000, run: async () => (await import("../assignee-tracking/service.js")).purgeExpiredTracking() },
  // Drives of shifts that closed lately, snapped to roads once and stored (assignee-tracking/snap.ts).
  { name: "assignee-tracking-snap", interval: 600000, run: async () => (await import("../assignee-tracking/snap.js")).snapRecentShifts() },
  { name: "session-replay-archive", interval: 3600000, run: async () => (await import("../session-replay/archive.js")).runScheduledReplayArchive() },
  { name: "payroll-outbox", interval: 2000, run: () => payroll.drainPayrollWorkEvents() },
  { name: "work-scheduler", interval: 5000, run: () => work.runWorkSchedulerTick() },
  { name: "scheduled-messages", interval: 15000, run: () => channels.deliverAllDueScheduledMessages() },
  { name: "appointment-confirmations", interval: 60000, run: () => appointments.runConfirmationTick() },
  { name: "reporting", interval: 10000, run: () => stats.runStatsSchedulerTick() },
  { name: "agent-jobs", interval: 1000, run: () => agents.drainChannelAgentJobs() },
  { name: "agent-awaits", interval: 60000, run: () => agents.sweepAgentAwaits() },
  { name: "agent-schedules", interval: 60000, run: () => agents.sweepAgentSchedules() },
  // Photo search index (docs/architecture/media-search.md): new and changed photos within seconds.
  { name: "media-search-index", interval: 10000, run: async () => (await import("../media-search/indexer.js")).indexMediaTick({ log: (message, detail) => app.log.warn({ detail }, message) }) },
  // What presentations did, added up for the days that changed (documents/modules/presentation-activity-totals.ts).
  { name: "presentation-activity-totals", interval: 10000, run: async () => (await import("../documents/modules/presentation-activity-totals.js")).makeActivityTotals() },
  { name: "presentation-activity-retention", interval: 3600000, run: async () => (await import("../documents/modules/presentation-activity-totals.js")).purgeActivity() },
  // Storms (docs/architecture/weather.md): the day that is going on every half hour, history when there is nothing newer.
  { name: "weather-storms", interval: 60000, run: async () => (await import("../weather/ingest.js")).weatherTick({ log: (message, detail) => app.log.warn({ detail }, message) }) },
  { name: "session-replay-index", interval: 60000, run: async () => (await import("../session-replay/insights/jobs.js")).indexPendingReplaySessions({ log: (message, error) => app.log.warn({ error }, message) }) }
];
let stopping = false;
let lastTickAt = Date.now();
const active = new Map<string, Promise<unknown>>();
function tick() {
  if (stopping) return;
  lastTickAt = Date.now();
  // Small independent lanes: a long report rebuild cannot stop the work queue.
  for (const job of jobs) {
    if (active.has(job.name)) continue;
    const running = runPlatformTask(job.name, job.interval, () => job.run())
      .catch(error => app.log.error({ error, task: job.name }, "Platform task failed"))
      .finally(() => active.delete(job.name));
    active.set(job.name, running);
  }
}
app.get("/health/live", async (_request, reply) => {
  const ok = !stopping && Date.now() - lastTickAt < 30000;
  return reply.code(ok ? 200 : 503).send({ ok, role: "platform-worker", pid: process.pid });
});
app.get("/health/ready", async (_request, reply) => {
  const dependencies = await inspectRuntimeReadiness();
  const ok = !stopping && dependencies.ok && Date.now() - lastTickAt < 30000;
  return reply.code(ok ? 200 : 503).send({ ...dependencies, ok, role: "platform-worker", active_tasks: [...active.keys()] });
});
// The worker has no public application routes. Bind monitoring to loopback.
await app.listen({ host: "127.0.0.1", port: Number(process.env.PLATFORM_WORKER_PORT ?? 3122) });
const timer = setInterval(tick, 1000);
tick();
app.log.info({ pid: process.pid, tasks: jobs.map(job => job.name) }, "Dedicated platform worker is ready");
process.send?.({ type: "platform-worker-ready", address: app.server.address() });

function stop() {
  if (stopping) return;
  stopping = true; clearInterval(timer);
  void import("../config-library/library.js").then((library) => library.stopLibrarySync()).catch(() => undefined);
  const deadline = setTimeout(() => process.exit(1), 55000);
  deadline.unref();
  void (async () => {
    await Promise.allSettled([...active.values(), sms.stopSmsDeliveryWorker(), workEvents.stopWorkEventWorker(), app.close()]);
    await (await import("../platform/sql_store.js")).closeSqlStores();
    const { closePostgresPools } = await import("./database/postgres.js");
    await closePostgresPools();
    process.exit(0);
  })().catch(error => { app.log.error(error, "Platform worker shutdown failed"); process.exit(1); });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
process.on("message", message => { if ((message as { type?: string })?.type === "shutdown") stop(); });
