import { registerSocialPublisher } from "../publishers.js";
import { socialAccountPublisher } from "../../integrations/social/accounts.js";

// x: signed in through FirstMate's provider app (integrations/social/x.ts).
registerSocialPublisher("x", socialAccountPublisher("x"));
