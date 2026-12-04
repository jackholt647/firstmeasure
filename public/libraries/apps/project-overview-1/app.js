/* public/libraries/apps/project-overview-1/app.js
 * Overview 1 (GP-503): one of three competing redesigns of the project window's Overview tab. Placeholder until its
 * design lands. The original Overview (project-map/app.js) and the report order's map are not touched.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  if (!runtime?.registerApp) return;

  function panelHtml(){
    return '<div class="fm-overview-1" data-project-overview-1 style="padding:24px;color:#667085">Overview 1 is being built.</div>';
  }

  function mount(context = {}){
    const root = context.panelRoot || context.roots?.main || null;
    if (root && !root.querySelector('[data-project-overview-1]')) root.innerHTML = panelHtml();
    return api;
  }

  const api = { mount, activate: mount, reset(){}, destroy(){}, unmount(){} };

  runtime.registerApp({
    id: 'project.overview_1',
    kind: 'project_modal_app',
    title: 'Overview 1',
    label: 'Overview 1',
    icon: 'fa-gauge-high',
    order: 11,
    visible: true,
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    panelHtml,
    mount
  });
})();
