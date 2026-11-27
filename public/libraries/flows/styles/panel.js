/* libraries/flows/styles/panel.js
 * The `panel` style (v1 `surface: 'panel'` and `preview`): the card frame inline in its host (the CRM worklist, a
 * preview). Data: the `flow_style` library entry `panel`; parameter `header`.
 */
(function(){
  const F = window.FirstMateFlows;
  if (!F?.registerStyle) return;
  F.registerStyle('panel', {
    mount(host, ctx){ return F.frames.card(host, ctx); }
  });
})();
