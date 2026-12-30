/* portal_scripts/requests.js
 *
 * Requests in the staff portal (GP-779): the sidebar item and the address. The page itself is
 * /libraries/product-requests/staff.js, loaded when it is first opened (docs/architecture/product-requests.md, "The staff
 * page"). index.php prints this file for platform administrators only, and the server answers nobody else.
 *
 * #requests/<topic id>?q=…&type=… opens one topic over a list; Back and Forward move between them.
 */
(function(){
  if (!window.Portal) return;
  const ID = 'requests', HASH = `#${ID}`;
  const VERSION = new URL(document.currentScript.src).searchParams.get('v') || '';
  const own = (hash) => hash === HASH || hash.startsWith(`${HASH}/`) || hash.startsWith(`${HASH}?`);
  const routeOf = (hash) => own(hash) ? hash.slice(HASH.length).replace(/^\//, '') : '';
  const hashOf = (route) => `${HASH}${route ? route.startsWith('?') ? route : `/${route}` : ''}`;
  let page = null, loading = null, before = '';

  function load(){
    return loading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = `/libraries/product-requests/staff.js?v=${encodeURIComponent(VERSION)}`;
      script.onload = resolve;
      script.onerror = () => { script.remove(); loading = null; reject(new Error('Requests could not be loaded. Try again.')); };
      document.head.appendChild(script);
    });
  }
  function onRoute(route, how){
    const hash = hashOf(route);
    if (hash === location.hash) return;
    if (how === 'push') { history.pushState(null, '', hash); return; }
    // What was opened from here and is closed again goes back to that entry: a new one like it would be a Back that does nothing.
    const entries = window.navigation?.entries?.() || [], last = entries[window.navigation?.currentEntry?.index - 1];
    if (how === 'close' && last?.url === new URL(hash, location.href).href) { history.back(); return; }
    history.replaceState(null, '', hash);
  }
  async function show(){
    if (!own(location.hash)) history.pushState(null, '', page ? hashOf(page.last) : HASH);
    if (page) { page.show(routeOf(location.hash)); page.refresh(); return; }
    const host = document.getElementById(`view-${ID}`);
    try { await load(); } catch (error) { host.textContent = error.message; return; }
    if (page) return;
    host.textContent = '';
    page = window.FirstMateStaffRequests.mount(host, {
      basePath:`${String(window.Portal.cfg.endpoints.internal).replace(/\/+$/, '')}/product-requests`,
      route:routeOf(location.hash),
      onRoute(route, how){ page.last = route; onRoute(route, how); }
    });
    page.last = routeOf(location.hash);
  }

  const switchBefore = window.Portal.switchView.bind(window.Portal);
  window.Portal.switchView = async function(id, btn){
    const from = window.Portal._currentView;
    if (id === ID && from !== ID) before = from || '';
    const result = await switchBefore(id, btn);
    // A slower switch asked for earlier can end after this one: only the page that is open now has a say.
    if (window.Portal._currentView !== id) return result;
    if (id === ID) await show();
    // Another page has its own address: this one's is not left standing over it.
    else if (own(location.hash)) history.pushState(null, '', location.pathname + location.search);
    return result;
  };
  const open = () => window.Portal.switchView(ID, document.getElementById(`nav-${ID}`));
  window.addEventListener('popstate', () => {
    if (own(location.hash)) {
      if (window.Portal._currentView !== ID) { open(); return; }
      if (page) { page.last = routeOf(location.hash); page.show(page.last); }
    } else if (window.Portal._currentView === ID) {
      const id = before || window.Portal.cfg.default_view || 'projects';
      window.Portal.switchView(id, document.getElementById(`nav-${id}`) || document.querySelector(`[onclick*="switchView('${id}'"]`));
    }
  });

  document.addEventListener('DOMContentLoaded', () => {
    const views = document.getElementById('portalPluginViews');
    if (!views) return;
    const host = document.createElement('div');
    host.id = `view-${ID}`;
    host.style.display = 'none';
    views.appendChild(host);
    // The page scrolls inside itself: it is as tall as the room under the status bar.
    const style = document.createElement('style');
    style.textContent = `#view-${ID}{height:100%}#portalPluginViews:has(>#view-${ID}[style*="block"]){flex:1 1 0;min-height:0}`;
    document.head.appendChild(style);
    window.Portal.registerPlugin({ id:ID, title:'Requests', iconClass:'fas fa-inbox' });
    if (own(location.hash)) open();
  });
})();
