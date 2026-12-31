import type { HowToEntry } from "../types.js";

// Storms as published data (docs/architecture/weather.md, "Published data"): weather/storm_publication.ts.
// tests/weather-alerts.test.ts reads every export named here with the arguments it gives.
export const workHailStorm: HowToEntry = {
  id: "work_hail_storm",
  title: "Hail and storms: what was hit, whether a roof may be damaged, who to call, where to knock",
  use_when: "The user asks about hail, a storm or roof damage: which doors, houses or past customers were hit, whether a roof may be damaged, storm history at an address, or getting the team out after a storm.",
  capability: "weather.storms",
  keywords: ["storm", "hail", "weather", "damage", "last storm", "past customers", "territory from a storm", "insurance", "roof"],
  steps: [
    {
      title: "Find the storm",
      detail: "Read weather.storms with no area: the storms that hit this company's own doors, territories and past customers, newest first, each with its day, peak_in, place, doors_hit, customers_hit and territories. The last storm is the first row; a period is args.from and args.until, a size args.min_in. If it answers none, say so, then read again with an area (args.territory_id, args.project_id, or lat, lng and miles) to see storms nearby. known_from says how far back storms are known: never say there was no hail before it.",
      refs: { data: ["weather.storms"], tools: ["platform_read"] }
    },
    {
      title: "Show it",
      detail: "Where a storm fell is a picture: platform_show_widget weather.storm_map with day for one storm and territory_id, project_id or lat and lng for a place (without a place it opens on the last storm that hit the company). For one house, or each house of a contact, weather.house_storms with project_id, contact_id or address. Do not list in words what the widget shows.",
      refs: { data: ["weather.storms", "weather.house_history"], tools: ["platform_show_widget"] }
    },
    {
      title: "Whose houses it hit",
      detail: "Past customers: read weather.customers_hit with args.day (or from and until) and args.min_in; say total and with_phone as it gives them, and name the largest few with their size. Doors: read canvassing.doors with args.storm the storm's day; for a period, take the days from weather.storms (args.from) and read each day that has doors_hit. One house, at any address: weather.house_history with args.address, project_id, contact_id or door_id.",
      refs: { data: ["weather.customers_hit", "weather.house_history", "canvassing.doors"], tools: ["platform_read"] }
    },
    {
      title: "Make a territory from it",
      detail: "Read weather.storms with args.day, args.outline true and, when they named a size, args.min_in. Add args.territory_id or an area only when they named a place. Each outline is one patch of hail, largest first. Read canvassing.territories so the new one does not repeat an old one, then invoke canvassing.territory.save with name (the place and the day, such as \"Fort Worth, May 3\"), kind \"turf\", color, and polygon exactly as the outline gives it. It needs Manage canvassing. One territory for the largest patch unless they ask for more. When the storm has to_knock, its whole outline is more than a team can knock: use to_knock instead without asking, and say its square miles and that it is the hardest-hit part.",
      refs: { data: ["weather.storms", "canvassing.territories"], actions: ["canvassing.territory.save"], tools: ["platform_read", "platform_invoke"] }
    },
    {
      title: "Get the team going",
      detail: "When they ask for it, give the territory to people with assignee_refs in canvassing.territory.save, or make past customers a call list as the how-to make_list_to_work does, from the project ids weather.customers_hit gives. Nothing is sent to a homeowner unless the person asks for it and has read the words.",
      refs: { actions: ["canvassing.territory.save"], tools: ["platform_invoke"] }
    }
  ],
  notes: [
    "Sizes are estimated from radar. Say \"about 1.4 in\" and that a roof is worth a look; never that it is damaged. Asked whether a roof is damaged, read weather.house_history: what fell there is the reason to go and look.",
    "live true is a storm still being measured: its numbers can grow until the next morning.",
    "Canvassing managers are told by themselves when hail reaches damaging size on the company's places: an ordinary automation on weather.storm.hit, changed in Settings › Automations (who, and from what size)."
  ]
};
