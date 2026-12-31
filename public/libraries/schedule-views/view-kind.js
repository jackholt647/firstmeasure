/* public/libraries/schedule-views/view-kind.js
 * The schedule as a kind of view (docs/architecture/schedule-views.md "A schedule view", crm/kinds/schedule.ts): a saved view
 * of it, wherever views are shown, is the calendar, Team or Timeline of the Scheduling tab over the view's own filter.
 * The host draws the title, the layout switch, the filters and saving; this draws the days and what is on them. A range or
 * a setting changed here is an unsaved change of the view, like any other. */
(function(){
  'use strict';
  const Kinds = window.FirstMateViewKinds;
  if (!Kinds || Kinds.has('schedule')) return;
  const V = '20261231-gp775c', LAYOUT = { calendar:'calendar', team:'team', jobs:'timeline' };
  const text = (value) => String(value ?? '').trim();
  const list = (value) => (Array.isArray(value) ? value : []);
  let loading = null;
  function library(){
    if (window.FirstMateScheduleWidgets) return Promise.resolve(window.FirstMateScheduleWidgets);
    const css = `/libraries/schedule-views/widgets.css?v=${V}`;
    if (!document.querySelector('link[href*="/schedule-views/widgets.css"]')) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = css; document.head.append(link); }
    const one = (name, ready) => (ready() ? Promise.resolve() : new Promise((resolve, reject) => { const node = document.createElement('script'); node.src = `/libraries/schedule-views/${name}?v=${V}`; node.onload = resolve; node.onerror = () => { node.remove(); reject(new Error('The schedule could not be loaded')); }; document.head.append(node); }));
    loading ||= one('core.js', () => window.FirstMateScheduleViews).then(() => one('source.js', () => window.FirstMateScheduleViews.source)).then(() => window.FirstMateCompanyTime?.ready?.()).then(() => one('widgets.js', () => window.FirstMateScheduleWidgets))
      .then(() => window.FirstMateScheduleWidgets, (error) => { loading = null; throw error; });
    return loading;
  }
  /* The people and crews a filter names at its top, so Team has their rows only. */
  function whoIn(filter){
    if (text(filter?.match) === 'any') return [];
    return list(filter?.rules).filter((rule) => !rule.negate && ['in', 'equals', 'contains'].includes(rule.operator) && ['assigned_user_ids', 'crew_ids'].includes(rule.field))
      .flatMap((rule) => list([].concat(rule.value)).map(text).filter(Boolean).map((id) => (rule.field === 'crew_ids' ? id : id === '$me' ? 'me' : `organization_user:${id}`)));
  }
  function mount(node, host){
    let piece = null, alive = true, source = null, asked = '', layout = '';
    const definition = () => host.definition(), options = () => definition().options || {};
    const question = () => JSON.stringify([definition().filter, host.search?.() || '', host.scope || {}]);
    async function read({ from, until }){
      const items = [];
      let cursor = '';
      do {
        const ask = { range:{ from:from.toISOString(), to:until.toISOString() }, limit:1000, ...(cursor ? { cursor } : {}) };
        const page = await (host.read ? host.read(ask) : window.PlatformAPI.crm.query(host.orgId, { collection:'schedule', definition:definition(), search:host.search?.() || '', scope:host.scope || {}, ...ask }));
        items.push(...list(page.rows).map((row) => row.item));
        cursor = text(page.next);
      } while (cursor && alive && items.length < 5000);
      return items;
    }
    const config = () => { const range = options().range; return { layout:LAYOUT[definition().layout] || 'calendar', ...(range ? { range } : {}) }; };
    void library().then((widgets) => {
      if (!alive) return;
      asked = question(); layout = definition().layout;
      source = window.FirstMateScheduleViews.source({ orgId:host.orgId, read, who:() => whoIn(definition().filter) });
      const states = options().state || {};
      node.classList.add('fsw-page');
      piece = widgets.view(node, {
        orgId:host.orgId, config:config(), state:{ views:Object.fromEntries(Object.entries(states).map(([name, state]) => [LAYOUT[name] || name, { state }])) },
        own:{ source, changed({ range, state, layout:name }){
          if (!host.change || host.canChange === false) return;
          const id = Object.keys(LAYOUT).find((key) => LAYOUT[key] === name);
          host.change((draft) => { draft.options = { ...(draft.options || {}), ...(range ? { range } : {}), ...(state ? { state:{ ...(draft.options?.state || {}), [id]:state } } : {}) }; }, { save:false });
        } }
      });
    }, (error) => { if (alive) node.textContent = error.message; });
    return {
      update(){
        if (!piece) return;
        const next = question();
        if (next !== asked) { asked = next; void source.actions.reload(); }
        if (definition().layout !== layout) { layout = definition().layout; void piece.refresh(config()); }
      },
      refresh:() => source?.actions.reload(),
      destroy(){ alive = false; piece?.destroy(); node.classList.remove('fsw-page'); }
    };
  }
  Kinds.register('schedule', {
    mount,
    /** A row of the list opens where the item is changed. */
    open:(row) => { void library().then(() => window.FirstMateScheduleViews.source.open(row.id, row.project_id)); }
  });
})();
