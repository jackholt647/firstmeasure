/**
 * "Something the page shell shows may have changed": the notification bell and
 * the attention banners. The page reloads the list it shows when one of these
 * arrives (portal/scripts/topbar.js, libraries/platform-banners), instead of
 * asking every ten seconds. Both lists also depend on things no writer here
 * knows about (preferences, expiry times, provider status read on demand), so
 * the page keeps a slow read of its own; these events only make it prompt.
 *
 * Publishing never fails the write that caused it.
 */
export const NOTIFICATIONS_CHANGED_TOPIC = "notifications.changed";
export const ATTENTION_CHANGED_TOPIC = "attention.changed";

async function publish(orgId: string, topic: string, userIds?: readonly string[] | null) {
  if (!orgId) return;
  try {
    const { publishRealtimeEvent } = await import("./realtime.js");
    const ids = [...new Set((userIds || []).map(String).filter(Boolean))];
    await publishRealtimeEvent({ organization_id: orgId, topic, user_ids: ids.length ? ids : null, payload: {} });
  } catch { /* the page's slow read still finds the change */ }
}

/** A person's notification list changed (`userIds`), or one that anyone in the organization may see (omit them). */
export function publishNotificationsChanged(orgId: string, userIds?: readonly string[] | null) {
  return publish(orgId, NOTIFICATIONS_CHANGED_TOPIC, userIds);
}

/** The attention feed changed for these people, or for the organization. */
export function publishAttentionChanged(orgId: string, userIds?: readonly string[] | null) {
  return publish(orgId, ATTENTION_CHANGED_TOPIC, userIds);
}
