import type { HowToEntry } from "../types.js";

// The canvassing publication (docs/architecture/canvassing.md, "Publication"): canvassing/publication.ts.
// tests/canvassing.test.ts reads and writes through each data export and action named here.
export const workCanvassing: HowToEntry = {
  id: "work_canvassing",
  title: "Answer and act on door-to-door canvassing: knocks, territories, doors made leads",
  use_when: "The user asks about canvassing: who knocked the most, how many doors or conversations a rep had, drawing or assigning a territory, or turning a canvassed door into a lead.",
  keywords: ["canvassing", "door knocking", "knocks", "doors", "territory", "turf", "leaderboard", "canvasser", "door to door", "storm"],
  steps: [
    {
      title: "Who knocked the most this week",
      detail: "Read source {provider:\"canvassing\", export:\"knocks\", target:{scope:\"organization\", organizationId:\"<org>\"}, args:{from:\"<Monday, YYYY-MM-DD>\", through:\"<today, YYYY-MM-DD>\"}}. Each row is one knock: user_id and user_name, at, outcome_id and outcome_label, contact (a conversation happened), appointment (set at the door), door_id, territory_id, project_id. Count rows per user_id (or only rows with contact true for conversations), most first, naming each by user_name. Count from the rows; never estimate. A read gives at most 5,000 knocks: narrow with args.user_id or a shorter period.",
      refs: { data: ["canvassing.knocks"], tools: ["platform_read"] }
    },
    {
      title: "Draw or assign a territory",
      detail: "Read canvassing.territories first so a new one does not overlap an old one by mistake. Invoke canvassing.territory.save with no target.id to make one: {name, polygon:[[lat,lng],...] (at least 3 corners, in order around the area), kind:\"turf\" (where to knock) or \"no_knock\" (nobody knocks), color \"#rrggbb\", assignee_refs:[\"organization_user:<user id>\" or \"resource_group:<group id>\"], starts_on, ends_on}. To change one, pass its id as target.id and only the fields that change; status \"archived\" retires it. It needs Manage canvassing. Doors inside take the territory's id.",
      refs: { data: ["canvassing.territories"], actions: ["canvassing.territory.save"], tools: ["platform_read", "platform_invoke"] }
    },
    {
      title: "Make a door a lead",
      detail: "Find the door: read canvassing.doors with args.bbox \"south,west,north,east\" around the address, or args.territory_id, and match the address. Invoke canvassing.door.promote with target.id the door id, and optional summary (what the homeowner wants). It goes through the same intake as every lead, once per door: doing it again answers the same project. A door whose last outcome cannot become a lead is refused; pass force:true only when the person says so. The rep whose knock made it a lead fills the project's Canvasser field (assignments.canvasser), which canvasser pay reads.",
      refs: { data: ["canvassing.doors"], actions: ["canvassing.door.promote"], events: ["canvassing.door.promoted"], tools: ["platform_read", "platform_invoke"] }
    },
    {
      title: "Record a knock or fix a door",
      detail: "Only when the person asks you to log a knock for them: invoke canvassing.knock.record with outcome_id (an outcome id from Canvassing settings, such as not_home, not_interested, follow_up) and target.id the door, or door {lat, lng, address} to find or make it. It is recorded as the person. To change a door's notes, do-not-knock or revisit date, invoke canvassing.door.save with target.id; only the rep who added it or a canvassing manager may.",
      refs: { actions: ["canvassing.knock.record", "canvassing.door.save"], tools: ["platform_invoke"] }
    }
  ],
  notes: [
    "An appointment outcome is set by booking the appointment at the door in the Canvassing app, not by recording the outcome by hand.",
    "What happens after a knock (a follow-up to-do, telling the closer) is organization rules on canvassing.knock.recorded; change them in Settings › Automations, not here.",
    "Canvasser pay is pay rules over canvassing.knocks and the Canvasser field (sample plan Canvasser); see the how-to pay_for_project_role."
  ]
};
