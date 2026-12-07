/* Automations widgets (docs/architecture/automations-app.md, "Widgets"): the Automations app's list and one entry,
 * as platform widgets so an agentic flow or the assistant can show them beside a conversation.
 *
 *   automations.inventory  config { topic?, missing?, text? }   selection { refs: ['A-7K3Q', ...] }
 *   automations.detail     config { ref }
 *
 * Registered at page start (a widget kind must be known before anything asks for it); the app itself
 * (apps/automations/app.js) waits until one is drawn and is loaded with FirstMateEmbeddableApps.need().
 */
(function(global){
  'use strict';
  if (global.FirstMateAutomationsWidgets) return;
  const clean = (value) => String(value ?? '').trim();
  const library = () => global.FirstMateAutomations?.mount ? Promise.resolve(global.FirstMateAutomations)
    : Promise.resolve(global.FirstMateEmbeddableApps?.need ? global.FirstMateEmbeddableApps.need('FirstMateAutomations') : null).then((found) => found?.mount ? found : global.FirstMateAutomations);
  const failed = (root, error) => { root.innerHTML = `<div style="padding:20px;color:#667085">${String(error?.message || 'Automations could not be loaded.').replace(/[&<>]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;' }[c]))}</div>`; };

  function inventory(root, { config = {}, reference, notifySelection }){
    let handle = null, alive = true;
    const orgId = clean(reference?.target?.organizationId);
    const ready = library().then((app) => {
      if (!alive) return;
      if (!app?.mountInventory) throw new Error('Automations could not be loaded.');
      handle = app.mountInventory(root, {
        orgId,
        filters: { topic: clean(config.topic), text: clean(config.text), missing: config.missing === true },
        onSelection: (refs) => notifySelection?.(refs.length ? { refs } : null, { label: refs.join(', ') })
      });
      return handle.ready;
    }).catch((error) => alive && failed(root, error));
    return {
      ready,
      refresh: () => handle?.reload?.(),
      selection: () => { const refs = handle?.selection?.() || []; return refs.length ? { refs } : null; },
      serialize: () => ({ selected: handle?.selection?.() || [] }),
      destroy(){ alive = false; handle?.destroy?.(); root.innerHTML = ''; }
    };
  }
  function detail(root, { config = {}, reference }){
    let handle = null, alive = true;
    const ready = library().then((app) => {
      if (!alive) return;
      if (!app?.mountDetail) throw new Error('Automations could not be loaded.');
      handle = app.mountDetail(root, { orgId: clean(reference?.target?.organizationId), ref: clean(config.ref) });
      return handle.ready;
    }).catch((error) => alive && failed(root, error));
    return { ready, refresh: () => handle?.reload?.(), destroy(){ alive = false; handle?.destroy?.(); root.innerHTML = ''; } };
  }

  function registerRenderers(){
    const widgets = global.FirstMateWidgets;
    if (!widgets?.attachRenderer) return false;
    widgets.attachRenderer('automations.inventory', '1', inventory);
    widgets.attachRenderer('automations.detail', '1', detail);
    return true;
  }
  if (!registerRenderers()) global.addEventListener('load', registerRenderers, { once: true });
  global.FirstMateAutomationsWidgets = { inventory, detail };
})(window);
