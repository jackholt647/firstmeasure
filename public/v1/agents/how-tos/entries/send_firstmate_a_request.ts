import type { HowToEntry } from "../types.js";

// Ideas, problems and questions for FirstMate itself (docs/architecture/product-requests.md), exercised in
// tests/product-requests-callers.test.ts. In the app the assistant has a form for it; an outside agent runs the action.
export const sendFirstmateARequest: HowToEntry = {
  id: "send_firstmate_a_request",
  title: "Send FirstMate an idea, a bug report or a support question",
  use_when: "The user wants to tell FirstMate, the company that makes this software, something: request a feature, report that something is broken, or ask its support team for help.",
  keywords: ["feature request", "suggestion", "bug", "broken", "problem", "report", "support", "contact", "help", "feedback to firstmate"],
  steps: [
    {
      title: "Make sure it is for FirstMate",
      detail: "Do the thing instead when it can be done. What a homeowner says about the company's work, a message to a customer, a to-do and rework on a report are not requests to FirstMate."
    },
    {
      title: "Write it for them",
      detail: "type is an id from product-requests.types: idea, problem or question. text is the request in their own words, in the first person; for a problem, what they did, what happened and what they expected, only as they said it. title is a few plain words naming what is asked (\"QR code on invoices\"), without a company's or a person's name: FirstMate groups the same request from different companies by it.",
      refs: { data: ["product-requests.types"] }
    },
    {
      title: "In the FirstMate app: show the form",
      detail: "Call firstmate_request with type, text, title and the media_ids of files they attached that show it. They check the form and press Send. Only when they clearly said to send it without looking, or to send the form already shown, quote those words of theirs in approval: it is sent then.",
      refs: { tools: ["assistant.firstmate_request"] }
    },
    {
      title: "From an outside agent or program: send it once they agree",
      detail: "Run product-requests.submit with input { type, text, title } after the person agreed to the words. It is sent as the person whose connection it is. Retry with the same idempotency key: it stays one request.",
      refs: { actions: ["product-requests.submit"] }
    },
    {
      title: "Say what was sent",
      detail: "product-requests.sent lists what they sent before (the whole company's for someone who manages company settings). It never says where a request stands: do not guess, and do not promise what FirstMate will do or when.",
      refs: { data: ["product-requests.sent"] }
    }
  ]
};
