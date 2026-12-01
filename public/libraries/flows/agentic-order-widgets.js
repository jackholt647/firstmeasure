/* libraries/flows/agentic-order-widgets.js
 * Ordering a FirstMeasure report in an agentic flow (GP-346, GP-364; docs/architecture/flows.md, "Ordering a report as an
 * agentic flow"). The conversation is the order's left column, one part at a time with the agent's lines between them,
 * and the other side is what the order shows on its right: the map, a Full Exterior's walkaround, then the report. The
 * order itself is the project's own report workflow (apps/project-request, never a copy) in a project pane
 * (FirstMateProjectLayout.frame) showing only its right side; its feature flags, prices, checks and payment are the
 * normal order's. Two widget sources, for the agentic player (agentic.js loads this file before the conversation draws):
 *
 *   report_order  `config.section`:
 *     map (or location)  the other side: the order's map with its pins (the address field over it while the project has
 *                        none), a Full Exterior's walkaround once its pins are placed.
 *     The parts of the left column, drawn in the conversation only (`inline`), each the workflow's own markup as it stands
 *     (the same buttons, look, selection and prices), where a tap presses the same control in the order:
 *       type      Residential, Commercial, Multi-Family. A tap says its label.
 *       report    Roof or Full Exterior, where the company offers both. A tap says its label.
 *       pins      how many pins are placed, and the order's check "I have placed a pin on every structure", which
 *                 confirms them and says so.
 *       addons    the add-ons the order offers.
 *       delivery  the wait and the delivery options.
 *       notes     notes for the technician.
 *       cc        CC for reports.
 *       review    what will be ordered, and the order's own Order button (its credit check and checkout as they are).
 *                 A newer review (the order changed after it) folds the older ones into "Previous order".
 *       resume    back from the checkout: the order that waited for credit, and Place order.
 *  report_status  the project's measurement report as the details tray shows it, larger: pending (with expedite and
 *                 cancel), then the 3D model once it is ready.
 *
 * What the person picks is said as their message with what the order needs next (`order_said`, `order_next`, the price
 * and their credit) in that message's ui_context, so the order's domain answers it at once with the next part
 * (firstmeasure/order-agent.ts), never waiting for the model. A render's `set` ({ property_type, scope, expedite, addons,
 * notes, confirm_location, place }) applies what the person typed instead of tapping; a value the agent set is never said
 * back. The parts have no Continue buttons (GP-378): what a part can answer at once ("No add-ons", "Both", each delivery
 * speed (no Continue there, GP-380: a tap on a speed in the part goes on too), "No notes", "No", and Continue, which says
 * what is picked) are the message's suggested replies, sent along
 * (`order_replies`) for the order's domain to offer, and a tap on one is answered here, in the order, before the
 * assistant sends it. All widgets of a workspace share one order pane, kept in one place (an iframe moved in the DOM reloads) and laid
 * over the widget shown on the other side.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticOrderWidgets) return;
  const VERSION = '20261130-gp380';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // The left column's parts, in the order the order asks them; `walkaround` is a Full Exterior's right side.
  const PARTS = ['type', 'report', 'pins', 'addons', 'delivery', 'notes', 'cc', 'review', 'resume'];
  const TYPES = ['residential', 'commercial', 'multifamily'];
  const LAYOUT_URL = '/libraries/window-manager/project-layout.js?v=20261119-gp19-order-pane';
  const PENDING_ORDER_KEY = 'fm_pending_order_v1';
  // The order as it stood, per project and conversation (GP-364, GP-377): a chat opened again (back from the checkout, or
  // later) reopens its order where it was: the type, the report, the pins, add-ons, delivery, notes, a Full Exterior's
  // walkaround. Another chat ordering for the same project (a second proposal) starts its own order.
  const SESSION_MS = 2 * 24 * 3600 * 1000;
  const sessionKey = (projectId, threadId) => `fm_agentic_order_session:${text(root.__APP?.userOrgId)}:${text(projectId)}${text(threadId) ? `:${text(threadId)}` : ''}`;
  function savedSession(projectId, threadId){
    try { const saved = JSON.parse(localStorage.getItem(sessionKey(projectId, threadId)) || 'null'); return saved?.session && Date.now() - Number(saved.at) < SESSION_MS ? saved.session : null; } catch (_) { return null; }
  }
  // The conversation each workspace is in (GP-377), from its widgets' ctx: the order's saved state is that chat's own.
  const threads = new WeakMap();
  const threadOf = (workspace) => (workspace && threads.get(workspace)) || '';
  function noteThread(workspace, ctx){ const id = text(ctx?.conversation?.thread?.id); if (workspace && id) threads.set(workspace, id); }
  function keepSession(pane){
    clearTimeout(pane.sessionTimer);
    pane.sessionTimer = setTimeout(() => {
      if (pane.closed || !pane.api?.session) return;
      try {
        if (pane.placed || pane.state?.ordered) { localStorage.removeItem(sessionKey(pane.projectId, pane.threadId)); return; }
        const session = pane.api.session();
        if (session) localStorage.setItem(sessionKey(pane.projectId, pane.threadId), JSON.stringify({ at:Date.now(), session }));
      } catch (_) {}
    }, 400);
  }
  const sectionOf = (ref) => text(ref?.config?.section);
  const isPart = (ref) => PARTS.includes(sectionOf(ref));

  function injectStyles(){
    if (document.getElementById('fm-agentic-order-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-agentic-order-style';
    style.textContent = `
      .fmao{display:flex;flex-direction:column;gap:12px;height:100%;min-height:380px;box-sizing:border-box}
      .fmao-slot{position:relative;flex:1;min-height:0;border-radius:18px;background:#f2f4f7;display:grid;place-items:center;color:#667085;font-size:13px}
      .fmao-slot[data-section="status"]{background:#fff;border:1px solid #eaecf0}
      .fmao-host{position:absolute;z-index:3;border-radius:18px;overflow:hidden;background:#fff;box-shadow:0 18px 48px rgba(15,23,42,.16),0 2px 6px rgba(15,23,42,.06);visibility:hidden;pointer-events:none}
      .fmao-host.is-shown{visibility:visible;pointer-events:auto}
      .fmao-host[data-section="status"]{box-shadow:none;border:1px solid #eaecf0;box-sizing:border-box}
      .fmao-host>.r-project-docked-pane{position:absolute;inset:0}
      .fmao-host iframe{display:block;width:100%;height:100%;border:0}
      .fmao-host .r-project-pane-status{position:absolute;inset:0;display:grid;place-content:center;gap:10px;background:#fff;color:#667085;font-size:13px;text-align:center}
      .fmao-host .r-project-pane-status[hidden]{display:none}
      .fmao-host .r-project-pane-status button{display:none}
      /* A part of the order's left column in the conversation: the column's width and look, no card around it. */
      .fma-wcard:has(>.fmao-part){width:min(380px,100%);padding:0;border:0;background:none;box-shadow:none;cursor:default;border-radius:0}
      .fmao-part{display:grid;gap:10px;width:100%;font-size:13px;color:#344054;text-align:left}
      .fmao-part>.r-choice-row,.fmao-part .r-choice-row{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
      .fmao-part .r-type-btn{min-width:0}
      .fmao-part .r-type-price{display:none!important}
      .fmao-part .ext-choices{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
      .fmao-part .ext-choice-wrap .ext-choice{padding-right:12px}
      .fmao-part .r-group{margin:0}
      .fmao-part .r-group>label{display:flex;align-items:center;gap:6px;margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#475467}
      .fmao-part .r-tip-bubble{display:none}
      .fmao-part textarea{width:100%;box-sizing:border-box}
      .fmao-part .r-report-submit{display:flex!important;width:100%}
      .fmao-part .r-expedite-options{display:grid;gap:10px}
      .fmao-part .r-expedite-btn:not(.r-expedite-default){min-width:0}
      .fmao-part .r-expedite-options{grid-template-columns:repeat(2,minmax(0,1fr))}
      .fmao-part .r-expedite-default{grid-column:1/-1}
      .fmao-go{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:40px;padding:0 18px;border:0;border-radius:12px;background:var(--primary,#d93025);color:#fff;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer}
      .fmao-go.is-wide{width:100%}
      .fmao-go.is-quiet{background:#f2f4f7;color:#344054}
      .fmao-go:disabled{opacity:.5;cursor:default}
      .fmao-wait{color:#667085;font-size:12.5px}
      .fmao-check{display:flex;align-items:center;gap:10px;width:100%;padding:12px 14px;border:1px solid #d0d5dd;border-radius:14px;background:#fff;color:#344054;font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer}
      .fmao-check i{font-size:18px;color:#98a2b3}
      .fmao-check.is-on{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.05)}
      .fmao-check.is-on i{color:var(--primary,#d93025)}
      .fmao-check:disabled{opacity:.55;cursor:default}
      .fmao-previous{border:1px solid #eaecf0;border-radius:12px;background:#f9fafb;color:#667085;font-size:12.5px}
      .fmao-previous>summary{padding:9px 14px;cursor:pointer;font-weight:600}
      .fmao-previous .fmao-summary{border:0;border-top:1px solid #eaecf0;border-radius:0 0 12px 12px;opacity:.75}
      .fmao-summary{margin:0;padding:14px 16px;border:1px solid #eaecf0;border-radius:14px;background:#f9fafb;font-size:13px;color:#344054}
      .fmao-summary div{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
      .fmao-summary span{color:#667085}
      .fmao-summary b{text-align:right;font-weight:650}
      .fmao-summary .total{margin-top:6px;padding-top:9px;border-top:1px solid #eaecf0;font-size:15px}
      .fmao-credit{margin:0;color:#b42318;font-size:12.5px}
      /* A phone shows one side at a time: the pins part offers the map. */
      .fmao-phone{display:none}
      @media(max-width:900px){.fmao-phone{display:inline-flex}}
      /* The order's own top-up dialog opens over the workspace (body.fmaf-overlay-open: agentic.js, while one is open). */
      body.fmaf-overlay-open .b-overlay{z-index:2147483600!important}
    `;
    document.head.appendChild(style);
  }

  // ---- The order panes: one per workspace and project.
  const panes = new WeakMap();           // the workspace element (.fmaf) -> Map(project id -> pane)
  const latest = new Map();              // project id -> the pane opened last
  const says = new WeakMap();            // the workspace element -> the person says (text, context)
  const opens = new WeakMap();           // the workspace element -> shows a widget on the other side
  const workspaceOf = (element) => element?.closest?.('.fmaf') || (element?.classList?.contains('fmaf') ? element : null);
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

  /** The workspace's order pane for a project, opened the first time a part of the order (or its report) needs it. */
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
      projectId, threadId:threadOf(workspace), workspace, content, host, frame:null, child:null, api:null, state:null, closed:false,
      widgets:new Set(), section:'', desired:{}, placedSaid:false, lastOrder:null, offChange:null, timers:[], waiting:[]
    };
    byProject.set(projectId, pane);
    latest.set(projectId, pane);
    // A tab's tour in the pane would cover the order (and block its map): guides are held while the order is open.
    try { pane.guides = root.FirstMateGuides?.defer?.() || null; } catch (_) { pane.guides = null; }
    projectLayout().then((layout) => {
      if (pane.closed) return;
      pane.frame = layout.frame(host, {
        project:{ id:projectId },
        tab:'map',
        options:{ agentic:true, ...(pane.threadId ? { agenticThread:pane.threadId } : {}), ...(status ? { agenticSection:'status' } : { workflow:'report', agenticSection:'location', ...(savedSession(projectId, pane.threadId) ? { orderSession:savedSession(projectId, pane.threadId) } : {}) }) },
        label:t('agentic_order_pane', 'Report order'),
        loading:t('agentic_order_opening', 'Opening the order…'),
        onReady:(child) => attach(pane, child),
        onClosed:() => { if (!pane.closed) teardown(pane); }
      });
    }).catch((error) => { console.warn('[agentic-order] the project pane could not open', error); pane.error = error; for (const entry of pane.widgets) entry.failed?.(error); redrawParts(pane); });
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

  /** The order's stylesheets in this page (as project windows have them), so its parts look the same in the chat. */
  function orderStyles(){
    try { root.Portal?.modules?.request?.ensureStyles?.(); } catch (error) { console.warn('[agentic-order] the order styles could not be added', error); }
  }

  function attach(pane, child){
    pane.child = child;
    const api = child?.Portal?.modules?.request?.agenticOrder;
    if (!api) { console.warn('[agentic-order] the project pane has no agentic order'); return; }
    pane.api = api;
    orderStyles();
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
    for (const resolve of pane.waiting.splice(0)) resolve(pane);
  }
  const ready = (pane) => pane.api && pane.state?.ready ? Promise.resolve(pane) : new Promise((resolve) => pane.waiting.push(resolve));

  /** Lays the pane over the widget shown on the other side (or hides it while none of its widgets is shown). */
  function placePane(pane){
    const shown = [...pane.widgets].find((entry) => entry.element.isConnected && !entry.element.closest('[hidden]') && entry.element.closest('.fmaf-pane'));
    const hide = () => { if (pane.host.classList.contains('is-shown')) pane.host.classList.remove('is-shown'); };
    if (!shown) { hide(); return; }
    const outer = pane.content.getBoundingClientRect(), slot = shown.slot.getBoundingClientRect();
    if (!slot.width || !slot.height) { hide(); return; }
    const box = { left:`${Math.round(slot.left - outer.left + pane.content.scrollLeft)}px`, top:`${Math.round(slot.top - outer.top + pane.content.scrollTop)}px`, width:`${Math.round(slot.width)}px`, height:`${Math.round(slot.height)}px` };
    for (const [key, value] of Object.entries(box)) if (pane.host.style[key] !== value) pane.host.style[key] = value;
    // Once the order is placed (or the project already has one) the other side shows the report's status.
    const section = pane.placed || pane.state?.ordered || shown.section === 'status' ? 'status' : 'location';
    if (pane.host.dataset.section !== section) pane.host.dataset.section = section;
    if (!pane.host.classList.contains('is-shown')) pane.host.classList.add('is-shown');
    if (pane.api && pane.section !== section) {
      pane.section = section;
      try { if (section !== 'status' && pane.state?.ready && !pane.state.ordered && pane.state.section === 'status') pane.api.start(); pane.api.show(section); } catch (error) { console.warn('[agentic-order] could not show', section, error); }
    }
  }

  // ---- What the person did, said in the conversation (the order's domain answers it with the next part).
  const typeLabel = (state, key) => text(state?.types?.find((type) => type.key === key)?.label) || ({ residential:t('agentic_order_residential', 'Residential'), commercial:t('agentic_order_commercial', 'Commercial'), multifamily:t('agentic_order_multifamily', 'Multi-Family') }[key] || key);
  const joinWords = (words) => words.length < 2 ? (words[0] || '') : `${words.slice(0, -1).join(', ')} ${t('agentic_order_and', 'and')} ${words.at(-1)}`;
  const scopeWords = (state) => state?.scope === 'exterior' ? t('agentic_order_say_exterior', 'Full exterior report') : t('agentic_order_say_roof', 'Roof report');
  const deliveryOf = (state) => state?.scope !== 'exterior' && state?.expedite ? state.expedite.options.find((option) => option.key === state.expedite.selected) || null : null;
  function orderWords(state){
    const addons = (state?.addons || []).filter((addon) => addon.on).map((addon) => text(addon.label).toLowerCase()).filter(Boolean);
    let words = addons.length ? t('agentic_order_say_with', '{scope} with {addons}', { scope:scopeWords(state), addons:joinWords(addons) }) : scopeWords(state);
    const delivery = deliveryOf(state);
    if (delivery) words += delivery.standard ? t('agentic_order_say_standard', ', standard delivery') : t('agentic_order_say_rush', ', delivery in {time}', { time:text(delivery.label).toLowerCase() });
    return words;
  }
  /** The part the order asks next after `after`: only what it offers now (exteriors, add-ons, delivery speeds). */
  function nextPart(after, state){
    const parts = object(state?.parts);
    const steps = state?.scope === 'exterior' ? ['type', 'report', 'pins', 'walkaround'] : ['type', 'report', 'pins', 'addons', 'delivery', 'notes', 'cc', 'review'];
    const from = steps.indexOf(after);
    for (const step of steps.slice(from + 1)) {
      if (step === 'report' && !(state?.scope_offered && parts.report?.shown)) continue;
      if ((step === 'addons' || step === 'delivery') && !parts[step]?.shown) continue;
      if (step === 'cc' && !ccHtml(parts.notes?.html)) continue;
      return step;
    }
    return '';
  }
  function sayIn(pane, message, context = {}){
    const say = says.get(pane.workspace);
    if (typeof say !== 'function' || !text(message)) return;
    const state = pane.state || {};
    say(message, { order_said:text(message).slice(0, 200), order_price:text(state.price).slice(0, 40), order_balance:text(state.balance_label).slice(0, 40), order_short:state.short ? '1' : '', order_scope:text(state.scope), ...context });
  }
  /** Says the person's answer once the order has taken it, with the part it asks next. */
  async function answer(pane, after, message){
    await wait(160);
    if (pane.closed || !pane.api) return;
    try { pane.state = pane.api.state(); } catch (_) {}
    const next = nextPart(after, pane.state);
    sayIn(pane, message, { order_next:next, order_replies:replyLabels(pane, next) });
  }

  // ---- A part's answers to tap (GP-378), offered as the message's suggested replies; Continue says what is picked.
  const allAddonsLabel = (addons) => addons.length === 1 ? t('agentic_order_reply_addon', 'Add {addon}', { addon:text(addons[0].label) }) : addons.length === 2 ? t('agentic_order_reply_both', 'Both') : t('agentic_order_reply_all', 'All of them');
  const continueReply = (pane, part) => ({ label:t('agentic_order_continue', 'Continue'), run:() => sayPart[part]?.(pane) });
  // What each part says when it is answered as it stands.
  const sayPart = {
    addons(pane){
      const on = (pane.state.addons || []).filter((addon) => addon.on).map((addon) => text(addon.label));
      void answer(pane, 'addons', on.length ? t('agentic_order_say_addons', 'Add {addons}.', { addons:joinWords(on) }) : t('agentic_order_say_no_addons', 'No add-ons.'));
    },
    delivery(pane){
      try { pane.state = pane.api.state(); } catch (_) {}
      const delivery = deliveryOf(pane.state);
      void answer(pane, 'delivery', !delivery || delivery.standard ? t('agentic_order_say_standard_delivery', 'Standard delivery.') : t('agentic_order_say_rush_delivery', 'Delivery in {time}.', { time:text(delivery.label).toLowerCase() }));
    },
    notes(pane){
      const notes = text(pane.state.notes);
      void answer(pane, 'notes', notes ? t('agentic_order_say_notes', 'Note for the technician: {notes}', { notes:notes.slice(0, 160) }) : t('agentic_order_say_no_notes', 'No notes.'));
    },
    cc(pane){
      const emails = [...pane.workspace.querySelectorAll(`.fmao-part[data-fmao-part="cc"][data-fmao-project="${CSS.escape(pane.projectId)}"] input`)].map((field) => text(field.value)).filter((value) => value.includes('@'));
      void answer(pane, 'cc', emails.length ? t('agentic_order_say_cc', 'CC {emails}.', { emails:joinWords([...new Set(emails)]) }) : t('agentic_order_say_no_cc', 'No CC.'));
    }
  };
  function replies(pane, part){
    const state = pane?.state;
    if (!state?.ready || state.ordered || pane.placed) return [];
    if (part === 'addons' && state.addons?.length) {
      const set = (on) => () => { for (const addon of pane.state.addons || []) pane.api.setAddon(addon.key, on); sayPart.addons(pane); };
      return [{ label:t('agentic_order_reply_no_addons', 'No add-ons'), run:set(false) }, { label:allAddonsLabel(state.addons), run:set(true) }, continueReply(pane, part)];
    }
    if (part === 'delivery' && state.expedite?.options?.length) {
      const speed = (option) => ({ label:option.standard ? t('agentic_order_reply_no_rush', 'No rush') : text(option.label), run:() => { pane.api.setExpedite(option.key); sayPart.delivery(pane); } });
      // A speed is the answer (GP-380): no Continue, as a tap on a speed in the part goes on too.
      return state.expedite.options.slice(0, 3).map(speed);
    }
    if (part === 'notes') return [{ label:t('agentic_order_reply_no_notes', 'No notes'), run:() => { pane.api.setNotes?.(''); sayPart.notes(pane); } }, continueReply(pane, part)];
    if (part === 'cc') return [{ label:t('agentic_order_reply_no_cc', 'No'), run:() => void answer(pane, 'cc', t('agentic_order_say_no_cc', 'No CC.')) }, continueReply(pane, part)];
    return [];
  }
  // Sent with the message for the order's domain to offer (one per line, within ui_context's 200 characters).
  function replyLabels(pane, part){
    const labels = [];
    for (const { label } of replies(pane, part)) { if ([...labels, label].join('\n').length > 200) break; labels.push(label); }
    return labels.join('\n');
  }

  function changed(pane, state){
    if (!state) return;
    const before = pane.state;
    pane.state = state;
    if (state.ready) applyDesired(pane);
    // The person found the address in the map's address field (a project that had none).
    if (state.ready && pane.noAddress === undefined) pane.noAddress = !text(state.address);
    if (pane.noAddress && before?.ready && state.ready && !before.has_location && state.has_location && text(state.address) && !state.ordered) sayIn(pane, t('agentic_order_say_address', 'The address is {address}.', { address:text(state.address) }), { order_next:state.type_chosen === true ? nextPart('type', state) : 'type' });
    if (!state.ordered) pane.lastOrder = state;
    if (state.ready) keepSession(pane);
    for (const entry of pane.widgets) entry.update?.(state);
    redrawParts(pane);
    if (state.ordered && pane.section && pane.section !== 'status') placePane(pane);
  }

  function orderPlaced(pane){
    if (pane.placedSaid) return;
    pane.placedSaid = true;
    const state = pane.lastOrder || pane.state || {};
    const words = orderWords(state);
    sayIn(pane, state.price ? t('agentic_order_say_placed_price', 'I placed the order: {order}, {price}.', { order:words, price:state.price }) : t('agentic_order_say_placed', 'I placed the order: {order}.', { order:words }), { order_next:'placed' });
    pane.placed = true;
    keepSession(pane);
    redrawParts(pane);
    pane.timers.push(setTimeout(() => { if (!pane.closed) placePane(pane); }, 400));
  }

  /** Values the agent set (render.set): the person said them instead of tapping. Applied once the order is open. */
  function want(pane, set){
    const values = object(set);
    const type = text(values.property_type).toLowerCase().replace(/[^a-z]/g, '');
    if (TYPES.includes(type)) pane.desired.type = type;
    const scope = text(values.scope).toLowerCase();
    if (['roof', 'exterior', 'full_exterior', 'full_house'].includes(scope)) pane.desired.scope = scope === 'roof' ? 'roof' : 'exterior';
    if (text(values.expedite)) pane.desired.expedite = text(values.expedite);
    if (typeof values.addons === 'string') pane.desired.addons = text(values.addons).toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (typeof values.notes === 'string') pane.desired.notes = values.notes;
    if (typeof values.confirm_location === 'boolean') pane.desired.confirm = values.confirm_location;
    if (pane.state?.ready) applyDesired(pane);
  }
  function applyDesired(pane){
    const api = pane.api, state = pane.state, desired = pane.desired;
    if (!api || !state?.ready || state.ordered || pane.applying) return;
    pane.applying = true;
    try {
      if (desired.type) { if (state.type !== desired.type) api.setType(desired.type); delete desired.type; }
      if (desired.scope && state.type) { if (state.scope !== desired.scope) api.setScope(desired.scope); delete desired.scope; }
      if (typeof desired.confirm === 'boolean' && (state.pins > 0 || !desired.confirm)) { if (state.location_confirmed !== desired.confirm) api.confirmLocation(desired.confirm); delete desired.confirm; }
      if (desired.addons && state.addons?.length) { for (const addon of state.addons) api.setAddon(addon.key, desired.addons.some((word) => addon.key.includes(word) || text(addon.label).toLowerCase().includes(word))); delete desired.addons; }
      if (desired.expedite && state.expedite) { if (state.expedite.selected !== desired.expedite) api.setExpedite(desired.expedite); delete desired.expedite; }
      if (typeof desired.notes === 'string') { api.setNotes?.(desired.notes); delete desired.notes; }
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
  // whose workspace is gone go with them. A widget closed mid-order keeps its pane, so nothing typed or pinned is lost.
  root.addEventListener('fm:agentic-flow:close', () => {
    setTimeout(() => {
      for (const pane of [...latest.values()]) if (!pane.closed && !pane.workspace.isConnected) teardown(pane);
    }, 0);
  });
  // An order billing placed (back from the checkout) tells this page; the order's pane hears it as its own save.
  root.addEventListener('fm:projects:optimistic-update', (event) => {
    const record = object(event?.detail?.project);
    for (const pane of latest.values()) {
      if (pane.closed || !pane.child || ![record.id, record.platform_project_id, record.base_project_id].some((id) => text(id) === pane.projectId)) continue;
      try { pane.child.dispatchEvent(new pane.child.CustomEvent('fm:projects:optimistic-update', { detail:event.detail })); } catch (_) {}
    }
  });

  // ---- The order that waited for credit (GP-364): back from the checkout, the chat asks before placing it.
  function pendingOrder(projectId, threadId){
    try {
      const pending = JSON.parse(localStorage.getItem(PENDING_ORDER_KEY) || 'null');
      const app = root.__APP || {};
      const user = text(app.userId) || text(app.userEmail).toLowerCase();
      if (!pending?.fields?.address || text(pending.organization_id) !== text(app.userOrgId) || text(pending.user_id) !== user) return null;
      // Ordered in another chat about the same project (GP-377): not this one's.
      if (text(pending.agentic?.thread_id) && text(threadId) && text(pending.agentic.thread_id) !== text(threadId)) return null;
      return text(pending.agentic?.project_id) === text(projectId) ? pending : null;
    } catch (_) { return null; }
  }
  function pendingRows(pending){
    const f = object(pending?.fields);
    const yes = (value) => value === true || value === '1' || text(value).toLowerCase() === 'true';
    const addons = [yes(f.gutter_addon) || yes(f.include_gutter_measurements) ? t('agentic_order_gutters', 'Gutters') : '', yes(f.include_holiday_lights) ? t('agentic_order_holiday_lights', 'Holiday Lights') : '', yes(f.weather_addon) || yes(f.include_weather_report) ? t('agentic_order_weather', 'Historical Weather') : ''].filter(Boolean);
    let price = '';
    try { const amount = Number(f.order_quoted_amount); if (Number.isFinite(amount) && text(f.order_quoted_amount)) price = root.PlatformCommerce?.credit?.(amount) || ''; } catch (_) {}
    return {
      rows:[
        [t('agentic_order_property', 'Property'), text(f.address)],
        [t('agentic_order_type', 'Type'), typeLabel(null, text(f.project_type))],
        [t('agentic_order_report', 'Report'), f.measurement_scope === 'full_house' ? t('agentic_order_say_exterior', 'Full exterior report') : t('agentic_order_say_roof', 'Roof report')],
        [t('agentic_order_addons', 'Add-ons'), addons.join(', ')],
        [t('agentic_order_delivery', 'Delivery'), text(f.report_expedite_label || f.report_due_window_label)]
      ].filter(([, value]) => value),
      price,
      words:`${f.measurement_scope === 'full_house' ? t('agentic_order_say_exterior', 'Full exterior report') : t('agentic_order_say_roof', 'Roof report')}${addons.length ? ` ${t('agentic_order_with', 'with')} ${joinWords(addons.map((word) => word.toLowerCase()))}` : ''}`
    };
  }
  /** Back from the checkout with the credit in (billing marks it): the person says so once, and the chat asks. */
  function resumeToppedUp(workspace, projectId){
    const pending = pendingOrder(projectId, threadOf(workspace));
    if (!pending?.agentic?.topped_up) return;
    try { localStorage.setItem(PENDING_ORDER_KEY, JSON.stringify({ ...pending, agentic:{ ...pending.agentic, topped_up:0 } })); } catch (_) {}
    const tell = (tries = 0) => {
      const say = says.get(workspace);
      if (typeof say === 'function' && workspace.querySelector('.fma-msgs')) { say(t('agentic_order_say_topped_up', 'I topped up my credits.'), { order_said:t('agentic_order_say_topped_up', 'I topped up my credits.'), order_next:'topped_up', order_balance:(() => { try { return root.PlatformCommerce?.credit?.(Number(root.Portal?.credits?.lastCredits)) || ''; } catch (_) { return ''; } })() }); return; }
      if (tries < 40) setTimeout(() => tell(tries + 1), 250);
    };
    setTimeout(() => tell(), 1200);
  }
  let placingPending = false, pendingFailed = false;
  async function placePending(workspace, projectId){
    if (placingPending) return;
    const pending = pendingOrder(projectId, threadOf(workspace));
    const billing = root.Portal?.modules?.billing;
    if (!pending || typeof billing?.tryAutoSubmitPending !== 'function') return;
    placingPending = true; pendingFailed = false;
    redrawResume(workspace, projectId);
    try {
      const { words, price } = pendingRows(pending);
      if (await billing.tryAutoSubmitPending('agentic')) {
        const say = says.get(workspace);
        const message = price ? t('agentic_order_say_placed_price', 'I placed the order: {order}, {price}.', { order:words, price }) : t('agentic_order_say_placed', 'I placed the order: {order}.', { order:words });
        if (typeof say === 'function') say(message, { order_said:message.slice(0, 200), order_next:'placed' });
      } else pendingFailed = true;
    } finally { placingPending = false; redrawResume(workspace, projectId); }
  }
  function resumeHtml(projectId, threadId){
    const pending = pendingOrder(projectId, threadId);
    if (!pending) return `<p class="fmao-wait">${esc(t('agentic_order_no_pending', 'Nothing is waiting to be ordered.'))}</p>`;
    const { rows, price } = pendingRows(pending);
    return `<div class="fmao-summary">${rows.map(([label, value]) => `<div><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}${price ? `<div class="total"><span>${esc(t('agentic_order_total', 'Total'))}</span><b>${esc(price)}</b></div>` : ''}</div>
      ${pendingFailed ? `<p class="fmao-credit">${esc(t('agentic_order_place_failed', 'It was not placed: the credit still does not cover it, or it could not be sent. Top up, or try again.'))}</p>` : ''}
      <button type="button" class="fmao-go is-wide" data-fmao-go="place"${placingPending ? ' disabled' : ''}>${esc(placingPending ? t('agentic_order_placing', 'Placing the order…') : t('agentic_order_place', 'Place order'))}</button>`;
  }
  function redrawResume(workspace, projectId){
    for (const node of workspace?.querySelectorAll?.(`.fmao-part[data-fmao-part="resume"][data-fmao-project="${CSS.escape(projectId)}"]`) || []) node.innerHTML = resumeHtml(projectId, threadOf(workspace));
  }

  // ---- The left column's parts, drawn in the conversation.
  function summaryHtml(state){
    const type = state.types?.find((entry) => entry.key === state.type);
    const delivery = deliveryOf(state);
    const rows = [
      [t('agentic_order_property', 'Property'), state.address],
      [t('agentic_order_type', 'Type'), type?.label || ''],
      [t('agentic_order_report', 'Report'), scopeWords(state)],
      [t('agentic_order_pins', 'Structures'), String(state.pins || '')],
      [t('agentic_order_addons', 'Add-ons'), (state.addons || []).filter((addon) => addon.on).map((addon) => addon.label).join(', ')],
      [t('agentic_order_delivery', 'Delivery'), delivery?.label || '']
    ].filter(([, value]) => value);
    return `<div class="fmao-summary">${rows.map(([label, value]) => `<div><span>${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}${state.price ? `<div class="total"><span>${esc(t('agentic_order_total', 'Total'))}</span><b>${esc(state.price)}</b></div>` : ''}</div>`;
  }
  // The order draws the technician's notes and CC as one part; the conversation asks them one at a time.
  function groupOf(html, selector){
    if (!html) return '';
    const holder = document.createElement('template');
    holder.innerHTML = html;
    return [...holder.content.children].find((node) => node.matches(selector) || node.querySelector(selector))?.outerHTML || '';
  }
  const notesHtml = (html) => groupOf(html, 'textarea');
  // The type buttons with none selected (GP-380): a project with no type yet waits for the person's pick, not the default.
  function unpicked(html){
    if (!html) return '';
    const holder = document.createElement('template');
    holder.innerHTML = html;
    for (const node of holder.content.querySelectorAll('.r-type-btn.selected')) node.classList.remove('selected');
    for (const node of holder.content.querySelectorAll('.r-type-btn[aria-pressed="true"]')) node.setAttribute('aria-pressed', 'false');
    return holder.innerHTML;
  }
  const ccHtml = (html) => groupOf(html, '.r-cc-list,.r-cc-add');
  function partHtml(pane, part){
    if (part === 'resume') return resumeHtml(pane?.projectId || '', pane?.threadId);
    if (!pane || pane.error) return `<p class="fmao-wait">${esc(text(pane?.error?.message) || t('agentic_order_unavailable', 'The order is not available here.'))}</p>`;
    const state = pane.state;
    if (!state?.ready) return `<p class="fmao-wait">${esc(t('agentic_order_opening', 'Opening the order…'))}</p>`;
    if (!state.enabled) return `<p class="fmao-wait">${esc(t('agentic_order_off', 'Report ordering is not available for your company.'))}</p>`;
    if (state.ordered || pane.placed) {
      const html = part === 'notes' ? notesHtml(object(state.parts?.notes).html) : part === 'cc' ? ccHtml(object(state.parts?.notes).html) : object(state.parts?.[part]).html;
      return part === 'review' ? summaryHtml(pane.lastOrder || state) : `<div class="fmao-done" aria-disabled="true" style="pointer-events:none;opacity:.6">${html || ''}</div>`;
    }
    const own = object(state.parts?.[part]);
    switch (part) {
      case 'type': return state.type_chosen === false ? unpicked(own.html) : own.html || '';
      case 'report': return own.shown ? own.html : `<p class="fmao-wait">${esc(t('agentic_order_report_after_type', 'Pick the property type first.'))}</p>`;
      case 'pins': {
        // The order's own check: ticked, the pins are confirmed and said (GP-378: no separate Pins placed button).
        const on = !!state.location_confirmed && state.pins > 0;
        return `${own.html || ''}<button type="button" class="fmao-go is-quiet is-wide fmao-phone" data-fmao-go="map"><i class="fas fa-map-location-dot" aria-hidden="true"></i>${esc(t('agentic_order_show_map', 'Show the map'))}</button><button type="button" class="fmao-check${on ? ' is-on' : ''}" data-fmao-go="pins" role="checkbox" aria-checked="${on}"${state.pins > 0 ? '' : ' disabled'}><i class="${on ? 'fas fa-square-check' : 'far fa-square'}" aria-hidden="true"></i><span>${esc(state.pins > 0 ? t('agentic_order_pins_confirm', 'I have placed a pin on every structure to be included in this report') : t('agentic_order_place_pins', 'Place a pin on the map'))}</span></button>`;
      }
      case 'addons': return own.shown ? own.html : `<p class="fmao-wait">${esc(t('agentic_order_no_addons', 'No add-ons are offered for this order.'))}</p>`;
      case 'delivery': return own.shown ? own.html : `<p class="fmao-wait">${esc(t('agentic_order_no_delivery', 'Delivery is standard for this order.'))}</p>`;
      case 'notes': return notesHtml(own.html);
      case 'cc': return ccHtml(object(state.parts?.notes).html) || `<p class="fmao-wait">${esc(t('agentic_order_no_cc', 'Reports go to you only for this order.'))}</p>`;
      case 'review': return `${summaryHtml(state)}${state.short && state.balance_label ? `<p class="fmao-credit">${esc(t('agentic_order_credit_short', 'You have {balance} in credit. Order opens the checkout to top up first; you come back here after.', { balance:state.balance_label }))}</p>` : ''}${own.shown ? own.html : `<p class="fmao-wait">${esc(t('agentic_order_not_ready', 'The order is not complete yet: place the pins and pick what to order first.'))}</p>`}`;
      default: return '';
    }
  }
  // An older review, folded once a newer one shows the order as it is now: what it said then, under "Previous order".
  const folded = new Map();              // render id -> the folded review's markup
  const foldedHtml = (summary) => `<details class="fmao-previous"><summary>${esc(t('agentic_order_previous', 'Previous order'))}</summary>${summary || ''}</details>`;
  function redrawParts(pane){
    const reviews = [...pane.workspace.querySelectorAll(`.fmao-part[data-fmao-part="review"][data-fmao-project="${CSS.escape(pane.projectId)}"]`)];
    for (const node of reviews.slice(0, -1)) {
      if (node.dataset.fmaoFolded) continue;
      const html = foldedHtml(node.querySelector('.fmao-summary')?.outerHTML);
      node.dataset.fmaoFolded = '1';
      node.innerHTML = html;
      if (node.dataset.fmaoRender) folded.set(node.dataset.fmaoRender, html);
    }
    for (const node of pane.workspace.querySelectorAll(`.fmao-part[data-fmao-project="${CSS.escape(pane.projectId)}"]:not([data-fmao-folded])`)) {
      const part = node.dataset.fmaoPart;
      // Never under the person's fingers: a field they are typing in keeps its caret.
      if (node.contains(document.activeElement) && document.activeElement?.matches?.('input,textarea,select')) continue;
      const html = partHtml(pane, part);
      if (node.innerHTML !== html) node.innerHTML = html;
    }
  }

  // Taps and typing in the parts drawn in the conversation: the order's own control, then what the person said.
  document.addEventListener('click', (event) => {
    const node = event.target.closest?.('.fmao-part');
    if (!node) return;
    event.stopPropagation();
    const workspace = workspaceOf(node), projectId = text(node.dataset.fmaoProject), part = node.dataset.fmaoPart;
    if (!workspace || !projectId) return;
    if (part === 'resume') { if (event.target.closest('[data-fmao-go="place"]:not(:disabled)')) void placePending(workspace, projectId); return; }
    const pane = paneFor(workspace, projectId);
    if (!pane?.api || !pane.state?.ready || pane.state.ordered || pane.placed) return;
    const action = event.target.closest('[data-fmao-go]:not(:disabled)')?.dataset.fmaoGo;
    if (action === 'map') { opens.get(workspace)?.('order_map'); return; }
    if (action === 'pins') {
      // Ticked, the pins are confirmed and said (once: ticking again later only confirms); unticked, no longer confirmed.
      const on = !(pane.state.location_confirmed && pane.state.pins > 0);
      pane.api.confirmLocation(on);
      if (!on || pane.pinsSaid) return;
      pane.pinsSaid = true;
      const pins = Number(pane.state.pins) || 0;
      void answer(pane, 'pins', pins === 1 ? t('agentic_order_say_pin', 'I placed 1 pin.') : t('agentic_order_say_pins', 'I placed {count} pins.', { count:pins }));
      return;
    }
    const control = event.target.closest('[data-agentic-ref]');
    if (!control || control.disabled || event.target.closest('.r-info-tip')) return;
    event.preventDefault();
    // The type, the report and a delivery speed are answers: said as soon as they are picked, the next part coming with
    // the reply. One already picked is said as it is, so a tap on it goes on too.
    const answers = (part === 'type' && control.matches('.r-type-btn')) || (part === 'report' && control.matches('[data-scope]'));
    const was = control.classList.contains('selected') || control.getAttribute('aria-pressed') === 'true';
    // The order's choices are pressed by their value (a Full Exterior's buttons are drawn again on every change); other
    // controls (Clear All, Add CC) by the control.
    if (answers && was) { /* already picked: said below */ }
    else if (control.matches('.r-type-btn[data-type]')) pane.api.setType(control.dataset.type);
    else if (control.matches('[data-scope]')) pane.api.setScope(control.dataset.scope === 'full_house' ? 'exterior' : 'roof');
    else if (control.matches('[data-report-addon]')) pane.api.setAddon(control.dataset.reportAddon, !control.classList.contains('selected'));
    else if (control.matches('[data-expedite-option]')) pane.api.setExpedite(control.dataset.expediteOption);
    else pane.api.press(control.dataset.agenticRef);
    if (part === 'type' && answers) void answer(pane, 'type', text(control.querySelector('.r-type-label')?.textContent) || typeLabel(pane.state, control.dataset.type));
    if (part === 'delivery' && control.matches('[data-expedite-option]')) sayPart.delivery(pane);
    if (part === 'report' && answers) void answer(pane, 'report', control.dataset.scope === 'full_house' ? t('agentic_order_say_full_exterior', 'Full Exterior') : t('agentic_order_say_roof_only', 'Roof'));
  }, true);
  // A suggested reply under the newest part is its answer (GP-378): taken here, in the order, and said with what comes next.
  document.addEventListener('click', (event) => {
    const chip = event.target.closest?.('[data-fma-reply]');
    const workspace = chip && workspaceOf(chip);
    if (!workspace) return;
    const node = [...workspace.querySelectorAll('.fmao-part[data-fmao-project]:not([data-fmao-folded])')].at(-1);
    if (!node || node.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_PRECEDING) return;
    const pane = paneFor(workspace, text(node.dataset.fmaoProject));
    if (!pane?.api || !pane.state?.ready) return;
    const reply = replies(pane, node.dataset.fmaoPart).find((entry) => entry.label === text(chip.dataset.fmaReply));
    if (!reply) return;
    event.preventDefault(); event.stopImmediatePropagation();
    chip.closest('.fma-replies')?.remove();
    try { reply.run(); } catch (error) { console.warn('[agentic-order] could not answer', error); }
  }, true);
  document.addEventListener('input', (event) => {
    const field = event.target.closest?.('.fmao-part [data-agentic-ref]');
    if (!field || !('value' in field)) return;
    const node = field.closest('.fmao-part');
    const pane = paneFor(workspaceOf(node), text(node.dataset.fmaoProject));
    pane?.api?.input(field.dataset.agenticRef, field.value);
  }, true);

  // ---- The widget sources.
  function mountOrder(element, ctx, sourceSection){
    injectStyles();
    const workspace = workspaceOf(element);
    const projectId = text(ctx?.subject?.project_id);
    const section = sourceSection === 'status' ? 'status' : 'location';
    if (typeof ctx?.say === 'function' && workspace) says.set(workspace, ctx.say);
    noteThread(workspace, ctx);
    if (!projectId || !workspace) {
      element.innerHTML = `<div class="fmao"><div class="fmao-slot">${esc(t('agentic_order_no_project', 'Pick the project first.'))}</div></div>`;
      return { refresh(){}, destroy(){} };
    }
    const pane = paneFor(workspace, projectId, { status:section === 'status' });
    if (!pane) { element.innerHTML = `<div class="fmao"><div class="fmao-slot">${esc(t('agentic_order_unavailable', 'The order is not available here.'))}</div></div>`; return { refresh(){}, destroy(){} }; }
    element.innerHTML = `<div class="fmao"><div class="fmao-slot" data-section="${esc(section)}" data-fmao-slot>${esc(t('agentic_order_opening', 'Opening the order…'))}</div></div>`;
    const entry = {
      section, element, slot:element.querySelector('[data-fmao-slot]'),
      update(state){ if (!state?.enabled && state?.ready && entry.slot && section !== 'status') entry.slot.textContent = t('agentic_order_off', 'Report ordering is not available for your company.'); },
      failed(error){ if (entry.slot) entry.slot.textContent = text(error?.message) || t('agentic_order_unavailable', 'The order is not available here.'); }
    };
    pane.widgets.add(entry);
    if (ctx?.render?.set) want(pane, ctx.render.set);
    if (pane.state) entry.update(pane.state);
    if (section === 'location') resumeToppedUp(workspace, projectId);
    requestAnimationFrame(() => { if (!pane.closed) placePane(pane); });
    return {
      refresh(render){ if (render?.set) want(pane, render.set); if (pane.state) entry.update(pane.state); placePane(pane); },
      destroy(){ pane.widgets.delete(entry); if (!pane.closed) placePane(pane); }
    };
  }

  // Each render drawn as a part, numbered for this page (a conversation drawn again keeps what was folded).
  const renderIds = new WeakMap(), shownAs = new WeakMap();
  let renders = 0;
  const renderId = (render) => { if (!render || typeof render !== 'object') return ''; if (!renderIds.has(render)) renderIds.set(render, `p${++renders}`); return renderIds.get(render); };
  const SOURCES = {
    report_order:{
      mount:(element, ctx) => mountOrder(element, ctx),
      // The left column's parts live in the conversation (agentic.js never opens them on the other side).
      inline:(ref) => isPart(ref),
      // On a phone (GP-366) the map is the workspace's one full-screen pane, over the conversation.
      phone:(ref) => (isPart(ref) ? 'inline' : 'pane'),
      card(render, ctx){
        const part = sectionOf(ctx?.widget);
        const projectId = text(ctx?.subject?.project_id);
        if (!PARTS.includes(part) || !projectId) return '';
        injectStyles();
        const workspace = workspaceOf(ctx.element);
        if (workspace && typeof ctx.say === 'function') says.set(workspace, ctx.say);
        if (workspace && typeof ctx.open === 'function') opens.set(workspace, ctx.open);
        noteThread(workspace, ctx);
        const pane = part === 'resume' ? null : paneFor(workspace, projectId);
        const id = renderId(render);
        // A change the agent makes once the review is up shows the review again, as it is now (GP-378), not the earlier part.
        let shown = part;
        if (render && typeof render === 'object') {
          if (!shownAs.has(render)) shownAs.set(render, render.set && ['pins', 'addons', 'delivery', 'notes', 'cc'].includes(part) && workspace?.querySelector(`.fmao-part[data-fmao-part="review"][data-fmao-project="${CSS.escape(projectId)}"]`) ? 'review' : part);
          shown = shownAs.get(render);
        }
        const html = folded.get(id);
        return `<div class="fmao-part" data-fmao-part="${esc(shown)}" data-fmao-project="${esc(projectId)}" data-fmao-render="${esc(id)}"${html ? ' data-fmao-folded="1"' : ''}>${html || (part === 'resume' ? resumeHtml(projectId, threadOf(workspace)) : partHtml(pane, shown))}</div>`;
      },
      // What the person typed instead of tapping, set by the agent on the part's render.
      apply(render, ctx){
        const workspace = workspaceOf(ctx?.element), projectId = text(ctx?.subject?.project_id);
        if (!workspace || !projectId) return;
        noteThread(workspace, ctx);
        if (render?.set?.place === true && sectionOf(ctx.widget) === 'resume') { void placePending(workspace, projectId); return; }
        const pane = paneFor(workspace, projectId);
        if (pane) want(pane, render.set);
      }
    },
    report_status:{ mount:(element, ctx) => mountOrder(element, ctx, 'status') }
  };

  const A = root.FirstMateAgenticFlow;
  if (typeof A?.registerSource === 'function') for (const [name, definition] of Object.entries(SOURCES)) A.registerSource(name, definition);
  else { const queue = root.__fmAgenticSources = root.__fmAgenticSources || []; for (const entry of Object.entries(SOURCES)) queue.push(entry); }
  root.FirstMateAgenticOrderWidgets = { version:VERSION, sources:SOURCES, ready };
})(window);
