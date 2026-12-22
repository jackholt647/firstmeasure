/**
 * Development-only: the demo company's CRM extras. The roofing Dashboard view (crm/presets.ts, GP-716: the first view
 * everyone sees), the referral partners preset (crm/presets.ts: the Partner stage contact field, the Referral partners
 * board and its contact automations) and a few synthetic partners on it, so the board and its overview have something
 * to show. Stable contact ids; a partner that is already there is left as it is.
 */
import type { PlatformAuthContext } from '../../platform/auth.js';
import { PlatformError } from '../../platform/errors.js';

const PARTNERS = [
  { id: 'contact_demo_partner_1', first_name: 'Dana', last_name: 'Whitaker', company: 'Whitaker Realty Group (synthetic)', stage: 'top_partner' },
  { id: 'contact_demo_partner_2', first_name: 'Luis', last_name: 'Ortega', company: 'Keystone Insurance Agency (synthetic)', stage: 'referring' },
  { id: 'contact_demo_partner_3', first_name: 'Priya', last_name: 'Raman', company: 'Northside Homes Realty (synthetic)', stage: 'introduced' },
  { id: 'contact_demo_partner_4', first_name: 'Grant', last_name: 'Holloway', company: 'Holloway Property Management (synthetic)', stage: 'new_partner' },
  { id: 'contact_demo_partner_5', first_name: 'Megan', last_name: 'Cole', company: 'Cole & Co. Realtors (synthetic)', stage: 'dormant' }
];

export async function installDemoCrm(ctx: PlatformAuthContext) {
  const { DASHBOARD_VIEW, installReferralPartners, PARTNER_FIELD, PARTNER_TAG } = await import('../../crm/presets.js');
  const { installPresetViews } = await import('../../crm/views.js');
  const dashboard = await installPresetViews(ctx.orgId, [DASHBOARD_VIEW]);
  const added = await installReferralPartners(ctx.orgId, ctx.userId);
  const { createContact } = await import('../../contacts/records.js');
  let partners = 0;
  for (const [index, partner] of PARTNERS.entries()) {
    try {
      await createContact(ctx.orgId, {
        first_name: partner.first_name, last_name: partner.last_name, name: `${partner.first_name} ${partner.last_name}`, company: partner.company,
        // Synthetic: 555-01xx numbers and example.com addresses reach nobody.
        phone: `+1513555${String(150 + index).padStart(4, '0')}`, email: `${partner.first_name.toLowerCase()}@example.com`,
        tags: [PARTNER_TAG], branch_ids: ['default'], custom_field_values: { [PARTNER_FIELD]: partner.stage }
      }, { id: partner.id });
      partners++;
    } catch (error) {
      if (!(error instanceof PlatformError && error.code === 'contact_exists')) throw error;
    }
  }
  return { ...added, dashboard, partners };
}
