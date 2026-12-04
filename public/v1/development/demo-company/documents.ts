/**
 * Development-only: the demo company's documents as if its owner had finished the document setup (documents/setup.ts,
 * `applyDocumentSetup`, run as the owner for each kind): a Good / Better / Best roofing proposal in one style, an
 * invoice, a change order and a completion certificate, each its type's default and pinned in New document. Beside the
 * roofing proposal, a gutter estimate and a siding proposal, the company's own templates copied from the library's.
 *
 * Payment schedule: 40% deposit at signing, 30% when work starts, 30% when it is done. It is the company's default
 * schedule (the proposal delivery defaults a generated proposal takes) and every proposal template's default, so a
 * proposal made any way starts with it. It is data: change it in the proposal flow or a template, never here.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import type { JsonObject } from '../../platform/storage.js';
import type { DemoTrades } from './profile.js';

export const DEMO_THEME_ID = 'thm_clean';
export const DEMO_SCHEDULE_LABEL = '40/30/30';
export const DEMO_TEMPLATES = { gutters: 'tpl_demo_gutters_estimate', siding: 'tpl_demo_siding_proposal' } as const;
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

/** The company's own copy of a library template (a library refresh never changes it). */
async function ownCopy(ctx: PlatformAuthContext, id: string, from: string, name: string, description: string) {
  const storage = await import('../../documents/storage.js');
  if (await storage.readDocumentTemplate(ctx.orgId, id).catch(() => null)) return false;
  const base = await storage.readDocumentTemplate(ctx.orgId, from) as JsonObject;
  const version = await storage.readDocumentTemplateVersion(ctx.orgId, from, Number(base.current_version || 0) || undefined) as JsonObject;
  const { preset: _preset, preset_id: _presetId, library: _library, based_on_preset: _basedOn, default: _default, default_for_type: _forType, ...metadata } = object(base.metadata);
  // The library template is a roofing one: its materials recipe builds a roof (a "Roof replacement" set from the
  // shingles) when a proposal is signed. A gutter or siding job has no roof to build, so the copy leaves it out and the
  // job's materials are listed for its own trade.
  const definition = structuredClone(object(version.definition));
  const program = object(definition.program);
  if (program.deliverables !== undefined) { const { deliverables: _deliverables, ...rest } = program; definition.program = rest; }
  await storage.createDocumentTemplate(ctx.orgId, { id, name, description, document_type: text(base.document_type) || 'proposal', tags: base.tags || [], status: 'active', definition, metadata: { ...metadata, demo_company: true, based_on: from } }, ctx);
  return true;
}

export async function installDemoDocuments(ctx: PlatformAuthContext, trades: DemoTrades) {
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
  const templates: { proposal: Partial<Record<'roofing' | 'gutters' | 'siding', string>>; invoice: string; change_order: string; completion_certificate: string } = {
    proposal: {}, invoice: setupTemplateId('invoice'), change_order: setupTemplateId('change_order'), completion_certificate: setupTemplateId('completion_certificate')
  };
  if (trades.roofing) templates.proposal.roofing = setupTemplateId('proposal');
  if (trades.gutters) {
    await ownCopy(ctx, DEMO_TEMPLATES.gutters, 'tpl_instant_roofing_gutters', 'Gutters · Estimate', 'Seamless gutters and downspouts on their own or with a roof: removal, new gutters, guards as an option.');
    templates.proposal.gutters = DEMO_TEMPLATES.gutters;
  }
  if (trades.siding) {
    await ownCopy(ctx, DEMO_TEMPLATES.siding, 'tpl_instant_roofing_detailed', 'Siding · Itemized proposal', 'Every siding line priced from the wall measurements and the price book: siding, wrap, trim, soffit and fascia.');
    templates.proposal.siding = DEMO_TEMPLATES.siding;
  }
  // Every proposal template starts with the company's schedule. The Good / Better / Best proposal is the default even
  // with roofing off (a gutter or siding company still has a proposal of its type), so it gets it too.
  for (const id of new Set([setupTemplateId('proposal'), ...Object.values(templates.proposal)])) await setTemplateDefaults(ctx, id, { payment_schedule: rows });
  if (templates.proposal.siding) await setTemplateDefaults(ctx, templates.proposal.siding, { show_line_prices: true });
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
  // The trade proposals are pinned in New document beside the setup's own.
  const pins = (await readPinnedTemplateIds(ctx.orgId)) ?? DEFAULT_PINNED_TEMPLATE_IDS;
  const wanted = [...new Set([...pins.slice(0, 1), ...[templates.proposal.gutters, templates.proposal.siding].filter((id): id is string => !!id), ...pins.slice(1)])];
  if (!same(wanted, pins)) await savePinnedTemplateIds(ctx.orgId, wanted);
  return { templates, paymentSchedule: rows };
}
