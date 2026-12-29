/* Financials' platform widgets (docs/architecture/platform-widgets.md, financials-app.md): each is one of Financials' own
 * screens (libraries/apps/finance/app.js, `mountView`) in a smaller place, so the assistant, a dashboard and the tab show
 * and do the same. The screen decides what fits; nothing is drawn, timed or styled here. */
(function(global){
  'use strict';
  const text = (value) => String(value ?? '').trim();
  // Widget id -> the screen it is, given its configuration.
  const SCREENS = {
    overview:() => ({ view:'overview' }),
    list:(config) => ({ view:text(config.direction) === 'out' ? 'out' : 'in', list:text(config.list) }),
    jobs:() => ({ view:'jobs' }),
    attention:() => ({ view:'attention' }),
    project:() => ({ view:'profit' }),
    record:(config) => { if (!text(config.record_id)) throw Error('Choose a record_id to display the record.'); return { view:'one' }; },
    form:(config) => { if (!text(config.form)) throw Error('Choose the form to display.'); return { view:'one' }; }
  };
  for (const [name, screen] of Object.entries(SCREENS)) global.FirstMateWidgets.attachRenderer(`financials.${name}`, '1', (root, { config, context, reference, state, visible }) => {
    if (!global.FirstMateFinanceApp?.mountView) throw Error('The Financials view bundle is unavailable.');
    const target = reference.target;
    let view = null, drawn = '', shown = visible;
    const mount = (saved) => {
      drawn = JSON.stringify(config);
      view = global.FirstMateFinanceApp.mountView({ ...context, root, roots:{ main:root }, orgId:target.organizationId, instanceId:`finance-widget-${global.crypto.randomUUID()}`,
        params:{ ...config, ...saved, ...screen(config), ...(target.scope === 'project' ? { project_id:target.projectId } : {}) } });
      view.setActive(shown);
    };
    mount(state);
    return {
      // Another configuration (a dashboard's period or branch moved) is another screen; the same one reads again.
      refresh(){ if (JSON.stringify(config) === drawn) return view.refresh(); const saved = view.serialize(); view.destroy(); mount(saved); return undefined; },
      setVisible(value){ shown = !!value; view.setActive(shown); },
      serialize:() => view.serialize(),
      destroy:() => view.destroy()
    };
  });
})(window);
