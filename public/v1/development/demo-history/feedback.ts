/**
 * Development-only: the demo company's customer feedback. Most finished jobs of the last six months were asked how it
 * went, a day or three after the crew left, by text, email or the customer portal, and most customers answered: mostly
 * four and five stars, a few threes, and a handful of one- and two-star complaints the office needs to follow up on.
 * Some never opened the invitation, some opened it and never rated; happy customers often went on to the review site.
 *
 * Every write goes through the feedback domain (`feedback/service.ts`, `feedback/storage.ts`), each at the time it
 * happened (`clock.ts`): the request and its public link (`ensureFeedbackRequest`), the invitation's sends (recorded on
 * the request as `sendFeedbackRequest` records them, but nothing is sent), the customer opening it
 * (`recordFeedbackOpen`), rating and commenting (`submitFeedbackRating`, which also puts the rating on the project) and
 * clicking through to a review site (`recordFeedbackDestinationClick`, when the company has that site set up).
 *
 * Deterministic per project (a plan's key), and safe to run again: one request per project (`source_key`), and each
 * step is written only when the request does not have it yet, so a run that stopped part-way finishes the rest.
 */
import { createHash } from 'node:crypto';
import type { JsonObject } from '../../platform/storage.js';
import { atTime } from './clock.js';
import type { ProjectPlan } from './plan.js';

const DAY = 86_400_000;
const MIN = 60_000;
const text = (value: unknown) => String(value ?? '').trim();
const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const list = (value: unknown) => Array.isArray(value) ? value : [];

/** The request's stable key on each project: one demo request per project, never a second. */
export const DEMO_FEEDBACK_SOURCE_KEY = 'demo-history';
/** How far back finished jobs were asked, and the most that were. */
export const DEMO_FEEDBACK_WINDOW_DAYS = 183;
export const DEMO_FEEDBACK_MAX = 72;

/** A number in [0, 1) that is always the same for this project and purpose. */
function roll(key: string, purpose: string) {
  return parseInt(createHash('sha256').update(`${key}:feedback:${purpose}`).digest('hex').slice(0, 8), 16) / 0x1_0000_0000;
}
const pick = <T>(items: readonly T[], u: number) => items[Math.min(items.length - 1, Math.floor(u * items.length))]!;

export type Channel = 'sms' | 'email' | 'portal';
export type FeedbackOutcome = {
  channels: Channel[];
  requested_at: string;
  opened_at: string | null;
  rated_at: string | null;
  /** Out of five; scaled to the company's scale when it is written. */
  rating: number;
  comment: string;
  clicks: { id: string; label: string; at: string }[];
};

const FIVE = [
  'The crew showed up right on time, worked straight through and left the yard cleaner than they found it. Couldn\'t ask for more.',
  '{rep} walked us through every option and never pushed. The new roof looks fantastic.',
  'Fast, friendly and professional. The magnet sweep at the end was a nice touch — not a single nail in the driveway.',
  'We got three quotes and went with you because {rep} actually got up on the roof. Glad we did.',
  'Great communication from start to finish. We always knew what day the crew was coming.',
  'Everything was done in one day. Neighbors have already asked who did it.',
  'Second time using you and just as good as the first. Thank you!',
  'Really appreciated the photos of the decking before they covered it up. Made me trust the work.',
  'Our {scope} looks great and the price was exactly what was quoted. No surprises.',
  'The foreman knocked on the door before they started and again when they finished. Very respectful crew.',
  'Insurance claim was a headache but {rep} handled most of it for us. Highly recommend.',
  'Fixed the leak over the kitchen that two other companies couldn\'t find.',
  'Clean, quick, and the crew protected my flower beds. Five stars.',
  ''
];
const FOUR = [
  'Good work overall. Started a day later than planned because of rain, but they kept us posted.',
  'Roof looks great. Took a couple of calls to get the final invoice sorted out.',
  'Happy with the result. A few shingle wrappers ended up in the side yard, otherwise very tidy.',
  'Solid job and fair price. Would have liked a heads-up text the morning of.',
  '{rep} was great. The crew was a little loud early in the morning but did good work.',
  'Very pleased with the {scope}. The dumpster sat on the driveway an extra two days.',
  'Quality work. Scheduling took longer than I expected.',
  ''
];
const THREE = [
  'The roof itself looks fine, but nobody told us the crew wasn\'t coming the first day. We took off work for nothing.',
  'Work was OK. Found nails in the grass a week later.',
  'Took almost six weeks from signing to install. Result is fine.',
  'Decent job but we had to call three times to get someone back out for the drip edge.',
  'Gutters look good but one downspout still pools by the foundation.'
];
const LOW = [
  'The roof is leaking again over the back bedroom after the first heavy rain. Called twice and nobody has come out yet.',
  'Crew left debris all over the yard and broke a section of my fence. Still waiting to hear back about it.',
  'We were told it would take one day. It took four, and the house was open to the weather overnight.',
  'Final bill was higher than the quote and nobody could explain why. Very disappointed.',
  'Two of the new shingles already blew off. I sent photos and haven\'t heard anything back.',
  'The siding seams don\'t line up on the front of the house. Not what we paid for.',
  'Nobody showed up on the scheduled day and no one called. Had to chase the office for an answer.'
];

