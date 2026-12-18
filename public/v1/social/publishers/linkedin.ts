import { registerSocialPublisher } from "../publishers.js";
import { socialAccountPublisher } from "../../integrations/social/accounts.js";

// linkedin: signed in through FirstMate's provider app (integrations/social/linkedin.ts).
registerSocialPublisher("linkedin", socialAccountPublisher("linkedin"));
