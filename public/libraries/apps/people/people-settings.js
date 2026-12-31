/* public/libraries/apps/people/people-settings.js
 *
 * The pages of Settings › People: Overview, Users, Groups, Departments and
 * outside companies. This file only names them and says who has which; each
 * page registers its own mount with FirstMatePeople.views.register(id, mount),
 * and people/settings.js puts them in the settings frame (settings-kit) when
 * the category is opened.
 *
 * Adding a page: declare it in VIEWS and register its mount from its own file.
 * mount(host, context) receives context = { entity, filter, frame, onEntity(key),
 * go(viewId, entity, filter) } and returns { destroy(), refresh() }; frame is the
 * header it is a page of ({ head, tools }, see list-page.js).
 *
 *   FirstMatePeople.settings.views()      every page: { id, needs, icon, label() }
 *   FirstMatePeople.settings.available()  the pages this organization and person can use
 *
 * Route: ?sub=people&settingsView=<home|users|groups|departments|subcontractors>
 * and settingsEntity=<user:id|role:id|group:id|department:id|company:id> while a window is open.
 */
(function(){
  'use strict';
  const People = window.FirstMatePeople = window.FirstMatePeople || {};
  if (People.settings) return;
  const kit = People.kit;
  const { t, term } = kit;

  /* Groups and outside companies are named by the organization, never by us. */
  const groupsLabel = () => t('groups', 'Groups');
  const companiesLabel = () => People.data?.state?.loaded ? People.data.state.groupLabels.connectionPlural : term('workforce.organization_connection_plural', t('subcontractors', 'Subcontractors'));
  const departmentsLabel = () => (People.data?.state?.loaded && People.data.state.groupLabels.departmentPlural) || t('departments', 'Departments');
  const VIEWS = [
    { id:'home', needs:'home.view', icon:'fa-house', label:() => t('overview', 'Overview') },
    { id:'users', needs:'users.view', icon:'fa-users', label:() => t('users', 'Users') },
    { id:'groups', needs:'groups.view', icon:'fa-user-group', label:groupsLabel },
    { id:'departments', needs:'departments.view', icon:'fa-sitemap', label:departmentsLabel },
    { id:'subcontractors', needs:'companies.view', icon:'fa-building', label:companiesLabel }
  ];
  /* Only the pages this organization and user can use. An organization on the original model gets Users alone. */
  const available = () => { const list = VIEWS.filter((view) => !People.data?.allows || People.data.allows(view.needs)); return list.length ? list : VIEWS.filter((view) => view.id === 'users'); };
  const viewFor = (id) => available().find((view) => view.id === id) || available()[0];
  // Search groups aliases and unavailable-view fallbacks using the same route resolution as mounting.
  window.FirstMateSettingsSearch?.registerDestination?.('people', id => viewFor(id).id);

  People.settings = { views:() => VIEWS.slice(), available };
})();