const LOW_REPAIR = [
  'The roof is leaking again over the back bedroom after the first heavy rain. Called twice and nobody has come out yet.',
  'Paid for the repair and the stain on the ceiling is still growing. Nobody has called back.',
  'The tech was in and out in twenty minutes and the leak by the chimney is still there.'
];

/** What happened to one finished job's feedback request, from its plan alone. */
export function feedbackOutcome(plan: ProjectPlan, now: number, names: { rep?: string } = {}): FeedbackOutcome | null {
  if (!plan.completed_at) return null;
  const key = plan.key;
  const completed = +new Date(plan.completed_at);
  // Asked a day to three after the job, during the working day.
  const asked = new Date(completed + (1 + Math.floor(roll(key, 'delay') * 3)) * DAY);
  asked.setUTCHours(14 + Math.floor(roll(key, 'hour') * 8), Math.floor(roll(key, 'minute') * 60), 0, 0);
  const requested = +asked;
  if (requested > now - 2 * 3_600_000) return null;
  const c = roll(key, 'channel');
  const channels: Channel[] = c < 0.48 ? ['sms'] : c < 0.72 ? ['email'] : c < 0.88 ? ['sms', 'email'] : ['portal'];
  const age = now - requested;
  // Answered at all: most do, and the newest ones mostly have not yet.
  const engaged = roll(key, 'engaged');
  const opens = age < 2 * DAY ? engaged < 0.45 : engaged < 0.9;
  const rates = opens && (age < 2 * DAY ? roll(key, 'rates') < 0.5 : roll(key, 'rates') < 0.89);
  const openDelay = channels.includes('sms') ? (4 + roll(key, 'open') * 180) * MIN : (40 + roll(key, 'open') * 30 * 60) * MIN;
  const openedAt = opens ? Math.min(now - 30 * MIN, requested + openDelay) : 0;
  const r = roll(key, 'rating');
  const rating = !rates ? 0 : r < 0.61 ? 5 : r < 0.83 ? 4 : r < 0.91 ? 3 : r < 0.96 ? 2 : 1;
  const ratedAt = rates ? Math.min(now - 20 * MIN, openedAt + (1 + roll(key, 'rated') * 6) * MIN) : 0;
  const scope = plan.kind === 'repair' ? 'roof repair' : plan.trades.length > 1 ? 'roof, gutters and siding' : ({ roofing: 'new roof', gutters: 'gutters', siding: 'siding' } as const)[plan.trades[0]!] || 'project';
  const fill = (line: string) => line.replace('{rep}', names.rep || 'Our rep').replace('{scope}', scope);
  // A repair's complaint is about the repair, not a whole new roof or siding.
  const pool = rating === 5 ? FIVE : rating === 4 ? FOUR : rating === 3 ? THREE : plan.kind === 'repair' ? LOW_REPAIR : LOW;
  const writes = rating > 0 && (rating <= 3 || roll(key, 'writes') < (rating === 5 ? 0.66 : 0.6));
  const comment = writes ? fill(pick(pool, roll(key, 'comment'))) : '';
  const clicks: FeedbackOutcome['clicks'] = [];
  if (rating >= 4 && roll(key, 'review') < (rating === 5 ? 0.62 : 0.35)) {
    clicks.push({ id: 'google', label: 'Google', at: new Date(ratedAt + (20 + roll(key, 'click') * 70) * 1000).toISOString() });
    if (roll(key, 'facebook') < 0.12) clicks.push({ id: 'facebook', label: 'Facebook', at: new Date(ratedAt + (3 + roll(key, 'click2') * 5) * MIN).toISOString() });
  }
  return {
    channels, requested_at: new Date(requested).toISOString(),
    opened_at: opens ? new Date(openedAt).toISOString() : null,
    rated_at: rates ? new Date(ratedAt).toISOString() : null,
    rating, comment, clicks
  };
}

/** The finished jobs that were asked: those of the last six months, newest first, at most DEMO_FEEDBACK_MAX. */
export function feedbackPlans(plans: ProjectPlan[], now: number) {
  const from = now - DEMO_FEEDBACK_WINDOW_DAYS * DAY;
  return plans
    .filter(p => p.completed_at && +new Date(p.completed_at) >= from && +new Date(p.completed_at) < now)
    .sort((a, b) => b.completed_at!.localeCompare(a.completed_at!))
    .slice(0, DEMO_FEEDBACK_MAX);
}

