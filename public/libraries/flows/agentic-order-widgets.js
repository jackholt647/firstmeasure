/* libraries/flows/agentic-order-widgets.js
 * Ordering a FirstMeasure report in an agentic flow (GP-346, part of GP-342; docs/architecture/flows.md, "Agentic flows
 * (GP-317)"). The agent asks each order question in the conversation; the order itself is the project's own report
 * workflow (apps/project-request, never a copy), in a project pane (FirstMateProjectLayout.frame) with its agentic
 * presentation: no window chrome, one part of the order at a time. Its feature flags, prices, checks and payment dialogs
 * are the normal order's. Two widget sources, for the agentic player (agentic.js loads this file the first time one shows):
 *
 *   report_order  `config.section`:
 *                   type      the property type. Shown `inline`, its card draws the workflow's type buttons (icon, label,
 *                             description, price) in the agent's message; a tap sets the type and says its label.
 *                   location  the map as a floating card, pins as in the order, and its "I have placed a pin on every
 *                             structure" check (with the address field while the project has no location, and Roof or Full
 *                             Exterior first where the workflow asks that before the pins). Picking the address says
 *                             "The address is <address>."; checking the box says "I placed N pins and confirmed the
 *                             location." (plus "It is a roof report." / "It is a full exterior report." where both are offered).
 *                   options   add-ons and delivery (expedite) as the workflow offers and prices them; Continue says what
 *                             was picked ("Roof report, standard delivery").
 *                   review    what will be ordered and its price, and the workflow's own Order button. Placed, it says
 *                             "I placed the order: <what>, <price>." and shows the report's status.
 *  report_status  the project's measurement report as the details tray shows it, larger: pending (with expedite and
 *                 cancel), then the 3D model once it is ready.
 *
 * All report_order widgets of a workspace share one order: one project pane, kept in one place (an iframe moved in the
 * DOM reloads) and laid over the widget shown. report_status uses the same pane. A render's `set`
 * ({ property_type, scope, expedite, confirm_location }, GP-342) applies what the person typed instead of tapping; a
 * value the agent set is never said back.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticOrderWidgets) return;
  const VERSION = '20261129-gp346';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  const SECTIONS = ['type', 'location', 'options', 'review'];
  const TYPES = ['residential', 'commercial', 'multifamily'];
  const LAYOUT_URL = '/libraries/window-manager/project-layout.js?v=20261119-gp19-order-pane';

  function injectStyles(){
    if (document.getElementById('fm-agentic-order-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-agentic-order-style';
    style.textContent = `
      .fmao{display:flex;flex-direction:column;gap:12px;height:100%;min-height:380px;box-sizing:border-box}
      .fmao-slot{position:relative;flex:1;min-height:0;border-radius:18px;background:#f2f4f7;display:grid;place-items:center;color:#667085;font-size:13px}
      .fmao-slot[data-section="options"],.fmao-slot[data-section="review"],.fmao-slot[data-section="status"]{background:#fff;border:1px solid #eaecf0}
      .fmao-foot{display:flex;justify-content:flex-end;gap:8px;flex:none}
      .fmao-foot[hidden]{display:none}
      .fmao-go{display:inline-flex;align-items:center;gap:8px;height:40px;padding:0 18px;border:0;border-radius:11px;background:var(--primary,#d93025);color:#fff;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer}
      .fmao-go:disabled{opacity:.5;cursor:default}
      .fmao-note{margin:0;color:#667085;font-size:12.5px;text-align:center}
      .fmao-host{position:absolute;z-index:3;border-radius:18px;overflow:hidden;background:#fff;box-shadow:0 18px 48px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.06);visibility:hidden;pointer-events:none}
      .fmao-host.is-shown{visibility:visible;pointer-events:auto}
      .fmao-host[data-section="options"],.fmao-host[data-section="review"],.fmao-host[data-section="status"]{box-shadow:none;border:1px solid #eaecf0;box-sizing:border-box}
      .fmao-host>.r-project-docked-pane{position:absolute;inset:0}
      .fmao-host iframe{display:block;width:100%;height:100%;border:0}
      .fmao-host .r-project-pane-status{position:absolute;inset:0;display:grid;place-content:center;gap:10px;background:#fff;color:#667085;font-size:13px;text-align:center}
      .fmao-host .r-project-pane-status[hidden]{display:none}
      .fmao-host .r-project-pane-status button{display:none}
      .fmao-types{display:grid;gap:4px;min-width:240px}
      .fmao-types-q{margin:0 0 4px;font-size:12px;font-weight:700;color:#667085}
      .fmao-type{display:grid;grid-template-columns:34px minmax(0,1fr) auto;align-items:center;gap:10px;width:100%;min-height:48px;padding:7px 8px;border:0;border-radius:11px;background:transparent;color:#344054;font:inherit;text-align:left;cursor:pointer;transition:background .14s ease,color .14s ease}
      .fmao-type:hover,.fmao-type:focus-visible{background:#f2f6fa;outline:none}
      .fmao-type[aria-pressed="true"]{background:#edf5fc;color:#194f78}
      .fmao-type:disabled{cursor:default}
      .fmao-type-icon{width:34px;height:34px;display:grid;place-items:center;border-radius:10px;background:#eef2f6;color:#526274}
      .fmao-type[data-type="residential"] .fmao-type-icon{background:#eaf3fb;color:#1769aa}
      .fmao-type[data-type="commercial"] .fmao-type-icon{background:#fff3e8;color:#b45309}
      .fmao-type[data-type="multifamily"] .fmao-type-icon{background:#f1edff;color:#6941c6}
      .fmao-type-copy{min-width:0}
      .fmao-type-copy strong{display:block;font-size:12.5px;line-height:1.2}
      .fmao-type-copy small{display:block;margin-top:3px;color:#8491a3;font-size:10.5px;font-weight:700;line-height:1.2}
      .fmao-type-price{color:#475467;font-size:11.5px;font-weight:700;white-space:nowrap}
      .fmao-type[aria-pressed="true"] .fmao-type-price::after{content:"\\f00c";font-family:"Font Awesome 6 Free","Font Awesome 5 Free";font-weight:900;margin-left:8px;color:#1769aa}
      .fmao-pane-types{align-self:center;width:min(440px,100%);padding:18px;border:1px solid #eaecf0;border-radius:18px;background:#fff;box-sizing:border-box}
    `;
    document.head.appendChild(style);
  }

  // ---- The order panes: one per workspace and project.
  const panes = new WeakMap();           // the workspace element (.fmaf) -> Map(project id -> pane)
  const latest = new Map();              // project id -> the pane opened last (what an inline card draws)
  const says = new WeakMap();            // the workspace element -> ctx.say of a widget mounted in it
  const pendingTypes = new WeakMap();    // the workspace element -> a type tapped in a card before any widget could say it
  const workspaceOf = (element) => element?.closest?.('.fmaf') || null;
  const contentOf = (workspace) => workspace?.querySelector?.('[data-fmaf-content]') || null;

  let layoutLoading = null;
  function projectLayout(){
    if (root.FirstMateProjectLayout?.frame) return Promise.resolve(root.FirstMateProjectLayout);
    layoutLoading ||= new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = LAYOUT_URL;
      tag.onload = () => (root.FirstMateProjectLayout?.frame ? resolve(root.FirstMateProjectLayout) : reject(new Error('The project pane is unavailable.')));
      tag.onerror = () => { layoutLoading = null; reject(new Error('The project pane is unavailable.')); };
      document.head.appendChild(tag);
    });
    return layoutLoading;
  }

  /** The workspace's order pane for a project, opened the first time a widget of the order (or its report) needs it. */
  function paneFor(workspace, projectId, { status = false } = {}){
    projectId = text(projectId);
    const content = contentOf(workspace);
    if (!workspace || !content || !projectId) return null;
    let byProject = panes.get(workspace);
    if (!byProject) { byProject = new Map(); panes.set(workspace, byProject); }
    const existing = byProject.get(projectId);
    if (existing && !existing.closed) return existing;
    injectStyles();
    const host = document.createElement('div');
    host.className = 'fmao-host';
    content.append(host);
    const pane = {
      projectId, workspace, content, host, frame:null, child:null, api:null, state:null, closed:false,
      widgets:new Set(), section:'', desired:{}, picked:{}, placedSaid:false, lastOrder:null, offChange:null, timers:[]
    };
    byProject.set(projectId, pane);
    latest.set(projectId, pane);
    // A tab's tour in the pane would cover the order (and block its map): guides are held while the order is open.
    try { pane.guides = root.FirstMateGuides?.defer?.() || null; } catch (_) { pane.guides = null; }
    const label = t('agentic_order_pane', 'Report order');
    projectLayout().then((layout) => {
      if (pane.closed) return;
      pane.frame = layout.frame(host, {
        project:{ id:projectId },
        tab:'map',
        options:{ agentic:true, ...(status ? { agenticSection:'status' } : { workflow:'report', agenticSection:'location' }) },
        label,
        loading:t('agentic_order_opening', 'Opening the order…'),
        onReady:(child) => attach(pane, child),
        onClosed:() => { if (!pane.closed) teardown(pane); }
      });
    }).catch((error) => { console.warn('[agentic-order] the project pane could not open', error); for (const entry of pane.widgets) entry.failed?.(error); });
    // The pane follows the widget shown: panes come and go, are hidden and shown, and the side is resized.
    const place = () => { if (!pane.closed) placePane(pane); };
    const soon = () => { cancelAnimationFrame(pane.frameRequest); pane.frameRequest = requestAnimationFrame(place); };
    // Its own changes (the pane's class and the order inside it) are not a reason to place it again: that would place it
    // on every frame for as long as the order is open (GP-361).
    pane.observer = new MutationObserver((records) => { if (records.some((record) => !host.contains(record.target))) soon(); });
    pane.observer.observe(content, { childList:true, subtree:true, attributes:true, attributeFilter:['hidden', 'class'] });
    pane.resize = typeof ResizeObserver === 'function' ? new ResizeObserver(soon) : null;
    pane.resize?.observe(content);
    content.addEventListener('animationend', soon);
    content.addEventListener('scroll', soon, true);
    root.addEventListener('resize', soon);
    pane.unlisten = () => { content.removeEventListener('animationend', soon); content.removeEventListener('scroll', soon, true); root.removeEventListener('resize', soon); };
    return pane;
  }

  function attach(pane, child){
    pane.child = child;
    const api = child?.Portal?.modules?.request?.agenticOrder;
    if (!api) { console.warn('[agentic-order] the project pane has no agentic order'); return; }
    pane.api = api;
    pane.offChange = api.onChange((state) => changed(pane, state));
    // Placed (GP-19's signal): the project's next save says it was ordered.
    const placed = (event) => {
      const record = object(event?.detail?.project);
      if (text(record.workflow_state) !== 'measurement_ordered' || ![record.id, record.platform_project_id, record.base_project_id].some((id) => text(id) === pane.projectId)) return;
      orderPlaced(pane);
    };
    child.addEventListener('fm:projects:optimistic-update', placed);
    pane.offPlaced = () => { try { child.removeEventListener('fm:projects:optimistic-update', placed); } catch (_) {} };
    try { changed(pane, api.state()); } catch (_) {}
    placePane(pane);
  }

  /** Lays the pane over the widget shown on the right (or hides it while none of its widgets is shown). */
  function placePane(pane){
    const shown = [...pane.widgets].find((entry) => entry.section !== 'type' && entry.element.isConnected && !entry.element.closest('[hidden]') && entry.element.closest('.fmaf-pane'));
    const hide = () => { if (pane.host.classList.contains('is-shown')) pane.host.classList.remove('is-shown'); };
    if (!shown) { hide(); return; }
    const outer = pane.content.getBoundingClientRect(), slot = shown.slot.getBoundingClientRect();
    if (!slot.width || !slot.height) { hide(); return; }
    const box = { left:`${Math.round(slot.left - outer.left + pane.content.scrollLeft)}px`, top:`${Math.round(slot.top - outer.top + pane.content.scrollTop)}px`, width:`${Math.round(slot.width)}px`, height:`${Math.round(slot.height)}px` };
    for (const [key, value] of Object.entries(box)) if (pane.host.style[key] !== value) pane.host.style[key] = value;
    // Once the order is placed (or the project already has one) every part of it shows the report's status.
    const section = pane.placed || pane.state?.ordered ? 'status' : shown.section;
    if (pane.host.dataset.section !== section) pane.host.dataset.section = section;
    if (!pane.host.classList.contains('is-shown')) pane.host.classList.add('is-shown');
    if (pane.api && pane.section !== section) {
      pane.section = section;
      try { if (section !== 'status' && pane.state?.ready && !pane.state.ordered && pane.state.section === 'status') pane.api.start(); pane.api.show(section); } catch (error) { console.warn('[agentic-order] could not show', section, error); }
    }
  }

  // ---- What the person did, said in the conversation (the agent reads it as their next message).
  const typeLabel = (state, key) => text(state?.types?.find((type) => type.key === key)?.label) || ({ residential:t('agentic_order_residential', 'Residential'), commercial:t('agentic_order_commercial', 'Commercial'), multifamily:t('agentic_order_multifamily', 'Multi-Family') }[key] || key);
  const joinWords = (words) => words.length < 2 ? (words[0] || '') : `${words.slice(0, -1).join(', ')} ${t('agentic_order_and', 'and')} ${words.at(-1)}`;
  function orderWords(state){
    const scope = state?.scope === 'exterior' ? t('agentic_order_say_exterior', 'Full exterior report') : t('agentic_order_say_roof', 'Roof report');
    const addons = (state?.addons || []).filter((addon) => addon.on).map((addon) => text(addon.label).toLowerCase()).filter(Boolean);
    let words = addons.length ? t('agentic_order_say_with', '{scope} with {addons}', { scope, addons:joinWords(addons) }) : scope;
    const delivery = state?.scope !== 'exterior' && state?.expedite ? state.expedite.options.find((option) => option.key === state.expedite.selected) : null;
    if (delivery) words += delivery.standard ? t('agentic_order_say_standard', ', standard delivery') : t('agentic_order_say_rush', ', delivery in {time}', { time:text(delivery.label).toLowerCase() });
    return words;
  }
  function sayIn(pane, message){
    const say = says.get(pane.workspace);
    if (typeof say === 'function' && text(message)) say(message);
  }

  function changed(pane, state){
    if (!state) return;
    const before = pane.state;
    pane.state = state;
    if (state.ready) applyDesired(pane);
    const mapShown = [...pane.widgets].some((entry) => entry.section === 'location');
    // The person found the address in the map's address field (a project that had none).
    if (before?.ready && state.ready && mapShown && !before.has_location && state.has_location && text(state.address) && !state.ordered) sayIn(pane, t('agentic_order_say_address', 'The address is {address}.', { address:text(state.address) }));
    // The person checked "I have placed a pin on every structure" while the map was shown.
    if (before?.ready && state.ready && mapShown && !before.location_confirmed && state.location_confirmed && !state.ordered) {
      if (pane.desired.confirmBy === 'agent') delete pane.desired.confirmBy;
      else {
        const pins = Number(state.pins) || 0;
        let message = pins === 1 ? t('agentic_order_say_pin', 'I placed 1 pin and confirmed the location.') : t('agentic_order_say_pins', 'I placed {count} pins and confirmed the location.', { count:pins });
        if (state.scope_offered && state.scope) message += ` ${state.scope === 'exterior' ? t('agentic_order_say_is_exterior', 'It is a full exterior report.') : t('agentic_order_say_is_roof', 'It is a roof report.')}`;
        sayIn(pane, message);
      }
    }
    if (!state.ordered) pane.lastOrder = state;
    for (const entry of pane.widgets) entry.update?.(state);
    redrawCards(pane);
    if (state.ordered && pane.section && pane.section !== 'status') placePane(pane);
  }

  function orderPlaced(pane){
    if (pane.placedSaid) return;
    pane.placedSaid = true;
    const state = pane.lastOrder || pane.state || {};
    const words = orderWords(state);
    sayIn(pane, state.price ? t('agentic_order_say_placed_price', 'I placed the order: {order}, {price}.', { order:words, price:state.price }) : t('agentic_order_say_placed', 'I placed the order: {order}.', { order:words }));
    pane.placed = true;
    pane.timers.push(setTimeout(() => { if (!pane.closed) placePane(pane); }, 400));
  }

  /** Values the agent set (render.set) or the person tapped before the order was open, applied once it is. */
  function want(pane, set, by = 'agent'){
    const values = object(set);
    const type = text(values.property_type).toLowerCase().replace(/[^a-z]/g, '');
    if (TYPES.includes(type)) { pane.desired.type = type; pane.picked.type = type; }
    const scope = text(values.scope).toLowerCase();
    if (['roof', 'exterior'].includes(scope)) pane.desired.scope = scope;
    if (text(values.expedite)) pane.desired.expedite = text(values.expedite);
    if (typeof values.confirm_location === 'boolean') { pane.desired.confirm = values.confirm_location; pane.desired.confirmBy = by; }
    if (pane.state?.ready) applyDesired(pane);
  }
  function applyDesired(pane){
    const api = pane.api, state = pane.state, desired = pane.desired;
    if (!api || !state?.ready || state.ordered || pane.applying) return;
    pane.applying = true;
    try {
      if (desired.type) { if (state.type !== desired.type) api.setType(desired.type); delete desired.type; }
      if (desired.scope && state.type) { if (state.scope !== desired.scope) api.setScope(desired.scope); delete desired.scope; }
      if (desired.expedite && state.expedite) { if (state.expedite.selected !== desired.expedite) api.setExpedite(desired.expedite); delete desired.expedite; }
      if (typeof desired.confirm === 'boolean' && (state.pins > 0 || !desired.confirm)) { if (state.location_confirmed !== desired.confirm) api.confirmLocation(desired.confirm); else delete desired.confirmBy; delete desired.confirm; }
    } catch (error) { console.warn('[agentic-order] could not apply', error); }
    finally { pane.applying = false; }
  }

  function teardown(pane){
    if (pane.closed) return;
    pane.closed = true;
    pane.timers.forEach(clearTimeout);
    try { pane.offChange?.(); } catch (_) {}
    try { pane.offPlaced?.(); } catch (_) {}
    pane.observer?.disconnect(); pane.resize?.disconnect(); pane.unlisten?.();
    try { pane.guides?.release?.({ quiet:true }); } catch (_) {}
    try { pane.frame?.remove(); } catch (_) {}
    pane.host.remove();
    panes.get(pane.workspace)?.delete(pane.projectId);
    if (latest.get(pane.projectId) === pane) latest.delete(pane.projectId);
  }
  // A workspace that closes (or goes on about another project) destroys its widgets right after it says so: the panes
  // no widget holds any more go with them. A widget closed mid-order keeps its pane, so nothing typed or pinned is lost.
  root.addEventListener('fm:agentic-flow:close', () => {
    setTimeout(() => {
      for (const pane of [...latest.values()]) if (!pane.closed && (!pane.widgets.size || !pane.workspace.isConnected)) teardown(pane);
    }, 0);
  });

  // ---- The property type: buttons in the agent's message (and on the right when the widget is opened).
  function typeButtons(projectId, { pane = latest.get(text(projectId)) || null, question = false } = {}){
    const state = pane?.state;
    const credit = (value) => { try { return root.PlatformCommerce?.credit?.(value) ?? ''; } catch (_) { return ''; } };
    const price = (key) => { try { const value = root.PlatformCommerce?.price?.(key); return value == null ? '' : credit(value); } catch (_) { return ''; } };
    const icons = { residential:'fa-house', commercial:'fa-building', multifamily:'fa-city' };
    const descriptions = { residential:t('agentic_order_residential_note', 'Houses and single-family homes'), commercial:t('agentic_order_commercial_note', 'Business and industrial properties'), multifamily:t('agentic_order_multifamily_note', 'Apartments and shared housing') };
    const types = Array.isArray(state?.types) && state.types.length ? state.types : TYPES.map((key) => ({ key, label:typeLabel(null, key), icon:icons[key], description:descriptions[key], price:price(key) }));
    const picked = pane?.picked?.type || '';
    const locked = !!state?.ordered;
    return `<div class="fmao-types" role="group" aria-label="${esc(t('agentic_order_type', 'Property type'))}" data-fmao-types="${esc(projectId)}">${question ? `<p class="fmao-types-q">${esc(t('agentic_order_type', 'Property type'))}</p>` : ''}${types.map((type) => `<button type="button" class="fmao-type" data-type="${esc(type.key)}" data-fmao-type="${esc(type.key)}" data-fmao-label="${esc(type.label)}" aria-pressed="${picked === type.key}"${locked ? ' disabled' : ''}><span class="fmao-type-icon"><i class="fas ${esc(/^fa-[a-z0-9-]+$/.test(text(type.icon)) ? type.icon : icons[type.key] || 'fa-house')}" aria-hidden="true"></i></span><span class="fmao-type-copy"><strong>${esc(type.label)}</strong>${type.description ? `<small>${esc(type.description)}</small>` : ''}</span><span class="fmao-type-price">${esc(type.price || '')}</span></button>`).join('')}</div>`;
  }
  /** Cards already in the conversation follow the order (its prices, the type picked). */
  function redrawCards(pane){
    const html = typeButtons(pane.projectId, { pane });
    for (const node of pane.workspace.querySelectorAll(`[data-fmao-types="${CSS.escape(pane.projectId)}"]`)) {
      const next = document.createElement('div'); next.innerHTML = html;
      const fresh = next.firstElementChild;
      if (fresh && node.innerHTML !== fresh.innerHTML) { const question = node.querySelector('.fmao-types-q'); node.innerHTML = fresh.innerHTML; if (question) node.prepend(question); }
    }
  }
  /** A tap on a type, in a card or in the widget: the order takes it and the person says it. */
  function pickType(workspace, projectId, key, label){
    const pane = paneFor(workspace, projectId);
    if (!pane || pane.state?.ordered) return false;
    pane.picked.type = key;
    pane.desired.type = key;
    if (pane.state?.ready) applyDesired(pane);
    redrawCards(pane);
    const say = says.get(workspace);
    if (typeof say !== 'function') return false;
    say(label || typeLabel(pane.state, key));
    return true;
  }
  // The assistant opens a card's widget on any click in it (surface.onWidgetOpen). A type button is answered here when a
  // widget of this workspace can already say it; otherwise the click goes on and opens the widget, which says it.
  document.addEventListener('click', (event) => {
    const button = event.target.closest?.('.fma-wcard [data-fmao-type]');
    if (!button || button.disabled) return;
    const workspace = workspaceOf(button);
    const projectId = text(button.closest('[data-fmao-types]')?.dataset.fmaoTypes);
    if (!workspace || !projectId) return;
    if (pickType(workspace, projectId, button.dataset.fmaoType, button.dataset.fmaoLabel)) { event.preventDefault(); event.stopPropagation(); return; }
    pendingTypes.set(workspace, { projectId, key:button.dataset.fmaoType, label:button.dataset.fmaoLabel });
  }, true);

  // ---- The widget sources.
  function mountOrder(element, ctx, sourceSection){
    injectStyles();
    const workspace = workspaceOf(element);
    const projectId = text(ctx?.subject?.project_id);
    const section = sourceSection || (SECTIONS.includes(text(ctx?.widget?.config?.section)) ? text(ctx.widget.config.section) : 'location');
    if (typeof ctx?.say === 'function' && workspace) says.set(workspace, ctx.say);
    if (!projectId || !workspace) {
      element.innerHTML = `<div class="fmao"><div class="fmao-slot">${esc(t('agentic_order_no_project', 'Pick the project first.'))}</div></div>`;
      return { refresh(){}, destroy(){} };
    }
    const pane = paneFor(workspace, projectId, { status:section === 'status' });
    if (!pane) { element.innerHTML = `<div class="fmao"><div class="fmao-slot">${esc(t('agentic_order_unavailable', 'The order is not available here.'))}</div></div>`; return { refresh(){}, destroy(){} }; }
    const foot = section === 'options' ? `<div class="fmao-foot"><button type="button" class="fmao-go" data-fmao-continue disabled>${esc(t('agentic_order_continue', 'Continue'))}<i class="fas fa-arrow-right" aria-hidden="true"></i></button></div>` : '';
    element.innerHTML = section === 'type'
      ? `<div class="fmao"><div class="fmao-pane-types">${typeButtons(projectId, { pane, question:true })}</div></div>`
      : `<div class="fmao"><div class="fmao-slot" data-section="${esc(section)}" data-fmao-slot>${esc(t('agentic_order_opening', 'Opening the order…'))}</div>${foot}</div>`;
    const entry = {
      section, element, slot:element.querySelector('[data-fmao-slot]'),
      update(state){
        const go = element.querySelector('[data-fmao-continue]');
        if (go) go.disabled = !state?.ready || state.ordered || !state.scope || (state.scope === 'roof' && !state.location_confirmed);
        if (section === 'type') { const list = element.querySelector('[data-fmao-types]'); if (list) { const question = list.querySelector('.fmao-types-q'); const next = document.createElement('div'); next.innerHTML = typeButtons(projectId, { pane }); list.innerHTML = next.firstElementChild.innerHTML; if (question) list.prepend(question); } }
        if (!state?.enabled && state?.ready && entry.slot && section !== 'status') entry.slot.textContent = t('agentic_order_off', 'Report ordering is not available for your company.');
      },
      failed(error){ if (entry.slot) entry.slot.textContent = text(error?.message) || t('agentic_order_unavailable', 'The order is not available here.'); }
    };
    pane.widgets.add(entry);
    const onClick = (event) => {
      const type = event.target.closest('[data-fmao-type]');
      if (type && !type.disabled) { pickType(workspace, projectId, type.dataset.fmaoType, type.dataset.fmaoLabel); return; }
      if (event.target.closest('[data-fmao-continue]')) ctx.say?.(orderWords(pane.state));
    };
    element.addEventListener('click', onClick);
    // `set` values the agent gave with the render that opened it.
    if (ctx?.render?.set) want(pane, ctx.render.set);
    // A type tapped in a card before this workspace could say it: said now.
    const pending = pendingTypes.get(workspace);
    if (pending && pending.projectId === projectId) {
      pendingTypes.delete(workspace);
      pickType(workspace, projectId, pending.key, pending.label);
      // The question was answered in the chat: the type widget it opened leaves the side again.
      if (section === 'type') setTimeout(() => ctx.done?.(), 0);
    }
    if (pane.state) entry.update(pane.state);
    requestAnimationFrame(() => { if (!pane.closed) placePane(pane); });
    return {
      refresh(render){ if (render?.set) want(pane, render.set); if (pane.state) entry.update(pane.state); placePane(pane); },
      destroy(){ element.removeEventListener('click', onClick); pane.widgets.delete(entry); if (pane.section === section) pane.section = ''; if (!pane.closed) placePane(pane); }
    };
  }

  const SOURCES = {
    report_order:{
      mount:(element, ctx) => mountOrder(element, ctx),
      // Inline (the property type, GP-342): the workflow's type buttons in the agent's message.
      card(render, ctx){
        const section = text(ctx?.widget?.config?.section);
        const projectId = text(ctx?.subject?.project_id);
        if (section !== 'type' || !projectId) return '';
        injectStyles();
        return typeButtons(projectId);
      }
    },
    report_status:{ mount:(element, ctx) => mountOrder(element, ctx, 'status') }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticOrderWidgets = { version:VERSION, sources:SOURCES };
})(window);
