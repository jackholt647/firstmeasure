// Views the CRM browser suites look at: one per way of looking, named after what they show, so a suite does not depend on
// which default views the config library ships. Each is everyone's and pinned, ahead of the defaults.
const LEADS = { match: 'all', rules: [{ field: 'state', operator: 'in', value: ['new_lead', 'open'] }] };
const every = (first) => [first, ...['overview', 'list', 'board', 'pipeline', 'tiles', 'map'].filter((id) => id !== first)];
const newest = [{ key: 'created_at', dir: 'desc' }];
export const TEST_VIEWS = {
  dashboard: ['Dashboard', 'opportunities', { filter: LEADS, layout: 'overview', layouts: ['overview'], group_by: 'stage_id', sort: newest, assistant_open: true, icon: 'fa-gauge-high' }],
  new_leads: ['New leads', 'opportunities', { filter: { match: 'all', rules: [{ field: 'state', operator: 'in', value: ['new_lead'] }] }, layout: 'list', layouts: every('list'), sort: newest, columns: ['contact_name', 'contact_phone', 'source_id', 'created_at', 'age_days'], icon: 'fa-bolt', description: 'Leads nobody has started a scope on yet.' }],
  pipeline: ['Pipeline', 'opportunities', { filter: LEADS, layout: 'board', layouts: every('board'), group_by: 'stage_id', sort: newest, icon: 'fa-table-columns' }],
  lead_pipeline: ['Lead pipeline', 'opportunities', { filter: LEADS, layout: 'pipeline', layouts: ['pipeline'], group_by: 'stage_id', sort: newest, icon: 'fa-diagram-next' }],
  follow_ups_due: ['To-dos due', 'follow_ups', { filter: { match: 'all', rules: [{ field: 'due_at', operator: 'before', value: 'now+1d' }] }, layout: 'list', layouts: ['list'], sort: [{ key: 'due_at', dir: 'asc' }], icon: 'fa-phone-volume' }],
  upcoming_appointments: ['Upcoming appointments', 'appointments', { filter: { match: 'all', rules: [{ field: 'upcoming', operator: 'equals', value: true }] }, layout: 'calendar', layouts: ['calendar', 'list'], sort: [{ key: 'start_at', dir: 'asc' }], icon: 'fa-calendar-check' }],
  project_stages: ['Project stages', 'projects', { layout: 'board', layouts: ['board'], group_by: 'stage_id', sort: newest, icon: 'fa-table-columns' }],
  my_projects: ['My Projects', 'projects', { layout: 'map', layouts: ['map', 'board', 'tiles', 'list'], group_by: 'stage_id', sort: newest, icon: 'fa-briefcase' }],
  my_contacts: ['My Contacts', 'contacts', { layout: 'tiles', layouts: ['tiles', 'list'], sort: [{ key: 'name', dir: 'asc' }], icon: 'fa-address-book' }]
};
export async function placeTestViews(orgId, keys = Object.keys(TEST_VIEWS)) {
  const { crmViewStore, viewDefinitionSchema } = await import('../../crm/views.ts');
  const now = new Date().toISOString();
  // The suites have a Dashboard of their own: the one that ships steps aside, as it does for a company that kept its old one.
  if (keys.includes('dashboard')) await crmViewStore().prepare("UPDATE crm_views SET deleted_at=? WHERE organization_id=? AND preset_key='company_dashboard'").run(now, orgId);
  for (const key of keys) {
    const [name, collection, definition] = TEST_VIEWS[key];
    await crmViewStore().prepare(`INSERT INTO crm_views(organization_id,id,collection,name,definition_json,owner_user_id,visibility,role_ids_json,default_role_ids_json,preset_key,library_sha,position,created_at,updated_at) VALUES(?,?,?,?,?,'','everyone','[]','["*"]',?,'own',?,?,?)`)
      .run(orgId, `view_${key}`, collection, name, JSON.stringify(viewDefinitionSchema.parse(definition)), key, Object.keys(TEST_VIEWS).indexOf(key) - 20, now, now);
  }
}
