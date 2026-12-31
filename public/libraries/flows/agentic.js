/* libraries/flows/agentic.js
 * The agentic flow player (GP-317, GP-318; docs/architecture/flows.md, "Agentic flows (GP-317)"): a flow of kind
 * `agentic` played as the assistant's workspace (PlatformAssistant.workspace, GP-311), the style `agentic_workspace`.
 * The conversation on one side, one widget at a time on the other; the header has the flow's title on the left and the
 * widgets opened so far on the right (as the Ops configuration editor switches materials, labor and equipment), an
 * Agent toggle on phones and a close X. There is no step count: the steps are the agent's checklist, on the server.
 *
 *   FirstMateAgenticFlow.open(container, {
 *     orgId, flowId, subject: { document_id?, project_id?, form_id?, theme_id? },
 *     widgets: { <id>: { mount(el, ctx) -> { refresh?(), destroy?() }, card?(render) -> html } },   // the host's widgets
 *       (by the ref's id, else by the ref's `widget`: one host widget draws every ref that names it, each with its own
 *       `config`, GP-374: the Ops configuration's material groups)
 *     getContext?() -> {},   // added to ui_context
 *     inChat?: true,         // a desktop draws the widgets in the conversation too, as a phone does; a pane widget
 *       (`phone: 'pane'`) still opens on the other side (GP-379: the Ops configuration's groups, a piece at a time)
 *     onNext?({ flow, from, render }) -> Promise<{ document_id?, project_id? } | { subject, widgets? } | null>,
 *     onProjectPicked?({ projectId, flowId, thread }) -> Promise<true | { subject, widgets? } | null>,   // GP-512, below
 *     onClose?(),            // the person closed the workspace (never a handoff to the next flow)
 *     back?: { label, run() }, // the opener's way back (GP-599: the form builder's "Forms"): a back button before the title,
 *       in place of the X; a phone's back arrow runs it too
 *     bar?: { before?: Element, after?: Element },   // the opener's own controls in the header (GP-599): `before` the
 *       widget tabs (the form's name and save state), `after` them (Publish); on a phone a row under the title
 *     tabs?: WidgetId[] | () => WidgetId[],   // widgets offered as tabs from the start, in this order (GP-599), before any
 *       others opened; drawn the first time they are shown (refreshTabs() reads a function again). A host widget's `label`
 *       (text or function) names its tab
 *     onShow?(widgetId),     // the widget shown on the other side changed (a tab, the agent, the opener)
 *     card?: true,           // a desktop in a container (GP-599): the agent on the page's own background with the back
 *       button and the flow's title as a pill over it, and the widgets in a card beside it, its tabs and the bar at the
 *       card's top (the layout of the docked assistant beside an app)
 *     canvas?: true,         // with `card`: the open layout. No card: the widgets sit on the page's own background with an
 *       outer margin (--fmaf-canvas-margin on the host changes it), the bar is a plain row over them, and a widget
 *       draws the cards it needs itself (the theme workspace: a floating page and one inset settings card)
 *     ownHead?: true,       // with `canvas`: the widget draws the header row itself, across the whole workspace. It pads the
 *       row's left by var(--fmaf-lead-room,0px) (the way back), keeps what is under the row clear of the agent with
 *       margin-left:var(--fmaf-chat-room,0px), and tells setHeadHeight(px) how high the row is
 *     paneFirst?: true,      // a phone opens on its pane (the template's document), at full height until the person writes to
 *       the agent; one tab needs no row of tabs there
 *     thread?                // the conversation to open again (GP-377: a chained one, back from the checkout)
 *     fast?: true,           // fast open (the automation editor): the opening lines show at once (no intro, no typing,
 *       the pop sound still plays) and the opener's widget the opening shows with them, in the window's first frame when
 *       the flow is known in this page (an earlier open, or preload()); the conversation then loads under them. Later
 *       replies as usual. Any opener may pass it for any flow
 *     compact?: true,        // a window (no container) on a desktop: centred and smaller (at most 1240 by 820), opening in a
      blink rather than the full-screen grow; a phone is full screen as always (the schedule's social post creator)
    onError?(error)        // the flow or its conversation could not be opened (the opener may draw its own fallback)
 *   }) -> { show(widgetId), refresh(widgetId?), refreshTabs(), close(), restart(), setChatHidden(hidden), chatHidden, current,
 *     assistant, flow, flowId, element }
 *   FirstMateAgenticFlow.preload(orgId, flowId) -> Promise   // reads the flow once, so a fast open draws at once
 *   mount ctx: { orgId, subject, flow, widget (its ref), render (the render that opened it), conversation (the route's whole
 *     answer), open(id), say(text), close(), setProject(projectId), paneAction({ icon, label, confirm?, go?, run }) };
 *     a widget's refresh(render) gets the render that showed it again (its `set` values, GP-342)
 *
 * Layout (GP-383): a widget is `padded` (the default: it sits in its side with room around it) or `expanded` (a viewer:
 * it fills its side to the frame's top, right and bottom, and the header's buttons, the widget tabs, the widget's own
 * buttons (paneAction) and the X float over it). Its ref's `layout`, else the host's widget or the source (`layout`, or
 * the source's `layout(ref)`) says which; the proposal's document is `expanded`. A phone has its own pane instead.
 * Size (GP-394): the two go together. `size: 'large'` (on the ref, the host's widget or the source, or the source's
 * `size(ref)`) is a big widget everywhere: `expanded` on a desktop and `phone: 'pane'` on a phone (the proposal's
 * document, the payments setup); `size: 'normal'` is `padded` and inline. A `layout` or `phone` at the same place wins.
 *   FirstMateAgenticFlow.registerSource(name, { mount(el, ctx), card?(render, ctx), inline?(ref), apply?(render, ctx) })
 *     widgets of another source (GP-321: 'step', 'setup_step'), drawn as host widgets are; a host widget with the same id
 *     still wins. A file that loads first queues its sources in `window.__fmAgenticSources = [[name, def], ...]`.
 *     `inline(ref)` true (GP-364): the widget lives only in the conversation, as its card (the report order's parts, between
 *     the agent's lines); it never opens on the other side, and a reply's `set` for it goes to `apply(render, ctx)`.
 *     A card's ctx has `element` (the workspace) and `say(text, context?)`.
 *   say(text, context?)   the person says it; `context` (short plain values) goes with that one message in ui_context, so a
 *     domain can answer it at once (GP-364).
 *
 * `container` given: the workspace fills it (the documents tab, full screen, not a modal). `container` null: it opens in a
 * window over the page, as the Ops configuration editor does (style param `container: modal`).
 *
 * The conversation is the thread kept with the flow's subject (the document or project, else the organization, GP-331):
 * POST /v1/flows/organizations/:orgId/agentic/:flowId/conversation { document_id?, project_id?, reopen? } answers
 * { thread, flow: { id, version, name, agent, steps } }. The workspace opens `agent.open` first, then every widget a
 * reply opens: a render { type: "agentic_widget", widget, open?, inline?, title?, rows?, note? } with `open` shows the
 * widget (added to the header; one already open is refreshed). `inline` renders are drawn in the message by the
 * assistant as a compact card (this file gives it the host's `card(render)` when there is one); a tap opens the widget.
 * A widget is `host` (the opener's `widgets[id].mount`) or `platform` (a catalog widget, `FirstMateWidgets.mount`, as
 * blocks/widget.js mounts one).
 *
 * A phone (GP-366, flows.md "Agentic flows on a phone"): one chat. The header is a back arrow and the title (no icon, widget
 * tabs, Agent button or X). Every widget is drawn in the conversation itself: the live widget sits in the newest message
 * that shows it (older ones keep its compact card), and one the messages do not show waits under them. A widget that
 * is a place to look at (`phone: 'pane'` on its ref, the host's widget or the source, `placement(ref)`: the document,
 * the report order's map) is the one full-screen pane instead: it grows over the conversation from the header's
 * chat / pane toggle, animating its height, and leaves the latest exchange (a mini chat) and the message box under it;
 * its own header buttons come from `ctx.paneAction({ icon, label, confirm?, run })`. The
 * assistant draws every widget's card there (surface `inChat`) and the flow puts the live widgets in (`onRender`).
 * While one is open on a phone, `<html data-fmaf-phone>` is set: the project window's footer bar steps aside, so the
 * message box is the bottom bar. Widgets get `ctx.phone` (and `ctx.inline` when drawn in the conversation).
 *
 * Chaining (flows.md, "Chaining"): a reply's render { type: "agentic_flow_next", flow, label? } hands off to the flow
 * this one chains into. `onNext` gives its record (null: stay); without it the next flow gets the same record (a flow
 * about none ignores it). The workspace then opens that flow in place (same container or window): its header, widgets
 * (the opener's, plus any `onNext` returns) and conversation, whose opening plays on. The old flow's widgets are
 * destroyed; the dev console hears fm:agentic-flow:close, then :open.
 *
 * Roll back (GP-466, flows.md "Dev mode"): for the development tools audience (the dev console is on the page), every
 * stored message but the last has a small button beside it, shown on hover (a tap on the message on a phone). It makes
 * that message the last one: POST …/agentic/:flowId/rollback { thread_id, message_id } deletes the later messages and
 * takes the conversation's flow run back to that point, and the flow opens again in place (as Restart does), so every
 * widget is drawn again from the server.
 *
 * A flow that ensures a project (GP-342, `agent.ensure: ["project"]`) opens without one from the global assistant or a
 * contact (`subject.contact_id`). Once the project picker picks one (ctx.setProject) or the agent finds it (a render
 * { type: "agentic_flow_project", project_id }), the same flow opens about that project in place, the conversation going on.
 * A document flow that ensures one (GP-512, Documents' New) has no document yet: `onProjectPicked` makes the draft on the
 * project and gives its subject (the flow goes on about it in place), or opens it itself carrying `thread` (true: this
 * workspace closes quietly). Without the hook a document flow's pick is refused.
 */
