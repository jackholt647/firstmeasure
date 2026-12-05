import type { HowToEntry } from "../types.js";

// Driving the person's screen (docs/architecture/agent-navigation.md), exercised in tests/assistant-navigation.test.ts
// and tests/agent-navigation-browser.test.mjs.
export const takePersonSomewhere: HowToEntry = {
  id: "take_person_somewhere",
  title: "Take the person to a place in the app, or show them where a button is",
  use_when: "The user asks to go to an app, project, tab or tray (\"go to scheduling\", \"open the Smith job's photos\"), to do something \"in the tab\", or \"show me where\" a button is.",
  keywords: ["navigate", "go to", "route", "click through", "walk me through", "wait", "open", "take me", "show me where", "in the tab", "drive the screen", "spotlight", "minimize"],
  steps: [
    {
      title: "Decide whether to drive the screen at all",
      detail: "Drive the screen only when they asked to be somewhere or to see something in place. When they want a result (\"give me a materials list\"), answer in the reply; when it is better seen or picked from, use platform_show_widget. Never navigate unasked.",
      refs: { tools: ["platform_show_widget"] }
    },
    {
      title: "Find the place",
      detail: "Read ui_context.navigation: where (the app, the open project with its tab and tray, minimized projects), apps (only these exist for this person), project_tabs and trays of the open project. For another project, find its id with search_platform. For a button, use its slot id and item id.",
      refs: { tools: ["assistant.search_platform"] }
    },
    {
      title: "Navigate",
      detail: "Call platform_navigate with target { app } for an app, { project_id, tab?, tray? } for a project (tab alone means the open project), or { focus: { slot, item_id } } to point at a button, which also opens the slot's app. Several places in a row (\"go to Financials, then Stats, then back here\") are one call with steps [{ target, wait_ms? }] in order: one route, one 'Go there'. pace 'walk' (at least 1 s between clicks) when they asked to be clicked through or for several places; 'jump' when they only want to be there. \"Wait 3 seconds\" is wait_ms 3000 on that step. A refusal (app_unavailable, tab_unavailable, project_not_found, with the step it was on) says why: tell the person, do not try another way in.",
      refs: { tools: ["assistant.platform_navigate"] }
    },
    {
      title: "Do the work there, if asked",
      detail: "When they asked for something to be done in that place (\"build me a materials list in the tab\"), make it with the usual tools in the same turn so it shows where they are looking."
    },
    {
      title: "Say where you are taking them",
      detail: "Reply in present tense (\"Opening Scheduling…\"): the page plays the path as the reply arrives, highlighting each click. Next turn, ui_context.navigation.last says whether it arrived and why not."
    }
  ],
  notes: [
    "A project window in the way is minimized, never closed: the person can restore it from its bar.",
    "Navigating grants nothing; every app, project and tab still checks its own access."
  ]
};
