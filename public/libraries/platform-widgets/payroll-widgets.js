/* Payroll's platform widgets (docs/architecture/platform-widgets.md, payroll-app.md): each is one of Payroll's own
 * screens (libraries/apps/payroll/core.js, "Views") in a smaller place, so a dashboard, the assistant and the tab show
 * and do the same. The screen decides what fits; nothing is drawn, timed or styled here. */
(function(global){
  'use strict';
  // Widget id -> the Payroll view it shows (apps/payroll/app.js VIEWS). Someone with only the time clock gets their own shifts from `timesheets`.
  const VIEWS = { upcoming:'upcoming', review:'review', timesheets:'timesheets', my_timesheets:'timesheets', payees:'payees', history:'history', exports:'exports', approvals:'approvals', mine:'mine', my_earnings:'mine', settings:'settings' };
  const payroll = () => { const app = global.FirstMatePayroll, core = global.FirstMatePayrollCore; if (!app?.mountView || !core) throw Error('The payroll view bundle is unavailable.'); return { app, core }; };
  const text = (value) => String(value ?? '').trim();

  /* Mounts what `show(root, options)` returns ({ setActive, refresh, serialize, destroy }) for as long as the widget
     lives, and again when it is given another configuration (a dashboard's period moved). */
  function attach(name, show){
    global.FirstMateWidgets.attachRenderer(`payroll.${name}`, '1', (root, { config, context, reference, state, visible }) => {
      let instance = null, drawn = '', shown = visible;
      const mount = (saved) => {
        drawn = JSON.stringify(config);
        instance = show(root, { ...context, root, roots:{ main:root }, orgId:reference.target.organizationId, instanceId:`payroll-widget-${global.crypto.randomUUID()}`, params:{ ...config, ...saved, widget:true } });
        instance.setActive?.(shown);
      };
      mount(state);
      return {
        refresh(){
          if (JSON.stringify(config) === drawn) return instance.refresh?.();
          const saved = instance.serialize?.() || {};
          instance.destroy();
          mount(saved);
          return undefined;
        },
        setVisible(value){ shown = !!value; instance.setActive?.(shown); },
        serialize:() => instance.serialize?.() || {},
        destroy:() => instance.destroy()
      };
    });
  }
  /** A Payroll view, with the app's own answer for someone who may not see it. */
  const view = (id, more = {}) => (root, context) => payroll().app.mountView({ ...context, params:{ ...context.params, standalone:id, ...more } });
  /** A screen that is not one of the app's tabs, for someone who may see it. */
  function screen(id, needs, root, context, more = {}){
    const { app, core } = payroll();
    if (!core.allows(needs, context)) return app.mountView({ ...context, params:{ standalone:'payees' } });
    return core.mountView(id, root, { ...context, params:{ ...context.params, ...more } });
  }

  for (const [name, id] of Object.entries(VIEWS)) attach(name, view(id, name === 'my_timesheets' ? { mine:true } : {}));
  attach('ledger', (root, context) => screen('ledger', 'earnings.why', root, context));
  attach('commissions', (root, context) => screen('ledger', 'earnings.why', root, context, { kind:'commission' }));
  // One pay run on its own. A named approver sees it among the runs waiting for them.
  attach('batch', (root, context) => {
    const { core } = payroll(), run = text(context.params.batch_id);
    if (!run) throw Error('Choose a batch_id to display the run.');
    return view(core.allows('view.runs', context) ? 'upcoming' : 'approvals', { run_id:run })(root, context);
  });
  // One person, group or company: what they are owed and why.
  attach('earnings', (root, context) => {
    if (!text(context.params.payee_id)) throw Error('Choose a payee_id to display earnings.');
    return screen('person', 'earnings.why', root, context);
  });
})(window);
