import { conflict } from "../../platform/errors.js";
import { readMediaMetadata } from "../../platform/storage.js";
import { mediaDirectUrl } from "../../platform/media_direct.js";
import { registerSocialPublisher } from "../publishers.js";
import { postingAccount, postToBusinessProfile, recordPost, socialStatus } from "../../integrations/google-social.js";

// Google Business Profile (integrations/google-social.ts): a "What's new" post on the chosen location, with the post's
// text, at most one photo and the button the post or the connection chooses. Videos are refused before this runs.
registerSocialPublisher("google", {
  app: "google",
  status: (ctx) => socialStatus(ctx.orgId, "google"),
  async publish(ctx, post, assets) {
    const { account, token, target, sample } = await postingAccount(ctx.orgId, "google");
    const defaults = (account.settings || {}) as { action?: string; url?: string };
    const choice = post.options?.google || {};
    const action = choice.action || defaults.action || "NONE";
    const url = choice.url || defaults.url || "";
    if (!["NONE", "CALL"].includes(action) && !url) throw conflict("google_button", "The button needs a web address. Add one in the post or in Settings › Connections.");
    if (assets.some((a) => a.type === "video/mp4")) throw conflict("google_video", "Business Profile posts take a photo, not a video.");
    if (sample) {
      const result = { externalId: `sample-${Date.now().toString(36)}`, note: "Sample location: nothing was sent to Google." };
      await recordPost(ctx.orgId, "google", "");
      return result;
    }
    const asset = assets[0];
    let photo: { url?: string; bytes?: Buffer; contentType?: string } | undefined;
    if (asset) {
      // Google fetches the photo itself: give it a short-lived signed address when storage can mint one, else upload it.
      const signed = mediaDirectUrl(ctx.orgId, await readMediaMetadata(ctx.orgId, asset.id), "original");
      if (signed) photo = { url: signed };
      else {
        const file = await asset.read();
        photo = { bytes: file.bytes, contentType: file.contentType };
      }
    }
    const result = await postToBusinessProfile(token, target, { summary: post.text, ...(photo ? { photo } : {}), action, url });
    await recordPost(ctx.orgId, "google", result.url);
    return { externalId: result.externalId, ...(result.url ? { url: result.url } : {}) };
  },
});
