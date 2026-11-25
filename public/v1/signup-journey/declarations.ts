import { declareJourneyVariables } from "./variables.js";

/**
 * The journey variables the platform's own signup code reads (variables.ts). Add a key here before reading it; keep
 * the description saying where the value comes from and what reads it. Nothing is refused for being undeclared, so
 * the website can send a variable first and the declaration can follow (or the other way round).
 */
let declared = false;
export function declarePlatformJourneyVariables() {
  if (declared) return;
  declared = true;
  declareJourneyVariables("signup-journey/declarations.ts", [
    { key: "source", layer: "incoming", hint: "text", example: "companycam_replacer_ad", description: "The incoming source this person arrived from (a named set of incoming variables in the Signup Suite)." },
    { key: "ad.id", layer: "incoming", hint: "text", example: "companycam_replacer", description: "The ad they clicked." },
    { key: "ad.variant", layer: "incoming", hint: "any", example: 3, description: "Which version of that ad." },
    { key: "ad.clicked_at", layer: "incoming", hint: "text", example: "2026-11-24T15:02:00Z", description: "When they clicked it (ISO time)." },
    { key: "landing.page", layer: "incoming", hint: "text", example: "measurements", description: "The landing page they arrived on." },
    { key: "site.path", layer: "incoming", hint: "list", example: ["/", "/photos", "/pricing"], description: "The pages they went through on the website before signing up." },
    { key: "utm.source", layer: "incoming", hint: "text", example: "facebook", description: "utm_source of the link they came in on." },
    { key: "utm.campaign", layer: "incoming", hint: "text", example: "photos-q4", description: "utm_campaign of the link they came in on." },
    { key: "referral.code", layer: "incoming", hint: "text", example: "ABC123", description: "The referral code they signed up with." },
    { key: "signup.use_case", layer: "signup", hint: "text", example: "photos_only", description: "What they said they want to use FirstMate for (photos only, full platform, measurement reports, ...)." }
  ]);
}
