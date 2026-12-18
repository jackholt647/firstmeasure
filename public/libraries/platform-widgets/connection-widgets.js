/* Connection widget (docs/architecture/external-connections.md, "One connection on its own").
 *
 * `connections.connection` is one connection exactly as Settings › Connections shows it: its header (state, what it is
 * connected to, its buttons) and its setup. `config.connection` names it: google_calendar, quickbooks, a lead source
 * with a connection of its own (google_lsa, facebook_lead_ads) or the id of a connection made with the assistant.
 * Settings opens every connection through this widget, and an assistant conversation or an agentic flow can open the
 * same one with platform_show_widget. The view itself is FirstMateConnections.mountConnection
 * (apps/settings/connections.js), loaded on first use; it reads and writes through the connection's own routes, which
 * authorize every request.
 */
(function(global){
  'use strict';
  if (global.FirstMateConnectionWidgets) return;
  const VERSION = '20261218-connection-panel3';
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
    return true;
  }
  global.FirstMateConnectionWidgets = { version:VERSION, render };
  if (!register()) global.addEventListener('load', register, { once:true });
})(window);
