import type { PlatformAuthContext } from "../platform/auth.js";
import { addDays, localDate } from "../assignees/availability.js";
import { hasPermission } from "../platform/auth.js";
import { doubleBookedItems, needsSomeone, readSchedule } from "./schedule.js";

/**
 * What is on this person's schedule right now, for the assistant's suggested questions
 * (docs/architecture/schedule-views.md, "The assistant"): a question about a double booking is offered while there is one.
 */
export async function scheduleFacts(ctx: PlatformAuthContext, now = Date.now()): Promise<Record<string, boolean>> {
  if (!hasPermission(ctx, "view_schedule")) return {};
  const schedule = await readSchedule(ctx, { include: ["waiting"], from: new Date(now).toISOString(), until: new Date(now + 8 * 86_400_000).toISOString() });
  const on = (value: string) => localDate(Date.parse(value), schedule.timezone), tomorrow = addDays(localDate(now, schedule.timezone), 1);
  const open = schedule.items.filter((item) => item.start && !item.done), then = open.filter((item) => on(item.start) <= tomorrow && on(new Date(Date.parse(item.end || item.start) - 1).toISOString()) >= tomorrow);
  const twice = doubleBookedItems(open), twiceTomorrow = doubleBookedItems(then);
  return {
    can_change: schedule.can_edit, anything_tomorrow: then.length > 0, several_visits_tomorrow: then.filter((item) => item.kind === "visit").length >= 3,
    double_booked_tomorrow: twiceTomorrow.length > 0, double_booked_this_week: twice.length > twiceTomorrow.length,
    nobody_tomorrow: then.some(needsSomeone), nobody_this_week: open.some((item) => needsSomeone(item) && !then.includes(item)), waiting: (schedule.waiting || []).length > 0
  };
}
