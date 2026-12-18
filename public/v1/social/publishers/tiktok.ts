import { registerSocialPublisher } from "../publishers.js";
import { socialAccountPublisher } from "../../integrations/social/accounts.js";

// tiktok: signed in through FirstMate's provider app (integrations/social/tiktok.ts).
registerSocialPublisher("tiktok", socialAccountPublisher("tiktok"));
