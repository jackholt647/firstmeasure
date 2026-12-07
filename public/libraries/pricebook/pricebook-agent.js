/* libraries/pricebook/pricebook-agent.js
 * The price book agent (docs/architecture/flows.md, "The price book agent"): the assistant docked beside the price book
 * item, in Settings › Pricebook and on the Pricebook page. The person says how they figure a material ("this is how I
 * figure my starter", "3 bundles per square") and the agent sets the item's quantity formula, unit and order packaging
 * (published actions pricebook.item.read / pricebook.item.calculation.set). It never adds prices.
 *
 * The agent is the agentic flow player (libraries/flows/agentic.js) playing `flow_template/pricebook_agent` (config
 * library, about no record: the organization's one conversation about its price book), opened headless with no widgets
 * inside the price book's dock (FirstMatePricebook.mount's `options.dock`: its own rounded card to the right of the item
 * card, the same radius, padding and margin). With nothing on its content side the player's conversation fills the card.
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
    // The dock card is pb-ui's; this fills it: a one-line head naming the item the agent sees, the conversation under it.
    style.textContent = `
      .pba-dock{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;height:100%;gap:8px}
      .pba-head{display:flex;align-items:center;gap:8px;min-width:0;font:600 13px/1.3 inherit;color:#344054}
      .pba-head .pba-mark{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:999px;background:#fdecea;color:#d93025;font-size:12px;flex:0 0 auto}
      .pba-head .pba-title{flex:0 0 auto}
      .pba-head .pba-about{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:#667085}
      .pba-chat{position:relative;flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
      .pba-chat>.fmaf{flex:1 1 auto;min-height:0;height:100%;background:transparent;border:0;box-shadow:none;border-radius:0}
      .pba-state{padding:16px 4px;color:#667085;font-size:13px}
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
    dock.innerHTML = `
      <div class="pba-head"><span class="pba-mark" aria-hidden="true"><i class="fas fa-wand-magic-sparkles"></i></span><span class="pba-title">${esc(t('pricebook_agent_title', 'Assistant'))}</span><span class="pba-about" data-pba-about></span></div>
      <div class="pba-chat" data-pba-chat><div class="pba-state">${esc(t('pricebook_agent_loading', 'Opening…'))}</div></div>`;
    const about = dock.querySelector('[data-pba-about]');
    const chat = dock.querySelector('[data-pba-chat]');
    let active = null, handle = null, flow = null, closed = false;
    const describe = (item) => (item && clean(item.view) !== 'settings' ? clean(item.name) : item ? t('pricebook_agent_about_settings', 'Price book settings') : '');
    const setActive = (item) => {
      active = item && typeof item === 'object' ? { id:clean(item.id), name:clean(item.name), category:clean(item.category), view:clean(item.view) || 'item' } : null;
      const text = describe(active);
      about.textContent = text ? `· ${text}` : '';
      about.title = text;
    };
    setActive(null);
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

    function attach(mounted){
      handle = mounted || null;
      if (!active) { try { const item = handle?.activeItem?.(); if (item) setActive(item); } catch (_) {} }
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
      options:{ dock, onActiveItemChange:setActive },
      attach,
      get flow(){ return flow; },
      context,
      destroy(){
        if (closed) return;
        closed = true;
        try { flow?.close?.({ quiet:true }); } catch (_) {}
        flow = null; handle = null;
        dock.remove();
      }
    };
    return api;
  }

  root.FirstMatePricebookAgent = { prepare, available, FLOW_ID };
})(typeof window !== 'undefined' ? window : globalThis);
