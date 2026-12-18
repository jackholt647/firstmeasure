/* Lead source widget (GP-585; docs/architecture/lead-import.md, "Sources").
 *
 * `leads.source` is one tile of Settings › Lead import on its own, so the assistant can open the setup of one source
 * (Google Local Services Ads, the lead inbox, a provider set up as a connection) beside a conversation instead of the
 * whole page. `config.source` is a lead source id from `lead-import.sources` (the runtime reads it and passes it as
 * `data`); left out, the widget shows every source as tiles and opens one in place. The view itself is
 * FirstMateLeadSources.mountSource (apps/settings/connections.js), loaded on first use.
 */
(function(global){
  'use strict';
  if (global.FirstMateLeadSourceWidgets) return;
  const VERSION = '20261218-linkedin-x-tiktok';
  const script = new URL(`../apps/settings/connections.js?v=${VERSION}`, document.currentScript?.src || `${location.origin}/libraries/platform-widgets/lead-source-widgets.js`).href;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  let loading = null;
  function library(){
    if (global.FirstMateLeadSources?.mountSource) return Promise.resolve(global.FirstMateLeadSources);
    loading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script'); tag.src = script;
      tag.onload = () => global.FirstMateLeadSources ? resolve(global.FirstMateLeadSources) : reject(new Error('Lead sources could not load.'));
      tag.onerror = () => { loading = null; reject(new Error('Lead sources could not load.')); };
      document.head.append(tag);
    });
    return loading;
  }
  const branch = () => String(global.Portal?.branchModules?.currentBranchId?.() || global.__APP?.userBranchId || 'default').trim() || 'default';

  function render(root, { data, config, reference }){
    let alive = true, current = null, sources = Array.isArray(data?.sources) ? data.sources : null;
    const orgId = String(reference?.target?.organizationId || global.__APP?.userOrgId || '');
    root.innerHTML = '<div class="ls ls-widget"><p class="ls-meta">Loading…</p></div>';
    const host = root.firstElementChild;
    async function open(id, withBack){
      const L = await library();
      if (!alive) return;
      current?.destroy?.();
      host.replaceChildren();
      current = await L.mountSource(host, { orgId, branchId:branch(), source:id, sources, onBack: withBack ? () => { current?.destroy?.(); current = null; sources = null; grid(); } : null, onChanged: () => { sources = null; } });
      if (!alive) current?.destroy?.();
    }
    async function grid(){
      const L = await library();
      if (!alive) return;
      L.styles?.();
      sources ||= await L.read(orgId);
      host.innerHTML = `<div class="ls-grid">${sources.map((s) => `<button type="button" class="ls-tile" data-ls-source="${esc(s.id)}" data-status="${esc(s.status)}"><span class="ls-mark"${s.color ? ` style="--ls-brand:${esc(s.color)}"` : ''} aria-hidden="true"><i class="${esc(s.icon)}"></i></span><span class="ls-tile-text"><strong>${esc(s.title)}</strong><span>${esc(s.description)}</span></span></button>`).join('')}</div>`;
      host.querySelectorAll('[data-ls-source]').forEach((button) => button.addEventListener('click', () => open(button.dataset.lsSource, true).catch(fail)));
    }
    const fail = (error) => { if (alive) host.innerHTML = `<p class="ls-error">${esc(error?.message || 'This lead source could not be shown.')}</p>`; };
    (config?.source ? open(config.source, false) : grid()).catch(fail);
    return {
      async refresh(){ sources = null; if (current) await current.refresh?.(); else await grid(); },
      serialize(){ return {}; },
      destroy(){ alive = false; current?.destroy?.(); root.innerHTML = ''; }
    };
  }

  function register(){
    if (!global.FirstMateWidgets?.attachRenderer) return false;
    global.FirstMateWidgets.attachRenderer('leads.source', '1', render);
    return true;
  }
  if (!register()) global.addEventListener('load', register, { once:true });
  global.FirstMateLeadSourceWidgets = { version:VERSION, render };
})(window);
