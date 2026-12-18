import { conflict } from "../../platform/errors.js";
import { registerSocialPublisher } from "../publishers.js";
import { postingAccount, recordPost, socialStatus, uploadToYouTube } from "../../integrations/google-social.js";

// YouTube (integrations/google-social.ts): uploads the post's one MP4 to the chosen channel with the post's title, its
// text as the description and the privacy the post or the connection chooses (unlisted unless set).
registerSocialPublisher("youtube", {
  app: "google",
  status: (ctx) => socialStatus(ctx.orgId, "youtube"),
  async publish(ctx, post, assets) {
    const { account, token, sample } = await postingAccount(ctx.orgId, "youtube");
    const video = assets.find((a) => a.type === "video/mp4");
    if (!video) throw conflict("youtube_video", "Add one MP4 video.");
    const privacy = post.options?.youtube?.privacy || (account.settings as { privacy?: string } | undefined)?.privacy || "unlisted";
    if (sample) {
      await recordPost(ctx.orgId, "youtube", "");
      return { externalId: `sample-${Date.now().toString(36)}`, note: "Sample channel: nothing was sent to YouTube." };
    }
    const file = await video.read();
    const result = await uploadToYouTube(token, { title: post.title, description: post.text, privacy, bytes: file.bytes, contentType: file.contentType || "video/mp4" });
    await recordPost(ctx.orgId, "youtube", result.url);
    const note = result.privacy && result.privacy !== privacy ? `YouTube kept the video ${result.privacy} (it does that for apps it has not reviewed yet).` : undefined;
    return { externalId: result.externalId, url: result.url, ...(note ? { note } : {}) };
  },
});
