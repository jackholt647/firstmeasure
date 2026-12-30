import { registerCapabilities } from "../platform/capabilities.js";

/**
 * Project Comms capability nodes. Imported for side effect from comms/api.ts
 * so the registry, settings UI, and presets pick them up before the API boots.
 */
registerCapabilities([
  {
    key: "apps.comms",
    kind: "app",
    category: "Communications",
    label: "Project Comms",
    description: "The per-project communications hub: email, SMS, and portal chat in one tab with search and an AI agent.",
    catalog_stub: "Project email, texts, and portal chat.",
    runtime_app_id: "project.comms"
  },
  {
    key: "comms.email",
    kind: "feature",
    parent: "apps.comms",
    label: "Email Inbox",
    description: "The organization's FirstMate Mail inbox: send and receive customer email on projects."
  },
  {
    key: "comms.sms",
    kind: "feature",
    parent: "apps.comms",
    label: "Text Messages",
    description: "Send and receive customer SMS conversations on projects."
  },
  {
    // GP-745: on by default (config library capability_defaults/platform). Off, every STOP is final until the customer
    // texts START: turn it off for everyone in the flag console if confirming their permission turns out not to be
    // enough somewhere (messaging/resubscribe.ts checks it on the server; docs/architecture/sms-compliance.md).
    key: "comms.sms_resubscribe",
    kind: "feature",
    parent: "comms.sms",
    label: "Resubscribe After STOP",
    description: "Let a person put someone who opted out of texts back, after confirming in writing that they gave permission. Off, only the customer texting START undoes an opt-out."
  },
  {
    // GP-659: FirstMate calling is its own switch, off unless an organization turns it on. Texts, the inbox and call
    // lists do not need it: without it every call is dialed from the person's own phone (tel:) and logged as an
    // external call. It gates business phone numbers for voice, browser calling, voicemail, the Call center and
    // supervision (comms/calls/settings.ts masks `enabled`, so every server and browser check follows it).
    key: "comms.voice",
    kind: "feature",
    parent: "apps.comms",
    label: "FirstMate Calling",
    description: "Call customers from the browser on the company's FirstMate phone numbers, with incoming call routing, voicemail and the Call center. Without it, call lists and call notes use each person's own phone."
  },
  {
    // GP-745: numbers for ads on a website, their call report and caller reputation were never finished and cost money
    // per number, so nothing shows them and nobody can start one until this is turned on (comms/phone/api.ts,
    // marketing-api.ts and marketing-publication.ts check it). Numbers and pools that exist already keep working.
    key: "comms.number_marketing",
    kind: "feature",
    parent: "comms.voice",
    label: "Numbers for Ads and Caller Reputation",
    description: "Not finished: phone numbers that change with the ad a website visitor came from, their call report, and caller reputation. Off until it is built."
  },
  {
    key: "comms.portal_chat",
    kind: "feature",
    parent: "apps.comms",
    requires: ["apps.live_chat"],
    label: "Portal Chat",
    description: "Customer portal live chat conversations surfaced on the project with inline replies."
  },
  {
    key: "comms.search",
    kind: "feature",
    parent: "apps.comms",
    label: "Comms Search",
    description: "Full-text search across every communication channel."
  },
  {
    key: "comms.agent",
    kind: "feature",
    parent: "apps.comms",
    label: "Comms AI Agent",
    description: "The communications AI: answers questions across all channels and can draft or send replies."
  },
  {
    key: "comms.auto_response",
    kind: "feature",
    parent: "comms.agent",
    label: "AI Auto-Response",
    description: "Let the comms AI automatically draft (or send) replies to inbound customer email and SMS."
  },
  {
    key: "permission.view_comms",
    kind: "permission",
    parent: "apps.comms",
    permission_key: "view_comms",
    access: "read",
    permission_group: "messages",
    label: "View project conversations",
    description: "See the project Comms tab and read conversations across channels."
  },
  {
    key: "permission.send_comms",
    kind: "permission",
    parent: "apps.comms",
    permission_key: "send_comms",
    access: "write",
    permission_group: "messages",
    label: "Send from projects",
    description: "Send customer email and texts from the project Comms tab."
  }
]);
