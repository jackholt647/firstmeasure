# Texting compliance

What FirstMate does so that a business's texts are allowed, and what Telnyx does. Built in GP-747 (part of GP-745).

## Who does what

| | Telnyx | FirstMate |
|---|---|---|
| STOP, START, HELP | Replies by itself, with the words we registered (`autoresp_configs`), when the keyword is the whole message | Recognises the same words, plus plain ones ("please stop texting me"), and keeps its own list |
| A number that texted STOP | Blocks it for the whole messaging profile (error 40300) | Refuses every text to it before anything reaches Telnyx |
| "Reply STOP to opt out." on a first text | Nothing: no Telnyx page says it adds any | Adds it, once per number and business |
| What the business agreed to | Takes the registration as sent | Shows all of it, stores the agreement, refuses to submit without it |

Read on 2026-12-28: [Advanced opt-in/out](https://developers.telnyx.com/docs/messaging/messages/advanced-opt-in-out),
[opt-out keywords](https://support.telnyx.com/en/articles/1270091-sms-opt-out-keywords-and-stop-words),
[10DLC keywords and confirmation messages](https://support.telnyx.com/en/articles/10645338-10dlc-keywords-and-confirmation-messages).
Toll-free numbers also have a carrier-level opt-out; what happens in a group text is not documented.

## Opting out

`messaging/opt_out.ts` is the only place that decides it. The list is `communication_sms_consents`
(status `opted_out`); calls have their own do-not-call list, because STOP is about texts only.

- Every text goes through `sendCommunication`, then the delivery worker. Both ask `opt_out.ts`, in every delivery mode.
  A refusal is always `sms_opted_out`; an automation skips the person and records that code as the reason. Never send a
  text another way.
- An inbound STOP also stops texts already waiting for that number. START, texted by the customer, is the way back.
  The other one is a person here confirming their permission (below). Anything else that says they agreed (a form, an
  import, They agreed) does not lift a STOP: `sms_resubscribe_required`, or `sms_start_required` where that is off.
- Every conversation carries `sms_status` (`state`, `changed_at`, `source`, `first_text_notice`, `can_text`,
  `opted_out_numbers`, `can_resubscribe`, `carrier_block`, `resubscribed_by`), and `GET /v1/messaging/organizations/:orgId/sms/status?phone_number=` answers the same for a
  number nobody has texted yet. The inbound message carries `metadata.keyword`.

## Resubscribing

A person may put back someone who opted out, by confirming that they gave permission (`messaging/resubscribe.ts`, GP-745).

- **The switch** is `comms.sms_resubscribe`, on by default (config library). Off, every STOP is final until START, on the
  server too. To end it everywhere at once: Off for everyone in the flag console ([feature flags](feature-flags.md)).
- `GET …/sms/resubscribe?phone_numbers=` answers what has to be confirmed: three statements, how the customer said it, the
  numbers with their opt-outs, and a hash of all of it. `POST` with that hash, every statement and the way they said it
  puts them back. A STOP that comes in meanwhile makes the hash another one (`sms_resubscribe_changed`), and wins.
- The words are the server's and are shown as they are stored. Changing one is a new `SMS_RESUBSCRIBE_VERSION`.
- **The record** is the consent event with source `staff_resubscribe`: the statements, who confirmed them, when, from
  which address, how, a note, and the opt-out it answers. Consent events are only ever added to, so the STOP stays there.
- It allows `customer_care` only, never marketing, and the next text says how to stop again.
- **It cannot lift the carrier's block.** Telnyx blocks a number that texted STOP by itself and documents only START and
  UNSTOP, from the customer, as lifting that (read 2026-12-30: its opt-out API only lists them, `GET /v2/messaging_optouts`).
  `carrier_block` on a status says so and the dialog shows it. A text sent anyway comes back as 40300 and puts the number
  on the list again (`provider_block`). What a person can lift for good is what only FirstMate stopped: plain words such as
  "please stop texting me", and numbers the company listed itself.
- Only a person does this. It is not a published action, and the assistant is told it cannot.
- One dialog, `libraries/apps/comms/resubscribe.js`, opened from a conversation, a new text and the Do not text list.

## Who may be texted

A live text needs the person's agreement on record (`sms_consent_required`). It gets there three ways: a form or lead
source that asked, the person texting the business first (`inbound_message`, recorded by `applyInboundKeyword` when nothing
is on record), or someone here saying they agreed. A conversation or a new text with nobody's agreement says so with one
button, They agreed (`CommsAPI.sms.agreed`, source `verbal`, with who recorded it and when). That is agreement to be
answered and served, never to marketing.

## The first text

The first text that goes out to a number ends with `FIRST_TEXT_NOTICE`, whoever or whatever sent it, unless it already
says STOP. The claim is one row per business and number, written in the transaction that saves the message, so two texts
at once, a retry and a group text add it once. The message's `text` is exactly what the customer received, and
`metadata.appended_notice` is the part that was added. It counts towards the length: past 1600 characters the text is
refused (`sms_text_too_long`), never cut. Numbers texted before this existed count as told.

## No prewritten texts

No default has words that go out in a business's name. An editor with nothing written says no text goes out, and
nothing goes out until the business writes one. The assistant drafts a text only when asked.

- A new default, template, flow or automation that texts a customer ships with an empty body. Placeholders in the editor
  may show an example; they are never saved or sent. `tests/sms-own-words.test.ts` checks the shipped defaults.
- `messaging/own_words.ts` resolves what a sender texts: what the business saved (saved empty means no text); otherwise
  the old default, only for a business that was already texting it; otherwise nothing, recorded as `no_message`.
- A document is texted with the message the person wrote when sending it. Without one only the email goes, and the send
  answers `no_message` for that number.
- The registration's example texts and the START, STOP and HELP replies stay, because the carriers require them: they are
  shown and agreed to.

## The agreement

`messaging/registration_agreement.ts` writes the document of everything a registration sends that FirstMate filled in:
what they text about, how customers agree, the consent wording, the example texts, the three replies, the first-text
line, the two pages, and the carriers' yes and no questions. It has a version and a hash of all of it.

- Both setups draw that document with `libraries/flows/sms-agreement.js`, above one checkbox. Never list the words again
  in a setup's own code: what is not in the document was not agreed to.
- `POST …/compliance-profiles/:id/agreement { hash, agreed: true }` stores the document itself, who agreed, when and from
  where, on the registration and as an event. A hash that is not the current one is refused
  (`sms_agreement_changed`), so nobody agrees to words they did not see.
- `submit-brand` and `submit-campaign` are refused without it (`sms_agreement_required`), also when an answer changed
  afterwards. A campaign that follows by itself after a business submitted before agreements existed still goes.
- A field added to what is sent to the carriers is added to the document. Changing its shape or its wording is a new
  `SMS_AGREEMENT_VERSION`.

## Tests

In `public/v1`: `tests/sms-opt-out.test.ts`, `tests/sms-own-words.test.ts`, `tests/sms-setup.test.ts`,
`tests/messaging-api.test.ts`, `tests/telnyx-webhook-state.test.ts`, `tests/sms-setup-browser.test.mjs`,
`tests/sms-registration-browser.test.mjs`, `tests/sms-agentic-widgets-browser.test.mjs`; at the root,
`tests/sms-registration-review-browser.test.mjs`.