(function(root){
  'use strict';
  if (root.FirstMateAgenticFlow?.version) return;
  const VERSION = '20261230-suggest';
  const SCRIPT_SRC = document.currentScript?.src || '';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const text = (value) => String(value ?? '').trim();
  const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (match, name) => (values && name in values ? String(values[name]) : match));
  const t = (key, fallback, values) => { const value = fill(fallback, values); return root.PlatformLanguage?.text?.('flows', key, value, values) ?? value; };
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const ICON = /^fa-[a-z0-9-]+$/;
  // A phone (GP-366): the same width the workspace switches to one side at a time.
  const isPhone = () => !!root.matchMedia?.('(max-width: 900px)').matches;
  // The development tools audience (GP-466): the dev console mounted on this page or the portal around its frame.
  const devTools = () => { try { return !!(root.FirstMateDevConsole || (root.top !== root && root.top.FirstMateDevConsole)); } catch (_) { return !!root.FirstMateDevConsole; } };
  // Phone workspaces open now: while there is one, <html data-fmaf-phone> tells the page's bottom bar to step aside.
  let phonesOpen = 0;
  const phoneOpened = (on) => {
    phonesOpen = Math.max(0, phonesOpen + (on ? 1 : -1));
    if (phonesOpen) document.documentElement.dataset.fmafPhone = 'open'; else delete document.documentElement.dataset.fmafPhone;
    root.dispatchEvent(new CustomEvent('fm:agentic-flow:phone', { detail:{ open:phonesOpen > 0 } }));
  };
  // Widget sources besides `host` and `platform`, registered by other files (registerSource).
  const SOURCES = new Map();
  function registerSource(name, definition){
    name = text(name);
    if (!name || name === 'host' || name === 'platform' || typeof definition?.mount !== 'function') throw new Error('A widget source needs a name and mount(el, ctx).');
    SOURCES.set(name, definition);
  }

  // ---- Requests: `/v1/flows`, beside the platform API's base, through PlatformAPI when the page has it.
  function csrf(){
    try {
      const name = text(root.__APP?.platformSessionCookieName || 'fm_platform_session');
      const found = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${encodeURIComponent(`${name}_csrf`)}=`));
      return found ? decodeURIComponent(found.split('=').slice(1).join('=')) : '';
    } catch (_) { return ''; }
  }
  const flowsBase = () => new URL((text(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/flows'), location.href).href.replace(/\/$/, '');
  async function request(path, options = {}){
    const url = `${flowsBase()}/${path.replace(/^\/+/, '')}`;
    if (root.PlatformAPI?.request) return root.PlatformAPI.request(url, options);
    const method = text(options.method || 'GET').toUpperCase();
    const response = await fetch(url, { method, credentials:'include', cache:'no-store', headers:{ Accept:'application/json', ...(options.body ? { 'Content-Type':'application/json' } : {}), ...(method !== 'GET' && csrf() ? { 'X-Platform-CSRF':csrf() } : {}) }, ...(options.body ? { body:JSON.stringify(options.body) } : {}) });
    const raw = await response.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) {}
    if (!response.ok || data?.ok === false) { const error = new Error(text(data?.message || data?.error) || `Request failed (${response.status})`); error.status = response.status; error.data = data; throw error; }
    return data;
  }

  // ---- Fast open: what a flow opens with, kept for this page (its view and opening lines, per organization), from an
  // open's answer or preload(). A fast open draws from it at once and the conversation's own answer replaces it.
  const VIEWS = new Map(), PRELOADS = new Map();
  const viewKey = (orgId, flowId) => `${orgId}:${flowId}`;
  /** The opening lines a new conversation starts with, from the flow's `agent.opening` (as the route builds them). */
  const openingOf = (flow) => (Array.isArray(flow?.agent?.opening) ? flow.agent.opening : []).filter((line) => text(line?.content)).map((line) => ({ content:text(line.content), data:{
    source:'agentic_flow_opening', ...(Array.isArray(line.suggested_replies) && line.suggested_replies.length ? { suggested_replies:line.suggested_replies } : {}),
    ...(text(line.composer_placeholder) ? { composer_placeholder:text(line.composer_placeholder) } : {}),
    ...(Array.isArray(line.widgets) && line.widgets.length ? { renders:line.widgets.map((widget) => ({ type:'agentic_widget', widget, inline:true })) } : {}) } }));
  function remember(orgId, flowId, flow, opening){
    if (!flow?.agent) return;
    VIEWS.set(viewKey(orgId, flowId), { flow, opening:Array.isArray(opening) && opening.length ? opening : openingOf(flow) });
  }
  function preload(orgId, flowId){
    orgId = text(orgId); flowId = text(flowId);
    if (!orgId || !flowId) return Promise.resolve(null);
    const key = viewKey(orgId, flowId);
    if (VIEWS.has(key)) return Promise.resolve(VIEWS.get(key));
    if (!PRELOADS.has(key)) PRELOADS.set(key, request(`organizations/${encodeURIComponent(orgId)}/flows/${encodeURIComponent(flowId)}`).then((answer) => {
      const definition = answer?.flow?.definition;
      if (definition?.agent && !VIEWS.has(key)) remember(orgId, flowId, { id:flowId, version:answer.flow.version, name:definition.name, icon:definition.icon, color:definition.color, style:definition.style || { id:'agentic_workspace', params:{} }, agent:definition.agent, steps:Array.isArray(definition.steps) ? definition.steps : [] });
      return VIEWS.get(key) || null;
    }).catch(() => null).finally(() => PRELOADS.delete(key)));
    return PRELOADS.get(key);
  }

  // ---- Platform widgets on demand: the runtime, the entry (from a fresh catalog when the page cached an older one) and
  // a renderer that lives in its own file (blocks/widget.js does the same).
  const RENDERERS = { 'work.completion':'completion-widgets.js', 'project.photos.review':'completion-widgets.js' };
  // The step and setup step widget sources (agentic-widgets.js, GP-321) and the flow player they draw blocks with.
  let sourcesLoading = null;
  const script = (file, ready) => new Promise((resolve, reject) => {
    if (ready()) return resolve();
    const element = document.createElement('script');
    try { element.src = new URL(file, SCRIPT_SRC || `${location.origin}/libraries/flows/agentic.js`).href; } catch (_) { element.src = `/libraries/flows/${file}`; }
    // A file missing on the server answers with the portal page (a redirect, HTML), which still fires `load` (GP-361):
    // it only counts as loaded when it set what it defines.
    element.onload = () => (ready() ? resolve() : reject(new Error(`Could not load ${file}`))); element.onerror = () => reject(new Error(`Could not load ${file}`));
    document.head.appendChild(element);
  });
  const loadSources = () => sourcesLoading ||= script('flow-player.js', () => !!root.FirstMateFlows)
    .then(() => script(`agentic-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticWidgets))
    .catch((error) => { sourcesLoading = null; throw error; });
  // The report order's widgets (GP-342): the report workflow's own order and the project's report status, in a file of their own.
  let orderLoading = null;
  const loadOrderSources = () => orderLoading ||= script(`agentic-order-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticOrderWidgets)
    .catch((error) => { orderLoading = null; throw error; });
  // Generate Invoice's widgets (GP-390): the invoice form, the invoice and sending it, over the project's saved draft.
  let invoiceLoading = null;
  const loadInvoiceSources = () => invoiceLoading ||= script(`agentic-invoice-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticInvoiceWidgets)
    .catch((error) => { invoiceLoading = null; throw error; });
  // A document flow's form (GP-395): one step of the document's own workflow, in the conversation.
  let documentLoading = null;
  const loadDocumentSources = () => documentLoading ||= script(`agentic-document-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticDocumentWidgets)
    .catch((error) => { documentLoading = null; throw error; });
  // The agentic feedback setup's widgets (GP-517): the company's review pages and the feedback summary.
  let feedbackLoading = null;
  const loadFeedbackSources = () => feedbackLoading ||= script(`agentic-feedback-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticFeedbackWidgets)
    .catch((error) => { feedbackLoading = null; throw error; });
  // The agentic supplier setup's widgets (GP-575): the supplier picker, a supplier's price list and how it takes orders.
  let supplierLoading = null;
  const loadSupplierSources = () => supplierLoading ||= script(`agentic-supplier-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticSupplierWidgets)
    .catch((error) => { supplierLoading = null; throw error; });
  // The agentic SMS setup's widgets (GP-676): carrier registration in small pieces, the number, the plan and the review.
  let smsLoading = null;
  const loadSmsSources = () => smsLoading ||= script(`sms-agreement.js?v=${VERSION}`, () => !!root.FirstMateSmsAgreement).then(() => script(`agentic-sms-widgets.js?v=${VERSION}`, () => !!root.FirstMateAgenticSmsWidgets))
    .catch((error) => { smsLoading = null; throw error; });
  // Which file draws each on-demand source.
  let socialLoading;
  const loadSocial = () => socialLoading ||= script('agentic-social-post.js?v='+VERSION, () => !!root.FirstMateSocialPost)
    .catch(error => { socialLoading=null; throw error; });
  const SOURCE_FILES = { social_post:loadSocial, step:loadSources, setup_step:loadSources, guided_step:loadSources, automations:loadSources, project_picker:loadSources, payments_setup:loadSources, report_order:loadOrderSources, report_status:loadOrderSources, invoice:loadInvoiceSources, document:loadDocumentSources, feedback:loadFeedbackSources, suppliers:loadSupplierSources, sms:loadSmsSources };
  // The files of every source a flow declares, loaded before its conversation is drawn (GP-364): its cards are the
  // source's own from the first message, never the plain card while the file is still on its way.
  const preloadSources = (flow) => Promise.all([...new Set((flow?.agent?.widgets || []).map((widget) => text(widget?.source)))]
    .map((source) => SOURCE_FILES[source]?.().catch(() => null))).catch(() => null);
  const inlineOnly = (ref) => { try { return !!ref && SOURCES.get(text(ref.source))?.inline?.(ref) === true; } catch (_) { return false; } };
  const widgetsBase = () => { try { return new URL('../platform-widgets/', SCRIPT_SRC || `${location.origin}/libraries/flows/agentic.js`); } catch (_) { return new URL('/libraries/platform-widgets/', location.href); } };
  const loaded = new Map();
  const loadScript = (url) => {
    if (!loaded.has(url)) loaded.set(url, new Promise((resolve, reject) => { const tag = document.createElement('script'); tag.src = url; tag.onload = resolve; tag.onerror = () => { loaded.delete(url); reject(new Error('A widget could not load.')); }; document.head.append(tag); }));
    return loaded.get(url);
  };
  let catalog = null;
  async function platformWidgets(id, version){
    if (!root.FirstMateWidgets) await loadScript(new URL(`runtime.js?v=${VERSION}`, widgetsBase()).href);
    const W = root.FirstMateWidgets;
    await W.ready;
    if (typeof W.describe === 'function' && !(await W.describe(id, version))) {
      catalog ||= fetch(new URL('catalog.json', widgetsBase()).href, { credentials:'same-origin' }).then((response) => response.json()).catch(() => []);
      const def = (await catalog).find((row) => row.id === id && String(row.version) === String(version));
      if (def && !(await W.describe(def.id, def.version))) W.register(def);
    }
    if (RENDERERS[id] && !root.FirstMateCompletionWidgets) await loadScript(new URL(`${RENDERERS[id]}?v=${VERSION}`, widgetsBase()).href);
    return W;
  }

  function injectStyles(){
    if (document.getElementById('fm-agentic-flow-style')) return;
    const style = document.createElement('style');
    style.id = 'fm-agentic-flow-style';
    // The Ops configuration editor's look (materials/calculations-editor.js, .mce-*), with the widget switcher in its
    // header in place of the lists.
    style.textContent = `
      .fmaf-overlay{position:fixed;inset:0;z-index:2147483540;display:flex;padding:16px;box-sizing:border-box;background:rgba(15,23,42,.42);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);opacity:0;transition:opacity .22s ease}
      .fmaf-overlay.is-open{opacity:1}.fmaf-overlay.is-closing{opacity:0}
      .fmaf{position:relative;flex:1;display:flex;flex-direction:column;min-width:0;min-height:0;background:var(--af-surface,#fff);color:var(--af-text,#1d2939);font-size:13px;overflow:hidden}
      .fmaf-overlay>.fmaf{border-radius:16px;box-shadow:0 40px 120px rgba(15,23,42,.32);transform:translateY(10px) scale(.98);transition:transform .32s cubic-bezier(.2,.8,.25,1)}
      .fmaf-overlay.is-open>.fmaf{transform:none}
      .fmaf-overlay.is-compact{padding:32px;align-items:center;justify-content:center;transition-duration:.12s}
      .fmaf-overlay.is-compact>.fmaf{flex:0 1 1240px;height:min(820px,100%);transform:translateY(4px);transition-duration:.14s}
      .fmaf-overlay.is-compact.is-open>.fmaf{transform:none}
      /* An editor's workspace follows the colour scheme; a setup's widgets draw their own light surfaces, so it stays light. */
      .fmaf.is-themed{--af-surface:var(--fm-surface,#fff);--af-surface-2:var(--fm-surface-2,#f8fafc);--af-surface-3:var(--fm-surface-3,#f2f4f7);--af-text:var(--fm-text,#101828);--af-text-2:var(--fm-text-2,#344054);--af-text-3:var(--fm-text-3,#667085);--af-text-4:var(--fm-text-4,#98a2b3);--af-border:var(--fm-border,#e4e7ec);--af-border-strong:var(--fm-border-strong,#d0d5dd);}
      .fmaf.is-host{width:100%;height:100%;box-sizing:border-box}
      .fmaf.is-headless>.fmaf-head{display:none}
      .fmaf-head{display:flex;align-items:center;gap:12px;padding:20px 24px 8px 32px;flex:none;min-width:0}
      .fmaf-action{color:var(--af-text-3,#667085)}
      .fmaf-edit-agent{color:#7a5af8}.fmaf-edit-agent[hidden]{display:none}
      .fmaf-editor{position:absolute;top:0;right:0;bottom:0;width:min(1180px,90%);z-index:5;display:flex;flex-direction:column;background:var(--af-surface,#fff);box-shadow:-24px 0 60px rgba(15,23,42,.18);border-left:1px solid var(--af-border,#eaecf0)}
      .fmaf-editor-head{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;border-bottom:1px solid var(--af-border,#eaecf0)}
      .fmaf-editor-body{flex:1;min-height:0;overflow:auto}
      .fmaf-choices{display:grid;gap:8px;max-width:520px;margin:8px auto 0}
      .fmaf-choices-q{margin:0 0 6px;font-size:15px;font-weight:650;color:var(--af-text,#101828)}
      .fmaf-choice{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:10px 16px;border:1px solid var(--af-border,#e4e7ec);border-radius:12px;background:var(--af-surface,#fff);font:inherit;font-size:14px;font-weight:600;color:var(--af-text,#101828);text-align:left;cursor:pointer;transition:border-color .15s,background .15s}
      .fmaf-choice:hover{border-color:var(--primary,#d93025);background:rgba(var(--primary-rgb,217,48,37),.04)}
      .fmaf-choice i{color:var(--af-text-4,#98a2b3);font-size:12px}
      .fmaf-choices-note{margin:6px 0 0;color:var(--af-text-4,#98a2b3);font-size:12.5px;text-align:center}
      .fmaf-mark{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:rgba(var(--primary-rgb,217,48,37),.1);color:var(--primary-readable,var(--primary,#d93025));font-size:15px;flex:none}
      .fmaf-titles{min-width:0;flex:1}
      .fmaf-titles h2{margin:0;font-size:17px;font-weight:700;color:var(--af-text,#101828);letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmaf-tool{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:0;border-radius:9px;background:transparent;color:var(--af-text-2,#475467);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;flex:none}
      .fmaf-tool:hover{background:rgba(15,23,42,.06)}
      .fmaf-close{width:34px;justify-content:center;padding:0;font-size:17px;color:var(--af-text-3,#667085)}
      .fmaf-chips{display:inline-flex;gap:2px;padding:3px;border-radius:10px;background:var(--af-surface-3,#f2f4f7);min-width:0;max-width:60%;overflow-x:auto;scrollbar-width:none}
      .fmaf-chips::-webkit-scrollbar{display:none}
      .fmaf-chips:empty,.fmaf-break{display:none}
      /* One tab is not a choice: no tab strip for a lone widget that is already showing. */
      .fmaf:not(.is-phone) .fmaf-chips:has(>.fmaf-chip:only-child[aria-selected="true"]){display:none}
      @media(max-width:900px){.fmaf-break{display:block}}
      .fmaf-chip{display:inline-flex;align-items:center;gap:6px;flex:none;height:28px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:var(--af-text-3,#667085);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap}
      .fmaf-chip i{font-size:11px}
      .fmaf-chip[aria-selected="true"]{background:var(--af-surface,#fff);color:var(--af-text,#101828);box-shadow:0 1px 2px rgba(16,24,40,.12)}
      .fmaf-chip.is-new{animation:fmaf-chip-in .34s cubic-bezier(.2,.8,.25,1) both}
      @keyframes fmaf-chip-in{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:none}}
      .fmaf-body{flex:1;min-height:0;display:flex}
      .fmaf-ws{--fma-ws-gap:32px;--fma-ws-chat-min:360px}
      .fmaf-ws>.fma-ws-content{overflow:hidden}
      .fmaf-content{position:relative;height:100%;box-sizing:border-box;min-height:0}
      .fmaf-pane{position:absolute;inset:0;overflow:auto;padding:12px 40px 40px 12px;box-sizing:border-box}
      .fmaf-ws[data-side=right] .fmaf-pane{padding:12px 12px 40px 40px}
      .fmaf-pane[hidden]{display:none}
      .fmaf-pane.is-entering{animation:fmaf-pane-in .34s cubic-bezier(.2,.8,.25,1) both}
      @keyframes fmaf-pane-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
      .fmaf-state{padding:60px 20px;text-align:center;color:var(--af-text-3,#667085)}
      /* Between widgets while the agent answers (GP-357): the assistant's own typing dots, centred, after a moment so a fast reply never flickers. */
      .fmaf-loading{display:flex;align-items:center;justify-content:center}
      .fmaf-loading>.fma-msg.fma-typing{align-self:center;border-radius:12px;opacity:0;animation:fmaf-loading-in .24s ease .35s forwards}
      @keyframes fmaf-loading-in{to{opacity:1}}
      .fmaf-ws .fma-ws-agent{background:var(--af-surface,#fff);padding:6px 0 0 32px}
      .fmaf-ws[data-side=right] .fma-ws-agent{padding:6px 32px 0 0}
      .fmaf-agent-off{padding:24px;color:var(--af-text-3,#667085)}
      .fma-ws[data-content=empty] .fmaf-agent-off{text-align:center}
      .fmaf-ws .fma-ws-compose{padding:0 14px 22px 46px}
      .fmaf-ws[data-side=right] .fma-ws-compose{padding:0 46px 22px 14px}
      /* The last message's suggested replies sit just above the composer (as in the Ops configuration editor, GP-305). */
      .fmaf-ws .fma-msgs > .fma-upload:has(+ .fma-replies),.fmaf-ws .fma-msgs > .fma-replies:not(.fma-upload + .fma-replies){margin-top:auto}
      /* Room under the last message (Jack, GP-366): it shows the thread ends there. About an inch; half on a phone; none
         under a phone's pane, where the mini chat has no room to spare. */
      .fmaf-ws .fma-msgs{--fmaf-room:96px;padding-bottom:var(--fmaf-room)}
      /* Roll back to a message (GP-466, development tools audience): beside the bubble (the person's, on the right, has it on
         its left), on hover or after a tap on a phone. */
      .fmaf-ws .fma-msg[data-fmaf-rb]{position:relative}
      .fmaf-rb{position:absolute;top:0;left:100%;width:32px;height:28px;padding:0 0 0 6px;border:0;background:none;cursor:pointer;opacity:0;pointer-events:none;transition:opacity .12s ease;white-space:normal}
      .fma-msg.user>.fmaf-rb{left:auto;right:100%;padding:0 6px 0 0}
      .fmaf-rb>span{display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:50%;background:var(--af-surface,#fff);color:var(--af-text-2,#475467);font-size:11px;box-shadow:0 0 0 1px #d0d5dd,0 1px 2px rgba(16,24,40,.08)}
      .fmaf-rb:hover>span,.fmaf-rb:focus-visible>span{color:#b42318;box-shadow:0 0 0 1px #fda29b,0 1px 2px rgba(16,24,40,.08)}
      .fmaf-rb.is-busy>span>i{animation:fa-spin 1s linear infinite}
      @media(hover:hover){.fma-msg:hover>.fmaf-rb{opacity:1;pointer-events:auto}}
      .fma-msg.fmaf-rb-on>.fmaf-rb,.fmaf-rb:focus-visible,.fmaf-rb.is-busy{opacity:1;pointer-events:auto}
      .fmaf.is-phone .fmaf-ws .fma-msgs{--fmaf-room:48px}
      .fmaf.is-phone[data-view=pane] .fmaf-ws .fma-msgs{--fmaf-room:0px}
      /* The answers to tap are fixed to the message box (Jack): drawn in a slot just above it, out of the scrolling
         conversation, so the room under the thread sits above them. */
      .fmaf-replies-slot{flex:none;padding:0 14px 8px 46px}
      .fmaf-ws[data-side=right] .fmaf-replies-slot{padding:0 46px 8px 14px}
      .fmaf-replies-slot:empty{display:none}
      .fmaf-replies-slot>.fma-replies{max-width:none;margin:0}
      .fmaf.is-phone .fmaf-replies-slot,.fmaf.is-phone .fmaf-ws[data-side=right] .fmaf-replies-slot{position:relative;z-index:6;padding:6px 10px 0;background:var(--af-surface,#fff)}
      @media(prefers-reduced-motion:reduce){.fmaf-pane.is-entering,.fmaf-chip.is-new{animation:none}.fmaf-loading>.fma-msg.fma-typing{animation-duration:0s}}
      /* A phone: one side at a time, the Agent toggle switches; the widgets move to their own row under the title. */
      @media(max-width:900px){.fmaf-overlay{padding:0}.fmaf-overlay>.fmaf{border-radius:0}.fmaf-head{flex-wrap:wrap;row-gap:8px;padding:14px 14px 6px 18px}.fmaf-break{order:4;flex-basis:100%;height:0}.fmaf-chips{order:5;max-width:100%}.fmaf-pane,.fmaf-ws[data-side=right] .fmaf-pane{padding:8px 12px 32px}.fmaf-ws .fma-ws-agent,.fmaf-ws[data-side=right] .fma-ws-agent{padding:0 8px}.fmaf-ws .fma-ws-compose,.fmaf-ws[data-side=right] .fma-ws-compose{padding:8px 12px 14px}}
      @media(min-width:901px){.fmaf-agent-toggle{display:none}}
      .fmaf-back,.fmaf-toggle{display:none}
      /* A phone (GP-366): one chat. A back arrow and the title; the widgets are in the conversation; one pane grows over it. */
      .fmaf.is-phone .fmaf-head{flex-wrap:nowrap;gap:4px;padding:8px 10px 6px 6px;border-bottom:1px solid var(--af-border,#f2f4f7)}
      .fmaf.is-phone :is(.fmaf-mark,.fmaf-chips,.fmaf-break,.fmaf-agent-toggle,.fmaf-close){display:none!important}
      .fmaf.is-phone .fmaf-back{display:inline-flex;width:38px;height:38px;justify-content:center;padding:0;font-size:17px;color:var(--af-text-2,#344054);border-radius:10px}
      .fmaf.is-phone .fmaf-titles h2{font-size:16px}
      .fmaf.is-phone :is(.fmaf-action,.fmaf-edit-agent){width:36px;justify-content:center;padding:0}.fmaf.is-phone .fmaf-action-label{display:none}.fmaf.is-phone .fmaf-edit-agent{font-size:0}.fmaf.is-phone .fmaf-edit-agent i{font-size:15px}
      .fmaf.is-phone .fmaf-toggle:not([hidden]){display:inline-flex;gap:2px;padding:3px;border-radius:11px;background:var(--af-surface-3,#f2f4f7);flex:none}
      .fmaf-toggle button{display:grid;place-items:center;width:36px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--af-text-3,#667085);font-size:14px;cursor:pointer;transition:background .18s,color .18s}
      .fmaf-toggle button[aria-selected=true]{background:var(--af-surface,#fff);color:var(--primary-readable,var(--primary,#d93025));box-shadow:0 1px 2px rgba(16,24,40,.12)}
      .fmaf.is-phone .fmaf-ws .fma-ws-agent,.fmaf.is-phone .fmaf-ws[data-side=right] .fma-ws-agent{padding:0 4px}
      .fmaf.is-phone .fmaf-ws .fma-ws-compose,.fmaf.is-phone .fmaf-ws[data-side=right] .fma-ws-compose{position:relative;z-index:6;padding:6px 10px calc(8px + var(--fm-window-safe-bottom,env(safe-area-inset-bottom,0px)));background:var(--af-surface,#fff)}
      .fmaf.is-phone .fma-ws-chat{position:relative}
      /* One column on a phone (GP-671): the scrollbar on the right as everywhere else, not the left an agent on the left keeps
         beside a desktop's other side (GP-345), and the bubbles back on their usual sides. */
      .fmaf.is-phone .fmaf-ws.fma-ws .fma-msgs{direction:ltr}
      .fmaf.is-phone .fmaf-ws.fma-ws .fma-msgs>:is(.fma-msg.assistant,.fma-msg-source,.fma-actions,.fma-pending,.fma-panel-chip,.fma-wcard){align-self:flex-start}
      .fmaf.is-phone .fmaf-ws.fma-ws .fma-msgs>.fma-msg.user{align-self:flex-end}
      /* The pane (Jack): a viewer over the conversation that grows down from the header, leaving the latest exchange (the
         mini chat, --fmaf-mini) and the message box under it; back to the chat it shrinks away. */
      .fmaf.is-phone .fmaf-content{position:absolute;left:0;right:0;top:0;bottom:auto;z-index:5;height:0;overflow:hidden;background:var(--af-surface,#fff);box-shadow:0 10px 18px -14px rgba(16,24,40,.45);visibility:hidden;pointer-events:none;transition:height .42s cubic-bezier(.16,1,.3,1),visibility 0s linear .42s}
      .fmaf.is-phone[data-view=pane] .fmaf-content{height:calc(100% - var(--fmaf-compose-h,64px) - var(--fmaf-mini,120px));visibility:visible;pointer-events:auto;transition:height .42s cubic-bezier(.16,1,.3,1)}
      .fmaf.is-phone .fmaf-pane{padding:4px 0 12px}
      /* Opened to work on the pane: it has the whole height until the person writes to the agent (paneFirst). */
      .fmaf.is-panefirst[data-view=pane]:not([data-asked]) .fmaf-content{height:calc(100% - var(--fmaf-compose-h,64px))}
      .fmaf.is-panefirst[data-view=pane]:not([data-asked]) .fmaf-replies-slot{display:none}
      .fmaf.is-phone .fmaf-state{display:none}
      /* A pane widget's own buttons (the document's Edit manually) float in the pane's top right, so they show only with it
         (Jack: the viewer's controls are top left, its editor top right); one that asks first says so under them. */
      .fmaf-pane-actions{display:none}
      .fmaf.is-phone .fmaf-pane-actions:not(:empty){position:absolute;top:12px;right:12px;z-index:8;display:inline-flex;gap:6px}
      .fmaf.is-phone .fmaf-pane-actions:not(:empty){top:14px;right:10px;padding:3px;border-radius:12px;background:rgba(22,29,43,.86);box-shadow:0 8px 22px rgba(0,0,0,.25);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
      .fmaf.is-phone .fmaf-pane-actions .fmaf-action{width:36px;height:36px;border-radius:9px;background:transparent;color:#d6deec;font-size:14px}
      .fmaf.is-phone .fmaf-pane-actions .fmaf-action:hover{background:rgba(255,255,255,.12);color:#fff}
      /* Under the pane only the newest reply and its answers, tight: no "What changed" (Jack). */
      .fmaf.is-phone[data-view=pane] .fma-msg-changes{display:none}
      .fmaf.is-phone[data-view=pane] .fmaf-replies-slot>.fma-replies{gap:6px}
      .fmaf.is-phone[data-view=pane] .fmaf-replies-slot .fma-action{padding:6px 11px;font-size:13px;min-height:0}
      .fmaf-confirm{position:absolute;top:64px;right:12px;z-index:9;width:min(300px,calc(100% - 20px));padding:14px;border-radius:14px;background:var(--af-surface,#fff);box-shadow:0 16px 40px rgba(16,24,40,.22),0 0 0 1px rgba(16,24,40,.06);animation:fmaf-pane-in .22s cubic-bezier(.2,.8,.25,1) both}
      .fmaf-confirm p{margin:0 0 12px;font-size:14px;line-height:1.4;color:var(--af-text,#101828)}
      .fmaf-confirm div{display:flex;justify-content:flex-end;gap:8px}
      .fmaf-confirm button{height:36px;padding:0 14px;border:0;border-radius:9px;font:inherit;font-size:13.5px;font-weight:650;cursor:pointer;background:var(--af-surface-3,#f2f4f7);color:var(--af-text-2,#344054)}
      .fmaf-confirm button[data-fmaf-confirm-go]{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fmaf-head{position:relative}
      /* A widget's own buttons (ctx.paneAction) in the header while it is shown, before the widget tabs (GP-383). */
      .fmaf-widget-actions{display:inline-flex;gap:6px;flex:none}.fmaf-widget-actions:empty,.fmaf.is-phone .fmaf-widget-actions{display:none}
      /* An expanded widget (GP-383, Jack): its side runs to the frame's top, right and bottom, under the header, whose
         buttons float over it as the viewer's own tools do (dark pills, 36px). Measured: --fmaf-head-h. */
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head{z-index:7;pointer-events:none}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head>:not(.fmaf-titles,.fmaf-break){pointer-events:auto}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-ws:not([data-side=right])>.fma-ws-content{margin-top:calc(-1 * var(--fmaf-head-h,62px))}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-pane{padding:0}
      /* The header's buttons float over the pane's top: a pane's own status (the document's "Working on your document…",
         doc-agent-live) goes under them, not behind them (GP-612). */
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-ws:not([data-side=right]) .fmaf-pane{--fm-dal-top:calc(var(--fmaf-head-h,62px) + 6px)}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-ws[data-side=right] .fmaf-pane{padding-top:12px}
      /* A page in a frame (the payments setup, Forward's application) has a top bar of its own: it starts under the
         header's floating buttons, not behind them (GP-614). */
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-ws:not([data-side=right]) .fmaf-pane>.fmafw-pay>.fmafw-pay-frame{top:var(--fmaf-head-h,62px)}
      /* Widgets that pad themselves inside a padded pane (GP-614): the pane's room only, so they start at its top and
         keep their width (the proposal's measurements, line items, styles and present; a setup step's page). */
      .fmaf:not(.is-phone) .fmaf-pane>.fmdx-pb-pane:not(.flush){padding:8px 0 24px}
      .fmaf:not(.is-phone) .fmaf-pane>.fmafw:not(.is-wide,.fmafw-pay){padding:8px 0 20px}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head :is(.fmaf-chips,.fmaf-tool:not(.fmaf-back)){height:36px;box-sizing:border-box;border-radius:12px;background:rgba(22,29,43,.86);color:#d6deec;box-shadow:0 8px 22px rgba(0,0,0,.25);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head .fmaf-tool:hover{background:rgba(22,29,43,.96);color:#fff}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head .fmaf-close{width:36px}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-head .fmaf-edit-agent{color:#c4b5fd}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-chip{height:30px;color:#d6deec}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-chip:hover{color:#fff;background:rgba(255,255,255,.12)}
      .fmaf:not(.is-phone)[data-layout=expanded] .fmaf-chip[aria-selected="true"]{background:rgba(255,255,255,.16);color:#fff;box-shadow:none}
      /* A widget drawn in the conversation: the newest card of it is the widget itself, the width of the chat. */
      .fmaf:is(.is-phone,.is-inchat) .fma-wcard:has(>.fmaf-slot.is-live){width:100%;padding:0;border:0;background:transparent;box-shadow:none;cursor:auto;align-self:stretch}
      .fmaf-slot.is-live>.fmaf-slot-card{display:none}
      .fmaf-live{display:block;min-width:0;padding:12px;border:1px solid var(--af-border,#e4e7ec);border-radius:16px;background:var(--af-surface,#fff);box-sizing:border-box;animation:fmaf-pane-in .34s cubic-bezier(.2,.8,.25,1) both}
      /* Shown once (GP-397): a widget moved to a newer card does not come in again. */
      .fmaf-live.is-shown{animation:none}
      .fmaf:is(.is-phone,.is-inchat) .fmaf-live>.fmaf-state{display:block;padding:18px 8px}
      .fmaf-tail{display:flex;flex-direction:column;gap:10px}.fmaf-tail:empty{display:none}
      @media(prefers-reduced-motion:reduce){.fmaf.is-phone .fmaf-content,.fmaf-confirm,.fmaf-live{transition:none;animation:none}}
      /* The opener's way back (GP-599) and its own controls around the widget tabs. */
      .fmaf-leave{height:34px;padding:0 12px;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054)}
      .fmaf-leave:hover{background:var(--fm-surface-2,#f8fafc)}
      .fmaf.is-phone .fmaf-leave{display:none}
      .fmaf-bar,.fmaf-bar-end{display:flex;align-items:center;gap:10px;min-width:0}.fmaf-bar{flex:1 1 auto}.fmaf-bar-end{flex:none}
      .fmaf-bar:empty,.fmaf-bar-end:empty,.fmaf-bar-break{display:none}
      .fmaf.is-phone.has-bar .fmaf-head{flex-wrap:wrap;row-gap:6px}
      /* Only with a bar (GP-671): the header's one row otherwise, where a full-width break squeezed the title to nothing. */
      .fmaf.is-phone.has-bar .fmaf-bar-break{display:block;order:4;flex-basis:100%;height:0}
      .fmaf.is-phone .fmaf-bar{order:5;flex:1 1 0;padding-left:6px}.fmaf.is-phone .fmaf-bar-end{order:6}
      /* The opener's tabs on a phone (GP-599): a row of their own; a tap draws the widget in the conversation. */
      .fmaf.is-phone.has-tabs .fmaf-head{flex-wrap:wrap;row-gap:6px}
      .fmaf.is-phone.has-tabs .fmaf-head .fmaf-chips{display:inline-flex!important;order:7;flex:1 1 100%;max-width:100%;margin:0 0 0 6px}
      /* The card (GP-599): the agent on the page's background, the back button and the flow's pill over it, the widgets in
         a card beside it with the tabs and the opener's bar at its top. */
      .fmaf.is-card{background:transparent;color:var(--fm-text,#1d2939)}
      .fmaf.is-card>.fmaf-head{display:none}
      .fmaf.is-card .fmaf-ws{--fma-ws-gap:18px}
      .fmaf.is-card .fma-ws-chat{padding-top:11px}
      .fmaf.is-card .fmaf-ws .fma-ws-agent{background:transparent;padding:0 0 0 6px}
      .fmaf.is-card .fmaf-ws .fma-ws-compose{padding:0 0 6px 6px}
      .fmaf.is-card .fmaf-replies-slot{padding:0 0 8px 6px}
      .fmaf.is-card .fma-msg.assistant{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 0 0 1px var(--fm-border,rgba(16,24,40,.07)),0 1px 2px rgba(16,24,40,.04)}
      .fmaf-lead{display:flex;align-items:center;gap:8px;min-width:0;padding:0 0 12px 6px;flex:none}
      .fmaf-lead .fmaf-titles{flex:0 1 auto;display:inline-flex;align-items:center;gap:8px;height:34px;padding:0 14px 0 4px;border-radius:999px;background:var(--fm-surface,#fff);box-shadow:0 0 0 1px var(--fm-border,#e4e7ec),0 1px 2px rgba(16,24,40,.05)}
      .fmaf-lead .fmaf-mark{width:26px;height:26px;border-radius:999px;font-size:12px}
      .fmaf-lead .fmaf-titles h2{font-size:13.5px;font-weight:650;color:var(--fm-text,#101828)}
      .fmaf.is-card .fma-ws-content{display:flex;flex-direction:column;overflow:hidden;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:16px;box-shadow:0 10px 28px rgba(15,23,42,.06)}
      .fmaf.is-card .fmaf-content{flex:1;height:auto}
      .fmaf.is-card .fmaf-pane,.fmaf.is-card .fmaf-ws[data-side=right] .fmaf-pane{padding:14px}
      .fmaf-cardhead{display:flex;align-items:center;gap:10px;padding:10px 12px 10px 16px;border-bottom:1px solid var(--fm-border,#eef0f3);flex:none;min-width:0}
      .fmaf-cardhead .fmaf-chips{max-width:none;flex:0 1 auto;background:var(--fm-surface-3,#f2f4f7)}
      .fmaf-cardhead .fmaf-chip{color:var(--fm-text-3,#667085)}
      .fmaf-cardhead .fmaf-chip[aria-selected="true"]{background:var(--fm-surface,#fff);color:var(--fm-text,#101828)}
      .fmaf-cardhead .fmaf-chips:first-child,.fmaf-cardhead .fmaf-bar:empty+.fmaf-chips{margin-left:auto}
      @media(max-width:1500px){.fmaf-cardhead .fmaf-chip{padding:0 10px}.fmaf-cardhead .fmaf-chip i{display:none}}
      /* The open layout (the canvas option): no card around the widgets and room around the whole workspace. */
      .fmaf.is-card.is-canvas{box-sizing:border-box;padding:var(--fmaf-canvas-margin,14px 20px 18px 14px)}
      .fmaf.is-card.is-canvas .fma-ws-content{overflow:visible;background:none;border:0;border-radius:0;box-shadow:none}
      .fmaf.is-card.is-canvas .fma-ws-chat{padding-top:0}
      .fmaf.is-card.is-canvas .fmaf-cardhead{padding:0 0 12px;border-bottom:0;min-height:36px}
      .fmaf.is-card.is-canvas .fmaf-content{overflow:visible}
      .fmaf.is-card.is-canvas .fmaf-pane,.fmaf.is-card.is-canvas .fmaf-ws[data-side=right] .fmaf-pane{padding:0;overflow:visible}
      /* Its header is a row of its own over both sides: the way back, then the opener's name, state and buttons. The
         widgets' side spans the whole workspace and only what is under the row makes room for the agent
         (--fmaf-chat-room), so closing, opening or resizing the agent moves nothing in the row. With ownHead the widget
         draws the row and says its height (setHeadHeight). */
      .fmaf.is-canvas .fmaf-ws{--fma-ws-gap:20px;--fmaf-chat-room:calc(var(--fma-ws-chat-col) + var(--fma-ws-gap))}
      .fmaf.is-canvas .fmaf-ws[data-chat=hidden]{--fmaf-chat-room:0px}
      .fmaf.is-canvas .fmaf-body{position:relative}
      .fmaf.is-canvas .fmaf-lead{position:absolute;z-index:40;top:0;left:0;height:44px;box-sizing:border-box;padding:0 0 0 6px}
      .fmaf.is-canvas .fmaf-lead .fmaf-titles{display:none}
      .fmaf.is-card.is-canvas .fma-ws-content{grid-area:1/1/2/-1}
      .fmaf.is-canvas .fmaf-ws>:is(.fma-ws-chat,.fma-split){position:relative;z-index:1;margin-top:var(--fmaf-head-height,56px)}
      .fmaf.is-card.is-canvas .fmaf-cardhead{box-sizing:border-box;min-height:56px;padding-left:var(--fmaf-lead-room,0px)}
      .fmaf.is-canvas.is-bare .fmaf-cardhead{display:none}
      .fmaf.is-canvas:not(.is-bare) .fmaf-content{margin-left:var(--fmaf-chat-room);transition:margin-left .28s cubic-bezier(.2,.8,.25,1)}
      .fmaf.is-canvas:not(.is-bare) .fmaf-ws[data-side=right] .fmaf-content{margin:0 var(--fmaf-chat-room) 0 0}
      .fmaf.is-canvas .fma-ws-resizing .fmaf-content{transition:none}
      @media(prefers-reduced-motion:reduce){.fmaf.is-canvas:not(.is-bare) .fmaf-content{transition:none}}
    `;
    document.head.appendChild(style);
  }

  function open(container, options = {}){
    if (container && !(container instanceof Element)) { options = container; container = null; }
    const orgId = text(typeof options.orgId === 'function' ? options.orgId() : options.orgId) || text(root.__APP?.userOrgId || root.__APP?.orgId || root.Portal?.state?.orgId);
    let flowId = text(options.flowId);
    if (!orgId) throw new Error('An organization is required.');
    if (!flowId) throw new Error('A flow is required.');
    // `contact_id` (GP-342): a flow that ensures a project, opened from a contact, asks about that contact's projects.
    // `form_id` (GP-584): the form builder's conversation is about one website form; `theme_id` and `template_id`, the theme and template workspaces' about one document theme or template; `call_script_id` (GP-706), the call script workspace's about one call script; `workflow_id` (GP-709), the workflow workspace's about one document workflow; `page_id`, the page workspace's about one website or portal page.
    const subjectOf = (value) => Object.fromEntries(['document_id', 'project_id', 'contact_id', 'form_id', 'theme_id', 'template_id', 'call_script_id', 'workflow_id', 'page_id', 'item_id', 'piece_id', 'presentation_id', 'automation_key', 'blast_key', 'connection_key', 'message_key'].map((key) => [key, text(value?.[key])]).filter(([, entry]) => entry));
    let subject = subjectOf(options.subject);
    const baseWidgets = options.widgets && typeof options.widgets === 'object' ? options.widgets : {};
    let hostWidgets = baseWidgets;
    // The opener's own quiet buttons in the header, before the widgets (documents: "Step by step", "Edit manually").
    const actions = (Array.isArray(options.actions) ? options.actions : []).filter((action) => text(action?.label) && typeof action.run === 'function').slice(0, 4);
    // The opener's way back, its own controls around the widget tabs and the tabs it always offers (GP-599).
    const backTo = options.back && typeof options.back.run === 'function' && text(options.back.label) ? options.back : null;
    const barBefore = options.bar?.before instanceof Element ? options.bar.before : null;
    const barAfter = options.bar?.after instanceof Element ? options.bar.after : null;
    const tabs = () => { let ids = options.tabs; try { if (typeof ids === 'function') ids = ids(); } catch (_) { ids = []; } return (Array.isArray(ids) ? ids : []).map(text).filter(Boolean); };
    // One workspace per container: opening again in the same place replaces it.
    if (container?.__fmAgenticFlow) container.__fmAgenticFlow.close({ quiet:true });
    injectStyles();
    const modal = !container;
    // A phone (GP-366): decided when it opens (the opener may say), one chat with at most one pane over it.
    const phone = typeof options.phone === 'boolean' ? options.phone : isPhone();
    // `inChat` (GP-379): a desktop draws the widgets in the conversation too, as a phone does; only a pane widget (`phone:
    // 'pane'`, the Ops configuration's whole lists) opens on the other side.
    const inChat = phone || options.inChat === true;
    const paneFirst = phone && options.paneFirst === true;
    // Fast open (the automation editor, one after another): no intro, and what the flow opens with drawn at once.
    const fast = options.fast === true;
    const frame = document.createElement('section');
    // `header: false` (GP-577, the agentic document viewer): the opener's own screen is the header (the document's top bar
    // beside the conversation), so the workspace draws none; the opener turns the conversation off and on (setChatHidden).
    const headless = options.header === false && !phone;
    // The card (GP-599): a desktop in its opener's container, the widgets in a card beside the agent.
    const card = options.card === true && !phone && !modal && !headless;
    const canvas = card && options.canvas === true;
    frame.className = `fmaf${modal ? '' : ' is-host'}${phone ? ' is-phone' : inChat ? ' is-inchat' : ''}${headless ? ' is-headless' : ''}${card ? ' is-card' : ''}${canvas ? ' is-canvas' : ''}${canvas && options.ownHead ? ' is-bare' : ''}${barBefore || barAfter ? ' has-bar' : ''}${options.tabs && !(paneFirst && options.tabs.length < 2) ? ' has-tabs' : ''}${paneFirst ? ' is-panefirst' : ''}${options.canvas === true || paneFirst || options.themed === true ? ' is-themed' : ''}`;
    if (phone) frame.dataset.view = 'chat';
    frame.dataset.flow = flowId;
    if (modal) { frame.setAttribute('role', 'dialog'); frame.setAttribute('aria-modal', 'true'); }
    frame.setAttribute('aria-labelledby', `fmafTitle-${flowId}`);
    frame.innerHTML = `
      <header class="fmaf-head">
        ${phone ? `<button type="button" class="fmaf-tool fmaf-back" data-fmaf-back aria-label="${esc(t('agentic_back', 'Back'))}"><i class="fas fa-arrow-left" aria-hidden="true"></i></button>` : ''}
        ${backTo ? `<button type="button" class="fmaf-tool fmaf-leave" data-fmaf-leave><i class="fas fa-arrow-left" aria-hidden="true"></i>${esc(text(backTo.label))}</button>` : ''}
        <span class="fmaf-mark" aria-hidden="true"><i class="fas fa-wand-magic-sparkles" data-fmaf-icon></i></span>
        <div class="fmaf-titles"><h2 id="fmafTitle-${esc(flowId)}" data-fmaf-title>${esc(text(options.title))}</h2></div>
        <span class="fmaf-break" aria-hidden="true"></span>
        <span class="fmaf-bar-break" aria-hidden="true"></span>
        <div class="fmaf-bar" data-fmaf-bar></div>
        ${actions.map((action, index) => `<button type="button" class="fmaf-tool fmaf-action" data-fmaf-action="${index}"${action.title ? ` data-fm-tooltip="${esc(action.title)}"` : ''}${phone ? ` aria-label="${esc(text(action.label))}"` : ''}>${ICON.test(text(action.icon)) ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}<span class="fmaf-action-label">${esc(text(action.label))}</span></button>`).join('')}
        <div class="fmaf-widget-actions" data-fmaf-widget-actions></div>
        <div class="fmaf-chips" role="tablist" aria-label="${esc(t('agentic_widgets', 'Widgets'))}" data-fmaf-chips></div>
        <div class="fmaf-bar-end" data-fmaf-bar-end></div>
        <div class="fmaf-toggle" role="tablist" data-fmaf-toggle hidden><button type="button" role="tab" data-fmaf-view="chat" aria-selected="true" aria-label="${esc(t('agentic_view_chat', 'Chat'))}" data-fm-tooltip="${esc(t('agentic_view_chat', 'Chat'))}"><i class="fas fa-comment" aria-hidden="true"></i></button><button type="button" role="tab" data-fmaf-view="pane" aria-selected="false" aria-label="${esc(t('agentic_view_pane', 'Preview'))}"><i class="fas fa-file-lines" aria-hidden="true" data-fmaf-pane-icon></i></button></div>
        <button type="button" class="fmaf-tool fmaf-edit-agent" data-fmaf-edit-agent hidden><i class="fas fa-robot" aria-hidden="true"></i>${esc(t('agentic_edit_agent', 'Edit agent'))}</button>
        <button type="button" class="fmaf-tool fmaf-agent-toggle" data-fmaf-agent-toggle><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i>${esc(t('agentic_agent', 'Agent'))}</button>
        ${backTo ? '' : `<button type="button" class="fmaf-tool fmaf-close" data-fmaf-close aria-label="${esc(t('agentic_close', 'Close'))}" data-fm-tooltip="${esc(t('agentic_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}
      </header>
      <div class="fmaf-body"><main class="fmaf-content" data-fmaf-content><div class="fmaf-state" data-fmaf-state>${esc(t('agentic_loading', 'Opening…'))}</div></main></div>`;
    let overlay = null, overlayModal = null;
    if (modal) {
      overlay = document.createElement('div');
      overlay.className = `fmaf-overlay${options.compact === true && !phone ? ' is-compact' : ''}`;
      overlay.append(frame);
      document.body.appendChild(overlay);
      // On the page's modal stack (GP-580): above whatever is open, and whatever it opens (a top-up) goes above it.
      // Escape is its own (not in the conversation, below).
      overlayModal = root.Portal?.modals?.register?.(overlay, { id: `agentic-flow-${flowId}`, closeOnEscape: false, onClose: () => close() }) || null;
      // GP-446: the page says an agentic flow is open over it.
      document.body.classList.add('fmaf-overlay-open');
      requestAnimationFrame(() => overlay.classList.add('is-open'));
    } else container.append(frame);
    if (barBefore) frame.querySelector('[data-fmaf-bar]').append(barBefore);
    if (barAfter) frame.querySelector('[data-fmaf-bar-end]').append(barAfter);
    const outer = overlay || frame;
    const content = frame.querySelector('[data-fmaf-content]');
    const style = options.style && typeof options.style === 'object' ? options.style : {};
    const workspace = typeof root.PlatformAssistant?.workspace === 'function'
      ? root.PlatformAssistant.workspace(frame.querySelector('.fmaf-body'), { side:style.chat_side === 'right' ? 'right' : 'left', content, chatWidth:Number(style.chat_width) || 32, widthKey:`agentic-flow:${flowId}`, className:'fmaf-ws', label:t('agentic_agent', 'Agent') })
      : null;
    // A phone starts on the conversation: the agent leads. Until a widget shows, the conversation sits centred (GP-349),
    // except in the card, whose tabs are there from the start, and one opened to work on its pane (paneFirst with `open`).
    workspace?.showChat(true);
    if (!card && !(options.paneFirst === true && text(options.open))) workspace?.setContentEmpty?.(true);
    // The card (GP-599): the back button and the title over the agent, the rest of the header at the top of the card.
    let leadWatch = null;
    const lead = card && workspace ? document.createElement('div') : null;
    const cardHead = lead ? document.createElement('div') : null;
    if (lead) {
      const header = frame.querySelector('.fmaf-head');
      lead.className = 'fmaf-lead';
      lead.append(...header.querySelectorAll(':scope>:is(.fmaf-leave,.fmaf-mark,.fmaf-titles,.fmaf-edit-agent)'));
      lead.querySelector('.fmaf-titles').prepend(lead.querySelector('.fmaf-mark'));
      cardHead.className = 'fmaf-cardhead';
      cardHead.append(...header.children);
      workspace.chat.parentElement.prepend(lead);
      workspace.content.prepend(cardHead);
      if (canvas) {
        // The way back starts the header row and stays there; the row leaves it room (--fmaf-lead-room). The top bar's
        // assistant button is what opens and closes the agent.
        workspace.element.after(lead);
        leadWatch = new ResizeObserver(() => {
          workspace.element.style.setProperty('--fmaf-lead-room', `${lead.offsetWidth + 8}px`);
          if (cardHead.offsetHeight) api.setHeadHeight(cardHead.offsetHeight);
        });
        leadWatch.observe(lead); leadWatch.observe(cardHead);
      }
    }
    // A phone (GP-366): the pane lies over the conversation, the message box under it (its height kept in --fmaf-compose-h).
    let composeWatch = null;
    // The answers to tap, fixed above the message box (filled after each redraw of the messages, placeReplies).
    const replySlot = document.createElement('div');
    replySlot.className = 'fmaf-replies-slot';
    workspace?.compose?.before(replySlot);
    if (phone && workspace) {
      workspace.chat.parentElement.append(content);
      // The pane widget's own buttons, floating in it (paneAction).
      content.insertAdjacentHTML('beforeend', '<div class="fmaf-pane-actions" data-fmaf-pane-actions></div>');
      // The pane stops above the answers and the message box.
      composeWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => frame.style.setProperty('--fmaf-compose-h', `${Math.round(workspace.compose.getBoundingClientRect().height + replySlot.getBoundingClientRect().height)}px`)) : null;
      composeWatch?.observe(workspace.compose); composeWatch?.observe(replySlot);
    }
    // A desktop: the header's height, which an expanded widget runs up under (GP-383).
    const head = frame.querySelector('.fmaf-head');
    const headWatch = !phone && typeof ResizeObserver === 'function' ? new ResizeObserver(() => frame.style.setProperty('--fmaf-head-h', `${Math.round(head.getBoundingClientRect().height)}px`)) : null;
    headWatch?.observe(head);
    if (phone) phoneOpened(true);

    // `opened`: the widgets in the header, in the order they were opened; `panes`: those drawn (a widget is drawn the first
    // time it is shown and kept, so switching back does not draw it again).
    // `turn`: a reply on its way (the assistant's onTurn 'sent', until the reply's renders are applied), numbered.
    // `paneId` (a phone, GP-366): the widget in the full-screen pane.
    const state = { flow:null, thread:null, answer:null, opened:[], current:'', panes:new Map(), assistant:null, closed:false, fresh:new Set(), failed:false, chained:0, handing:false, turn:0, sayContext:null, queued:null, paneId:'' };
    let turns = 0;
    // Built-in widgets the flow does not declare: `__choices`, a question's options on the right (GP-317).
    const extraRefs = new Map();
    const refOf = (id) => (state.flow?.agent?.widgets || []).find((widget) => widget.id === id) || extraRefs.get(id) || null;
    /** The host's widget that draws a ref: by its id, else the one its `widget` names (GP-374); never a platform widget. */
    const hostOf = (ref) => !ref || text(ref.source) === 'platform' ? null : hostWidgets[text(ref.id)] || (text(ref.widget) ? hostWidgets[text(ref.widget)] : null) || null;
    const labelOf = (ref) => { const own = hostOf(ref)?.label; let named = ''; try { named = text(typeof own === 'function' ? own(ref) : own); } catch (_) {} return named || text(ref?.label) || text(ref?.id); };
    /**
     * A widget's setting (`phone` or `layout`, GP-366/GP-383) from its ref, the host's widget or the source, the first
     * that says one; each says it directly or through `size` (GP-394): `large` is `expanded` and `pane`, `normal` is
     * `padded` and `inline`. A direct setting beats `size` at the same place.
     */
    const SIZES = { large:{ phone:'pane', layout:'expanded' }, normal:{ phone:'inline', layout:'padded' } };
    const settingOf = (ref, key, allowed, fallback) => {
      const named = (value) => (allowed.includes(value) ? value : '');
      const own = (holder, ...args) => { const value = holder?.[key], size = holder?.size; return named(text(typeof value === 'function' ? value(...args) : value)) || named(SIZES[text(typeof size === 'function' ? size(...args) : size)]?.[key]); };
      let source = '';
      try { source = own(SOURCES.get(text(ref?.source)), ref); } catch (_) {}
      return own(ref) || own(hostOf(ref)) || source || fallback;
    };
    /** Where a widget goes on a phone (GP-366): `pane` (the one full-screen pane) or `inline` (in the conversation, the default). */
    const placementOf = (ref) => settingOf(ref, 'phone', ['pane', 'inline'], 'inline');
    /** How a widget sits on its side (GP-383): `expanded` (to the frame's edges, the header over it) or `padded` (the default). */
    const layoutOf = (ref) => settingOf(ref, 'layout', ['expanded', 'padded'], 'padded');

    const drawChips = () => {
      const chips = frame.querySelector('[data-fmaf-chips]');
      // A widget drawn in the conversation (GP-379) is not a tab of the other side.
      // The opener's tabs first, in its order (GP-599), then the widgets opened.
      const offered = tabs().filter((id) => refOf(id) && !inlineOnly(refOf(id)));
      chips.innerHTML = [...offered, ...state.opened.filter((id) => !offered.includes(id) && !(inChat && placementOf(refOf(id)) === 'inline'))].map((id) => { const ref = refOf(id); return `<button type="button" class="fmaf-chip${state.fresh.has(id) && !reduced() ? ' is-new' : ''}" role="tab" aria-selected="${state.current === id}" data-fmaf-widget="${esc(id)}">${ICON.test(text(ref?.icon)) ? `<i class="fas ${esc(ref.icon)}" aria-hidden="true"></i>` : ''}${esc(labelOf(ref))}</button>`; }).join('');
      state.fresh.clear();
      chips.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block:'nearest', inline:'nearest' });
      drawWidgetActions();
    };
    /** A desktop: the shown widget's own buttons in the header, and its layout on the frame (GP-383). */
    function drawWidgetActions(){
      if (phone) return;
      const ref = state.current && state.panes.has(state.current) ? refOf(state.current) : null;
      const actions = ref ? paneActions.get(ref.id) || [] : [];
      const holder = frame.querySelector('[data-fmaf-widget-actions]');
      if (holder) holder.innerHTML = actions.map((action, index) => `<button type="button" class="fmaf-tool fmaf-action" data-fmaf-pane-action="${index}"${action.title ? ` data-fm-tooltip="${esc(action.title)}"` : ''}>${ICON.test(text(action.icon)) ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}<span class="fmaf-action-label">${esc(action.label)}</span></button>`).join('');
      frame.dataset.layout = ref ? layoutOf(ref) : 'padded';
    }
    const placeholder = (message) => {
      let element = content.querySelector('[data-fmaf-state]');
      if (!message) { element?.remove(); return; }
      if (!element) { element = document.createElement('div'); element.className = 'fmaf-state'; element.dataset.fmafState = ''; content.prepend(element); }
      element.textContent = message;
    };
    // Nothing to show: the conversation sits centred instead of a note on an empty side (GP-349); a phone still shows the note.
    const waiting = (message) => { loading(false); placeholder(message); workspace?.setContentEmpty?.(true); if (phone) setView('chat'); };
    // A widget finished while the agent answers (GP-357): the side keeps its place and shows the assistant's typing dots
    // (its markup and CSS) until the reply opens the next widget, rather than the conversation recentring in between.
    const typingLabel = () => root.PlatformLanguage?.htmlText?.('platform-assistant', 'assistant_typing', 'Typing') ?? 'Typing';
    function loading(on){
      let pane = content.querySelector('[data-fmaf-loading]');
      // A phone waits in the conversation, with the assistant's own dots.
      if (!on || phone) { pane?.remove(); return; }
      if (!pane) {
        pane = document.createElement('div');
        pane.className = 'fmaf-pane fmaf-loading'; pane.dataset.fmafLoading = '';
        pane.innerHTML = `<div class="fma-msg assistant fma-typing" role="status" aria-label="${typingLabel()}"><span></span><span></span><span></span></div>`;
        content.append(pane);
      }
      for (const entry of state.panes.values()) entry.pane.hidden = true;
      placeholder('');
      workspace?.setContentEmpty?.(false);
    }
    // Nothing (more) to show: the widget opened before, else the waiting note.
    const fallBack = () => { if (phone) return; const previous = state.opened.at(-1); if (previous) show(previous); else { waiting(t('agentic_waiting', 'What the agent works on shows here.')); drawChips(); } };
    // The reply is in and its renders applied: one that opened nothing falls back to what was there.
    const settle = () => {
      state.turn = 0;
      if (!state.closed && !state.current && content.querySelector('[data-fmaf-loading]')) fallBack();
      // Said while the last reply was on its way: said now.
      const queued = state.queued; state.queued = null;
      if (queued && !state.closed) setTimeout(() => say(...queued), 0);
    };
    const unavailable = (pane, message) => { pane.innerHTML = `<div class="fmaf-state">${esc(message || t('agentic_widget_unavailable', 'This widget is not available here.'))}</div>`; };

    // ---- A phone (GP-366): the chat or the pane, the header's toggle, the mini chat under the pane, and the widgets
    // drawn in the conversation.
    function setView(view){
      if (!phone) return;
      const next = view === 'pane' && state.paneId && state.panes.has(state.paneId) ? 'pane' : 'chat';
      frame.dataset.view = next;
      frame.querySelectorAll('[data-fmaf-view]').forEach((button) => button.setAttribute('aria-selected', String(button.dataset.fmafView === next)));
      frame.querySelector('.fmaf-confirm')?.remove();
      mini();
    }
    // A pane widget's own buttons (ctx.paneAction), shown left of the toggle while it is the pane.
    const paneActions = new Map();
    function syncToggle(){
      if (!phone) return;
      const toggle = frame.querySelector('[data-fmaf-toggle]');
      const ref = state.paneId && state.panes.has(state.paneId) ? refOf(state.paneId) : null;
      toggle.hidden = !ref;
      const actions = ref ? paneActions.get(ref.id) || [] : [];
      const holder = frame.querySelector('[data-fmaf-pane-actions]');
      if (holder) holder.innerHTML = actions.map((action, index) => `<button type="button" class="fmaf-tool fmaf-action" data-fmaf-pane-action="${index}" aria-label="${esc(action.label)}" data-fm-tooltip="${esc(action.label)}">${ICON.test(text(action.icon)) ? `<i class="fas ${esc(action.icon)}" aria-hidden="true"></i>` : ''}<span class="fmaf-action-label">${esc(action.label)}</span></button>`).join('');
      if (!ref) { setView('chat'); return; }
      frame.querySelector('[data-fmaf-pane-icon]').className = `fas ${ICON.test(text(ref.icon)) ? text(ref.icon) : 'fa-file-lines'}`;
      const button = frame.querySelector('[data-fmaf-view="pane"]');
      button.setAttribute('aria-label', labelOf(ref)); button.dataset.fmTooltip = labelOf(ref);
    }
    /** A pane action tapped: one that asks first (`confirm`) opens a small question under the header. */
    function paneAction(index){
      const action = (paneActions.get(phone ? state.paneId : state.current) || [])[Number(index)];
      if (!action) return;
      const run = () => { frame.querySelector('.fmaf-confirm')?.remove(); try { action.run(); } catch (error) { console.warn('[agentic-flow] pane action failed', error); } };
      if (!text(action.confirm)) { run(); return; }
      frame.querySelector('.fmaf-confirm')?.remove();
      const ask = document.createElement('div');
      ask.className = 'fmaf-confirm'; ask.setAttribute('role', 'dialog');
      ask.innerHTML = `<p>${esc(action.confirm)}</p><div><button type="button" data-fmaf-confirm-cancel>${esc(t('agentic_cancel', 'Cancel'))}</button><button type="button" data-fmaf-confirm-go>${esc(text(action.go) || t('agentic_open', 'Open'))}</button></div>`;
      ask.addEventListener('click', (event) => { if (event.target.closest('[data-fmaf-confirm-go]')) run(); else if (event.target.closest('[data-fmaf-confirm-cancel]')) ask.remove(); });
      content.append(ask);
    }
    /**
     * The mini chat (Jack): with the pane showing, the newest reply (or the typing dots) and its answers to tap stay in
     * view between the pane and the message box, sized to fit them and at most a third of the room, the reply from its
     * first line, so a conversation goes on one turn at a time while the document stays in view.
     */
    function mini(){
      if (!phone || !workspace) return;
      const msgs = msgsOf(), area = workspace.chat.parentElement;
      if (!msgs || !area) return;
      const from = [...msgs.querySelectorAll(':scope > .fma-msg')].at(-1);
      const offset = (node) => node.getBoundingClientRect().top - msgs.getBoundingClientRect().top + msgs.scrollTop;
      const need = from ? msgs.scrollHeight - offset(from) + 8 : 96;
      const room = area.getBoundingClientRect().height - workspace.compose.getBoundingClientRect().height;
      const height = Math.round(Math.max(72, Math.min(room / 3, need)));
      frame.style.setProperty('--fmaf-mini', `${height}px`);
      // Scrolled so the strip starts at the reply's first line (to the bottom when it all fits).
      if (frame.dataset.view === 'pane') msgs.scrollTop = from ? Math.min(msgs.scrollHeight, offset(from) - (msgs.clientHeight - height) - 4) : msgs.scrollHeight;
    }
    const msgsOf = () => host.querySelector('[data-fma="msgs"]');
    /** The last message's answers to tap move from the conversation to the slot over the message box (Jack, GP-366). */
    function placeReplies(msgs){
      const replies = msgs?.querySelector(':scope > .fma-replies');
      // What the widget suggests for what is open in it now (suggest) stands in for the last message's, until a reply brings its own.
      const said = replies?.innerHTML || '';
      if (said && said !== lastReplies) hostReplies = null;
      if (said) lastReplies = said;
      if (hostReplies) { replies?.remove(); drawSuggested(msgs); return; }
      // The same answers as shown stay as they are (GP-397: a redraw does not flash them).
      const shown = replySlot.firstElementChild;
      if (replies && shown && shown.innerHTML === replies.innerHTML) { replies.remove(); return; }
      if (replies) replySlot.replaceChildren(replies); else replySlot.replaceChildren();
    }
    let hostReplies = null, lastReplies = '';
    function drawSuggested(msgs = msgsOf()){
      const busy = !!msgs?.querySelector(':scope > .fma-typing'), html = busy ? '' : (hostReplies || []).map((reply) => `<button type="button" class="fma-action" data-fma-reply="${esc(reply)}">${esc(reply)}</button>`).join('');
      if (!html) { replySlot.replaceChildren(); return; }
      if (replySlot.firstElementChild?.innerHTML === html) return;
      replySlot.innerHTML = '<div class="fma-replies is-suggested"></div>';
      replySlot.firstElementChild.innerHTML = html;
    }
    /**
     * Answers that fit what is open in the host's widget (a plan, a person), over the message box in place of the last
     * message's, until a reply brings its own. The same list again changes nothing; none puts the message's back.
     */
    function suggest(replies){
      const next = (Array.isArray(replies) ? replies : []).map(text).filter(Boolean).slice(0, 4);
      if (JSON.stringify(next) === JSON.stringify(hostReplies || [])) return;
      hostReplies = next.length ? next : null;
      if (hostReplies) drawSuggested();
      else if (lastReplies) { replySlot.innerHTML = '<div class="fma-replies"></div>'; replySlot.firstElementChild.innerHTML = lastReplies; }
      else replySlot.replaceChildren();
    }
    replySlot.addEventListener('click', (event) => {
      const reply = event.target.closest('[data-fma-reply]');
      if (!reply) return;
      replySlot.replaceChildren();
      say(reply.dataset.fmaReply);
    });
    let tail = null, lastFocus = null;
    /**
     * The widgets drawn in the conversation, each in the newest message card of it (older cards stay compact), or under
     * the messages when none shows it (the one the flow opens on). Called after every redraw of the messages.
     */
    function placeLive(msgs = msgsOf()){
      if (!inChat || state.closed || !msgs) return;
      watch(msgs);
      const focused = document.activeElement;
      tail ||= Object.assign(document.createElement('div'), { className:'fmaf-tail' });
      // Under the messages, above the typing dots; the dots move, never the widgets (GP-397: moving one draws it again).
      const typing = msgs.querySelector(':scope > .fma-typing');
      if (tail.parentElement !== msgs) msgs.insertBefore(tail, typing);
      else if (typing && (tail.compareDocumentPosition(typing) & Node.DOCUMENT_POSITION_PRECEDING)) tail.after(typing);
      const slots = [...msgs.querySelectorAll('[data-fmaf-slot]')];
      slots.forEach((slot) => slot.classList.remove('is-live'));
      for (const [id, entry] of state.panes) {
        if (!entry.inline) continue;
        const target = slots.filter((slot) => slot.dataset.fmafSlot === id).at(-1) || tail;
        if (target !== tail) target.classList.add('is-live');
        if (entry.pane.parentElement !== target) target.append(entry.pane);
        if (!entry.watched) { entry.watched = true; grew?.observe(entry.pane); }
      }
      // A redraw takes the widgets out for a moment: the field someone was typing in keeps the focus.
      const again = lastFocus && (!focused || focused === document.body || !focused.isConnected) ? lastFocus : null;
      if (again?.isConnected && again.closest('.fmaf-live')) { tapped = again; tappedAt = Date.now(); try { again.focus({ preventScroll:true }); } catch (_) {} }
    }
    /** The widget the flow opens on, drawn in the conversation, shows as soon as the opening line with its card is in (GP-397). */
    function placeOpening(msgs){
      const due = state.openingDue;
      if (!due || !inChat || state.closed || !msgs) return;
      if (due.chained !== state.chained) { state.openingDue = null; return; }
      if (![...msgs.querySelectorAll('[data-fmaf-slot]')].some((slot) => slot.dataset.fmafSlot === due.id)) return;
      state.openingDue = null;
      if (!state.opened.includes(due.id)) show(due.id, null, { reveal:due.reveal });
    }
    if (inChat) frame.addEventListener('focusin', (event) => { lastFocus = event.target.closest?.('.fmaf-live') ? event.target : null; });
    /*
     * The keyboard on a phone (GP-366): a text field takes the focus only when the person asked for it, a tap in that
     * same widget (or the message box) a moment ago, or the keyboard is already up (focus moving from one field to
     * another). A widget that focuses its search when it opens, or the message box after a tap on a button, would open
     * the keyboard over the form the person is meant to tap: that focus is undone.
     */
    const typesText = (node) => !!node && node.nodeType === 1 && (node.isContentEditable || node.matches?.('textarea,input:not([type=button],[type=checkbox],[type=radio],[type=submit],[type=reset],[type=file],[type=range],[type=color],[type=hidden])'));
    const areaOf = (node) => node?.closest?.('.fmaf-live,.fma-ws-compose,.fmaf-content,.fmaf-head') || null;
    let tapped = null, tappedAt = 0;
    if (phone) {
      frame.addEventListener('pointerdown', (event) => { tapped = event.target; tappedAt = Date.now(); }, true);
      frame.addEventListener('keydown', () => { tappedAt = Date.now(); tapped = document.activeElement; }, true);
      frame.addEventListener('focusin', (event) => {
        const field = event.target;
        if (!typesText(field) || typesText(event.relatedTarget)) return;
        const asked = tapped && Date.now() - tappedAt < 1500 && (field.contains(tapped) || (areaOf(field) && areaOf(field) === areaOf(tapped)));
        if (!asked) field.blur();
      }, true);
    }
    /*
     * Following the conversation on a phone (GP-366): while the person is at the bottom, a widget that grows (it draws
     * after its data loads) or a keyboard that takes room keeps its bottom in view; a field being typed in stays in view.
     * Scrolling up stops it until they are back at the bottom (or a widget is shown to them).
     */
    // `stepping`: back() is scrolling up a turn; following stays off until it has (its first frames are near the bottom).
    let following = true, stepping = 0;
    const watched = new WeakSet();
    const follow = (msgs = msgsOf()) => {
      if (!msgs || state.closed) return;
      const active = document.activeElement;
      if (typesText(active) && msgs.contains(active)) { active.scrollIntoView?.({ block:'nearest' }); return; }
      if (phone && frame.dataset.view === 'pane') { mini(); return; }
      if (!following) return;
      /*
       * Where the conversation rests (Jack): at the bottom with the room under it when the newest message and its widget
       * fit with it; tight to the bottom when they fit only without it; else at the newest message's first line, then as
       * much of its widget as fits (a keyboard that took the room counts the same).
       */
      const newest = [...msgs.querySelectorAll(':scope > .fma-msg.assistant:not(.fma-typing)')].at(-1);
      const room = parseFloat(getComputedStyle(msgs).paddingBottom) || 0;
      const bottom = msgs.scrollHeight - msgs.clientHeight, tight = bottom - room;
      const top = newest ? msgs.scrollTop + newest.getBoundingClientRect().top - msgs.getBoundingClientRect().top - 8 : bottom;
      // Nothing above the newest message but the conversation's own padding (the opening, GP-671): rest at the very top,
      // so the top fade (shown once scrolled) does not suggest an earlier conversation there is not.
      const lead = parseFloat(getComputedStyle(msgs).paddingTop) || 0;
      msgs.scrollTop = Math.max(0, top >= bottom ? bottom : top >= tight ? tight : top <= lead ? 0 : top);
    };
    const grew = typeof ResizeObserver === 'function' ? new ResizeObserver(() => follow()) : null;
    const watch = (msgs) => {
      if (!msgs || watched.has(msgs)) return;
      watched.add(msgs);
      // At the bottom counts its room too (resting tight leaves it below).
      msgs.addEventListener('scroll', () => { if (Date.now() < stepping) return; following = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < (parseFloat(getComputedStyle(msgs).paddingBottom) || 0) + 48; }, { passive:true });
      grew?.observe(msgs);
    };
    /**
     * Back on a phone (Jack, GP-366: tapping back by accident left the workflow): from the pane to the chat, else an
     * animated scroll up to the start of the turn before (the person's message); false at the very top, where back leaves.
     * The host's back goes through here (the phone's own back, documents `pressBack`); the header's arrow always leaves.
     */
    function back(){
      if (!phone || state.closed) return false;
      if (frame.dataset.view === 'pane') { setView('chat'); return true; }
      const msgs = msgsOf();
      if (!msgs || msgs.scrollTop <= 4) return false;
      const top = msgs.scrollTop, base = msgs.getBoundingClientRect().top;
      const turns = [...msgs.querySelectorAll(':scope > .fma-msg.user')].map((node) => top + node.getBoundingClientRect().top - base - 8);
      following = false; stepping = Date.now() + 900;
      msgs.scrollTo?.({ top:Math.max(0, turns.filter((y) => y < top - 12).at(-1) ?? 0), behavior:reduced() ? 'auto' : 'smooth' });
      return true;
    }
    /**
     * On a phone: a widget opens in the conversation, or in the pane (its ref says `pane`). A desktop drawing widgets in the
     * conversation (`inChat`, GP-379) comes here for those only, and keeps the other side's widget as the one shown.
     */
    function showOnPhone(id, ref, render, reveal){
      if (!state.opened.includes(id)) state.opened.push(id);
      const changed = phone && state.current !== id;
      if (phone) state.current = id;
      const pane = phone && placementOf(ref) === 'pane';
      let entry = state.panes.get(id);
      if (!entry) {
        const element = document.createElement('div');
        element.dataset.fmafPane = id;
        if (pane) { element.className = 'fmaf-pane'; element.setAttribute('role', 'tabpanel'); content.append(element); }
        else { element.className = 'fmaf-live'; element.dataset.fmaLive = ''; element.addEventListener('animationend', (event) => { if (event.target === element) element.classList.add('is-shown'); }); }
        entry = mountWidget(ref, render, element);
        entry.pane = element; entry.inline = !pane;
        state.panes.set(id, entry);
      }
      if (changed) { shown(id); drawChips(); }
      if (pane) {
        state.paneId = id;
        for (const other of state.panes.values()) if (!other.inline) other.pane.hidden = other !== entry;
        syncToggle();
        // The document opened for the person to look at: the keyboard goes down so it shows (Jack).
        if (paneFirst && !state.paneShown) { state.paneShown = true; setView('pane'); }
        if (reveal) { if (typesText(document.activeElement)) document.activeElement.blur(); setView('pane'); }
      } else {
        placeLive();
        // Shown to the person: the conversation follows it to its bottom, as it draws.
        if (reveal) { setView('chat'); following = true; requestAnimationFrame(() => follow()); }
      }
      return true;
    }
    // A widget drawn for a pane that has gone meanwhile is not drawn; a phone's widget waiting to be placed in the
    // conversation still is (GP-366).
    const gone = (pane) => !!pane.dataset.fmafGone || (!pane.isConnected && !('fmaLive' in pane.dataset));

    // A card's ctx (inline renders, GP-364): the workspace it is drawn in, and saying the person's answer.
    const cardCtx = (ref) => ({ orgId, subject:{ ...subject }, flow:state.flow, widget:ref, conversation:state.answer, element:frame, phone, say:(message, context) => say(message, context), open:(id) => show(id, null, { reveal:true }) });
    // ---- Drawing a widget in its pane.
    const mountCtx = (ref, render, pane) => ({
      orgId, subject:{ ...subject }, flow:state.flow, widget:ref, render:render || null, conversation:state.answer, element:pane,
      initialDate:options.initialDate, initialCaption:options.initialCaption, initialChannels:options.initialChannels,
      // A phone (GP-366): `inline`, drawn in the conversation (compact, the chat's width), else the full-screen pane.
      phone, inline:inChat && 'fmaLive' in pane.dataset,
      // A widget's own button ({ icon, label, title?, confirm?, go?, run }): on a phone the pane's, floating in it, left of the
      // toggle (GP-366); on a desktop in the header while the widget is shown, before the widget tabs (GP-383).
      paneAction:(action) => { if (!action || typeof action.run !== 'function' || !text(action.label)) return; paneActions.set(ref.id, [...(paneActions.get(ref.id) || []).filter((other) => other.label !== action.label), action].slice(0, 2)); if (phone && state.paneId === ref.id) syncToggle(); if (!phone && state.current === ref.id) drawWidgetActions(); },
      open:(id) => show(id), say:(message, context) => say(message, context), close:() => close(),
      // A flow that ensures a project (GP-342): the project picker's pick, the conversation going on about it.
      setProject:(projectId) => setProject(projectId),
      // The widget's work is done (a question answered): it leaves the header and the side it was on.
      done:() => dismiss(ref.id)
    });
    const mountWidget = (ref, render, pane, sourceLoaded = false) => {
      const entry = { handle:null, ref, render };
      if (ref.source === '__choices') {
        // A question's options as tiles; a tap says the answer (as typing it would) and the options go away.
        const options = (Array.isArray(ref.options) ? ref.options : []).map(text).filter(Boolean);
        pane.innerHTML = `<div class="fmaf-choices">${ref.prompt ? `<p class="fmaf-choices-q">${esc(ref.prompt)}</p>` : ''}${options.map((option, index) => `<button type="button" class="fmaf-choice" data-fmaf-choice="${index}"><span>${esc(option)}</span><i class="fas fa-arrow-right" aria-hidden="true"></i></button>`).join('')}<p class="fmaf-choices-note">${esc(t('agentic_choices_note', 'Or type your own answer in the chat.'))}</p></div>`;
        pane.addEventListener('click', (event) => { const button = event.target.closest('[data-fmaf-choice]'); if (!button) return; say(options[Number(button.dataset.fmafChoice)]); dismiss(ref.id); });
        return entry;
      }
      if (ref.source === 'platform') {
        const target = subject.project_id ? { scope:'project', organizationId:orgId, projectId:subject.project_id } : { scope:'organization', organizationId:orgId };
        const surface = text(ref.config?.surface) || (subject.project_id ? 'project' : 'dashboard');
        const config = { ...(ref.config || {}) }; delete config.surface;
        const draw = (W) => {
          if (state.closed || gone(pane)) return;
          pane.replaceChildren();
          const host = document.createElement('div'); pane.append(host);
          entry.handle = W.mount(host, { id:ref.widget, version:ref.version || '1', target, config }, { surface, target, flow:{ id:state.flow?.id || flowId, widget:ref.id } });
        };
        const W = root.FirstMateWidgets;
        if (W?.mount && (typeof W.describe !== 'function' || !RENDERERS[ref.widget] || root.FirstMateCompletionWidgets)) { try { draw(W); } catch (error) { unavailable(pane, error?.message); } }
        else platformWidgets(ref.widget, ref.version || '1').then(draw).catch((error) => { if (!state.closed) unavailable(pane, error?.message); });
      } else {
        const definition = hostOf(ref) || (ref.source !== 'host' ? SOURCES.get(text(ref.source)) : null);
        // A step, setup step, guided step, automations, project picker or report order widget (GP-321, GP-327, GP-337,
        // GP-342): its sources (and the flow player) load the first time one is shown.
        const loader = SOURCE_FILES[text(ref.source)];
        // Loaded once: a source its file did not register is not available, never loaded again (that loops without end
        // and hangs the page, GP-361).
        if (!definition && loader && !sourceLoaded) {
          pane.innerHTML = `<div class="fmaf-state">${esc(t('agentic_loading', 'Opening…'))}</div>`;
          loader().then(() => { if (state.closed || gone(pane)) return; const again = mountWidget(ref, render, pane, true); entry.handle = again.handle; }, () => { if (!state.closed) unavailable(pane); });
          return entry;
        }
        if (typeof definition?.mount !== 'function') unavailable(pane);
        else {
          try { entry.handle = definition.mount(pane, mountCtx(ref, render, pane)) || null; }
          catch (error) { console.warn('[agentic-flow] widget failed', ref.id, error); unavailable(pane, error?.message); }
        }
      }
      return entry;
    };

    /** Shows a widget the flow declares: added to the header the first time, drawn the first time it is shown. */
    function show(id, render = null, { reveal = false } = {}){
      id = text(id);
      if (state.closed) return false;
      // An editor's workspace is one widget: whatever else the flow names (a conversation from before may), it is that one.
      if (options.paneFirst === true && options.tabs?.length === 1 && id !== options.tabs[0] && refOf(id)?.source === 'host' && !hostOf(refOf(id))) id = options.tabs[0];
      const ref = refOf(id);
      if (!ref) { if (state.flow) console.warn('[agentic-flow] not a widget of this flow:', id); return false; }
      // A widget that lives in the conversation (GP-364) is never opened on the other side.
      if (inlineOnly(ref)) return false;
      if (phone || (inChat && placementOf(ref) === 'inline')) return showOnPhone(id, ref, render, reveal);
      if (!state.opened.includes(id)) { state.opened.push(id); state.fresh.add(id); }
      const before = state.current;
      state.current = id;
      loading(false);
      placeholder('');
      workspace?.setContentEmpty?.(false);
      let entry = state.panes.get(id);
      if (!entry) {
        const pane = document.createElement('div');
        pane.className = 'fmaf-pane'; pane.dataset.fmafPane = id; pane.setAttribute('role', 'tabpanel');
        content.append(pane);
        entry = mountWidget(ref, render, pane);
        entry.pane = pane;
        state.panes.set(id, entry);
      }
      for (const [key, other] of state.panes) other.pane.hidden = key !== id;
      fitWidth(ref);
      if (before !== id && before && !reduced()) { entry.pane.classList.remove('is-entering'); void entry.pane.offsetWidth; entry.pane.classList.add('is-entering'); }
      drawChips();
      if (before !== id) shown(id);
      // On a phone a widget the person or the agent opens shows at once (not the one the workspace opens on).
      if (reveal) workspace?.showChat(false);
      return true;
    }
    /**
     * The conversation's share of the width for the widget shown (Jack, GP-317): half on a small screen, a third on a
     * wide one, and less for a widget that needs room (a document, a list); `size` on the widget's ref says which
     * (`narrow`: questions and options; `wide`: documents and lists; default by source). Dragging the divider wins.
     */
    function fitWidth(ref){
      if (!workspace || style.chat_width) return;
      let dragged = null; try { dragged = localStorage.getItem(`fma:ws:agentic-flow:${flowId}`); } catch (_) {}
      if (dragged) return;
      const width = workspace.element.getBoundingClientRect().width || root.innerWidth || 1200;
      const size = text(ref?.size) || (['setup_step', 'guided_step', 'step', '__choices'].includes(text(ref?.source)) ? 'narrow' : 'wide');
      const share = size === 'narrow' ? (width < 1500 ? 50 : 40) : (width < 1100 ? 40 : width < 1500 ? 36 : 32);
      workspace.element.style.setProperty('--fma-ws-chat', `${share}%`);
    }
    /** The opener hears which widget shows now (GP-599). */
    function shown(id){ try { options.onShow?.(id); } catch (error) { console.warn('[agentic-flow] onShow failed', error); } }
    /** Takes a widget away once its work is done; the one opened before it shows, else the waiting note. */
    function dismiss(id){
      id = text(id);
      const entry = state.panes.get(id);
      if (entry) { try { entry.handle?.destroy?.(); } catch (_) {} if (entry.pane) entry.pane.dataset.fmafGone = ''; entry.pane?.remove(); state.panes.delete(id); }
      state.opened = state.opened.filter((other) => other !== id);
      // A phone (GP-366): its card in the conversation is compact again; the pane gives way to the one before it, else the chat.
      // A widget a desktop drew in the conversation (GP-379) the same.
      if (phone || entry?.inline) {
        if (state.current === id) state.current = '';
        if (state.paneId === id) { state.paneId = [...state.opened].reverse().find((other) => state.panes.get(other) && !state.panes.get(other).inline) || ''; if (state.paneId) state.panes.get(state.paneId).pane.hidden = false; syncToggle(); }
        placeLive();
        return;
      }
      if (state.current === id) {
        state.current = '';
        if (state.turn) { loading(true); drawChips(); } else fallBack();
      } else drawChips();
    }
    /** Draws a widget again with what it shows now (the agent changed it): the one shown, or the one named, given the render that asked (its `set` values, GP-342). */
    function refresh(id = state.current, render = null){
      const entry = state.panes.get(text(id));
      if (render && entry) entry.render = render;
      try { return entry?.handle?.refresh?.(render); } catch (error) { console.warn('[agentic-flow] refresh failed', id, error); return undefined; }
    }
    /** The person says something to the agent (a widget's own button: "Generate it"). */
    function say(message, context = null){
      const value = text(message);
      if (!value || !state.assistant) return;
      // One message at a time: while a reply is on its way, this waits for it.
      if (state.turn) { state.queued = [value, context]; return; }
      state.sayContext = context && typeof context === 'object' ? context : null;
      workspace?.showChat(true);
      if (typeof state.assistant.sendWithFiles === 'function') return state.assistant.sendWithFiles(value, []);
      state.assistant.setDraft?.(value);
    }
    // A reply's renders: `open` shows the widget, and one already open is drawn again with what changed.
    const applyRenders = (renders, { restoring = false } = {}) => {
      for (const render of Array.isArray(renders) ? renders : []) {
        // A finished form is taken away (`close`); a question's options shown on the right (`reply_options` as a widget).
        if (!restoring && render?.type === 'agentic_widget' && render.close) { dismiss(text(render.widget)); continue; }
        // Opened again (GP-366): a widget the flow closed (a question answered) is done, never shown again as if it waited.
        if (restoring && render?.type === 'agentic_widget' && render.close) { state.opened = state.opened.filter((other) => other !== text(render.widget)); continue; }
        if (render?.type === 'reply_options' && render.display === 'widget' && Array.isArray(render.suggested_replies) && render.suggested_replies.length) {
          // A phone shows them as the conversation's own answers to tap (the assistant's `inChat`).
          if (restoring || inChat) continue;
          dismiss('__choices');
          extraRefs.set('__choices', { id:'__choices', label:text(render.title) || t('agentic_choices', 'Your answer'), icon:'fa-list-ul', source:'__choices', size:'narrow', options:render.suggested_replies, prompt:text(render.prompt) });
          show('__choices', render, { reveal:true });
          continue;
        }
        // A widget that lives in the conversation (GP-364): values the agent set for it go to its source.
        const inlineRef = render?.type === 'agentic_widget' ? refOf(text(render.widget)) : null;
        if (inlineOnly(inlineRef)) {
          if (!restoring && render.set) { try { SOURCES.get(text(inlineRef.source))?.apply?.(render, cardCtx(inlineRef)); } catch (error) { console.warn('[agentic-flow] could not apply', inlineRef.id, error); } }
          continue;
        }
        if (render?.type !== 'agentic_widget' || !render.open || !refOf(text(render.widget))) continue;
        const id = text(render.widget);
        // The project picker's work is done once the flow has its project (GP-342): carried on, it is not shown again.
        if ((subject.project_id || subject.document_id) && text(refOf(id)?.source) === 'project_picker') continue;
        if (restoring) { if (!state.opened.includes(id)) state.opened.push(id); continue; }
        const was = state.panes.has(id);
        show(id, render, { reveal:true });
        if (was) void refresh(id, render);
      }
    };

    // ---- The flow and its conversation: one request, read by the header and the assistant.
    const conversationOf = (id, about) => request(`organizations/${encodeURIComponent(orgId)}/agentic/${encodeURIComponent(id)}/conversation`, { method:'POST', body:about });
    // Later reads name the conversation the workspace is in (GP-377): a chained one may have a subject of its own, and is
    // never swapped for another conversation about the same flow and record.
    const inThread = () => (text(state.thread?.id) ? { continue_thread:text(state.thread.id) } : {});
    const conversation = () => conversationOf(flowId, { ...subject, ...inThread() });
    // The first read opens it (`reopen`: a conversation someone wrote in asks how the agent can help, GP-331); refreshes do not.
    let first = conversationOf(flowId, { ...subject, ...(text(options.thread) ? { continue_thread:text(options.thread) } : {}), reopen:true });
    // `chained`: which flow of the chain this is, so an answer for a flow the workspace already left is dropped.
    let heading = null;
    const load = (pending, chained = state.chained) => pending.then(async (answer) => {
      if (state.closed || chained !== state.chained) return;
      state.answer = answer || null;
      state.flow = answer?.flow || null;
      state.thread = answer?.thread || null;
      const agent = state.flow?.agent || {};
      // The header is the workflow the person started (Jack, GP-366): set once, from the conversation's own title (kept
      // through a chain and a relaunch of it), and never renamed by a flow it goes on into (a proposal ordering its report).
      if (!heading) {
        heading = { title:(state.switched ? '' : text(options.title)) || text(state.thread?.title) || text(agent.title) || text(state.flow?.name), icon:text(agent.icon) || text(state.flow?.icon), flowId };
        frame.querySelector('[data-fmaf-title]').textContent = heading.title;
        if (ICON.test(heading.icon)) frame.querySelector('[data-fmaf-icon]').className = `fas ${heading.icon}`;
      }
      // The flow's own side and width, unless the opener said or the person dragged it.
      const params = state.flow?.style?.params || {};
      if (!style.chat_side && params.chat_side === 'right') workspace?.setSide('right');
      if (!style.chat_width && Number(params.chat_width) && workspace) { let saved = null; try { saved = localStorage.getItem(`fma:ws:agentic-flow:${flowId}`); } catch (_) {} if (!saved) workspace.element.style.setProperty('--fma-ws-chat', `${Math.min(60, Math.max(20, Number(params.chat_width)))}%`); }
      // Opened again: the widgets its replies opened are in the header again, and the last of them is shown.
      let messages = Array.isArray(answer?.messages) ? answer.messages : null;
      if (!messages && text(state.thread?.id) && root.AssistantAPI?.thread) messages = await root.AssistantAPI.thread(orgId, state.thread.id).then((data) => data?.messages || [], () => []);
      await preloadSources(state.flow);
      if (state.closed || chained !== state.chained) return;
      // The widget it opens on: the last one its opening lines name (the company's question while that is unanswered,
      // the measurements once the flow reaches the roof, GP-341), else the flow's `agent.open`. An opening that asks with
      // replies and names no widget opens none (Jack, GP-381: "order a report or enter them manually?" shows the
      // measurements only once the person picks entering them).
      const openingLines = (messages || []).filter((message) => text(message?.data?.source) === 'agentic_flow_opening');
      const openingRenders = openingLines.flatMap((message) => Array.isArray(message?.data?.renders) ? message.data.renders : []);
      const named = openingRenders.filter((render) => render?.type === 'agentic_widget' && refOf(text(render.widget)) && !inlineOnly(refOf(text(render.widget)))).map((render) => text(render.widget)).at(-1);
      const asksWithReplies = Array.isArray(openingLines.at(-1)?.data?.suggested_replies) && openingLines.at(-1).data.suggested_replies.length > 0 && !openingRenders.some((render) => render?.type === 'agentic_widget');
      // The opener may name the widget it opens on (`options.open`, GP-577: the document viewer is the document), shown at
      // once, whatever the opening asks.
      const given = refOf(text(options.open)) ? text(options.open) : '';
      const opening = given || named || (asksWithReplies ? '' : text(agent.open));
      // A new conversation plays its opening lines in first (the assistant's intro): the widget it opens on comes up
      // once they have been said, not before the question is asked (Jack, GP-317).
      remember(orgId, flowId, state.flow, openingLines.map((message) => ({ content:text(message.content), data:message.data || {} })));
      const fresh = (messages || []).length > 0 && openingLines.length === messages.length && messages.every((message) => text(message?.role) === 'assistant');
      const introMs = fresh && !reduced() && !fast ? 500 + (messages || []).reduce((sum, message) => sum + Math.min(1500, 600 + text(message?.content).length * 8) + 650, 0) : 0;
      for (const message of messages || []) applyRenders(message?.data?.renders, { restoring:true });
      // Opened again, the opening's widget comes first in the header, so the last one the replies opened is what shows.
      if (opening && refOf(opening) && (!introMs || given) && !state.opened.includes(opening)) state.opened.unshift(opening);
      const last = state.opened.at(-1);
      if (last) show(last); else { waiting(t('agentic_waiting', 'What the agent works on shows here.')); drawChips(); }
      // A desktop drawing widgets in the conversation (GP-379): the other side shows the last one opened there, if any.
      const side = inChat && !phone ? state.opened.filter((id) => placementOf(refOf(id)) === 'pane').at(-1) : '';
      if (side && side !== last) show(side);
      // An opening that asks in the conversation (a part drawn in it, GP-364) keeps a phone on the conversation.
      const asksHere = openingLines.some((message) => (Array.isArray(message?.data?.renders) ? message.data.renders : []).some((render) => render?.type === 'agentic_widget' && inlineOnly(refOf(text(render.widget)))));
      // Drawn in the conversation, it comes up with the line that shows it (GP-397), not as that line's compact card that
      // turns into the widget once the lines have been said (placeOpening); the wait is for when no line shows it.
      if (opening && refOf(opening) && introMs && !given) {
        state.openingDue = { id:opening, chained, reveal:!asksHere };
        setTimeout(() => { if (state.openingDue?.id === opening) state.openingDue = null; if (!state.closed && chained === state.chained && !state.opened.includes(opening)) show(opening, null, { reveal:!asksHere }); }, introMs);
      }
      announce();
    }).catch((error) => {
      if (state.closed || chained !== state.chained) return;
      console.warn('[agentic-flow] could not open', error);
      try { options.onError?.(error); } catch (_) {}
      if (state.closed) return;
      // Nothing opened: the reason is said in the centred conversation, which has nothing else to show (GP-349).
      const message = error?.status === 403 ? t('agentic_forbidden', 'You do not have access to this.') : (text(error?.message) || t('agentic_load_failed', 'This could not be opened.'));
      waiting(message);
      if (workspace) {
        state.failed = true;
        try { state.assistant?.destroy?.(); } catch (_) {}
        state.assistant = null;
        workspace.compose?.replaceChildren();
        agentOff(message);
      }
    });
    // Fast open with the flow known in this page: its title, the opening lines (handed to the assistant below) and the
    // opener's widget the opening shows, all now; the answer then loads as it does, without the intro.
    const known = fast && !text(options.thread) ? VIEWS.get(viewKey(orgId, flowId)) : null;
    if (known) {
      state.flow = known.flow;
      const agent = state.flow.agent || {};
      heading = { title:text(options.title) || text(agent.title) || text(state.flow.name), icon:text(agent.icon) || text(state.flow.icon), flowId };
      frame.querySelector('[data-fmaf-title]').textContent = heading.title;
      if (ICON.test(heading.icon)) frame.querySelector('[data-fmaf-icon]').className = `fas ${heading.icon}`;
      if (!style.chat_side && state.flow.style?.params?.chat_side === 'right') workspace?.setSide('right');
      const renders = known.opening.flatMap((line) => Array.isArray(line.data?.renders) ? line.data.renders : []);
      const named = renders.filter((render) => render?.type === 'agentic_widget' && refOf(text(render.widget)) && !inlineOnly(refOf(text(render.widget)))).map((render) => text(render.widget)).at(-1);
      const asks = Array.isArray(known.opening.at(-1)?.data?.suggested_replies) && known.opening.at(-1).data.suggested_replies.length > 0 && !renders.length;
      const opening = (refOf(text(options.open)) ? text(options.open) : '') || named || (asks ? '' : text(agent.open));
      // Only the opener's own widget: a platform one waits for its source, as on any open. After this call has set up the
      // rest of the workspace (the conversation's hooks), still before the first paint.
      if (opening && hostOf(refOf(opening))) queueMicrotask(() => { if (!state.closed && state.chained === 0) show(opening); });
    }
    load(first);

    // ---- The assistant, in the flow's conversation. Opened by a refresh, the workspace can come before the page's
    // assistant and its flags: it waits for them a little before saying the agent is unavailable (calculations-editor.js).
    const host = workspace?.chat || document.createElement('div');
    const agentOff = (message) => { host.innerHTML = `<p class="fmaf-agent-off">${esc(message || t('agentic_agent_unavailable', 'The agent is unavailable.'))}</p>`; };
    let loads = 0;
    const mountAgent = (tries = 0) => {
      if (state.closed || state.failed || !workspace) return;
      const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
      const assistantOn = !flags?.current?.() || flags.has?.('apps', 'assistant') === true || flags.value?.('apps', 'assistant', false) === true;
      let unknown = typeof root.PlatformAssistant?.mountSurface !== 'function' || !flags?.current?.();
      try { if (root.Portal?.can && root.Portal.capabilities?.can && root.Portal.can('apps.assistant') === false) unknown = true; } catch (_) {}
      if (tries < 60 && assistantOn && unknown) { if (!tries) host.innerHTML = ''; setTimeout(() => mountAgent(tries + 1), 250); return; }
      if (!assistantOn) { agentOff(t('agentic_agent_off', 'The assistant is off for your company. Turn it on in Settings to work with the agent.')); return; }
      if (typeof root.PlatformAssistant?.mountSurface !== 'function') { agentOff(); return; }
      try {
        state.assistant = workspace.mount({
          orgId,
          conversations:false,
          intro:true,
          // Fast open: the opening lines at once (when known, drawn before the conversation loads), no intro.
          ...(fast ? { fast:true, ...(known?.opening?.length ? { provisional:known.opening } : {}) } : {}),
          ...(options.welcome ? { welcome:options.welcome } : {}),
          getContext:() => {
            let extra = {};
            try { extra = options.getContext?.() || {}; } catch (_) {}
            const pane=state.panes.get(state.current);
            if (pane?.ref?.source==='social_post') extra={...extra,...pane.handle?.context?.()};
            // `tab`: the flow is where the person is, so the frame's project tab offers none of its questions here.
            return { surface:'agentic_flow', tab:`agentic.${flowId}`.slice(0, 80), flow_id:flowId, ...subject, widget:state.current, widgets_open:state.opened.join(',').slice(0, 200), ...(phone ? { layout:'phone' } : {}), ...extra, ...(state.sayContext || {}) };
          },
          // The first read is the conversation the header already asked for; later ones find it again (new messages).
          loadContext:async () => {
            const answer = loads++ ? await conversation() : await first;
            await preloadSources(answer?.flow);
            return { main_thread:answer.thread, threads:[answer.thread], agents:[], dashboard:[] };
          },
          onReply:(message) => {
            applyRenders(message?.data?.renders);
            // Under the pane on a phone (GP-366), the mini chat fits the reply.
            if (phone) requestAnimationFrame(() => mini());
            const handoff = (Array.isArray(message?.data?.renders) ? message.data.renders : []).find((render) => render?.type === 'agentic_flow_next' && text(render.flow));
            if (handoff) setTimeout(() => { void next(handoff).finally(settle); }, 0);
            // The agent found the project (GP-342, agentic_flow_set_project): the conversation goes on about it.
            const picked = (Array.isArray(message?.data?.renders) ? message.data.renders : []).find((render) => render?.type === 'agentic_flow_project' && text(render.project_id));
            if (picked && !handoff) setTimeout(() => { void setProject(picked.project_id).finally(settle); }, 0);
            // Handing on, the dots stay until the next flow (or project) opens in place.
            if (!handoff && !picked) settle();
            root.dispatchEvent(new CustomEvent('fm:agentic-flow:reply', { detail:{ key, flowId } }));
            try { options.onReply?.(message); } catch (error) { console.warn('[agentic-flow] reply hook failed', error); }
          },
          ...(typeof options.holdReply === 'function' ? { holdReply:options.holdReply } : {}),
          // A reply on its way (GP-357): a widget that finishes meanwhile leaves the typing dots in its place. The reply
          // settles it (onReply, which comes after 'done'); a turn that ends with no reply settles a moment later.
          onTurn:(phase, ...rest) => {
            if (phase === 'sent') { state.turn = ++turns; state.sayContext = null; frame.dataset.asked = 'true'; if (phone) requestAnimationFrame(() => mini()); }
            else if (phase === 'done' && state.turn) { const turn = state.turn; setTimeout(() => { if (state.turn === turn && !state.handing) settle(); }, 1000); }
            return typeof options.onTurn === 'function' ? options.onTurn(phase, ...rest) : undefined;
          },
          // The assistant's compact card for a widget (inline renders): the host's own, else the plain one with the
          // widget's label and icon.
          widgetCard:(render, plain) => {
            const ref = refOf(text(render?.widget));
            const id = text(render?.widget), source = text(ref?.source);
            const own = source === 'platform' ? null : hostOf(ref)?.card || (source !== 'host' ? SOURCES.get(source)?.card : null);
            let html = '';
            if (typeof own === 'function') html = own(render, cardCtx(ref)) || '';
            html ||= plain({ ...render, title:text(render?.title) || labelOf(ref) || text(render?.widget), icon:text(render?.icon) || text(ref?.icon) });
            // A phone (GP-366): the card is a slot the live widget takes when it is the newest (placeLive); a pane's card opens the pane.
            return inChat && ref && !inlineOnly(ref) && placementOf(ref) === 'inline' ? `<div class="fmaf-slot" data-fmaf-slot="${esc(id)}"><div class="fmaf-slot-card">${html}</div></div>` : html;
          },
          // A phone (GP-366): every widget a reply shows is drawn in the conversation, and a question's options are its answers to tap.
          inChat,
          // After the assistant's own scroll to the bottom: the conversation follows the newest message (GP-366).
          onRender:(msgs) => { placeReplies(msgs); placeOpening(msgs); placeLive(msgs); watch(msgs); rollbackButtons(msgs); requestAnimationFrame(() => follow(msgs)); },
          onWidgetOpen:(id, render) => { show(id, render, { reveal:true }); }
        });
        const mounted = state.assistant;
        Promise.resolve(mounted?.ready).then(() => null, (error) => error).then((error) => { if (!state.closed && state.assistant === mounted && (error || !host.textContent.trim())) agentOff(error?.message); });
      } catch (error) { agentOff(error?.message); }
    };
    mountAgent();

    // ---- The header and the keyboard.
    outer.addEventListener('click', (event) => {
      if (overlay && event.target === overlay) return close();
      if (event.target.closest('[data-fmaf-close]')) return close();
      // The header's back arrow leaves the workflow (Jack, GP-366); the phone's own back steps up the turns (back()).
      if (event.target.closest('[data-fmaf-back]')) { if (backTo) runBack(); else close(); return; }
      if (event.target.closest('[data-fmaf-leave]')) { runBack(); return; }
      if (event.target.closest('[data-fmaf-agent-toggle]')) { workspace?.showChat(!workspace.isChatShown()); return; }
      const view = event.target.closest('[data-fmaf-view]');
      if (view) { setView(view.dataset.fmafView); return; }
      const paneButton = event.target.closest('[data-fmaf-pane-action]');
      if (paneButton) { paneAction(paneButton.dataset.fmafPaneAction); return; }
      if (event.target.closest('[data-fmaf-edit-agent]')) { void openAgentEditor(); return; }
      const rollback = event.target.closest('[data-fmaf-rollback]');
      if (rollback) { event.preventDefault(); event.stopPropagation(); void rollbackTo(rollback); return; }
      // No hover on a phone: a tap on a message shows its button (and hides the others).
      const bubble = event.target.closest('.fma-msg[data-fmaf-rb]');
      if (!root.matchMedia?.('(hover:hover)').matches && !event.target.closest('a,button,input,textarea,select')) {
        for (const other of frame.querySelectorAll('.fma-msg.fmaf-rb-on')) if (other !== bubble) other.classList.remove('fmaf-rb-on');
        bubble?.classList.toggle('fmaf-rb-on');
      }
      const action = event.target.closest('[data-fmaf-action]');
      if (action) { try { actions[Number(action.dataset.fmafAction)]?.run(); } catch (error) { console.warn('[agentic-flow] action failed', error); } return; }
      const chip = event.target.closest('[data-fmaf-widget]');
      if (chip) show(chip.dataset.fmafWidget, null, { reveal:true });
    });
    function runBack(){ try { backTo?.run(); } catch (error) { console.warn('[agentic-flow] back failed', error); } }
    if (modal) outer.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.target.closest('.fma-ws-chat')) { event.preventDefault(); event.stopPropagation(); close(); }
    }, true);

    // ---- Dev mode (flows.md "Dev mode"): the dev console's Agentic flows section learns the open workspace from these
    // events, asks with fm:agentic-flow:query when it loads late, and after a save hands back the definition to reload.
    const keyOf = () => `${flowId}:${subject.document_id || subject.project_id || subject.form_id || subject.theme_id || subject.template_id || subject.call_script_id || subject.workflow_id || subject.page_id || subject.item_id || subject.piece_id || subject.presentation_id || ''}:${Math.random().toString(36).slice(2, 8)}`;
    let key = keyOf();
    const announce = () => {
      if (state.closed || !state.flow) return;
      const widgets = Object.entries(hostWidgets).map(([id, definition]) => ({ id, ...(refOf(id)?.label ? { label:refOf(id).label } : {}), ...(refOf(id)?.icon ? { icon:refOf(id).icon } : {}), ...(Array.isArray(definition?.files) ? { files:definition.files } : {}) }));
      root.dispatchEvent(new CustomEvent('fm:agentic-flow:open', { detail:{ key, orgId, flowId, name:text(state.flow?.agent?.title) || text(state.flow?.name), widgets, files:Array.isArray(options.files) ? options.files : [], subject:{ ...subject }, reload, restart } }));
    };
    // A saved definition: the header (title, icon, widget names) follows it; the conversation goes on as it is.
    function reload(definition){
      if (state.closed || !definition || typeof definition !== 'object') return;
      state.flow = { ...(state.flow || {}), name:definition.name || state.flow?.name, icon:definition.icon || state.flow?.icon, agent:definition.agent || state.flow?.agent, steps:Array.isArray(definition.steps) ? definition.steps : state.flow?.steps };
      // Only the workflow the header names renames it (a dev save of the flow it went on into does not, GP-366).
      if (heading?.flowId === flowId) {
        heading.title = text(state.flow.agent?.title) || text(state.flow.name);
        frame.querySelector('[data-fmaf-title]').textContent = heading.title;
        const icon = text(state.flow.agent?.icon) || text(state.flow.icon);
        if (ICON.test(icon)) frame.querySelector('[data-fmaf-icon]').className = `fas ${icon}`;
      }
      state.opened = state.opened.filter((id) => refOf(id));
      drawChips();
    }
    root.addEventListener('fm:agentic-flow:query', announce);
    // Restart (GP-363, development tools audience): the conversation is set aside on the server and the flow opens again
    // in place, its opening playing from the beginning (answers already saved stay; they are the organization's).
    async function restart(){
      if (state.closed || state.handing) return false;
      state.handing = true;
      try {
        const answer = await conversationOf(flowId, { ...subject, ...inThread(), restart:true });
        if (state.closed) return false;
        switchTo(flowId, subject, hostWidgets, answer);
        return true;
      } finally { state.handing = false; }
    }

    // ---- Edit mode (Ctrl+Shift+E, GP-317): "Edit agent" opens the flow's agent (instructions, opening, steps, widgets,
    // the files behind them) in the agentic flow editor (GP-319) over the right side; saving reloads the header here.
    const editButton = frame.querySelector('[data-fmaf-edit-agent]');
    // Only for whoever may edit agents (the agentic flow editor is the development tools audience's, flows/agentic-editor.ts),
    // and only in edit mode.
    const syncEdit = () => { editButton.hidden = !(root.FirstMateEditables?.active && devTools()); };
    syncEdit();
    const offEdit = root.FirstMateEditables?.on?.('change', syncEdit);
    let agentEditor = null;
    async function openAgentEditor(){
      if (agentEditor) return;
      const panel = document.createElement('div');
      panel.className = 'fmaf-editor';
      panel.innerHTML = `<div class="fmaf-editor-head"><strong>${esc(t('agentic_edit_agent', 'Edit agent'))}</strong><button type="button" class="fmaf-tool fmaf-close" data-fmaf-editor-close aria-label="${esc(t('agentic_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="fmaf-editor-body"></div>`;
      frame.append(panel);
      const done = () => { try { agentEditor?.destroy?.(); } catch (_) {} agentEditor = null; panel.remove(); };
      panel.querySelector('[data-fmaf-editor-close]').addEventListener('click', done);
      agentEditor = { destroy(){} };
      try {
        const { mountAgenticFlowEditor } = await import(new URL('agentic-flow-editor.js?v=20261215-social', SCRIPT_SRC || `${location.origin}/libraries/flows/agentic.js`).href);
        const csrf = () => { const name = text(root.__APP?.platformSessionCookieName) || 'fm_platform_session'; const prefix = `${encodeURIComponent(`${name}_csrf`)}=`; let jar = ''; try { jar = document.cookie; } catch (_) {} const cookie = jar.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix)); try { return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : ''; } catch (_) { return ''; } };
        const api = async (path, opts = {}) => {
          const method = (opts.method || 'GET').toUpperCase();
          const response = await fetch(location.origin + path, { method, credentials:'include', cache:'no-store', headers:{ Accept:'application/json', ...(opts.body !== undefined ? { 'Content-Type':'application/json' } : {}), ...(method !== 'GET' && csrf() ? { 'X-Platform-CSRF':csrf() } : {}) }, body:opts.body === undefined ? undefined : JSON.stringify(opts.body) });
          const raw = await response.text(); let data = null; try { data = raw ? JSON.parse(raw) : null; } catch (_) {}
          if (!response.ok || data?.ok === false) throw Object.assign(new Error(String(data?.message || data?.error || `Request failed (${response.status})`)), { status:response.status, body:data });
          return data || {};
        };
        const host = { widgets:Object.entries(hostWidgets).map(([id, definition]) => ({ id, ...(Array.isArray(definition?.files) ? { files:definition.files } : {}) })), files:Array.isArray(options.files) ? options.files : [], get subject(){ return { ...subject }; }, reload, restart };
        agentEditor = mountAgenticFlowEditor(panel.querySelector('.fmaf-editor-body'), { api, orgId:() => orgId, flowId, host, T:(key, fallback) => t(key, fallback), toast:(message, tone) => (root.Portal?.ui?.showToast || ((m) => console.info(m)))(message, tone), onBack:done }) || agentEditor;
      } catch (error) { panel.querySelector('.fmaf-editor-body').innerHTML = `<p class="fmaf-state">${esc(error?.message || t('agentic_load_failed', 'This could not be opened.'))}</p>`; }
    }

    // ---- Chaining: the next flow in this same workspace. Its conversation is asked for first, so a record it refuses (or
    // a host that says stay) leaves the person where they are.
    async function next(render){
      const to = text(render?.flow);
      if (state.closed || state.handing || !to || to === flowId) return false;
      state.handing = true;
      try {
        // A switch to another document flow (GP-390, agentic_flow_switch) names the project it carries on with: a flow about
        // the project (Generate Invoice) opens on it wherever the workspace is; a host makes a document flow's draft.
        const switching = render?.switch === true;
        let about = switching && text(render?.project_id) ? { project_id:text(render.project_id) } : subject, widgets = baseWidgets;
        if (typeof options.onNext === 'function') {
          const given = await options.onNext({ flow:to, from:flowId, render });
          if (state.closed) return false;
          if (given && typeof given === 'object') {
            about = subjectOf(given.subject && typeof given.subject === 'object' ? given.subject : given);
            if (given.widgets && typeof given.widgets === 'object') widgets = { ...baseWidgets, ...given.widgets };
          // The host makes no draft for it: only a flow about the project goes on (a document flow's switch names its type).
          } else if (!switching || !text(render?.project_id) || text(render?.document_type)) return false;
        }
        // The same conversation goes on (Jack, GP-317): the next flow takes over this chat rather than starting a new one.
        const answer = await conversationOf(to, { ...about, ...inThread(), ...(switching ? { switch:true } : {}) });
        if (state.closed) return false;
        // Switched (GP-390): the header is the new document's, as the conversation's title now is.
        if (switching) { heading = null; state.switched = true; }
        switchTo(to, about, widgets, answer);
        return true;
      } catch (error) {
        console.warn('[agentic-flow] could not go on to', to, error);
        return false;
      } finally { state.handing = false; }
    }
    /**
     * A flow that ensures a project (GP-342) got one: the project picker's pick, or the agent's (agentic_flow_set_project).
     * The same flow opens about it in place and the conversation goes on (carried to the project's), its opening asking on.
     */
    async function setProject(projectId){
      projectId = text(projectId);
      if (state.closed || state.handing || !projectId || subject.project_id === projectId) return false;
      state.handing = true;
      try {
        let about = { project_id:projectId }, widgets = hostWidgets;
        // A document flow (GP-512): its host makes the draft on the project, then goes on about it here or opens it itself.
        const documentFlow = text(state.flow?.agent?.subject) === 'document';
        if (documentFlow || typeof options.onProjectPicked === 'function') {
          const given = typeof options.onProjectPicked === 'function' ? await options.onProjectPicked({ projectId, flowId, thread:text(state.thread?.id) }) : null;
          if (state.closed) return given === true;
          if (given === true) { state.handing = false; close({ quiet:true }); return true; }
          if (given && typeof given === 'object') {
            about = subjectOf(given.subject && typeof given.subject === 'object' ? given.subject : given);
            if (given.widgets && typeof given.widgets === 'object') widgets = { ...baseWidgets, ...given.widgets };
          } else if (documentFlow) return false;
        }
        const answer = await conversationOf(flowId, { ...about, ...inThread() });
        if (state.closed) return false;
        switchTo(flowId, about, widgets, answer);
        try { options.onProject?.(projectId); } catch (_) {}
        return true;
      } catch (error) {
        console.warn('[agentic-flow] could not go on with the project', projectId, error);
        return false;
      } finally { state.handing = false; }
    }
    // ---- Roll back to a message (GP-466): development tools audience; the server checks it again.
    function rollbackButtons(msgs){
      if (!msgs) return;
      const on = devTools() && !state.closed && !msgs.querySelector('.fma-typing');
      const bubbles = on ? [...msgs.querySelectorAll(':scope > .fma-msg[data-fma-mid]')] : [];
      const last = bubbles.at(-1);
      for (const bubble of msgs.querySelectorAll(':scope > .fma-msg[data-fmaf-rb]')) if (!bubbles.includes(bubble) || bubble === last) { bubble.querySelector(':scope > .fmaf-rb')?.remove(); bubble.removeAttribute('data-fmaf-rb'); bubble.classList.remove('fmaf-rb-on'); }
      for (const bubble of bubbles) {
        if (bubble === last || bubble.hasAttribute('data-fmaf-rb')) continue;
        bubble.setAttribute('data-fmaf-rb', '');
        const label = t('agentic_rollback', 'Roll back to here');
        bubble.insertAdjacentHTML('beforeend', `<button type="button" class="fmaf-rb" data-fmaf-rollback data-fmr-ignore title="${esc(label)}" aria-label="${esc(label)}"><span><i class="fas fa-rotate-left" aria-hidden="true"></i></span></button>`);
      }
    }
    // The dev console mounts after the page: its buttons come then.
    const devReady = () => { const msgs = msgsOf(); if (msgs) rollbackButtons(msgs); };
    root.addEventListener('fm:dev-console:ready', devReady);
    try { if (root.top !== root) root.top.addEventListener('fm:dev-console:ready', devReady); } catch (_) {}
    async function rollbackTo(button){
      const messageId = text(button.closest('[data-fma-mid]')?.dataset.fmaMid), threadId = text(state.thread?.id);
      if (!messageId || !threadId || state.closed || state.handing) return;
      const toast = (message, tone) => (root.Portal?.ui?.showToast || ((m) => console.info(m)))(message, tone);
      state.handing = true;
      button.classList.add('is-busy');
      try {
        const answer = await request(`organizations/${encodeURIComponent(orgId)}/agentic/${encodeURIComponent(flowId)}/rollback`, { method:'POST', body:{ thread_id:threadId, message_id:messageId } });
        if (state.closed) return;
        const opened = await conversationOf(flowId, { ...subject, continue_thread:threadId });
        if (state.closed) return;
        state.handing = false;
        switchTo(flowId, subject, hostWidgets, opened);
        const kept = Array.isArray(answer?.run?.kept) ? answer.run.kept.length : 0;
        toast(kept ? t('agentic_rolled_back_kept', 'Rolled back. {count} change(s) without an undo were kept.', { count:kept }) : t('agentic_rolled_back', 'Rolled back.'), kept ? 'warning' : 'success');
      } catch (error) {
        console.warn('[agentic-flow] could not roll back', error);
        toast(text(error?.message) || t('agentic_rollback_failed', 'This could not be rolled back.'), 'error');
      } finally { state.handing = false; button.classList.remove('is-busy'); }
    }

    function switchTo(to, about, widgets, answer){
      root.dispatchEvent(new CustomEvent('fm:agentic-flow:close', { detail:{ key, flowId } }));
      for (const entry of state.panes.values()) { try { entry.handle?.destroy?.(); } catch (_) {} entry.pane?.remove(); }
      try { state.assistant?.destroy?.(); } catch (_) {}
      host.replaceChildren(); workspace?.compose?.replaceChildren();
      Object.assign(state, { flow:null, thread:null, answer:null, opened:[], current:'', panes:new Map(), assistant:null, fresh:new Set(), failed:false, chained:state.chained + 1, turn:0, paneId:'' });
      tail?.remove(); tail = null; replySlot.replaceChildren(); syncToggle();
      flowId = to; subject = about; hostWidgets = widgets; key = keyOf(); loads = 0;
      frame.dataset.flow = flowId;
      waiting(t('agentic_loading', 'Opening…')); drawChips();
      // A phone shows the conversation: the next flow's opening leads.
      workspace?.showChat(true);
      first = Promise.resolve(answer);
      load(first);
      mountAgent();
    }

    function close({ quiet = false } = {}){
      if (state.closed) return;
      state.closed = true;
      root.removeEventListener('fm:agentic-flow:query', announce);
      root.removeEventListener('fm:dev-console:ready', devReady);
      try { if (root.top !== root) root.top.removeEventListener('fm:dev-console:ready', devReady); } catch (_) {}
      try { (typeof offEdit === 'function' ? offEdit : offEdit?.off)?.call?.(null); } catch (_) {}
      root.dispatchEvent(new CustomEvent('fm:agentic-flow:close', { detail:{ key, flowId } }));
      for (const entry of state.panes.values()) { try { entry.handle?.destroy?.(); } catch (_) {} }
      state.panes.clear();
      composeWatch?.disconnect(); leadWatch?.disconnect(); headWatch?.disconnect(); grew?.disconnect();
      if (phone) phoneOpened(false);
      const remove = () => {
        try { state.assistant?.destroy?.(); } catch (_) {}
        overlayModal?.unregister?.();
        outer.remove();
        if (overlay) document.body.classList.toggle('fmaf-overlay-open', !!document.querySelector('.fmaf-overlay'));
      };
      if (overlay && !quiet && !reduced()) { overlay.classList.add('is-closing'); overlay.classList.remove('is-open'); setTimeout(remove, 220); } else remove();
      if (container?.__fmAgenticFlow === api) delete container.__fmAgenticFlow;
      try { options.onClose?.(); } catch (_) {}
    }
    const api = {
      show:(id) => show(id, null, { reveal:true }), refresh, close:() => close(), back:() => back(), say:(message, context) => say(message, context), setProject, restart,
      get assistant(){ return state.assistant; },
      get flow(){ return state.flow; },
      get flowId(){ return flowId; },
      get opened(){ return [...state.opened]; },
      /** The conversation off (the widget takes the whole width) or on again (a headless opener's Agent button, GP-577). */
      setChatHidden(hidden){
        workspace?.setChatHidden?.(!!hidden); if (!hidden) { workspace?.showChat(true); setView('chat'); }
        // The card's back button stays in view: at the card's top while the agent is away. (The open layout's never moves.)
        if (!lead || canvas) return;
        (hidden ? cardHead : workspace.chat.parentElement).prepend(lead);
      },
      /** The height of the header row a widget draws itself (`ownHead`), with the gap under it: the agent starts below. */
      setHeadHeight(height){ if (canvas) workspace.element.style.setProperty('--fmaf-head-height', `${Math.round(height)}px`); },
      suggest,
      /** The tabs drawn again (a host widget's label changed, GP-599). */
      refreshTabs:() => drawChips(),
      get chatHidden(){ return workspace?.element?.dataset.chat === 'hidden'; },
      get current(){ return state.current; },
      element:frame
    };
    if (container) container.__fmAgenticFlow = api;
    if (modal) setTimeout(() => { if (!state.closed) frame.querySelector('.fmaf-close')?.focus(); }, 60);
    return api;
  }

  // `styles` (GP-604): the workspace's look for a frame drawn elsewhere (the assistant's large view uses `.fmaf`).
  root.FirstMateAgenticFlow = { version:VERSION, open, preload, registerSource, styles:injectStyles };
  for (const [name, definition] of Array.isArray(root.__fmAgenticSources) ? root.__fmAgenticSources : []) {
    try { registerSource(name, definition); } catch (error) { console.warn('[agentic-flow] widget source refused', name, error); }
  }
  root.__fmAgenticSources = { push:([name, definition]) => registerSource(name, definition) };
})(window);
