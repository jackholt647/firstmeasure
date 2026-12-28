import type { HowToEntry } from "../types.js";

// Communications (docs/architecture/global-assistant.md, "Communications"), exercised in tests/comms-agent-actions.test.ts
// and tests/comms-assistant.test.ts. Making a list from a CRM filter is make_list_to_work.
export const workCallList: HowToEntry = {
  id: "work_call_list",
  title: "Work a call list and record how each call went",
  use_when: "The user is making calls: \"who should I call next?\", \"open the next one\", \"I called the Smiths, left a voicemail\", \"call them back Thursday at 2\".",
  keywords: ["call list", "who to call", "next call", "dial", "log a call", "called", "voicemail", "no answer", "call back", "follow up", "outcome", "disposition", "my own phone"],
  steps: [
    {
      title: "See who is next",
      detail: "comms.callList.queue lists the call lists the user works with their waiting entries in order: ready ones can be called now, blocked ones say why (not due yet, asked not to be called). Name the next one and what the call is about.",
      refs: { actions: ["comms.callList.queue"] }
    },
    {
      title: "Open the call",
      detail: "comms_open_call with the entry_id opens the calling panel with the person in it. The user presses Call; you never dial and never say you have called anyone.",
      refs: { tools: ["assistant.comms_open_call"] }
    },
    {
      title: "Record a call they made on their own phone",
      detail: "comms.call.log with how it went, notes in the user's words and entry_id when it was on a list, so that entry is done. Calls made in the calling panel are recorded by the panel: do not log those again. Ask how it went if they did not say.",
      refs: { actions: ["comms.call.log"] }
    },
    {
      title: "Move or remove one",
      detail: "comms.callList.reschedule sets when an entry comes back; comms.callList.remove takes it off. comms.callList.add puts someone on a list.",
      refs: { actions: ["comms.callList.reschedule", "comms.callList.remove", "comms.callList.add"] }
    }
  ],
  notes: ["Someone who asked not to be called stays off: never look for another number for them."]
};
