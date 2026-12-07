/* public/libraries/apps/money/project-b.js
 * Version B of the project Financials tab (GP-607), a split-test version of project.money that only the development
 * tools audience can pick in More apps (docs/architecture/dev-console.md, "App versions"). Being built.
 */
(function(){
  const runtime = window.FirstMateEmbeddableApps;
  runtime?.registerApp?.({
    id: 'project.money',
    variant: 'b',
    kind: 'project_modal_app',
    terminologyKey: 'money.project_tab',
    icon: 'fa-dollar-sign',
    surfaces: ['project_modal'],
    regions: ['main'],
    requiresContext: ['project'],
    mount(context = {}){
      const root = context.panelRoot || context.roots?.main || context.root;
      if (root) root.innerHTML = '<div style="display:grid;place-items:center;height:100%;min-height:240px;color:var(--fm-text-muted,#667085);font-size:13px;font-weight:600">Version B is being built.</div>';
      return { unmount(){ if (root) root.innerHTML = ''; } };
    }
  });
})();
