import type { HowToEntry } from "../types.js";

// Communications (docs/architecture/global-assistant.md, "Communications"), exercised in tests/comms-agent-actions.test.ts
// and tests/comms-assistant.test.ts.
export const workUnansweredMessages: HowToEntry = {
  id: "work_unanswered_messages",
  title: "Work through messages that need a reply",
  use_when: "The user wants to know what is waiting in Communications, or to go through it together (\"what needs a reply?\", \"help me get through my inbox\", \"clear out the old ones\").",
  keywords: ["inbox", "unanswered", "needs a reply", "unread", "messages", "texts", "emails", "web chat", "catch up", "communications", "snooze", "resolve"],
  steps: [
    {
      title: "Find what is waiting",
      detail: "comms.inbox.list gives open emails, texts and calls, newest first; one needs a reply when its last message came from the customer. chat.inbox gives the web chats. Say how many and name the oldest few, with who and what about in a few words. Do not write any replies yet.",
      refs: { actions: ["comms.inbox.list", "chat.inbox"] }
    },
    {
      title: "Take them one at a time",
      detail: "Read the whole conversation (comms.conversation.read, or chat.conversation.read for a web chat) and say in a sentence what the person wants. Let the user decide what happens to it.",
      refs: { actions: ["comms.conversation.read", "chat.conversation.read"] }
    },
    {
      title: "A reply, only when they ask for one",
      detail: "comms_write_in_reply_box opens the conversation and puts the draft in its reply box; the user changes it and sends it. Put nothing in it you do not know to be true. If pending_draft is there, the company's automatic drafting already wrote one: point to it instead.",
      refs: { tools: ["assistant.comms_write_in_reply_box"] }
    },
    {
      title: "Or put it where it belongs",
      detail: "Not now: comms.conversation.snooze with the time it should come back. Someone else's: comms.conversation.assign with owner_user_id. Nothing left to do: comms.conversation.resolve, or chat.conversation.close for a web chat. Several at once is fine when the user named which ones.",
      refs: { actions: ["comms.conversation.snooze", "comms.conversation.assign", "comms.conversation.resolve", "chat.conversation.close"] }
    }
  ],
  notes: [
    "Never send a reply because a conversation is waiting. Sending needs the user's yes to the exact words.",
    "Do not resolve a conversation whose last message is a question from the customer unless the user says to."
  ]
};
