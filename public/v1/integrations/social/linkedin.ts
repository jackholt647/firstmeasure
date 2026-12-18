import type { Obj } from "../contracts.js";
import { jsonRequest, socialHttp, type SocialNetwork } from "./accounts.js";

// LinkedIn (Community Management API): posts go to a company Page the person administers. The sign-in lists the Pages
// they are an approved administrator of; they choose one. Photos and a video are uploaded to the Page first, then
// referenced by the post (docs/architecture/social-posts.md).

const API = "https://api.linkedin.com/rest";
// LinkedIn's versioned API: a month it supports (each is kept for about a year).
export const LINKEDIN_VERSION = "202611";
const text = (value: unknown) => String(value ?? "").trim();
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, process.env.NODE_ENV === "test" ? 0 : ms));
const headers = (token: string, json = true): Record<string, string> => ({
  Authorization: `Bearer ${token}`, "LinkedIn-Version": LINKEDIN_VERSION, "X-Restli-Protocol-Version": "2.0.0",
  ...(json ? { "Content-Type": "application/json", Accept: "application/json" } : {}),
});

/** LinkedIn's "little text" treats these characters as markup; a backslash makes them plain. */
export function littleText(value: string) {
  return value.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
}

async function upload(token: string, url: string, bytes: Buffer, contentType: string) {
  const response = await socialHttp(url, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType, "Content-Length": String(bytes.length) }, body: bytes, timeoutMs: 120_000 });
  if (response.status < 200 || response.status >= 300) throw new Error(`LinkedIn did not take the upload (${response.status}).`);
  return text(response.headers.etag);
}

export const linkedin: SocialNetwork = {
  channel: "linkedin",
  app: "linkedin",
  name: "LinkedIn",
  accountNoun: "company Page",
  async accounts(token) {
    const { body } = await jsonRequest("LinkedIn", `${API}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=50`, { headers: headers(token) });
    const urns = [...new Set((Array.isArray(body.elements) ? body.elements as Obj[] : []).map(e => text(e.organization)).filter(u => /^urn:li:organization:\d+$/.test(u)))];
    const pages = [];
    for (const urn of urns.slice(0, 20)) {
      const id = urn.split(":").pop()!;
      const page = await jsonRequest("LinkedIn", `${API}/organizations/${id}`, { headers: headers(token) }).then(r => r.body, () => ({} as Obj));
      const vanity = text(page.vanityName);
      pages.push({ id: urn, name: text(page.localizedName) || `Page ${id}`, url: `https://www.linkedin.com/company/${vanity || id}/` });
    }
    return pages;
  },
  async publish({ token, account }, post, assets) {
    const author = account.id;
    if (!/^urn:li:organization:\d+$/.test(author)) throw new Error("Choose the LinkedIn Page to post as.");
    const video = assets.find(a => a.type === "video/mp4");
    const media: string[] = [];
    if (video) {
      const file = await video.read();
      const init = await jsonRequest("LinkedIn", `${API}/videos?action=initializeUpload`, { method: "POST", headers: headers(token), body: JSON.stringify({ initializeUploadRequest: { owner: author, fileSizeBytes: file.bytes.length, uploadCaptions: false, uploadThumbnail: false } }) });
      const value = init.body.value as Obj, urn = text(value?.video);
      const parts: string[] = [];
      for (const step of (Array.isArray(value?.uploadInstructions) ? value.uploadInstructions as Obj[] : [])) {
        const first = Number(step.firstByte), last = Number(step.lastByte);
        parts.push(await upload(token, text(step.uploadUrl), file.bytes.subarray(first, last + 1), "application/octet-stream"));
      }
      if (!urn || !parts.length) throw new Error("LinkedIn did not accept the video.");
      await jsonRequest("LinkedIn", `${API}/videos?action=finalizeUpload`, { method: "POST", headers: headers(token), body: JSON.stringify({ finalizeUploadRequest: { video: urn, uploadToken: text(value.uploadToken), uploadedPartIds: parts } }) });
      // A post may name the video only once LinkedIn has processed it.
      for (let i = 0; i < 30; i++) {
        const state = await jsonRequest("LinkedIn", `${API}/videos/${encodeURIComponent(urn)}`, { headers: headers(token) }).then(r => text(r.body.status), () => "");
        if (state === "AVAILABLE") break;
        if (state === "PROCESSING_FAILED") throw new Error("LinkedIn could not process the video.");
        await pause(2000);
      }
      media.push(urn);
    } else {
      for (const photo of assets) {
        const file = await photo.read();
        const init = await jsonRequest("LinkedIn", `${API}/images?action=initializeUpload`, { method: "POST", headers: headers(token), body: JSON.stringify({ initializeUploadRequest: { owner: author } }) });
        const value = init.body.value as Obj;
        if (!text(value?.uploadUrl) || !text(value?.image)) throw new Error("LinkedIn did not accept the photo.");
        await upload(token, text(value.uploadUrl), file.bytes, file.contentType);
        media.push(text(value.image));
      }
    }
    const content = !media.length ? undefined
      : media.length === 1 ? { media: { id: media[0], ...(video && post.title ? { title: post.title } : {}) } }
      : { multiImage: { images: media.map(id => ({ id, altText: "" })) } };
    const commentary = littleText([post.title && !video ? post.title : "", post.text].filter(Boolean).join("\n\n"));
    const created = await jsonRequest("LinkedIn", `${API}/posts`, { method: "POST", headers: headers(token), body: JSON.stringify({
      author, commentary, visibility: "PUBLIC", lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      ...(content ? { content } : {}),
    }) });
    const urn = text(created.headers["x-restli-id"] || created.body.id);
    return { externalId: urn, ...(urn ? { url: `https://www.linkedin.com/feed/update/${urn}/` } : {}) };
  },
};
