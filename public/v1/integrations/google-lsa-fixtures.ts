// Recorded sample data for the Google Local Services Ads lead import (integrations/google-lsa.ts), in the
// Google Ads API REST shape (`googleAds:search` results, camelCase JSON field names). An account connected
// in sample mode reads these instead of calling Google, so the whole import (cursor, intake, contact
// matching, conversations, recording kept in the project) runs without a live LSA account.
//
// The field names and enum values follow the v26 `local_services_lead` and `local_services_lead_conversation`
// references and protos (2026-12-04). The timestamps are minutes before the account was connected, so a
// fresh sample account always has leads inside its import window.

export const SAMPLE_CUSTOMER_ID = "1234567890";

type SampleLead = { id: string; minutesAgo: number; lead: Record<string, unknown> };
type SampleConversation = { id: string; leadId: string; minutesAgo: number; conversation: Record<string, unknown> };

export const SAMPLE_LEADS: SampleLead[] = [
  { id: "910000000001", minutesAgo: 95, lead: {
    categoryId: "xcat:service_area_business_roofer", serviceId: "roof_repair",
    contactDetails: { phoneNumber: "+15125550142", consumerName: "Dana Whitfield" },
    leadType: "PHONE_CALL", leadStatus: "ACTIVE", locale: "en", leadCharged: true,
    creditDetails: { creditState: "PENDING", creditStateLastUpdateDateTime: "" }, leadFeedbackSubmitted: false } },
  { id: "910000000002", minutesAgo: 70, lead: {
    categoryId: "xcat:service_area_business_roofer", serviceId: "roof_inspection",
    contactDetails: { phoneNumber: "+15125550188", consumerName: "Marcus Ortega" },
    leadType: "MESSAGE", leadStatus: "NEW", locale: "en", leadCharged: false, leadFeedbackSubmitted: false,
    note: { description: "Asked for a Saturday inspection." } } },
  { id: "910000000003", minutesAgo: 40, lead: {
    categoryId: "xcat:service_area_business_gutter_cleaner", serviceId: "gutter_repair",
    // A Google tracking number: the extension routes the call; the number is not the customer's own.
    contactDetails: { phoneNumber: "+15125550100", phoneNumberExtension: "4471", consumerName: "Priya Raman" },
    leadType: "PHONE_CALL", leadStatus: "BOOKED", locale: "en", leadCharged: true, leadFeedbackSubmitted: false } },
  { id: "910000000004", minutesAgo: 20, lead: {
    // Google wiped this lead's contact details: there is nothing to import.
    categoryId: "xcat:service_area_business_roofer", serviceId: "roof_repair",
    leadType: "MESSAGE", leadStatus: "WIPED_OUT", locale: "en", leadCharged: false, leadFeedbackSubmitted: false } }
];

export const SAMPLE_CONVERSATIONS: SampleConversation[] = [
  { id: "920000000001", leadId: "910000000001", minutesAgo: 94, conversation: {
    conversationChannel: "PHONE_CALL", participantType: "CONSUMER",
    phoneCallDetails: { callDurationMillis: "154000", callRecordingUrl: "https://lsa-sample.invalid/recordings/920000000001.wav" } } },
  { id: "920000000002", leadId: "910000000002", minutesAgo: 69, conversation: {
    conversationChannel: "MESSAGE", participantType: "CONSUMER",
    messageDetails: { text: "Hi, I have a couple of loose shingles after the storm. Could someone look at it this Saturday?", attachmentUrls: [] } } },
  { id: "920000000003", leadId: "910000000002", minutesAgo: 60, conversation: {
    conversationChannel: "MESSAGE", participantType: "ADVERTISER",
    messageDetails: { text: "Thanks Marcus, we can be there Saturday at 10. What's the address?", attachmentUrls: [] } } },
  { id: "920000000004", leadId: "910000000003", minutesAgo: 39, conversation: {
    conversationChannel: "PHONE_CALL", participantType: "CONSUMER",
    phoneCallDetails: { callDurationMillis: "61000", callRecordingUrl: "https://lsa-sample.invalid/recordings/920000000004.wav" } } }
];

/** A short two-tone WAV standing in for a call recording (16-bit mono, 8 kHz). */
export function sampleRecording(seconds = 4) {
  const rate = 8000, samples = rate * seconds, data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / rate, ringing = Math.floor(t * 2) % 4 < 2; // two tones, then a pause, like a phone line
    const value = ringing ? 0.25 * (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 480 * t)) : 0;
    data.writeInt16LE(Math.round(value * 32767 * 0.5), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + data.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}
