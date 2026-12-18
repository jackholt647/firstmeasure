import { randomBytes } from "node:crypto";
import type { Obj } from "../contracts.js";
import { jsonRequest, type SocialNetwork } from "./accounts.js";

// X (API v2, OAuth 2.0 user context): posts go to the signed-in account. Photos and a video are uploaded through the
// chunked media upload (initialize, append, finalize, then wait while a video processes), then named by the post.

const API = "https://api.x.com/2";
const CHUNK = 4 * 1024 * 1024;
const text = (value: unknown) => String(value ?? "").trim();
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, process.env.NODE_ENV === "test" ? 0 : ms));
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const json = (token: string) => ({ ...bearer(token), "Content-Type": "application/json", Accept: "application/json" });

function multipart(fields: Record<string, string>, file: { name: string; bytes: Buffer; type: string }) {
  const boundary = `fm${randomBytes(12).toString("hex")}`, parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="blob"\r\nContent-Type: ${file.type}\r\n\r\n`), file.bytes, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

async function uploadMedia(token: string, bytes: Buffer, type: string) {
  const video = type === "video/mp4";
  const init = await jsonRequest("X", `${API}/media/upload/initialize`, { method: "POST", headers: json(token), body: JSON.stringify({ media_type: type, total_bytes: bytes.length, media_category: video ? "tweet_video" : "tweet_image" }) });
  const id = text((init.body.data as Obj)?.id);
  if (!id) throw new Error("X did not accept the upload.");
  for (let index = 0, offset = 0; offset < bytes.length; index++, offset += CHUNK) {
    const form = multipart({ segment_index: String(index) }, { name: "media", bytes: bytes.subarray(offset, offset + CHUNK), type: "application/octet-stream" });
    await jsonRequest("X", `${API}/media/upload/${id}/append`, { method: "POST", headers: { ...bearer(token), "Content-Type": form.type }, body: form.body, timeoutMs: 120_000 });
  }
  let info = (await jsonRequest("X", `${API}/media/upload/${id}/finalize`, { method: "POST", headers: bearer(token) })).body.data as Obj | undefined;
  // A video is processed before a post may name it.
  for (let i = 0; i < 40 && info?.processing_info; i++) {
    const processing = info.processing_info as Obj, state = text(processing.state);
    if (state === "succeeded") break;
    if (state === "failed") throw new Error(`X could not process the video${text((processing.error as Obj)?.message) ? `: ${text((processing.error as Obj).message)}` : ""}.`);
    await pause(Math.min(10, Number(processing.check_after_secs) || 2) * 1000);
    info = (await jsonRequest("X", `${API}/media/upload?command=STATUS&media_id=${encodeURIComponent(id)}`, { headers: bearer(token) })).body.data as Obj | undefined;
  }
  return id;
}

export const x: SocialNetwork = {
  channel: "x",
  app: "x",
  name: "X",
  accountNoun: "account",
  async accounts(token) {
    const { body } = await jsonRequest("X", `${API}/users/me`, { headers: bearer(token) });
    const user = (body.data || {}) as Obj, id = text(user.id), username = text(user.username);
    return id ? [{ id, name: username ? `@${username}` : text(user.name) || "X account", url: username ? `https://x.com/${username}` : "" }] : [];
  },
  async publish({ token, account }, post, assets) {
    const ids: string[] = [];
    for (const asset of assets) {
      const file = await asset.read();
      ids.push(await uploadMedia(token, file.bytes, asset.type));
    }
    const words = post.text || post.title;
    const created = await jsonRequest("X", `${API}/tweets`, { method: "POST", headers: json(token), body: JSON.stringify({ ...(words ? { text: words } : {}), ...(ids.length ? { media: { media_ids: ids } } : {}) }) });
    const id = text((created.body.data as Obj)?.id), handle = account.name.replace(/^@/, "");
    return { externalId: id, ...(id ? { url: `https://x.com/${handle || "i/web"}/status/${id}` } : {}) };
  },
};
