/* Connection widget (docs/architecture/external-connections.md, "One connection on its own").
 *
 * `connections.connection` is one connection exactly as Settings › Connections shows it: its header (state, what it is
 * connected to, its buttons) and its setup. `config.connection` names it: google_calendar, outlook_calendar, apple_calendar, quickbooks, a lead source
 * with a connection of its own (google_ads, facebook_lead_ads) or the id of a connection made with the assistant.
 * Settings opens every connection through this widget, and an assistant conversation or an agentic flow can open the
 * same one with platform_show_widget. The view itself is FirstMateConnections.mountConnection
 * (apps/settings/connections.js), loaded on first use; it reads and writes through the connection's own routes, which
 * authorize every request.
 *
 * `quickbooks.records`, `quickbooks.customers` and `quickbooks.settings` are the three views of the QuickBooks page
 * (docs/architecture/quickbooks.md, "The widgets"): the lists are quickbooks-widgets.js, loaded on first use.
 */
(function(global){
  'use strict';
  if (global.FirstMateConnectionWidgets) return;
  const VERSION = '20261221-calendars';
  const script = new URL(`../apps/settings/connections.js?v=${VERSION}`, document.currentScript?.src || `${location.origin}/libraries/platform-widgets/connection-widgets.js`).href;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  let loading = null;
  function library(){
    if (global.FirstMateConnections?.mountConnection) return Promise.resolve(global.FirstMateConnections);
    loading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script'); tag.src = script;
      tag.onload = () => global.FirstMateConnections?.mountConnection ? resolve(global.FirstMateConnections) : reject(new Error('Connections could not load.'));
      tag.onerror = () => { loading = null; reject(new Error('Connections could not load.')); };
      document.head.append(tag);
    });
    return loading;
  }

  const quickbooksScript = new URL(`quickbooks-widgets.js?v=${VERSION}`, document.currentScript?.src || `${location.origin}/libraries/platform-widgets/connection-widgets.js`).href;
  let quickbooksLoading = null;
  function quickbooks(){
    if (global.FirstMateQuickBooks) return Promise.resolve(global.FirstMateQuickBooks);
    quickbooksLoading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script'); tag.src = quickbooksScript;
      tag.onload = () => global.FirstMateQuickBooks ? resolve(global.FirstMateQuickBooks) : reject(new Error('QuickBooks could not load.'));
      tag.onerror = () => { quickbooksLoading = null; reject(new Error('QuickBooks could not load.')); };
      document.head.append(tag);
    });
    return quickbooksLoading;
  }
  const quickbooksList = (mount) => (root, { config, reference, context }) => {
    let alive = true, view = null;
    const orgId = String(reference?.target?.organizationId || context?.target?.organizationId || global.__APP?.userOrgId || '');
    const host = document.createElement('div'); root.replaceChildren(host);
    const ready = quickbooks().then((Q) => { if (alive) { view = Q[mount](host, { orgId, config:{ ...config } }); return view.ready; } })
      .catch((error) => { if (alive) root.innerHTML = `<p class="ls-error">${esc(error?.message || 'QuickBooks could not be shown.')}</p>`; });
    return { ready, async refresh(){ await view?.refresh(); }, serialize(){ return {}; }, destroy(){ alive = false; view?.destroy(); view = null; root.innerHTML = ''; } };
  };

  function render(root, { config, reference, context }){
    let alive = true, current = null;
    const orgId = String(reference?.target?.organizationId || context?.target?.organizationId || global.__APP?.userOrgId || '');
    root.innerHTML = '<div class="ls"><p class="ls-meta">Loading…</p></div>';
    const host = document.createElement('div');
    library().then(async (L) => {
      if (!alive) return;
      root.replaceChildren(host);
      current = await L.mountConnection(host, { orgId, connection: String(config?.connection || '') });
      if (!alive) current?.destroy?.();
    }).catch((error) => { if (alive) root.innerHTML = `<p class="ls-error">${esc(error?.message || 'This connection could not be shown.')}</p>`; });
    return {
      async refresh(){ await current?.refresh?.(); },
      serialize(){ return {}; },
      destroy(){ alive = false; current?.destroy?.(); current = null; root.innerHTML = ''; }
    };
  }

  function register(){
    if (!global.FirstMateWidgets?.attachRenderer) return false;
    global.FirstMateWidgets.attachRenderer('connections.connection', '1', render);
    global.FirstMateWidgets.attachRenderer('quickbooks.records', '1', quickbooksList('mountRecords'));
    global.FirstMateWidgets.attachRenderer('quickbooks.customers', '1', quickbooksList('mountCustomers'));
    global.FirstMateWidgets.attachRenderer('quickbooks.settings', '1', (root, input) => render(root, { ...input, config:{ connection:'quickbooks' } }));
    return true;
  }
  global.FirstMateConnectionWidgets = { version:VERSION, render };
  if (!register()) global.addEventListener('load', register, { once:true });
})(window);
