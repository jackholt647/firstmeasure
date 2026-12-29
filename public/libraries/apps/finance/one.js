/* public/libraries/apps/finance/one.js
 *
 * One record, or one form, on its own (docs/architecture/financials-app.md, "Widgets"): what the assistant puts in the
 * conversation and a dashboard keeps. It is the app's own panel filling the place it is in, so what it says and does is
 * the tab's.
 */
(function(){
  'use strict';
  const core = window.FirstMateFinance;
  if (!core) return;
  const { t, clean, obj, ui } = core;

  function mount(host, ctx){
    const record = clean(ctx.params.record_id), form = clean(ctx.params.form);
    let dead = false;
    host.classList.add('fmf-one');
    const open = () => core.load('record.js').then(() => {
      if (dead) return null;
      if (form) return core.record.openForm(ctx, form, { ...obj(ctx.params.values), record_id:record });
      return record ? core.record.open(ctx, record) : null;
    });
    // A form that was sent and has no record to show says it is done; a record that was put away is shown again.
    const onClosed = () => setTimeout(() => {
      if (dead || core.record.shown(ctx)) return;
      if (record && !form) void open();
      else { host.querySelector(':scope > .fms-state')?.remove(); host.insertAdjacentHTML('beforeend', ui.state({ icon:'fa-check', title:t('done', 'Done') })); }
    }, 60);
    host.addEventListener('fmf:panel-closed', onClosed);
    void open();
    return {
      refresh:() => ctx.data.reload(),
      context:() => ({ view:'record', record:core.record?.shown?.(ctx) || (record ? `record:${record}` : '') }),
      destroy(){ dead = true; host.removeEventListener('fmf:panel-closed', onClosed); }
    };
  }
  core.defineView('one', { mount });
})();
