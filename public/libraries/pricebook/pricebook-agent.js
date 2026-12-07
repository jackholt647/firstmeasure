/* libraries/pricebook/pricebook-agent.js
 * The price book agent (docs/architecture/flows.md, "The price book agent"): the assistant docked beside the price book
 * item, in Settings › Pricebook and on the Pricebook page. The person says how they figure a material ("this is how I
 * figure my starter", "3 bundles per square") and the agent sets the item's quantity formula, unit and order packaging
 * (published actions pricebook.item.read / pricebook.item.calculation.set). It never adds prices.
 *
 * The agent is the agentic flow player (libraries/flows/agentic.js) playing `flow_template/pricebook_agent` (config
 * library, about no record: the organization's one conversation about its price book), opened headless with no widgets
 * inside the price book's dock (FirstMatePricebook.mount's `options.dock`: its own rounded card to the right of the item
 * card, with a drag bar on its left edge). With nothing on its content side the player's conversation fills the card,
 * with no head and no padding of the player's own (GP-596).
 *
 * It is the assistant on this page, not a second one (GP-596): the dock registers as the global assistant's dock host
 * (PlatformAssistant.dock.host, as Stats and the agentic document viewer do), so the top bar's assistant button opens and
 * folds this conversation while the price book is open, and the docked column does not open beside it. Folded, the dock
 * leaves no rail (`dockRail: false`): the top bar button brings it back.
 *
 *   const agent = FirstMatePricebookAgent.prepare({ orgId });   // null: no assistant, or too narrow (the price book alone)
 *   const handle = FirstMatePricebook.mount(host, { ...options, ...agent?.options });
 *   agent?.attach(handle);   // opens the conversation in the dock; agent.destroy() when the host goes
 *
 * The page context names the open item (`pricebook_view`, `pricebook_item_id`, `_name`, `_category`: plain values), from `onActiveItemChange` and the
 * handle's `activeItem()`; after each reply the price book reads its state again and draws (loadState(true), refresh()).
 * Only with the assistant (apps.assistant); a phone (900px and under, the player's own phone width) gets no dock: the
 * price book is unchanged there.
 */
