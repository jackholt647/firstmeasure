import { publishRealtimeEvent } from "../platform/realtime.js";

/**
 * What App Studio tells open pages (docs/architecture/app-studio.md, "Live refresh"). These are platform events on
 * the one stream a page already holds (docs/architecture/realtime.md); they carry ids only, never code or data, so a
 * page that hears one still has to ask the gateway, which decides again what that person may have.
 *
 *   app-studio.app.<id>.head       the development files moved (a save, an assistant or outside agent's change, a restore)
 *   app-studio.app.<id>.published  the version everyone runs changed (0: taken down)
 *   app-studio.app.<id>.console    a development frame reported an error (to the person building, for the assistant to read)
 *   app-studio.turn.<thread>       an assistant turn's progress, to the person who started it
 */
const send = (organizationId: string, topic: string, payload: Record<string, unknown>, userIds?: string[]) =>
  publishRealtimeEvent({ organization_id: organizationId, topic, ...(userIds ? { user_ids: userIds } : {}), payload }).catch(() => null);

export function announceHead(organizationId: string, appId: string, head: string, by: "user" | "assistant" | "remote_agent" | "system", detail: Record<string, unknown> = {}) {
  return send(organizationId, `app-studio.app.${appId}.head`, { app_id: appId, head, by, ...detail });
}

export function announcePublished(organizationId: string, appId: string, version: number) {
  return send(organizationId, `app-studio.app.${appId}.published`, { app_id: appId, version });
}

export function announceTurn(organizationId: string, userId: string, threadId: string, payload: Record<string, unknown>) {
  return send(organizationId, `app-studio.turn.${threadId}`, { thread_id: threadId, ...payload }, [userId]);
}
