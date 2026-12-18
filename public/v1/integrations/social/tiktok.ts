import { conflict } from "../../platform/errors.js";
import type { Obj } from "../contracts.js";
import { jsonRequest, socialHttp, type SocialNetwork } from "./accounts.js";

// TikTok (Content Posting API, Direct Post): posts a video to the signed-in account, sent from FirstMate in chunks
// (FILE_UPLOAD). Photo posts need TikTok to fetch the photos from a verified domain, which FirstMate does not offer yet,
// so they stay manual. Until TikTok audits FirstMate's app every post it makes is private to the account
// (SELF_ONLY); `tiktok_direct_post_audited` in server config turns public posts on once it has.

const API = "https://open.tiktokapis.com/v2";
const MB = 1024 * 1024;
const text = (value: unknown) => String(value ?? "").trim();
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, process.env.NODE_ENV === "test" ? 0 : ms));
const json = (token: string) => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" });
const ok = (status: number) => status >= 200 && status < 500;

/** TikTok answers 200 with `error.code` set; anything but "ok" is a refusal with TikTok's own message. */
async function call(token: string, path: string, body?: Obj) {
  const { status, body: answer } = await jsonRequest("TikTok", `${API}${path}`, body === undefined ? { headers: json(token) } : { method: "POST", headers: json(token), body: JSON.stringify(body) }, ok);
  const error = (answer.error || {}) as Obj, code = text(error.code);
  if (status === 401 || code === "access_token_invalid") throw conflict("oauth_reconnect", "TikTok needs you to sign in again.");
  if ((code && code !== "ok") || status >= 300) throw new Error(`TikTok refused it${text(error.message) ? `: ${text(error.message).slice(0, 200)}` : ` (${code || status})`}.`);
  return (answer.data || {}) as Obj;
}

async function audited() {
  const { readInternalDocument } = await import("../../internal/storage.js");
  const stored = (await readInternalDocument("server_config", "tiktok_direct_post_audited").catch(() => null))?.data as Obj | undefined;
  return text(stored?.value ?? process.env.TIKTOK_DIRECT_POST_AUDITED) === "1";
}

/** TikTok's chunk rules: under 5 MB (or up to 64 MB) in one piece; otherwise 10 MB chunks, the last one taking the rest. */
export function chunking(size: number) {
  if (size <= 64 * MB) return { chunkSize: size, count: 1 };
  const chunkSize = 10 * MB;
  return { chunkSize, count: Math.floor(size / chunkSize) };
}

export const tiktok: SocialNetwork = {
  channel: "tiktok",
  app: "tiktok",
  name: "TikTok",
  accountNoun: "account",
  async limits() {
    return (await audited()) ? "" : "Until TikTok approves FirstMate's app, posts FirstMate makes are visible only to the account owner. Make them public in TikTok.";
  },
  async accounts(token) {
    const data = await call(token, "/user/info/?fields=open_id,display_name,username");
    const user = (data.user || {}) as Obj, id = text(user.open_id), username = text(user.username);
    return id ? [{ id, name: [text(user.display_name), username ? `@${username}` : ""].filter(Boolean).join(" ") || "TikTok account", url: username ? `https://www.tiktok.com/@${username}` : "" }] : [];
  },
  async publish({ token, account }, post, assets) {
    const video = assets.find(a => a.type === "video/mp4");
    if (!video) throw new Error("FirstMate posts videos to TikTok. Share photo posts from the TikTok app.");
    const creator = await call(token, "/post/publish/creator_info/query/", {});
    const options = (Array.isArray(creator.privacy_level_options) ? creator.privacy_level_options : []).map(text);
    const isPublic = (await audited()) && options.includes("PUBLIC_TO_EVERYONE");
    const privacy = isPublic ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
    if (options.length && !options.includes(privacy)) throw new Error("This TikTok account cannot take a post with this visibility.");
    const file = await video.read(), size = file.bytes.length, { chunkSize, count } = chunking(size);
    const caption = [post.title, post.text].filter(Boolean).join("\n\n").slice(0, 2200);
    const init = await call(token, "/post/publish/video/init/", {
      post_info: { title: caption, privacy_level: privacy, disable_comment: creator.comment_disabled === true, disable_duet: creator.duet_disabled === true, disable_stitch: creator.stitch_disabled === true, brand_content_toggle: false, brand_organic_toggle: false },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: chunkSize, total_chunk_count: count },
    });
    const publishId = text(init.publish_id), uploadUrl = text(init.upload_url);
    if (!publishId || !uploadUrl) throw new Error("TikTok did not accept the video.");
    for (let i = 0; i < count; i++) {
      const start = i * chunkSize, end = i === count - 1 ? size : start + chunkSize;
      const response = await socialHttp(uploadUrl, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Length": String(end - start), "Content-Range": `bytes ${start}-${end - 1}/${size}` }, body: file.bytes.subarray(start, end), timeoutMs: 180_000 });
      if (response.status < 200 || response.status >= 300) throw new Error(`TikTok did not take the video (${response.status}).`);
    }
    // TikTok processes the video, then posts it; wait a little for the outcome.
    let status: Obj = {};
    for (let i = 0; i < 30; i++) {
      status = await call(token, "/post/publish/status/fetch/", { publish_id: publishId });
      if (["PUBLISH_COMPLETE", "FAILED"].includes(text(status.status))) break;
      await pause(3000);
    }
    if (text(status.status) === "FAILED") throw new Error(`TikTok could not post the video${text(status.fail_reason) ? `: ${text(status.fail_reason)}` : ""}.`);
    const postId = text((Array.isArray(status.publicaly_available_post_id) ? status.publicaly_available_post_id : [])[0]);
    const handle = (account.url || "").match(/@([^/]+)/)?.[1] || "";
    const note = isPublic ? (text(status.status) === "PUBLISH_COMPLETE" ? "" : "TikTok is still processing the video.") : "Posted privately: only the account owner sees it until it is made public in TikTok.";
    return { externalId: publishId, ...(postId && handle ? { url: `https://www.tiktok.com/@${handle}/video/${postId}` } : {}), ...(note ? { note } : {}) };
  },
};
