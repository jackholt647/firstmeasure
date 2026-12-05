// Inbound mail is stored and answered with 202, then processed by the inbox drain (platform/webhook_inbox.ts).

/**
 * Send one inbound mail request and drain the inbox. `queued` is the route's answer; `outcome` is what
 * processing produced, in the shape the route answered when it processed the mail inside the request
 * (`status` and `body`), or undefined when nothing was processed (a second delivery of a stored mail).
 */
export async function deliverInboundEmail(send: () => Promise<{ statusCode: number; body: string }>) {
  const inbox = await import("../../platform/webhook_inbox.js");
  const outcomes = new Map<string, unknown>();
  inbox.setWebhookInboxResultListenerForTests((row, result) => outcomes.set(row.event_id, result));
  try {
    const response = await send();
    const queued = response.body ? JSON.parse(response.body) : null;
    await (await import("../../email/api.js")).drainInboundEmailInbox();
    return { response, queued, outcome: outcomes.get(String(queued?.event_id)) as { status: number; body: any } | undefined };
  } finally {
    inbox.setWebhookInboxResultListenerForTests(null);
  }
}
