/**
 * Seeds a realistic tracked day into one organization (assignee-tracking/seed.ts). Development only.
 *
 *   ORG_ID=<org> DATE=2026-12-04 TZ_NAME=America/New_York node --experimental-sqlite --import tsx scripts/seed-assignee-tracking-day.ts
 *
 * On a dev host, run it with the platform service's environment so it writes to the shared database.
 */
import { seedTrackingDay } from "../assignee-tracking/seed.js";

const orgId = String(process.env.ORG_ID || "").trim();
const date = String(process.env.DATE || new Date().toISOString().slice(0, 10)).trim();
if (!orgId) { console.error("Set ORG_ID."); process.exit(2); }
if (process.env.NODE_ENV === "production" || /prod/i.test(String(process.env.DEPLOYMENT_ENVIRONMENT || ""))) { console.error("Refusing to seed outside development."); process.exit(2); }
const result = await seedTrackingDay(orgId, { date, tz: process.env.TZ_NAME || "America/New_York" });
console.log(JSON.stringify(result, null, 2));
process.exit(0);