(function(root){
  'use strict';

  const scriptSrc = document.currentScript?.src || `${location.origin}/libraries/pricebook/pricebook-agent.js`;
  // The agentic flow player, the version the assistant and Operations settings load.
  const agenticUrl = new URL('../flows/agentic.js?v=20261201-gp440', scriptSrc).href;
  const FLOW_ID = 'pricebook_agent';
  const t = (key, fallback) => root.PlatformLanguage?.text?.('pricebook', key, fallback) ?? fallback;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();

  function flag(group, name){
    const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
    if (!flags?.current?.()) return false;
    return flags.has?.(group, name) === true || flags.value?.(group, name, false) === true;
  }
  const narrow = () => !!root.matchMedia?.('(max-width: 900px)').matches;
  function available(){ return flag('apps', 'assistant') && typeof root.PlatformAssistant?.mountSurface === 'function' && !narrow(); }

  let loading = null;
  function player(){
    if (root.FirstMateAgenticFlow?.open) return Promise.resolve(root.FirstMateAgenticFlow);
    return loading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = agenticUrl;
      script.onload = () => (root.FirstMateAgenticFlow?.open ? resolve(root.FirstMateAgenticFlow) : reject(new Error('The agentic flow player did not load.')));
      script.onerror = () => { loading = null; reject(new Error('The agentic flow player did not load.')); };
      document.head.append(script);
    });
  }

  let styled = false;
  function injectStyles(){
    if (styled) return;
    styled = true;
    const style = document.createElement('style');
    style.dataset.pricebookAgent = '';
    // The dock card is pb-ui's; the conversation fills it edge to edge. The player's workspace pads its conversation for a
    // content pane beside it (32px toward it, 46px beside the composer); here there is none, so the dock keeps only its own.
    style.textContent = `
      .pba-dock{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;height:100%}
      .pba-chat{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
      .pba-chat>.fmaf{flex:1 1 auto;min-height:0;height:100%;background:transparent;border:0;box-shadow:none;border-radius:0}
      .pba-chat .fmaf-ws[data-side] .fma-ws-agent{padding:0}
      .pba-chat .fmaf-ws[data-side] .fmaf-replies-slot{padding:0 0 8px}
      .pba-chat .fmaf-ws[data-side] .fma-ws-compose{padding:0}
      .pba-state{padding:16px 10px;color:#667085;font-size:13px}
      .pba-chat .fma-msgs{overflow-x:hidden;scrollbar-width:thin}
    `;
    document.head.append(style);
  }

  /**
   * The dock and the mount options for one price book mount, or null when the price book stays as it is. `orgId`: a
   * string or a function answering one.
   */
  function prepare({ orgId } = {}){
    if (!available()) return null;
    injectStyles();
    const orgOf = () => clean(typeof orgId === 'function' ? orgId() : orgId) || clean(root.__APP?.userOrgId || root.__APP?.orgId);
    const dock = document.createElement('div');
    dock.className = 'pba-dock';
    dock.dataset.pricebookAgent = '';
    dock.innerHTML = `<div class="pba-chat" data-pba-chat><div class="pba-state">${esc(t('pricebook_agent_loading', 'Opening…'))}</div></div>`;
    const chat = dock.querySelector('[data-pba-chat]');
    let active = null, handle = null, flow = null, closed = false, releaseHost = null;
    const setActive = (item) => {
      active = item && typeof item === 'object' ? { id:clean(item.id), name:clean(item.name), category:clean(item.category), view:clean(item.view) || 'item' } : null;
    };
    // The person's open item, as the agent's page context (ui_context): "this one" is it.
    const context = () => {
      const item = active || (() => { try { return handle?.activeItem?.() || root.FirstMatePricebook?.activeItem?.() || null; } catch (_) { return null; } })();
      // Plain values only: the assistant's ui_context takes scalars beside its known keys (an object drops the context).
      if (!item) return { pricebook_view:'list' };
      const view = clean(item.view) === 'settings' ? 'settings' : 'item';
      return view === 'settings' ? { pricebook_view:view } : { pricebook_view:view, pricebook_item_id:clean(item.id), pricebook_item_name:clean(item.name), pricebook_item_category:clean(item.category) };
    };
    // After each reply the price book reads what the agent may have changed and draws it again.
    let reloading = null;
    const reload = () => {
      if (closed || reloading) return reloading;
      const book = root.FirstMatePricebook;
      reloading = Promise.resolve(book?.loadState?.(true)).catch(() => null).then(() => { reloading = null; if (!closed) { try { handle?.refresh?.(); } catch (error) { console.warn('[pricebook-agent] refresh failed', error); } } });
      return reloading;
    };
    const unavailable = () => { if (!closed) chat.innerHTML = `<div class="pba-state">${esc(t('pricebook_agent_unavailable', 'The assistant could not open here.'))}</div>`; };

    // The top bar's assistant button is this dock while the price book is open (GP-596): it opens and folds it, and the
    // global docked column stays out of the way. `tray`: the same with the assistant in its window (platform.assistant_side
    // "tray"), so the page never shows two assistants.
    const syncButton = () => { try { root.PlatformAssistant?.dock?.syncButton?.(); } catch (_) {} };
    function host(){
      releaseHost?.();
      releaseHost = root.PlatformAssistant?.dock?.host?.(dock, {
        tray:true,
        isOpen:() => !!handle?.dock?.isOpen?.(),
        // A price book from before handle.dock (a cached older copy) still folds through its own button.
        toggle:() => { if (handle?.dock?.setOpen) handle.dock.setOpen(!handle.dock.isOpen()); else dock.closest('.pb-dock')?.querySelector('.pb-dock-toggle')?.click(); },
        setSide:() => {}
      }) || null;
    }

    function attach(mounted){
      handle = mounted || null;
      if (!active) { try { const item = handle?.activeItem?.(); if (item) setActive(item); } catch (_) {} }
      host();
      player().then((agentic) => {
        if (closed) return;
        chat.replaceChildren();
        try {
          flow = agentic.open(chat, {
            orgId:orgOf,
            flowId:FLOW_ID,
            title:t('pricebook_agent_flow_title', 'Price book'),
            // The dock is the agent's card: no header of the player's own, the conversation alone (nothing on its other side).
            header:false,
            phone:false,
            style:{ chat_side:'right', chat_width:100 },
            widgets:{},
            files:[{ label:'Price book agent', path:'public/libraries/pricebook/pricebook-agent.js' }],
            getContext:context,
            onReply:() => { reload(); }
          });
        } catch (error) { console.warn('[pricebook-agent] the agent could not open', error); unavailable(); }
      }, (error) => { console.warn('[pricebook-agent] the agent could not open', error); unavailable(); });
      return api;
    }

    const api = {
      dock,
      options:{
        dock,
        dockRail:false,
        dockHideLabel:root.PlatformLanguage?.text?.('settings', 'pb_dock_hide_assistant', 'Hide assistant') ?? 'Hide assistant',
        dockShowLabel:root.PlatformLanguage?.text?.('settings', 'pb_dock_show_assistant', 'Show assistant') ?? 'Show assistant',
        onActiveItemChange:setActive,
        onDockChange:syncButton
      },
      attach,
      get flow(){ return flow; },
      context,
      destroy(){
        if (closed) return;
        closed = true;
        try { flow?.close?.({ quiet:true }); } catch (_) {}
        try { releaseHost?.(); } catch (_) {}
        flow = null; handle = null; releaseHost = null;
        dock.remove();
      }
    };
    return api;
  }

  root.FirstMatePricebookAgent = { prepare, available, FLOW_ID };
})(typeof window !== 'undefined' ? window : globalThis);
