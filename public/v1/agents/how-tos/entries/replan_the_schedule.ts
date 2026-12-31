import type { HowToEntry } from "../types.js";

// The published schedule (docs/architecture/schedule-views.md), exercised in tests/schedule-changes.test.ts.
export const replanTheSchedule: HowToEntry = {
  id: "replan_the_schedule",
  title: "Rearrange the schedule: someone is away, rain, or jobs waiting for a date",
  use_when: "Several things on the schedule have to change together: \"Ana's out sick tomorrow, cover her visits\", \"rain Tuesday, slide everyone a day\", \"get everything that's waiting on the board\".",
  keywords: ["dispatch", "dispatcher", "reschedule", "sick", "day off", "cover", "weather", "double booked", "waiting", "unscheduled", "swap", "route", "calendar"],
  steps: [
    {
      title: "Read what is there",
      detail: "schedule.items for the days and people it is about, schedule.attention for what is already wrong, schedule.waiting for what has no date. Never ask the person for something these answer.",
      refs: { data: ["schedule.items", "schedule.attention", "schedule.waiting"], tools: ["assistant.get_schedule", "assistant.schedule_check", "assistant.schedule_waiting"] }
    },
    {
      title: "Find who or when",
      detail: "schedule.free_time gives who is free for that long and when, inside their hours; for whole days it gives the dates work can start on. Pass ignore_event_id for the item being moved.",
      refs: { data: ["schedule.free_time"], tools: ["assistant.schedule_free_time"] }
    },
    {
      title: "Work it out as one set of changes",
      detail: "Put everything in one schedule.changes.preview: the day off, the visits handed over, the jobs moved. What sits under a job and what is linked to it comes along by itself, so do not list it. When a day is lost, move all of theirs from that day on, or the first job lands on the next one. The answer has every item before and after, the warnings, and the problems that stop it.",
      refs: { actions: ["schedule.changes.preview"], tools: ["assistant.schedule_change"] }
    },
    {
      title: "Ask once, then save exactly that",
      detail: "Say what will change, what moves along and any warning in a sentence or two, and ask one question. On yes, save the plan (schedule.changes.apply with its plan_id). All of it is saved or none, and one undo takes all of it back.",
      refs: { actions: ["schedule.changes.apply", "schedule.changes.undo"], tools: ["assistant.schedule_save", "assistant.schedule_undo"] }
    }
  ],
  notes: [
    "A new appointment with a customer is booked in the booking window, not here.",
    "Work that is over is said to be finished with `finished: true`; that pays nobody and closes nothing.",
    "A locked item does not move, and a person or company set to refuse double booking refuses it: say so and offer another way."
  ]
};
