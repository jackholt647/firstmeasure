/* public/libraries/apps/people/settings.js
 *
 * Settings › People in the settings frame (settings-kit, docs/architecture/settings.md). The pages are People's own
 * (people-settings.js names them): each keeps its list and its windows, and uses the frame's title and header.
 * Read when the category is first opened (KIT_FILES in settings/company.js).
 */
(function(){
  'use strict';
  const People = window.FirstMatePeople;
  const S = window.FirstMateSettingsKit.create({ id:'people', title:() => People.kit.t('people', 'People'), icon:'fa-user-group', old:{ connections:'subcontractors', crews:'groups' } });
  /* What "needs attention" opens a page with; it is not part of the address. */
  let filter = '';
  const style = document.createElement('style');
  style.id = 'pp_settings_css';
  style.textContent = `
    .pp-settings-page{height:100%;padding:10px 26px 34px;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:thin;touch-action:pan-y}
    .fmst[data-size=small] .pp-settings-page{padding:8px 14px 32px}
  `;
  document.head.appendChild(style);

  People.settings.views().forEach((view) => S.define({
    id:view.id, icon:view.icon, title:view.label, wide:true, overlay:true,
    allowed:() => People.settings.available().includes(view),
    mount(host, ctx, entity){
      const head = ctx.host.querySelector('.fmst-head');
      host.innerHTML = '<div class="pp-settings-page"></div>';
      const opened = filter;
      filter = '';
      const page = People.views.get(view.id)(host.firstElementChild, {
        entity, filter:opened, frame:{ head, tools:head.querySelector('[data-tools]') },
        go(id, key = '', next = ''){ filter = next; ctx.go(id, key); },
        /* Which window is open belongs to the address, so a link or a refresh opens it again. */
        onEntity:(key) => ctx.at(key || '')
      });
      /* What groups, departments and outside companies are called arrives with the data. */
      const unsubscribe = People.data.subscribe((state, change) => { if (change?.type === 'load') ctx.names(); });
      let read = Date.now();
      return {
        seen(){ if (Date.now() - read > 15000) { read = Date.now(); page.refresh(); } },
        destroy(){ unsubscribe(); People.hoverCard?.hide(); page.destroy(); }
      };
    }
  }));
})();
