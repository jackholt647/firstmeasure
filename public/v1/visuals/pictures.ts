/** Where a page gets one of the organization's own pictures. A customer's page has no session, so the presentation gives
 * it a signed address instead (GP-801, "Click widgets and video", with documents/modules/presentation-service.ts). */
export const organizationMediaUrl = (orgId: string, mediaId: string, variant = "") =>
  `/v1/platform/organizations/${encodeURIComponent(orgId)}/media/${encodeURIComponent(mediaId)}/file${variant ? `?variant=${encodeURIComponent(variant)}` : ""}`;
