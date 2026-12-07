/* The window view editor (GP-336, docs/architecture/window-view-editor.md).
 *
 * One editor for every entity window (the project window, the contact window): a thin "+" tab at the end of the
 * window's tab strip opens it over the open tab, under the same grey scrim as the portal's More apps. It lists the
 * window's apps (pinned ones are tabs; unpinned ones open from here; offered ones not started yet say "New" and open
 * their welcome) and the window's top-right buttons, which a person turns on or off. While it is open every tab
 * carries a pin.
 *
 * Pins and header buttons are personal: `window_views.<kind>` in the person's preferences (`/me/preferences`), lists
 * of ids that differ from the window's defaults (App experience's "Project window tab" option, a button's default).
 * The editor never decides who has an app: a window lists only the apps the person has.
 */
(function(root){
  'use strict';
  if (root.FirstMateWindowViewEditor) return;
  const LISTS = ['pinned', 'unpinned', 'header_on', 'header_off', 'order'];
  const clean = (value) => String(value ?? '').trim();
  const key = (value) => clean(value).toLowerCase();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const reducedMotion = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };

  // ---- Preferences --------------------------------------------------------------------------------------------
  function identity(){ return root.Portal?.currentUser?.identity || null; }
  function allViews(){
    const views = identity()?.preferences?.window_views;
    return views && typeof views === 'object' && !Array.isArray(views) ? views : {};
  }
  function view(kind){
    const entry = allViews()[kind];
    const out = {};
    for (const list of LISTS) out[list] = Array.isArray(entry?.[list]) ? entry[list].map(key).filter(Boolean) : [];
    return out;
  }
  /** Whether an app is a tab of a `kind` window: the person's pin or unpin, else `fallback` (the window's default). */
  function pinned(kind, appId, fallback = true){
    const id = key(appId), lists = view(kind);
    if (lists.pinned.includes(id)) return true;
    if (lists.unpinned.includes(id)) return false;
    return fallback !== false;
  }
  /** Whether a top-right button shows: the person's choice, else `fallback` (the button's default). */
  function headerShown(kind, id, fallback = true){
    const item = key(id), lists = view(kind);
    if (lists.header_on.includes(item)) return true;
    if (lists.header_off.includes(item)) return false;
    return fallback !== false;
  }
  // App experience's experience options (GP-563, docs/architecture/app-experience.md "Experience options"): settings of
  // the person's whole experience, sent with the session. A project window frame reads its own, else the portal's.
  function experienceOption(optionKey, fallback = true){
    for (const scope of [root, (() => { try { return root.parent; } catch (_) { return null; } })()]) {
      try {
        const value = scope?.Portal?.appExperience?.options?.[optionKey];
        if (typeof value === 'boolean') return value;
      } catch (_) {}
    }
    return fallback;
  }
  /** Whether the person arranges their own apps (Edit view, More apps). Off for crew roles by default. */
  function arrangeable(){ return experienceOption('arrange_apps', true) !== false; }
  /** A top-right button's default: App experience's `<kind>_button_<id>` option where there is one, else `fallback`. */
  function headerDefault(kind, id, fallback = true){ return experienceOption(`${key(kind)}_button_${key(id)}`, fallback !== false); }
  const channel = (() => { try { return new BroadcastChannel('fm-window-views'); } catch (_) { return null; } })();
  function adopt(views){
    const person = identity();
    if (!person) return;
    person.preferences = { ...(person.preferences || {}), window_views: views };
    root.dispatchEvent(new CustomEvent('fm:window-views:updated', { detail:{ views } }));
  }
  // The project window is its own frame: a choice made in one frame reaches the portal and every other window.
  if (channel) channel.onmessage = (event) => { if (event.data?.views && typeof event.data.views === 'object') adopt(event.data.views); };
  let saving = Promise.resolve();
  /** Sets one list choice. Shown at once; a failed save puts it back. */
  /** Changes some of a window kind's lists (`change(lists)` returns the names it changed). Shown at once; a failed
   *  save puts it back. */
  function commit(kind, change){
    const before = allViews();
    const lists = view(kind);
    const changed = change(lists) || [];
    if (!changed.length) return Promise.resolve();
    const next = { ...before, [kind]: Object.fromEntries(LISTS.map((list) => [list, lists[list]]).filter(([, ids]) => ids.length)) };
    adopt(next);
    const patch = { window_views:{ [kind]:Object.fromEntries(changed.map((list) => [list, lists[list]])) } };
    saving = saving.catch(() => null).then(async () => {
      const api = root.PlatformAPI?.preferences;
      if (typeof api?.patch !== 'function') throw Error('Preferences are not available.');
      const result = await api.patch(patch);
      const saved = result?.preferences?.window_views;
      if (saved && typeof saved === 'object') adopt(saved);
      channel?.postMessage({ views:allViews() });
    }).catch((error) => {
      adopt(before);
      root.PlatformUI?.showToast?.((globalThis.PlatformLanguage?.text("window-view-editor","m_b549b0348f526c","Your view could not be saved.") ?? "Your view could not be saved."));
      throw error;
    });
    return saving;
  }
  function choose(kind, { on, off }, id, value, fallback){
    const item = key(id);
    if (!item) return Promise.resolve();
    return commit(kind, (lists) => {
      lists[on] = lists[on].filter((entry) => entry !== item);
      lists[off] = lists[off].filter((entry) => entry !== item);
      if (value !== (fallback !== false)) lists[value ? on : off].push(item);
      return [on, off];
    });
  }
  const setPinned = (kind, appId, value, fallback = true) => choose(kind, { on:'pinned', off:'unpinned' }, appId, value, fallback);
  const setHeaderShown = (kind, id, value, fallback = true) => choose(kind, { on:'header_on', off:'header_off' }, id, value, fallback);
  // The person's tab order. Once a window has one it stays: an app started later keeps its place instead of moving
  // up from "New". An app the order does not list (new, or new to this person through a role) takes its default
  // place among the apps around it. Only the person changes the order, by dragging in the editor.
  const setOrder = (kind, ids) => commit(kind, (lists) => { lists.order = [...new Set((ids || []).map(key).filter(Boolean))]; return ['order']; });
  /** `items` (in their default order) in the person's order for `kind` (`idOf(item)` is its app id). An item the order
   *  does not list keeps its default place relative to the items around it: right after the listed item it follows
   *  by default, or first when none comes before it. */
  function sortByOrder(kind, items, idOf = (item) => item?.appId){
    const saved = view(kind).order;
    if (!saved.length) return [...items];
    const rank = (item) => saved.indexOf(key(idOf(item)));
    const listed = items.filter((item) => rank(item) >= 0).sort((a, b) => rank(a) - rank(b));
    const after = new Map(), leading = [];
    let anchor = null;
    for (const item of items) {
      if (rank(item) >= 0) { anchor = item; continue; }
      if (!anchor) { leading.push(item); continue; }
      if (!after.has(anchor)) after.set(anchor, []);
      after.get(anchor).push(item);
    }
    return [...leading, ...listed.flatMap((item) => [item, ...(after.get(item) || [])])];
  }
  /** The full order after the tabs in view were dragged into `shown`: each place a shown app held is taken by the
   *  next of `shown`, so apps that are not tabs (unpinned, offered) keep their places. */
  function placeShown(order, shown){
    const moved = (shown || []).map(key).filter(Boolean), set = new Set(moved);
    let next = 0;
    const out = (order || []).map(key).filter(Boolean).map((id) => set.has(id) ? moved[next++] : id);
    return [...out, ...moved.slice(next)];
  }
  const frozen = new Set();
  /** The first time a window is drawn for a person with no order, the order it showed becomes theirs. */
  function ensureOrder(kind, ids){
    if (frozen.has(kind) || view(kind).order.length || !identity()) return Promise.resolve();
    const list = (ids || []).map(key).filter(Boolean);
    if (list.length < 2) return Promise.resolve();
    frozen.add(kind);
    return setOrder(kind, list).catch(() => frozen.delete(kind));
  }

  // ---- Styles -------------------------------------------------------------------------------------------------
  function styles(doc = document){
    if (doc.getElementById('fmWindowViewEditorCss')) return;
    const style = doc.createElement('style');
    style.id = 'fmWindowViewEditorCss';
    style.textContent = `
.fm-wve-add{flex:0 0 auto!important;align-self:stretch;display:inline-flex!important;align-items:center;justify-content:center;width:26px!important;min-width:26px!important;max-width:26px!important;margin:0 0 0 2px!important;padding:0!important;border:0!important;border-radius:6px 6px 0 0;background:transparent!important;color:#98a2b3!important;font-size:11px;cursor:pointer;box-shadow:none!important;transition:color .15s ease,background .15s ease}
.fm-wve-add:hover,.fm-wve-add:focus-visible{color:var(--primary-readable,var(--primary,#d93025))!important;background:#f2f4f7!important;outline:none}
.fm-wve-add[aria-expanded=true]{color:#344054!important;background:transparent!important}
/* GP-480: open, the button is a close X in a small grey rounded square, not a filled cell. */
.fm-wve-add[aria-expanded=true]::before{content:'';position:absolute;top:50%;left:50%;width:24px;height:24px;border-radius:7px;background:#eaecf0;transform:translate(-50%,-50%);pointer-events:none}.fm-wve-add[aria-expanded=true]:hover::before,.fm-wve-add[aria-expanded=true]:focus-visible::before{background:#d0d5dd}
.fm-wve-add i{position:relative}
.fm-wve-add i{color:inherit!important;font-size:11px!important;transition:transform .2s cubic-bezier(.2,.9,.2,1)}.fm-wve-add[aria-expanded=true] i{transform:rotate(45deg)}
.fm-wve-add[hidden]{display:none!important}
.fm-wve-add.has-hidden:not([aria-expanded=true])::after{content:'';position:absolute;top:7px;right:5px;width:5px;height:5px;border-radius:50%;background:var(--primary,#d93025)}.fm-wve-add{position:relative}
.fm-wve-tab-pin{position:relative;display:inline-grid;place-items:center;width:18px;height:18px;margin-left:6px;border-radius:5px;background:#fff;color:#667085;box-shadow:inset 0 0 0 1.5px #d0d5dd;font-size:9px;line-height:1;cursor:pointer;transform:rotate(-12deg);flex:none;animation:fmWvePinIn .18s cubic-bezier(.2,.9,.2,1) both}
.fm-wve-tab-pin.is-pinned{background:#344054;color:#fff;box-shadow:0 3px 8px rgba(15,23,42,.22)}
/* The strip's own icon size (window-shell.js, button i) must not reach the pin's thumbtack: same size as a tile's pin. */
.fm-wve-tab-pin>i{font-size:9px!important;line-height:1!important;width:auto!important;height:auto!important}
.fm-wve-tab-pin:hover{box-shadow:inset 0 0 0 1.5px var(--primary,#d93025)}.fm-wve-tab-pin.is-pinned:hover{background:#1d2939}
.fm-shell-tabs.fm-wve-editing>[data-tab][draggable=true],[data-wve-strip].fm-wve-editing>[data-tab][draggable=true]{cursor:grab}
.fm-shell-tabs>[data-tab].fm-wve-tab-dragging,[data-wve-strip]>[data-tab].fm-wve-tab-dragging{opacity:.4}
.fm-wve-tab-unpinned .pv-tab-label,.fm-wve-tab-unpinned .pv-tab-icon{opacity:.55}
.fm-wve-overlay{position:absolute;inset:0;z-index:2147483000;display:flex;align-items:flex-start;justify-content:center;overflow:auto;overscroll-behavior:contain;padding:28px 24px 32px;box-sizing:border-box;background:rgba(16,24,40,.58);-webkit-backdrop-filter:blur(1.5px);backdrop-filter:blur(1.5px);animation:fmWveReveal .18s ease both}
.fm-wve-overlay.closing{pointer-events:none;animation:fmWveDismiss .18s ease both}
.fm-wve-panel{position:relative;width:min(760px,100%);display:flex;flex-direction:column;gap:22px;animation:fmWvePanelIn .3s cubic-bezier(.16,1,.3,1) both}
.fm-wve-head{display:flex;align-items:center;gap:10px;color:#fff}.fm-wve-head strong{flex:1;font-size:15px;font-weight:900;letter-spacing:-.01em}
.fm-wve-close{width:32px;height:32px;border:1px solid rgba(255,255,255,.16);border-radius:50%;background:rgba(255,255,255,.08);color:#fff;cursor:pointer}.fm-wve-close:hover,.fm-wve-close:focus-visible{background:rgba(255,255,255,.2);outline:none}
.fm-wve-section h3{margin:0 0 10px;color:rgba(255,255,255,.78);font-size:10px;font-weight:900;letter-spacing:.09em;text-transform:uppercase}
.fm-wve-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:14px}
.fm-wve-tile{position:relative;min-width:0;height:112px;border:1px solid #dfe3e8;border-radius:14px;background:#f2f4f7;box-shadow:0 9px 22px rgba(0,0,0,.14);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px 8px 10px;box-sizing:border-box;animation:fmWveTileIn .26s cubic-bezier(.16,1,.3,1) both;animation-delay:calc(var(--i,0) * 18ms)}
.fm-wve-tile.is-active{border-color:#fff;box-shadow:0 0 0 2px rgba(255,255,255,.9),0 9px 22px rgba(0,0,0,.18)}
.fm-wve-open{all:unset;position:absolute;inset:0;border-radius:inherit;cursor:pointer}.fm-wve-open:focus-visible{outline:2px solid #fff;outline-offset:2px}
.fm-wve-tile:hover{background:#fff}.fm-wve-tile[draggable=true]{cursor:grab}.fm-wve-tile.is-dragging{opacity:.35;border-style:dashed;box-shadow:none}
.fm-wve-icon{display:grid;place-items:center;width:40px;height:40px;border-radius:12px;background:#fff;color:var(--primary-readable,var(--primary,#d93025));font-size:17px;box-shadow:0 1px 2px rgba(16,24,40,.08);pointer-events:none}
.fm-wve-label{max-width:100%;color:#1d2939;font-size:12px;font-weight:800;line-height:1.2;text-align:center;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;pointer-events:none}
.fm-wve-tile.is-unpinned .fm-wve-icon,.fm-wve-tile.is-unpinned .fm-wve-label{opacity:.72}
.fm-wve-pin{position:absolute;z-index:2;top:7px;left:7px;display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:#fff;color:#667085;font-size:10px;box-shadow:inset 0 0 0 1.5px #d0d5dd,0 3px 8px rgba(15,23,42,.14);transform:rotate(-12deg);cursor:pointer;transition:background .15s ease,color .15s ease}
.fm-wve-pin.is-pinned{background:#344054;color:#fff;box-shadow:0 4px 10px rgba(15,23,42,.22)}
.fm-wve-pin.is-pop{animation:fmWvePinPop .26s cubic-bezier(.2,.9,.2,1)}
.fm-wve-pill{position:absolute;z-index:2;top:8px;right:8px;padding:2px 6px;border-radius:99px;background:#e8f5ee;color:#0f6b3a;font-size:9px;font-weight:900;line-height:1.3;pointer-events:none}
.fm-wve-pill.is-setup{background:#fff0cb;color:#794c00}.fm-wve-pill.is-coming_soon{background:#fff0cb;color:#794c00}
.fm-wve-switch{position:absolute;z-index:2;top:8px;right:8px;width:30px;height:18px;padding:0;border:0;border-radius:99px;background:#d0d5dd;cursor:pointer;transition:background .16s ease}
.fm-wve-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(16,24,40,.2);transition:transform .16s ease}
.fm-wve-switch[aria-checked=true]{background:var(--primary,#d93025)}.fm-wve-switch[aria-checked=true]::after{transform:translateX(12px)}
.fm-wve-switch:focus-visible{outline:2px solid #fff;outline-offset:2px}
.fm-wve-tile.is-off .fm-wve-icon,.fm-wve-tile.is-off .fm-wve-label{opacity:.5}
.fm-wve-hint{margin:0;color:rgba(255,255,255,.72);font-size:11px;font-weight:700}
@keyframes fmWveReveal{from{opacity:0}to{opacity:1}}@keyframes fmWveDismiss{from{opacity:1}to{opacity:0}}
@keyframes fmWvePanelIn{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}
@keyframes fmWveTileIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes fmWvePinIn{from{opacity:0;transform:rotate(-12deg) scale(.6)}to{opacity:1;transform:rotate(-12deg)}}
@keyframes fmWvePinPop{0%{transform:rotate(-12deg) scale(1)}45%{transform:rotate(-20deg) scale(1.22)}100%{transform:rotate(-12deg) scale(1)}}
.fm-wve-info{display:none;place-items:center;width:20px;height:20px;padding:0;border:0;border-radius:50%;background:transparent;color:rgba(255,255,255,.78);font-size:12px;cursor:pointer}.fm-wve-info[aria-expanded=true]{color:#fff}
/* A phone window's tabs show the pin under the icon: while editing, the strip grows so each has room. */
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs.fm-wve-editing{height:58px!important;min-height:58px!important}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs.fm-wve-editing>button{height:58px!important;min-height:58px!important;gap:7px!important;padding:6px 2px 8px!important}
.fm-entity-window .fm-shell-header:is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs.fm-wve-editing>button>.fm-wve-tab-pin{margin:0;width:20px;height:20px;border-radius:6px}
/* GP-480: a phone strip is a grid of equal columns; the narrow edit button would take a whole column and leave white
   on the right, so it sits in the strip's right padding and the tabs share the rest evenly. */
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs.fm-wve-has-add{position:relative;padding-right:28px!important;box-sizing:border-box}
.fm-entity-window .fm-shell-header:is(.r-window-bar,.fm-project-loading-header,.fm-contact-window-header):is([data-window-mobile=true],[data-window-narrow=true])>.fm-shell-tabs.fm-wve-has-add>.fm-wve-add{position:absolute!important;top:0;right:0;bottom:0;height:auto!important;min-height:0!important;margin:0!important;border-radius:0}
.fm-entity-window .fm-shell-header.r-window-bar:is([data-window-mobile=true],[data-window-narrow=true]):has(>.fm-shell-tabs.fm-wve-editing){grid-template-rows:48px 58px!important}
/* Phones: no title, the how-to behind an info button and smaller tiles, so the whole view fits without scrolling. */
@media(max-width:700px){.fm-wve-overlay{padding:12px 12px 16px}.fm-wve-panel{gap:14px}
.fm-wve-head{position:absolute;z-index:3;top:-5px;right:0}.fm-wve-head strong{display:none}.fm-wve-close{width:28px;height:28px}
.fm-wve-section h3{display:flex;align-items:center;gap:4px;min-height:20px;margin-bottom:8px}.fm-wve-info{display:inline-grid}
.fm-wve-section{display:flex;flex-direction:column}.fm-wve-section h3{order:-2}
.fm-wve-howto{display:none;order:-1}.fm-wve-panel.show-howto .fm-wve-howto{display:block;margin:0 0 10px!important}
.fm-wve-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.fm-wve-tile{height:78px;gap:4px;padding:20px 6px 6px;border-radius:12px;box-shadow:0 5px 14px rgba(0,0,0,.12)}
.fm-wve-icon{width:30px;height:30px;border-radius:9px;font-size:14px}
.fm-wve-label{display:block;font-size:11px;white-space:nowrap;text-overflow:ellipsis}
.fm-wve-pin{top:5px;left:5px;width:20px;height:20px;border-radius:6px;font-size:9px}
.fm-wve-pill{top:6px;right:6px;padding:1px 5px;font-size:8px}
.fm-wve-switch{top:6px;right:6px;width:26px;height:16px}.fm-wve-switch::after{width:12px;height:12px}.fm-wve-switch[aria-checked=true]::after{transform:translateX(10px)}}
@media(prefers-reduced-motion:reduce){.fm-wve-overlay,.fm-wve-panel,.fm-wve-tile,.fm-wve-tab-pin,.fm-wve-pin.is-pop{animation:none!important}.fm-wve-add i{transition:none}}`;
    (doc.head || doc.documentElement).append(style);
  }

  // An app with split-test versions carries the dev marker for picking one (development tools audience only).
  function variantMarker(appId){ try { return root.FirstMateEmbeddableApps?.variants?.marker?.(appId) || ''; } catch (_) { return ''; } }

  // ---- The editor ---------------------------------------------------------------------------------------------
  /**
   * create({ kind, strip, cover, apps, header, onOpenApp, onChange, onToggle, title })
   * - strip(): the tab strip element (its tabs are `[data-tab]` buttons); the "+" goes at its end.
   * - cover(): the element the editor covers (the window's content under the tabs).
   * - apps(): [{ appId, tabId, label, icon, pinned, defaultPinned, offered, pill:{label,kind}, active }], in the
   *   window's tab order.
   * - header(): [{ id, label, icon, shown, defaultShown }] the window's top-right buttons.
   * - onOpenApp(app): open that app's tab. onChange(): the person pinned or switched something; redraw.
   * - onToggle(open): the editor opened or closed (the window closes its left column while it is open).
   */
  function create(options = {}){
    const kind = key(options.kind) || 'project';
    let overlay = null, order = null, popped = '', disposed = false, howto = false;
    const strip = () => { try { return options.strip?.() || null; } catch (_) { return null; } };
    const apps = () => { try { return (options.apps?.() || []).filter((app) => app?.appId); } catch (_) { return []; } };
    const header = () => { try { return (options.header?.() || []).filter((item) => item?.id); } catch (_) { return []; } };
    const isOpen = () => !!overlay;
    // Something is not shown: an app that is not a tab (unpinned, or offered and not started) or a button turned off.
    const hasHidden = () => apps().some((app) => !app.pinned || app.offered) || header().some((item) => !item.shown);

    function decorate(){
      if (disposed) return;
      const tabs = strip();
      if (!tabs) return;
      styles(tabs.ownerDocument);
      let add = tabs.querySelector(':scope > [data-wve-add]');
      if (!add) {
        add = tabs.ownerDocument.createElement('button');
        add.type = 'button';
        add.className = 'fm-wve-add';
        add.dataset.wveAdd = '';
        add.innerHTML = '<i class="fas fa-plus" aria-hidden="true"></i>';
        add.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); toggle(); });
      }
      if (tabs.lastElementChild !== add) tabs.append(add);
      const words = 'Edit view';
      add.title = words;
      add.setAttribute('aria-label', words);
      add.setAttribute('aria-expanded', String(isOpen()));
      // Shown whenever the window has something to arrange (its tabs' order and pins, its top-right buttons), so a
      // choice can always be undone; marked when something is not shown yet (an unpinned or offered app, a button off).
      // Someone who does not arrange their own apps (crew, GP-563) has no "+": the window is as App experience gives it.
      add.hidden = !isOpen() && (!arrangeable() || (!apps().length && !header().length));
      add.classList.toggle('has-hidden', hasHidden());
      tabs.classList.toggle('fm-wve-editing', isOpen());
      tabs.classList.toggle('fm-wve-has-add', !add.hidden);
      bindStripReorder(tabs);
      const byTab = new Map(apps().map((app) => [clean(app.tabId), app]));
      tabs.querySelectorAll(':scope > [data-tab]').forEach((button) => {
        const app = byTab.get(clean(button.dataset.tab));
        let pin = button.querySelector(':scope > .fm-wve-tab-pin');
        if (!isOpen() || !app) {
          pin?.remove();
          button.classList.remove('fm-wve-tab-unpinned');
          if (button.dataset.wveDrag != null) { button.removeAttribute('draggable'); delete button.dataset.wveDrag; }
          return;
        }
        // While editing, the tabs themselves are dragged into place too (GP-387).
        button.draggable = true;
        button.dataset.wveDrag = '';
        if (!pin) {
          pin = tabs.ownerDocument.createElement('span');
          pin.className = 'fm-wve-tab-pin';
          pin.setAttribute('role', 'button');
          pin.tabIndex = 0;
          pin.innerHTML = '<i class="fas fa-thumbtack" aria-hidden="true"></i>';
          const act = (event) => { event.preventDefault(); event.stopPropagation(); togglePin(pin.dataset.wvePin); };
          pin.addEventListener('click', act);
          pin.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') act(event); });
          button.append(pin);
        }
        pin.dataset.wvePin = app.appId;
        pin.classList.toggle('is-pinned', !!app.pinned);
        pin.setAttribute('aria-pressed', String(!!app.pinned));
        const pinWords = app.pinned ? `Unpin ${app.label}` : `Pin ${app.label} as a tab`;
        pin.setAttribute('aria-label', pinWords);
        pin.title = pinWords;
        button.classList.toggle('fm-wve-tab-unpinned', !app.pinned);
      });
    }

    function togglePin(appId){
      const app = apps().find((entry) => entry.appId === appId);
      if (!app) return;
      popped = app.appId;
      const next = !app.pinned;
      const saved = setPinned(kind, app.appId, next, app.defaultPinned !== false);
      options.onChange?.();
      render();
      saved.then(() => root.PlatformUI?.showToast?.(next ? 'Pinned as a tab.' : 'Removed from the tabs. Open it from + any time.'))
        .catch(() => { options.onChange?.(); render(); });
    }
    function toggleHeader(id){
      const item = header().find((entry) => entry.id === id);
      if (!item) return;
      const saved = setHeaderShown(kind, item.id, !item.shown, item.defaultShown !== false);
      options.onChange?.();
      render();
      saved.catch(() => { options.onChange?.(); render(); });
    }

    function render(){
      decorate();
      if (!overlay) return;
      const list = apps();
      // Tiles keep the places they had when the editor opened, so pinning never moves one from under the pointer.
      if (!order) order = list.map((app) => app.appId);
      const rank = (app) => { const index = order.indexOf(app.appId); return index < 0 ? order.length : index; };
      const sorted = [...list].sort((a, b) => rank(a) - rank(b));
      const pop = popped; popped = '';
      const appTile = (app, index) => {
        const pinWords = app.pinned ? `Unpin ${app.label}` : `Pin ${app.label} as a tab`;
        const pill = app.pill?.label ? `<span class="fm-wve-pill is-${esc(clean(app.pill.kind).replace(/[^a-z_]/g, '') || 'new')}">${esc(app.pill.label)}</span>` : '';
        return `<article class="fm-wve-tile ${app.pinned ? 'is-pinned' : 'is-unpinned'}${app.active ? ' is-active' : ''}" style="--i:${index}" data-wve-app="${esc(app.appId)}" draggable="true">
          <button type="button" class="fm-wve-open" data-wve-open="${esc(app.appId)}" aria-label="${esc(`Open ${app.label}`)}"></button>
          <button type="button" class="fm-wve-pin${app.pinned ? ' is-pinned' : ''}${pop === app.appId ? ' is-pop' : ''}" data-wve-tile-pin="${esc(app.appId)}" aria-pressed="${app.pinned ? 'true' : 'false'}" aria-label="${esc(pinWords)}" title="${esc(pinWords)}"><i class="fas fa-thumbtack" aria-hidden="true"></i></button>
          ${pill}<span class="fm-wve-icon"><i class="fas ${esc(app.icon || 'fa-circle')}" aria-hidden="true"></i></span><span class="fm-wve-label">${esc(app.label)}</span>
          ${variantMarker(app.appId)}
        </article>`;
      };
      const items = header();
      const headerTile = (item, index) => `<article class="fm-wve-tile${item.shown ? '' : ' is-off'}" style="--i:${index}" data-wve-header="${esc(item.id)}">
          <button type="button" class="fm-wve-open" data-wve-header-toggle="${esc(item.id)}" aria-label="${esc(item.label)}" tabindex="-1"></button>
          <button type="button" class="fm-wve-switch" role="switch" data-wve-header-toggle="${esc(item.id)}" aria-checked="${item.shown ? 'true' : 'false'}" aria-label="${esc(`Show ${item.label}`)}"></button>
          <span class="fm-wve-icon"><i class="fas ${esc(item.icon || 'fa-circle')}" aria-hidden="true"></i></span><span class="fm-wve-label">${esc(item.label)}</span>
        </article>`;
      const focused = overlay.contains(overlay.ownerDocument.activeElement) ? overlay.ownerDocument.activeElement : null;
      const focusSelector = !focused ? '' : focused.dataset.wveTilePin ? `[data-wve-tile-pin="${CSS.escape(focused.dataset.wveTilePin)}"]`
        : focused.dataset.wveOpen ? `[data-wve-open="${CSS.escape(focused.dataset.wveOpen)}"]`
        : focused.dataset.wveHeaderToggle ? `.fm-wve-switch[data-wve-header-toggle="${CSS.escape(focused.dataset.wveHeaderToggle)}"]`
        : focused.hasAttribute('data-wve-close') ? '[data-wve-close]' : '';
      const howtoWords = 'Pinned apps are tabs, in this order. Drag an app or a tab to move it. Open any app from here.';
      overlay.innerHTML = `<section class="fm-wve-panel${howto ? ' show-howto' : ''}" role="dialog" aria-modal="false" aria-label="${esc(options.title || (globalThis.PlatformLanguage?.text("window-view-editor","m_9ad60b9d23ff2b","Edit view") ?? "Edit view"))}">
        <header class="fm-wve-head"><strong>${esc(options.title || (globalThis.PlatformLanguage?.text("window-view-editor","m_9ad60b9d23ff2b","Edit view") ?? "Edit view"))}</strong><button type="button" class="fm-wve-close" data-wve-close aria-label="${esc('Close')}"><i class="fas fa-xmark" aria-hidden="true"></i></button></header>
        <div class="fm-wve-section"><h3>${esc('Apps')}<button type="button" class="fm-wve-info" data-wve-info aria-expanded="${howto ? 'true' : 'false'}" aria-label="${esc(howtoWords)}" data-fm-tooltip="${esc(howtoWords)}"><i class="fas fa-circle-info" aria-hidden="true"></i></button></h3>${sorted.length ? `<nav class="fm-wve-grid" aria-label="${esc('Apps')}">${sorted.map(appTile).join('')}</nav>` : `<p class="fm-wve-hint">${esc('There are no apps for this window.')}</p>`}
          <p class="fm-wve-hint fm-wve-howto" style="margin-top:10px">${esc(howtoWords)}</p></div>
        ${items.length ? `<div class="fm-wve-section"><h3>${esc('Top right')}</h3><nav class="fm-wve-grid" aria-label="${esc('Top right')}">${items.map(headerTile).join('')}</nav></div>` : ''}
      </section>`;
      overlay.querySelector('[data-wve-close]').addEventListener('click', () => close());
      // Phones keep the how-to behind the info button (a tap shows it; there is no hover).
      overlay.querySelector('[data-wve-info]')?.addEventListener('click', (event) => {
        howto = !howto;
        event.currentTarget.setAttribute('aria-expanded', String(howto));
        overlay.querySelector('.fm-wve-panel')?.classList.toggle('show-howto', howto);
      });
      overlay.querySelectorAll('[data-wve-tile-pin]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); togglePin(button.dataset.wveTilePin); }));
      overlay.querySelectorAll('[data-wve-open]').forEach((button) => button.addEventListener('click', () => {
        const app = apps().find((entry) => entry.appId === button.dataset.wveOpen);
        if (!app) return;
        close({ restoreFocus:false });
        options.onOpenApp?.(app);
      }));
      bindReorder();
      // Picking a split-test version (development only, GP-607) opens the app in it.
      root.FirstMateEmbeddableApps?.variants?.bind?.(overlay, { onPicked:(appId) => {
        const app = apps().find((entry) => entry.appId === appId);
        if (!app) return;
        close({ restoreFocus:false });
        options.onOpenApp?.(app);
      } });
      overlay.querySelectorAll('[data-wve-header-toggle]').forEach((button) => button.addEventListener('click', (event) => { event.stopPropagation(); toggleHeader(button.dataset.wveHeaderToggle); }));
      if (focusSelector) overlay.querySelector(focusSelector)?.focus({ preventScroll:true });
    }

    // Dragging a tile moves it among the others as the pointer goes; letting go saves the new order, which the tabs
    // take at once. Only apps are moved: the top-right buttons keep their places.
    function bindReorder(){
      const grid = overlay?.querySelector('.fm-wve-grid');
      if (!grid || !grid.querySelector('[data-wve-app]')) return;
      let dragged = null;
      const tiles = () => [...grid.querySelectorAll(':scope > [data-wve-app]')];
      grid.addEventListener('dragstart', (event) => {
        dragged = event.target.closest?.('[data-wve-app]');
        if (!dragged) return;
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', dragged.dataset.wveApp); } catch (_) {}
        requestAnimationFrame(() => dragged?.classList.add('is-dragging'));
      });
      grid.addEventListener('dragover', (event) => {
        if (!dragged) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const over = event.target.closest?.('[data-wve-app]');
        if (!over || over === dragged) return;
        const rect = over.getBoundingClientRect();
        const after = event.clientX > rect.left + rect.width / 2;
        if (after ? over.nextElementSibling !== dragged : over.previousElementSibling !== dragged) over[after ? 'after' : 'before'](dragged);
      });
      grid.addEventListener('drop', (event) => { if (dragged) event.preventDefault(); });
      grid.addEventListener('dragend', () => {
        if (!dragged) return;
        dragged.classList.remove('is-dragging');
        dragged = null;
        const ids = tiles().map((tile) => tile.dataset.wveApp);
        if (ids.join('|') === order.join('|')) return;
        order = ids;
        setOrder(kind, ids).catch(() => { options.onChange?.(); render(); });
        options.onChange?.();
        decorate();
      });
    }

    // While the editor is open the tabs in the strip move the same way (GP-387): dragging one moves it among the other
    // tabs; letting go saves the order, and apps that are not tabs keep their places among the tiles.
    const boundStrips = new WeakSet();
    function bindStripReorder(tabs){
      if (boundStrips.has(tabs)) return;
      boundStrips.add(tabs);
      tabs.dataset.wveStrip = '';
      let dragged = null, home = null, before = '';
      const shownIds = () => {
        const byTab = new Map(apps().map((app) => [clean(app.tabId), app.appId]));
        return [...tabs.querySelectorAll(':scope > [data-tab]')].map((button) => byTab.get(clean(button.dataset.tab))).filter(Boolean);
      };
      tabs.addEventListener('dragstart', (event) => {
        const button = isOpen() ? event.target.closest?.('[data-tab][data-wve-drag]') : null;
        if (!button || button.parentElement !== tabs) return;
        dragged = button;
        home = button.nextSibling;
        before = shownIds().join('|');
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', button.dataset.tab); } catch (_) {}
        requestAnimationFrame(() => dragged?.classList.add('fm-wve-tab-dragging'));
      });
      tabs.addEventListener('dragover', (event) => {
        // The window drew its tabs again under the drag: that drag is over.
        if (dragged && dragged.parentElement !== tabs) dragged = null;
        if (!dragged) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const over = event.target.closest?.('[data-tab][data-wve-drag]');
        if (!over || over === dragged || over.parentElement !== tabs) return;
        const rect = over.getBoundingClientRect();
        const after = event.clientX > rect.left + rect.width / 2;
        if (after ? over.nextElementSibling !== dragged : over.previousElementSibling !== dragged) over[after ? 'after' : 'before'](dragged);
      });
      tabs.addEventListener('drop', (event) => { if (dragged) event.preventDefault(); });
      tabs.addEventListener('dragend', () => {
        if (!dragged) return;
        const button = dragged;
        dragged = null;
        button.classList.remove('fm-wve-tab-dragging');
        const shown = shownIds();
        if (shown.join('|') === before || !isOpen()) {
          // Nothing moved (or the editor closed meanwhile): the tab goes back where it was.
          if (home?.parentNode === tabs) tabs.insertBefore(button, home); else if (!home) tabs.querySelector(':scope > [data-wve-add]')?.before(button);
          return;
        }
        const current = order || apps().map((app) => app.appId);
        order = placeShown(current, shown);
        setOrder(kind, order).catch(() => { options.onChange?.(); render(); });
        options.onChange?.();
        render();
      });
    }

    // Escape closes the editor, not the window (the window manager also listens for Escape).
    const onKey = (event) => {
      if (event.key !== 'Escape' || !overlay) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    function open(){
      if (overlay || disposed) return;
      const host = options.cover?.();
      if (!host) return;
      styles(host.ownerDocument);
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      order = null;
      overlay = host.ownerDocument.createElement('div');
      overlay.className = 'fm-wve-overlay';
      overlay.dataset.windowViewEditor = kind;
      // The editor keeps its own scrim: the window manager's backdrop pass skips it.
      overlay.dataset.fmWindowBackdrop = 'off';
      overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(); });
      host.append(overlay);
      host.ownerDocument.defaultView.addEventListener('keydown', onKey, true);
      options.onToggle?.(true);
      render();
      overlay.querySelector('.fm-wve-open')?.focus({ preventScroll:true });
    }
    function close({ restoreFocus = true } = {}){
      if (!overlay) return;
      const node = overlay;
      overlay = null;
      order = null;
      node.ownerDocument.defaultView.removeEventListener('keydown', onKey, true);
      if (reducedMotion()) node.remove();
      else { node.classList.add('closing'); setTimeout(() => node.remove(), 190); }
      options.onToggle?.(false);
      decorate();
      if (restoreFocus) strip()?.querySelector(':scope > [data-wve-add]')?.focus({ preventScroll:true });
    }
    function toggle(){ if (overlay) close(); else open(); }
    const refresh = () => { if (overlay) render(); else decorate(); };
    root.addEventListener('fm:window-views:updated', refresh);
    return {
      sync: refresh,
      open, close, toggle, isOpen,
      destroy(){ disposed = true; close({ restoreFocus:false }); root.removeEventListener('fm:window-views:updated', refresh); strip()?.querySelector(':scope > [data-wve-add]')?.remove(); }
    };
  }

  root.FirstMateWindowViewEditor = { create, pinned, headerShown, headerDefault, arrangeable, setPinned, setHeaderShown, setOrder, sortByOrder, placeShown, ensureOrder, view, styles };
  root.dispatchEvent(new CustomEvent('fm:window-views:updated', { detail:{ views:allViews() } }));
})(window);
