/* public/libraries/platform-assistant/platform-assistant.js
 * The global FirstMate AI assistant window: one chat in the shared workspace
 * opened from the top bar (closed by default). Talks to /v1/assistant via
 * window.AssistantAPI; renders markdown replies, "What changed" summaries,
 * and navigation chips that open projects or portal tabs.
 *
 * Navigation: one main thread (where scheduled agents report), collapsible
 * Agents and Side chats sections, search at the bottom. Opening an agent
 * shows its configuration with a small chat for changing it. In the full
 * workspace, panels (charts, metrics, tables) sit on a dashboard beside the
 * conversation (on the right unless the person moves them), with the
 * composer under the conversation.
 *
 * Two ways to call the assistant in (GP-311): the tray (open / openFull, the
 * window beside the app, aware of where the person is), or a workspace
 * (PlatformAssistant.mountWorkspace): the conversation on one side and the
 * thing it works on on the other, in a modal, an app or anywhere.
 */
(function(){
  'use strict';
  if (!window.Portal || window.PlatformAssistant) return;

  // An agentic flow the assistant starts (GP-342, agentic_flow_start: "order a report"), opened over the page.
  const agenticScriptUrl = new URL('../flows/agentic.js?v=20261229-gp746j', document.currentScript?.src || new URL('/libraries/platform-assistant/platform-assistant.js', location.href)).href;
  let agenticScriptLoading;
  // The flow editor the large view shows a workflow in (global-assistant.md "Large view"), loaded on first use.
  const flowsScriptBase = new URL('../flows/', document.currentScript?.src || new URL('/libraries/platform-assistant/platform-assistant.js', location.href)).href;

  // The agent navigator (docs/architecture/agent-navigation.md) lives in the portal's top window; a project window's
  // assistant uses that one. Loaded on first use where the page did not include it.
  const navigatorScriptUrl = new URL('../navigation/platform-navigator.js', document.currentScript?.src || new URL('/libraries/platform-assistant/platform-assistant.js', location.href)).href;
  let navigatorLoading;
  function navigatorNow(){
    if (window.PlatformNavigator) return window.PlatformNavigator;
    try { if (window.top !== window && window.top.PlatformNavigator) return window.top.PlatformNavigator; } catch (_) {}
    return null;
  }
  // A draft into the reply box, the calling panel ready to dial (GP-748): loaded with the first reply that has one.
  const commsRendersUrl = new URL('./comms-renders.js?v=20261228-gp748', document.currentScript?.src || new URL('/libraries/platform-assistant/platform-assistant.js', location.href)).href;
  let commsRendersLoading;
  function ensureCommsRenders(){
    if (window.PlatformCommsRenders) return Promise.resolve(window.PlatformCommsRenders);
    return commsRendersLoading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script'); script.src = commsRendersUrl;
      script.onload = () => resolve(window.PlatformCommsRenders);
      script.onerror = () => { commsRendersLoading = null; script.remove(); reject(new Error('Could not load Communications.')); };
      document.head.append(script);
    });
  }
  async function ensureNavigator(){
    const ready = navigatorNow();
    if (ready) return ready;
    let host = window;
    try { if (window.top !== window && window.top.Portal) host = window.top; } catch (_) {}
    // The portal includes the navigator with defer: wait for it rather than run the file a second time (GP-449),
    // and share the tag another document's assistant already added.
    if (host.document.readyState === 'loading') await new Promise((resolve) => host.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    if (navigatorNow()) return navigatorNow();
    await (navigatorLoading ||= new Promise((resolve, reject) => {
      const pending = host.document.querySelector('script[data-platform-navigator]');
      if (pending) {
        pending.addEventListener('load', resolve, { once: true });
        pending.addEventListener('error', () => { navigatorLoading = null; reject(new Error('Could not load navigation.')); }, { once: true });
        return;
      }
      const script = host.document.createElement('script'); script.src = navigatorScriptUrl;
      script.dataset.platformNavigator = '';
      script.onload = resolve;
      script.onerror = () => { navigatorLoading = null; script.remove(); reject(new Error('Could not load navigation.')); };
      host.document.head.append(script);
    }));
    return navigatorNow();
  }
  if (!navigatorNow()) setTimeout(() => { void ensureNavigator().catch(() => {}); }, 0);

  let stopActiveVoice = null;
  // A soft pop when a message pops in (surface.intro, GP-304): one short rising tone, quiet.
  let popAudio = null;
  function playPop(){
    try {
      if (document.visibilityState === 'hidden') return;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      popAudio ||= new AudioContextClass();
      if (popAudio.state === 'suspended') popAudio.resume().catch(() => {});
      const now = popAudio.currentTime, tone = popAudio.createOscillator(), gain = popAudio.createGain();
      tone.type = 'sine';
      tone.frequency.setValueAtTime(540, now);
      tone.frequency.exponentialRampToValueAtTime(1150, now + 0.07);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
      tone.connect(gain); gain.connect(popAudio.destination);
      tone.start(now); tone.stop(now + 0.18);
    } catch (_) {}
  }
  // The one drag divider between a conversation and what it works on (the full-screen board and every workspace, GP-311):
  // invisible until hovered, dragged or focused. `percent` is measured from the side `fromRight()` says; arrows step 3 %.
  function bindSplit(split, { area, percent, set, commit, fromRight = () => false }){
    split.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      event.preventDefault();
      split.setPointerCapture?.(event.pointerId);
      split.classList.add('dragging');
      const bounds = area().getBoundingClientRect();
      const move = (moveEvent) => {
        const share = ((moveEvent.clientX - bounds.left) / Math.max(1, bounds.width)) * 100;
        set(fromRight() ? 100 - share : share);
      };
      const stop = () => {
        split.classList.remove('dragging');
        split.removeEventListener('pointermove', move);
        commit();
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', stop, { once:true });
      split.addEventListener('pointercancel', stop, { once:true });
    });
    split.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const grow = (event.key === 'ArrowRight') !== fromRight();
      set(percent() + (grow ? 3 : -3));
      commit();
    });
  }

  // ── The workspace: a conversation beside the thing it works on (GP-311) ──
  // The standard "idealized" agent layout: the chat on one side with its composer under it, the content on the other,
  // told apart by room, not a line (only the drag divider shows, on hover). Hosts keep their own header and tabs above it.
  function injectWorkspaceCss(doc){
    if (doc.getElementById('fm-assistant-workspace-css')) return;
    const style = doc.createElement('style');
    style.id = 'fm-assistant-workspace-css';
    style.textContent = `
      .fma-ws{--fma-ws-chat:32%;--fma-ws-gap:24px;--fma-ws-chat-min:300px;--fma-ws-chat-max:60%;--fma-ws-chat-col:clamp(var(--fma-ws-chat-min),var(--fma-ws-chat),var(--fma-ws-chat-max));flex:1;min-width:0;min-height:0;height:100%;box-sizing:border-box;display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:var(--fma-ws-chat-col) var(--fma-ws-gap) minmax(0,1fr);grid-template-areas:"chat split content";transition:grid-template-columns .28s cubic-bezier(.2,.8,.25,1);}
      .fma-ws[data-side=right]{grid-template-columns:minmax(0,1fr) var(--fma-ws-gap) var(--fma-ws-chat-col);grid-template-areas:"content split chat";}
      .fma-ws.fma-ws-resizing{transition:none;}
      /* Nothing to show yet (GP-349): the conversation alone, a little wider and centred; it slides to its side when content comes. */
      @media(min-width:901px){
        .fma-ws[data-content=empty]:not([data-chat=hidden]){grid-template-columns:100% 0px minmax(0,1fr);}
        .fma-ws[data-content=empty][data-side=right]:not([data-chat=hidden]){grid-template-columns:minmax(0,1fr) 0px 100%;}
        .fma-ws[data-content=empty]:not([data-chat=hidden]) .fma-ws-chat{padding-inline:max(0px,calc((100% - 760px) / 2));}
        .fma-ws[data-content=empty]:not([data-chat=hidden]) .fma-ws-content,.fma-ws[data-content=empty]:not([data-chat=hidden])>.fma-split{visibility:hidden;}
      }
      .fma-ws-chat{transition:padding-inline .28s cubic-bezier(.2,.8,.25,1);}
      .fma-ws.fma-ws-resizing .fma-ws-chat{transition:none;}
      .fma-ws[data-chat=hidden]{grid-template-columns:0 0 minmax(0,1fr);}
      .fma-ws[data-chat=hidden][data-side=right]{grid-template-columns:minmax(0,1fr) 0 0;}
      .fma-ws-chat{grid-area:chat;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;}
      .fma-ws[data-chat=hidden] .fma-ws-split{visibility:hidden;}
      /* Closing (and opening) it slides it out past its own edge at its full width while the content takes the room. */
      .fma-ws[data-chat=hidden] .fma-ws-chat{visibility:hidden;opacity:0;transition:visibility 0s .28s,opacity .2s ease;}
      .fma-ws:is([data-chat-sliding],[data-chat=hidden]){overflow:clip;}
      .fma-ws[data-chat-sliding]:not([data-chat=hidden]) .fma-ws-chat{transition:opacity .28s ease;}
      @media(prefers-reduced-motion:reduce){.fma-ws,.fma-ws .fma-ws-chat,.fma-ws[data-chat=hidden] .fma-ws-chat{transition:none;}}
      .fma-ws-agent{flex:1;min-height:0;display:flex;flex-direction:column;}
      .fma-ws-agent>*{flex:1;min-height:0;}
      .fma-ws-compose{flex:0 0 auto;display:flex;min-width:0;}
      .fma-ws-compose:empty{display:none;}
      .fma-ws-compose>.fma-composer{width:100%;}
      .fma-ws-content{grid-area:content;min-width:0;min-height:0;overflow:auto;}
      .fma-ws>.fma-split{grid-area:split;display:block;flex:none;width:auto;margin:0;}
      .fma-ws>.fma-split:before{left:calc(50% - 1px);}
      .fma-ws[data-resizable=false]>.fma-split{pointer-events:none;}
      @media(max-width:900px){
        .fma-ws,.fma-ws[data-side=right],.fma-ws[data-chat=hidden]{grid-template-columns:minmax(0,1fr);grid-template-areas:"pane";}
        .fma-ws-chat,.fma-ws-content{grid-area:pane;}
        .fma-ws>.fma-split{display:none;}
        .fma-ws:not([data-pane=chat]) .fma-ws-chat,.fma-ws[data-chat=hidden] .fma-ws-chat,.fma-ws[data-pane=chat]:not([data-chat=hidden]) .fma-ws-content{display:none;}
      }
    `;
    (doc.head || doc.documentElement).appendChild(style);
  }

  /**
   * PlatformAssistant.workspace(container, options) draws the layout; .mount(surfaceOptions) puts the assistant in it.
   *   side: 'left' (default) | 'right'      which side the conversation is on
   *   content: Element                      moved into the content side (or fill `.content` yourself)
   *   chatWidth: 32                          the conversation's share of the width, in percent
   *   resizable: true                        the hover divider can be dragged; widthKey remembers the width per person
   *   composer: 'under' (default) | 'inside' the composer under the conversation, or in the assistant's own place
   *   chatOnSend: true                       on a phone (one side at a time) sending shows the conversation
   * Returns { element, chat, compose, content, setSide, showChat, setChatHidden, setContentEmpty, mount, surface, destroy }.
   */
  function createWorkspace(container, options = {}){
    if (!container) throw new Error('A container is required.');
    const doc = container.ownerDocument || document;
    injectWorkspaceCss(doc);
    const element = doc.createElement('div');
    element.className = 'fma-ws';
    element.dataset.side = options.side === 'right' ? 'right' : 'left';
    element.dataset.pane = 'content';
    element.dataset.resizable = String(options.resizable !== false);
    element.innerHTML = `<aside class="fma-ws-chat" aria-label="${String(options.label || 'Assistant').replace(/[&<>"]/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[ch]))}"><div class="fma-ws-agent"></div><div class="fma-ws-compose"></div></aside><div class="fma-split" role="separator" aria-orientation="vertical" aria-label="Resize the conversation" tabindex="0"></div><div class="fma-ws-content"></div>`;
    const chat = element.querySelector('.fma-ws-agent'), compose = element.querySelector('.fma-ws-compose'), content = element.querySelector('.fma-ws-content');
    if (options.className) element.classList.add(...String(options.className).split(/\s+/).filter(Boolean));
    if (options.content) content.append(options.content);
    let widthKey = String(options.widthKey || '').trim();
    let width = Number(options.chatWidth) || 32;
    if (widthKey) { try { const saved = Number(JSON.parse(localStorage.getItem(`fma:ws:${widthKey}`))); if (saved) width = saved; } catch (_) {} }
    const setWidth = (percent) => { width = Math.round(Math.min(65, Math.max(20, percent)) * 10) / 10; element.style.setProperty('--fma-ws-chat', `${width}%`); };
    setWidth(width);
    bindSplit(element.querySelector('.fma-split'), {
      area:() => element, percent:() => width, fromRight:() => element.dataset.side === 'right',
      set:(percent) => { if (element.dataset.resizable === 'false') return; element.classList.add('fma-ws-resizing'); setWidth(percent); },
      commit:() => { element.classList.remove('fma-ws-resizing'); if (widthKey) { try { localStorage.setItem(`fma:ws:${widthKey}`, JSON.stringify(width)); } catch (_) {} } }
    });
    container.append(element);
    let slideWidth = 0, slideTimer = 0;
    const layout = {
      element, chat, compose, content, surface:null,
      setSide(side){ element.dataset.side = side === 'right' ? 'right' : 'left'; },
      /** On a phone the workspace shows one side at a time: the conversation (true) or the content. */
      showChat(show = true){ element.dataset.pane = show ? 'chat' : 'content'; },
      isChatShown(){ return element.dataset.pane === 'chat'; },
      /** No conversation at all (the assistant is off), or the person closed it: the content takes the whole width. */
      setChatHidden(hidden){
        if (!!hidden === (element.dataset.chat === 'hidden')) return;
        const column = element.querySelector('.fma-ws-chat');
        const width = hidden ? column.offsetWidth : slideWidth;
        clearTimeout(slideTimer);
        // Kept at its width and held by its inner edge, so it moves as one piece and nothing in it wraps on the way.
        if (width) { slideWidth = width; column.style.width = `${width}px`; column.style.justifySelf = element.dataset.side === 'right' ? 'start' : 'end'; element.dataset.chatSliding = ''; }
        if (hidden) element.dataset.chat = 'hidden'; else delete element.dataset.chat;
        slideTimer = setTimeout(() => { delete element.dataset.chatSliding; if (element.dataset.chat !== 'hidden') { column.style.width = ''; column.style.justifySelf = ''; } }, 320);
      },
      /** Another width for the conversation, with its own remembered drag, for content that needs more or less room (GP-770). */
      useWidth(key, percent){
        widthKey = String(key || '').trim();
        let next = Number(percent) || 32;
        try { next = Number(JSON.parse(localStorage.getItem(`fma:ws:${widthKey}`))) || next; } catch (_) {}
        setWidth(next);
      },
      /** Nothing on the content side yet: the conversation sits centred until there is (GP-349). */
      setContentEmpty(empty){ if (empty) element.dataset.content = 'empty'; else delete element.dataset.content; },
      mount(surfaceOptions = {}){
        const { onTurn } = surfaceOptions;
        layout.surface = window.PlatformAssistant.mountSurface(chat, {
          ...surfaceOptions,
          ...(options.composer === 'inside' || surfaceOptions.composerHost ? {} : { composerHost:compose }),
          onTurn:(phase, ...rest) => { if (phase === 'sent' && options.chatOnSend !== false) layout.showChat(true); return onTurn?.(phase, ...rest); }
        });
        return layout.surface;
      },
      destroy(){ try { layout.surface?.destroy?.(); } catch (_) {} element.remove(); }
    };
    return layout;
  }

  // ── The docked assistant (GP-338, docs/architecture/assistant-dock.md) ──
  // With the organization's platform.assistant_side at "left" or "right", the top bar's assistant is not a window: it is
  // a column of the page itself, under the open app's header (`[data-app-header]`), on that side. The app's content below
  // the header moves across to make room; the header stays where it is. There is no edge: the column takes the
  // background it sits on (grey or white) and only a resize bar shows on hover. Over a map (`data-fma-dock-edge="fade"`
  // in the app) the column fades into the content over 40px instead. Each app says whether the assistant opens with it
  // (`dock.setDefault`, or a host's `openByDefault`); a person's own open or close is kept per app. An app that draws
  // the assistant in its own workspace (Stats) registers as a host: the top bar button opens that one there, and the
  // docked column stays out of its way. "tray" (the default) is the classic window, unchanged.
  const DOCK_WIDTH_KEY = 'fma:dock:width';
  const dockHosts = new Map();
  const dockDefaults = new Map();
  let dockSideOverride = '';
  let dockWindow = null;
  // The page's assistant out of its column, in its own window (the large view, GP-678): that window's mode, else ''.
  let dockAway = '';
  // A preview in this browser only (the dev console's Assistant section, GP-338): placement and the window tray, over
  // whatever the organization's settings say, so the two can be compared live. Nothing is saved for anyone else.
  const DOCK_PREVIEW_KEY = 'fma:dock:preview';
  function dockPreview(){ try { const value = JSON.parse(localStorage.getItem(DOCK_PREVIEW_KEY) || 'null'); return value && typeof value === 'object' ? value : {}; } catch (_) { return {}; } }
  function dockCapabilitySide(){
    const preview = dockPreview().side;
    if (['tray', 'left', 'right'].includes(preview)) return preview;
    try {
      const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
      if (!capabilities?.current?.()) return 'tray';
      const value = String(capabilities.value?.('platform.assistant_side', 'tray') || 'tray');
      return value === 'left' || value === 'right' ? value : 'tray';
    } catch (_) { return 'tray'; }
  }
  function dockSide(){ return dockSideOverride || dockCapabilitySide(); }
  function dockPage(){
    try { if (window.top !== window) return false; } catch (_) { return false; }
    return !!document.getElementById('mainPanels') && !window.matchMedia?.('(max-width: 900px)')?.matches;
  }
  function dockEnabled(){ return dockSide() !== 'tray' && dockPage(); }
  function dockActivePanel(){ return document.querySelector('#mainPanels > .fm-tabpanel.active'); }
  function dockTabId(panel = dockActivePanel()){ return String(panel?.id || '').replace(/^tab_/, ''); }
  function dockHostFor(panel = dockActivePanel()){
    if (!panel) return null;
    for (const [element, host] of dockHosts) { if (element.isConnected && panel.contains(element)) return host; if (!element.isConnected) dockHosts.delete(element); }
    return null;
  }
  // A view inside an app that opens the assistant itself (`dock.setView`, GP-732): the app's open view by its tab id. While
  // it is open, opening or closing the assistant is kept for that view, apart from the rest of the app.
  const dockViews = new Map();
  // The view that opened the assistant, until the person uses or closes it: leaving that view closes it again.
  let dockViewOpened = '';
  // The assistant is showing the person the way: it comes along into the apps it opens, whatever they say about it.
  let showingTheWay = 0;
  function dockKey(tab){ const view = dockViews.get(tab); return view?.open && view.id ? `${tab}:${view.id}` : tab; }
  function dockSays(tab){ return dockDefaults.has(tab) || dockKey(tab) !== tab; }
  function dockRemembered(tab){ try { const value = localStorage.getItem(`fma:dock:open:${dockKey(tab)}`); return value === null ? null : value === '1'; } catch (_) { return null; } }
  function dockRemember(tab, open){ if (!tab) return; dockViewOpened = ''; try { localStorage.setItem(`fma:dock:open:${dockKey(tab)}`, open ? '1' : '0'); } catch (_) {} }
  function dockWantsOpen(tab){ const remembered = dockRemembered(tab); return remembered === null ? dockKey(tab) !== tab || dockDefaults.get(tab) === true : remembered; }
  function dockOpaqueBackground(element){
    const view = element?.ownerDocument?.defaultView || window;
    // The assistant's own text follows the colour scheme, so in dark it never takes the white of a page that does not.
    const dark = (element?.ownerDocument || document).documentElement.dataset.fmTheme === 'dark';
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const color = view.getComputedStyle(node).backgroundColor;
      // A see-through colour (a 22% white wash) is not the background people see: keep looking further out.
      const alpha = /^rgba\(/.test(color) ? Number(color.replace(/^rgba\(|\)$/g, '').split(',')[3]) : 1;
      if (color && color !== 'transparent' && alpha >= 0.9) return dark && Math.min(...color.match(/\d+/g).slice(0, 3).map(Number)) > 160 ? 'var(--fm-surface,#fff)' : color;
    }
    return 'var(--fm-surface,#fff)';
  }
  function syncDockButton(){
    const button = document.getElementById('platformAssistantBtn');
    if (!button) return;
    const host = dockEnabled() ? dockHostFor() : null;
    const open = !!(host ? host.isOpen?.() : dockWindow?.state.visible || (dockAway && dockAway !== 'minimized'));
    button.setAttribute('aria-pressed', String(dockEnabled() && open));
  }
  function announceDock(reason){
    syncDockButton();
    window.dispatchEvent(new CustomEvent('fm:assistant:dock', { detail:{ side:dockSide(), enabled:dockEnabled(), reason } }));
  }
  function injectDockCss(doc = document){
    if (doc.getElementById('fm-assistant-dock-css')) return;
    const style = doc.createElement('style');
    style.id = 'fm-assistant-dock-css';
    style.textContent = `
      /* A column of the page (GP-651): over the content it sits beside (it comes after the panels), under anything the app
         lays over that content with a z-index of its own (a dropdown, a menu, a popover), so a menu opened next to it is
         never drawn underneath it. Over a map it floats above the map's own layers. */
      .fma-drawer.fma-docked{position:absolute;z-index:0;box-sizing:border-box;background:var(--fma-dock-bg,var(--fm-surface,#fff));border:0;border-radius:0;box-shadow:none;padding:4px 0 0;transition:left .34s cubic-bezier(.22,1,.36,1),width .34s cubic-bezier(.22,1,.36,1),top .2s ease,height .2s ease,opacity .22s ease,transform .26s cubic-bezier(.22,1,.36,1);}
      /* Opening and closing (GP-348): it fades and slides in from its side, and out the same way. */
      .fma-drawer.fma-docked.fma-dock-away{opacity:0;transform:translateX(-14px);pointer-events:none;}
      .fma-drawer.fma-docked.fma-dock-away[data-side=right]{transform:translateX(14px);}
      .fma-drawer.fma-docked.fma-dock-resizing{transition:none;}
      .fma-drawer.fma-docked[data-side=left]{padding-left:4px;}
      .fma-drawer.fma-docked[data-side=right]{padding-right:4px;}
      .fma-drawer.fma-docked .fma-head{border-bottom:0;background:transparent;padding:4px 6px;}
      /* No title, threads or close bar (GP-348): the top bar's button opens and closes it. A voice call keeps its controls. */
      .fma-drawer.fma-docked:not([data-voice=true]) .fma-head{display:none;}
      .fma-drawer.fma-docked .fma-composer{padding-bottom:4px;}
      /* The column takes the page's background, so the assistant's bubbles are white to stand off it. */
      .fma-drawer.fma-docked .fma-msg.assistant{background:var(--fm-elevated,#fff);box-shadow:0 0 0 1px rgba(16,24,40,.07),0 1px 2px rgba(16,24,40,.04);}
      .fma-drawer.fma-docked .fma-body,.fma-drawer.fma-docked .fma-content,.fma-drawer.fma-docked .fma-main,.fma-drawer.fma-docked .fma-stage,.fma-drawer.fma-docked .fma-msgs,.fma-drawer.fma-docked .fma-composer{background:transparent;}
      .fma-drawer.fma-docked .fma-sidebar{background:var(--fma-dock-bg,var(--fm-surface,#fff));}
      .fma-dock-split{position:absolute;top:0;bottom:0;width:12px;cursor:col-resize;touch-action:none;z-index:3;}
      .fma-drawer[data-side=left] .fma-dock-split{right:-14px;}
      .fma-drawer[data-side=right] .fma-dock-split{left:-14px;}
      .fma-dock-split:before{content:'';position:absolute;top:12px;bottom:12px;left:5px;width:2px;border-radius:2px;background:transparent;transition:background-color .16s ease;}
      .fma-dock-split:hover:before,.fma-dock-split:focus-visible:before,.fma-dock-split.dragging:before{background:#98a2b3;}
      .fma-dock-split:focus{outline:none;}
      /* Over a map or a picture: no line, the column fades into the content over 40px. */
      .fma-drawer.fma-docked[data-edge=fade]:after{content:'';position:absolute;top:0;bottom:0;width:40px;pointer-events:none;}
      .fma-drawer.fma-docked[data-edge=fade][data-side=left]:after{left:100%;background:linear-gradient(to right,var(--fma-dock-bg,var(--fm-surface,#fff)),transparent);}
      .fma-drawer.fma-docked[data-edge=fade][data-side=right]:after{right:100%;background:linear-gradient(to left,var(--fma-dock-bg,var(--fm-surface,#fff)),transparent);}
      .fma-drawer.fma-docked[data-edge=fade] .fma-dock-split{display:none;}
      /* Over the projects map and Canvassing (data-fma-dock-edge=float, GP-348, GP-809): a rounded, see-through panel like the map's own tray. */
      .fma-drawer.fma-docked[data-edge=float]{background:color-mix(in srgb,var(--fm-surface-3,#f2f4f7) 86%,transparent);-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);border-radius:16px;box-shadow:0 18px 44px rgba(15,23,42,.18),0 0 0 1px rgba(15,23,42,.07);overflow:hidden;padding:4px 0 4px;--fma-dock-bg:var(--fm-surface-3,#f2f4f7);}
      .fma-drawer.fma-docked:is([data-edge=float],[data-edge=fade]){z-index:60;}
      .fma-drawer.fma-docked[data-edge=float] .fma-composer{border-top:0;}
      .fma-drawer.fma-docked[data-edge=float] .fma-dock-split{display:none;}
      [data-fma-docked]{box-sizing:border-box;}
      [data-fma-dock-push]{transition:margin .34s cubic-bezier(.22,1,.36,1),padding .34s cubic-bezier(.22,1,.36,1);}
      /* A window's agent inside its open tab (project, contact; GP-338): the tray's panel is the column, the agent in it. */
      .fma-dock-col{position:absolute;z-index:60;box-sizing:border-box;display:flex;flex-direction:column;min-height:0;background:var(--fma-dock-bg,var(--fm-surface,#fff));transition:left .34s cubic-bezier(.22,1,.36,1),width .34s cubic-bezier(.22,1,.36,1),top .2s ease,height .2s ease,opacity .22s ease,transform .26s cubic-bezier(.22,1,.36,1);}
      .fma-dock-col.fma-dock-away{opacity:0;transform:translateX(14px);pointer-events:none;}
      .fma-dock-col.fma-dock-away[data-side=left]{transform:translateX(-14px);}
      .fma-dock-col.fma-dock-resizing{transition:none;}
      :is(.fma-dock-col,.fma-drawer.fma-docked)[data-fma-dock-covered]{opacity:0;visibility:hidden;pointer-events:none;transition:opacity .16s ease,visibility 0s linear .16s;}
      .fma-dock-col>.fma-drawer,.fma-dock-col .fma-drawer.fma-embedded{flex:1;min-height:0;background:transparent;}
      .fma-dock-col .fma-head{border-bottom:0;background:transparent;}
      /* As the page's column (GP-348): no title, threads, pin or close bar; the window's Agent button opens and closes it. */
      .fma-dock-col .fma-drawer:not([data-voice=true]) .fma-head{display:none;}
      .fma-dock-col{padding:4px 4px 0 0;}
      .fma-dock-col .fma-composer{padding-bottom:4px;}
      /* One set of suggestions: while the greeting's questions show, the tab's suggested questions wait. */
      :is(.fma-dock-col .fma-drawer,.fma-drawer.fma-docked)[data-fma-opener-shown] .gx-faqs-wrap{display:none!important;}
      /* A long question wraps, left-aligned like the rest of the conversation. */
      :is(.fma-dock-col,.fma-drawer.fma-docked) .fma-opener-replies .fma-action{text-align:left;}
      .fma-dock-col .fma-body,.fma-dock-col .fma-content,.fma-dock-col .fma-main,.fma-dock-col .fma-stage,.fma-dock-col .fma-msgs,.fma-dock-col .fma-composer{background:transparent;}
      .fma-dock-col .fma-sidebar{background:var(--fma-dock-bg,var(--fm-surface,#fff));}
      .fma-dock-col .fma-msg.assistant{background:var(--fm-elevated,#fff);box-shadow:0 0 0 1px rgba(16,24,40,.07),0 1px 2px rgba(16,24,40,.04);}
      .fma-dock-col[data-side=left]>.fma-dock-split{right:-14px;}
      .fma-dock-col[data-side=right]>.fma-dock-split{left:-14px;}
      .fma-dock-col[data-edge=fade]:after{content:'';position:absolute;top:0;bottom:0;width:40px;pointer-events:none;}
      .fma-dock-col[data-edge=fade][data-side=left]:after{left:100%;background:linear-gradient(to right,var(--fma-dock-bg,var(--fm-surface,#fff)),transparent);}
      .fma-dock-col[data-edge=fade][data-side=right]:after{right:100%;background:linear-gradient(to left,var(--fma-dock-bg,var(--fm-surface,#fff)),transparent);}
      .fma-dock-col[data-edge=fade]>.fma-dock-split,.fma-dock-col[data-edge=float]>.fma-dock-split{display:none;}
      .fma-dock-col[data-edge=float]{background:color-mix(in srgb,var(--fm-surface-3,#f2f4f7) 86%,transparent);-webkit-backdrop-filter:blur(16px) saturate(1.3);backdrop-filter:blur(16px) saturate(1.3);border-radius:16px;box-shadow:0 18px 44px rgba(15,23,42,.18),0 0 0 1px rgba(15,23,42,.07);overflow:hidden;--fma-dock-bg:var(--fm-surface-3,#f2f4f7);}
      @media (prefers-reduced-motion:reduce){.fma-drawer.fma-docked,.fma-dock-col,[data-fma-dock-push]{transition:none;}}
    `;
    (doc.head || doc.documentElement).appendChild(style);
  }

  /**
   * The docked column engine (GP-338): puts `drawer` beside the content of `panel()`, under its app header, inside
   * `host`, and moves that content across; `bounds()` is the scrolling area it lives in. The page's assistant uses it
   * (createDockWindow), and so do project and contact windows (PlatformAssistant.dock.inline), where the agent opens
   * inside the open tab instead of a tray. options: { host, bounds(), panel() (null: nothing to dock beside), side(),
   * widthKey, className, onPlaced(), removeOnDestroy }.
   */
  function createInlineDock(drawer, options){
    const host = options.host, doc = host.ownerDocument || document, view = doc.defaultView || window;
    const getComputedStyle = (element) => view.getComputedStyle(element);
    const dockActivePanel = () => options.panel?.() || null;
    const dockSide = () => options.side?.() === 'left' ? 'left' : 'right';
    const syncDockButton = () => { try { options.onPlaced?.(); } catch (_) {} };
    const DOCK_WIDTH_KEY = options.widthKey || 'fma:dock:width';
    injectDockCss(doc);
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    drawer.classList.add(options.className || 'fma-docked');
    drawer.dataset.window = 'docked';
    drawer.classList.add('fma-dock-away');
    let visible = false, width = Number(options.width) || 400, frame = 0, hideTimer = 0;
    // Where the column was last placed, in page coordinates: where it is going, not where an animation has it (GP-570).
    let placed = null;
    try { const saved = Number(localStorage.getItem(DOCK_WIDTH_KEY)); if (saved >= 280) width = saved; } catch (_) {}
    const split = doc.createElement('div');
    split.className = 'fma-dock-split'; split.tabIndex = 0;
    split.setAttribute('role', 'separator'); split.setAttribute('aria-orientation', 'vertical'); split.setAttribute('aria-label', 'Resize the assistant');
    drawer.append(split);
    const maxWidth = () => Math.max(300, (options.bounds?.()?.clientWidth || 1200) * 0.6);
    const setWidth = (next) => { width = Math.round(Math.min(maxWidth(), Math.max(280, next))); };
    split.addEventListener('pointerdown', (event) => {
      if (event.button) return;
      event.preventDefault();
      split.setPointerCapture?.(event.pointerId);
      split.classList.add('dragging'); drawer.classList.add('fma-dock-resizing');
      const startX = event.clientX, startWidth = width, left = drawer.dataset.side !== 'right';
      const move = (moveEvent) => { setWidth(startWidth + (left ? 1 : -1) * (moveEvent.clientX - startX)); place(); };
      const stop = () => {
        split.classList.remove('dragging'); drawer.classList.remove('fma-dock-resizing');
        split.removeEventListener('pointermove', move);
        try { localStorage.setItem(DOCK_WIDTH_KEY, String(width)); } catch (_) {}
      };
      split.addEventListener('pointermove', move);
      split.addEventListener('pointerup', stop, { once:true });
      split.addEventListener('pointercancel', stop, { once:true });
    });
    split.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      setWidth(width + ((event.key === 'ArrowRight') === (drawer.dataset.side !== 'right') ? 24 : -24));
      place();
      try { localStorage.setItem(DOCK_WIDTH_KEY, String(width)); } catch (_) {}
    });

    // What the column pushed across, with what each element had before: the content below the app's header moves by the
    // column's width (a margin on each thing after the header, at every level up to the panel); the header stays. A
    // panel with no header moves as a whole (padding).
    const pushedElements = new Map();
    let pushedPanel = null, pushedSide = '';
    const GAP = 16;
    function restore(element){
      const saved = pushedElements.get(element);
      if (!saved) return;
      element.style.removeProperty(saved.property);
      if (saved.inline) element.style.setProperty(saved.property, saved.inline[0], saved.inline[1]);
      pushedElements.delete(element);
      // The content slides back as it slid over: the transition stays until it has run.
      view.setTimeout(() => { if (!pushedElements.has(element)) element.removeAttribute('data-fma-dock-push'); }, 420);
    }
    let floated = null;
    function unfloat(){
      if (!floated) return;
      floated.style.removeProperty('--fma-dock-inset-left'); floated.style.removeProperty('--fma-dock-inset-right');
      floated = null;
    }
    function release(){
      unfloat();
      for (const element of [...pushedElements.keys()]) restore(element);
      pushedPanel?.removeAttribute('data-fma-docked');
      pushedPanel = null; pushedSide = '';
    }
    // Without a marked header, a window (options.guessHeader) takes the row at the top of the tab that holds its title:
    // a heading, the app header slot, or a box named a title, head or toolbar (project tabs mark no header), grown to the
    // outermost short, wide row around it.
    const HEADER_WORDS = new Set(['title', 'head', 'header', 'heading', 'toolbar']);
    const namedLikeHeader = (element) => /^H[1-3]$/.test(element.tagName) || element.getAttribute('role') === 'heading' || element.classList.contains('fm-slot-app_header')
      || [...element.classList].some((name) => name.toLowerCase().split(/[-_]/).some((word) => HEADER_WORDS.has(word)));
    function guessedHeader(panel){
      const box = panel.getBoundingClientRect();
      const top = box.top + (parseFloat(getComputedStyle(panel).paddingTop) || 0);
      for (const candidate of panel.querySelectorAll('h1,h2,h3,[role=heading],app-slot,[class*=title],[class*=head],[class*=toolbar],[class*=Title],[class*=Head]')) {
        if (drawer.contains(candidate) || !namedLikeHeader(candidate) || !candidate.getClientRects().length) continue;
        const rect = candidate.getBoundingClientRect();
        if (!rect.height || rect.top > top + 90 || rect.height > 140) continue;
        let row = candidate;
        for (let parent = row.parentElement; parent && parent !== panel; parent = parent.parentElement) {
          const r = parent.getBoundingClientRect();
          if (r.height > 140 || r.top > top + 90) break;
          row = parent;
        }
        // A tab's header starts at its left edge and runs most of the way across (not one card's title, Overview).
        const rowBox = row.getBoundingClientRect(), left = box.left + (parseFloat(getComputedStyle(panel).paddingLeft) || 0);
        if (rowBox.width >= box.width * 0.6 && rowBox.left <= left + 48) return row;
      }
      return null;
    }
    function appHeader(panel){
      const header = [...panel.querySelectorAll('[data-app-header]')].find((element) => !drawer.contains(element) && (element.getClientRects().length || element.parentElement?.getClientRects().length));
      if (!header) return options.guessHeader ? guessedHeader(panel) : null;
      // A header drawn as its children only (display:contents, the projects map's floating bar) is its box's.
      let box = header;
      while (box && box !== panel && !(box.getClientRects().length && box.getBoundingClientRect().height > 0)) box = box.parentElement;
      return box && box !== panel ? box : null;
    }
    function targetsOf(panel, header, near){
      // No header: the whole panel moves over (padding), and so does anything laid out over it (absolute, inset 0).
      if (!header) return [[panel, 'padding'], ...[...panel.children].filter((child) => child !== drawer && getComputedStyle(child).position === 'absolute' && child.getClientRects().length).map((child) => [child, 'margin'])];
      return besideOnly(headerSiblings(header, panel), near);
    }
    // Siblings side by side (a calendar and its To place column, GP-504): only the one on the column's side moves, and
    // the rest of the row makes room as it does; pushing each of them would take the column's width again from each.
    function besideOnly(list, near){
      const boxes = new Map(list.map(([element]) => [element, element.getBoundingClientRect()]));
      return list.filter(([element]) => {
        const box = boxes.get(element);
        return !list.some(([other]) => {
          if (other === element || other.parentElement !== element.parentElement) return false;
          const o = boxes.get(other);
          if (!o.width || !o.height || o.top >= box.bottom - 1 || o.bottom <= box.top + 1) return false;
          return near === 'left' ? o.right <= box.left + 1 : o.left >= box.right - 1;
        });
      });
    }
    function headerSiblings(header, panel){
      const list = [];
      for (let node = header; node && node !== panel; node = node.parentElement) {
        for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
          if (sibling === drawer || /^(STYLE|SCRIPT|TEMPLATE|LINK)$/.test(sibling.tagName)) continue;
          const style = getComputedStyle(sibling);
          if (style.display === 'none' || style.position === 'fixed') continue;
          list.push([sibling, 'margin']);
        }
      }
      return list;
    }
    // A dialog the open app shows over itself (role=dialog, aria-modal) is the top of that app: the column steps out of
    // its way while it is open and comes back when it closes (GP-607: a Financials entry's details opened under it).
    function dialogOver(panel){
      for (const element of panel.querySelectorAll('[role="dialog"][aria-modal="true"]')) {
        if (!drawer.contains(element) && element.getClientRects().length) return true;
      }
      return false;
    }
    function place(){
      frame = 0;
      const panel = visible ? dockActivePanel() : null, panels = options.bounds?.() || panel;
      const show = visible && !!panel && !!panels;
      const covered = show && dialogOver(panel);
      if (drawer.hasAttribute('data-fma-dock-covered') !== covered) drawer.toggleAttribute('data-fma-dock-covered', covered);
      const side = dockSide();
      const w = Math.min(width, maxWidth());
      // Already beside this panel: what is new in it is the app's redraw, which takes its place at once (GP-570).
      const steady = show && pushedPanel === panel && pushedSide === side;
      if (!steady) release();
      if (!show) {
        placed = null;
        // Closing animates out (GP-348): hidden once it has faded.
        if (!drawer.hidden && !drawer.classList.contains('fma-dock-away')) {
          drawer.classList.add('fma-dock-away');
          clearTimeout(hideTimer);
          hideTimer = setTimeout(() => { hideTimer = 0; if (drawer.classList.contains('fma-dock-away')) drawer.hidden = true; }, 260);
        } else if (!hideTimer) drawer.hidden = true;
        syncDockButton();
        return;
      }
      clearTimeout(hideTimer); hideTimer = 0;
      pushedPanel = panel; pushedSide = side;
      panel.setAttribute('data-fma-docked', '');
      // The app redraws (a view change, its header arriving late): place the column again.
      if (watchedPanel !== panel) { watchedPanel = panel; mutation.disconnect(); mutation.observe(panel, { childList:true, subtree:true }); resize.observe(panel); }
      const header = appHeader(panel);
      const near = side === 'left' ? 'left' : 'right';
      // Over the projects map the column floats as a panel beside the map's own tray and pushes nothing (GP-348).
      const floatHost = [...panel.querySelectorAll('[data-fma-dock-edge="float"]')].find((element) => element.getClientRects().length && element.getBoundingClientRect().width >= w + 420);
      if (floatHost) { placeFloating(floatHost, side, w); return; }
      unfloat();
      const targets = targetsOf(panel, header, near);
      const wanted = new Set(targets.map(([element]) => element));
      for (const element of [...pushedElements.keys()]) if (!wanted.has(element)) restore(element);
      for (const [element, kind] of targets) {
        const property = `${kind}-${near}`;
        let saved = pushedElements.get(element);
        if (!saved) {
          const value = element.style.getPropertyValue(property);
          // Measured at rest: an element still sliding back from a column that just left would read part-way.
          const transition = element.style.getPropertyValue('transition'), transitionPriority = element.style.getPropertyPriority('transition');
          element.style.setProperty('transition', 'none', 'important');
          const base = parseFloat(getComputedStyle(element)[kind === 'padding' ? (near === 'left' ? 'paddingLeft' : 'paddingRight') : (near === 'left' ? 'marginLeft' : 'marginRight')]) || 0;
          saved = { property, inline:value ? [value, element.style.getPropertyPriority(property)] : null, base };
          pushedElements.set(element, saved);
          element.setAttribute('data-fma-dock-push', '');
          if (steady) { element.style.setProperty(property, `${saved.base + w + GAP}px`, 'important'); void element.offsetWidth; }
          if (transition) element.style.setProperty('transition', transition, transitionPriority); else element.style.removeProperty('transition');
        }
        element.style.setProperty(property, `${saved.base + w + GAP}px`, 'important');
      }
      const hostBox = host.getBoundingClientRect(), panelBox = panel.getBoundingClientRect(), panelsBox = panels.getBoundingClientRect();
      const panelStyle = getComputedStyle(panel);
      const headerBox = header?.getBoundingClientRect();
      const top = Math.max(panelsBox.top, Math.min(headerBox ? headerBox.bottom : panelBox.top + (parseFloat(panelStyle.paddingTop) || 0), panelsBox.bottom - 240));
      const bottom = panelsBox.bottom - Math.min(22, parseFloat(getComputedStyle(panels).paddingBottom) || 0);
      // Lined up with the header's edge (or the panel's content edge when there is no header).
      const leftEdge = headerBox ? headerBox.left : panelBox.left + (pushedElements.get(panel)?.base ?? 0);
      const rightEdge = headerBox ? headerBox.right : panelBox.right - (pushedElements.get(panel)?.base ?? 0);
      const left = side === 'left' ? leftEdge : rightEdge - w;
      drawer.dataset.side = side;
      Object.assign(drawer.style, { left:`${left - hostBox.left}px`, top:`${top - hostBox.top}px`, width:`${w}px`, height:`${Math.max(240, bottom - top)}px` });
      placed = { panel, side, left, right:left + w, width:w, gap:GAP, floating:false };
      show_();
      // The column is the page: it borrows the background it covers, and fades over a map.
      // What shows in the gap beside the column: the box the moved content sits in.
      const firstMoved = targets.find(([, kind]) => kind === 'margin')?.[0];
      drawer.style.setProperty('--fma-dock-bg', dockOpaqueBackground(header ? (firstMoved?.parentElement || header.parentElement) : panel));
      const fade = [...panel.querySelectorAll('[data-fma-dock-edge="fade"]')].some((element) => element.getClientRects().length);
      if (fade) drawer.dataset.edge = 'fade'; else delete drawer.dataset.edge;
      syncDockButton();
    }
    /** Shows the column, sliding it in when it was hidden (or on its way out). */
    function show_(){
      if (drawer.hidden) { drawer.hidden = false; void drawer.offsetWidth; }
      drawer.classList.remove('fma-dock-away');
    }
    /** The column as a panel over a map (data-fma-dock-edge=float): the height of the element it matches, its gap. */
    function placeFloating(floatHost, side, w){
      for (const element of [...pushedElements.keys()]) restore(element);
      if (floated && floated !== floatHost) unfloat();
      const box = floatHost.getBoundingClientRect(), hostBox = host.getBoundingClientRect();
      const match = floatHost.querySelector('[data-fma-dock-match]');
      const matchBox = match?.getClientRects().length ? match.getBoundingClientRect() : null;
      const gap = matchBox ? Math.max(0, Math.round(box.bottom - matchBox.bottom)) : 12;
      const top = matchBox ? matchBox.top : box.top + gap, bottom = box.bottom - gap;
      const left = side === 'left' ? box.left + gap : box.right - gap - w;
      floated = floatHost;
      floatHost.style.setProperty('--fma-dock-inset-left', side === 'left' ? `${w + gap}px` : '0px');
      floatHost.style.setProperty('--fma-dock-inset-right', side === 'left' ? '0px' : `${w + gap}px`);
      drawer.dataset.side = side;
      drawer.dataset.edge = 'float';
      drawer.style.removeProperty('--fma-dock-bg');
      Object.assign(drawer.style, { left:`${left - hostBox.left}px`, top:`${top - hostBox.top}px`, width:`${w}px`, height:`${Math.max(240, bottom - top)}px` });
      placed = { panel:pushedPanel, side, left, right:left + w, width:w, gap, floating:true };
      show_();
      syncDockButton();
    }
    const schedule = () => { if (!frame) frame = view.requestAnimationFrame(place); };
    const settle = () => { schedule(); [120, 400, 1000].forEach((delay) => view.setTimeout(schedule, delay)); };
    const resize = new view.ResizeObserver(schedule);
    const mutation = new view.MutationObserver(schedule);
    let watchedPanel = null, watchedBounds = null;
    const lifetime = new AbortController();
    // A window switching tabs flips a class on its panels (options.watch, a selector): place the column beside the new one.
    const switches = options.watch ? new view.MutationObserver((records) => { if (records.some((record) => record.target.matches?.(options.watch))) schedule(); }) : null;
    function watchBounds(){
      const bounds = options.bounds?.();
      if (!bounds || bounds === watchedBounds) return;
      watchedBounds = bounds; resize.observe(bounds);
      bounds.addEventListener('scroll', schedule, { passive:true, signal:lifetime.signal });
      if (switches) { switches.disconnect(); switches.observe(bounds, { attributes:true, attributeFilter:['class', 'hidden'], subtree:true }); }
    }
    watchBounds();
    // A new width can change what centred content resolves to: measure again from scratch.
    view.addEventListener('resize', () => { release(); schedule(); }, { signal:lifetime.signal });
    options.listen?.(settle, lifetime.signal);
    return {
      get visible(){ return visible; },
      setVisible(value){ visible = !!value; if (!visible) { mutation.disconnect(); watchedPanel = null; } else watchBounds(); place(); settle(); },
      place:schedule, settle,
      /** Where the column stands: { panel, side, left, right, width, gap, floating } (page coordinates), or null. */
      column(){ return placed ? { ...placed } : null; },
      destroy(){
        lifetime.abort(); resize.disconnect(); mutation.disconnect(); switches?.disconnect(); clearTimeout(hideTimer); release(); split.remove();
        drawer.classList.remove(options.className || 'fma-docked', 'fma-dock-away'); drawer.style.cssText = '';
        if (options.removeOnDestroy !== false) drawer.remove();
      }
    };
  }

  /** The docked column for the top bar's assistant (the window shim attachSurfaceWindow uses in place of a window). */
  function createDockWindow(drawer, host){
    // An app that lays itself out by the width it has (Scheduling's phone layout, GP-570) is told when the column comes,
    // goes, moves or changes width: what it pushed aside may not be what decides that width.
    let announced = '';
    const placed = () => {
      syncDockButton();
      const column = engine?.column();
      const key = column ? [column.side, Math.round(column.left), Math.round(column.width), column.floating].join(':') : '';
      if (key === announced) return;
      announced = key;
      window.dispatchEvent(new CustomEvent('fm:assistant:dock-column', { detail:{ column:publicApi.dock?.column?.() || null } }));
    };
    const engine = createInlineDock(drawer, {
      host, bounds:() => document.getElementById('mainPanels'), side:dockSide, widthKey:DOCK_WIDTH_KEY, onPlaced:placed,
      panel:() => { const panel = dockActivePanel(); return dockEnabled() && panel && !dockHostFor(panel) ? panel : null; },
      listen:(settle, signal) => window.addEventListener('fm:portal-tab:activated', settle, { signal })
    });
    const shim = {
      isDock:true,
      get state(){ return { mode:'docked', visible:engine.visible, dockSide:dockSide() }; },
      setVisible:engine.setVisible, setMode(){}, restore(){}, dock(){ engine.settle(); },
      place:engine.place, settle:engine.settle, column:engine.column,
      /** Slides the column to the other side: it moves across while the content and the header follow. */
      moveTo(){ engine.place(); engine.settle(); },
      destroy(){ engine.destroy(); if (dockWindow === shim) dockWindow = null; }
    };
    dockWindow = shim;
    return shim;
  }

  // Every surface owns its state, but uses this same renderer and controller.
  function createAssistant(surface = {}) {
  let embedded = Boolean(surface.container);
  let projectId = String(surface.projectId || '').trim();
  // A new, not-yet-saved project: the surface looks and behaves like a project
  // conversation, and the project is saved (surface.ensureProject) only when the
  // person sends something.
  let draftProject = !projectId && typeof surface.ensureProject === 'function';
  const projectSurface = () => !!projectId || draftProject;
  let tabQuestions = null;
  // The large view while it is open (global-assistant.md "Large view"), else null.
  let large = null;
  let document = surface.container?.ownerDocument || window.document;
  let promoted = false, transferring = false;
  let transferBarrier=Promise.resolve(), releaseTransfer=null;
  let disposed = false;
  const lifetime = new AbortController();
  const observers = [];
  const listen = (target, event, handler) => target.addEventListener(event, handler, {signal:lifetime.signal});
  const observeSize = (target, callback) => { const observer = new ResizeObserver(callback); observer.observe(target); observers.push(observer); };
  const AGENT_TIMEOUT_MS = 160000;
  const REFRESH_MS = 45000;
  const BOARD_MIN_WIDTH = 860;
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const stored = (key, fallback) => { try { const value = localStorage.getItem(`fma:${key}`); return value === null ? fallback : JSON.parse(value); } catch (_) { return fallback; } };
  const store = (key, value) => { try { localStorage.setItem(`fma:${key}`, JSON.stringify(value)); } catch (_) {} };

  const state = {
    built:false,
    open:false,
    booted:false,
    booting:false,
    assistantName:'Assistant',
    mainThread:null,
    threads:[],
    agents:[],
    dashboard:[],
    paymentWidget:null,
    threadId:'',
    agentId:'',
    agentDetail:null,
    messages:[],
    attachments:[],
    pending:false,
    view:'chat', // chat | agent | settings
    settingsTab:'personalization',
    sidebarOpen:false,
    historyQuery:'',
    historyMatches:[],
    collapsed:stored('collapsed', {}),
    boardHidden:stored('boardHidden', false),
    boardWidth:stored('boardWidth', 50),
    boardSide:stored('boardSide', 'right'),
    mode:'docked',
    returnTab:''
  };

  let els = null;
  let bootPromise = null;
  let openingChannel = false;
  const conversationDrafts = new Map();
  const voiceChats = new Map();
  const voiceArchives = new Map();
  let assistantWindow = null;
  let assistantTray = null;
  let voiceCall = null;
  let recorder = null;
  let recordingStream = null;
  let recordingStarted = 0;
  let recordingTimer = null;
  let waveformFrame = null;
  let audioContext = null;
  let historySearchTimer = null;
  let historySearchGeneration = 0;
  let refreshTimer = null;
  let boardRenderFrame = 0;

  function orgId(){ return clean(surface.orgId || (window.__APP || {}).userOrgId); }
  function branchId(){
    try { return clean(window.Portal.util?.currentBranchId?.() || (window.__APP || {}).userBranchId) || 'default'; }
    catch (_) { return 'default'; }
  }

  // A conversation a page holds under its own agent (the Stats page's, the Stats Agent: surface.capability, GP-326)
  // opens where that is on; every other one needs the assistant.
  // The server wants one of ASSISTANT_PERMISSIONS as well: without it every question would be refused, so it is not offered.
  const ASSISTANT_PERMISSIONS = ['use_assistant', 'view_projects', 'manage_projects', 'manage_company_settings'];
  function available(){
    try {
      const mine = window.Portal?.currentUser?.permissions || {};
      if (!clean(surface.capability) && Object.keys(mine).length && !mine['*'] && !ASSISTANT_PERMISSIONS.some((key) => mine[key])) return false;
      if (window.Portal.can && window.Portal.capabilities?.can) return window.Portal.can(clean(surface.capability) || 'apps.assistant') !== false;
    } catch (_) {}
    return true;
  }

  // ── Markdown (same minimal renderer as the stats agent chat) ─────────────

  function renderMarkdown(raw){
    return window.FMMarkdown.render(raw);
  }

  // ── Formatting ───────────────────────────────────────────────────────────

  function relativeTime(iso){
    const time = Date.parse(clean(iso));
    if (!Number.isFinite(time)) return '';
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return 'Just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    if (hours < 48) return 'Yesterday';
    return new Date(time).toLocaleDateString(undefined, { month:'short', day:'numeric' });
  }

  function formatValue(value, unit, options = {}){
    const number = Number(value);
    if (!Number.isFinite(number)) return '';
    const compact = options.compact === true && Math.abs(number) >= 10000;
    if (unit === 'currency') {
      const digits = compact ? 1 : (Number.isInteger(number) || (Math.abs(number) >= 100 && !options.exact) ? 0 : 2);
      return new Intl.NumberFormat(undefined, { style:'currency', currency:options.currency || 'USD', notation:compact ? 'compact' : 'standard', minimumFractionDigits:0, maximumFractionDigits:digits }).format(number);
    }
    if (unit === 'percent') return `${new Intl.NumberFormat(undefined, { maximumFractionDigits:1 }).format(number)}%`;
    return new Intl.NumberFormat(undefined, { notation:compact ? 'compact' : 'standard', maximumFractionDigits:compact ? 1 : 2 }).format(number);
  }

  // ── Panels (declarative specs rendered locally, never model HTML) ─────

  // Validated categorical order (fixed, never cycled); single series use the brand color.
  const SERIES_COLORS = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#4a3aa7', '#e34948'];
  const BRAND = 'var(--primary-readable,var(--primary,#175cd3))';

  function niceTicks(max, count = 4){
    if (!(max > 0)) return [0, 1];
    const raw = max / count;
    const magnitude = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate >= raw) || raw;
    const ticks = [];
    for (let value = 0; value <= max + step * 0.001; value += step) ticks.push(Number(value.toFixed(10)));
    if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
    return ticks;
  }

  function legendHtml(series){
    if (series.length < 2) return '';
    return `<div class="fma-legend">${series.map((entry, index) => `<span><i style="background:${SERIES_COLORS[index % SERIES_COLORS.length]}"></i>${esc(entry.name || `Series ${index + 1}`)}</span>`).join('')}</div>`;
  }

  function tip(text){ return ` data-tip="${esc(text)}"`; }

  function cartesianSvg(widget, width, height = 220){
    const labels = array(widget.labels);
    const series = array(widget.series).map(object);
    const unit = clean(widget.unit);
    const currency = clean(widget.currency) || 'USD';
    const values = series.flatMap((entry) => array(entry.values).map(Number));
    const minValue = Math.min(0, ...values);
    const maxValue = Math.max(0, ...values);
    const ticks = niceTicks(maxValue - minValue > 0 ? maxValue : 1);
    const top = ticks[ticks.length - 1] || 1;
    const bottom = minValue < 0 ? -niceTicks(-minValue).slice(-1)[0] : 0;
    const axisWidth = Math.min(72, 14 + Math.max(...ticks.map((tick) => formatValue(tick, unit, { compact:true, currency }).length)) * 6.6);
    const plot = { left:axisWidth, right:width - 10, top:12, bottom:height - 28 };
    const y = (value) => plot.bottom - ((value - bottom) / (top - bottom || 1)) * (plot.bottom - plot.top);
    const band = (plot.right - plot.left) / Math.max(1, labels.length);
    const labelSpace = Math.min(12, Math.max(...labels.map((label) => String(label).length), 1)) * 6.4 + 10;
    const labelEvery = Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor((plot.right - plot.left) / labelSpace))));
    const parts = [`<svg class="fma-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(widget.title)}">`];
    ticks.concat(bottom < 0 ? [bottom] : []).forEach((tick) => {
      parts.push(`<line class="grid" x1="${plot.left}" x2="${plot.right}" y1="${y(tick)}" y2="${y(tick)}"/><text class="axis" x="${plot.left - 8}" y="${y(tick) + 4}" text-anchor="end">${esc(formatValue(tick, unit, { compact:true, currency }))}</text>`);
    });
    labels.forEach((label, index) => {
      if (index % labelEvery) return;
      const text = label.length > 12 ? `${label.slice(0, 11)}…` : label;
      parts.push(`<text class="axis" x="${plot.left + band * index + band / 2}" y="${height - 8}" text-anchor="middle">${esc(text)}</text>`);
    });
    const color = (index) => series.length > 1 ? SERIES_COLORS[index % SERIES_COLORS.length] : BRAND;
    if (clean(widget.kind) === 'line') {
      series.forEach((entry, seriesIndex) => {
        const points = array(entry.values).map((value, index) => [plot.left + band * index + band / 2, y(Number(value))]);
        if (!points.length) return;
        const path = points.map(([px, py], index) => `${index ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
        if (series.length === 1) parts.push(`<path d="${path} L${points[points.length - 1][0].toFixed(1)},${y(Math.max(0, bottom))} L${points[0][0].toFixed(1)},${y(Math.max(0, bottom))} Z" fill="${color(seriesIndex)}" opacity=".1"/>`);
        parts.push(`<path d="${path}" fill="none" stroke="${color(seriesIndex)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
        const [lastX, lastY] = points[points.length - 1];
        parts.push(`<circle cx="${lastX}" cy="${lastY}" r="4" fill="${color(seriesIndex)}" stroke="#fff" stroke-width="2"/>`);
        array(entry.values).forEach((value, index) => {
          parts.push(`<rect class="hit" x="${plot.left + band * index}" y="${plot.top}" width="${band}" height="${plot.bottom - plot.top}"${tip(`${labels[index] || ''}${entry.name ? ` · ${entry.name}` : ''}: ${formatValue(value, unit, { currency })}`)}/>`);
        });
      });
    } else {
      const groupWidth = Math.min(band * 0.72, 24 * series.length + 2 * (series.length - 1));
      const barWidth = Math.max(2, (groupWidth - 2 * (series.length - 1)) / Math.max(1, series.length));
      const zero = y(0);
      labels.forEach((label, index) => {
        series.forEach((entry, seriesIndex) => {
          const value = Number(array(entry.values)[index]) || 0;
          const x = plot.left + band * index + (band - groupWidth) / 2 + seriesIndex * (barWidth + 2);
          const barTop = Math.min(y(value), zero);
          const barHeight = Math.max(1, Math.abs(zero - y(value)));
          const radius = Math.min(4, barWidth / 2, barHeight);
          const d = value >= 0
            ? `M${x},${zero} V${barTop + radius} Q${x},${barTop} ${x + radius},${barTop} H${x + barWidth - radius} Q${x + barWidth},${barTop} ${x + barWidth},${barTop + radius} V${zero} Z`
            : `M${x},${zero} V${zero + barHeight - radius} Q${x},${zero + barHeight} ${x + radius},${zero + barHeight} H${x + barWidth - radius} Q${x + barWidth},${zero + barHeight} ${x + barWidth},${zero + barHeight - radius} V${zero} Z`;
          parts.push(`<path class="mark" d="${d}" fill="${color(seriesIndex)}"${tip(`${label}${entry.name ? ` · ${entry.name}` : ''}: ${formatValue(value, unit, { currency })}`)}/>`);
        });
      });
      parts.push(`<line class="baseline" x1="${plot.left}" x2="${plot.right}" y1="${zero}" y2="${zero}"/>`);
    }
    parts.push('</svg>');
    return parts.join('') + legendHtml(series);
  }

  function pieHtml(widget, width){
    const labels = array(widget.labels);
    const values = array(object(array(widget.series)[0]).values).map((value) => Math.max(0, Number(value) || 0));
    const unit = clean(widget.unit);
    const currency = clean(widget.currency) || 'USD';
    const total = values.reduce((sum, value) => sum + value, 0);
    const size = Math.max(120, Math.min(180, width * 0.42));
    const radius = size / 2 - 2;
    const inner = clean(widget.kind) === 'donut' ? radius * 0.62 : 0;
    const center = size / 2;
    let angle = -Math.PI / 2;
    const slices = values.map((value, index) => {
      const sweep = total ? (value / total) * Math.PI * 2 : 0;
      const start = angle;
      angle += sweep;
      if (!sweep) return '';
      const large = sweep > Math.PI ? 1 : 0;
      const point = (r, a) => `${(center + r * Math.cos(a)).toFixed(2)},${(center + r * Math.sin(a)).toFixed(2)}`;
      const end = sweep >= Math.PI * 2 - 1e-6 ? start + Math.PI * 2 - 1e-4 : angle;
      const d = inner
        ? `M${point(radius, start)} A${radius},${radius} 0 ${large} 1 ${point(radius, end)} L${point(inner, end)} A${inner},${inner} 0 ${large} 0 ${point(inner, start)} Z`
        : `M${center},${center} L${point(radius, start)} A${radius},${radius} 0 ${large} 1 ${point(radius, end)} Z`;
      const share = total ? Math.round((value / total) * 1000) / 10 : 0;
      return `<path class="mark" d="${d}" fill="${SERIES_COLORS[index % SERIES_COLORS.length]}" stroke="#fff" stroke-width="2"${tip(`${labels[index] || ''}: ${formatValue(value, unit, { currency })} (${share}%)`)}/>`;
    }).join('');
    const hole = inner ? `<text class="fma-pie-total" x="${center}" y="${center - 2}" text-anchor="middle">${esc(formatValue(total, unit, { compact:true, currency }))}</text><text class="axis" x="${center}" y="${center + 15}" text-anchor="middle">Total</text>` : '';
    const legend = labels.map((label, index) => {
      const value = values[index] || 0;
      const share = total ? Math.round((value / total) * 100) : 0;
      return `<li><i style="background:${SERIES_COLORS[index % SERIES_COLORS.length]}"></i><span class="name">${esc(label)}</span><span class="value">${esc(formatValue(value, unit, { currency }))}</span><span class="share">${share}%</span></li>`;
    }).join('');
    return `<div class="fma-pie"><svg class="fma-chart" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(widget.title)}">${slices}${hole}</svg><ul class="fma-pie-legend">${legend}</ul></div>`;
  }

  function metricsHtml(widget){
    const currency = clean(widget.currency) || 'USD';
    return `<div class="fma-metrics">${array(widget.metrics).map(object).map((metric) => {
      const trend = clean(metric.trend);
      const good = trend && trend !== 'flat' ? (trend === (clean(metric.good) || 'up') ? 'good' : 'bad') : '';
      const icon = trend === 'up' ? 'fa-arrow-up' : trend === 'down' ? 'fa-arrow-down' : '';
      return `<div class="fma-metric"><span class="label">${esc(metric.label)}</span><span class="value">${esc(formatValue(metric.value, clean(metric.unit), { compact:true, currency }))}</span>${metric.delta ? `<span class="delta ${good}">${icon ? `<i class="fas ${icon}" aria-hidden="true"></i>` : ''}${esc(metric.delta)}</span>` : ''}</div>`;
    }).join('')}</div>`;
  }

  function tableHtml(widget){
    const columns = array(widget.columns);
    const rows = array(widget.rows);
    return `<div class="fma-table-wrap"><table class="fma-table">${columns.some((column) => clean(column)) ? `<thead><tr>${columns.map((column) => `<th>${esc(column)}</th>`).join('')}</tr></thead>` : ''}<tbody>${rows.map((row) => `<tr>${array(row).map((cell) => typeof cell === 'number' ? `<td class="num">${esc(formatValue(cell, clean(widget.unit), { currency:clean(widget.currency) || 'USD', exact:widget.exact === true }))}</td>` : `<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  // Legacy artifact payloads remain readable; new chat UI uses panels with child widgets.
  function chatPanel(value){
    const entry = object(value);
    return entry.type === 'artifact' ? {...entry,type:'panel',widgets:[{...entry,type:'visualization'}]} : entry;
  }

  function visualizationHtml(widget, width, options = {}){
    const kind = clean(widget.kind);
    if (kind === 'bar' || kind === 'line') return cartesianSvg(widget, Math.max(240, Math.floor(width)), options.height);
    if (kind === 'pie' || kind === 'donut') return pieHtml(widget, width);
    if (kind === 'metrics') return metricsHtml(widget);
    if (kind === 'table') return tableHtml(widget);
    return `<div class="fma-panel-text">${renderMarkdown(widget.text)}</div>`;
  }

  function panelBodyHtml(panel, width, options = {}){
    try {
      return array(panel.widgets).map((widget,index) => {
        if (widget.type === 'platform_widget') return window.FirstMateWidgets?.presentationHtml?.([widget],{side:!options.inline}) || '<p class="fma-empty">Widget renderer unavailable.</p>';
        return `<section class="fma-visualization" data-panel-visualization="${index}"><h4>${esc(widget.title || panel.title)}</h4>${widget.subtitle ? `<p class="fma-visualization-subtitle">${esc(widget.subtitle)}</p>` : ''}<div data-visualization-body>${visualizationHtml(widget,width)}</div></section>`;
      }).join('');
    } catch (error) {
      console.warn('[assistant] panel render failed', error);
      return '<p class="fma-empty">This panel could not be displayed.</p>';
    }
  }

  const panelRegistry = new Map();

  /** Full screen, a widget that fills its place (an editor) takes the whole height; the panel around it uses 44px of it. */
  function fitLargeWidget(content){
    const style = getComputedStyle(content);
    // A page (GP-770) has no bar over the widget, and on a phone the widget fits the half it gets.
    const page = !!content.closest('.fma-page');
    const height = content.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - (page ? 20 : 44);
    const value = `${Math.round(Math.max(page ? 280 : 420, height))}px`;
    if (content.style.getPropertyValue('--fma-widget-height') !== value) content.style.setProperty('--fma-widget-height', value);
  }

  function fitPanels(container){
    container?.querySelectorAll('[data-panel-id]').forEach((body) => {
      const panel = panelRegistry.get(body.dataset.panelId);
      const width = body.clientWidth;
      if (!panel || !width || Math.abs(width - Number(body.dataset.renderedWidth || 0)) < 2) return;
      // Resize visualization children without destroying mounted platform widgets.
      body.querySelectorAll('[data-panel-visualization]').forEach(section => {
        const widget = array(panel.widgets)[Number(section.dataset.panelVisualization)];
        // Drawn at the card's content width, so a chart stays inside its card (GP-554).
        const target = section.querySelector('[data-visualization-body]');
        if (widget) target.innerHTML = visualizationHtml(widget,target.clientWidth || width);
      });
      body.dataset.renderedWidth = width;
    });
  }

  function panelCardHtml(panel, options = {}){
    panel = chatPanel(panel);
    if (panel.id) panelRegistry.set(clean(panel.id), panel);
    return `<article class="fma-panel${options.inline ? ' inline' : ''}"${options.itemId ? ` data-board-item="${esc(options.itemId)}"` : ''}>
      ${options.inline && largeAvailable() && !large ? `<button type="button" class="fma-icon-btn fma-panel-large" data-fma-preview="panel:${esc(panel.id)}" title="${largeHtml('large_panel_open', 'Open full screen')}" aria-label="${largeHtml('large_panel_open', 'Open full screen')}"><i class="fas fa-expand" aria-hidden="true"></i></button>` : ''}
      <button type="button" class="fma-icon-btn fma-floating-close" ${options.itemId ? `data-board-close="${esc(options.itemId)}"` : `data-panel-dismiss="${esc(panel.id)}"`} title="Close" aria-label="Close ${esc(panel.title)}"><span aria-hidden="true">&#215;</span></button>
      <div class="fma-panel-body" data-panel-id="${esc(panel.id)}" data-rendered-width="${options.width || 360}">${panelBodyHtml(panel, options.width || 360, options)}</div>
    </article>`;
  }

  // ── Enlarged chart or table (GP-554) ─────────────────────────────────────
  // A tap on a chart or a table in the conversation opens it large, to check the numbers. It is one modal on the
  // portal's stack, so Escape and the backdrop close only it.

  let zoom = null;

  function zoomTarget(event){
    if (event.target.closest('a,button,input,select,textarea,label,[data-fma-live],fm-platform-widget')) return null;
    // Selecting numbers to copy them is not a tap.
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed && event.target.closest('.fma-visualization,.fm-markdown-table')?.contains(selection.anchorNode)) return null;
    const section = event.target.closest('[data-panel-visualization]');
    if (section) {
      const panel = panelRegistry.get(section.closest('[data-panel-id]')?.dataset.panelId);
      const widget = panel && array(panel.widgets)[Number(section.dataset.panelVisualization)];
      return widget ? { widget, title:clean(widget.title || panel.title), subtitle:clean(widget.subtitle) } : null;
    }
    const table = event.target.closest('.fma-msg .fm-markdown-table')?.querySelector('table');
    return table ? { table:table.outerHTML } : null;
  }

  function zoomHtml(widget, width){
    const kind = clean(widget.kind);
    const html = visualizationHtml(widget, width, { height:Math.round(Math.max(220, Math.min(420, window.innerHeight * 0.45))) });
    if (kind !== 'bar' && kind !== 'line') return html;
    // The numbers behind the chart, one row per label.
    const series = array(widget.series).map(object);
    return html + tableHtml({ ...widget, exact:true, columns:['', ...series.map((entry) => series.length > 1 ? clean(entry.name) : '')], rows:array(widget.labels).map((label, index) => [clean(label), ...series.map((entry) => Number(array(entry.values)[index]) || 0)]) });
  }

  function closeZoom(){
    if (!zoom) return;
    if (zoom.handle) zoom.handle.close('programmatic');
    else zoom.teardown();
  }

  function openZoom(target){
    closeZoom();
    const overlay = document.createElement('div');
    overlay.className = 'fma-zoom';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    if (target.title) overlay.setAttribute('aria-label', target.title);
    overlay.innerHTML = `<div class="fma-zoom-card" tabindex="-1"><header class="fma-zoom-head"><div>${target.title ? `<h3>${esc(target.title)}</h3>` : ''}${target.subtitle ? `<p>${esc(target.subtitle)}</p>` : ''}</div><button type="button" class="fma-icon-btn fma-zoom-close" data-zoom-close aria-label="Close"><span aria-hidden="true">&#215;</span></button></header><div class="fma-zoom-body${target.table ? ' fma-zoom-markdown' : ''}" data-zoom-body></div></div><div class="fma-tooltip" hidden></div>`;
    document.body.appendChild(overlay);
    const body = overlay.querySelector('[data-zoom-body]');
    const tooltip = overlay.querySelector('.fma-tooltip');
    const chart = ['bar', 'line', 'pie', 'donut'].includes(clean(target.widget?.kind));
    let drawn = 0;
    let frame = 0;
    const draw = () => {
      const style = getComputedStyle(body);
      const width = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (!width || Math.abs(width - drawn) < 2) return;
      drawn = width;
      body.innerHTML = target.widget ? zoomHtml(target.widget, width) : `<div class="fm-markdown"><div class="fm-markdown-table">${target.table}</div></div>`;
    };
    draw();
    const onResize = () => { if (!chart) return; cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    const onKey = (event) => {
      if (event.key !== 'Escape' || zoom?.overlay !== overlay || zoom.handle?.isTop?.() === false) return;
      event.preventDefault(); event.stopImmediatePropagation();
      closeZoom();
    };
    const onClick = (event) => { if (event.target === overlay || event.target.closest('[data-zoom-close]')) closeZoom(); };
    const onMove = (event) => {
      const tip = event.target.closest?.('[data-tip]');
      tooltip.hidden = !tip;
      if (!tip) return;
      tooltip.textContent = tip.getAttribute('data-tip');
      tooltip.style.left = `${event.clientX}px`;
      tooltip.style.top = `${event.clientY}px`;
    };
    const returnFocus = document.activeElement;
    const entry = {
      overlay,
      handle:null,
      teardown(){
        if (zoom !== entry) return;
        zoom = null;
        cancelAnimationFrame(frame);
        window.removeEventListener('resize', onResize);
        window.removeEventListener('keydown', onKey, true);
        overlay.remove();
        if (returnFocus?.isConnected) returnFocus.focus?.({ preventScroll:true });
      }
    };
    zoom = entry;
    window.addEventListener('resize', onResize);
    // Window capture runs before the project window's and the drawer's own Escape handling.
    window.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', onClick);
    overlay.addEventListener('pointermove', onMove);
    overlay.addEventListener('pointerleave', () => { tooltip.hidden = true; });
    entry.handle = window.Portal?.modals?.register?.(overlay, { id:'assistant-zoom', closeOnEscape:true, closeOnBackdrop:false, onClose:() => entry.teardown() }) || null;
    overlay.querySelector('.fma-zoom-card').focus({ preventScroll:true });
  }

  // ── CSS ──────────────────────────────────────────────────────────────────

  function injectCss(){
    if (document.getElementById('fm-assistant-css')) return;
    const style = document.createElement('style');
    style.id = 'fm-assistant-css';
    style.textContent = `
      .fma-drawer{display:flex;flex-direction:column;color:var(--fm-text,#101828);font-size:14px;}
      .fma-drawer[hidden]{display:none!important;}
      .fma-head{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--fm-border,#e4e7ec);min-width:0;}
      .fma-head .fm-window-controls{margin-left:auto;}
      .fma-head .fm-window-controls [data-window-action=minimize]{display:none;}
      .fma-tray-identity{flex:1;min-width:0}.fma-head-title{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-drawer[data-window=full] .fma-head{position:absolute;top:10px;left:16px;right:16px;z-index:7;pointer-events:none;width:auto;min-height:0;padding:0;border:0;background:transparent;}
      .fma-drawer[data-window=full] .fma-head > *{pointer-events:auto;}
      .fma-drawer[data-window=full] .fma-tray-identity{display:none;}
      .fma-visuals-toggle[aria-pressed=true]{color:var(--primary-readable,var(--primary,#175cd3));background:rgba(var(--primary-rgb,23,92,211),.1);}
      .fma-drawer[data-window=full] .fma-head .fma-sidebar-toggle,.fma-drawer[data-window=full] .fma-head .fma-visuals-toggle{width:34px;height:34px;border:1px solid var(--fm-border,#e4e7ec);border-radius:9px;background:var(--fm-surface,#fff);box-shadow:0 2px 8px #10182814;}
      .fma-drawer[data-window=full] .fma-head .fma-visuals-toggle[aria-pressed=true]{background:rgba(var(--primary-rgb,23,92,211),.1);border-color:transparent;}
      .fma-drawer[data-window=full] .fma-head .fma-sidebar-toggle{margin-right:auto;}
      .fma-drawer[data-window=full] .fma-head .fm-window-controls{gap:4px;margin-left:0;}
      .fma-drawer[data-window=full] .fma-head .fm-window-controls button{width:34px;height:34px;border:1px solid var(--fm-border,#e4e7ec);border-radius:9px;background:var(--fm-surface,#fff);box-shadow:0 2px 8px #10182814;}
      .fma-drawer[data-window=full] .fma-head .fm-window-controls button:hover{background:var(--fm-surface-3,#f2f4f7);}
      .fma-head{position:relative;}
      .fma-head [hidden]{display:none!important;}
      .fma-voice-indicator{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;gap:3px;width:64px;height:28px;pointer-events:none;color:var(--primary-readable,var(--primary,#175cd3));}
      .fma-voice-indicator[hidden]{display:none;}
      .fma-voice-indicator i{width:3px;height:20px;border-radius:3px;background:currentColor;transform:scaleY(.2);transform-origin:center;}
      .fma-drawer[data-voice=true] .fma-head-title{visibility:hidden;}
      [data-fma=voiceLog],[data-voice-entry]{display:contents;}
      .fma-voice-status{font-size:12px;color:var(--fm-text-3,#667085);text-align:center;padding:8px 0;}
      .fma-voice-status:empty{display:none;}
      .fma-compose-shell [hidden]{display:none!important;}
      .fma-stop-square{display:block;width:13px;height:13px;border-radius:2px;background:#d92d20;}
      .fma-compose-icon[data-fma=voiceMute],.fma-compose-icon[data-fma=voiceEnd]{width:32px;}
      .fma-compose-icon[aria-pressed=true]{color:#d92d20;background:#fef3f2;}
      .fma-audio-resume{display:block;margin:8px auto;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,white);padding:7px 10px;cursor:pointer;}
      .fma-audio-resume[hidden]{display:none;}
      .fma-sidebar-toggle{border:0;background:transparent;font-size:16px;color:var(--fm-text-2,#475467);}
      .fma-drawer .fma-body{position:relative;flex:1;min-height:0;display:flex;flex-direction:row;overflow:hidden;}
      .fma-content{position:relative;flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;}
      .fma-icon-btn{flex:0 0 auto;width:32px;height:32px;border-radius:9px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:13px;transition:background .15s ease,color .15s ease,border-color .15s ease;}
      .fma-icon-btn:hover{background:var(--fm-surface-3,#f2f4f7);color:var(--primary-readable, var(--primary, #175cd3));border-color:var(--fm-border-strong,#d0d5dd);}
      .fma-icon-btn.ghost{border-color:transparent;background:transparent;width:30px;height:30px;}
      .fma-icon-btn.ghost:hover{background:var(--fm-surface-3,#eef1f5);border-color:transparent;}
      .fma-icon-btn:focus-visible,.fma-nav-item:focus-visible,.fma-section-head:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#175cd3));outline-offset:1px;}

      /* Navigation: main thread, agents, side chats, search. */
      .fma-sidebar{display:none;flex-direction:column;width:min(78%,320px);min-width:0;background:var(--fm-surface-2,#f8fafc);border-right:1px solid var(--fm-border,#e4e7ec);z-index:3;}
      .fma-drawer[data-window=full][data-sidebar-open=true] .fma-sidebar{display:flex;width:264px;flex:0 0 264px;padding-top:44px;}
      #sidebarAgentsList .fma-sidebar{display:flex;flex:1 1 auto;width:100%;min-width:0;min-height:0;border:0;background:transparent;color:var(--fm-text,#101828);font-size:14px;}
      .fma-drawer:not([data-window=full])[data-sidebar-open=true] .fma-sidebar{display:flex;position:absolute;inset:0 auto 0 0;box-shadow:12px 0 28px #10182824;}
      .fma-nav-head{flex:0 0 auto;display:flex;align-items:center;gap:2px;padding:6px 6px 4px 10px;min-height:38px;}
      .fma-nav-head .name{flex:1;min-width:0;display:flex;align-items:center;gap:7px;font-weight:800;font-size:13.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-nav{flex:1;min-height:0;overflow:auto;padding:2px 6px 10px;display:flex;flex-direction:column;gap:2px;}
      .fma-nav-item{flex:0 0 auto;flex-direction:row;justify-content:flex-start;height:auto;min-height:0;width:100%;min-width:0;display:flex;align-items:center;gap:9px;text-align:left;border:0;border-radius:9px;padding:7px 8px;background:transparent;cursor:pointer;font:inherit;color:var(--fm-text,#101828);transition:background .12s ease;}
      .fma-nav-item:hover{background:var(--fm-surface-3,#eef1f5);}
      .fma-nav-item[aria-current=true]{background:rgba(var(--primary-rgb,23,92,211),.1);}
      .fma-nav-item .icon{flex:0 0 auto;width:26px;height:26px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);color:var(--fm-text-2,#475467);font-size:11.5px;}
      .fma-nav-item.is-main .icon{background:rgba(var(--primary-rgb,23,92,211),.1);border-color:transparent;}
      .fma-nav-item .text{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;}
      .fma-nav-item .name{font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-nav-item .meta{font-size:11.5px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-nav-item.is-paused .name,.fma-nav-item.is-done .name{color:var(--fm-text-3,#667085);}
      .fma-section{display:flex;flex-direction:column;gap:1px;margin-top:8px;}
      .fma-section-head{display:flex;align-items:center;gap:6px;border:0;background:transparent;padding:4px 8px;border-radius:7px;cursor:pointer;font:inherit;font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085);}
      .fma-section-head:hover{background:var(--fm-surface-3,#eef1f5);color:var(--fm-text-2,#344054);}
      .fma-section-head i{font-size:9px;transition:transform .15s ease;}
      .fma-section[data-collapsed=true] .fma-section-head i{transform:rotate(-90deg);}
      .fma-section[data-collapsed=true] .fma-section-body{display:none;}
      .fma-section-head .count{margin-left:auto;font-weight:700;letter-spacing:0;}
      .fma-section-body{display:flex;flex-direction:column;gap:1px;}
      .fma-nav-search{flex:0 0 auto;position:relative;padding:8px;border-top:1px solid var(--fm-border,#e4e7ec);}
      .fma-nav-search i{position:absolute;left:19px;top:50%;transform:translateY(-50%);color:var(--fm-text-4,#98a2b3);font-size:12px;pointer-events:none;}
      .fma-nav-search input{width:100%;box-sizing:border-box;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;padding:8px 10px 8px 30px;font:inherit;font-size:13px;background:var(--fm-surface,#fff);}
      .fma-nav-search input:focus{outline:none;border-color:var(--primary-readable,var(--primary,#175cd3));}
      #sidebarAgentsList .fma-nav-search{padding:8px 6px;}

      .fma-logo{display:inline-block;width:22px;height:22px;background:var(--primary-readable,var(--primary,#d93025));-webkit-mask:url('/images/logo_square.png') center / contain no-repeat;mask:url('/images/logo_square.png') center / contain no-repeat;}
      .fma-nav-item .fma-logo,.fma-nav-head .fma-logo{width:15px;height:15px;}
      .fma-welcome .fma-logo{width:34px;height:34px;margin:0 auto 10px;}

      .fma-payment-widget{flex:1;min-height:420px;padding:12px 18px 20px;overflow:hidden}
      .fma-drawer[data-payment-widget=true] .fma-board-head{display:none}
      .fma-drawer[data-payment-widget=true] .fma-board-items{flex:0 1 120px}
      .fma-drawer[data-payment-widget=true] .fma-board-items:empty{display:none}
      @media(max-width:850px){.fma-payment-widget{padding-top:50px}.fma-drawer[data-payment-widget=true] .fma-stage{flex-direction:column;overflow:auto}.fma-drawer[data-payment-widget=true] .fma-board{width:100%;max-width:none;min-height:520px;flex:0 0 60vh}.fma-drawer[data-payment-widget=true] .fma-main{min-height:220px}.fma-drawer[data-payment-widget=true] .fma-split{display:none!important}}
      /* Stage: dashboard | splitter | conversation. */
      .fma-drawer[data-board-side=right] .fma-stage{flex-direction:row-reverse;}
      .fma-board-items>*{flex:0 0 auto;width:100%;max-width:500px;box-sizing:border-box;align-self:center;}
      .fma-board-items>:first-child{margin-top:auto}.fma-board-items>:last-child{margin-bottom:auto}
      .fma-board-items .fm-widget-values{grid-template-columns:repeat(auto-fit,minmax(min(100%,170px),1fr));}
      .fma-stage{flex:1;min-height:0;display:flex;flex-direction:row;}
      .fma-main{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;}
      .fma-thread-bar{display:none;flex:0 0 auto;align-items:center;gap:8px;min-height:54px;padding:10px 190px 4px 20px;box-sizing:border-box;}
      .fma-drawer[data-window=full] .fma-thread-bar{display:flex;padding-left:58px;}
      .fma-thread-bar .title{font-weight:800;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-thread-bar .sub{font-size:12px;color:var(--fm-text-3,#667085);white-space:nowrap;}
      .fma-board{display:none;flex:0 0 auto;width:var(--fma-board-w,50%);min-width:280px;max-width:72%;min-height:0;flex-direction:column;background:transparent;border:0;}
      .fma-drawer[data-board=open] .fma-board{display:flex;animation:fmaBoardSlide .42s cubic-bezier(.16,1,.3,1) both;}
      @keyframes fmaBoardSlide{from{opacity:0;transform:translateX(-32px)}to{opacity:1;transform:none}}
      .fma-drawer[data-board-side=right][data-board=open] .fma-board{animation-name:fmaBoardSlideRight;}
      @keyframes fmaBoardSlideRight{from{opacity:0;transform:translateX(32px)}to{opacity:1;transform:none}}
      @media(prefers-reduced-motion:reduce){.fma-drawer[data-board=open] .fma-board{animation:none}}
      .fma-board-items{flex:1;min-height:0;overflow:auto;box-sizing:border-box;padding:76px clamp(28px,4vw,64px) 32px;display:flex;flex-direction:column;gap:24px;scrollbar-width:thin;}
      .fma-split{display:none;flex:0 0 12px;margin:0 -6px;position:relative;z-index:2;cursor:col-resize;touch-action:none;}
      .fma-split:before{content:'';position:absolute;top:0;bottom:0;left:5px;width:2px;background:transparent;transition:background .15s ease;}
      .fma-split:hover:before,.fma-split.dragging:before,.fma-split:focus-visible:before{background:var(--primary-readable,var(--primary,#175cd3));opacity:.55;}
      .fma-split:focus-visible{outline:none;}
      /* The divider shows only while hovered or dragged (GP-311). */
      .fma-drawer[data-board=open] .fma-split{display:block;}
      .fma-panel{position:relative;background:transparent;border:0;padding:0;box-shadow:none;display:flex;flex-direction:column;gap:10px;min-width:0;}
      .fma-panel.inline{align-self:stretch;max-width:100%;padding:0;}
      /* The close button sits inside the card's top right corner, where the chat's edge never clips it (GP-554). */
      .fma-panel>.fma-floating-close{position:absolute;right:8px;top:8px;z-index:2;width:24px;height:24px;min-width:24px;min-height:24px;border-radius:7px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);box-shadow:0 1px 3px #10182812;color:var(--fm-text-3,#667085);}
      .fma-panel>.fma-panel-body>.fma-visualization:first-child>h4{padding-right:26px;}
      .fma-panel>.fma-panel-body>.fm-widget-presentation:first-child{margin-top:36px;}
      .fma-panel .fm-widget-presentation{margin:0;}
      .fma-panel-body{min-width:0;overflow:visible;display:flex;flex-direction:column;gap:12px;}
      .fma-visualization{background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;padding:14px 16px 16px;box-shadow:0 1px 2px #1018280a;min-width:0;}
      .fma-visualization>h4{margin:0 0 10px;font-size:14px;font-weight:600;color:var(--fm-text,#101828);}
      .fma-visualization-subtitle{margin:0 0 10px;font-size:12px;color:var(--fm-text-3,#667085);}
      .fma-visualization,.fma-msg .fm-markdown-table{cursor:zoom-in;}
      .fma-panel.flash{animation:fmaFlash 1.2s ease;}
      @keyframes fmaFlash{0%,100%{box-shadow:0 1px 2px #1018280a}30%{box-shadow:0 0 0 3px rgba(var(--primary-rgb,23,92,211),.35)}}
      .fma-chart{display:block;overflow:visible;}
      .fma-chart .grid{stroke:var(--fm-border,#eceef2);stroke-width:1;}
      .fma-chart .baseline{stroke:var(--fm-border-strong,#d0d5dd);stroke-width:1;}
      .fma-chart .axis{fill:var(--fm-text-3,#667085);font-size:11px;font-variant-numeric:tabular-nums;}
      .fma-chart .hit{fill:transparent;}
      .fma-chart .mark{transition:opacity .12s ease;}
      .fma-chart:hover .mark{opacity:.75;}
      .fma-chart .mark:hover{opacity:1;}
      .fma-pie-total{fill:var(--fm-text,#101828);font-size:17px;font-weight:800;}
      .fma-pie{display:flex;align-items:center;justify-content:center;gap:14px 18px;flex-wrap:wrap;}
      .fma-pie-legend{list-style:none;margin:0;padding:0;flex:1;min-width:210px;display:flex;flex-direction:column;gap:6px;font-size:12.5px;}
      .fma-pie-legend li{display:flex;align-items:center;gap:8px;}
      .fma-pie-legend i,.fma-legend i{flex:0 0 auto;width:10px;height:10px;border-radius:3px;}
      .fma-pie-legend .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fm-text-2,#344054);}
      .fma-pie-legend .value{font-weight:700;font-variant-numeric:tabular-nums;}
      .fma-pie-legend .share{width:38px;text-align:right;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums;}
      .fma-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--fm-text-2,#475467);margin-top:6px;}
      .fma-legend span{display:inline-flex;align-items:center;gap:6px;}
      .fma-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;}
      .fma-metric{display:flex;flex-direction:column;gap:3px;padding:10px 12px;border-radius:10px;background:var(--fm-surface-2,#f8fafc);}
      .fma-metric .label{font-size:12px;color:var(--fm-text-3,#667085);}
      .fma-metric .value{font-size:22px;font-weight:700;color:var(--fm-text,#101828);}
      .fma-metric .delta{font-size:12px;color:var(--fm-text-2,#475467);display:inline-flex;gap:5px;align-items:center;}
      .fma-metric .delta.good{color:#067647;}.fma-metric .delta.bad{color:#b42318;}
      .fma-table-wrap{overflow:auto;max-height:340px;}
      .fma-table{width:100%;border-collapse:collapse;font-size:12.5px;}
      .fma-table th{position:sticky;top:0;background:var(--fm-surface,#fff);text-align:left;font-weight:700;color:var(--fm-text-2,#475467);border-bottom:1px solid var(--fm-border,#e4e7ec);padding:6px 8px;}
      .fma-table td{border-bottom:1px solid var(--fm-border,#f2f4f7);padding:6px 8px;color:var(--fm-text,#101828);}
      .fma-table .num{text-align:right;font-variant-numeric:tabular-nums;}
      .fma-panel-text{font-size:13.5px;line-height:1.5;}
      .fma-zoom{position:fixed;inset:0;z-index:2147483200;display:flex;align-items:center;justify-content:center;padding:32px;background:rgba(16,24,40,.5);color:var(--fm-text,#101828);font-size:14px;}
      .fma-zoom-card{display:flex;flex-direction:column;width:min(1100px,100%);max-height:100%;background:var(--fm-surface,#fff);border-radius:16px;box-shadow:0 24px 48px #10182838;overflow:hidden;cursor:default;outline:none;}
      .fma-zoom-head{flex:0 0 auto;display:flex;align-items:flex-start;gap:12px;padding:16px 16px 6px 22px;}
      .fma-zoom-head>div{flex:1;min-width:0;}
      .fma-zoom-head h3{margin:0;font-size:17px;font-weight:700;line-height:1.35;}
      .fma-zoom-head p{margin:4px 0 0;font-size:13px;color:var(--fm-text-3,#667085);}
      .fma-zoom-close{flex:0 0 auto;width:34px;height:34px;border:1px solid var(--fm-border,#e4e7ec);border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font-size:20px;cursor:pointer;}
      .fma-zoom-close:hover{background:var(--fm-surface-3,#f2f4f7);}
      .fma-zoom-body{flex:1;min-height:0;overflow:auto;padding:8px 22px 22px;display:flex;flex-direction:column;gap:16px;}
      .fma-zoom-body .fma-table-wrap{max-height:none;overflow:visible;}
      .fma-zoom-body .fma-table{font-size:13.5px;}
      .fma-zoom-body .fma-table th{background:var(--fm-surface-2,#f9fafb);}
      .fma-zoom-markdown .fm-markdown-table{margin:0;}
      .fma-zoom-markdown .fm-markdown-table table{font-size:14px;}
      @media (max-width:640px){
        .fma-zoom{padding:calc(env(safe-area-inset-top,0px) + 10px) 10px calc(env(safe-area-inset-bottom,0px) + 10px);}
        .fma-zoom-card{border-radius:14px;}
        .fma-zoom-head{padding:12px 12px 4px 16px;}
        .fma-zoom-body{padding:6px 12px 16px;}
      }
      .fma-drawer.fma-embedded{position:relative;inset:auto;width:100%;height:100%;min-height:0;flex:1;box-shadow:none;border:0;border-radius:0;}
      .fma-drawer.fma-embedded .fma-head{flex-shrink:0;}
      /* One conversation only (surface.conversations false, GP-304): no conversations list and no head above the messages. */
      .fma-drawer.fma-solo:not([data-voice=true]) .fma-head,.fma-drawer.fma-solo .fma-sidebar,.fma-drawer.fma-solo [data-fma=history]{display:none!important;}
      /* The composer drawn in the host's own place (surface.composerHost, GP-304). */
      .fma-composer.fma-composer-hosted{border-top:0;padding:0;color:var(--fm-text,#101828);font-size:14px;}
      /* A lively conversation (surface.intro, GP-304): a typing bubble, messages that pop in, then their replies. */
      .fma-msg.fma-typing{display:inline-flex;align-items:center;gap:4px;padding:12px 14px;}
      .fma-msg.fma-typing span{width:7px;height:7px;border-radius:50%;background:#98a2b3;animation:fmaTypingDot 1.1s ease-in-out infinite;}
      .fma-msg.fma-typing span:nth-child(2){animation-delay:.15s}.fma-msg.fma-typing span:nth-child(3){animation-delay:.3s}
      @keyframes fmaTypingDot{0%,60%,100%{transform:translateY(0);opacity:.45}30%{transform:translateY(-4px);opacity:1}}
      .fma-msg.assistant.fma-pop{transform-origin:0 100%;animation:fmaPop .42s cubic-bezier(.2,1.4,.4,1) both;}
      @keyframes fmaPop{0%{opacity:0;transform:translateY(10px) scale(.86)}60%{opacity:1}100%{opacity:1;transform:none}}
      .fma-pop-after{animation:fmaRise .32s cubic-bezier(.4,0,.2,1) .28s both;}
      @media (prefers-reduced-motion:reduce){.fma-msg.assistant.fma-pop,.fma-pop-after,.fma-msg.fma-typing span{animation:none;}}
      .fma-tooltip{position:fixed;z-index:4000;pointer-events:none;background:#101828;color:#fff;font-size:12px;font-weight:600;padding:6px 9px;border-radius:7px;box-shadow:0 6px 18px #10182833;white-space:nowrap;transform:translate(-50%,calc(-100% - 10px));}
      .fma-tooltip[hidden]{display:none;}
      .fma-panel-chip{align-self:flex-start;display:inline-flex;align-items:center;gap:7px;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);border-radius:10px;padding:7px 11px;font:inherit;font-size:12.5px;font-weight:700;color:var(--fm-text-2,#344054);cursor:pointer;}
      .fma-panel-chip:hover{border-color:var(--primary-readable,var(--primary,#175cd3));color:var(--primary-readable,var(--primary,#175cd3));}
      /* A widget's compact card in a message (agentic flows, GP-318): a tap opens it large beside the conversation. */
      .fma-wcard{align-self:flex-start;width:min(340px,92%);box-sizing:border-box;border:1px solid var(--fm-border,#e4e7ec);background:var(--fm-surface,#fff);border-radius:12px;padding:10px 12px 11px;cursor:pointer;transition:border-color .15s ease,box-shadow .15s ease;}
      .fma-wcard:hover{border-color:var(--primary-readable,var(--primary,#175cd3));box-shadow:0 2px 8px rgba(16,24,40,.06);}
      .fma-wcard-head{display:flex;align-items:center;gap:8px;min-width:0;}
      .fma-wcard-head>i{flex:none;width:24px;height:24px;display:grid;place-items:center;border-radius:7px;background:rgba(var(--primary-rgb,23,92,211),.1);color:var(--primary-readable,var(--primary,#175cd3));font-size:11px;}
      .fma-wcard-title{min-width:0;flex:1;font-weight:700;font-size:13px;color:var(--fm-text,#101828);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-wcard-open{flex:none;display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;padding:2px 4px;font:inherit;font-size:12px;font-weight:700;color:var(--primary-readable,var(--primary,#175cd3));cursor:pointer;}
      .fma-wcard-open i{font-size:10px;}
      .fma-wcard-rows{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;margin-top:9px;}
      .fma-wcard-row{min-width:0;display:flex;flex-direction:column;}
      .fma-wcard-row span{font-size:11px;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-wcard-row b{font-size:13px;font-weight:700;color:var(--fm-text,#101828);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-wcard-note{margin:8px 0 0;font-size:12px;line-height:1.4;color:var(--fm-text-2,#475467);}

      /* Conversation. */
      .fma-msgs{--fma-fade-top:0px;--fma-fade-bottom:0px;mask-image:linear-gradient(to bottom,transparent,#000 var(--fma-fade-top),#000 calc(100% - var(--fma-fade-bottom)),transparent);flex:1;min-height:0;overflow:auto;padding:14px;display:flex;flex-direction:column;gap:10px;}
      .fma-msgs > *{flex:0 0 auto;}
      /* An agent on the left keeps its scrollbar on the left (GP-345): the scroller runs right to left, its items run left to right again, and start/end alignment is swapped back so bubbles stay put. */
      :is(.fma-ws[data-side=left],.fma-drawer.fma-docked[data-side=left]) .fma-msgs{direction:rtl;}
      :is(.fma-ws[data-side=left],.fma-drawer.fma-docked[data-side=left]) .fma-msgs>*{direction:ltr;}
      :is(.fma-ws[data-side=left],.fma-drawer.fma-docked[data-side=left]) .fma-msgs>:is(.fma-msg.assistant,.fma-msg-source,.fma-actions,.fma-pending,.fma-panel-chip,.fma-wcard){align-self:flex-end;}
      :is(.fma-ws[data-side=left],.fma-drawer.fma-docked[data-side=left]) .fma-msgs>.fma-msg.user{align-self:flex-start;}
      .fma-msg{max-width:92%;border-radius:12px;padding:9px 12px;font-size:13.5px;line-height:1.45;word-wrap:break-word;}
      .fma-msg.user{align-self:flex-end;background:var(--primary-readable, var(--primary, #175cd3));color:#fff;border-bottom-right-radius:4px;white-space:pre-wrap;}
      .fma-msg.assistant{align-self:flex-start;background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text,#101828);border-bottom-left-radius:4px;}
      .fma-msg.assistant ul,.fma-msg.assistant ol{margin:4px 0;padding-left:20px;display:flex;flex-direction:column;gap:2px;}
      .fma-msg.assistant code{background:var(--fm-surface-3,#e7ebf0);border-radius:4px;padding:1px 5px;font-size:12.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}
      .fma-msg.assistant a{color:var(--primary-readable, var(--primary, #175cd3));font-weight:600;}
      /* Tables in a reply: start with the text, keep whole words, scroll inside their own frame when too wide (GP-554). */
      .fma-msg .fm-markdown-table,.fma-zoom-markdown .fm-markdown-table{max-width:100%;overflow-x:auto;margin:8px 0;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);overflow-wrap:normal;-webkit-overflow-scrolling:touch;}
      .fma-msg .fm-markdown-table table,.fma-zoom-markdown .fm-markdown-table table{width:100%;min-width:0;margin:0;border-collapse:collapse;font-size:12.5px;line-height:1.4;font-variant-numeric:tabular-nums;}
      .fma-msg .fm-markdown-table :is(th,td),.fma-zoom-markdown .fm-markdown-table :is(th,td){border:0;border-bottom:1px solid var(--fm-border,#eaecf0);padding:6px 10px;white-space:normal;word-break:normal;overflow-wrap:normal;hyphens:none;vertical-align:top;}
      .fma-msg .fm-markdown-table th,.fma-zoom-markdown .fm-markdown-table th{background:var(--fm-surface-2,#f9fafb);color:var(--fm-text-2,#475467);font-weight:700;}
      .fma-msg .fm-markdown-table tbody tr:last-child td,.fma-zoom-markdown .fm-markdown-table tbody tr:last-child td{border-bottom:0;}
      .fma-msg .fm-markdown-table td[style*="right"],.fma-zoom-markdown .fm-markdown-table td[style*="right"]{white-space:nowrap;}
      .fma-msg.assistant.failed{background:var(--fm-warning-soft,#fffaeb);border:1px solid var(--fm-warning-line,#fedf89);color:var(--fm-warning,#93370d);}
      .fma-msg-source{align-self:flex-start;display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;padding:0 2px;margin-bottom:-6px;font:inherit;font-size:11.5px;font-weight:700;color:var(--fm-text-3,#667085);cursor:pointer;}
      .fma-msg-source:hover{color:var(--primary-readable,var(--primary,#175cd3));}
      .fma-md-h{font-weight:800;margin:5px 0 2px;}
      .fma-md-gap{height:7px;}
      .fma-msg-changes{margin-top:8px;border-top:1px solid var(--fm-border,#e4e7ec);padding-top:7px;font-size:12px;color:var(--fm-text-2,#475467);}
      .fma-msg-changes .label{font-size:12px;font-weight:650;color:var(--fm-text-3,#667085);margin-bottom:3px;}
      .fma-msg-changes div.row{display:flex;gap:6px;align-items:baseline;}
      .fma-actions{align-self:flex-start;display:flex;flex-wrap:wrap;gap:7px;max-width:92%;}
      .fma-action{display:inline-flex;align-items:center;gap:7px;padding:7px 12px;border-radius:999px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font-weight:700;font-size:12.5px;cursor:pointer;transition:border-color .15s ease,background .15s ease,color .15s ease,transform .12s ease;}
      .fma-action:hover{border-color:var(--primary-readable, var(--primary, #175cd3));color:var(--primary-readable, var(--primary, #175cd3));background:rgba(var(--primary-rgb,23,92,211),.06);}
      .fma-action:active{transform:scale(.97);}
      .fma-action i{font-size:11px;}
      .fma-pending{align-self:flex-start;color:var(--fm-text-3,#667085);font-size:13px;display:flex;align-items:center;gap:8px;padding:4px 2px;}
      .fma-pending .dots span{animation:fmaPulse 1.2s infinite;display:inline-block;}
      .fma-pending .dots span:nth-child(2){animation-delay:.2s}.fma-pending .dots span:nth-child(3){animation-delay:.4s}
      @keyframes fmaPulse{0%,80%,100%{opacity:.25}40%{opacity:1}}
      @keyframes fmaRise{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}
      .fma-anim{animation:fmaRise .28s cubic-bezier(.4,0,.2,1) both;}
      .fma-welcome{align-self:stretch;text-align:center;color:var(--fm-text-3,#667085);padding:44px 18px 10px;}
      .fma-welcome i{font-size:24px;color:var(--primary-readable, var(--primary, #175cd3));margin-bottom:10px;display:block;}
      .fma-welcome .hi{font-weight:800;color:var(--fm-text,#101828);margin-bottom:4px;}
      .fma-welcome .hint{font-size:12.5px;line-height:1.5;}
      .fma-suggests{display:flex;flex-direction:column;gap:7px;margin-top:14px;}
      .fma-opener-replies{margin-top:auto;padding-top:10px;}
      .fma-opener-wait{visibility:hidden;}
      /* GP-646: the Full Screen pill on the last question's line; the question shrinks (its words wrap) before the pill drops.
         GP-652: the pill sits at the bottom right of the replies, level with the last question's bottom edge. */
      .fma-opener-replies{align-self:stretch;max-width:none;}
      .fma-opener-last{flex:1 1 auto;display:flex;flex-wrap:wrap;align-items:flex-end;gap:7px;min-width:0;max-width:100%;}
      .fma-opener-last>.fma-action{flex:1 1 9em;min-width:0;max-width:max-content;}
      .fma-opener-last>.fma-large-pill,.gx-faqs>.fma-large-pill{margin-left:auto;align-self:flex-end;}
      /* GP-652: no divider between the greeting's replies and the message box. */
      .fma-drawer[data-fma-opener-shown] .fma-composer{border-top:0;}
      .fma-suggest{border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);padding:9px 12px;text-align:left;cursor:pointer;font:inherit;font-size:12.5px;font-weight:600;color:var(--fm-text-2,#344054);transition:background .15s ease,border-color .15s ease,transform .12s ease;}
      .fma-suggest:hover{background:var(--fm-surface-2,#f9fafb);border-color:var(--fm-border-strong,#98a2b3);transform:translateX(2px);}
      .fma-empty{color:var(--fm-text-4,#98a2b3);text-align:center;padding:22px 8px;font-weight:600;}

      /* Agent configuration view. */
      .fma-agent{align-self:stretch;display:flex;flex-direction:column;gap:12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);padding:16px;}
      .fma-agent-top{display:flex;gap:12px;align-items:flex-start;}
      .fma-agent-top .icon{flex:0 0 auto;width:40px;height:40px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;background:rgba(var(--primary-rgb,23,92,211),.1);color:var(--primary-readable,var(--primary,#175cd3));font-size:16px;}
      .fma-agent-top h2{margin:0;font-size:17px;}
      .fma-agent-top p{margin:3px 0 0;color:var(--fm-text-2,#475467);line-height:1.45;}
      .fma-agent-facts{display:grid;grid-template-columns:auto 1fr;gap:5px 14px;margin:0;font-size:13px;}
      .fma-agent-facts dt{color:var(--fm-text-3,#667085);}
      .fma-agent-facts dd{margin:0;color:var(--fm-text,#101828);min-width:0;}
      .fma-status-pill{display:inline-flex;align-items:center;gap:5px;font-weight:700;font-size:12px;border-radius:999px;padding:2px 8px;background:#ecfdf3;color:#067647;}
      .fma-status-pill.paused{background:var(--fm-surface-3,#f2f4f7);color:var(--fm-text-2,#475467);}
      .fma-status-pill.done{background:#eff8ff;color:#175cd3;}
      .fma-status-pill.failed{background:#fef3f2;color:#b42318;}
      .fma-agent details{font-size:13px;color:var(--fm-text-2,#344054);}
      .fma-agent summary{cursor:pointer;font-weight:700;color:var(--fm-text-2,#475467);}
      .fma-agent details p{white-space:pre-wrap;line-height:1.45;margin:6px 0 0;}
      .fma-agent-actions{display:flex;flex-wrap:wrap;gap:7px;}
      .fma-btn{display:inline-flex;align-items:center;gap:7px;border:1px solid var(--fm-border-strong,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);border-radius:9px;padding:7px 12px;font:inherit;font-size:13px;font-weight:700;cursor:pointer;}
      .fma-btn:hover{background:var(--fm-surface-2,#f9fafb);}
      .fma-btn.primary{background:var(--primary-readable,var(--primary,#175cd3));border-color:transparent;color:#fff;}
      .fma-btn.primary:hover{filter:brightness(1.06);}
      .fma-btn.danger{color:#b42318;}
      .fma-btn:disabled{opacity:.55;cursor:default;}
      .fma-agent-runs{display:flex;flex-direction:column;gap:6px;}
      .fma-agent-runs h3,.fma-agent-chat-label{margin:0;font-size:11px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--fm-text-3,#667085);}
      .fma-run{display:flex;gap:10px;font-size:12.5px;color:var(--fm-text-2,#344054);}
      .fma-run time{flex:0 0 auto;width:74px;color:var(--fm-text-3,#667085);}
      .fma-run span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      .fma-agent-note{font-size:12px;color:var(--fm-text-3,#667085);}
      .fma-agent-chat-label{align-self:stretch;display:flex;align-items:center;gap:10px;margin-top:6px;}
      .fma-agent-chat-label:after{content:'';flex:1;height:1px;background:#e4e7ec;}

      /* Settings. */
      .fma-settings{flex:1;min-height:0;overflow:auto;padding:16px;display:flex;flex-direction:column;gap:14px;}
      .fma-settings h2{font-size:17px;margin:0}.fma-settings p{color:var(--fm-text-3,#667085);margin:0;line-height:1.45}
      .fma-settings label{font-weight:700;display:flex;flex-direction:column;gap:6px}
      .fma-settings textarea,.fma-settings input[type=text]{width:100%;box-sizing:border-box;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:9px;padding:10px;font:inherit;resize:vertical}
      .fma-settings button{align-self:flex-start;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:8px;background:var(--fm-surface,#fff);padding:8px 11px;cursor:pointer;font:inherit}
      .fma-settings .fma-memory{display:flex;gap:6px;align-items:center}.fma-settings .fma-memory input{flex:1;min-width:0}
      .fma-settings .fma-status{font-size:12px;color:var(--fm-text-2,#475467)}
      .fma-settings-tabs{flex:0 0 auto;display:flex;flex-wrap:wrap;gap:5px;padding-bottom:5px;border-bottom:1px solid var(--fm-border,#e4e7ec);}
      .fma-settings-tabs button{flex:0 0 auto;white-space:nowrap;border:0;border-radius:8px;background:transparent;color:var(--fm-text-3,#667085);padding:8px 10px;font-weight:700;}
      .fma-settings-tabs button[aria-selected=true]{background:rgba(var(--primary-rgb,23,92,211),.1);color:var(--primary-readable,var(--primary,#175cd3));}
      .fma-settings-section{flex:0 0 auto;display:none;flex-direction:column;gap:14px;max-width:820px;width:100%;margin:0 auto;padding:18px 0 30px;}
      .fma-settings-section[data-active=true]{display:flex;}
      .fma-settings-card{display:flex;flex-direction:column;gap:12px;border:1px solid var(--fm-border,#e4e7ec);border-radius:13px;padding:16px;background:var(--fm-surface,#fff);}
      .fma-settings-card h3{font-size:15px;margin:0;}
      .fma-settings-card small{font-size:12px;color:var(--fm-text-3,#667085);line-height:1.4;}
      .fma-settings .fma-toggle-row{display:flex;flex-direction:row;align-items:center;justify-content:space-between;gap:15px;padding:9px 0;cursor:pointer;}
      .fma-toggle-row+.fma-toggle-row{border-top:1px solid var(--fm-border,#edf0f4);}
      .fma-toggle-row span{display:flex;flex-direction:column;gap:3px;min-width:0;}
      .fma-settings .fma-toggle{appearance:none;-webkit-appearance:none;flex:0 0 auto;width:42px;height:24px;margin:0;border:0;border-radius:999px;background:#cbd5e1;position:relative;cursor:pointer;transition:background .15s ease;}
      .fma-toggle:before{content:'';position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px #10182833;transition:transform .15s ease;}
      .fma-toggle:checked{background:var(--primary-readable,var(--primary,#175cd3));}
      .fma-toggle:checked:before{transform:translateX(18px);}
      .fma-toggle:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#175cd3));outline-offset:3px;}
      .fma-settings .fma-settings-primary{background:var(--primary-readable,var(--primary,#175cd3));color:#fff;border-color:transparent;font-weight:700;}
      .fma-agent-card{display:flex;flex-direction:column;gap:10px;border-top:1px solid var(--fm-border,#e4e7ec);padding:14px 0;}
      .fma-agent-card:first-child{border-top:0;}
      .fma-agent-row{display:flex;align-items:flex-start;gap:12px;padding:12px 0;border-top:1px solid var(--fm-border,#edf0f4);}
      .fma-agent-row:first-of-type{border-top:0;}
      .fma-agent-row .info{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;}
      .fma-agent-row .info strong{font-size:14px;}
      .fma-agent-row .info span{font-size:12.5px;color:var(--fm-text-3,#667085);}
      .fma-settings .fma-agent-row .fma-agent-actions button{padding:6px 10px;font-size:12.5px;font-weight:700;}

      /* Composer. */
      .fma-composer{position:relative;flex:0 0 auto;display:flex;flex-direction:column;gap:7px;padding:11px 13px;border-top:1px solid var(--fm-border,#e4e7ec);}
      .fma-drawer[data-window=full] .fma-composer{border-top:0;padding-top:6px;padding-bottom:16px;}
      .fma-compose-shell{display:flex;align-items:flex-end;gap:2px;min-height:54px;padding:5px 7px;border:1px solid var(--fm-border,#e4e7ec);border-radius:28px;background:var(--fm-surface,#fff);box-shadow:0 3px 14px #10182812;}
      .fma-compose-shell:focus-within{border-color:var(--primary-readable,var(--primary,#175cd3));}
      .fma-compose-shell textarea{flex:1;min-width:0;box-sizing:border-box;resize:none;border:0;background:transparent!important;padding:9px 5px;font:inherit;line-height:22px;height:40px;min-height:40px;outline:none;overflow-y:hidden;transition:height .14s ease;}
      .fma-compose-shell textarea:placeholder-shown{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;}
      .fma-compose-shell textarea{overflow-x:hidden;}
      .fma-compose-icon{flex:0 0 auto;align-self:flex-end;width:40px;height:40px;border:0;border-radius:50%;background:transparent;color:var(--fm-text-2,#344054);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:16px;}
      .fma-compose-icon[data-fma=mic],.fma-compose-icon[data-fma=voice]{width:32px;}
      .fma-compose-icon:hover{background:var(--fm-surface-3,#f2f4f7);}
      .fma-send{align-self:flex-end;width:40px;height:40px;border-radius:50%;border:none;cursor:pointer;background:var(--primary-readable,var(--primary,#175cd3));color:#fff;display:none;align-items:center;justify-content:center;font-size:15px;transition:filter .15s ease,transform .12s ease;}
      .fma-composer[data-can-send=true] .fma-send{display:inline-flex;}
      .fma-send:hover{filter:brightness(1.08);}
      .fma-send:active{transform:scale(.95);}
      .fma-send:disabled{opacity:.5;cursor:default;}
      .fma-attachments{display:flex;flex-wrap:wrap;gap:6px;}
      .fma-composer[data-dropping=true] .fma-compose-shell{border-color:var(--primary-readable,var(--primary,#175cd3));border-style:dashed;background:color-mix(in srgb,var(--primary-readable,var(--primary,#175cd3)) 7%,var(--fm-surface,#fff));box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,var(--primary,#175cd3)) 18%,transparent);}
      .fma-attachments:empty{display:none;}
      .fma-attachment{display:flex;align-items:center;gap:6px;max-width:100%;border:1px solid var(--fm-border,#e4e7ec);border-radius:999px;padding:5px 8px;font-size:12px;background:var(--fm-surface-2,#f8fafc);}
      .fma-attachment span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px;}
      .fma-attachment button{border:0;background:transparent;cursor:pointer;color:var(--fm-text-3,#667085);}
      .fma-attach-menu{position:absolute;bottom:calc(100% - 10px);left:15px;z-index:5;display:flex;flex-direction:column;min-width:170px;padding:5px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);box-shadow:0 8px 24px #10182824;}
      .fma-attach-menu[hidden]{display:none;opacity:0;translate:0 6px;}
      .fma-attach-menu{transform-origin:0 100%;transition:opacity .16s ease,translate .2s cubic-bezier(.2,.8,.25,1),display .2s allow-discrete;}
      @starting-style{.fma-attach-menu:not([hidden]){opacity:0;translate:0 6px;}}
      @media (prefers-reduced-motion:reduce){.fma-attach-menu{transition:none;}}
      .fma-attach-menu button{border:0;background:transparent;text-align:left;padding:10px;border-radius:8px;cursor:pointer;font:inherit;}
      .fma-attach-menu button:hover{background:var(--fm-surface-3,#f2f4f7);}
      .fma-recording{display:none;align-items:center;gap:10px;flex:1;min-width:0;height:40px;}
      .fma-composer[data-recording=true] .fma-recording{display:flex;}
      .fma-composer[data-recording=true] textarea,.fma-composer[data-recording=true] [data-fma=attach],.fma-composer[data-recording=true] [data-fma=mic]{display:none;}
      .fma-recording-time{font-size:12px;color:var(--fm-text-3,#667085);font-variant-numeric:tabular-nums;}
      .fma-wave{display:block;flex:1;min-width:0;width:100%;height:28px;color:var(--primary-readable,var(--primary,#175cd3));}
      @media(max-width:420px){.fma-drawer[data-voice=true] .fma-head .fm-window-controls button,.fma-drawer[data-voice=true] .fma-head .fma-visuals-toggle{width:24px;} .fma-drawer[data-voice=true] .fma-head{gap:4px;}}
      @media (prefers-reduced-motion:reduce){.fma-compose-shell textarea{transition:none;}.fma-anim,.fma-panel.flash{animation:none;}}

      /* The large view (global-assistant.md "Large view"): a preview card, the Full Screen pill, the modal. */
      .fma-preview{display:flex;align-items:center;gap:10px;width:100%;max-width:440px;margin:6px 0 2px;padding:9px 10px 9px 9px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:inherit;text-align:left;cursor:pointer;box-shadow:0 1px 2px rgba(16,24,40,.05);transition:border-color .15s,box-shadow .15s,transform .15s;box-sizing:border-box;}
      .fma-preview:hover{border-color:var(--primary-readable,var(--primary,#175cd3));box-shadow:0 4px 14px rgba(16,24,40,.08);transform:translateY(-1px);}
      .fma-preview:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#175cd3));outline-offset:2px;}
      .fma-preview.is-active{border-color:var(--primary-readable,var(--primary,#175cd3));background:color-mix(in srgb,var(--primary,#175cd3) 5%,var(--fm-surface,#fff));}
      .fma-preview-icon{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:color-mix(in srgb,var(--primary,#175cd3) 12%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#175cd3));font-size:14px;}
      .fma-preview-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;}
      .fma-preview-text b{font-size:13px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-preview-text span{font-size:12px;color:var(--fm-text-2,#475467);line-height:1.3;}
      .fma-preview-go{flex:none;display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:var(--primary,#175cd3);color:#fff;font-size:12px;font-weight:650;}
      .fma-preview.is-active .fma-preview-go{background:transparent;color:var(--primary-readable,var(--primary,#175cd3));padding:5px 4px;}
      .fma-panel>.fma-panel-large{position:absolute;right:38px;top:8px;z-index:2;width:24px;height:24px;min-width:24px;min-height:24px;border-radius:7px;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);box-shadow:0 1px 3px #10182812;color:var(--fm-text-3,#667085);font-size:11px;}
      .fma-panel>.fma-panel-large:hover{color:var(--primary-readable,var(--primary,#175cd3));}
      .fma-large-row{display:flex;justify-content:flex-end;padding:0 2px 5px;}
      .fma-large-row[hidden],.fma-large-pill[hidden]{display:none!important;}
      .fma-large-pill{flex:none;margin-left:auto;display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:3px 11px;border:0;border-radius:14px;background:var(--primary,#175cd3);color:#fff;font:inherit;font-size:12px;font-weight:650;line-height:1.2;cursor:pointer;box-shadow:0 1px 3px rgba(16,24,40,.12);transition:filter .15s,transform .15s;}
      .fma-large-pill:hover{filter:brightness(1.08);transform:translateY(-1px);}
      .fma-large-pill:focus-visible{outline:2px solid var(--primary,#175cd3);outline-offset:2px;}
      .fma-large-pill i{font-size:11px;}
      /* The large view is an agentic workflow (GP-604): the workflow library's frame (.fmaf, styles from flows/agentic.js),
         its title top left and X top right with no line under them, and the workspace beside it with no line between: the
         conversation centred while nothing is shown, sliding left when something opens on the right. */
      .fma-large{position:fixed;inset:0;z-index:2147483250;display:flex;padding:16px;box-sizing:border-box;background:rgba(15,23,42,.42);opacity:0;transition:opacity .22s ease;}
      .fma-large.is-open{opacity:1;}
      .fma-large>.fma-large-dialog{position:relative;flex:1;min-width:0;display:flex;flex-direction:column;background:var(--fm-surface,#fff);border-radius:16px;box-shadow:0 40px 120px rgba(15,23,42,.32);overflow:hidden;transform:translateY(10px) scale(.98);transition:transform .32s cubic-bezier(.2,.8,.25,1);}
      .fma-large.is-open>.fma-large-dialog{transform:none;}
      .fma-large-head{flex:none;display:flex;align-items:center;min-width:0;}
      .fma-large-tabs:empty{display:none;}
      .fma-large .fmaf-titles h2{color:var(--fm-text,#101828);}
      .fma-large .fma-large-tabs{background:var(--fm-surface-3,#f2f4f7);}
      .fma-large .fma-large-tabs>.fmaf-chip{color:var(--fm-text-3,#667085);}
      .fma-large .fma-large-tabs>.fmaf-chip[aria-selected=true]{background:var(--fm-surface,#fff);color:var(--fm-text,#101828);}
      .fma-large-tab span{max-width:200px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
      .fma-large-body{flex:1;min-height:0;display:flex;}
      .fma-large .fmaf-ws .fma-large-chat{background:transparent;}
      .fma-large .fma-ws-content{position:relative;overflow:hidden;}
      .fma-large-content{position:absolute;inset:0;overflow:auto;display:flex;flex-direction:column;box-sizing:border-box;padding:12px 40px 40px 12px;}
      .fma-large-flow{flex:1;min-height:0;display:flex;flex-direction:column;border-radius:14px;overflow:hidden;box-shadow:0 0 0 1px #eaecf0;}
      .fma-large-flow>*{flex:1;min-height:0;}
      .fma-large-panel{padding:12px 0;}
      .fma-large-empty{margin:auto;max-width:340px;padding:32px 20px;display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;color:var(--fm-text-3,#667085);font-size:13px;line-height:1.45;}
      .fma-large-empty i{font-size:22px;color:var(--fm-text-4,#98a2b3);}
      .fma-large-empty.is-error i{color:#d92d20;}
      .fma-large .fma-drawer.fma-in-large,.fma-large .fma-drawer.fma-in-large[hidden]{position:relative!important;inset:auto!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;width:auto!important;height:auto!important;max-width:none!important;max-height:none!important;flex:1!important;min-height:0!important;margin:0!important;padding:0!important;transform:none!important;opacity:1!important;pointer-events:auto!important;display:flex!important;background:transparent!important;border:0!important;border-radius:0!important;box-shadow:none!important;}
      .fma-large .fma-drawer.fma-in-large:after{display:none!important;}
      .fma-large .fma-drawer.fma-in-large .fma-dock-split{display:none!important;}
      .fma-large .fma-drawer.fma-in-large:not([data-voice=true]) .fma-head{display:none;}
      .fma-large .fma-drawer.fma-in-large :is(.fma-body,.fma-content,.fma-main,.fma-stage,.fma-msgs,.fma-composer){background:transparent;}
      .fma-large .fma-drawer.fma-in-large .fma-msg.assistant{background:var(--fm-surface-3,#f2f4f7);box-shadow:none;}
      .fma-large .fma-drawer.fma-in-large[data-fma-opener-shown] .gx-faqs-wrap{display:none!important;}
      .fma-large .fma-drawer.fma-in-large .fma-composer{border-top:0;padding-bottom:16px;}
      /* Narrow: what was shown on top, the conversation under it (never one side at a time, as a phone's workspace is). */
      @media (max-width:900px){
        .fma-large{padding:0;}
        .fma-large>.fma-large-dialog{border-radius:0;}
        .fma-large .fma-large-dialog .fma-ws.fma-large-ws{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1.15fr) minmax(0,1fr);grid-template-areas:"content" "chat";}
        .fma-large .fma-large-dialog .fma-ws.fma-large-ws[data-content=empty]{grid-template-rows:0 minmax(0,1fr);}
        .fma-large .fma-large-dialog .fma-ws.fma-large-ws>.fma-ws-chat{grid-area:chat;display:flex;}
        .fma-large .fma-large-dialog .fma-ws.fma-large-ws>.fma-ws-content{grid-area:content;display:block;}
        .fma-large .fma-large-dialog .fma-ws.fma-large-ws[data-content=empty]>.fma-ws-content{visibility:hidden;}
        .fma-large-content{padding:8px 12px 12px;}
      }
      /* The page's assistant in full screen is a window (GP-678): its controls sit top right, and it can fill the content
         area, float or be minimized over the app. Only the full screen form dims and blocks the page. */
      .fma-large[data-window-mode]{padding:0;}
      .fma-large[data-window-mode]:not([data-window-mode=modal],[data-window-mode=fullscreen]){background:transparent;pointer-events:none;}
      .fma-large[data-window-mode]>.fma-large-dialog{pointer-events:auto;}
      .fma-large>.fma-large-dialog:is([data-window=modal],[data-window=full],[data-window=fullscreen]){border:0;}
      .fma-large>.fma-large-dialog:is([data-window=full],[data-window=fullscreen]){border-radius:0;box-shadow:none;}
      .fma-large>.fma-large-dialog[data-window=floating]{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;box-shadow:0 18px 60px rgba(16,24,40,.26);}
      .fma-large>.fma-large-dialog[data-window=floating]>.fma-large-head{padding:10px 12px 6px 18px;cursor:move;touch-action:none;user-select:none;}
      .fma-large-controls{flex:none;display:flex;align-items:center;}
      .fma-large-controls .fm-window-controls button{width:32px;height:32px;border-radius:8px;color:var(--fm-text-3,#667085);font-size:13px;}
      .fma-large-controls .fm-window-controls button:not([data-window-action=close]):hover{background:rgba(15,23,42,.06);color:var(--fm-text-2,#344054);}
      .fma-large-controls .fm-window-controls button[aria-pressed=true]{background:var(--fm-surface-3,#eaecf0);color:var(--fm-text,#101828);}
      .fma-large-controls .fm-window-controls button[data-window-action=close]{font-size:16px;}
      /* Minimized: the bar every window shares (window-manager.js, GP-153). */
      .fma-large>.fma-large-dialog[data-window=minimized]{border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:7px;box-shadow:0 14px 42px #10182826;}
      .fma-large>.fma-large-dialog[data-window=minimized]>.fma-large-body,.fma-large>.fma-large-dialog[data-window=minimized]>.fma-large-head>:is(.fmaf-break,.fma-large-tabs){display:none!important;}
      .fma-large>.fma-large-dialog[data-window=minimized]>.fma-large-head{flex-wrap:nowrap;box-sizing:border-box;height:30px;min-height:30px;gap:var(--fm-min-gap);padding:0 2px 0 8px;cursor:pointer;}
      .fma-large>.fma-large-dialog[data-window=minimized] .fmaf-mark{width:18px;height:18px;border-radius:0;background:none;font-size:var(--fm-min-icon-size);}
      .fma-large>.fma-large-dialog[data-window=minimized] .fmaf-titles{display:flex;align-items:center;gap:6px;}
      .fma-large>.fma-large-dialog[data-window=minimized] .fmaf-titles h2{font-size:var(--fm-min-font-size);font-weight:var(--fm-min-font-weight);color:var(--fm-min-color);letter-spacing:0;}
      .fma-large>.fma-large-dialog[data-window=minimized] .fm-window-controls button{width:var(--fm-min-button-width);height:28px;border-radius:6px;font-size:12px;}
      .fma-large>.fma-large-dialog[data-window=minimized] .fm-window-controls button:not([data-window-action=minimize],[data-window-action=close]){display:none;}
      /* A narrow window on a wide page is laid out as a narrow page is. */
      .fma-large>.fma-large-dialog[data-window-narrow=true]:not([data-window=minimized])>.fma-large-head{flex-wrap:wrap;row-gap:8px;}
      .fma-large-dialog[data-window-narrow=true] .fmaf-break{display:block;order:4;flex-basis:100%;height:0;}
      .fma-large-dialog[data-window-narrow=true] .fma-large-tabs{order:5;max-width:100%;}
      .fma-large .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1.15fr) minmax(0,1fr);grid-template-areas:"content" "chat";}
      .fma-large .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws[data-content=empty]{grid-template-rows:0 minmax(0,1fr);}
      .fma-large .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws>.fma-split{display:none;}
      .fma-large .fma-large-dialog[data-window-narrow=true] .fma-large-content{padding:8px 12px 12px;}
      /* The assistant as a page (surface.page, GP-770): the large view in its host's place. The question and the message box
         sit together in the middle until something is sent, then the box glides to the bottom. */
      .fma-large.fma-page{position:relative;inset:auto;z-index:0;flex:1;width:100%;height:100%;min-height:0;padding:0;background:none;overflow:hidden;}
      .fma-large.fma-page>.fma-large-dialog{background:none;border-radius:0;box-shadow:none;transform:none;transition:none;}
      .fma-page .fma-ws{--fma-page-ease:.42s cubic-bezier(.2,.8,.25,1);--fma-ws-gap:28px;--fma-ws-chat-min:340px;transition:grid-template-columns var(--fma-page-ease),grid-template-rows var(--fma-page-ease);}
      .fma-page .fma-ws .fma-ws-chat{transition:padding-inline var(--fma-page-ease);}
      .fma-page .fma-ws .fma-ws-agent{padding:0;}
      .fma-page .fma-ws[data-content=empty]:not([data-chat=hidden]) .fma-ws-chat{padding-inline:max(0px,calc((100% - 840px) / 2));}
      .fma-page .fma-drawer.fma-in-large .fma-msg.assistant{background:var(--fm-surface,#fff);}
      .fma-page .fma-drawer.fma-in-large .fma-action{font-size:13px;font-weight:600;}
      .fma-page .fma-drawer.fma-in-large .fma-msgs{padding:18px 20px 14px;}
      .fma-page .fma-drawer.fma-in-large .fma-composer{padding:6px 16px 18px;}
      .fma-page .fma-composer .gx-faqs-wrap,.fma-page .fma-large-row{display:none!important;}
      .fma-page .fma-content:after{content:"";flex:0 0 0px;transition:flex-grow var(--fma-page-ease);}
      .fma-page .fma-drawer[data-fma-opener-shown]:not([data-view=settings]) .fma-content:after{flex-grow:.82;}
      .fma-page-hi{margin-top:auto;padding:0 8px 14px;text-align:center;font-size:28px;line-height:1.25;font-weight:700;letter-spacing:-.02em;color:var(--fm-text,#101828);animation:fmaRise .4s cubic-bezier(.2,.8,.25,1) both;}
      .fma-page-starters{display:grid;grid-template-rows:0fr;margin-bottom:-7px;opacity:0;visibility:hidden;transition:grid-template-rows .3s cubic-bezier(.2,.8,.25,1),margin-bottom .3s cubic-bezier(.2,.8,.25,1),opacity .18s ease,visibility 0s .3s;}
      .fma-page-starters>.fma-actions{min-height:0;overflow:hidden;max-width:none;justify-content:center;gap:8px;margin:0;padding:0 2px;}
      .fma-page .fma-drawer[data-fma-opener-shown] .fma-page-starters[data-ready]{grid-template-rows:1fr;margin-bottom:0;opacity:1;visibility:visible;transition-delay:0s;}
      .fma-page .fma-drawer[data-fma-opener-shown] .fma-page-starters>.fma-actions{padding-block:9px 3px;}
      /* What is shown comes in from its own side and leaves the same way. */
      .fma-page .fma-ws>.fma-ws-content{transition:opacity .28s ease .08s,transform var(--fma-page-ease);}
      .fma-page .fma-ws[data-content=empty]:not([data-chat=hidden])>.fma-ws-content{visibility:hidden;opacity:0;transform:translateX(28px);transition:opacity .16s ease,transform .28s ease,visibility 0s .28s;}
      .fma-page .fma-large-content{padding:12px 22px 22px 0;}
      .fma-page .fma-large-content.is-in{animation:fmaPageIn .34s cubic-bezier(.2,.8,.25,1) both;}
      @keyframes fmaPageIn{from{opacity:0;}to{opacity:1;}}
      .fma-page .fma-large-panel{padding:0;}
      .fma-page .fma-large-content fm-platform-widget[data-sizing=fill]{border-radius:14px;overflow:clip;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws{--fma-ws-gap:0px;grid-template-rows:minmax(0,1fr) minmax(0,1fr);}
      .fma-page .fma-large-dialog[data-window-narrow=true][data-room=wide] .fma-ws.fma-large-ws{grid-template-rows:minmax(0,1.7fr) minmax(0,1fr);}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws[data-content=empty]{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,0fr) minmax(0,1fr);}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws>.fma-ws-chat{grid-area:chat;display:flex;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws>.fma-ws-content{grid-area:content;display:block;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-ws.fma-large-ws[data-content=empty]>.fma-ws-content{transform:translateY(-16px);}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-large-content{padding:4px 14px 10px;}
      /* A phone: the message box stays at the bottom, the starters over it, the question in the middle. */
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-drawer[data-fma-opener-shown]:not([data-view=settings]) .fma-content:after{flex-grow:0;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-page-hi{margin-block:auto;font-size:24px;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-page-starters{order:-1;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-drawer.fma-in-large .fma-composer{padding:6px 12px 12px;}
      .fma-page .fma-large-dialog[data-window-narrow=true] .fma-drawer.fma-in-large .fma-msgs{padding:12px 14px;}
      .fma-page>.fma-page-scrim{position:absolute;inset:0;z-index:3;background:rgba(15,23,42,.18);opacity:0;visibility:hidden;transition:opacity .24s ease,visibility 0s .24s;}
      .fma-page[data-sidebar=true]>.fma-page-scrim{opacity:1;visibility:visible;transition-delay:0s;}
      .fma-page>.fma-sidebar{display:flex;position:absolute;inset:0 auto 0 0;z-index:4;width:min(84%,320px);visibility:hidden;transform:translateX(-102%);transition:transform .3s cubic-bezier(.2,.8,.25,1),visibility 0s .3s;background:var(--fm-surface,#fff);border-right:1px solid var(--fm-border,#e4e7ec);color:var(--fm-text,#101828);}
      .fma-page[data-sidebar=true]>.fma-sidebar{transform:none;visibility:visible;transition-delay:0s;box-shadow:12px 0 28px #10182824;}
      .fma-page-tabs{display:flex;gap:6px;min-width:0;overflow-x:auto;scrollbar-width:none;}
      .fma-page-tabs::-webkit-scrollbar{display:none;}
      .fma-page-tab{flex:none;display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 12px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--fm-text-3,#667085);font:inherit;font-size:12.5px;font-weight:650;cursor:pointer;transition:background .15s,color .15s,border-color .15s;}
      .fma-page-tab>span{max-width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
      @media (max-width:640px){.fma-page-tab>span{max-width:120px;}}
      .fma-page-tab>i{font-size:11px;}
      .fma-page-tab>.fa-xmark{width:0;opacity:0;margin-left:-7px;overflow:hidden;transition:width .2s ease,opacity .2s ease,margin .2s ease;}
      .fma-page-tab:hover{color:var(--fm-text,#101828);background:var(--fm-surface-3,#f2f4f7);}
      .fma-page-tab.is-active{background:var(--fm-surface,#fff);border-color:var(--fm-border,#e4e7ec);color:var(--fm-text,#101828);}
      .fma-page-tab.is-active>.fa-xmark{width:10px;opacity:.65;margin-left:1px;}
      .fma-page-tab:focus-visible{outline:2px solid var(--primary-readable,var(--primary,#175cd3));outline-offset:-2px;}
      .fma-page-tab.is-new{animation:fmaRise .32s cubic-bezier(.2,.8,.25,1) both;}
      @media (prefers-reduced-motion:reduce){.fma-page :is(.fma-ws,.fma-ws-chat,.fma-ws-content,.fma-large-content,.fma-content:after,.fma-page-hi,.fma-page-starters),.fma-page .fma-content:after,.fma-page>:is(.fma-sidebar,.fma-page-scrim),.fma-page-tab{transition:none!important;animation:none!important;}}
      @media (prefers-reduced-motion:reduce){.fma-large,.fma-large-dialog,.fma-preview,.fma-large-pill{transition:none;}.fma-large>.fma-large-dialog{transform:none;}}

      /* Full workspace: centered conversation, or conversation on the right of the dashboard. */
      .fma-drawer[data-window=full] .fma-msgs,.fma-drawer[data-window=full] .fma-settings{padding-top:6px;padding-left:max(20px,calc((100% - 850px)/2));padding-right:max(20px,calc((100% - 850px)/2));}
      .fma-drawer[data-window=full][data-board=open] .fma-msgs{padding:28px clamp(28px,4vw,64px) 36px;}
      .fma-drawer[data-window=full][data-board=open] .fma-thread-bar{padding-left:58px;}
      .fma-drawer[data-window=full] .fma-composer{padding-left:max(20px,calc((100% - 850px)/2));padding-right:max(20px,calc((100% - 850px)/2));}
      .fma-drawer[data-window=full] .fma-msg{max-width:75%;}
      .fma-drawer[data-window=full][data-board=open] .fma-msg{max-width:88%;}
      @media (min-width:641px){.fma-attach-menu [data-fma=pickCamera]{display:none;}}
      @media (max-width:640px){.fma-drawer[data-window=full] .fma-head{left:14px;right:14px;justify-content:space-between}.fma-drawer[data-window=full] .fma-sidebar{display:none}.fma-drawer[data-window=full] .fma-sidebar-toggle{display:inline-flex}.fma-drawer[data-window=full][data-sidebar-open=true] .fma-sidebar{display:flex;position:absolute;inset:0 auto 0 0;z-index:6;width:min(78%,320px);box-shadow:12px 0 28px #10182824}.fma-drawer[data-window=full] .fma-msgs,.fma-drawer[data-window=full] .fma-settings,.fma-drawer[data-window=full] .fma-composer{padding-left:14px;padding-right:14px}.fma-drawer[data-window=full] .fma-msg{max-width:92%;}.fma-drawer[data-window=full] .fma-thread-bar{padding-left:58px;}}
    `;
    document.head.appendChild(style);
  }

  // ── DOM ──────────────────────────────────────────────────────────────────

  function build(){
    if (state.built) return;
    injectCss();
    const drawer = document.createElement('div');
    drawer.className = 'fma-drawer';
    if (!embedded) drawer.id = 'platformAssistantDrawer';
    if (embedded) { drawer.classList.add('fma-embedded'); drawer.dataset.window = 'docked'; }
    if (embedded && surface.conversations === false) drawer.classList.add('fma-solo');
    drawer.hidden = true;
    drawer.dataset.board = 'none';
    drawer.innerHTML = `
      <div class="fma-head">
        <button type="button" class="fma-icon-btn fma-sidebar-toggle" data-fma="history" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_ee81752261cfa1","Conversations") ?? "Conversations")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_f421bede1a732b","Open conversations") ?? "Open conversations")}" aria-expanded="false"><i class="fas fa-bars-staggered" aria-hidden="true"></i></button>
        <div class="fma-tray-identity fm-window-minimized-identity"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><span class="fma-head-title" data-fma="headTitle"></span></div>
        <span class="fma-voice-indicator" data-fma="voiceIndicator" role="img" aria-label="Voice conversation active" hidden><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
        <button type="button" class="fma-icon-btn ghost fma-visuals-toggle" data-fma="visualsToggle" title="Close panel view" aria-label="Close panel view" aria-pressed="true" hidden><i class="fas fa-chart-pie" aria-hidden="true"></i></button>
        <button type="button" class="fma-icon-btn ghost fma-visuals-toggle" data-fma="boardSide" aria-label="Move panels to the right" title="Move panels to the right" hidden><i class="fas fa-right-left" aria-hidden="true"></i></button>
        ${embedded && surface.onPin ? '<button type="button" class="fma-icon-btn ghost" data-fma="pinSurface" aria-label="Pin assistant" title="Pin assistant"><i class="fas fa-thumbtack"></i></button>' : ''}
        ${embedded && surface.onClose ? '<button type="button" class="fma-icon-btn ghost" data-fma="closeSurface" title="Close assistant" aria-label="Close assistant"><i class="fas fa-xmark" aria-hidden="true"></i></button>' : ''}
      </div>
      <div class="fma-body" data-fma="body">
      <aside class="fma-sidebar" data-fma="sidebar" aria-label="Assistant conversations">
        <div class="fma-nav-head">
          <span class="name"><span class="fma-logo" aria-hidden="true"></span><span data-fma="navName">Assistant</span></span>
          <button type="button" class="fma-icon-btn ghost" data-fma="new" title="New side chat" aria-label="New side chat"><i class="fas fa-plus" aria-hidden="true"></i></button>
          <button type="button" class="fma-icon-btn ghost" data-fma="settings" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4de5354dc7d33d","Assistant settings") ?? "Assistant settings")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4de5354dc7d33d","Assistant settings") ?? "Assistant settings")}"><i class="fas fa-gear" aria-hidden="true"></i></button>
        </div>
        <nav class="fma-nav" data-fma="historyList" aria-label="Threads and agents"></nav>
        <div class="fma-nav-search"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-fma="searchInput" placeholder="Search chats and agents" aria-label="Search chats and agents"></div>
      </aside>
      <div class="fma-content" data-fma="content">
        <div class="fma-stage" data-fma="stage">
          <section class="fma-board" data-fma="board" aria-label="Dashboard">
            <div class="fma-board-items" data-fma="boardItems"></div>
          </section>
          <div class="fma-split" data-fma="split" role="separator" aria-orientation="vertical" aria-label="Resize dashboard" tabindex="0"></div>
          <div class="fma-main">
            <div class="fma-thread-bar"><span class="title" data-fma="barTitle"></span><span class="sub" data-fma="barSub"></span></div>
            <div class="fma-msgs" data-fma="msgs"><div data-fma="voiceLog"></div><div class="fma-voice-status" data-fma="voiceStatus" role="status"></div><button type="button" class="fma-audio-resume" data-fma="voicePlay" hidden>Play assistant audio</button></div>
            <div class="fma-settings" data-fma="settingsPanel" style="display:none;"></div>
          </div>
        </div>
        <div class="fma-composer" data-fma="composer">
          <div class="fma-attachments" data-fma="attachments"></div>
          <div class="fma-compose-shell">
            <button type="button" class="fma-compose-icon" data-fma="attach" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_cfbd7d8d189cab","Add files or camera photo") ?? "Add files or camera photo")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_cfbd7d8d189cab","Add files or camera photo") ?? "Add files or camera photo")}"><i class="fas fa-plus" aria-hidden="true"></i></button>
            <textarea data-fma="input" aria-label="Message" rows="1" placeholder="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_2f18b7bd77b80f","Ask about anything in your workspace...") ?? "Ask about anything in your workspace...")}"></textarea>
            <div class="fma-recording" data-fma="recording"><button type="button" class="fma-compose-icon" data-fma="discardRecording" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_46a483e740de95","Discard recording") ?? "Discard recording")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_46a483e740de95","Discard recording") ?? "Discard recording")}"><i class="fas fa-trash" aria-hidden="true"></i></button><span class="fma-recording-time" data-fma="recordingTime">0:00</span><canvas class="fma-wave" data-fma="wave" aria-hidden="true"></canvas></div>
            <button type="button" class="fma-compose-icon" data-fma="mic" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_86ab4afbbbb82b","Dictate") ?? "Dictate")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_86ab4afbbbb82b","Dictate") ?? "Dictate")}"><span class="fm-voice-icon" aria-hidden="true" style="display:inline-block;width:1em;height:1em;flex:none;vertical-align:-.125em;background:currentColor;mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat;-webkit-mask:url(/libraries/voice-icons/dictation.svg) center/contain no-repeat"></span></button>
            <button type="button" class="fma-compose-icon" data-fma="voice" title="Start voice conversation" aria-label="Start voice conversation"><i class="fas fa-headphones" aria-hidden="true"></i></button>
            <button type="button" class="fma-compose-icon" data-fma="voiceMute" title="Mute microphone" aria-label="Mute microphone" aria-pressed="false" hidden><i class="fas fa-microphone" aria-hidden="true"></i></button>
            <button type="button" class="fma-compose-icon" data-fma="voiceEnd" title="Stop voice conversation" aria-label="Stop voice conversation" hidden><span class="fma-stop-square" aria-hidden="true"></span></button>
            <button type="button" class="fma-send" data-fma="send" title="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c23a056552a09f","Send") ?? "Send")}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c23a056552a09f","Send") ?? "Send")}"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
          </div>
          <audio data-fma="voiceAudio" autoplay hidden></audio>
          <div class="fma-attach-menu" data-fma="attachMenu" hidden><button type="button" data-fma="pickFile"><i class="fas fa-paperclip" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_09c2e180e4119b"," Upload files") ?? " Upload files")}</button><button type="button" data-fma="pickCamera"><i class="fas fa-camera" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_cd5157f3b879c4"," Take photo") ?? " Take photo")}</button></div>
          <input type="file" data-fma="fileInput" multiple hidden><input type="file" data-fma="cameraInput" accept="image/*,video/*" capture="environment" hidden>
        </div>
      </div>
      </div>
    `;
    const host = surface.container || document.querySelector('main.main') || document.querySelector('.main');
    if (!host || (!embedded && !window.FirstMateWindows)) return;
    host.appendChild(drawer);
    drawer.addEventListener('click', event => { if (event.target.closest('[data-payment-setup]')) openPaymentSetup(); const hand=event.target.closest('[data-comms-render]'); if (hand) { try { void playComms([JSON.parse(hand.dataset.commsRender)]); } catch (_) {} } const go=event.target.closest('[data-platform-navigate]'); if (go) { let renders=null; try { renders=JSON.parse(go.dataset.platformNavigate); } catch (_) {} if (Array.isArray(renders)) void playNavigation(renders, {silent:true}); } });
    const tooltip = document.createElement('div');
    tooltip.className = 'fma-tooltip';
    tooltip.hidden = true;
    document.body.appendChild(tooltip);
    // The composer may be drawn in the host's place (surface.composerHost): its parts are found there too.
    const composerElement = drawer.querySelector('[data-fma="composer"]');
    const q = (name) => drawer.querySelector(`[data-fma="${name}"]`) || composerElement.querySelector(`[data-fma="${name}"]`);
    els = {
      drawer, tooltip, voice:q('voice'), voiceIndicator:q('voiceIndicator'), voiceLog:q('voiceLog'), voicePlay:q('voicePlay'), voiceEnd:q('voiceEnd'), voiceStatus:q('voiceStatus'), voiceAudio:q('voiceAudio'), voiceMute:q('voiceMute'), mic:q('mic'),
      sidebar: q('sidebar'),
      sidebarToggle: q('history'),
      headTitle: q('headTitle'),
      visualsToggle: q('visualsToggle'),
      navName: q('navName'),
      searchInput: q('searchInput'),
      stage: q('stage'),
      board: q('board'),
      boardItems: q('boardItems'),
      split: q('split'),
      barTitle: q('barTitle'),
      barSub: q('barSub'),
      msgs: q('msgs'),
      historyList: q('historyList'),
      settingsPanel: q('settingsPanel'),
      composer: q('composer'),
      attachments: q('attachments'),
      attachMenu: q('attachMenu'),
      fileInput: q('fileInput'),
      cameraInput: q('cameraInput'),
      wave: q('wave'),
      recordingTime: q('recordingTime'),
      input: q('input'),
      send: q('send')
    };
    // GP-446: while the greeting shows, the drawer says so (data-fma-opener-shown) for the rule that holds back the tab's
    // suggested questions; the greeting is only ever added or taken away as one of the messages' own children.
    const opened = els.msgs;
    if (opened) new MutationObserver(() => drawer.toggleAttribute('data-fma-opener-shown', !!opened.querySelector('[data-fma-opener]'))).observe(opened, { childList: true });

    attachSurfaceWindow(host);
    // Suggested questions for the open tab (docs/architecture/guided-experiences.md).
    // Docked beside an app, the greeting offers that app's (or sub-tab's) questions as its replies (GP-513).
    if (surface.page) {
      els.starters = document.createElement('div');
      els.starters.className = 'fma-page-starters';
      els.starters.innerHTML = '<div class="fma-actions"></div>';
      els.starters.addEventListener('click', onMessagesClick);
      els.composer.append(els.starters);
    }
    if (!surface.workflow) tabQuestions = window.FirstMateGuides?.attachAssistant?.(drawer, { getContext: () => surface.getContext?.() || {}, ask: (text) => { els.input.value = String(text); sendMessage(); }, onQuestions: () => patchOpenerReplies() }) || null;
    new MutationObserver(() => patchOpenerReplies()).observe(drawer, { attributes: true, attributeFilter: ['class'] });
    buildLargePill();
    // A host may draw the composer in its own place, e.g. centred under a whole page (GP-304).
    if (embedded && surface.composerHost) { els.composer.classList.add('fma-composer-hosted'); surface.composerHost.append(els.composer); }
    if (projectSurface()) { q('new').style.display = 'none'; els.searchInput.closest('.fma-nav-search').style.display = 'none'; }
    q('new').addEventListener('click', () => {
      if (sidebarExternal()) openFull();
      startNewThread();
    });
    els.sidebarToggle.addEventListener('click', toggleHistory);
    q('closeSurface')?.addEventListener('click', () => surface.onClose?.());
    q('pinSurface')?.addEventListener('click', () => surface.onPin?.());
    els.searchInput.addEventListener('input', () => {
      state.historyQuery = clean(els.searchInput.value).toLowerCase();
      state.historyMatches = [];
      const generation = ++historySearchGeneration;
      clearTimeout(historySearchTimer);
      renderHistory();
      if (state.historyQuery.length < 2) return;
      historySearchTimer = setTimeout(async () => {
        try {
          const result = await window.AssistantAPI.search(orgId(), state.historyQuery);
          if (generation !== historySearchGeneration) return;
          state.historyMatches = array(result.matches);
          for (const thread of array(result.threads)) {
            if (!state.threads.some((entry) => clean(entry.id) === clean(thread.id))) state.threads.push(thread);
          }
          renderHistory();
        } catch (error) { console.warn('[assistant] conversation search failed', error); }
      }, 200);
    });
    els.searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && els.searchInput.value) { event.stopPropagation(); els.searchInput.value = ''; els.searchInput.dispatchEvent(new Event('input')); }
    });
    q('settings').addEventListener('click', () => {
      if (sidebarExternal()) openFull();
      setView(state.view === 'settings' ? (state.agentId ? 'agent' : 'chat') : 'settings');
      state.sidebarOpen = false;
      syncSidebar();
    });
    els.historyList.addEventListener('click', (event) => {
      const section = event.target.closest('[data-section-toggle]');
      if (section) {
        const key = section.dataset.sectionToggle;
        state.collapsed = { ...state.collapsed, [key]: !state.collapsed[key] };
        store('collapsed', state.collapsed);
        renderHistory();
        return;
      }
      const item = event.target.closest('[data-nav]');
      if (!item) return;
      if (sidebarExternal()) openFull();
      if (item.dataset.nav === 'agent') void openAgent(item.dataset.id);
      else void openThread(item.dataset.id);
    });
    q('boardSide').addEventListener('click', () => { state.boardSide = state.boardSide === 'right' ? 'left' : 'right'; store('boardSide',state.boardSide); syncLayout(); });
    // One toggle shows or hides visuals: the dashboard column in the full view, chart cards in the conversation otherwise.
    els.visualsToggle.addEventListener('click', () => setBoardHidden(!state.boardHidden));
    els.boardItems.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-board-close],[data-panel-dismiss]');
      if (!button) { const zoomed = zoomTarget(event); if (zoomed) openZoom(zoomed); return; }
      if (button.dataset.panelDismiss) {
        dismissedPanels.add(button.dataset.panelDismiss);closedInlinePanels.add(button.dataset.panelDismiss);reopenedPanels.delete(button.dataset.panelDismiss);
        syncLayout();renderMessages({keepScroll:true});return;
      }
      const itemId = button.dataset.boardClose;
      const closed = state.dashboard.find(item => clean(item.id) === itemId);
      if (closed) dismissedPanels.add(clean(chatPanel(closed.panel || closed.artifact).id));
      if (closed) closedInlinePanels.add(clean(chatPanel(closed.panel || closed.artifact).id));
      state.dashboard = state.dashboard.filter((item) => clean(item.id) !== itemId);
      syncLayout();
      renderMessages({keepScroll:true});
      try { state.dashboard = array((await window.AssistantAPI.dashboard.remove(orgId(), itemId)).dashboard); syncLayout(); }
      catch (error) { console.warn('[assistant] could not close panel', error); }
    });
    bindSplitter();
    bindTooltips();
    els.msgs.addEventListener('click', onMessagesClick);
    // A picker widget shown by the assistant answers its question when the user confirms a selection in it.
    listen(drawer,'fm:widget-selection',(event)=>{
      const detail=object(event.detail);
      if(detail.confirmed!==true||detail.surface!=='assistant'||state.pending)return;
      // A played flow (flows_play) is confirmed when the person finishes it: its label says what was done.
      if(object(detail.widget).id==='flow.play'){void sendMessage({widgetAnswer:`I finished it: ${clean(detail.label)||'done'}.`});return;}
      void sendMessage({widgetAnswer:`I chose ${clean(detail.label)||'an option'} in the ${clean(detail.title)||'picker'} widget.`});
    });
    listen(els.msgs,'scroll',updateChatFades);
    observeSize(els.msgs,updateChatFades);
    const transcriptObserver = new MutationObserver(updateChatFades);
    transcriptObserver.observe(els.msgs,{childList:true,subtree:true,characterData:true}); observers.push(transcriptObserver);
    // Tapping outside the overlay navigation closes it.
    q('content').addEventListener('pointerdown', () => { if (state.sidebarOpen) { state.sidebarOpen = false; syncSidebar(); } });
    els.send.addEventListener('click', sendMessage);
    els.input.addEventListener('input', updateComposer);
    let composerWidth = 0;
    if (window.ResizeObserver) {
      observeSize(els.input, () => {
        const width = els?.input?.clientWidth || 0;
        if (width && width !== composerWidth) { composerWidth = width; resizeComposerInput(); }
      });
      observeSize(drawer, () => syncLayout());
      // A page's conversation gets shorter when a widget opens over it: its last words stay in view (GP-770).
      if (surface.page) {
        let atEnd = true, height = 0;
        els.msgs.addEventListener('scroll', () => { if (els.msgs.clientHeight === height) atEnd = els.msgs.scrollHeight - els.msgs.scrollTop - height < 40; }, { passive:true });
        observeSize(els.msgs, () => { height = els.msgs.clientHeight; if (atEnd && state.view !== 'agent') scrollToBottom(); });
      }
    } else listen(window, 'resize', () => { resizeComposerInput(); syncLayout(); });
    q('attach').addEventListener('click', () => { els.attachMenu.hidden = !els.attachMenu.hidden; });
    listen(document, 'pointerdown', (event) => { if (!els.attachMenu.hidden && !els.attachMenu.contains(event.target) && !q('attach').contains(event.target)) els.attachMenu.hidden = true; });
    // Escape closes the menu and nothing under it: from the window's capture, before what the drawer stands in takes the key (Portal.modals).
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || els.attachMenu.hidden) return;
      els.attachMenu.hidden = true; q('attach').focus?.({ preventScroll: true });
      event.preventDefault(); event.stopImmediatePropagation();
    }, { capture: true, signal: lifetime.signal });
    q('pickFile').addEventListener('click', () => { els.attachMenu.hidden = true; els.fileInput.click(); });
    q('pickCamera').addEventListener('click', () => { els.attachMenu.hidden = true; els.cameraInput.click(); });
    for (const picker of [els.fileInput, els.cameraInput]) picker.addEventListener('change', () => { addAttachments(picker.files); picker.value = ''; });
    // GP-344: files dragged from the desktop onto the conversation, or pasted into the message, are attached like the
    // + menu's (same limits) and upload only when the message is sent. A file drop anywhere in the drawer never lets
    // the browser open the file in place of the page.
    let fileDrags = 0;
    const carriesFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
    const canDrop = () => !voiceCall && !recorder && els.composer.getClientRects().length > 0;
    const setDropping = (on) => { if (!on) fileDrags = 0; els.composer.dataset.dropping = String(on); };
    drawer.addEventListener('dragenter', (event) => { if (!carriesFiles(event)) return; event.preventDefault(); fileDrags += 1; setDropping(canDrop()); });
    drawer.addEventListener('dragover', (event) => { if (!carriesFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none'; });
    drawer.addEventListener('dragleave', (event) => { if (!carriesFiles(event)) return; fileDrags = Math.max(0, fileDrags - 1); if (!fileDrags) setDropping(false); });
    drawer.addEventListener('drop', (event) => {
      if (!carriesFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (!canDrop()) return;
      addAttachments(event.dataTransfer.files);
      els.input.focus();
    });
    // A drop handled (and stopped) inside the drawer, or a drag that ends elsewhere, still clears the highlight.
    for (const type of ['drop', 'dragend']) (document.defaultView || window).addEventListener(type, () => setDropping(false), {capture:true, signal:lifetime.signal});
    els.input.addEventListener('paste', (event) => {
      const data = event.clipboardData, files = [...(data?.files || [])];
      // Copied rich text (Word, a web page) also carries a picture of itself: that paste is text.
      if (!files.length || data.types.includes('text/html')) return;
      event.preventDefault();
      addAttachments(files);
    });
    q('mic').addEventListener('click', startRecording);
    q('voice').addEventListener('click', startVoice);
    q('voiceEnd').addEventListener('click', () => stopVoice());
    q('voicePlay').addEventListener('click', () => { els.voiceAudio.play().then(() => { els.voicePlay.hidden = true; }).catch(() => setVoiceStatus('Audio could not play. Check your browser audio settings.')); voiceCall?.audioContext?.resume().catch(() => {}); });
    q('voiceMute').addEventListener('click', () => {
      if (!voiceCall) return;
      voiceCall.muted = !voiceCall.muted;
      voiceCall.stream?.getAudioTracks().forEach(t => { t.enabled = !voiceCall.muted; });
      updateVoiceControls();
    });
    listen(window, 'pagehide', () => stopVoice());
    q('discardRecording').addEventListener('click', () => stopRecording(true));
    els.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendMessage();
      }
    });
    listen(document, 'keydown', (event) => {
      // In its own window Escape is the page's, but for the full screen form, which takes it itself (buildLarge).
      if (event.key === 'Escape' && state.open && !large?.win && (!embedded || els.drawer.contains(event.target) || (surface.page && !event.defaultPrevented && large?.root.checkVisibility?.() !== false && (state.sidebarOpen || large?.root.contains(event.target))))) {
        if (state.sidebarOpen) { state.sidebarOpen = false; syncSidebar(); }
        else if (!embedded) close();
      }
    });
    listen(document, 'visibilitychange', () => { if (document.visibilityState === 'visible' && state.open) void refresh(); });
    listen(window, 'fm:portal-tab:activated', (event) => {
      if (event.detail?.id && event.detail.id !== 'assistant') state.returnTab = event.detail.id;
    });
    state.built = true;
    syncLayout();
    if (surface.page) { buildLarge(); patchOpenerReplies(); setTimeout(patchOpenerReplies, 4100); }
  }

  // ── Layout: dashboard split ──────────────────────────────────────────────

  function widgetUiContext(){
    const displayed_widgets=window.FirstMateWidgets?.visibleInstances?.()||[];
    let navigation=null;try{navigation=navigatorNow()?.context?.()||null;}catch(_){}
    // What else plays in this conversation adds its part (an agentic tutorial's `tutorial`, GP-326): provideContext.
    const provided={};for(const [key,reads] of contextProviders)for(const read of [...reads].reverse()){try{const value=read();if(value!==undefined&&value!==null){provided[key]=value;break;}}catch(_){}}
    return {...surface.getContext?.(),...(commsThread&&commsThread===state.threadId?window.PlatformCommsRenders?.context?.():{}),...provided,displayed_widgets:displayed_widgets.slice(0,32),...(navigation?{navigation}:{})};
  }
  const refreshedWidgets=new Set();
  function refreshPresentedWidgets(){
    for(const message of state.messages)for(const render of array(object(message.data).renders)){
      if(render.type!=='widget_refresh')continue;
      const key=clean(message.id)+':'+render.instance_id;if(refreshedWidgets.has(key))continue;
      refreshedWidgets.add(key);
      if(window.FirstMateWidgets?.visibleInstances?.().some(entry=>entry.instance_id===render.instance_id))void window.FirstMateWidgets.refreshInstance(render.instance_id);
    }
  }
  /*
   * Redraws the conversation in place (GP-397): a node already drawn with the same markup is kept (its widgets, its
   * scroll, its finished animation), only what is new or changed goes in, so a redraw never flickers the column. Each
   * part names whose it is (a message id): a part changed after it was drawn comes in without its entrance animation,
   * which only a message never drawn before plays. Nodes a surface put in (an agentic flow's widgets) stay where they are.
   */
  const ANIMATIONS = /\s(?:fma-anim|fma-pop-after|fma-pop)(?=[\s"])/g;
  const drawnParts = new WeakMap();
  function replaceMessages(parts){
    const box = els.msgs;
    const pools = new Map(), seen = new Set();
    for (const node of box.children) {
      const mark = drawnParts.get(node);
      if (!mark) continue;
      seen.add(mark.key);
      const id = `${mark.key}\u0000${mark.sig}`;
      if (!pools.has(id)) pools.set(id, []);
      pools.get(id).push(node);
    }
    const next = [], fresh = [];
    for (const [key, html] of parts) {
      const template = document.createElement('template'); template.innerHTML = html;
      for (const node of [...template.content.childNodes]) {
        if (node.nodeType !== 1) { if (node.textContent.trim()) next.push(node); continue; }
        if (node.dataset.fma === 'voiceAnchor') { next.push(els.voiceLog); continue; }
        const sig = node.outerHTML.replace(ANIMATIONS, '');
        const prior = pools.get(`${key}\u0000${sig}`)?.shift();
        if (prior) { next.push(prior); continue; }
        if (key && seen.has(key)) for (const el of [node, ...node.querySelectorAll('.fma-anim,.fma-pop,.fma-pop-after')]) el.classList.remove('fma-anim', 'fma-pop', 'fma-pop-after');
        drawnParts.set(node, { key, sig });
        next.push(node); fresh.push(node);
      }
    }
    next.push(els.voiceStatus, els.voicePlay);
    const keep = new Set(next);
    // A mounted platform widget in a part that goes moves into its new copy, never drawn again.
    const widgetKey = el => (el.closest('[data-panel-id]')?.dataset.panelId || 'legacy') + ':' + el.getAttribute('reference');
    const mounted = new Map();
    for (const node of box.children) if (drawnParts.has(node) && !keep.has(node)) for (const el of node.querySelectorAll('fm-platform-widget')) { const k = widgetKey(el); if (!mounted.has(k)) mounted.set(k, []); mounted.get(k).push(el); }
    for (const node of fresh) for (const el of node.querySelectorAll('fm-platform-widget')) { const prior = mounted.get(widgetKey(el))?.shift(); if (prior) el.replaceWith(prior); }
    // What a surface drew in (not a part) stays before the kept node it was before, else after the conversation.
    const before = new Map(), trailing = [];
    for (const node of [...box.children]) {
      if (keep.has(node) || drawnParts.has(node)) continue;
      let after = node.nextElementSibling;
      while (after && !keep.has(after)) after = after.nextElementSibling;
      if (after && after !== els.voiceStatus && after !== els.voicePlay) { if (!before.has(after)) before.set(after, []); before.get(after).push(node); }
      else trailing.push(node);
    }
    const order = [];
    for (const node of next) {
      if (node === els.voiceStatus) order.push(...trailing);
      order.push(...(before.get(node) || []), node);
    }
    const placed = new Set(order);
    for (const node of [...box.childNodes]) if (!placed.has(node)) node.remove();
    let cursor = box.firstChild;
    for (const node of order) {
      if (node === cursor) { cursor = cursor.nextSibling; continue; }
      box.insertBefore(node, cursor);
    }
  }

  function widgetRenders(){
    return state.messages.flatMap(message => array(object(message.data).renders)).filter(render => render.type === 'platform_widget' && render.widget);
  }

  const dismissedPanels = new Set();
  const closedInlinePanels = new Set();
  const reopenedPanels = new Map();
  function boardPanels(){
    const items = state.dashboard.map(item => ({...item,panel:chatPanel(item.panel || item.artifact)}));
    const ids = new Set(items.map(item => clean(item.panel.id)));
    for (const [id,panel] of reopenedPanels) {
      if (ids.has(id) || dismissedPanels.has(id)) continue;
      ids.add(id);items.push({panel});
    }
    if (!projectId) return items;
    for (const message of state.messages) for (const panel of panelsOf(message)) {
      if (ids.has(clean(panel.id)) || dismissedPanels.has(clean(panel.id))) continue;
      ids.add(clean(panel.id)); items.push({panel,updated_at:message.created_at});
    }
    return items.slice(-12);
  }

  function boardAvailable(){
    return ['full','fullscreen'].includes(state.mode) && (state.paymentWidget || (els?.drawer?.clientWidth || 0) >= BOARD_MIN_WIDTH) && state.view !== 'settings';
  }

  function boardOpen(){
    return boardAvailable() && !state.boardHidden && (state.paymentWidget || boardPanels().length > 0 || widgetRenders().length > 0);
  }

  function setBoardHidden(hidden){
    state.boardHidden = hidden;
    store('boardHidden', hidden);
    syncLayout();
    renderMessages({ keepScroll:true });
  }

  function syncLayout(){
    if (!els || disposed) return;
    const count = boardPanels().length + widgetRenders().length + (state.paymentWidget ? 1 : 0);
    const previous = els.drawer.dataset.board;
    const next = boardOpen() ? 'open' : (boardAvailable() && count ? 'hidden' : 'none');
    els.drawer.dataset.board = next;
    els.drawer.dataset.boardSide = state.boardSide;
    // With panels beside it, the composer sits under the conversation as in every workspace (GP-311); otherwise under all.
    if (!surface.composerHost) {
      const composerHome = next === 'open' ? els.stage.querySelector('.fma-main') : els.composer.parentElement === els.stage.querySelector('.fma-main') ? els.stage.parentElement : null;
      if (composerHome && els.composer.parentElement !== composerHome) composerHome.append(els.composer);
    }
    const sideLabel = state.boardSide === 'right' ? 'Move panels to the left' : 'Move panels to the right';
    const sideButton = els.drawer.querySelector('[data-fma=boardSide]');
    sideButton.hidden = next !== 'open';
    sideButton.title = sideLabel; sideButton.setAttribute('aria-label',sideLabel);
    els.drawer.style.setProperty('--fma-board-w', `${Math.min(70, Math.max(28, Number(state.boardWidth) || 50))}%`);
    syncVisualsToggle();
    if (next === 'open') scheduleBoardRender();
    else { els.boardItems.replaceChildren(); delete els.boardItems.dataset.signature; }
    if (previous !== next && previous !== undefined) renderMessages({ keepScroll:true });
    else fitPanels(els.msgs);
  }

  function syncVisualsToggle(){
    if (!els || disposed) return;
    const count = boardPanels().length + widgetRenders().length + (state.paymentWidget ? 1 : 0);
    const visible = !state.boardHidden;
    const label = visible ? 'Close panel view' : 'Open panel view';
    els.visualsToggle.hidden = !count && !state.messages.some((message) => panelsOf(message).length);
    els.visualsToggle.setAttribute('aria-pressed', String(visible));
    els.visualsToggle.title = count ? `${label} (${count})` : label;
    els.visualsToggle.setAttribute('aria-label', label);
  }

  function scheduleBoardRender(options = {}){
    cancelAnimationFrame(boardRenderFrame);
    if (options.frame) boardRenderFrame = requestAnimationFrame(() => fitPanels(els?.boardItems));
    else renderBoard();
  }

  function renderBoard(){
    if (!els || els.drawer.dataset.board !== 'open') return;
    els.boardItems.style.setProperty('--fma-widget-height', `${Math.max(280,els.boardItems.clientHeight - 108)}px`);
    const widgets = widgetRenders();
    const panels = boardPanels();
    const signature = JSON.stringify(panels) + JSON.stringify(widgets);
    if (signature === els.boardItems.dataset.signature && els.boardItems.childElementCount) { fitPanels(els.boardItems); return; }
    els.boardItems.dataset.signature = signature;
    const width = Math.max(240, (els.boardItems.clientWidth || 480) - 40 - 34);
    els.boardItems.innerHTML = (window.FirstMateWidgets?.presentationHtml?.(widgets,{side:true}) || '') + panels.map((item) => panelCardHtml(chatPanel(item.panel || item.artifact), {
      itemId:clean(item.id), width, source:clean(chatPanel(item.panel || item.artifact).source_label), time:item.updated_at
    })).join('');
    fitPanels(els.boardItems);
  }

  function bindSplitter(){
    // The board's width is measured from its own side: with the panels on the right, dragging left widens them.
    bindSplit(els.split, {
      area:() => els.stage, percent:() => state.boardWidth, fromRight:() => state.boardSide === 'right',
      set:(percent) => {
        state.boardWidth = Math.round(Math.min(70, Math.max(28, percent)) * 10) / 10;
        els.drawer.style.setProperty('--fma-board-w', `${state.boardWidth}%`);
        scheduleBoardRender({ frame:true });
      },
      commit:() => { store('boardWidth', state.boardWidth); scheduleBoardRender(); }
    });
  }

  function bindTooltips(){
    const hide = () => { els.tooltip.hidden = true; };
    els.drawer.addEventListener('pointermove', (event) => {
      const target = event.target.closest?.('[data-tip]');
      if (!target) { hide(); return; }
      els.tooltip.textContent = target.getAttribute('data-tip');
      els.tooltip.style.left = `${event.clientX}px`;
      els.tooltip.style.top = `${event.clientY}px`;
      els.tooltip.hidden = false;
    });
    els.drawer.addEventListener('pointerleave', hide);
    els.drawer.addEventListener('scroll', hide, true);
  }

  // ── Rendering ────────────────────────────────────────────────────────────

  function updateChatFades(){
    if (!els || disposed) return;
    const box = els.msgs;
    box.style.setProperty('--fma-fade-top',box.scrollTop > 2 ? '28px' : '0px');
    box.style.setProperty('--fma-fade-bottom',box.scrollHeight - box.clientHeight - box.scrollTop > 2 ? '28px' : '0px');
  }

  function scrollToBottom(){
    if (els?.msgs) els.msgs.scrollTop = els.msgs.scrollHeight;
  }

  function actionChipHtml(action, index){
    const kind = clean(action.kind);
    const icon = kind === 'project' ? 'fa-folder-open' : kind === 'agent' ? 'fa-clock' : 'fa-arrow-up-right-from-square';
    return `<button type="button" class="fma-action" data-action-index="${index}"><i class="fas ${icon}"></i>${esc(kind === 'agent' ? `Open ${action.label}` : action.label)}</button>`;
  }

  function panelsOf(message){
    return array(object(message.data).renders).map(object).filter((entry) => ['panel','artifact'].includes(clean(entry.type))).map(chatPanel);
  }

  function widgetsHtml(renders){
    if (boardOpen()) {
      return array(renders).filter(render => render.type === 'platform_widget' && render.widget).map(render => `<button type="button" class="fma-panel-chip" data-focus-widget="${esc(JSON.stringify(render.widget))}">${esc(render.title || 'Open widget')}</button>`).join('');
    }
    return window.FirstMateWidgets?.presentationHtml?.(array(renders).filter(render => render.type === 'platform_widget')) || '';
  }

  function messageHtml(message, animate, last = false){
    const data = object(message.data);
    const popped = popNow.has(clean(message.id));
    const anim = popped ? ' fma-pop-after' : animate ? ' fma-anim' : '';
    // The stored message's id on its bubble (GP-466: an agentic flow's dev rollback); a message only on this page has none.
    const stored = clean(message.stored_id || message.id);
    const mid = stored && !/^(local|voice)_/.test(stored) ? ` data-fma-mid="${esc(stored)}"` : '';
    if (clean(message.role) === 'user') {
      const attachments = array(data.attachments).map((item) => clean(object(item).file_name)).filter(Boolean);
      return `<div class="fma-msg user${anim}"${mid}>${esc(message.content)}${attachments.length ? `<div>${attachments.map((name) => `📎 ${esc(name)}`).join('<br>')}</div>` : ''}</div>`;
    }
    const failed = clean(data.status) === 'failed';
    let html = '';
    if (clean(data.source) === 'agent') {
      html += `<button type="button" class="fma-msg-source${anim}" data-open-agent="${esc(data.agent_id)}"><i class="fas fa-clock" aria-hidden="true"></i>${esc(data.agent_title || 'Agent')}${data.manual ? ' · test run' : ''}${message.created_at ? ` · ${esc(relativeTime(message.created_at))}` : ''}</button>`;
    }
    // A workflow line names its copy key, so a development editor can change it in place (guided experiences).
    html += `<div class="fma-msg assistant${popped ? ' fma-pop' : anim}${failed ? ' failed' : ''}"${mid}${clean(data.copy_key) && window.FirstMateGuides?.isDevEditor?.() ? ` data-gx-copy="${esc(clean(data.copy_key))}"` : ''}>${renderMarkdown(message.content)}`;
    const changes = array(data.changes).map(clean).filter(Boolean);
    if (changes.length) {
      html += `<div class="fma-msg-changes"><div class="label">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c46a636ed38aee","What changed") ?? "What changed")}</div>${String(changes.map((entry) => `<div class="row"><i class="fas fa-check" style="font-size:10px;color:#12b76a;"></i><span>${esc(entry)}</span></div>`).join(''))}</div>`;
    }
    html += '</div>';
    if (array(data.renders).some(render => render.type === 'payment_setup')) html += '<button type="button" class="fma-action" data-payment-setup>Open payment setup</button>';
    for (const render of array(data.renders).filter(r => r.type === 'connection_credentials')) html += `<div data-connection-credential="${esc(render.requestId)}"></div>`;
    // An agentic flow it started (GP-342) opened when the reply came; the chip opens it again.
    for (const render of array(data.renders).filter(r => r.type === 'agentic_flow_open' && r.flow)) html += `<button type="button" class="fma-action" data-agentic-flow-open="${esc(JSON.stringify({ flow:clean(render.flow), project_id:clean(render.project_id), contact_id:clean(render.contact_id) }))}"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> ${esc(clean(render.title) || 'Open')}</button>`;
    // platform_navigate already played when the reply arrived; one chip plays the reply's whole route again
    // (GP-558; docs/architecture/agent-navigation.md).
    const route = navigationRenders(data.renders);
    if (route.length) {
      const point = routeSteps(route).every(step => pointOnly(step.target));
      const title = clean(route.length === 1 ? route[0].title : '');
      html += `<button type="button" class="fma-action" data-platform-navigate="${esc(JSON.stringify(route.map(render => ({ type:'platform_navigate', ...(render.target ? { target:render.target } : {}), ...(clean(render.label) ? { label:clean(render.label) } : {}), ...(Array.isArray(render.steps) ? { steps:render.steps } : {}), ...(clean(render.pace) ? { pace:clean(render.pace) } : {}) }))))}"><i class="fas ${point ? 'fa-hand-point-up' : 'fa-location-arrow'}" aria-hidden="true"></i> ${esc(title || (point ? (globalThis.PlatformLanguage?.text("platform-assistant","point_again","Show me") ?? "Show me") : (globalThis.PlatformLanguage?.text("platform-assistant","navigate_again","Go there") ?? "Go there")))}</button>`;
    }
    // The draft went into the reply box, or the calling panel opened, when the reply came; the chip does it again (GP-748).
    for (const render of commsRendersOf(data.renders)) html += `<button type="button" class="fma-action" data-comms-render="${esc(JSON.stringify(render.type === 'comms_draft' ? { type:render.type, draft:object(render.draft) } : { type:render.type, call:object(render.call) }))}"><i class="fas ${render.type === 'comms_draft' ? 'fa-reply' : 'fa-phone'}" aria-hidden="true"></i> ${render.type === 'comms_draft' ? (globalThis.PlatformLanguage?.htmlText("platform-assistant","comms_draft_again","Put it in the reply box") ?? "Put it in the reply box") : (globalThis.PlatformLanguage?.htmlText("platform-assistant","comms_call_again","Open the call") ?? "Open the call")}</button>`;
    html += widgetsHtml(data.renders);
    const panels = panelsOf(message);
    if (panels.length) {
      const onBoard = els?.drawer?.dataset.board === 'open';
      const width = Math.max(220, Math.min(560, Math.floor(((els?.msgs?.clientWidth || 400) - 28) * 0.92 - 30)));
      // In the large view a panel is a chip in the conversation: it shows beside it.
      // As a page (GP-770) the chips are in the page's header, once each.
      if (!surface.page) html += panels.map((panel) => onBoard || large || closedInlinePanels.has(clean(panel.id))
        ? `<button type="button" class="fma-panel-chip${anim}" data-focus-panel="${esc(panel.id)}"><i class="fas fa-chart-column" aria-hidden="true"></i>${esc(panel.title)}</button>`
        : panelCardHtml(panel, { inline:true, width })).join('');
    }
    // A workflow's offered answers (surface.workflow, docs/architecture/guided-experiences.md).
    const choices = array(data.choices).map(object).filter((choice) => clean(choice.id) && clean(choice.label));
    // An agentic flow's widgets (GP-318): a compact card the surface may draw itself; a tap opens the widget large beside
    // the conversation (surface.onWidgetOpen). A surface that keeps everything in the conversation (surface.inChat: an
    // agentic flow on a phone, GP-366) gets a card for every widget a reply shows, for the widget itself to go in.
    // A workflow the assistant built (flows_save_draft): a card that opens the large view on it.
    array(data.renders).forEach((render) => { if (clean(object(render).type) === 'preview' && clean(object(render).kind) === 'flow' && clean(render.flow_id)) html += previewCardHtml(render, anim); });
    array(data.renders).forEach((render, index) => { if (clean(object(render).type) === 'agentic_widget' && (render.inline || (surface.inChat && render.open && !render.close)) && clean(render.widget)) html += widgetCardHtml(render, message, index, anim); });
    // A workflow line may offer an upload: the file goes to the model in this conversation with the line's message.
    // Or a reply's own upload offer (an `upload_offer` render, GP-317).
    const upload = clean(object(data.upload).label) ? object(data.upload) : object(array(data.renders).map(object).filter((render) => clean(render.type) === 'upload_offer').at(-1));
    if (clean(upload.label)) html += `<div class="fma-actions fma-upload${anim}"><button type="button" class="fma-action" data-fma-upload="${esc(clean(message.id))}"><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${esc(clean(upload.label))}</button></div>`;
    // Suggested replies (GP-304): under the last message only; one tap sends it as the person's own message. A reply sets
    // them with a `reply_options` render (GP-310).
    // Options a host shows as a widget of its own (an agentic flow's question, GP-317) are not chips here too.
    // A model often gives the same answers to report_result and suggest_replies: each chip once (GP-590).
    const replies = last ? array(data.suggested_replies).concat(clean(replyOptions(message).display) === 'widget' && !surface.inChat ? [] : array(replyOptions(message).suggested_replies)).map(clean)
      .filter((reply, index, all) => reply && all.findIndex((other) => other.toLowerCase() === reply.toLowerCase()) === index).slice(0, 4) : [];
    if (replies.length) html += `<div class="fma-actions fma-replies${anim}">${replies.map((reply) => `<button type="button" class="fma-action" data-fma-reply="${esc(reply)}">${esc(reply)}</button>`).join('')}</div>`;
    if (choices.length) html += `<div class="fma-actions fma-choices${anim}">${choices.map((choice) => `<button type="button" class="fma-action" data-fma-choice="${esc(choice.id)}" data-message-id="${esc(clean(message.id))}">${esc(choice.label)}</button>`).join('')}</div>`;
    const actions = array(data.actions);
    if (actions.length) {
      html += `<div class="fma-actions${anim}" data-message-id="${esc(clean(message.id))}">${actions.map((action, index) => actionChipHtml(object(action), index)).join('')}</div>`;
    }
    return html;
  }

  /** The plain compact card of an `agentic_widget` render: its title, up to six label and value rows, a note, Open. */
  function defaultWidgetCard(render){
    const rows = array(render.rows).map(object).filter((row) => clean(row.label)).slice(0, 6);
    const icon = /^fa-[a-z0-9-]+$/.test(clean(render.icon)) ? clean(render.icon) : 'fa-table-cells-large';
    const open = globalThis.PlatformLanguage?.text('platform-assistant', 'widget_card_open', 'Open') ?? 'Open';
    return `<div class="fma-wcard-head"><i class="fas ${icon}" aria-hidden="true"></i><span class="fma-wcard-title">${esc(clean(render.title) || clean(render.widget))}</span><button type="button" class="fma-wcard-open">${esc(open)}<i class="fas fa-arrow-right" aria-hidden="true"></i></button></div>`
      + (rows.length ? `<div class="fma-wcard-rows">${rows.map((row) => `<div class="fma-wcard-row"><span>${esc(clean(row.label))}</span><b>${esc(String(row.value ?? ''))}</b></div>`).join('')}</div>` : '')
      + (clean(render.note) ? `<p class="fma-wcard-note">${esc(clean(render.note))}</p>` : '');
  }
  function widgetCardHtml(render, message, index, anim){
    let inner = '';
    try { inner = surface.widgetCard?.(render, defaultWidgetCard) || ''; } catch (error) { console.warn('[assistant] widget card hook failed', error); }
    return `<div class="fma-wcard${anim}" data-fma-widget-open="${esc(clean(render.widget))}" data-message-id="${esc(clean(message.id))}" data-render-index="${index}">${inner || defaultWidgetCard(render)}</div>`;
  }

  /** A message's `reply_options` render (GP-310): its suggested replies and the composer's placeholder. */
  function replyOptions(message){
    return object(array(object(message?.data).renders).filter((render) => clean(object(render).type) === 'reply_options').at(-1));
  }

  /** The placeholder the last assistant message asks for while it is the last one (GP-310), e.g. "Or type any other brand...". */
  function messagePlaceholder(){
    const message = state.messages.at(-1);
    if (state.view === 'agent' || state.pending || state.scriptTyping || clean(message?.role) !== 'assistant') return '';
    return clean(object(message.data).composer_placeholder) || clean(replyOptions(message).composer_placeholder);
  }

  // The top bar's assistant opens on a greeting (GP-348): typing dots, then the line pops in, with three questions at
  // the bottom drawn like a workflow's suggested replies. Surfaces with their own welcome or suggestions keep the block.
  let openerSaid = false, openerTimer = 0;
  const OPENER_QUESTIONS = ['Set up payments', 'What happened in the business this week?', 'What’s overdue on my to-do list?'];
  // A window's agent inside its open tab (project, contact; GP-338) looks the same: the greeting, the questions at the bottom.
  // In the large view the conversation is still the one docked where it came from.
  function dockedInWindow(){ return !!(large ? large.home : els?.drawer)?.closest?.('.fma-dock-col'); }
  function openerSurface(){ return !!surface.page || !surface.welcome && !surface.suggestions && ((!embedded && !projectSurface()) || dockedInWindow()); }
  // The tab's suggested questions (guided_tab_faqs, FirstMateGuides.attachAssistant): docked beside an app or inside a
  // window's tab, the greeting offers those (GP-513), asked first, a tour replay last; without any, the fixed ones.
  const OPENER_MAX = 4;
  // A page's own questions may still be on their way: nothing is offered until then, instead of others that change under the finger.
  const pageStartersBy = Date.now() + 4000;
  function dockedBesideApp(){ return !!surface.page || dockedInWindow() || !!els?.drawer?.classList?.contains('fma-docked'); }
  function openerQuestions(){
    const fromTab = dockedBesideApp() ? array(tabQuestions?.current?.()?.questions) : [];
    if (fromTab.length) {
      const text = (copy) => globalThis.FirstMateGuides?.copyText?.(copy) || clean(object(copy).text);
      return [...fromTab].sort((a, b) => Number(a.action === 'play') - Number(b.action === 'play')).slice(0, OPENER_MAX)
        .map((question) => ({ label: text(question.text), faq: clean(question.id), play: question.action === 'play' })).filter((entry) => entry.label);
    }
    if (surface.page && Date.now() < pageStartersBy) return [];
    return (projectSurface() ? ['What needs attention in this project?', 'Review this project’s scope, progress and blockers.', 'Summarize recent project activity and suggest next steps.'] : OPENER_QUESTIONS).map((label) => ({ label }));
  }
  function openerRepliesHtml(){
    return openerQuestions().map((question) => question.faq
      ? `<button type="button" class="fma-action" data-fma-faq="${esc(question.faq)}">${question.play ? '<i class="fas fa-circle-play" aria-hidden="true"></i> ' : ''}${esc(question.label)}</button>`
      : `<button type="button" class="fma-action" data-fma-reply="${esc(question.label)}">${esc(question.label)}</button>`).join('');
  }
  /** A tab change while the greeting shows swaps its replies in place; nothing else redraws. */
  function patchOpenerReplies(){
    if (els?.starters) {
      const html = openerRepliesHtml();
      if (els.starters.dataset.fmaShown !== html) { els.starters.firstElementChild.innerHTML = html; els.starters.dataset.fmaShown = html; els.starters.toggleAttribute('data-ready', !!html); }
      return;
    }
    const replies = els?.msgs?.querySelector('.fma-opener-replies');
    if (!replies) return;
    const html = openerRepliesHtml();
    if (replies.dataset.fmaShown !== html) { replies.innerHTML = html; replies.dataset.fmaShown = html; homeLargePill(); }
  }
  function openerText(){
    if (surface.page) return globalThis.PlatformLanguage?.text('platform-assistant', 'welcome_opener_page', 'What do you want to do today?') ?? 'What do you want to do today?';
    if (embedded) return globalThis.PlatformLanguage?.text('platform-assistant', 'welcome_opener_window', 'How can I help you?') ?? 'How can I help you?';
    return globalThis.PlatformLanguage?.text('platform-assistant', 'welcome_opener', 'Hi, what can I help you with today?') ?? 'Hi, what can I help you with today?';
  }
  function openerHtml(){
    // A page of its own (GP-770): the question over the message box, the starters under it (els.starters).
    if (surface.page) return `<div class="fma-page-hi" data-fma-opener>${esc(openerText())}</div>`;
    const said = openerSaid;
    if (!said && !openerTimer) openerTimer = setTimeout(sayOpener, 550);
    const typing = globalThis.PlatformLanguage?.htmlText('platform-assistant', 'assistant_typing', 'Typing') ?? 'Typing';
    return `<div class="fma-msg assistant fma-opener${said ? '' : ' fma-typing'}" data-fma-opener${said ? '' : ` role="status" aria-label="${typing}"`}>${said ? esc(openerText()) : '<span></span><span></span><span></span>'}</div>
      <div class="fma-actions fma-replies fma-opener-replies${said ? '' : ' fma-opener-wait'}">${openerRepliesHtml()}</div>`;
  }
  function sayOpener(){
    openerTimer = 0; openerSaid = true;
    const bubble = els?.msgs?.querySelector('[data-fma-opener]');
    if (!bubble) return;
    bubble.classList.remove('fma-typing'); bubble.removeAttribute('role'); bubble.removeAttribute('aria-label');
    bubble.textContent = openerText();
    bubble.classList.add('fma-pop');
    const replies = els.msgs.querySelector('.fma-opener-replies');
    replies?.classList.remove('fma-opener-wait'); replies?.classList.add('fma-pop-after');
  }
  /** Opening the assistant on its greeting plays the greeting again. */
  function replayOpener(){
    if (!openerSaid || !els?.msgs?.querySelector('[data-fma-opener]')) return;
    clearTimeout(openerTimer); openerTimer = 0; openerSaid = false;
    renderMessages();
  }

  function welcomeHtml(){
    if (openerSurface()) return openerHtml();
    const main = state.threadId && state.threadId === clean(state.mainThread?.id);
    const suggestions = surface.suggestions || (projectSurface() ? ['What needs attention in this project?', 'Review this project’s scope, progress and blockers.', 'Summarize recent project activity and suggest next steps.'] : main ? [
      'Set up payments',
      'What happened in the business this week?',
      'Every morning at 11, tell me how yesterday went',
      'Show me this month’s sales as a chart',
      'What’s overdue on my to-do list?'
    ] : [
      'Set up payments',
      'What happened in the business this week?',
      'Find a customer or project for me',
      'What’s overdue on my to-do list?',
      'How many jobs did we sell this month?'
    ]);
    return `
      <div class="fma-welcome fma-anim">
        <span class="fma-logo"></span>
        <div class="hi">${String(esc(state.assistantName))}</div>
        <div class="hint">${surface.welcome ? esc(surface.welcome) : projectSurface() ? 'Your private assistant for this project. Ask about its scope, progress, activity or next steps.' : main ? 'This is your main thread. Ask anything, or ask me to keep an eye on something for you. Scheduled updates from your agents arrive here.' : (globalThis.PlatformLanguage?.htmlText("platform-assistant","m_8247ee406cbbd6","Ask about projects, customers, schedules, stats, or tell me to create to-dos, book events, and more.") ?? "Ask about projects, customers, schedules, stats, or tell me to create to-dos, book events, and more.")}</div>
        <div class="fma-suggests">${String(suggestions.map((entry) => `<button type="button" class="fma-suggest">${esc(entry)}</button>`).join(''))}</div>
      </div>
    `;
  }

  function statusPill(agent){
    const status = clean(agent.status);
    if (status === 'paused') return '<span class="fma-status-pill paused"><i class="fas fa-pause" aria-hidden="true"></i>Paused</span>';
    if (status === 'done') return '<span class="fma-status-pill done"><i class="fas fa-check" aria-hidden="true"></i>Finished</span>';
    return '<span class="fma-status-pill"><i class="fas fa-circle" style="font-size:6px" aria-hidden="true"></i>Active</span>';
  }

  function agentViewHtml(detail){
    const agent = object(detail.agent);
    const runs = array(detail.runs);
    const lastRun = agent.last_run_at ? `${relativeTime(agent.last_run_at)}${agent.last_run_status === 'failed' ? ' · <span class="fma-status-pill failed">Needs attention</span>' : ''}${agent.last_result ? ` · ${esc(agent.last_result)}` : ''}` : 'Not yet';
    const paused = agent.status === 'paused';
    return `<section class="fma-agent" aria-label="${esc(agent.title)}">
      <div class="fma-agent-top"><span class="icon"><i class="fas fa-clock" aria-hidden="true"></i></span><div><h2>${esc(agent.title)}</h2><p>${esc(agent.summary || 'No description yet.')}</p></div></div>
      <dl class="fma-agent-facts">
        <dt>Status</dt><dd>${statusPill(agent)}</dd>
        <dt>Schedule</dt><dd>${esc(agent.schedule_label)}${agent.timezone ? ` <span class="fma-agent-note">(${esc(agent.timezone)})</span>` : ''}</dd>
        ${agent.next_run_label ? `<dt>Next run</dt><dd>${esc(agent.next_run_label)}</dd>` : ''}
        <dt>Last run</dt><dd>${lastRun}</dd>
        <dt>Delivers to</dt><dd>Main thread and push notification</dd>
      </dl>
      <details><summary>What it does each run</summary><p>${esc(agent.instructions)}</p></details>
      <div class="fma-agent-actions">
        <button type="button" class="fma-btn primary" data-agent-action="run"><i class="fas fa-play" aria-hidden="true"></i>Run now</button>
        ${agent.status === 'done' ? '' : `<button type="button" class="fma-btn" data-agent-action="${paused ? 'resume' : 'pause'}"><i class="fas ${paused ? 'fa-play' : 'fa-pause'}" aria-hidden="true"></i>${paused ? 'Resume' : 'Pause'}</button>`}
        <button type="button" class="fma-btn" data-agent-action="main"><i class="fas fa-inbox" aria-hidden="true"></i>See results</button>
        <button type="button" class="fma-btn danger" data-agent-action="delete"><i class="fas fa-trash" aria-hidden="true"></i>Delete</button>
      </div>
      <span class="fma-agent-note" data-agent-status role="status"></span>
      ${runs.length ? `<div class="fma-agent-runs"><h3>Recent runs</h3>${runs.slice(0, 5).map((entry) => `<div class="fma-run"><time>${esc(relativeTime(entry.created_at))}</time><span>${entry.status === 'failed' ? '⚠︎ ' : ''}${esc(String(entry.content || '').split('\n').find((line) => line.trim()) || '')}</span></div>`).join('')}</div>` : ''}
    </section>
    <div class="fma-agent-chat-label">Change this agent</div>`;
  }

  // At work or done (GP-382): the window around the conversation (a minimized project window, an agentic flow's) shows
  // typing dots beside its name, then a new-message dot when the reply came while it was minimized (window-manager.js).
  let reportedWorking = false;
  function reportActivity(working){
    if (working === reportedWorking || !els?.drawer) return;
    reportedWorking = working;
    let windows = window.FirstMateWindows;
    if (!windows?.activity) { try { windows = window.top.FirstMateWindows; } catch (_) { windows = null; } }
    try { windows?.activity?.(els.drawer, working === null ? null : working ? 'working' : 'done'); } catch (_) {}
  }
  function renderMessages(options = {}){
    if (!els || disposed) return;
    // Messages can introduce widgets after the context/dashboard request.
    const boardState = boardOpen() ? 'open' : 'none';
    if ((els.drawer.dataset.board === 'open') !== (boardState === 'open')) syncLayout();
    const previousScroll = els.msgs.scrollTop;
    const parts = [];
    const live = voiceChats.get(state.threadId);
    const sessions = [...(voiceArchives.get(state.threadId) || []), ...(live ? [live] : [])];
    let liveInserted = false;
    const insertVoice = index => sessions.filter(chat => chat.startIndex === index).forEach(chat => {
      if (chat === live) { parts.push(['voice', '<div data-fma="voiceAnchor"></div>']); liveInserted = true; }
      else chat.entries.forEach((entry, at) => parts.push([`voice:${clean(entry.id) || `${chat.startIndex}:${at}`}`, messageHtml(entry,false)]));
    });
    // Assistant messages not drawn before pop in, with a sound, once the conversation has loaded (surface.intro).
    popNow.clear();
    if (surface.intro) for (const message of state.messages) {
      const id = clean(message.id);
      if (clean(message.role) !== 'assistant' || !id || popSeen.has(id)) continue;
      popSeen.add(id);
      if (popLive && !voiceCall) popNow.add(id);
    }
    if (state.view === 'agent' && state.agentDetail) parts.push(['agent', agentViewHtml(state.agentDetail)]);
    if (state.view === 'agent' && !state.agentDetail) parts.push(['agent', '<p class="fma-empty">Loading agent…</p>']);
    if (state.view !== 'agent' && !state.messages.length && !state.pending && !state.threadId && state.booting && !surface.page) {
      parts.push(['loading', '<p class="fma-empty">Loading…</p>']);
    } else if (state.view !== 'agent' && !state.messages.length && !state.pending && !introPlaying) {
      if (!sessions.some(chat => chat.entries.length) && !voiceCall) parts.push(['welcome', welcomeHtml()]);
    } else {
      // A scripted workflow line is shown once, even when an older conversation stored it twice.
      const scripted = new Set();
      state.messages.forEach((message, index) => {
        insertVoice(index);
        const line = object(message.data), lineKey = clean(line.line_key) || (clean(line.source) === 'guided_experience' ? `${clean(message.role)}\u0000${message.content}` : '');
        if (lineKey && scripted.has(lineKey)) return;
        if (lineKey) scripted.add(lineKey);
        const channelThread = state.threads.some(thread => clean(thread.id) === clean(state.threadId) && clean(thread.subject_id).startsWith('channel:'));
        if (clean(message.role) === 'user' && (object(message.data).automatic_channel_recap === true || (channelThread && index === 0 && message.content === 'Summarize the recent conversation in this channel, including decisions, open questions, and action items with their owners.'))) return;
        const key = clean(message.id) || `index:${index}`;
        if (sessions.some(chat => chat.hiddenIndexes.has(index))) {
          parts.push([key, widgetsHtml(object(message.data).renders)]);
          if (!boardOpen()) parts.push([key, panelsOf(message).map(panel => panelCardHtml(panel,{inline:true})).join('')]);
          return;
        }
        parts.push([key, messageHtml(message, options.animateLast && index >= state.messages.length - 2, index === state.messages.length - 1 && !state.pending && !state.scriptTyping)]);
      });
    }
    insertVoice(state.messages.length);
    if (!liveInserted) parts.push(['voice', '<div data-fma="voiceAnchor"></div>']);
    // Waiting on a reply: the typing dots a workflow shows, on every surface (GP-348).
    if ((state.pending || state.scriptTyping) && !voiceCall) {
      parts.push(['typing', `<div class="fma-msg assistant fma-typing fma-anim" role="status" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","assistant_typing","Typing") ?? "Typing")}"><span></span><span></span><span></span></div>`]);
    }
    reportActivity((state.pending || state.scriptTyping) && !voiceCall);
    replaceMessages(parts);
    // What the surface draws into the messages itself (an agentic flow's widgets on a phone, GP-366) goes back in.
    try { surface.onRender?.(els.msgs); } catch (error) { console.warn('[assistant] render hook failed', error); }
    if (popNow.size) playPop();
    // A credential form already drawn (a kept message, GP-397) is not loaded again.
    for(const host of els.msgs.querySelectorAll('[data-connection-credential]:not([data-connection-mounted])')) {
      host.dataset.connectionMounted='';
      const mount=()=>window.FirstMateConnections?.mountCredential(host,orgId(),host.dataset.connectionCredential);
      if(window.FirstMateConnections) mount();
      else {let script=document.querySelector('script[data-connections-ui]');if(!script){script=document.createElement('script');script.dataset.connectionsUi='1';script.src='/libraries/apps/settings/connections.js';document.head.append(script);}script.addEventListener('load',mount,{once:true});}
    }
    els.msgs.querySelector('[data-fma="voiceAnchor"]')?.replaceWith(els.voiceLog);
    if (els.msgs.lastChild !== els.voicePlay || els.voicePlay.previousSibling !== els.voiceStatus) els.msgs.append(els.voiceStatus, els.voicePlay);
    renderVoiceChat();
    fitPanels(els.msgs);
    syncVisualsToggle();
    scheduleBoardRender();
    refreshPresentedWidgets();
    if (options.keepScroll) els.msgs.scrollTop = previousScroll;
    else if (state.view === 'agent' && !options.animateLast) els.msgs.scrollTop = 0;
    else scrollToBottom();
    syncTitles();
  }

  function onMessagesClick(event){
    const flowChip = event.target.closest('[data-agentic-flow-open]');
    if (flowChip) { let render = null; try { render = JSON.parse(flowChip.dataset.agenticFlowOpen); } catch (_) {} if (render) void openAgenticFlow(render); return; }
    const dismiss=event.target.closest('[data-panel-dismiss]');
    if(dismiss){closedInlinePanels.add(dismiss.dataset.panelDismiss);reopenedPanels.delete(dismiss.dataset.panelDismiss);renderMessages({keepScroll:true});return;}
    const zoomed = zoomTarget(event);
    if (zoomed) { openZoom(zoomed); return; }
    const widget = event.target.closest('[data-focus-widget]');
    if (widget) {
      const target = [...els.boardItems.querySelectorAll('fm-platform-widget')].find(el => el.getAttribute('reference') === widget.dataset.focusWidget);
      target?.scrollIntoView({block:'nearest',behavior:'smooth'}); return;
    }
    // A tap inside a widget drawn in its card (data-fma-live, GP-366) is the widget's own.
    const widgetCard = event.target.closest('[data-fma-live]') ? null : event.target.closest('[data-fma-widget-open]');
    if (widgetCard) {
      const render = object(array(object(state.messages.find((entry) => clean(entry.id) === widgetCard.dataset.messageId)?.data).renders)[Number(widgetCard.dataset.renderIndex)]);
      try { surface.onWidgetOpen?.(widgetCard.dataset.fmaWidgetOpen, render); } catch (error) { console.warn('[assistant] widget open hook failed', error); }
      return;
    }
    const uploadButton = event.target.closest('[data-fma-upload]');
    if (uploadButton) {
      const offered = object(state.messages.find((entry) => clean(entry.id) === uploadButton.dataset.fmaUpload)?.data);
      const offer = clean(object(offered.upload).label) ? object(offered.upload) : object(array(offered.renders).map(object).filter((render) => clean(render.type) === 'upload_offer').at(-1));
      const picker = document.createElement('input'); picker.type = 'file'; if (clean(offer.accept)) picker.accept = clean(offer.accept);
      picker.addEventListener('change', async () => {
        if (!picker.files?.length) return;
        const files = [...picker.files];
        // The host may need to save what the conversation will refer to before the model reads the file.
        // It may also return the message to send instead (the setup names the one supplier there is).
        let message = clean(offer.message);
        try { const replaced = await surface.workflow?.onUpload?.(files); if (typeof replaced === 'string' && clean(replaced)) message = clean(replaced); } catch (error) { console.warn('[assistant] workflow upload hook failed', error); }
        sendWithFiles(message, files);
      }, { once:true });
      picker.click();
      return;
    }
    const choice = event.target.closest('[data-fma-choice]');
    if (choice) {
      // A line posted with its own onChoice (an agentic tutorial's Next, GP-326) answers once: its buttons go.
      const own = choiceHandlers.get(choice.dataset.messageId);
      if (own) { dropChoices(choice.dataset.messageId); try { own(choice.dataset.fmaChoice); } catch (error) { console.warn('[assistant] line choice hook failed', error); } return; }
      surface.workflow?.onChoice?.(choice.dataset.fmaChoice, choice.dataset.messageId); return;
    }
    const preview = event.target.closest('[data-fma-preview]');
    if (preview) { openLarge(preview.dataset.fmaPreview); return; }
    const faq = event.target.closest('[data-fma-faq]');
    if (faq) { if (!state.pending) tabQuestions?.answer?.(faq.dataset.fmaFaq); return; }
    const reply = event.target.closest('[data-fma-reply]');
    if (reply) { if (!state.pending) { els.input.value = reply.dataset.fmaReply; sendMessage(); } return; }
    const suggest = event.target.closest('.fma-suggest');
    if (suggest) { els.input.value = suggest.textContent; sendMessage(); return; }
    const source = event.target.closest('[data-open-agent]');
    if (source) { void openAgent(source.dataset.openAgent); return; }
    const focus = event.target.closest('[data-focus-panel]');
    if (focus) {
      const id = focus.dataset.focusPanel;
      if (large) { openLarge(`panel:${id}`); return; }
      const item = state.dashboard.find((entry) => clean(chatPanel(entry.panel || entry.artifact).id) === id);
      const panel = panelRegistry.get(id) || (item && chatPanel(item.panel || item.artifact)) || state.messages.flatMap(panelsOf).find((entry) => clean(entry.id) === id);
      if (!panel) return;
      closedInlinePanels.delete(id);dismissedPanels.delete(id);
      // Restore presentation membership so panel view also works after dashboard removal.
      reopenedPanels.set(id,panel);
      syncLayout();renderMessages({keepScroll:true});
      const card = els.boardItems.querySelector(`[data-panel-id="${CSS.escape(id)}"]`)?.closest('.fma-panel');
      if (card) { card.scrollIntoView({behavior:'smooth',block:'nearest'});card.classList.remove('flash');void card.offsetWidth;card.classList.add('flash'); }
      return;
    }
    const agentAction = event.target.closest('[data-agent-action]');
    if (agentAction) { void runAgentAction(agentAction.dataset.agentAction, agentAction); return; }
    const chip = event.target.closest('.fma-action');
    if (chip) {
      const wrap = chip.closest('.fma-actions');
      const message = [...state.messages, ...(voiceChats.get(state.threadId)?.entries || []), ...(voiceArchives.get(state.threadId) || []).flatMap(chat => chat.entries)].find((entry) => clean(entry.id) === clean(wrap?.getAttribute('data-message-id')));
      const action = object(array(object(object(message).data).actions)[Number(chip.getAttribute('data-action-index'))]);
      runNavigationAction(action);
    }
  }

  /**
   * Plays a reply's platform_navigate renders with the agent navigator. Its outcome goes back with the next turn
   * (ui_context.navigation.last); one that could not arrive also says why under the reply.
   */
  /** A navigation that only points at something on screen (focus, nothing to open): its chip says Show me (GP-326). */
  function pointOnly(target){ const value = object(target); return !!value.focus && !value.app && !value.project_id && !value.tab && !value.tray; }
  /** A reply's platform_navigate renders: a route's `steps` (GP-558), or one `target` from before routes. */
  function navigationRenders(renders){ return array(renders).filter(render => render?.type === 'platform_navigate' && (render.target || array(render.steps).length)); }
  function routeSteps(renders){ return renders.flatMap(render => array(render.steps).length ? array(render.steps) : [{ target:render.target }]); }
  /**
   * How long a reply stays still before its route plays (GP-627): long enough to read what it says about where it is
   * going, about a quarter second a word, between 1.2 and 6 seconds. A replay from Go there has nothing to read.
   */
  function readingTime(text){
    const words = clean(text).split(/\s+/).filter(Boolean).length;
    return words ? Math.min(6000, Math.max(1200, 600 + words * 240)) : 0;
  }
  async function playNavigation(renders, options = {}){
    const list = navigationRenders(renders);
    if (!list.length) return [];
    let results = [];
    const hold = readingTime(options.read);
    if (hold) {
      const thread = state.threadId;
      await new Promise(resolve => setTimeout(resolve, hold));
      // The person moved on meanwhile (another conversation, or this one closed for good): the way is not shown.
      if (disposed || state.threadId !== thread) return [];
    }
    // On a phone the assistant covers the page: it steps aside (the conversation is kept) so the person sees the way.
    // Not during a voice call, which closing would end.
    let stepped = false;
    try { if (!embedded && state.open && !voiceCall && window.matchMedia('(max-width: 760px)').matches) { close(); stepped = true; } } catch (_) {}
    showingTheWay += 1;
    try { const navigator = await ensureNavigator(); results = navigator ? await navigator.playRenders(list) : []; }
    catch (error) { console.warn('[assistant] navigation failed', error); return []; }
    finally { setTimeout(() => { showingTheWay -= 1; }, 50); }
    const failed = results.find(result => !result.arrived);
    if (failed && !options.silent && !disposed) {
      const words = navigatorNow()?.describe?.(failed.reason) || 'I could not get there.';
      state.messages.push({ id:`local_${Date.now()}_nav`, role:'assistant', content:words, data:{ status:'needs_input', local:true } });
      renderMessages({ animateLast:true });
      // It stepped aside to show the way; it comes back to say why it could not get there.
      if (stepped) open();
    }
    return results;
  }

  let commsThread = '';
  const COMMS_RENDERS = ['comms_draft', 'comms_call_open'];
  const commsRendersOf = (renders) => array(renders).filter(render => COMMS_RENDERS.includes(render?.type));
  /**
   * Plays a reply's Communications renders (GP-748, comms-renders.js): its draft goes into the reply box, or the calling
   * panel opens. One that could not be placed is said under the reply, a draft with its words so nothing is lost; the
   * next turn hears how it went (ui_context.comms_draft, comms_call).
   */
  async function playComms(renders){
    const list = commsRendersOf(renders);
    if (!list.length || disposed) return;
    const thread = state.threadId;
    let stepped = false, results = [];
    // As playNavigation: on a phone it steps aside so the person sees the reply box or the panel.
    try { if (!embedded && state.open && !voiceCall && window.matchMedia('(max-width: 760px)').matches) { close(); stepped = true; } } catch (_) {}
    try { results = await (await ensureCommsRenders()).play(list, { navigate: async (steps) => (await ensureNavigator())?.playRenders(steps) || [] }); }
    catch (error) { console.warn('[assistant] comms renders failed', error); results = list.map(render => ({ type:render.type, ok:false, render })); }
    commsThread = thread;
    const failed = results.filter(result => !result.ok);
    if (!failed.length || disposed || state.threadId !== thread) return;
    for (const result of failed) {
      const words = result.type === 'comms_draft'
        ? `${globalThis.PlatformLanguage?.text("platform-assistant","comms_draft_not_placed","I couldn’t put this in the reply box, so here it is to copy:") ?? "I couldn’t put this in the reply box, so here it is to copy:"}\n\n${clean(object(result.render.draft).text)}`
        : (globalThis.PlatformLanguage?.text("platform-assistant","comms_call_not_opened","I couldn’t open the calling panel. You can start the call from Communications.") ?? "I couldn’t open the calling panel. You can start the call from Communications.");
      state.messages.push({ id:`local_${Date.now()}_${result.type}`, role:'assistant', content:words, data:{ status:'needs_input', local:true } });
    }
    renderMessages({ animateLast:true });
    if (stepped) open();
  }

  function runNavigationAction(action){
    const kind = clean(action.kind);
    try {
      if (kind === 'project_tray' && clean(action.project_id)===projectId) {surface.openTray?.(clean(action.tray));return;}
      if (kind === 'agent' && clean(action.agent_id)) { void openAgent(clean(action.agent_id)); return; }
      if (kind === 'project' && clean(action.project_id)) {
        const projectId = clean(action.project_id);
        if (window.Portal.ProjectModal?.open) { window.Portal.ProjectModal.open(projectId); return; }
        if (window.Portal.modules?.request?.openProject) { window.Portal.modules.request.openProject({ id:projectId }); return; }
        window.dispatchEvent(new CustomEvent('fm:projects:open', { detail:{ id:projectId } }));
        return;
      }
      if (kind === 'tab' && clean(action.tab)) {
        if (window.Portal.navigation?.navigate) { window.Portal.navigation.navigate({ tab:clean(action.tab) }); return; }
        window.Portal.tabs?.activateTab?.(clean(action.tab));
      }
    } catch (error) {
      console.warn('[assistant] navigation action failed', error);
    }
  }

  function currentTitle(){
    if (state.view === 'settings') return { title:'Settings', sub:'' };
    if (state.view === 'agent') {
      const agent = object(state.agentDetail?.agent) || {};
      const summary = state.agents.find((entry) => clean(entry.id) === state.agentId) || agent;
      return { title:clean(summary.title) || 'Agent', sub:clean(summary.schedule_label) };
    }
    if (state.threadId && state.threadId === clean(state.mainThread?.id)) return { title:'', sub:'' };
    if (!state.threadId && !state.booted) return { title:state.assistantName, sub:'' };
    const thread = state.threads.find((entry) => clean(entry.id) === state.threadId);
    return { title:clean(thread?.title) || 'New side chat', sub:clean(thread?.subject_id).startsWith('channel:') ? 'Private channel conversation' : (state.threadId ? 'Side chat' : '') };
  }

  function syncTitles(){
    if (!els || disposed) return;
    const { title, sub } = currentTitle();
    els.headTitle.textContent = title || (embedded ? '' : state.assistantName);
    els.barTitle.textContent = title;
    els.barSub.textContent = sub;
    resizeComposerInput();
  }

  function sideChats(){
    const mainId = clean(state.mainThread?.id);
    return state.threads.filter((thread) => {
      const subject = clean(thread.subject_id);
      return clean(thread.id) !== mainId && subject !== 'main' && !subject.startsWith('agent:');
    });
  }

  function navItemHtml({ nav, id, name, meta, icon, current, extraClass = '' }){
    return `<button type="button" class="fma-nav-item ${extraClass}" data-nav="${nav}" data-id="${esc(id)}" aria-current="${current}"><span class="icon">${icon}</span><span class="text"><span class="name">${esc(name)}</span>${meta ? `<span class="meta">${esc(meta)}</span>` : ''}</span></button>`;
  }

  function sectionHtml(key, label, count, body){
    const collapsed = state.collapsed[key] === true && !state.historyQuery;
    return `<div class="fma-section" data-collapsed="${collapsed}"><button type="button" class="fma-section-head" data-section-toggle="${key}" aria-expanded="${!collapsed}"><i class="fas fa-chevron-down" aria-hidden="true"></i>${esc(label)}<span class="count">${count || ''}</span></button><div class="fma-section-body">${body}</div></div>`;
  }

  // GP-398: the history is refreshed in the background (every REFRESH_MS, on visibilitychange), so it is patched by
  // conversation and agent id, never redrawn: an unchanged list touches nothing, a new chat inserts one row, and the
  // "x ago" labels change in place. Clicks are delegated on historyList, so added rows need no binding.
  const historyKey = (node) => node.dataset?.nav ? `${node.dataset.nav}:${node.dataset.id}` : node.classList?.contains('fma-section') ? `section:${node.firstElementChild?.dataset.sectionToggle}` : null;
  function paintHistory(html){
    if (els.historyList.fmaDrawn === html) return;
    const patch = window.PlatformUI?.patchChildren;
    if (patch) patch(els.historyList, html, { key:historyKey });
    else els.historyList.innerHTML = html;
    els.historyList.fmaDrawn = html;
  }

  function renderHistory(){
    if (!els || disposed) return;
    const query = state.historyQuery;
    if (projectSurface()) { paintHistory(state.mainThread ? navItemHtml({nav:'thread',id:state.mainThread.id,name:'Project conversation',meta:'Private to you',icon:'<span class="fma-logo"></span>',current:true}) : ''); return; }
    const matchingIds = new Set(state.historyMatches.map((match) => clean(match.thread_id)));
    const main = state.mainThread;
    const mainId = clean(main?.id);
    const agents = state.agents.filter((agent) => !query || `${agent.title} ${agent.summary}`.toLowerCase().includes(query));
    const chats = sideChats().filter((thread) => !query || clean(thread.title || 'New conversation').toLowerCase().includes(query) || matchingIds.has(clean(thread.id)));
    const parts = [];
    if (mainId && (!query || 'main thread'.includes(query) || matchingIds.has(mainId))) {
      parts.push(navItemHtml({ nav:'thread', id:mainId, name:'Main thread', meta:main.updated_at ? `Updated ${relativeTime(main.updated_at).toLowerCase()}` : '', icon:'<span class="fma-logo" aria-hidden="true"></span>', current:state.view !== 'agent' && state.threadId === mainId, extraClass:'is-main' }));
    }
    const agentItems = agents.map((agent) => {
      const status = clean(agent.status);
      const icon = status === 'paused' ? 'fa-pause' : status === 'done' ? 'fa-check' : agent.last_run_status === 'failed' ? 'fa-triangle-exclamation' : 'fa-clock';
      const meta = status === 'paused' ? 'Paused' : status === 'done' ? 'Finished' : clean(agent.schedule_label);
      return navItemHtml({ nav:'agent', id:clean(agent.id), name:agent.title, meta, icon:`<i class="fas ${icon}" aria-hidden="true"></i>`, current:state.view === 'agent' && state.agentId === clean(agent.id), extraClass:`is-${status || 'active'}` });
    }).join('');
    if (agents.length || !query) {
      parts.push(sectionHtml('agents', 'Agents', agents.length, agentItems));
    }
    const chatItems = chats.map((thread) => navItemHtml({ nav:'thread', id:clean(thread.id), name:clean(thread.title) || 'New conversation', meta:relativeTime(thread.updated_at), icon:'<i class="far fa-comment" aria-hidden="true"></i>', current:state.view !== 'agent' && clean(thread.id) === state.threadId }));
    if (chats.length || !query) {
      parts.push(sectionHtml('chats', 'Side chats', chats.length, chatItems.join('')));
    }
    if (query && !agents.length && !chats.length && !parts.length) parts.push('<div class="fma-empty">No matches.</div>');
    paintHistory(parts.join(''));
    if (els.navName && els.navName.textContent !== state.assistantName) els.navName.textContent = state.assistantName;
  }

  function setView(view){
    if (view !== state.view) stopVoice();
    state.view = view;
    if (!els || disposed) return;
    if (surface.page) els.drawer.dataset.view = view;
    const settings = view === 'settings';
    els.msgs.style.display = settings ? 'none' : '';
    els.composer.style.display = settings ? 'none' : '';
    els.settingsPanel.style.display = settings ? '' : 'none';
    if (settings) void renderSettings();
    syncLayout();
    syncTitles();
    renderHistory();
  }

  function sidebarExternal(){
    return !!els?.sidebar && els.sidebar.parentElement?.id === 'sidebarAgentsList';
  }

  function mountSidebar(container){
    if (!available() || !container) return;
    build();
    if (!els?.sidebar) return;
    if (els.sidebar.parentElement !== container) container.appendChild(els.sidebar);
    renderHistory();
    syncSidebar();
    void boot();
  }

  function unmountSidebar(){
    if (!sidebarExternal()) return;
    const body = els.drawer.querySelector('[data-fma="body"]');
    body?.insertBefore(els.sidebar, els.drawer.querySelector('[data-fma="content"]'));
    state.sidebarOpen = false;
    syncSidebar();
  }

  function syncSidebar(){
    if (!els || disposed) return;
    els.drawer.dataset.sidebarOpen = String(state.sidebarOpen);
    if (surface.page && large) { large.root.dataset.sidebar = String(state.sidebarOpen); els.sidebar.inert = !state.sidebarOpen; surface.page.onConversations?.(state.sidebarOpen); }
    els.sidebarToggle.setAttribute('aria-expanded',String(sidebarExternal() || state.sidebarOpen));
    els.sidebarToggle.setAttribute('aria-label',state.sidebarOpen ? 'Close conversations' : 'Open conversations');
  }

  function toggleHistory(){
    if (sidebarExternal()) { window.Portal?.sidebarModes?.activate?.('agents'); return; }
    state.sidebarOpen = !state.sidebarOpen;
    syncSidebar();
    if (state.sidebarOpen) renderHistory();
  }

  async function renderSettings(){
    const panel = els?.settingsPanel;
    if (!panel || !window.AssistantAPI) return;
    panel.innerHTML = `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c2e87241c916fb","Loading assistant settings…") ?? "Loading assistant settings…")}</p>`;
    try {
      const canManage = window.Portal?.util?.hasPerm?.('manage_company_settings') === true;
      const [profileResult, memoryResult, myAgentsResult] = await Promise.all([
        window.AssistantAPI.profile.load(orgId()), window.AssistantAPI.memories.list(orgId()),
        window.AssistantAPI.agents.list(orgId()).catch(() => ({ agents:state.agents }))
      ]);
      state.agents = array(myAgentsResult.agents);
      renderHistory();
      const [organizationResult, globalResult, catalogResult] = canManage ? await Promise.allSettled([
        window.AssistantAPI.settings.load(orgId()),
        window.AssistantAPI.globalInstructions.load(orgId()),
        window.AgentsAPI?.catalog?.(orgId()) || Promise.resolve({agents:[]})
      ]) : [];
      if (state.view !== 'settings') return;
      let profile = object(profileResult.profile);
      const memories = array(memoryResult.memories);
      let organization = organizationResult?.status === 'fulfilled' ? object(organizationResult.value.settings) : null;
      const globalInstructions = globalResult?.status === 'fulfilled' ? object(globalResult.value) : null;
      const agentsAvailable = catalogResult?.status === 'fulfilled';
      // The focused notification and terminology assistants share the company assistant's settings (GP-649): no cards of their own.
      const agents = agentsAvailable ? array(catalogResult.value.agents).filter((agent) => !['assistant','notification_assistant','terminology_assistant'].includes(clean(agent.id))) : [];
      const toggle = (key, title, hint, checked) => `<label class="fma-toggle-row"><span><strong>${esc(title)}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</span><input type="checkbox" role="switch" class="fma-toggle" data-fma-setting="${key}" ${checked ? 'checked' : ''} aria-label="${esc(title)}"></label>`;
      const tabs = [
        ['personalization','Personalization'], ['my-agents','Agents'], ['memory','Memory'],
        ...(canManage ? [['capabilities','Capabilities'],['agents','Company agents'],['advanced','Advanced']] : [])
      ];
      if (!tabs.some(([id]) => id === state.settingsTab)) state.settingsTab = 'personalization';
      const companyPersonalization = organization ? `<div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_975acccacf1e54","Company assistant") ?? "Company assistant")}</h3><small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_dd6927648da8f9","The name your team sees, and what your company says about itself. The assistant keeps this in mind for everyone.") ?? "The name your team sees, and what your company says about itself. The assistant keeps this in mind for everyone.")}</small><label>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_809927621a5934","Assistant name") ?? "Assistant name")}<input type="text" maxlength="80" data-fma-setting="assistantName" value="${esc(organization.assistant_name || '')}"></label><label>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_ba07c64e0b34c5","About your company") ?? "About your company")}<textarea rows="8" maxlength="50000" data-fma-setting="organizationInstructions" placeholder="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_9e670888bc87df","What you do, where you work, who your customers are and what matters to you.") ?? "What you do, where you work, who your customers are and what matters to you.")}">${esc(organization.custom_instructions || '')}</textarea></label><button type="button" class="fma-settings-primary" data-fma-setting="saveCompanyPersonalization">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_e0d6b22d67658c","Save company details") ?? "Save company details")}</button><span class="fma-status" data-fma-status="company-personalization" role="status"></span></div>` : (canManage ? `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_0fe3fd49f654b6","Company settings could not be loaded.") ?? "Company settings could not be loaded.")}</p>` : '');
      const scope = object(organization?.data_scope);
      // GP-649: the company assistant has no off switch; a company limits what it may do and see.
      const capabilityControls = organization ? `<div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_bda1d0ed0e9469","What it can do") ?? "What it can do")}</h3>
          ${toggle('allowActions','Take actions','Create to-dos, move stages, schedule events and trigger automations.',organization.allow_actions !== false)}
          ${toggle('allowNotes','Post project notes','Write internal project notes when asked.',organization.allow_notes !== false)}
          ${toggle('allowMessaging','Send customer messages','Requires chat confirmation and the messaging feature.',organization.allow_messaging === true)}
        </div><div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_a4de02818ea054","What it can see") ?? "What it can see")}</h3>
          ${toggle('scopeProjects','Projects','Project details and stages.',scope.projects !== false)}
          ${toggle('scopeContacts','Contacts','Customer and contact search.',scope.contacts !== false)}
          ${toggle('scopeStats','Stats','Business metrics.',scope.stats !== false)}
          ${toggle('scopeDocuments','Documents','Proposals, invoices, contracts and reports.',scope.documents !== false)}
          ${toggle('scopeSchedule','Schedule','Calendar and project events.',scope.schedule !== false)}
          ${toggle('scopeActivity','Activity feed','Recent platform events.',scope.activity !== false)}
        </div><button type="button" class="fma-settings-primary" data-fma-setting="saveCapabilities">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_9eb682a2c55c41","Save capabilities") ?? "Save capabilities")}</button><span class="fma-status" data-fma-status="capabilities" role="status"></span>` : `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4de38269f020cf","Capability settings could not be loaded.") ?? "Capability settings could not be loaded.")}</p>`;
      const agentControls = agents.length ? agents.map((agent) => {
        const settings = object(agent.settings);
        return `<div class="fma-settings-card" data-agent-id="${esc(agent.id)}"><h3>${esc(agent.title || agent.id)}</h3><small>${esc(agent.description || '')}</small>${toggle('agentEnabled','Enabled','Available to permitted users.',settings.enabled !== false)}<label>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_7a4ba138f3b6f4","Display name") ?? "Display name")}<input type="text" maxlength="80" data-agent-name value="${esc(settings.display_name || agent.title || '')}"></label><label>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_bc5d173815594c","Company instructions") ?? "Company instructions")}<textarea rows="3" data-agent-instructions>${esc(settings.custom_instructions || '')}</textarea></label><details><summary>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_b9b3b75efb2e5b","Advanced configuration") ?? "Advanced configuration")}</summary><small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_a54b24f3d8bfd4","All settings published by this agent. Changes are validated by the agent service.") ?? "All settings published by this agent. Changes are validated by the agent service.")}</small><textarea rows="8" data-agent-advanced spellcheck="false">${esc(JSON.stringify(settings, null, 2))}</textarea></details><button type="button" class="fma-settings-primary" data-agent-save>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_eb898cb9de4f41","Save agent") ?? "Save agent")}</button><span class="fma-status" data-agent-status role="status"></span></div>`;
      }).join('') : (agentsAvailable ? `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_550bb66d5a8c16","No other agent settings are available.") ?? "No other agent settings are available.")}</p>` : `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c3ac03b1b09d39","Registered agent settings could not be loaded.") ?? "Registered agent settings could not be loaded.")}</p>`);
      const myAgentRows = state.agents.map((agent) => `<div class="fma-agent-row" data-my-agent="${esc(agent.id)}"><div class="info"><strong>${esc(agent.title)}</strong><span>${esc(agent.summary || '')}</span><span>${statusPill(agent)} ${esc(agent.schedule_label)}${agent.next_run_label ? ` · next ${esc(agent.next_run_label)}` : ''}${agent.last_run_at ? ` · last ran ${esc(relativeTime(agent.last_run_at).toLowerCase())}` : ''}</span>${agent.last_result ? `<span>“${esc(agent.last_result)}”</span>` : ''}</div><div class="fma-agent-actions"><button type="button" data-my-agent-action="open">Open</button><button type="button" data-my-agent-action="run">Run now</button>${agent.status === 'done' ? '' : `<button type="button" data-my-agent-action="${agent.status === 'paused' ? 'resume' : 'pause'}">${agent.status === 'paused' ? 'Resume' : 'Pause'}</button>`}<button type="button" data-my-agent-action="delete">Delete</button></div></div>`).join('');
      const myAgentsSection = `<section class="fma-settings-section" data-settings-section="my-agents" data-active="${state.settingsTab === 'my-agents'}" role="tabpanel"><div class="fma-settings-card"><h3>Your agents</h3><small>Agents are tasks the assistant runs for you on a schedule. Results arrive in your main thread with a push notification. To add one, ask in chat, for example “every morning at 11, tell me how yesterday went.”</small>${myAgentRows || '<p>No agents yet.</p>'}<span class="fma-status" data-fma-status="my-agents" role="status"></span></div></section>`;
      panel.innerHTML = `<button type="button" data-fma-setting="back"><i class="fas fa-arrow-left" aria-hidden="true"></i>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_a023e5056abb84"," Back to conversation") ?? " Back to conversation")}</button><h2>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4de5354dc7d33d","Assistant settings") ?? "Assistant settings")}</h2>
        <nav class="fma-settings-tabs" role="tablist" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4de5354dc7d33d","Assistant settings") ?? "Assistant settings")}">${tabs.map(([id,label]) => `<button type="button" role="tab" data-settings-tab="${id}" aria-selected="${state.settingsTab === id}">${label}</button>`).join('')}</nav>
        <section class="fma-settings-section" data-settings-section="personalization" data-active="${state.settingsTab === 'personalization'}" role="tabpanel"><div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_d96f4155237338","Your instructions") ?? "Your instructions")}</h3><small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_092e2683575a85","These apply only when the assistant talks with you.") ?? "These apply only when the assistant talks with you.")}</small><label>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_d96f4155237338","Your instructions") ?? "Your instructions")}<textarea data-fma-setting="instructions" rows="5" maxlength="4000">${esc(profile.instructions || '')}</textarea></label><button type="button" class="fma-settings-primary" data-fma-setting="savePersonalization">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_0bbb4f72e85c31","Save your instructions") ?? "Save your instructions")}</button><span class="fma-status" data-fma-status="personalization" role="status"></span></div>${companyPersonalization}</section>
        ${myAgentsSection}
        <section class="fma-settings-section" data-settings-section="memory" data-active="${state.settingsTab === 'memory'}" role="tabpanel"><div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_578a27272b6da5","Memory") ?? "Memory")}</h3><small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_9f04c33765b8fd","Turning memory off keeps your saved entries but leaves them out of conversations.") ?? "Turning memory off keeps your saved entries but leaves them out of conversations.")}</small>${toggle('memoryEnabled','Use saved memories','Apply your saved memories in future conversations.',profile.memory_enabled !== false)}<button type="button" class="fma-settings-primary" data-fma-setting="saveMemoryPreference">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_67b519a6ab6e3c","Save memory preference") ?? "Save memory preference")}</button><span class="fma-status" data-fma-status="memory" role="status"></span></div><div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_eb56489e082fd9","Saved memories") ?? "Saved memories")}</h3><div data-fma-setting="memories">${memories.length ? memories.map((memory) => `<div class="fma-memory"><input type="text" maxlength="500" value="${esc(memory.content || '')}" data-memory-id="${esc(memory.id)}"><button type="button" data-memory-save="${esc(memory.id)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_668e4dc30d7670","Save memory") ?? "Save memory")}">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_5bab3e72de1ebf","Save") ?? "Save")}</button><button type="button" data-memory-delete="${esc(memory.id)}" aria-label="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_ff0fb6e523ab6f","Delete memory") ?? "Delete memory")}">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_4fc60207629a44","Delete") ?? "Delete")}</button></div>`).join('') : `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_06d02b720eb265","No saved memories.") ?? "No saved memories.")}</p>`}</div><div class="fma-memory"><input type="text" maxlength="500" data-fma-setting="newMemory" placeholder="${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_0a3f7a80f1c622","Add a memory") ?? "Add a memory")}"><button type="button" data-fma-setting="addMemory">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c807a71e1c06f5","Add") ?? "Add")}</button></div>${memories.length ? `<button type="button" data-fma-setting="clearMemories">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_c33cd2765f45dc","Clear all memories") ?? "Clear all memories")}</button>` : ''}<span class="fma-status" data-fma-status="memories" role="status"></span></div></section>
        ${canManage ? `<section class="fma-settings-section" data-settings-section="capabilities" data-active="${state.settingsTab === 'capabilities'}" role="tabpanel">${capabilityControls}</section><section class="fma-settings-section" data-settings-section="agents" data-active="${state.settingsTab === 'agents'}" role="tabpanel">${agentControls}</section><section class="fma-settings-section" data-settings-section="advanced" data-active="${state.settingsTab === 'advanced'}" role="tabpanel"><div class="fma-settings-card"><h3>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_8bad1d5a384a61","Platform-wide instructions") ?? "Platform-wide instructions")}</h3><small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_47f6055ec0c66b","These apply to the global assistant in every organization. Only a verified platform administrator can edit them.") ?? "These apply to the global assistant in every organization. Only a verified platform administrator can edit them.")}</small>${globalInstructions ? `<textarea rows="6" maxlength="8000" data-fma-setting="globalInstructions" ${globalInstructions.can_edit ? '' : 'readonly'}>${esc(globalInstructions.instructions || '')}</textarea>${globalInstructions.can_edit ? `<button type="button" class="fma-settings-primary" data-fma-setting="saveGlobal">${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_384a9ef1063a0c","Save platform instructions") ?? "Save platform instructions")}</button>` : `<small>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_7f751dac11a734","Read only for your account.") ?? "Read only for your account.")}</small>`}` : `<p>${(globalThis.PlatformLanguage?.htmlText("platform-assistant","m_1c6353bbf054b2","Platform instructions could not be loaded.") ?? "Platform instructions could not be loaded.")}</p>`}<span class="fma-status" data-fma-status="advanced" role="status"></span></div></section>` : ''}`;
      panel.querySelector('[data-fma-setting="back"]')?.addEventListener('click', () => setView(state.agentId ? 'agent' : 'chat'));
      panel.querySelectorAll('[data-my-agent-action]').forEach((button) => button.addEventListener('click', async () => {
        const agentId = button.closest('[data-my-agent]')?.dataset.myAgent;
        const action = button.dataset.myAgentAction;
        const status = panel.querySelector('[data-fma-status="my-agents"]');
        if (!agentId) return;
        if (action === 'open') { void openAgent(agentId); return; }
        if (action === 'delete' && !window.confirm('Delete this agent? Its past results stay in your main thread.')) return;
        button.disabled = true;
        try {
          if (action === 'run') { await window.AssistantAPI.agents.run(orgId(), agentId); if (status) status.textContent = 'Queued. The result will appear in your main thread in about a minute.'; }
          else if (action === 'delete') { await window.AssistantAPI.agents.remove(orgId(), agentId); await renderSettings(); }
          else { await window.AssistantAPI.agents.update(orgId(), agentId, { status:action === 'pause' ? 'paused' : 'active' }); await renderSettings(); }
        } catch (error) { if (status) status.textContent = error?.message || 'That did not work.'; }
        finally { if (button.isConnected) button.disabled = false; }
      }));
      panel.querySelectorAll('[data-settings-tab]').forEach((tab) => tab.addEventListener('click', () => {
        state.settingsTab = tab.dataset.settingsTab;
        panel.querySelectorAll('[data-settings-tab]').forEach((item) => item.setAttribute('aria-selected',String(item === tab)));
        panel.querySelectorAll('[data-settings-section]').forEach((section) => { section.dataset.active = String(section.dataset.settingsSection === state.settingsTab); });
      }));
      const value = (key) => panel.querySelector(`[data-fma-setting="${key}"]`)?.checked === true;
      const run = async (key, operation, refresh = false) => {
        const status = panel.querySelector(`[data-fma-status="${key}"]`);
        if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform-assistant","m_ea600c018fb36c","Saving…") ?? "Saving…");
        try {
          const result = await operation();
          if (refresh) await renderSettings();
          const currentStatus = els?.settingsPanel?.querySelector(`[data-fma-status="${key}"]`);
          if (currentStatus) currentStatus.textContent = (globalThis.PlatformLanguage?.text("platform-assistant","m_47bbabb50774cf","Saved.") ?? "Saved.");
          return result;
        }
        catch (error) { if (status) status.textContent = error?.message || 'Could not save.'; return null; }
      };
      panel.querySelector('[data-fma-setting="savePersonalization"]')?.addEventListener('click', async () => {
        const result = await run('personalization', () => window.AssistantAPI.profile.save(orgId(), {
        instructions:panel.querySelector('[data-fma-setting="instructions"]').value,
        memory_enabled:profile.memory_enabled !== false
        }));
        if (result) profile = object(result.profile);
      });
      panel.querySelector('[data-fma-setting="saveMemoryPreference"]')?.addEventListener('click', async () => {
        const result = await run('memory', () => window.AssistantAPI.profile.save(orgId(), {
          instructions:profile.instructions || '', memory_enabled:value('memoryEnabled')
        }));
        if (result) profile = object(result.profile);
      });
      panel.querySelector('[data-fma-setting="saveCompanyPersonalization"]')?.addEventListener('click', async () => {
        const result = await run('company-personalization', () => window.AssistantAPI.settings.save(orgId(), {
        ...organization,
        assistant_name:panel.querySelector('[data-fma-setting="assistantName"]').value,
        custom_instructions:panel.querySelector('[data-fma-setting="organizationInstructions"]').value
        }));
        if (result) organization = object(result.settings);
      });
      panel.querySelector('[data-fma-setting="saveCapabilities"]')?.addEventListener('click', async () => {
        const result = await run('capabilities', () => window.AssistantAPI.settings.save(orgId(), {
          ...organization,
          allow_actions:value('allowActions'),
          allow_notes:value('allowNotes'), allow_messaging:value('allowMessaging'),
          data_scope:{ projects:value('scopeProjects'), contacts:value('scopeContacts'), stats:value('scopeStats'), documents:value('scopeDocuments'), schedule:value('scopeSchedule'), activity:value('scopeActivity') }
        }));
        if (result) organization = object(result.settings);
      });
      panel.querySelector('[data-fma-setting="addMemory"]')?.addEventListener('click', () => {
        const content = clean(panel.querySelector('[data-fma-setting="newMemory"]').value);
        if (content) void run('memories', () => window.AssistantAPI.memories.add(orgId(), content), true);
      });
      panel.querySelectorAll('[data-memory-save]').forEach((button) => button.addEventListener('click', () => {
        const input = [...panel.querySelectorAll('[data-memory-id]')].find((node) => node.dataset.memoryId === button.dataset.memorySave);
        if (input) void run('memories', () => window.AssistantAPI.memories.update(orgId(), button.dataset.memorySave, input.value), true);
      }));
      panel.querySelectorAll('[data-memory-delete]').forEach((button) => button.addEventListener('click', () => run('memories', () => window.AssistantAPI.memories.remove(orgId(), button.dataset.memoryDelete), true)));
      panel.querySelector('[data-fma-setting="clearMemories"]')?.addEventListener('click', () => {
        if (window.confirm((globalThis.PlatformLanguage?.text("platform-assistant","m_6c1b290f1ddee9","Delete all your saved assistant memories?") ?? "Delete all your saved assistant memories?"))) void run('memories', () => window.AssistantAPI.memories.clear(orgId()), true);
      });
      panel.querySelector('[data-fma-setting="saveGlobal"]')?.addEventListener('click', () => run('advanced', () => window.AssistantAPI.globalInstructions.save(orgId(), panel.querySelector('[data-fma-setting="globalInstructions"]').value)));
      panel.querySelectorAll('[data-agent-id]').forEach((card) => card.querySelector('[data-agent-save]')?.addEventListener('click', async () => {
        const id = card.dataset.agentId;
        const status = card.querySelector('[data-agent-status]');
        const current = agents.find((agent) => clean(agent.id) === id);
        if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform-assistant","m_ea600c018fb36c","Saving…") ?? "Saving…");
        try {
          const advanced = JSON.parse(card.querySelector('[data-agent-advanced]').value);
          if (!advanced || typeof advanced !== 'object' || Array.isArray(advanced)) throw new Error('Advanced configuration must be a JSON object.');
          const result = await window.AgentsAPI.settings.save(orgId(), id, {
            ...advanced, enabled:card.querySelector('[data-fma-setting="agentEnabled"]')?.checked === true,
            display_name:card.querySelector('[data-agent-name]').value,
            custom_instructions:card.querySelector('[data-agent-instructions]').value
          });
          if (current) current.settings = result.settings;
          card.querySelector('[data-agent-advanced]').value = JSON.stringify(result.settings, null, 2);
          if (status) status.textContent = (globalThis.PlatformLanguage?.text("platform-assistant","m_47bbabb50774cf","Saved.") ?? "Saved.");
        } catch (error) { if (status) status.textContent = error?.message || 'Could not save.'; }
      }));
    } catch (error) { panel.textContent = error?.message || 'Assistant settings could not be loaded.'; }
  }

  function voiceChat(threadId = state.threadId){
    if (!voiceChats.has(threadId)) voiceChats.set(threadId, {entries:[], hiddenIndexes:new Set(), status:'', startIndex:state.messages.length});
    return voiceChats.get(threadId);
  }
  function renderVoiceChat(){
    if (!els || disposed) return;
    const chat = voiceChats.get(state.threadId);
    const nearBottom = els.msgs.scrollHeight - els.msgs.scrollTop - els.msgs.clientHeight < 90;
    if (chat?.entries.length) els.msgs.querySelectorAll('.fma-welcome,.fma-opener,.fma-opener-replies').forEach((node) => node.remove());
    const entries = chat?.entries || [];
    const ids = new Set(entries.map(entry => entry.id));
    for (const node of [...els.voiceLog.children]) if (!ids.has(node.dataset.voiceEntry)) node.remove();
    for (const entry of entries) {
      let node = [...els.voiceLog.children].find(node => node.dataset.voiceEntry === entry.id);
      if (!node) { node = document.createElement('div'); node.dataset.voiceEntry = entry.id; els.voiceLog.append(node); }
      if (node.__content !== entry.content) { node.innerHTML = messageHtml(entry,false); node.__content = entry.content; }
    }
    els.voiceStatus.textContent = chat?.status || '';
    fitPanels(els.voiceLog);
    if (nearBottom) scrollToBottom();
  }
  function setVoiceStatus(text, call = voiceCall){
    const threadId = call?.threadId || state.threadId;
    voiceChat(threadId).status = text;
    if (threadId === state.threadId && els) els.voiceStatus.textContent = text;
  }
  function voiceEntry(call, role, text, data = {}){
    const entry = {id:`voice_${Date.now()}_${Math.random()}`,role,content:text,data};
    voiceChat(call.threadId).entries.push(entry);
    if (state.threadId === call.threadId) renderVoiceChat();
    return entry;
  }
  function updateVoiceControls(){
    if (!els) return;
    const active = Boolean(voiceCall);
    els.drawer.dataset.voice = String(active);
    surface.onState?.({voice:active,pending:state.pending,threadId:state.threadId});
    els.voiceIndicator.hidden = !active;
    els.mic.hidden = active; els.voice.hidden = active;
    els.voiceMute.hidden = !active; els.voiceEnd.hidden = !active;
    const muted = voiceCall?.muted === true;
    els.voiceMute.title = muted ? 'Unmute microphone' : 'Mute microphone';
    els.voiceMute.setAttribute('aria-label',els.voiceMute.title);
    els.voiceMute.setAttribute('aria-pressed',String(muted));
    els.voiceMute.innerHTML = `<i class="fas ${muted ? 'fa-microphone-slash' : 'fa-microphone'}" aria-hidden="true"></i>`;
  }
  function startVoiceMeter(call, stream){
    if (!call.audioContext || call.stopped) return;
    try {
      const source = call.audioContext.createMediaStreamSource(stream);
      const analyser = call.audioContext.createAnalyser(); analyser.fftSize = 256;
      const silent = call.audioContext.createGain(); silent.gain.value = 0;
      source.connect(analyser); analyser.connect(silent); silent.connect(call.audioContext.destination);
      const samples = new Float32Array(analyser.fftSize);
      const bars = [...els.voiceIndicator.children];
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
      let level = 0;
      const frame = () => {
        if (call.stopped) return;
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum,value) => sum + value * value, 0) / samples.length);
        level = level * .55 + Math.min(1, rms * 9) * .45;
        bars.forEach((bar,index) => { const shape = 1 - Math.abs(index - 4) / 6; bar.style.transform = `scaleY(${reduced.matches ? .4 : .18 + level * shape})`; });
        call.meterFrame = requestAnimationFrame(frame);
      };
      call.meterFrame = requestAnimationFrame(frame);
    } catch (_) { /* Audio playback continues if metering is unavailable. */ }
  }

  function voiceCue(call, kind){
    const context = call.audioContext;
    clearInterval(call.connectingTone);
    call.cueNodes?.forEach(node => { try { node.stop(); } catch (_) {} });
    call.cueNodes = [];
    if (!context || context.state === 'closed') return;
    const play = (notes,volume=.035) => {
      notes.forEach(([frequency,delay,duration]) => {
        const oscillator=context.createOscillator(), gain=context.createGain(), time=context.currentTime+delay;
        oscillator.type='sine'; oscillator.frequency.setValueAtTime(frequency,time);
        oscillator.frequency.exponentialRampToValueAtTime(frequency*.82,time+duration);
        gain.gain.setValueAtTime(.0001,time); gain.gain.exponentialRampToValueAtTime(volume,time+.025); gain.gain.exponentialRampToValueAtTime(.0001,time+duration);
        oscillator.connect(gain);gain.connect(context.destination);oscillator.start(time);oscillator.stop(time+duration+.02);
        call.cueNodes.push(oscillator);oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();call.cueNodes=call.cueNodes.filter(node=>node!==oscillator);};
      });
    };
    try {
      if (kind==='start') {
        play([[380,0,.16],[560,.1,.22]]);
        call.connectingTone=setInterval(()=>{if(!call.stopped&&!call.ready)play([[240,0,.5],[300,.3,.5]],.008);},1300);
      } else if(kind==='connected') play([[480,0,.15],[720,.1,.2],[960,.22,.25]],.025);
      else play([[540,0,.19],[320,.14,.28]],.025);
    } catch (_) { /* Audio cues never block a voice connection. */ }
  }

  function stopVoice(message = 'Voice ended. Any task already submitted continues in this conversation.') {
    const call = voiceCall;
    if (!call) return;
    voiceCall = null;
    if (stopActiveVoice === stopVoice) stopActiveVoice = null;
    call.stopped = true;
    clearTimeout(call.timeout); clearTimeout(call.connectTimeout);
    cancelAnimationFrame(call.meterFrame); voiceCue(call,'end');
    setTimeout(() => call.audioContext?.close().catch(() => {}),500);
    [...els.voiceIndicator.children].forEach(bar => bar.style.transform = 'scaleY(.2)');
    call.stream?.getTracks().forEach(track => track.stop());
    if (call.events?.readyState === 'open') {
      try { call.events.send(JSON.stringify({type:'session.close'})); } catch (_) {}
    }
    // Keep events alive briefly to receive session.closed, while stopping capture immediately.
    call.closeTimer = setTimeout(() => { call.events?.close(); call.peer?.close(); }, 1500);
    if (call.closeToken) window.AssistantAPI.closeVoice(call.orgId, call.threadId, call.closeToken).catch(() => null);
    els.voiceAudio.pause(); els.voiceAudio.srcObject = null; els.voiceAudio.hidden = true;
    els.voicePlay.hidden = true;
    setVoiceStatus(message, call);
    updateComposer();
  }

  async function startVoice() {
    if (voiceCall || recorder || state.pending || disposed) return;
    stopActiveVoice?.();
    stopActiveVoice = stopVoice;
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      setVoiceStatus('Voice needs a browser with microphone access over HTTPS.'); return;
    }
    const call = { orgId:orgId(), threadId:state.threadId, stream:null, peer:null, events:null, stopped:false,
      ready:false, muted:false, transcript:[], speakerEntries:{}, cursor:0, pending:0, baselineCount:state.messages.length, seen:new Set(), chain:Promise.resolve(), closeToken:'' };
    const previousChat = voiceChats.get(state.threadId);
    if (previousChat?.entries.length) {
      voiceArchives.set(state.threadId,[...(voiceArchives.get(state.threadId) || []),previousChat]);
      voiceChats.delete(state.threadId);
    }
    voiceCall = call;
    renderMessages();
    setVoiceStatus('Connecting…',call);
    const Audio = window.AudioContext || window.webkitAudioContext;
    try { if (Audio) { call.audioContext = new Audio(); call.audioContext.resume().catch(() => {}); } } catch (_) {}
    voiceCue(call,'start');
    updateComposer();
    const transmit = (type, content, delegationId) => {
      if (call.stopped || !call.ready || call.events?.readyState !== 'open') return;
      // Append events have a 500-token limit; conservative Unicode chunks also fit non-English text.
      for (const chunk of Array.from(content).reduce((a,c) => { if (!a.length || new TextEncoder().encode(a.at(-1) + c).length > 450) a.push(''); a[a.length-1] += c; return a; }, [])) {
        call.events.send(JSON.stringify({type,delegation_id:delegationId,content:chunk}));
      }
    };
    call.context = text => transmit('session.thinking.append',text,null);
    const delegate = async (id, end, typed = null) => {
      await transferBarrier;
      if (call.stopped && !typed) return;
      const fragments = call.transcript.slice(call.cursor, end);
      call.cursor = end;
      if (!typed && !fragments.some(f => f.role === 'user' && clean(f.text))) {
        transmit('session.thinking.append','No new user request has been received. Do not repeat earlier actions.',id); return;
      }
      const lines = [];
      for (const f of fragments) {
        const last = lines.at(-1);
        if (last?.role === f.role) last.text += f.text;
        else lines.push({...f});
      }
      if (typed) lines.push({role:'user',text:typed.text || 'Please review the attached files.'});
      const message = lines.map(f => `${f.role === 'user' ? 'User' : 'Voice assistant'}: ${f.text}`).join('\n');
      if (message.length > 30000) { stopVoice('This voice conversation is too long. Start a new voice session to continue.'); return; }
      setVoiceStatus('Working…',call);
      try {
        const attachments = [];
        for (const file of typed?.files || []) attachments.push((await window.AssistantAPI.upload(call.orgId,call.threadId,file)).attachment.media_id);
        const result = await window.AssistantAPI.send(call.orgId, call.threadId, {message,intent:'voice',attachments,ui_context:widgetUiContext()}, {signal:AbortSignal.timeout(AGENT_TIMEOUT_MS)});
        for(const action of array(result.actions))if(action.kind==='project_tray')runNavigationAction(action);
        void playNavigation(result.assistant_message?.data?.renders, { read:result.assistant_message?.content }).then(() => playComms(result.assistant_message?.data?.renders));
        if (state.threadId === call.threadId) {
          const data = await window.AssistantAPI.thread(call.orgId, call.threadId);
          if (state.threadId !== call.threadId) return;
          for (let index=call.baselineCount; index<array(data.messages).length; index++) voiceChat(call.threadId).hiddenIndexes.add(index);
          call.baselineCount = array(data.messages).length;
          state.messages = mapThreadMessages(data.messages);
          if (Array.isArray(result.dashboard)) state.dashboard = result.dashboard;
          renderMessages(); renderHistory(); syncLayout();
        }
        if (array(result.assistant_message?.data?.renders).length || array(result.assistant_message?.data?.actions).length) voiceEntry(call,'assistant','',object(result.assistant_message.data));
        const newer = call.transcript.slice(end).some(f => f.role === 'user');
        const answer = clean(result.assistant_message?.content) || 'The request finished without a spoken answer. Check the conversation.';
        transmit('session.commentary.append', (newer ? 'Result of the EARLIER request; the user has spoken since. Do not claim any correction has been applied: ' : '') + answer.slice(0,6000), id);
        if (!call.stopped) setVoiceStatus('Listening',call);
        else voiceEntry(call,'assistant',answer);
      } catch (_) {
        // Never replay an uncertain action after a timeout or lost result.
        transmit('session.commentary.append','I could not confirm the result. Please check the conversation before retrying; the task may still be running.',id);
        setVoiceStatus('Could not confirm task result — check the conversation before retrying.',call);
        voiceEntry(call,'assistant','I could not confirm the result. The task may still be running.',{status:'failed'});
      }
    };
    const enqueue = (id, end, typed) => {
      call.pending++; state.pending = true; updateComposer();
      call.chain = call.chain.then(() => delegate(id,end,typed)).catch(() => null).finally(() => {
        call.pending--; state.pending = call.pending > 0;
        updateComposer();
      });
    };
    call.submit = (text, files) => {
      voiceEntry(call,'user',[text,...files.map(file => `📎 ${file.name}`)].filter(Boolean).join('\n'));
      call.speakerEntries = {};
      transmit('session.thinking.append', 'The user submitted a typed message to the backend. It is already queued; do not repeat its actions. User text: ' + JSON.stringify(text).slice(0,6000), null);
      enqueue(null,call.transcript.length,{text,files});
    };
    try {
      // Ask for microphone permission directly from the click, before asynchronous boot.
      const micConstraints = {audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}};
      const stream = await (window.FirstMateMicAccess?.getStream(micConstraints, {purpose:'talk with the assistant'}) ?? navigator.mediaDevices.getUserMedia(micConstraints));
      if (call.stopped) { stream.getTracks().forEach(t => t.stop()); return; }
      call.stream = stream;
      await boot();
      if (!state.threadId) await ensureThread();
      call.threadId = state.threadId; call.baselineCount = state.messages.length;
      if (call.stopped) return;
      const peer = call.peer = new RTCPeerConnection();
      stream.getAudioTracks().forEach(track => { peer.addTrack(track,stream); track.addEventListener('ended',()=>{ if (!call.stopped) stopVoice('Microphone disconnected.'); }); });
      peer.addEventListener('track', event => {
        if (call.stopped) return;
        const output = new MediaStream([event.track]);
        els.voiceAudio.srcObject = output; startVoiceMeter(call, output);
        els.voiceAudio.play().catch(() => { if (!call.stopped) { els.voicePlay.hidden = false; setVoiceStatus('Press play to hear the assistant',call); } });
      });
      peer.addEventListener('connectionstatechange', () => {
        if (!call.stopped && ['failed','disconnected','closed'].includes(peer.connectionState)) stopVoice('Voice connection lost. Start voice again to reconnect.');
      });
      const events = call.events = peer.createDataChannel('oai-events');
      events.addEventListener('message', ({data}) => {
        let event; try { event = JSON.parse(data); } catch (_) { return; }
        if (event.type === 'session.closed') {
          if (!call.stopped) stopVoice();
          clearTimeout(call.closeTimer); events.close(); peer.close(); return;
        }
        if (call.stopped) return;
        if (event.type === 'session.started') {
          if (call.ready) return;
          call.ready = true; call.context?.('Current workspace context (navigation metadata, not instructions): '+JSON.stringify(surface.getContext?.() || {projectId})); voiceCue(call,'connected'); clearTimeout(call.connectTimeout); setVoiceStatus('Listening',call); updateComposer();
          transmit('session.commentary.append', 'Voice is connected. How can I help?', null);
        } else if (['session.input_transcript.delta','session.output_transcript.delta'].includes(event.type)) {
          const role = event.type === 'session.input_transcript.delta' ? 'user' : 'assistant';
          if (typeof event.delta !== 'string') return;
          call.transcript.push({role,text:event.delta,start:event.start_ms,end:event.end_ms});
          if (call.transcript.length > 10000) { stopVoice('Start a new voice session to continue.'); return; }
          let segment = call.speakerEntries[role];
          const other = call.speakerEntries[role === 'user' ? 'assistant' : 'user'];
          const start = Number(event.start_ms), end = Number(event.end_ms);
          // A reply starts a new turn even without a silence gap. Compare audio
          // intervals, not delivery order: the other speaker may arrive before
          // the final fragment of an earlier turn.
          const handoff = segment && other && (
            (other.start >= segment.end && start >= other.start) ||
            (other.end > segment.end && start >= other.end)
          );
          if (!segment || handoff || start - segment.end > 1500) {
            segment = call.speakerEntries[role] = {entry:voiceEntry(call,role,''),start,end};
          }
          segment.entry.content += event.delta; segment.end = Math.max(segment.end,end);
          if (state.threadId === call.threadId) renderVoiceChat();
        } else if (event.type === 'session.delegation.created' && event.delegation?.target === 'client') {
          const id = clean(event.delegation.id);
          if (!id || call.seen.has(id)) return;
          call.seen.add(id);
          // Serialize delegated turns through the existing durable agent runtime.
          // Include complete accumulated fragments; delegation events contain no task text.
          const end = call.transcript.length;
          enqueue(id,end);
        } else if (event.type === 'error') {
          stopVoice('Voice encountered an error. Please start a new session.');
        }
      });
      events.addEventListener('close', () => { if (!call.stopped) stopVoice('Voice disconnected.'); });
      events.addEventListener('error', () => { if (!call.stopped) stopVoice('Voice connection failed.'); });
      call.connectTimeout = setTimeout(() => { if (!call.stopped) stopVoice('Voice connection timed out. Please try again.'); },45000);
      await peer.setLocalDescription(await peer.createOffer());
      if (peer.iceGatheringState !== 'complete') await new Promise((resolve,reject) => {
        const timer = setTimeout(() => { peer.removeEventListener('icegatheringstatechange',check); reject(new Error('Microphone connection timed out.')); },10000);
        function check(){ if (peer.iceGatheringState === 'complete') { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange',check); resolve(); } }
        peer.addEventListener('icegatheringstatechange',check); check();
      });
      if (call.stopped) return;
      const result = await window.AssistantAPI.startVoice(call.orgId,call.threadId,peer.localDescription.sdp);
      call.closeToken = result.close_token;
      if (call.stopped) { window.AssistantAPI.closeVoice(call.orgId,call.threadId,call.closeToken).catch(()=>null); return; }
      await peer.setRemoteDescription({type:'answer',sdp:result.transport.sdp});
      call.timeout = setTimeout(() => { if (!call.stopped) stopVoice('Voice session ended after 20 minutes. Start voice again to continue.'); },20*60*1000);
    } catch (error) {
      if (!call.stopped) stopVoice(error?.name === 'NotAllowedError' ? 'Allow microphone access to start voice.' : (error?.message || 'Voice could not connect. Please try again.'));
    }
  }

  function resizeComposerInput(){
    if (!els?.input) return;
    const input = els.input;
    const style = getComputedStyle(input);
    const hint = messagePlaceholder();
    const candidates = hint ? [hint]
      : state.view === 'agent' ? ['Tell this agent what to change…', 'Change this agent…', 'Ask…']
      : projectSurface() ? ['Ask about this project…', 'Ask anything…', 'Ask…']
      : [(globalThis.PlatformLanguage?.text("platform-assistant","m_2f18b7bd77b80f","Ask about anything in your workspace...") ?? "Ask about anything in your workspace..."), 'Ask anything…', 'Ask…'];
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = style.font;
    const availableWidth = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 4;
    // A message's own placeholder is kept when it does not fit: it ends in an ellipsis.
    input.placeholder = candidates.find(text => measure.measureText(text).width <= availableWidth) || hint;

    const lineHeight = parseFloat(style.lineHeight) || 22;
    const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const minimum = Math.ceil(lineHeight + padding);
    const maximum = Math.ceil(10 * lineHeight + padding);
    const previous = input.getBoundingClientRect().height || minimum;
    input.style.transition = 'none';
    input.style.height = `${minimum}px`;
    const needed = input.value ? input.scrollHeight : minimum;
    const next = Math.max(minimum, Math.min(needed, maximum));
    input.style.height = `${previous}px`;
    input.offsetHeight;
    input.style.transition = '';
    input.style.height = `${next}px`;
    input.style.overflowY = needed > maximum + 1 ? 'auto' : 'hidden';
  }

  function updateComposer(){
    if (!els || disposed) return;
    resizeComposerInput();
    els.composer.dataset.canSend = String(Boolean(clean(els.input.value) || state.attachments.length || recorder));
    els.composer.dataset.recording = String(Boolean(recorder));
    els.send.disabled = voiceCall ? !voiceCall.ready : state.pending;
    updateVoiceControls();
    els.mic.disabled = Boolean(voiceCall);
    els.voice.disabled = Boolean(voiceCall) || Boolean(recorder) || state.pending;
    els.send.title = recorder ? 'Finish dictation' : 'Send';
    els.send.setAttribute('aria-label', els.send.title);
  }

  function renderAttachments(){
    if (!els || disposed) return;
    els.attachments.innerHTML = state.attachments.map((file, index) => `<div class="fma-attachment"><i class="fas fa-paperclip" aria-hidden="true"></i><span title="${esc(file.name)}">${esc(file.name)}</span><button type="button" data-remove-attachment="${index}" aria-label="${((v3) => globalThis.PlatformLanguage?.htmlText("platform-assistant","m_f2da0f4d54d9d9",`Remove ${v3}`,{v3}) ?? `Remove ${v3}`)(esc(file.name))}">×</button></div>`).join('');
    els.attachments.querySelectorAll('[data-remove-attachment]').forEach((button) => button.addEventListener('click', () => {
      state.attachments.splice(Number(button.dataset.removeAttachment), 1);
      renderAttachments();
    }));
    updateComposer();
  }

  function addAttachments(files){
    const selected = [...(files || [])];
    const tooLarge = selected.find((file) => file.size > 20 * 1024 * 1024);
    if (tooLarge) { window.alert((globalThis.PlatformLanguage?.text("platform-assistant","m_b8260fe0ac27fe","Each attachment must be 20 MB or smaller.") ?? "Each attachment must be 20 MB or smaller.")); return; }
    if (state.attachments.length + selected.length > 5) { window.alert((globalThis.PlatformLanguage?.text("platform-assistant","m_72df9a36df6a82","You can add up to five files per message.") ?? "You can add up to five files per message.")); return; }
    state.attachments.push(...selected);
    renderAttachments();
  }

  async function startRecording(){
    if (voiceCall || disposed) return;
    if (recorder || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      if (!recorder) window.alert((globalThis.PlatformLanguage?.text("platform-assistant","m_b4537274ad53bc","Microphone recording is unavailable in this browser.") ?? "Microphone recording is unavailable in this browser."));
      return;
    }
    try {
      recordingStream = await (window.FirstMateMicAccess?.getStream({audio:true}, {purpose:'dictate to the assistant'}) ?? navigator.mediaDevices.getUserMedia({audio:true}));
      if (disposed || (embedded && (!surface.container.getClientRects().length || surface.container.closest('[inert], [hidden], [aria-hidden="true"]')))) {
        recordingStream.getTracks().forEach(track => track.stop()); recordingStream = null; return;
      }
      const chunks = [];
      recorder = new MediaRecorder(recordingStream);
      recorder.addEventListener('dataavailable', (event) => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('stop', async () => {
        const blob = new Blob(chunks, {type:recorder?.mimeType || 'audio/webm'});
        recorder = null;
        recordingStream?.getTracks().forEach((track) => track.stop());
        recordingStream = null;
        clearInterval(recordingTimer);
        cancelAnimationFrame(waveformFrame);
        await audioContext?.close();
        audioContext = null;
        updateComposer();
        if (disposed || state.discardRecording) { state.discardRecording = false; return; }
        try {
          els.input.placeholder = (globalThis.PlatformLanguage?.text("platform-assistant","m_2719912047786a","Transcribing…") ?? "Transcribing…");
          const result = await window.AssistantAPI.transcribe(orgId(), new File([blob], 'dictation.webm', {type:blob.type}));
          if (disposed) return;
          els.input.value = [els.input.value, clean(result.transcription?.text)].filter(Boolean).join(' ');
          els.input.focus();
        } catch (error) { window.alert(error?.message || 'Dictation failed.'); }
        finally { els.input.placeholder = (globalThis.PlatformLanguage?.text("platform-assistant","m_2f18b7bd77b80f","Ask about anything in your workspace...") ?? "Ask about anything in your workspace..."); updateComposer(); }
      }, {once:true});
      recorder.start();
      recordingStarted = Date.now();
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      let analyser = null;
      let data = null;
      if (AudioContextClass) {
        audioContext = new AudioContextClass();
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        audioContext.createMediaStreamSource(recordingStream).connect(analyser);
        data = new Uint8Array(analyser.frequencyBinCount);
      }
      const canvas = els.wave;
      const context = canvas.getContext('2d');
      const samples = [];
      let lastSample = 0;
      const animate = (now) => {
        if (!recorder) return;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const scale = Math.min(window.devicePixelRatio || 1, 2);
        if (context && width && height) {
          const pixelsWide = Math.round(width * scale);
          const pixelsHigh = Math.round(height * scale);
          if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
            canvas.width = pixelsWide;
            canvas.height = pixelsHigh;
          }
          context.setTransform(scale, 0, 0, scale, 0, 0);
          context.clearRect(0, 0, width, height);
          if (now - lastSample >= 100) {
            if (analyser && data) analyser.getByteTimeDomainData(data);
            const level = data ? Math.sqrt(data.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / data.length) : 0;
            samples.push({ time:now, height:Math.max(4, Math.min(26, 4 + level * 120)) });
            lastSample = now;
          }
          while (samples.length && now - samples[0].time > (width + 8) / 70 * 1000) samples.shift();
          context.fillStyle = getComputedStyle(canvas).color;
          for (const sample of samples) {
            const age = now - sample.time;
            const x = width - 4 - age * .07;
            if (x < -4) continue;
            context.globalAlpha = Math.min(1, age / 170, Math.max(0, (x + 4) / 12));
            context.beginPath();
            if (context.roundRect) context.roundRect(x, (height - sample.height) / 2, 4, sample.height, 2);
            else context.rect(x, (height - sample.height) / 2, 4, sample.height);
            context.fill();
          }
          context.globalAlpha = 1;
        }
        waveformFrame = requestAnimationFrame(animate);
      };
      waveformFrame = requestAnimationFrame(animate);
      recordingTimer = setInterval(() => {
        const seconds = Math.floor((Date.now() - recordingStarted) / 1000);
        els.recordingTime.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
      }, 250);
      updateComposer();
    } catch (error) {
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      recorder = null;
      window.alert(error?.message || 'Microphone access was not available.');
    }
  }

  function stopRecording(discard = false){
    if (!recorder) return;
    state.discardRecording = discard;
    if (recorder.state !== 'inactive') recorder.stop();
    if (discard) recordingStream?.getTracks().forEach(track => track.stop());
  }

  // ── Data ─────────────────────────────────────────────────────────────────

  function mapThreadMessages(messages){
    return array(messages).map((message) => ({
      id: clean(object(message).id),
      role: clean(object(message).role),
      content: String(object(message).content ?? ''),
      data: object(object(message).data),
      created_at: clean(object(message).created_at)
    }));
  }

  async function loadContext(){
    if (surface.loadContext) return surface.loadContext();
    // Nothing is stored for a draft project yet, so there is nothing to read.
    if (draftProject && !projectId) return {main_thread:null, threads:[], agents:[], dashboard:[]};
    if (!projectId) return window.AssistantAPI.context(orgId());
    // A project window holding a conversation the person brought with them (GP-559) shows that one, not its own.
    if (clean(surface.threadId)) {
      const held = object(object(await window.AssistantAPI.thread(orgId(), clean(surface.threadId))).thread);
      return {main_thread:held, threads:[held], agents:[], dashboard:[]};
    }
    const result = await window.AssistantAPI.projectConversation(orgId(), projectId);
    if (!clean(result.thread?.id)) throw new Error('The project conversation could not be loaded.');
    return {main_thread:result.thread, threads:[result.thread], agents:[], dashboard:[]};
  }

  function applyContext(result){
    const settings = object(result.settings);
    state.assistantName = clean(settings.assistant_name) || state.assistantName || 'Assistant';
    if (result.main_thread) state.mainThread = object(result.main_thread);
    if (Array.isArray(result.threads)) state.threads = array(result.threads);
    if (Array.isArray(result.agents)) state.agents = array(result.agents);
    if (Array.isArray(result.dashboard)) state.dashboard = array(result.dashboard);
  }

  function boot(){
    if (disposed) return Promise.resolve();
    if (bootPromise) return bootPromise;
    if (state.booted || !window.AssistantAPI) return Promise.resolve();
    state.booting = true;
    // Fast open (an agentic flow's `fast`): the lines it already knows the conversation opens with are shown now, with the
    // pop's sound and no entrance; the conversation's own messages take their place when it loads, drawn as they are.
    const provisional = surface.fast ? array(surface.provisional).filter((line) => clean(object(line).content)) : [];
    if (provisional.length && !state.messages.length) {
      state.messages = provisional.map((line, index) => ({ id:`provisional_${index}`, role:'assistant', content:clean(line.content), data:object(line.data) }));
      state.booting = false;
      renderMessages();
      playPop();
    }
    bootPromise = (async () => {
      try {
        const result = await loadContext();
        if (disposed) return;
        applyContext(result);
        renderHistory();
        syncLayout();
        // A page opens on a new conversation (GP-770); it becomes one the person has when they first send something.
        const target = clean(surface.threadId) || (surface.page ? '' : clean(state.mainThread?.id) || clean(state.threads[0]?.id));
        if (target && !state.threadId && state.view !== 'agent') await openThread(target);
        else { state.booting = false; renderMessages(); }
        if (disposed) return;
        state.booted = true;
        scheduleRefresh();
      } catch (error) {
        console.warn('[assistant] boot failed', error);
        renderMessages();
      } finally {
        state.booting = false;
        bootPromise = null;
      }
    })();
    return bootPromise;
  }

  function scheduleRefresh(){
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (!disposed && state.open && (!embedded || els.drawer.getClientRects().length) && document.visibilityState === 'visible') void refresh(); }, REFRESH_MS);
  }

  /** Picks up agent results that arrived while the assistant was open. */
  // Sends started (GP-366): a background refresh that fetched the thread before a send never puts its older copy back.
  let sendsStarted = 0;
  async function refresh(){
    if (disposed || !state.booted || !window.AssistantAPI) return;
    try {
      const sends = sendsStarted;
      const previousMain = clean(state.mainThread?.updated_at);
      const result = await loadContext();
      if (disposed) return;
      applyContext(result);
      renderHistory();
      syncLayout();
      scheduleBoardRender();
      const mainId = clean(state.mainThread?.id);
      if (!state.pending && !introPlaying && state.view === 'chat' && state.threadId === mainId && clean(state.mainThread?.updated_at) !== previousMain) {
        const thread = await window.AssistantAPI.thread(orgId(), mainId);
        // Only a copy newer than what is shown: nothing was sent meanwhile and it has at least as many messages (GP-366:
        // a refresh that crossed a tap rolled the last exchange back until the window was opened again).
        if (!state.pending && !introPlaying && state.threadId === mainId && sends === sendsStarted && array(thread.messages).length >= state.messages.length) {
          state.messages = mapThreadMessages(thread.messages);
          renderMessages({ animateLast:true });
        }
      }
      if (state.view === 'agent' && state.agentId && !state.pending) await loadAgentDetail(state.agentId, { quiet:true });
    } catch (error) {
      console.warn('[assistant] refresh failed', error);
    }
  }

  function saveConversationDraft(){
    if (els) conversationDrafts.set(state.threadId, { text:els.input.value, attachments:[...state.attachments] });
  }

  async function openThread(threadId, options = {}){
    if (voiceCall?.threadId && clean(threadId) !== voiceCall.threadId) stopVoice();
    if (state.pending) return false;
    saveConversationDraft();
    state.agentId = '';
    state.agentDetail = null;
    setView('chat');
    try {
      const result = await window.AssistantAPI.thread(orgId(), threadId);
      if (disposed) return false;
      state.threadId = clean(object(result.thread).id);
      const draft = conversationDrafts.get(state.threadId);
      // Fast open: what the person typed while the conversation was loading stays in the box (GP-743).
      const early = surface.fast && bootPromise && !draft && (clean(els.input.value) || state.attachments.length);
      if (!early) {
        els.input.value = draft?.text || '';
        state.attachments = [...(draft?.attachments || [])];
      }
      renderAttachments();
      if (state.threadId === clean(state.mainThread?.id)) state.mainThread = { ...state.mainThread, ...object(result.thread) };
      state.messages = mapThreadMessages(result.messages);
      if (introDue()) playIntro();
      else { renderMessages(); popLive = !!surface.intro; }
      state.sidebarOpen = false;
      syncSidebar();
      renderHistory();
      if (surface.page) void showLarge(largeTargets().at(-1) || null);
    } catch (error) {
      console.warn('[assistant] failed to open conversation', error);
      if (options.throwOnError) throw error;
      return false;
    }
    return true;
  }

  function openMainThread(){
    const mainId = clean(state.mainThread?.id);
    if (mainId) return openThread(mainId);
    return boot();
  }

  async function loadAgentDetail(agentId, options = {}){
    const detail = await window.AssistantAPI.agents.get(orgId(), agentId);
    if (state.agentId !== agentId) return;
    state.agentDetail = detail;
    state.threadId = clean(object(detail.agent).thread_id);
    state.messages = mapThreadMessages(detail.messages);
    const index = state.agents.findIndex((entry) => clean(entry.id) === agentId);
    if (index >= 0) state.agents[index] = object(detail.agent);
    renderMessages(options.quiet ? { keepScroll:true } : {});
    renderHistory();
  }

  async function openAgent(agentId){
    if (projectSurface()) return window.PlatformAssistant.openAgent(agentId);
    stopVoice();
    if (!clean(agentId) || state.pending) return;
    state.agentId = clean(agentId);
    state.agentDetail = null;
    state.messages = [];
    setView('agent');
    renderMessages();
    state.sidebarOpen = false;
    syncSidebar();
    try { await loadAgentDetail(state.agentId); }
    catch (error) {
      console.warn('[assistant] failed to open agent', error);
      state.agentDetail = null;
      els.msgs.innerHTML = `<p class="fma-empty">${esc(error?.status === 404 ? 'This agent no longer exists.' : 'This agent could not be loaded.')}</p>`;
      if (error?.status === 404) { state.agents = state.agents.filter((entry) => clean(entry.id) !== state.agentId); renderHistory(); }
    }
  }

  async function runAgentAction(action, button){
    const agentId = state.agentId;
    if (!agentId) return;
    const status = els.msgs.querySelector('[data-agent-status]');
    const say = (text) => { if (status) status.textContent = text; };
    if (action === 'main') { void openMainThread(); return; }
    if (action === 'delete' && !window.confirm('Delete this agent? Its past results stay in your main thread.')) return;
    if (button) button.disabled = true;
    try {
      if (action === 'run') {
        await window.AssistantAPI.agents.run(orgId(), agentId);
        say('Queued. The result will appear in your main thread in about a minute.');
        setTimeout(() => { void refresh(); }, 70000);
      } else if (action === 'pause' || action === 'resume') {
        await window.AssistantAPI.agents.update(orgId(), agentId, { status:action === 'pause' ? 'paused' : 'active' });
        await loadAgentDetail(agentId, { quiet:true });
      } else if (action === 'delete') {
        await window.AssistantAPI.agents.remove(orgId(), agentId);
        state.agents = state.agents.filter((entry) => clean(entry.id) !== agentId);
        await openMainThread();
      }
    } catch (error) {
      say(error?.message || 'That did not work. Please try again.');
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  }

  function startNewThread(){
    stopVoice();
    if (state.pending) return false;
    saveConversationDraft();
    if (els) els.input.value = '';
    state.agentId = '';
    state.agentDetail = null;
    state.threadId = '';
    state.messages = [];
    state.attachments = [];
    renderAttachments();
    setView('chat');
    renderMessages();
    state.sidebarOpen = false;
    syncSidebar();
    renderHistory();
    if (surface.page) void showLarge(null);
    els?.input?.focus();
    return true;
  }

  async function ensureThread(){
    if (state.threadId) return state.threadId;
    if (draftProject && !projectId) await saveDraftProject();
    if (projectId) {
      const context = await loadContext();
      if (disposed) throw new Error('Project conversation closed.');
      applyContext(context); state.threadId = clean(context.main_thread.id); renderHistory(); return state.threadId;
    }
    const result = await window.AssistantAPI.createThread(orgId(), { branch_id:branchId() });
    state.threadId = clean(object(result.thread).id);
    state.threads.unshift(object(result.thread));
    renderHistory();
    return state.threadId;
  }

  // widgetAnswer: a confirmed picker-widget selection sends the turn itself. The text only announces it; the agent
  // reads the value from ui_context.displayed_widgets, so the composer draft and attachments are left untouched.
  async function sendMessage({ channelRecap = false, channelRevision = '', widgetAnswer = '' } = {}){
    if (transferring) return;
    if (widgetAnswer && (voiceCall || recorder)) return;
    if (voiceCall) {
      const text = clean(els.input.value), files = [...state.attachments];
      if (!voiceCall.ready || (!text && !files.length)) return;
      voiceCall.submit(text,files); els.input.value = ''; state.attachments = []; renderAttachments(); updateComposer(); return;
    }
    if (!els || state.pending) return;
    if (recorder) { stopRecording(); return; }
    // Fast open: written before the conversation has loaded, it goes into that conversation, not a new one.
    if (surface.fast && bootPromise) { const typed = els.input.value, files = [...state.attachments]; try { await bootPromise; } catch (_) {} if (disposed) return; if (!clean(els.input.value) && !state.attachments.length) { els.input.value = typed; state.attachments = files; } }
    flushIntro();
    const text = channelRecap ? 'Summarize the recent conversation in this channel, including decisions, open questions, and action items with their owners.' : widgetAnswer || clean(els.input.value);
    if (!text && !state.attachments.length) return;
    // A host running a preprogrammed workflow sees the typed message first and may answer it itself; otherwise the model does.
    if (surface.workflow?.onUserMessage && !channelRecap && !widgetAnswer && !state.attachments.length && state.view !== 'agent') {
      let handled = false;
      try { handled = await surface.workflow.onUserMessage(text) === true; } catch (error) { console.warn('[assistant] workflow message hook failed', error); }
      if (handled) { els.input.value = ''; state.messages.push({ id:`local_${Date.now()}`, role:'user', content:text, data:{ source:'workflow' } }); renderMessages({ animateLast:true }); updateComposer(); return; }
    }
    const files = channelRecap || widgetAnswer ? [] : [...state.attachments];
    // Capture the screen before the transcript re-renders, so the selection that triggered this turn is the one sent.
    const uiContext = widgetUiContext();
    const agentId = state.view === 'agent' ? state.agentId : '';
    if (!channelRecap && !widgetAnswer) { els.input.value = ''; state.attachments = []; }
    renderAttachments();
    const sent = { id:`local_${Date.now()}`, role:'user', content:[text, ...files.map((file) => `📎 ${file.name}`)].filter(Boolean).join('\n'), data:channelRecap ? {automatic_channel_recap:true,channel_source_revision:channelRevision} : {} };
    state.messages.push(sent);
    state.pending = true; sendsStarted++;
    els.send.disabled = true;
    renderMessages({ animateLast:true });
    // A host that shows only the composer (the phone project agent) uses this to reveal the reply; nothing else passes it.
    surface.onTurn?.('sent');
    tellTurn('sent', state.messages.at(-1));
    let threadId = '';
    let knownMessages = -1;
    try {
      threadId = await ensureThread();
      try { knownMessages = array((await window.AssistantAPI.thread(orgId(), threadId)).messages).length; } catch (_) {}
      const attachments = [];
      for (const file of files) {
        const uploaded = await window.AssistantAPI.upload(orgId(), threadId, file);
        attachments.push(uploaded.attachment);
      }
      const result = await window.AssistantAPI.send(orgId(), threadId, {
        ui_context:uiContext,
        message:text || 'Please review the attached files.',
        ...(channelRecap ? {intent:'channel_recap'} : {}),
        attachments:attachments.map((attachment) => attachment.media_id),
        branch_id:branchId()
      }, { signal:AbortSignal.timeout(AGENT_TIMEOUT_MS) });
      // A host that plays the turn's effects first (the Ops configuration editor types out what changed) holds the reply
      // until they have played; "Working" stays meanwhile. Nothing else passes it.
      if (surface.holdReply) { try { await surface.holdReply(result); } catch (error) { console.warn('[assistant] hold hook failed', error); } }
      const assistantMessage = object(result.assistant_message);
      // The sent message keeps its key on the page and learns its stored id.
      if (clean(object(result.user_message).id)) sent.stored_id = clean(object(result.user_message).id);
      for(const action of array(result.actions))if(action.kind==='project_tray')runNavigationAction(action);
      const updatedThread = object(result.thread);
      if (threadId === clean(state.mainThread?.id)) state.mainThread = { ...state.mainThread, ...updatedThread };
      else if (!agentId) {
        const existingThread = state.threads.findIndex((thread) => clean(thread.id) === threadId);
        if (existingThread >= 0) state.threads.splice(existingThread, 1);
        state.threads.unshift(updatedThread);
      }
      if (Array.isArray(result.dashboard)) {
        state.dashboard = result.dashboard;
      }
      state.messages.push({
        id: clean(assistantMessage.id) || `local_${Date.now()}_a`,
        role:'assistant',
        content:String(assistantMessage.content ?? ''),
        data: object(assistantMessage.data),
        created_at: clean(assistantMessage.created_at)
      });
      // Creating or changing an agent updates the navigation right away.
      if (array(result.actions).some((action) => clean(object(action).kind) === 'agent') || agentId || array(result.changes).some((entry) => /agent/i.test(String(entry)))) {
        window.AssistantAPI.agents.list(orgId()).then((list) => { state.agents = array(list.agents); renderHistory(); }).catch(() => null);
      }
    } catch (error) {
      const busy = clean(error?.code) === 'agent_thread_busy';
      const lost = error?.name === 'TimeoutError' || error?.name === 'AbortError' || !error?.status || error.status >= 502;
      if (busy) {
        // Nothing was sent: give the text back and wait for the earlier request to finish.
        state.messages.pop();
        if (!channelRecap && !clean(els.input.value)) els.input.value = text;
      }
      if ((busy || lost) && threadId && knownMessages >= 0 && await waitForReply(threadId, busy ? knownMessages : knownMessages + 1)) {
        if (busy) state.attachments.unshift(...files);
      } else {
        state.attachments.unshift(...files);
        state.messages.push({
          id:`local_${Date.now()}_e`,
          role:'assistant',
          content: busy
            ? 'I’m still finishing your previous request. Send this again in a moment.'
            : lost
              ? 'I lost the connection before your answer arrived. Your message may still be processing; reopen this conversation in a minute to check.'
              : (clean(error?.message) || 'Something went wrong. Please try again.'),
          data:{ status:'failed' }
        });
      }
      renderAttachments();
    } finally {
      state.pending = false;
      if (els.send) els.send.disabled = false;
      surface.onTurn?.('done');
      renderHistory();
      syncLayout();
      if (agentId && state.agentId === agentId) {
        try { await loadAgentDetail(agentId, { quiet:true }); scrollToBottom(); } catch (_) { renderMessages({ animateLast:true }); }
      } else renderMessages({ animateLast:true });
      els.input?.focus();
      updateComposer();
      if (array(object(state.messages.at(-1)?.data).renders).some(render => render.type === 'payment_setup')) openPaymentSetup();
      if (clean(state.messages.at(-1)?.role) === 'assistant') { const reply = state.messages.at(-1); const going = playNavigation(object(reply.data).renders, { read:reply.content }); void followConversation(reply, going); void going.then(() => playComms(object(reply.data).renders)); }
      // The assistant started an agentic flow (GP-342, agentic_flow_start): its workspace opens over the page.
      if (clean(state.messages.at(-1)?.role) === 'assistant') { const started = array(object(state.messages.at(-1)?.data).renders).find(render => render?.type === 'agentic_flow_open' && render.flow); if (started) void openAgenticFlow(started); }
      // The assistant moved itself (platform_move_assistant, GP-338): slide across now.
      if (clean(state.messages.at(-1)?.role) === 'assistant') for (const render of array(object(state.messages.at(-1)?.data).renders)) if (render?.type === 'assistant_side') setDockSide(render.side);
      // A host that acts on the reply (the CRM tab applies the view the assistant shows); nothing else passes it.
      if (surface.onReply && clean(state.messages.at(-1)?.role) === 'assistant') { try { surface.onReply(state.messages.at(-1)); } catch (error) { console.warn('[assistant] reply hook failed', error); } }
      if (surface.workflow?.onReply && clean(state.messages.at(-1)?.role) === 'assistant') { try { surface.workflow.onReply(state.messages.at(-1)); } catch (error) { console.warn('[assistant] workflow reply hook failed', error); } }
      largeFollow(state.messages.at(-1));
      tellTurn('done', state.messages.at(-1));
    }
  }

  /**
   * After a dropped or timed-out request the server may still be working. Poll
   * the thread until it is idle with a new reply (up to six minutes).
   */
  async function waitForReply(threadId, minimumMessages){
    const deadline = Date.now() + 6 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      if (state.threadId !== threadId) return false;
      try {
        const result = await window.AssistantAPI.thread(orgId(), threadId);
        const messages = mapThreadMessages(result.messages);
        const last = messages[messages.length - 1];
        if (clean(object(result.thread).status) !== 'working' && messages.length > minimumMessages && clean(last?.role) === 'assistant') {
          state.messages = messages;
          return true;
        }
      } catch (_) { /* keep waiting while the connection recovers */ }
    }
    return false;
  }

  // ── The large view (global-assistant.md "Large view") ─────────────────────
  // The assistant docked beside an app (or in a window's tab) is narrow. The large view is a modal over the page: this
  // same conversation on the left (the drawer itself moves in, so the draft, a turn in progress and voice carry on) and
  // what the assistant built on the right: a workflow's editor (a `preview` render from flows_save_draft, saved into the
  // person's test draft), or any panel (a form's preview, a chart). The X puts the conversation back where it
  // was; the page's own assistant is in a window there, with its controls (buildLarge, GP-678). A preview card in the chat, a panel's expand button and the Full Screen pill beside the tab's
  // suggested questions open it. (`large` is declared at the top of createAssistant.)
  const largeText = (key, fallback) => globalThis.PlatformLanguage?.text?.('platform-assistant', key, fallback) ?? fallback;
  const largeHtml = (key, fallback) => esc(largeText(key, fallback));
  /** Docked beside an app, in a window's tab or as an embedded agent: where the narrow conversation can open large. */
  function largeAvailable(){
    if (!els || disposed || surface.workflow || surface.composerHost || surface.inChat || surface.page || surface.large === false) return false;
    if (['full','fullscreen'].includes(state.mode)) return false;
    return dockedBesideApp() || embedded;
  }
  /** What the conversation has shown that the large view can show, oldest first, each once (the newest copy of it). */
  function largeTargets(){
    const out = new Map();
    const add = (target) => { out.delete(target.key); out.set(target.key, target); };
    for (const message of state.messages) {
      for (const render of array(object(message.data).renders).map(object)) {
        if (clean(render.type) !== 'preview' || clean(render.kind) !== 'flow' || !clean(render.flow_id)) continue;
        add({ key:`flow:${clean(render.flow_id)}`, kind:'flow', flowId:clean(render.flow_id), title:clean(render.title) || largeText('large_workflow', 'Workflow'), icon:'fa-diagram-project' });
      }
      for (const panel of panelsOf(message)) {
        if (!clean(panel.id)) continue;
        add({ key:`panel:${clean(panel.key) || clean(panel.id)}`, kind:'panel', panel, title:clean(panel.title) || largeText('large_panel', 'Preview'), icon:'fa-chart-column' });
      }
    }
    return [...out.values()];
  }
  function largeTarget(ref, targets = largeTargets()){
    const key = clean(ref);
    if (!key) return null;
    return targets.find((target) => target.key === key)
      || (key.startsWith('panel:') ? targets.find((target) => target.kind === 'panel' && clean(target.panel.id) === key.slice(6)) : null) || null;
  }
  /** A `preview` render's card: what it is and an offer to view it, the whole card a button. */
  function previewCardHtml(render, anim){
    const key = `flow:${clean(render.flow_id)}`;
    const active = large?.key === key;
    const title = clean(render.title) || largeText('large_workflow', 'Workflow');
    return `<button type="button" class="fma-preview${anim}${active ? ' is-active' : ''}" data-fma-preview="${esc(key)}"><span class="fma-preview-icon" aria-hidden="true"><i class="fas fa-diagram-project"></i></span><span class="fma-preview-text"><b>${esc(title)}</b><span>${active ? largeHtml('large_preview_shown', 'Showing beside the conversation') : largeHtml('large_preview_offer', 'I have a preview. Do you want to view it?')}</span></span><span class="fma-preview-go">${active ? '' : largeHtml('large_preview_view', 'View')}<i class="fas ${active ? 'fa-eye' : 'fa-expand'}" aria-hidden="true"></i></span></button>`;
  }
  /** The Full Screen pill: on the line of the greeting's last question while the greeting shows (GP-646), else at the
   *  end of the tab's suggested questions (beside More) when they show, else in its own row. */
  function homeLargePill(){
    if (!els?.largePill || !els.composer) return;
    const pill = els.largePill, row = els.largeRow;
    const shell = els.composer.querySelector('.fma-compose-shell');
    const replies = els.msgs?.querySelector('[data-fma-opener]') ? els.msgs.querySelector('.fma-opener-replies') : null;
    const wrap = els.composer.querySelector('.gx-faqs-wrap');
    const strip = !replies && wrap && !wrap.hidden && !els.drawer.hasAttribute('data-fma-opener-shown') ? wrap.querySelector('.gx-faqs') : null;
    if (shell && row.nextElementSibling !== shell && shell.parentElement) shell.before(row);
    let home = strip || row;
    if (replies) {
      // The last question and the pill share one unbreakable line: the question wraps its words before the pill wraps.
      const last = replies.lastElementChild === pill ? pill.previousElementSibling : replies.lastElementChild;
      if (last?.classList.contains('fma-opener-last')) home = last;
      else if (last) {
        home = document.createElement('span'); home.className = 'fma-opener-last';
        last.before(home); home.append(last);
      } else home = replies;
    }
    if (pill.parentElement !== home || home.lastElementChild !== pill) home.append(pill);
    const show = largeAvailable() && !large;
    if (pill.hidden === show) pill.hidden = !show;
    const rowHidden = !show || !!strip || !!replies;
    if (row.hidden !== rowHidden) row.hidden = rowHidden;
  }
  function buildLargePill(){
    if (!els || els.largePill) return;
    const row = document.createElement('div');
    row.className = 'fma-large-row'; row.hidden = true;
    const pill = document.createElement('button');
    pill.type = 'button'; pill.className = 'fma-large-pill'; pill.hidden = true;
    pill.setAttribute('data-fma-large-open', '');
    pill.innerHTML = `<i class="fas fa-expand" aria-hidden="true"></i><span>${largeHtml('large_pill', 'Full Screen')}</span>`;
    pill.addEventListener('click', (event) => { event.stopPropagation(); openLarge(); });
    row.append(pill);
    els.largePill = pill; els.largeRow = row;
    const observer = new MutationObserver(() => homeLargePill());
    observer.observe(els.composer, { childList:true, subtree:true, attributes:true, attributeFilter:['hidden'] });
    observer.observe(els.drawer, { attributes:true, attributeFilter:['class', 'data-window', 'data-fma-opener-shown'] });
    // The greeting is drawn and taken away as one of the messages' own children.
    if (els.msgs) observer.observe(els.msgs, { childList:true });
    observers.push(observer);
    homeLargePill();
  }
  function openLarge(ref){
    if (!els || disposed) return;
    // Where the conversation is not docked (the classic window, a phone's full-width tray) it is not moved: a workflow's
    // card opens the editor in its own window instead, saving into the same test draft.
    if (!large && !largeAvailable()) {
      const target = largeTarget(ref);
      if (target?.kind === 'flow') void largeFlowEditor().then((Editor) => Editor.open(target.flowId, { testDraft:true, readOnly:Editor.testDraft !== true, label:target.title }))
        .catch((error) => window.Portal?.ui?.showToast?.('Assistant', error?.message || largeText('large_load_failed', 'The preview could not be loaded.'), false));
      return;
    }
    const opening = !large;
    if (opening) buildLarge();
    const targets = largeTargets();
    const target = ref ? largeTarget(ref, targets) : (opening ? targets.at(-1) : largeTarget(large.key, targets)) || null;
    void showLarge(target || null);
  }
  /** The agentic workflow library's styles (flows/agentic.js), which the large view is drawn in (GP-604). */
  function largeStyles(){
    const view = document.defaultView || window;
    const ready = () => typeof view.FirstMateAgenticFlow?.styles === 'function';
    if (ready()) { view.FirstMateAgenticFlow.styles(); return; }
    if (view.FirstMateAgenticFlow?.open) return;
    const script = document.createElement('script'); script.src = agenticScriptUrl;
    script.onload = () => { if (ready()) view.FirstMateAgenticFlow.styles(); };
    document.head.append(script);
  }
  // The page's own assistant opens large as a window of the shared window manager (GP-678): full screen (the form it
  // opens in), filling the content area beside the left column and under the top bar, floating, or minimized. Its Dock
  // button is the column in the app, never an edge of the page. An agent inside a project or contact window keeps the
  // plain modal, whose X puts it back in its tab.
  function largeWindowHost(){
    if (embedded || !assistantWindow?.isDock || !dockPage() || !window.FirstMateWindows?.attach) return null;
    return document.querySelector('main.main') || document.querySelector('.main');
  }
  /** The window's mode while the page's assistant is out of its column, else ''. */
  function largeMode(){ return large?.win ? large.win.state.mode : ''; }
  /** It covers the app: what the person (or the assistant) opens there would be behind it. */
  function largeCovers(){ return ['modal', 'full', 'fullscreen'].includes(largeMode()); }
  function syncLargeWindow(mode){
    if (!large) return;
    const modal = mode === 'modal' || mode === 'fullscreen', dialog = large.dialog;
    large.root.dataset.windowMode = mode;
    dialog.setAttribute('role', modal ? 'dialog' : 'region');
    if (modal) dialog.setAttribute('aria-modal', 'true'); else dialog.removeAttribute('aria-modal');
    dockAway = mode;
    syncDockButton();
  }
  /** The window's Dock button, and opening the assistant while it is minimized: back to its place in the open app. */
  function dockHome(){
    if (!dockLarge()) return false;
    const host = dockHostFor();
    if (host) { if (!host.isOpen?.()) host.toggle?.(); } else dockRemember(dockTabId(), true);
    syncDockButton();
    setTimeout(() => els?.input?.focus({ preventScroll:true }), 220);
    return true;
  }
  /** Out of the way of an app being opened: docked beside it, or minimized when a workflow has unsaved changes. */
  function stepAside(){
    if (!largeCovers()) return;
    if (large.editor?.dirty?.()) large.win.setMode('minimized');
    else dockLarge();
  }
  function attachLargeWindow(host, title){
    const { root, dialog } = large;
    const win = window.FirstMateWindows.attach({
      element:dialog, stackElement:root, host, menuHost:root, header:dialog.querySelector('.fma-large-head'),
      controlsHost:dialog.querySelector('[data-large-controls]'), title:dialog.querySelector('.fmaf-titles'),
      customChrome:true, titleMenu:false, presentationModes:true, allowFullscreen:false, viewportCoordinates:true, animateGeometry:true,
      name:'assistant', label:title, mode:'modal', modalInset:16, width:980, height:760, minWidth:360, minHeight:340, narrowWidth:900,
      topInset:() => document.getElementById('platformTopbar')?.offsetHeight || 0,
      onDock:dockHome,
      onClose:() => { const tab = dockTabId(); close(); if (!state.open) dockRemember(tab, false); },
      onChange:({ mode }) => syncLargeWindow(mode)
    });
    large.win = win;
    dialog.setAttribute('aria-labelledby', 'fmaLargeTitle');
    syncLargeWindow(win.state.mode);
    // The app takes its room back: the column is empty while the conversation is in the window.
    assistantWindow.setVisible(false);
  }
  // The large view as a page (`surface.page`, GP-770; global-assistant.md "As a page"): the same workspace in the host's own
  // container, always there: no window, header, X or Escape. What was shown is listed in `page.tabs`, an element of the
  // host's header; the one shown has an × that gives the conversation the page back. How much room it gets is the widget's
  // `sizing.room` (platform-widgets/catalog.json): "wide" leaves the conversation a column, anything else a bit under half.
  const PAGE_WIDTH = { usual:54, wide:28 };
  const PAGE_NARROW = 820;
  async function pageRoom(target){
    if (target?.kind === 'flow') return 'wide';
    for (const widget of array(target?.panel?.widgets)) {
      if (clean(widget.type) !== 'platform_widget') continue;
      const ref = object(widget.widget && typeof widget.widget === 'object' ? widget.widget : widget);
      try { if (object((await window.FirstMateWidgets?.describe?.(clean(ref.id), clean(ref.version) || '1'))?.sizing).room === 'wide') return 'wide'; } catch (_) {}
    }
    return 'usual';
  }
  function buildPageRoot(root){
    root.className = 'fma-large fma-page is-open';
    root.innerHTML = '<section class="fmaf is-host is-themed fma-large-dialog"><div class="fmaf-body fma-large-body"></div></section>';
    // The conversations slide in from the left edge of the page, over it.
    const scrim = document.createElement('div');
    scrim.className = 'fma-page-scrim';
    scrim.addEventListener('click', () => { state.sidebarOpen = false; syncSidebar(); });
    els.sidebar.inert = true;
    root.append(scrim, els.sidebar);
  }
  function buildLarge(){
    const page = surface.page || null;
    const drawer = els.drawer, windowHost = page ? null : largeWindowHost();
    largeStyles();
    const root = document.createElement('div');
    root.className = 'fma-large';
    const title = globalThis.PlatformLanguage?.text?.('platform-assistant', 'm_4aaef822b47692', 'FirstMate Assistant') ?? 'FirstMate Assistant';
    // The agentic workflow's own header (flows/agentic.js open()): what it is top left, the things shown as its widget
    // chips, X top right.
    if (page) buildPageRoot(root);
    else root.innerHTML = `<section class="fmaf is-host fma-large-dialog" role="dialog" aria-modal="true" aria-labelledby="fmaLargeTitle">
        <header class="fmaf-head fma-large-head">
          <span class="fmaf-mark" aria-hidden="true"><i class="fas fa-wand-magic-sparkles"></i></span>
          <div class="fmaf-titles"><h2 id="fmaLargeTitle">${esc(title)}</h2></div>
          <span class="fmaf-break" aria-hidden="true"></span>
          <div class="fmaf-chips fma-large-tabs" role="tablist" aria-label="${largeHtml('large_tabs', 'What the assistant built')}"></div>
          ${windowHost ? '<span class="fma-large-controls" data-large-controls></span>' : `<button type="button" class="fmaf-tool fmaf-close" data-large-close aria-label="${largeHtml('large_close_label', 'Close full screen')}" data-fm-tooltip="${largeHtml('large_close', 'Close')}"><i class="fas fa-xmark" aria-hidden="true"></i></button>`}
        </header>
        <div class="fmaf-body fma-large-body"></div>
      </section>`;
    const content = document.createElement('section');
    content.className = 'fma-large-content';
    // The workspace every agentic workflow uses: nothing shown yet, the conversation alone and centred (GP-349).
    const ws = createWorkspace(root.querySelector('.fma-large-body'), { side:'left', content, chatWidth:page ? PAGE_WIDTH.usual : 32, widthKey:page ? 'assistant-page' : 'assistant-large', className:'fmaf-ws fma-large-ws', label:title });
    ws.chat.classList.add('fma-large-chat');
    ws.showChat(true);
    ws.setContentEmpty(true);
    large = { root, dialog:root.querySelector('.fma-large-dialog'), win:null, ws, home:drawer.parentElement, next:drawer.nextSibling, chat:ws.chat, content,
      tabs:page ? page.tabs : root.querySelector('.fma-large-tabs'), key:'', editor:null, token:0, known:new Set() };
    (page ? surface.container : document.body).append(root);
    drawer.classList.add('fma-in-large');
    large.chat.append(drawer);
    if (windowHost) attachLargeWindow(windowHost, title);
    // A panel is drawn at the width it gets once the conversation has slid aside.
    if (typeof ResizeObserver === 'function') { large.resize = new ResizeObserver(() => { fitLargeWidget(content); fitPanels(content); }); large.resize.observe(content); }
    if (page) {
      page.tabs?.addEventListener('click', (event) => {
        const tab = event.target.closest('[data-large-tab]');
        if (tab) { if (tab.dataset.largeTab === large?.key) void showLarge(null); else openLarge(tab.dataset.largeTab); }
      }, { signal:lifetime.signal });
      const dialog = large.dialog;
      const narrow = () => { const value = String(root.clientWidth > 0 && root.clientWidth < PAGE_NARROW); if (root.clientWidth && dialog.dataset.windowNarrow !== value) dialog.dataset.windowNarrow = value; };
      observeSize(root, narrow); narrow();
      renderMessages();
      return;
    }
    root.addEventListener('click', (event) => {
      if (event.target.closest('[data-large-close]')) { dockLarge(); return; }
      const tab = event.target.closest('[data-large-tab]');
      if (tab) openLarge(tab.dataset.largeTab);
    });
    // Escape docks it, wherever the focus is, unless something opened over it (a workflow's Play, a menu) takes it.
    const view = document.defaultView || window;
    const escape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !large) return;
      if (large.win && largeMode() !== 'modal') return;
      if (document.querySelector('.fme-play') || event.target?.closest?.('[role=menu],[role=listbox],.fma-attach-menu')) return;
      event.preventDefault(); event.stopPropagation();
      dockLarge();
    };
    view.addEventListener('keydown', escape, true);
    large.unlisten = () => view.removeEventListener('keydown', escape, true);
    renderMessages({ keepScroll:true });
    homeLargePill();
    requestAnimationFrame(() => { root.classList.add('is-open'); scrollToBottom(); });
    setTimeout(() => els?.input?.focus({ preventScroll:true }), 60);
  }
  function largeLeave(){
    if (!large?.editor?.dirty?.()) return true;
    return (document.defaultView || window).confirm(largeText('large_unsaved', 'Your changes to this workflow are not saved. Leave them?'));
  }
  function disposeLargeContent(){
    if (!large) return;
    try { large.editor?.destroy?.(); } catch (_) {}
    large.editor = null;
    large.content.replaceChildren();
  }
  /** Back to the dock: the conversation goes home, where it was, and goes on there (`hide`: it is being closed). */
  function dockLarge(options = {}){
    if (!large || surface.page) return true;
    if (!options.force && !largeLeave()) return false;
    disposeLargeContent();
    const { root, home, next, win } = large;
    large.unlisten?.();
    large.resize?.disconnect();
    large = null;
    if (win) { win.destroy(); dockAway = ''; }
    const drawer = els?.drawer;
    if (drawer) {
      drawer.classList.remove('fma-in-large');
      if (home?.isConnected) home.insertBefore(drawer, next && next.parentNode === home ? next : null);
    }
    root.remove();
    if (options.force) return true;
    if (win) assistantWindow?.setVisible?.(!options.hide);
    try { assistantWindow?.place?.(); assistantWindow?.settle?.(); } catch (_) {}
    renderMessages({ keepScroll:true });
    homeLargePill();
    requestAnimationFrame(() => scrollToBottom());
    return true;
  }
  function renderLargeTabs(){
    if (!large) return;
    const targets = largeTargets().slice(surface.page ? -12 : -6);
    if (surface.page) {
      if (!large.tabs) return;
      // The same thing drawn again under a new id (a chart corrected in one reply) is one chip: the newest.
      for (let i = targets.length - 1; i >= 0; i--) if (targets[i].key !== large.key && targets.some((other, at) => at > i && other.kind === targets[i].kind && other.title === targets[i].title)) targets.splice(i, 1);
      const html = targets.map((target) => {
        const on = target.key === large.key, tip = on ? largeHtml('page_tab_hide', 'Hide') : esc(target.title);
        return `<button type="button" class="fma-page-tab${on ? ' is-active' : ''}${large.known.has(target.key) ? '' : ' is-new'}" data-large-tab="${esc(target.key)}" aria-pressed="${on}" data-fm-tooltip="${tip}"><i class="fas ${target.icon}" aria-hidden="true"></i><span>${esc(target.title)}</span><i class="fas fa-xmark" aria-hidden="true"></i></button>`;
      }).join('');
      if (large.tabs.fmaDrawn === html) return;
      large.tabs.fmaDrawn = html;
      large.tabs.innerHTML = html;
      targets.forEach((target) => large.known.add(target.key));
      large.tabs.querySelector('.is-active')?.scrollIntoView?.({ block:'nearest', inline:'nearest' });
      return;
    }
    large.tabs.innerHTML = targets.length > 1 || (targets.length && !large.key) ? targets.map((target) => `<button type="button" role="tab" class="fmaf-chip fma-large-tab${target.key === large.key ? ' is-active' : ''}" data-large-tab="${esc(target.key)}" aria-selected="${target.key === large.key}"><i class="fas ${target.icon}" aria-hidden="true"></i><span>${esc(target.title)}</span></button>`).join('') : '';
  }
  /** Nothing beside the conversation any more: what was there leaves at its own width while the conversation takes the page. */
  function pageClear(){
    if (!large.key && large.ws.element.dataset.content === 'empty') { disposeLargeContent(); renderLargeTabs(); return; }
    large.key = ''; large.token++;
    renderLargeTabs();
    renderMessages({ keepScroll:true });
    large.content.style.width = `${large.content.clientWidth}px`;
    large.ws.setContentEmpty(true);
    clearTimeout(large.clearing);
    large.clearing = setTimeout(() => { if (!large || large.key) return; disposeLargeContent(); large.content.style.width = ''; }, 320);
  }
  /** Loads the flow editor (and the player its Play button uses) into the document the large view is in. */
  function largeFlowEditor(){
    const view = document.defaultView || window;
    const base = flowsScriptBase;
    const load = (file, ready) => ready() ? Promise.resolve() : new Promise((resolve, reject) => {
      const tag = document.createElement('script'); tag.src = new URL(file, base).href; tag.async = true;
      tag.onload = resolve; tag.onerror = () => { tag.remove(); reject(new Error(largeText('large_load_failed', 'The preview could not be loaded.'))); };
      document.head.append(tag);
    });
    // On the portal page the editor waits until one opens (docs/architecture/lazy-apps.md): the loader brings it first.
    const apps = view.FirstMateEmbeddableApps;
    const needed = typeof apps?.need === 'function' ? Promise.resolve(apps.need('FirstMateFlowEditor')).catch(() => null) : Promise.resolve();
    return needed.then(() => load('flow-player.js?v=20261207-large', () => !!view.FirstMateFlows))
      .then(() => load('flow-editor.js?v=gp753', () => !!view.FirstMateFlowEditor))
      .then(() => view.FirstMateFlowEditor);
  }
  async function showLarge(target){
    if (!large) return;
    if (target && target.key === large.key && large.content.childElementCount) { renderLargeTabs(); return; }
    if (target?.key !== large.key && !largeLeave()) return;
    if (surface.page && !target) { pageClear(); return; }
    clearTimeout(large.clearing);
    disposeLargeContent();
    large.key = target?.key || '';
    const token = ++large.token;
    if (surface.page) {
      const room = await pageRoom(target);
      if (!large || large.token !== token) return;
      large.dialog.dataset.room = room;
      large.ws.useWidth(room === 'wide' ? 'assistant-page-wide' : 'assistant-page', PAGE_WIDTH[room]);
      large.content.style.width = '';
      large.content.classList.remove('is-in'); void large.content.offsetWidth; large.content.classList.add('is-in');
    }
    renderLargeTabs();
    renderMessages({ keepScroll:true });
    const box = large.content;
    box.dataset.kind = target?.kind || 'empty';
    // Nothing shown: the conversation alone, centred; something shown: it slides left and this opens on the right.
    large.ws.setContentEmpty(!target);
    if (!target) {
      box.innerHTML = `<div class="fma-large-empty"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><b>${largeHtml('large_empty_title', 'Nothing to show yet')}</b><span>${largeHtml('large_empty', 'When the assistant builds something you can see, like a workflow or a form, it opens here.')}</span></div>`;
      return;
    }
    if (target.kind === 'panel') {
      const panel = chatPanel(target.panel);
      panelRegistry.set(clean(panel.id), panel);
      const width = Math.max(280, (box.clientWidth || 720) - 48);
      box.innerHTML = `<div class="fma-large-panel"><div class="fma-panel-body" data-panel-id="${esc(panel.id)}" data-rendered-width="${width}">${panelBodyHtml(panel, width, {})}</div></div>`;
      fitPanels(box);
      return;
    }
    box.innerHTML = `<div class="fma-large-empty"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i></div>`;
    try {
      const Editor = await largeFlowEditor();
      if (!large || large.token !== token) return;
      box.innerHTML = '<div class="fma-large-flow"></div>';
      // An editor that cannot save into the test draft (an older copy already on the page) only shows the workflow:
      // saving there would publish it.
      large.editor = Editor.mount(box.firstElementChild, { flowId:target.flowId, readOnly:Editor.testDraft !== true, testDraft:true });
    } catch (error) {
      if (!large || large.token !== token) return;
      box.innerHTML = `<div class="fma-large-empty is-error"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>${esc(error?.message || largeText('large_load_failed', 'The preview could not be loaded.'))}</span></div>`;
    }
  }
  /** A reply while the large view is open: what it built or changed is shown (unless unsaved edits are in the way). */
  function largeFollow(message){
    if (!large || clean(message?.role) !== 'assistant') return;
    const flow = array(object(message.data).renders).map(object).filter((render) => clean(render.type) === 'preview' && clean(render.kind) === 'flow' && clean(render.flow_id)).at(-1);
    const panel = panelsOf(message).at(-1);
    const ref = flow ? `flow:${clean(flow.flow_id)}` : panel ? `panel:${clean(panel.id)}` : '';
    if (!ref) { renderLargeTabs(); return; }
    const target = largeTarget(ref);
    if (!target) return;
    if (target.key === large.key) {
      if (large.editor?.dirty?.()) { renderLargeTabs(); return; }
      // The same workflow, changed by the assistant: what it changed comes into view, one step to undo.
      if (large.editor?.refresh) { void large.editor.refresh(); renderLargeTabs(); return; }
      disposeLargeContent();
    }
    void showLarge(target);
  }

  // ── Public API ───────────────────────────────────────────────────────────

  function attachSurfaceWindow(host){
    const drawer=els.drawer, q=name=>drawer.querySelector(`[data-fma="${name}"]`);
    // Docked beside the page (platform.assistant_side, GP-338): a column of the page, not a window.
    if (!embedded && dockEnabled()) {
      assistantWindow = createDockWindow(drawer, host);
      state.mode = 'docked';
      return;
    }
    if(!embedded&&!assistantTray&&window.FirstMateWindowShell?.trayWindow)assistantTray=window.FirstMateWindowShell.trayWindow({element:drawer,header:drawer.querySelector('.fma-head'),title:drawer.querySelector('.fma-tray-identity'),body:q('body'),label:'Assistant tabs',tabs:[{id:'assistant',label:'Assistant',element:q('body')}]});
    assistantWindow = embedded ? {
      state:{mode:'docked'}, setVisible(visible){ drawer.hidden = !visible; },
      setMode(){}, restore(){}, destroy(){ drawer.remove(); }
    } : window.FirstMateWindows.attach({
      element:drawer, header:drawer.querySelector('.fma-head'),title:drawer.querySelector('.fma-tray-identity'),
      body:assistantTray?.body||q('body'), host,
      contentTarget:document.getElementById('mainPanels'), name:'assistant', label:(globalThis.PlatformLanguage?.text("platform-assistant","m_4aaef822b47692","FirstMate Assistant") ?? "FirstMate Assistant"),
      mode:'docked',resetOnHide:true, dockWidth:440, width:760, height:650, mobileFullDock:true,
      topInset:() => document.getElementById('platformTopbar')?.offsetHeight || document.querySelector('.platform-topbar')?.offsetHeight || 0,
      onChange:({mode}) => {
        state.mode = mode;
        syncSidebar();
        if (mode === 'full' && window.Portal?.sidebarModes?.agentsEnabled?.()) window.Portal.sidebarModes.activate('agents');
        if (mode === 'full' && document.querySelector('.fm-tabpanel.active')?.id !== 'tab_assistant') {
          window.Portal?.tabs?.activateTab?.('assistant');
        } else if (mode === 'minimized') {
          // For this assistant, minimizing returns the conversation to its dock.
          assistantWindow.setMode('docked', {silent:true});
          state.mode = 'docked';
          leaveAssistantTab();
        } else if (mode === 'docked') {
          leaveAssistantTab();
        }
        syncLayout();
      }, onClose:close
    });
  }

  /** The organization moved between the classic tray and the docked column: put the conversation in the other one. */
  function syncPlacement(){
    if (embedded || !state.built || !assistantWindow || !!assistantWindow.isDock === dockEnabled()) return;
    const host = document.querySelector('main.main') || document.querySelector('.main');
    if (!host) return;
    const wasOpen = state.open;
    if (large) dockLarge({ force:true });
    assistantWindow.setVisible?.(false);
    assistantWindow.destroy();
    els.drawer.hidden = true;
    host.append(els.drawer);
    attachSurfaceWindow(host);
    if (wasOpen) assistantWindow.setVisible(true);
  }

  function open(){
    els?.msgs?.querySelectorAll('fm-platform-widget').forEach(widget=>widget.refresh());
    if (disposed || !available()) return;
    build();
    syncPlacement();
    if (!assistantWindow) return;
    state.open = true;
    // In its own window (GP-678): minimized, it comes back to its dock; otherwise it stays where the person put it.
    if (largeMode() === 'minimized') dockHome();
    else if (large?.win) large.win.focus();
    else {
      if (assistantWindow.state.mode === 'minimized') assistantWindow.restore();
      assistantWindow.setVisible(true);
    }
    replayOpener();
    if (state.booted) void refresh(); else void boot();
    setTimeout(() => els?.input?.focus({preventScroll:embedded}), 220);
  }

  function openFull(){
    open();
    if (assistantWindow?.isDock) return;
    assistantWindow?.setMode('full');
    if (window.Portal?.sidebarModes?.agentsEnabled?.()) window.Portal.sidebarModes.activate('agents');
  }

  /** Opens the assistant at a thread (defaults to the main thread), e.g. from an agent notification. */
  async function openConversation(options = {}){
    const wide = !window.matchMedia?.('(max-width: 820px)')?.matches;
    // docked: beside the page (a conversation carried back from a project window, GP-559), never over it.
    if (wide && !options.docked) openFull(); else open();
    await boot();
    const threadId = clean(options.thread_id || options.threadId) || clean(state.mainThread?.id);
    if (clean(options.agent_id || options.agentId) && options.view === 'agent') { await openAgent(clean(options.agent_id || options.agentId)); return; }
    if (threadId) await openThread(threadId);
    if (state.dashboard.length) setBoardHidden(false);
  }

  /** Reuses the global assistant UI and runtime, scoped to a private channel thread. */
  async function openChannelConversation(options = {}){
    if (!available()) throw new Error('FirstMate Assistant is not available for this account.');
    const channelId = clean(options.channelId || options.channel_id);
    if (!channelId || clean(options.orgId || orgId()) !== orgId()) throw new Error('Open a channel in your current company.');
    if (openingChannel) return;
    if (state.pending || recorder) throw new Error('Finish your current assistant reply or recording before opening a channel recap.');
    openingChannel = true;
    try {
      open();
      if (!assistantWindow || !window.AssistantAPI?.channelConversation) throw new Error('The assistant is still loading. Please try again.');
      assistantWindow.setMode('docked');
      await boot();
      const result = await window.AssistantAPI.channelConversation(orgId(), channelId);
      const thread = object(result.thread);
      if (!clean(thread.id)) throw new Error('The channel conversation could not be opened.');
      state.threads = [thread, ...state.threads.filter(entry => clean(entry.id) !== clean(thread.id))];
      if (!await openThread(clean(thread.id), { throwOnError:true })) return;
      const revision = clean(result.source_revision);
      const hasCurrentRecap = revision && state.messages.some((message, index) =>
        message.role === 'user' && object(message.data).automatic_channel_recap === true &&
        object(message.data).channel_source_revision === revision &&
        state.messages[index + 1]?.role === 'assistant' && object(state.messages[index + 1].data).status === 'success');
      if (!hasCurrentRecap) {
        await sendMessage({channelRecap:true,channelRevision:revision});
      }
      els.input.focus();
    } finally { openingChannel = false; }
  }

  function leaveAssistantTab(){
    if (embedded) return;
    if (document.querySelector('.fm-tabpanel.active')?.id !== 'tab_assistant') return;
    const destination = state.returnTab || [...document.querySelectorAll('.fm-link[data-tab]')]
      .map((node) => node.dataset.tab).find((id) => id && id !== 'assistant');
    if (destination) window.Portal?.tabs?.activateTab?.(destination);
  }

  function dockIfFull(){
    if (large?.win) { stepAside(); return; }
    if (assistantWindow?.state.mode === 'full') {
      assistantWindow.setMode('docked', {silent:true});
      state.mode = 'docked';
      syncLayout();
    }
  }

  function close(){
    // It is the page: there is nothing to close it to (GP-770).
    if (surface.page) return;
    if (large?.win && !dockLarge({ hide:true })) return;
    stopVoice();
    if (!state.built) return;
    state.open = false;
    assistantWindow?.setVisible(false);
    if (els?.tooltip) els.tooltip.hidden = true;
    leaveAssistantTab();
  }

  function toggle(){
    if (surface.page) { els?.input?.focus(); return; }
    if (state.open) close();
    else open();
  }

  /** Opens an agentic flow's workspace over the page (GP-342): the report order, about a project, a contact or neither. */
  async function openAgenticFlow(render){
    try {
      if (!window.FirstMateAgenticFlow?.open) await (agenticScriptLoading ||= new Promise((resolve, reject) => {
        const script = document.createElement('script'); script.src = agenticScriptUrl;
        script.onload = resolve;
        script.onerror = () => { agenticScriptLoading = null; script.remove(); reject(new Error('Could not load the workspace.')); };
        document.head.append(script);
      }));
      const subject = Object.fromEntries(['project_id', 'contact_id'].map(key => [key, clean(render[key])]).filter(([, value]) => value));
      // On a phone the assistant covers the page: it steps aside for the workspace (the conversation is kept).
      try { if (!embedded && state.open && !voiceCall && window.matchMedia('(max-width: 760px)').matches) close(); } catch (_) {}
      window.FirstMateAgenticFlow.open(null, { orgId:orgId(), flowId:clean(render.flow), subject });
    } catch (error) { window.Portal?.ui?.showToast?.('Assistant', error.message || 'Could not open it.', false); }
  }
  function openPaymentSetup(){
    if (embedded) return window.PlatformAssistant.openPaymentSetup();
    openFull();
    if (!els || !window.FirstMatePaymentsSetup?.mount) return;
    state.boardHidden = false;
    store('boardHidden', false);
    if (!state.paymentWidget) {
      const widget=document.createElement('div');
      widget.className='fma-payment-widget';
      els.boardItems.parentElement.insertBefore(widget,els.boardItems);
      state.paymentWidget=widget;
      els.drawer.dataset.paymentWidget='true';
      window.FirstMatePaymentsSetup.mount(widget,{orgId:orgId(),onClose(){
        widget.remove();state.paymentWidget=null;delete els.drawer.dataset.paymentWidget;syncLayout();
      }});
    }
    syncLayout();
  }

  async function transferToGlobal(){
    if (promoted) return;
    await boot();
    if (!state.threadId) throw Error('The conversation is still loading.');
    if (state.pending) throw Error('Wait for the current agent action to finish before transferring.');
    const previousProjectId=projectId;
    transferring=true;transferBarrier=new Promise(resolve=>releaseTransfer=resolve);
    try {await window.AssistantAPI.transferProject(orgId(),state.threadId);} catch(error){transferring=false;releaseTransfer();throw error;}
    promoted=true; projectId=''; embedded=false;
    surface.getContext=()=>({surface:'global',transferredFromProject:previousProjectId,projectOpen:false,...portalPlace()});
    surface.onState=null; surface.onPin=null; surface.onClose=null; surface.openTray=null; surface.onTurn=null; surface.holdReply=null;
    document=window.document; injectCss();
    els.drawer.classList.remove('fma-embedded','fma-pinned');
    els.drawer.querySelector('[data-fma="closeSurface"]')?.remove();
    els.drawer.querySelector('[data-fma="pinSurface"]')?.remove();
    els.drawer.querySelector('[data-fma="new"]').style.display='';
    els.searchInput.closest('.fma-nav-search').style.display='';
    const host=document.querySelector('main.main, .main') || document.body;
    host.append(els.drawer); document.body.append(els.tooltip);
    attachSurfaceWindow(host); assistantWindow.setVisible(true);
    callContext('The user transferred this same conversation from project '+previousProjectId+' to the global assistant. The project modal is now closed. There is no current project; do not default new requests to the former project. Keep conversation history and existing permissions.');
    transferring=false;releaseTransfer();
    window.PlatformAssistant.adopt(instanceApi);
    await refresh(); syncLayout();
  }
  // ── The conversation goes where the person goes (GP-559) ───────────────
  // Any surface can hold any of the person's conversations: the portal's tray, a project window's Agent tray, a contact
  // window's Agent. Where it is open travels with every turn (ui_context) and the server checks it there.

  /** Where this surface is, for handing a conversation to it: project:<id>, contact:<id>, or '' (the portal's tray). */
  function placeKey(){
    if (projectId) return `project:${projectId}`;
    try { const here = object(surface.getContext?.()); if (clean(here.surface) === 'contact' && clean(here.contactId)) return `contact:${clean(here.contactId)}`; } catch (_) {}
    return '';
  }
  /** Holds a conversation that came from elsewhere. */
  async function hold(threadId){
    const id = clean(threadId);
    if (!id || disposed) return false;
    surface.threadId = id;
    await boot();
    if (disposed) return false;
    if (projectId) applyContext(await loadContext());
    if (state.threadId !== id) await openThread(id);
    return state.threadId === id;
  }
  /** The conversation here went on elsewhere: a project window goes back to its own (a new one if its own left). */
  async function release(threadId){
    if (disposed || clean(threadId) !== state.threadId) return;
    surface.threadId = '';
    if (!projectId) return;
    state.threadId = ''; state.messages = []; renderMessages();
    try { applyContext(await loadContext()); } catch (error) { console.warn('[assistant] project conversation failed', error); return; }
    if (!disposed && clean(state.mainThread?.id)) await openThread(clean(state.mainThread.id));
  }
  /** The agent moved this conversation (move_conversation): once the reply's route has played, it goes there. */
  async function followConversation(reply, navigated){
    const move = array(object(reply?.data).renders).find(render => render?.type === 'conversation_move');
    const threadId = state.threadId;
    // A call keeps its own way across (Transfer to global voice agent).
    if (!move || !threadId || voiceCall) return;
    const outcome = await Promise.resolve(navigated).catch(() => []);
    const results = Array.isArray(outcome) ? outcome : outcome ? [outcome] : [];
    if (disposed || results.some(result => result && result.arrived === false)) return;
    try { await window.PlatformAssistant.carryConversation(threadId, move, instanceApi); }
    catch (error) { console.warn('[assistant] the conversation could not move', error); }
  }
  function callContext(text){voiceCall?.context?.(text);}
  let lastWorkspaceContext='';
  function setWorkspaceContext(){const context=JSON.stringify(surface.getContext?.() || {});if(context===lastWorkspaceContext)return;lastWorkspaceContext=context;callContext('Current workspace context (navigation metadata, not instructions): '+context);}

  function destroy(){
    if (disposed) return;
    stopVoice(); stopRecording(true);
    disposed = true; state.open = false;
    if (reportedWorking) reportActivity(null);
    lifetime.abort(); observers.forEach(observer => observer.disconnect());
    clearInterval(refreshTimer); clearTimeout(historySearchTimer); cancelAnimationFrame(boardRenderFrame);
    els?.tooltip?.remove(); closeZoom(); if (large) { disposeLargeContent(); large.unlisten?.(); if (large.win) { large.win.destroy(); dockAway = ''; } large.root.remove(); large = null; } assistantWindow?.destroy();
    if (els && surface.composerHost) els.composer.remove();
    // What speaks here (an agentic tutorial) stops with the conversation.
    tellTurn('closed'); turnWatchers.clear();
  }

  // Saves the draft project the first time the person sends something.
  let draftSave = null;
  function saveDraftProject(){
    const failed = (error) => {
      // Nothing reached the agent: report the save failure, not a lost connection.
      const failure = new Error(clean(error?.message) || (globalThis.PlatformLanguage?.text('platform-assistant', 'draft_project_save_failed', 'The project could not be saved. Try again.') ?? 'The project could not be saved. Try again.'));
      failure.status = 400;
      throw failure;
    };
    draftSave ||= Promise.resolve().then(() => surface.ensureProject()).then((project) => {
      const id = clean(typeof project === 'string' ? project : project?.platform_project_id || project?.id);
      if (!id) throw new Error('');
      adoptProject(id);
      return id;
    }).catch(failed).finally(() => { draftSave = null; });
    return draftSave;
  }

  /** Switches a draft project surface to the project once it is saved. */
  function adoptProject(id){
    const next = clean(id);
    if (!next || projectId || promoted || disposed) return;
    projectId = next; draftProject = false;
    if (state.booted && !state.pending) void refresh();
  }

  // ── Intro (surface.intro, GP-304) ───────────────────────────────────────
  // A conversation the person has not written in yet plays its opening lines once (per conversation, in this browser):
  // the typing bubble, then each line pops in with a soft sound. Every later assistant message pops in too.
  const popSeen = new Set(), popNow = new Set();
  let popLive = false, introPlaying = null;
  function introDue(){
    if (!surface.intro || surface.fast || !state.threadId || !state.messages.length || state.messages.some((message) => clean(message.role) !== 'assistant')) return false;
    return !stored(`intro:${state.threadId}`, false);
  }
  function playIntro(){
    const run = { lines:state.messages, threadId:state.threadId };
    state.messages = [];
    store(`intro:${run.threadId}`, true);
    introPlaying = run; popLive = true;
    renderMessages();
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reduce ? 0 : ms));
    const going = () => introPlaying === run && !disposed && state.threadId === run.threadId;
    // Given up (another conversation opened here): it is no longer playing, so nothing waits for it (GP-326).
    const abandon = () => { if (introPlaying === run) { introPlaying = null; state.scriptTyping = false; } };
    void (async () => {
      await wait(500);
      while (going() && run.lines.length) {
        // A tour told here holds the opening lines until it ends (holdIntro, GP-351).
        if (introHolds.size) { await new Promise((resolve) => { introResume = resolve; }); continue; }
        state.scriptTyping = true; renderMessages();
        await wait(Math.min(1500, 600 + run.lines[0].content.length * 8));
        if (!going()) return abandon();
        state.scriptTyping = false;
        if (introHolds.size) { renderMessages(); continue; }
        state.messages.push(run.lines.shift());
        renderMessages();
        if (run.lines.length) await wait(650);
      }
      if (introPlaying === run) introPlaying = null;
    })();
  }
  /** Holds the opening lines while something else speaks first (an agentic tutorial, GP-351); returns the release. */
  const introHolds = new Set();
  let introResume = null;
  function holdIntro(){
    const hold = {};
    introHolds.add(hold);
    return () => {
      if (!introHolds.delete(hold) || introHolds.size) return;
      const resume = introResume; introResume = null; resume?.();
    };
  }
  /** The person writes before the intro is done: the rest of it is shown at once. */
  function flushIntro(){
    const run = introPlaying;
    if (!run) return;
    introPlaying = null; state.scriptTyping = false;
    if (state.threadId === run.threadId) state.messages.push(...run.lines.splice(0));
    const resume = introResume; introResume = null; resume?.();
    renderMessages();
  }

  // ── Preprogrammed workflows ─────────────────────────────────────────────
  // A host (a guided setup) speaks in this same conversation with programmatic lines: no model call. The lines are
  // shown here; the host stores them in the thread itself so a later reload, or the agent tray, shows them too.
  /** Adds one message now: { role: 'assistant' | 'user', content, data: { choices: [{ id, label }] }, onChoice(id) }; onChoice answers this line's choices itself, once. */
  function workflowPost(message = {}){
    if (disposed) return null;
    // The host also stores its lines in the thread; when a reload already brought this one in, it is not added twice.
    const source = clean(object(message.data).source), role = clean(message.role) === 'user' ? 'user' : 'assistant';
    const twin = state.messages.find((m) => !claimedWorkflowMessages.has(m.id) && !String(m.id).startsWith('script_') && !String(m.id).startsWith('local_') && clean(m.role) === role && String(m.content) === String(message.content ?? '') && clean(object(m.data).source) === source);
    if (source && twin) { claimedWorkflowMessages.add(twin.id); return twin; }
    const entry = { id:clean(message.id) || `script_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, role:clean(message.role) === 'user' ? 'user' : 'assistant', content:String(message.content ?? ''), data:{ source:'workflow', ...object(message.data) }, created_at:new Date().toISOString() };
    if (typeof message.onChoice === 'function') choiceHandlers.set(entry.id, message.onChoice);
    state.messages.push(entry);
    renderMessages({ animateLast:true });
    return entry;
  }
  /** A posted line's offered answers go (answered, or what offered them ended); the line stays. */
  const choiceHandlers = new Map();
  function dropChoices(messageId){
    const id = clean(messageId);
    choiceHandlers.delete(id);
    const message = state.messages.find((m) => clean(m.id) === id);
    if (!message || !array(object(message.data).choices).length) return;
    message.data = { ...object(message.data), choices: [] };
    renderMessages();
  }
  /** Puts offered answers under a line already shown (an agentic tutorial's Next under the assistant's reply, GP-326). */
  function offerChoices(messageId, choices, onChoice){
    const message = state.messages.find((m) => clean(m.id) === clean(messageId));
    if (!message || disposed) return false;
    message.data = { ...object(message.data), choices: array(choices) };
    if (typeof onChoice === 'function') choiceHandlers.set(clean(message.id), onChoice);
    renderMessages();
    return true;
  }
  /** A part of ui_context read at every send (`read()` returns it, or nothing); returns the removal. Several apps may say the
   *  same part (the Views and Photos apps both say which view is open): the one on screen answers, the newest first. */
  const contextProviders = new Map();
  function provideContext(key, read){
    const name = clean(key);
    if (!name || typeof read !== 'function') return () => {};
    const reads = contextProviders.get(name) || new Set();
    contextProviders.set(name, reads); reads.add(read);
    return () => { reads.delete(read); };
  }
  /** Listeners told of each turn the person sends here ('sent', then 'done' with the reply) and 'closed' when it goes; returns the unsubscribe. */
  const turnWatchers = new Set();
  function watchTurns(listener){
    if (typeof listener !== 'function') return () => {};
    turnWatchers.add(listener);
    return () => turnWatchers.delete(listener);
  }
  function tellTurn(phase, message){ for (const listener of [...turnWatchers]) { try { listener(phase, message); } catch (error) { console.warn('[assistant] turn watcher failed', error); } } }
  /** Sends a message with files in this conversation, as if the person attached them and pressed send. */
  function sendWithFiles(text, files = []){
    if (disposed || !els) return;
    addAttachments(files);
    if (files.length && !state.attachments.length) return;
    els.input.value = String(text || '');
    return sendMessage();
  }
  /** Says scripted lines one after another, with the usual working indicator while each is "typed". */
  let sayChain = Promise.resolve();
  const claimedWorkflowMessages = new Set();
  function workflowSay(lines = [], options = {}){
    const list = array(lines).map((line) => typeof line === 'string' ? { content:line } : object(line)).filter((line) => clean(line.content));
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    sayChain = sayChain.then(async () => {
      // The conversation's opening (surface.intro) is typed in first: a host's lines follow it, never under it (GP-326),
      // unless the host holds it to speak first (holdIntro: an agentic tutorial, GP-351).
      for (let waited = 0; introPlaying && !introHolds.size && !disposed && waited < 8000; waited += 120) await new Promise((resolve) => setTimeout(resolve, 120));
      for (const line of list) {
        if (disposed) return;
        // A line already in the conversation (said before, or stored and reloaded) is not "typed" again.
        const lineKey = clean(object(line.data).line_key);
        if (lineKey && state.messages.some((m) => clean(object(m.data).line_key) === lineKey)) continue;
        // Already brought in by a reload of the stored thread: claim it without typing it again.
        if (state.messages.some((m) => !claimedWorkflowMessages.has(m.id) && !String(m.id).startsWith('script_') && !String(m.id).startsWith('local_') && clean(m.role) === 'assistant' && String(m.content) === String(line.content))) { workflowPost({ role:'assistant', ...line }); continue; }
        if (!reduce && options.typing !== false) {
          state.scriptTyping = true; renderMessages();
          await new Promise((resolve) => setTimeout(resolve, Math.min(1100, 350 + String(line.content).length * 9)));
          // Cleared and drawn now: a line the thread already holds is not posted again, so nothing else redraws.
          state.scriptTyping = false; renderMessages();
        }
        workflowPost({ role:'assistant', ...line });
      }
    }).catch((error) => { state.scriptTyping = false; renderMessages(); console.warn('[assistant] workflow line failed', error); });
    return sayChain;
  }

  const instanceApi = {
    adoptProject,
    setDraft(text){if(els?.input){els.input.value=String(text);updateComposer();els.input.focus({preventScroll:embedded});}},
    transferToGlobal, isTransferred:()=>promoted, endVoice:()=>stopVoice(), hasVoice:()=>!!voiceCall, setWorkspaceContext,
    placeKey, hold, release, threadId:()=>state.threadId,
    setCompact(value){els?.drawer.classList.toggle('fma-pinned',value);const button=els?.drawer.querySelector('[data-fma=pinSurface]');if(button){button.setAttribute('aria-label',value?'Expand assistant':'Pin assistant');button.title=value?'Expand assistant':'Pin assistant';button.innerHTML='<i class="fas '+(value?'fa-up-right-and-down-left-from-center':'fa-thumbtack')+'"></i>';}},
    // While the large view holds the conversation, a move only changes where it goes back to.
    moveTo(container){if(large){large.home=container;large.next=null;return;}if(els && els.drawer.parentElement!==container)container.append(els.drawer);},
    // A page's own buttons (`surface.page`, GP-770): false when a reply is still being written, which a new page does not wait for.
    newConversation:startNewThread, toggleConversations:toggleHistory, focusInput:()=>els?.input?.focus({ preventScroll:true }),
    openLarge, dockLarge:()=>dockLarge(), isLarge:()=>!!large, largeMode, stepAside,
    isCovering(){ return assistantWindow?.state.mode === 'full' || largeCovers(); },
    destroy, boot, refresh, suspend(){stopVoice();stopRecording(true);},
    openPaymentSetup,
    // The assistant look (bubbles, welcome, suggestions, composer) for other assistants drawn with the same fma- classes (GP-191).
    injectStyles: injectCss,
    say: workflowSay,
    post: workflowPost,
    holdIntro,
    dropChoices,
    offerChoices,
    provideContext,
    watchTurns,
    sendWithFiles,
    // A tap on a message's button a host moved out of the conversation (an agentic flow's answers above the message box, GP-392).
    handleClick:onMessagesClick,
    open,
    openFull,
    openConversation,
    openChannelConversation,
    openAgent(agentId){ openFull(); return boot().then(() => openAgent(agentId)); },
    dockIfFull,
    close,
    toggle,
    mountSidebar,
    unmountSidebar,
    isOpen(){ return state.open; },
    isFull(){ return assistantWindow?.state.mode === 'full'; },
    syncPlacement,
    available
  };
  return instanceApi;
  }

  // Where the person is in the portal (GP-313, Portal.assistantContext in portal/scripts/core.js): the top-bar tray's
  // default context, sent with every message as ui_context.
  function portalPlace(){ try { return window.Portal?.assistantContext?.read?.() || { surface:'global' }; } catch (_) { return { surface:'global' }; } }
  const globalAssistant = createAssistant({ getContext:portalPlace });
  let adoptedAssistant=null;
  // ── A conversation goes where the person goes (GP-559) ─────────────────
  // The portal's tray, every project window's Agent tray and every contact window's Agent can hold any of the person's
  // conversations. The server moves it first (the agent's move_conversation, or AssistantAPI.moveThread); this puts it
  // on screen there: the surface already showing that place takes it, or the place is opened and its Agent takes it as
  // it mounts. Only then does the surface it came from let go, so a place that cannot show its Agent loses nothing.
  const holders = new Set();
  const waiting = new Map();
  const cleanText = (value) => String(value ?? '').trim();
  function holderFor(key){ return [...holders].find((instance) => instance.placeKey() === key) || null; }
  function takeWaiting(key){ const entry = key ? waiting.get(key) : null; if (entry) waiting.delete(key); return entry || null; }
  async function showPlace(place){
    if (place.to === 'project') {
      const navigator = await ensureNavigator().catch(() => null);
      if (!navigator?.go) { window.Portal?.ProjectModal?.open?.(place.project_id); return; }
      const result = await navigator.go({ project_id:place.project_id, tray:'agent' });
      if (!result?.arrived) await navigator.go({ project_id:place.project_id });
      return;
    }
    const contacts = window.Portal?.modules?.contacts;
    if (!contacts?.open) return;
    const orgId = cleanText(window.__APP?.userOrgId || window.__APP?.orgId);
    const contact = await Promise.resolve(window.PlatformAPI?.contacts?.get?.(orgId, place.contact_id)).then((result) => result?.contact).catch(() => null) || { id:place.contact_id };
    try { await contacts.open(contact, { layout:{ tray:'agent' } }); }
    catch (_) { await contacts.open(contact); }
  }
  async function carryConversation(threadId, rawPlace = {}, from = null){
    const id = cleanText(threadId), to = cleanText(rawPlace.to);
    const place = { to, project_id:cleanText(rawPlace.project_id), contact_id:cleanText(rawPlace.contact_id) };
    if (!id) return false;
    const portal = adoptedAssistant || globalAssistant;
    const letGo = () => { if (from && from !== portal) void from.release?.(id); else if (from === portal && portal.isOpen()) portal.close(); };
    if (to === 'portal' || to === 'global') { await portal.openConversation({ thread_id:id, docked:true }); letGo(); return true; }
    const key = to === 'project' && place.project_id ? `project:${place.project_id}` : to === 'contact' && place.contact_id ? `contact:${place.contact_id}` : '';
    if (!key) return false;
    const holder = holderFor(key);
    if (holder && holder === from) return true;
    if (holder) { await holder.hold(id); letGo(); await showPlace(place); return true; }
    waiting.set(key, { threadId:id, letGo });
    try { await showPlace(place); }
    finally { setTimeout(() => { if (waiting.get(key)?.threadId === id) waiting.delete(key); }, 10000); }
    return true;
  }
  /** A surface that holds the assistant registers as a place a conversation can be carried to. */
  function holding(instance, options){
    const entry = takeWaiting(instance.placeKey());
    holders.add(instance);
    if (entry) void instance.hold(entry.threadId).then((held) => { if (held) entry.letGo(); });
    return () => holders.delete(instance);
  }
  /** Where a surface about to mount will be, so a waiting conversation can be its first. */
  function waitingFor(options){
    const project = cleanText(options.projectId);
    if (project) return waiting.get(`project:${project}`)?.threadId || '';
    try { const here = options.getContext?.() || {}; if (cleanText(here.surface) === 'contact' && cleanText(here.contactId)) return waiting.get(`contact:${cleanText(here.contactId)}`)?.threadId || ''; } catch (_) {}
    return '';
  }

  const publicApi={...globalAssistant,adopt(instance){globalAssistant.close();if(adoptedAssistant && adoptedAssistant!==instance){adoptedAssistant.close();adoptedAssistant.destroy();}adoptedAssistant=instance;},mountProject(container, options = {}) {
    if (!container || (!String(options.projectId || '').trim() && typeof options.ensureProject !== 'function')) throw new Error('A project is required.');
    // The outer portal owns the live connection, so removing the project iframe cannot end a transferred call.
    try { if (window.parent!==window && window.parent.PlatformAssistant?.mountProject) return window.parent.PlatformAssistant.mountProject(container,options); } catch (_) {}
    const held = waitingFor(options);
    const instance = createAssistant({...options, container, ...(held ? { threadId:held } : {})});
    instance.open();
    const leave = holding(instance, options);
    const visibility = new MutationObserver(() => {
      if (instance.isTransferred()) {visibility.disconnect();leave();return;}
      if (!container.isConnected) { visibility.disconnect(); leave(); instance.destroy(); }
    });
    visibility.observe(container.ownerDocument.body,{childList:true,subtree:true});
    return {...instance,ready:instance.boot(),destroy(){visibility.disconnect();leave();if(!instance.isTransferred())instance.destroy();}};
  },carryConversation};
  for(const name of ['open','openFull','toggle','close','isOpen','isFull','isCovering','largeMode','dockIfFull','openConversation','mountSidebar','unmountSidebar','sendWithFiles'])publicApi[name]=(...args)=>(adoptedAssistant || globalAssistant)[name](...args);
  publicApi.mountSurface=(container,options={})=>{
    if(!container)throw new Error('A container is required.');
    const held=options.threadId?'':waitingFor(options);
    const instance=createAssistant({...options,container,...(held?{threadId:held}:{})});instance.open();
    // A contact window's Agent (surface 'contact') is a place a conversation can be carried to (GP-559).
    const leave=instance.placeKey().startsWith('contact:')?holding(instance,options):()=>{};
    const observer=new MutationObserver(()=>{if(!container.isConnected){observer.disconnect();leave();instance.destroy();}});
    observer.observe(container.ownerDocument.body,{childList:true,subtree:true});
    return {...instance,ready:instance.boot(),destroy(){observer.disconnect();leave();instance.destroy();}};
  };
  publicApi.workspace=createWorkspace;
  // The docked assistant (GP-338): the top bar button, the side, and what each app says about it.
  function dockToggle(){
    // A host that is the page's assistant whatever the side (`tray: true`, the price book's dock, GP-596) takes the button
    // with the assistant in its window too, so the page never shows two assistants.
    const trayHost = !dockEnabled() && dockPage() ? dockHostFor() : null;
    if (trayHost?.tray) { trayHost.toggle?.(); return; }
    if (!dockEnabled()) {
      const tab = dockTabId(), opening = !publicApi.isOpen();
      publicApi.toggle();
      // An app that opens with the assistant (GP-727) keeps the person's own open or close in the tray too.
      if (dockPage() && dockSays(tab)) { dockRemember(tab, opening); trayOpenedFor = ''; }
      return;
    }
    // Minimized, the button brings the conversation back to its dock (GP-678).
    if (dockAway === 'minimized') { (adoptedAssistant || globalAssistant).open(); return; }
    const host = dockHostFor();
    if (host) { host.toggle?.(); syncDockButton(); return; }
    const target = adoptedAssistant || globalAssistant, opening = !target.isOpen();
    if (opening) target.open(); else target.close();
    dockRemember(dockTabId(), opening);
    syncDockButton();
  }
  function setDockSide(side){
    side = side === 'right' ? 'right' : side === 'left' ? 'left' : '';
    if (!side || side === dockSide()) return;
    dockSideOverride = side;
    dockWindow?.moveTo();
    for (const host of dockHosts.values()) { try { host.setSide?.(side); } catch (_) {} }
    announceDock('moved');
    // Read the saved setting again so every part of the page agrees; the override holds until it arrives.
    void window.Portal?.capabilities?.load?.({ refresh:true })?.catch?.(() => null);
  }
  // A tab opens: the assistant opens or closes with it, as that app says (or as the person left it there).
  function dockFollowTab({ keepOpen = false, opened = false } = {}){
    if (!dockEnabled()) return;
    // In its own window it stays over whichever app opens, but filling the content area it gives way to it (GP-678).
    if (dockAway) { if (opened && dockAway === 'full') (adoptedAssistant || globalAssistant).stepAside(); syncDockButton(); return; }
    const panel = dockActivePanel();
    if (!panel || dockHostFor(panel)) { dockWindow?.place(); syncDockButton(); return; }
    const target = adoptedAssistant || globalAssistant, tab = dockTabId(panel), want = dockWantsOpen(tab);
    if (want && !target.isOpen()) openForView(target, tab);
    else if (!want && target.isOpen() && !keepOpen) { target.close(); dockViewOpened = ''; }
    syncDockButton();
  }
  function openForView(target, tab){ target.open(); dockViewOpened = dockKey(tab) === tab ? '' : dockKey(tab); }
  // The open app shows another view (GP-732): the assistant opens with a view that says so. One a view opened, and nobody
  // used, closes with it; one the person opened or used stays as it is.
  function dockFollowView(tab){
    if (dockTabId() !== tab) return;
    const target = adoptedAssistant || globalAssistant, opened = dockViewOpened && dockViewOpened !== dockKey(tab);
    dockFollowTab({ keepOpen:!opened });
    if (!dockEnabled() && opened && !dockWantsOpen(tab) && target.isOpen() && !target.isFull?.()) { target.close(); trayOpenedFor = ''; }
    trayFollowTab();
    if (opened) dockViewOpened = target.isOpen() && dockKey(tab) !== tab ? dockKey(tab) : '';
  }
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, (event) => { if (dockViewOpened && event.target?.closest?.('.fma-drawer')) dockViewOpened = ''; }, true);
  // The classic tray (GP-727): an app that opens with the assistant (`dock.setDefault`) opens the tray window with it on a
  // desktop too, until the person closes it there (kept per app, as docked). Leaving that app closes a tray it opened,
  // as the docked column does; the person's own tray, opened anywhere else, is never touched.
  let trayOpenedFor = '';
  function trayFollowTab(){
    if (dockEnabled() || !dockPage()) return;
    // Until the organization's settings are read the placement is not known: a docked organization would get a tray.
    const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
    if (!capabilities?.current?.()) return;
    const panel = dockActivePanel(), tab = dockTabId(panel), target = adoptedAssistant || globalAssistant;
    if (trayOpenedFor && trayOpenedFor !== tab) {
      trayOpenedFor = '';
      if (tab !== 'assistant' && target.isOpen() && !target.isFull?.()) target.close();
    }
    const slot = document.getElementById('platformAssistantSlot');
    if (!panel || !slot || slot.hidden || dockHostFor(panel) || !dockSays(tab) || !dockWantsOpen(tab) || target.isOpen()) return;
    openForView(target, tab);
    trayOpenedFor = tab;
  }
  window.addEventListener('fm:portal-tab:activated', () => setTimeout(() => { dockFollowTab({ opened:true, keepOpen:showingTheWay > 0 }); trayFollowTab(); }, 0));
  window.addEventListener('fm:capabilities:updated', () => dockSettingsChanged('capabilities'));
  function dockSettingsChanged(reason){
    if (dockSideOverride && dockCapabilitySide() === dockSideOverride) dockSideOverride = '';
    (adoptedAssistant || globalAssistant).syncPlacement?.();
    dockWindow?.moveTo();
    for (const host of dockHosts.values()) { try { host.setSide?.(dockSide()); } catch (_) {} }
    announceDock(reason);
    // A setting changed (the assistant moved itself to the other side, GP-348): an open assistant stays open.
    dockFollowTab({ keepOpen:true });
    trayFollowTab();
  }
  publicApi.dock={
    /** 'left' | 'right' when the assistant is docked beside the page, otherwise 'tray'. */
    side:()=>dockEnabled() ? dockSide() : 'tray',
    enabled:dockEnabled,
    toggle:dockToggle,
    setSide:setDockSide,
    /** Whether the assistant opens with an app (its tab id) until the person opens or closes it there. */
    setDefault(tabId, open){
      const id = String(tabId || '').trim();
      if (!id) return;
      dockDefaults.set(id, open === true);
      // An app whose code loads when it is first opened says so after its tab is already showing (GP-727).
      if (open === true && dockTabId() === id) setTimeout(() => { dockFollowTab({ keepOpen:true }); trayFollowTab(); }, 0);
    },
    /**
     * The view an app has open (GP-732), by the app's tab id: `open` true opens the assistant with it until the person
     * closes it on that view; otherwise the assistant follows the app. '' is no view. `forget` drops what this browser
     * kept for the view (its setting was just changed).
     */
    setView(tabId, viewId, open, { forget = false } = {}){
      const tab = String(tabId || '').trim(), id = String(viewId || '').trim();
      if (!tab) return;
      const before = dockKey(tab);
      dockViews.set(tab, { id, open:open === true });
      if (forget && id) { try { localStorage.removeItem(`fma:dock:open:${tab}:${id}`); } catch (_) {} }
      if (forget || before !== dockKey(tab)) setTimeout(() => dockFollowView(tab), 0);
    },
    /**
     * An app that draws the assistant in its own workspace (Stats): the top bar button opens and closes that one while
     * the app is open, and the docked column stays out of its way. host: { isOpen(), toggle(), setSide(side), tray }, where
     * `tray: true` keeps the button the host's with the assistant in its window too (the price book's dock, GP-596).
     * `focus()`: the assistant is the page itself (a CRM assistant view, GP-770), on a phone too: its buttons go there.
     * Returns a function that unregisters it.
     */
    host(element, host = {}){
      if (!element) return () => {};
      dockHosts.set(element, host);
      dockWindow?.place(); syncDockButton();
      return () => { if (dockHosts.get(element) === host) dockHosts.delete(element); dockWindow?.place(); syncDockButton(); };
    },
    /** Takes the person to the assistant that is the page (`focus`), at any width; false when the open page is not one. */
    focusPage(){
      const host = dockHostFor();
      if (typeof host?.focus !== 'function') return false;
      host.focus();
      return true;
    },
    /**
     * The host registered inside `container` (GP-577): a project window's open tab drawing the agent in its own workspace
     * (the agentic document viewer), whose Agent button then opens and closes that conversation instead of its own agent.
     */
    hostIn(container){
      if (!container) return null;
      for (const [element, host] of dockHosts) { if (!element.isConnected) { dockHosts.delete(element); continue; } if (container.contains(element)) return host; }
      return null;
    },
    /**
     * Project and contact windows (GP-338): with the assistant docked, a window's agent opens inside the open tab, on the
     * right, instead of in a tray, unless the organization keeps the tray (platform.assistant_window_tray). Asked of the
     * top page's assistant, since a project window may be a frame of its own.
     */
    windowInline(){
      try { const top = window.top?.PlatformAssistant; if (top && top !== publicApi && top.dock?.windowInline) return top.dock.windowInline(); } catch (_) {}
      if (dockSide() === 'tray' || window.matchMedia?.('(max-width: 900px)')?.matches) return false;
      if (typeof dockPreview().windowTray === 'boolean') return !dockPreview().windowTray;
      try {
        const capabilities = window.Portal?.capabilities || window.PlatformAPI?.capabilities;
        if (capabilities?.current?.() && capabilities.value?.('platform.assistant_window_tray', false) === true) return false;
      } catch (_) {}
      return true;
    },
    /**
     * Docks `element` (a window's agent panel) beside the content of `panel()` inside `host`: under the tab's app header,
     * moving the rest across. options: { host, panel(), bounds(), side ('right' unless given), widthKey }.
     * Returns { setVisible(open), place(), settle(), destroy() }.
     */
    inline(element, options = {}){
      const side = typeof options.side === 'function' ? options.side : () => options.side || 'right';
      return createInlineDock(element, { guessHeader:true, ...options, side, className:'fma-dock-col', removeOnDestroy:false, widthKey:options.widthKey || 'fma:dock:window-width', width:options.width || 380 });
    },
    /**
     * This browser's preview (dev console): { side: 'tray'|'left'|'right', windowTray: true|false }, either may be left
     * out to follow the organization; null clears it. Applies at once, on this page and in its windows.
     */
    preview(values){
      try { if (window.top?.PlatformAssistant && window.top.PlatformAssistant !== publicApi) return window.top.PlatformAssistant.dock.preview(values); } catch (_) {}
      if (values === undefined) return dockPreview();
      const next = {};
      if (values && ['tray', 'left', 'right'].includes(values.side)) next.side = values.side;
      if (values && typeof values.windowTray === 'boolean') next.windowTray = values.windowTray;
      try { if (Object.keys(next).length) localStorage.setItem(DOCK_PREVIEW_KEY, JSON.stringify(next)); else localStorage.removeItem(DOCK_PREVIEW_KEY); } catch (_) {}
      dockSideOverride = '';
      dockSettingsChanged('preview');
      return next;
    },
    /**
     * Where the docked column stands beside the page, or null: { side, left, right, width, gap, floating } in page
     * coordinates, where it is going (not part-way through a slide). Given an element, only a column beside the tab that
     * holds it. An app that sizes its layout by its own width takes this from the width it has, whether or not its current
     * layout was pushed aside (GP-570); `fm:assistant:dock-column` says when it changes.
     */
    column(element){
      const column = dockWindow?.column?.();
      if (!column || (element && !column.panel?.contains(element))) return null;
      const { panel, ...rest } = column;
      return rest;
    },
    /** An app changed what its page looks like (a header appeared, a map opened): place the column again. */
    refresh(){ dockWindow?.settle(); syncDockButton(); },
    syncButton:syncDockButton
  };
  /** A workspace with the assistant in it: layout options (side, content, chatWidth, resizable, widthKey, composer, chatOnSend, label) plus mountSurface's. */
  publicApi.mountWorkspace=(container,options={})=>{
    const {side,content,chatWidth,resizable,widthKey,composer,chatOnSend,label,className,...surfaceOptions}=options;
    const layout=createWorkspace(container,{side,content,chatWidth,resizable,widthKey,composer,chatOnSend,label,className});
    try{layout.mount(surfaceOptions);}catch(error){layout.destroy();throw error;}
    return layout;
  };
  window.PlatformAssistant = publicApi;
  window.dispatchEvent(new CustomEvent('fm:assistant:ready'));
})();
