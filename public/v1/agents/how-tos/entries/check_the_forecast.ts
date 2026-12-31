import type { HowToEntry } from "../types.js";

// The forecast as published data (docs/architecture/weather.md, "Published data"): weather/forecast_publication.ts.
export const checkTheForecast: HowToEntry = {
  id: "check_the_forecast",
  title: "The forecast for scheduled work: asked now, watched every day, or used in an automation",
  use_when: "The user asks whether rain, wind, cold or heat gets in the way of work, or wants the weather checked by itself: every morning, before each job, or as part of an automation.",
  capability: "weather.forecast",
  keywords: ["forecast", "weather", "rain", "wind", "will it rain", "rain check", "weather automation", "check the weather every day", "bad weather", "work limits"],
  steps: [
    {
      title: "Find the work",
      detail: "Read schedule.items with args.from and args.until and no kinds. Work booked on a day is a job or a visit there, so asking for kinds job alone misses most of it: leave out only what is not done outdoors when they said so. Take each item's project_id, or its place (lat, lng) when it has none.",
      refs: { data: ["schedule.items"], tools: ["platform_read"] }
    },
    {
      title: "Read the forecast there",
      detail: "Read weather.forecast with args.project_ids, up to 100 in one read, and the same from and until; one place that is not a project is args.lat and args.lng. Match each item to its place and its own dates. The day's limits are the company's own rules for bad weather, each with its reason: use them unless they named another number (then rain_chance, gust_mph, high_f). A place or a day that is missing has no forecast: say so, never that the weather is good.",
      refs: { data: ["weather.forecast"], tools: ["platform_read"] }
    },
    {
      title: "Watch it by itself",
      detail: "For every day or every week, create_agent: a run reads the two sources above and tells the person. In its instructions write both reads as they are here, without kinds, how many days ahead, what counts as bad (the day's limits), and to name each item, its day and the reason. It tells only the person who made it. Nothing is moved, cancelled or sent to a customer unless the person asked for that.",
      refs: { tools: ["create_agent"], data: ["schedule.items", "weather.forecast"] }
    }
  ],
  notes: [
    "The forecast reaches about 7 days ahead in the United States and 9 elsewhere, so a job further out has none yet.",
    "Hail starts an ordinary automation by itself: the event weather.storm.hit, in Settings › Automations. There is no such event for the forecast; an ordinary rule on a schedule reads it with a program (scope.code.run.v1) that binds weather.forecast for one named place, or for the project the rule is about."
  ]
};
