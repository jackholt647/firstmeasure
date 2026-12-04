import { createHash } from 'node:crypto';

/** Stable ids for the demo company's own records, per organization, so a second run finds what the first made. */
export const demoId = (orgId: string, key: string) => 'demo_' + createHash('sha256').update(`${orgId}:demo-company:${key}`).digest('hex').slice(0, 24);