export interface SeedFeedbackInput {
  orgId: string;
  branchId: string;
  now: number;
  plans: ProjectPlan[];
  projectId: (plan: ProjectPlan) => string;
  /** The rep's first name, for comments that mention them. */
  repName?: (plan: ProjectPlan) => Promise<string> | string;
}

/** Writes the feedback for the finished jobs among `plans` (`feedbackPlans`). Returns what it wrote. */
export async function seedDemoFeedback(input: SeedFeedbackInput) {
  const service = await import('../../feedback/service.js');
  const storage = await import('../../feedback/storage.js');
  const { readDocument } = await import('../../platform/storage.js');
  const counts = { requests: 0, created: 0, opened: 0, rated: 0, clicks: 0, skipped: 0 };
  const failures: string[] = [];
  const { settings } = await storage.readFeedbackSettings(input.orgId, input.branchId);
  const scale = Number(object(settings.survey).scale) || 5;
  const configured = new Set(list(object(settings.review).destinations).map(object).filter(d => d.enabled !== false && text(d.url)).map(d => text(d.id)));
  for (const plan of feedbackPlans(input.plans, input.now)) {
    const projectId = input.projectId(plan);
    try {
      if (!(await readDocument(input.orgId, 'projects', projectId).catch(() => null))) { counts.skipped++; continue; }
      const rep = text(await input.repName?.(plan)).split(/\s+/)[0] || '';
      const outcome = feedbackOutcome(plan, input.now, { rep });
      if (!outcome) { counts.skipped++; continue; }
      // The request and its public link, made when the invitation went out.
      const ensured = await atTime(outcome.requested_at, () => service.ensureFeedbackRequest(input.orgId, {
        project_id: projectId, branch_id: input.branchId, source_key: DEMO_FEEDBACK_SOURCE_KEY,
        source: { type: 'automation', automation_id: 'feedback.requestFinished.v1', demo_history: true }
      }));
      counts.requests++;
      if (ensured.created) counts.created++;
      const requestId = ensured.document.id;
      let data = object((await storage.readFeedbackRequestRecord(input.orgId, requestId)).data);
      const contact = object(data.contact);
      const token = text(data.public_token);
      // The invitation, as sendFeedbackRequest records it; nothing leaves the platform.
      if (!list(data.sends).length) {
        const channels = outcome.channels.filter(channel => channel === 'portal' || text(channel === 'sms' ? contact.phone : contact.email));
        const used: Channel[] = channels.length ? channels : ['portal'];
        await atTime(outcome.requested_at, () => storage.patchFeedbackRequestRecord(input.orgId, requestId, {
          status: 'sent',
          sends: used.map(channel => ({ channel, at: outcome.requested_at, ...(channel === 'sms' ? { to: text(contact.phone) } : channel === 'email' ? { to: text(contact.email), delivered: true } : { delivered: true }) })),
          delivery_channels: used, message_overrides: {}, last_sent_at: outcome.requested_at
        }));
      }
      if (outcome.opened_at && !text(data.opened_at)) {
        await atTime(outcome.opened_at, () => service.recordFeedbackOpen(token, { demo_history: true }));
        counts.opened++;
      }
      data = object((await storage.readFeedbackRequestRecord(input.orgId, requestId)).data);
      if (outcome.rated_at && !(Number(data.rating) > 0)) {
        const rating = Math.max(1, Math.min(scale, Math.round(outcome.rating * scale / 5)));
        await atTime(outcome.rated_at, () => service.submitFeedbackRating(token, { rating, comment: outcome.comment }, { demo_history: true }));
        counts.rated++;
      }
      data = object((await storage.readFeedbackRequestRecord(input.orgId, requestId)).data);
      if (outcome.clicks.length && !list(data.destination_clicks).length) {
        for (const click of outcome.clicks) {
          if (configured.has(click.id)) await atTime(click.at, () => service.recordFeedbackDestinationClick(token, click.id));
          else {
            // The company has not set this review site up (yet): the click is recorded as the customer made it.
            const clicks = list(object((await storage.readFeedbackRequestRecord(input.orgId, requestId)).data).destination_clicks);
            await atTime(click.at, () => storage.patchFeedbackRequestRecord(input.orgId, requestId, { destination_clicks: [...clicks, click] }));
          }
          counts.clicks++;
        }
      }
    } catch (error: any) {
      failures.push(`${plan.key}: ${text(error?.code ? `${error.code}: ${error.message}` : error?.message || error)}`.slice(0, 300));
    }
  }
  if (failures.length) throw Object.assign(new Error(`${failures.length} feedback request(s) failed; first: ${failures[0]}`), { details: { counts, failures: failures.slice(0, 5) } });
  return counts;
}
