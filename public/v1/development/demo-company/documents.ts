/**
 * Development-only: the demo company's documents as if its owner had finished the document setup (documents/setup.ts,
 * `applyDocumentSetup`, run as the owner for each kind): one proposal ("Proposal", the setup's Good / Better / Best), an
 * invoice, a change order and a completion certificate, each its type's default and pinned in New document. There is
 * one proposal whatever the company's trades: what a proposal covers (roof, gutters, siding) is its `scope_pieces`,
 * chosen for the job, never a second template. Companies built before this had a gutter estimate and a siding proposal
 * beside it; running again archives them and takes their pins away.
 *
 * Payment schedule: 40% deposit at signing, 30% when work starts, 30% when it is done. It is the company's default
 * schedule (the proposal delivery defaults a generated proposal takes) and every proposal template's default, so a
 * proposal made any way starts with it. It is data: change it in the proposal flow or a template, never here.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoTrades } from './profile.js';

export const DEMO_THEME_ID = 'thm_margin';
export const DEMO_SCHEDULE_LABEL = '40/30/30';
export const DEMO_PROPOSAL_NAME = 'Proposal';
/** The per-trade proposals earlier demo companies had; a run archives them and unpins them. */
export const RETIRED_DEMO_TEMPLATES = ['tpl_demo_gutters_estimate', 'tpl_demo_siding_proposal'] as const;
const KINDS = ['proposal', 'invoice', 'change_order', 'completion_certificate'] as const;
const PROPOSAL_ANSWERS = { presentation: 'options', customer_changes: 'pick', detail: 'itemized', scope_write_up: true, proposal_kinds: 'retail' };

const object = (value: unknown): JsonObject => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
const text = (value: unknown) => String(value ?? '').trim();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function demoScheduleRows() {
  const { SCHEDULE_REPLIES, scheduleRows } = await import('../../documents/proposal-delivery.js');
  return scheduleRows(SCHEDULE_REPLIES[DEMO_SCHEDULE_LABEL]!);
}

/** A template's current definition with the schedule (and any other params) as its defaults; publishes only a change. */
async function setTemplateDefaults(ctx: PlatformAuthContext, templateId: string, defaults: Record<string, unknown>) {
  const storage = await import('../../documents/storage.js');
  const template = await storage.readDocumentTemplate(ctx.orgId, templateId) as JsonObject;
  const version = Number(template.current_version || 0);
  const current = await storage.readDocumentTemplateVersion(ctx.orgId, templateId, version || undefined) as JsonObject;
  const definition = structuredClone(object(current.definition));
  const params = object(definition.params);
  let changed = false;
  for (const [key, value] of Object.entries(defaults)) {
    const param = object(params[key]);
    if (!Object.keys(param).length || same(param.default, value)) continue;
    params[key] = { ...param, default: value };
    changed = true;
  }
  if (!changed) return false;
  definition.params = params;
  await storage.publishDocumentTemplate(ctx.orgId, templateId, { definition, metadata: object(template.metadata), expected_version: version }, ctx);
  return true;
}

export async function installDemoDocuments(ctx: PlatformAuthContext, _trades: DemoTrades) {
  const { initializePublication } = await import('../../platform/publication/bootstrap.js');
  const { userPublicationContext } = await import('../../platform/publication/context.js');
  const { applyDocumentSetup, setupTemplateId } = await import('../../documents/setup.js');
  const { readBranchModule, saveBranchModule } = await import('../../platform/storage.js');
  const { readPinnedTemplateIds, savePinnedTemplateIds, DEFAULT_PINNED_TEMPLATE_IDS } = await import('../../documents/settings.js');
  initializePublication();
  const pctx = userPublicationContext(ctx, { mode: 'command' });
  const setup = object(object(await readBranchModule(ctx.orgId, 'default', 'document_setup').catch(() => null))?.data);
  // A kind the setup already finished is left as it is: it may have been changed since.
  for (const kind of KINDS) {
    if (text(object(object(setup.kinds)[kind]).template_id)) continue;
    await applyDocumentSetup(pctx, ctx, { document_kind: kind, theme_id: DEMO_THEME_ID, ...(kind === 'proposal' ? PROPOSAL_ANSWERS : {}) });
  }
  const rows = await demoScheduleRows();
  const templates = { proposal: setupTemplateId('proposal'), invoice: setupTemplateId('invoice'), change_order: setupTemplateId('change_order'), completion_certificate: setupTemplateId('completion_certificate') };
  const storage = await import('../../documents/storage.js');
  // Named plainly: the one proposal, whatever the job is.
  const proposal = await storage.readDocumentTemplate(ctx.orgId, templates.proposal) as JsonObject;
  if (text(proposal.name) !== DEMO_PROPOSAL_NAME) await storage.patchDocumentTemplate(ctx.orgId, templates.proposal, { name: DEMO_PROPOSAL_NAME }, ctx);
  // It starts with the company's schedule.
  await setTemplateDefaults(ctx, templates.proposal, { payment_schedule: rows });
  // An earlier build's per-trade proposals go: archived (documents made from them keep them) and unpinned.
  for (const id of RETIRED_DEMO_TEMPLATES) {
    const old = await storage.readDocumentTemplate(ctx.orgId, id).catch(() => null) as JsonObject | null;
    if (old && object(old.metadata).demo_company === true && text(old.status) !== 'archived') await storage.archiveDocumentTemplate(ctx.orgId, id, ctx);
  }
  // The company's default schedule (what the proposal flow asks once and keeps).
  const delivery = object(object(await readBranchModule(ctx.orgId, 'default', 'proposal_delivery').catch(() => null))?.data);
  if (!same(delivery.payment_schedule, rows)) {
    await saveBranchModule(ctx.orgId, 'default', 'proposal_delivery', { data: { ...delivery, payment_schedule: rows, payment_schedule_label: DEMO_SCHEDULE_LABEL, asked: { ...object(delivery.asked), schedule: new Date().toISOString(), esign: new Date().toISOString(), send_mode: new Date().toISOString() } } }, { replace: true });
  }
  // Sending: the portal link with the PDF attached; e-signature is the documents.esign switch.
  const sending = object(object(await readBranchModule(ctx.orgId, 'default', 'document_settings').catch(() => null))?.data);
  if (sending.send_include_pdf !== true || sending.send_include_portal !== true) {
    await saveBranchModule(ctx.orgId, 'default', 'document_settings', { data: { ...sending, send_include_pdf: true, send_include_portal: true } }, { replace: true });
  }
  const pins = (await readPinnedTemplateIds(ctx.orgId)) ?? DEFAULT_PINNED_TEMPLATE_IDS;
  const wanted = pins.filter(id => !(RETIRED_DEMO_TEMPLATES as readonly string[]).includes(id));
  if (!same(wanted, pins)) await savePinnedTemplateIds(ctx.orgId, wanted);
  return { templates, paymentSchedule: rows };
}
