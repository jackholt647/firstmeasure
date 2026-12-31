/* public/libraries/apps/crm/new-view.js
 * New view (GP-774, docs/architecture/crm.md "New view"): what is in the view's place until something is picked, and the
 * assistant beside it. Every idea is data (config library `crm_view_default`, use "idea"); the conversation is the
 * agentic flow `view_new`, played without a head or widgets of its own, because the view behind it is the widget. While
 * it is open it is the page's assistant: the top bar's button opens and folds it.
 *
 *   FirstMateCrmNewView.startersHtml({ ideas, kinds, look, L, term })      cards and kinds, `data-nv-idea`, `data-nv-kind`
 *   FirstMateCrmNewView.chat(host, { orgId, L, getContext, onView, onRoom })   { peek(), close() }, or null without the assistant
 */
(function(root){
  'use strict';
  if (root.FirstMateCrmNewView) return;
  const doc = root.document;
  const scriptSrc = doc?.currentScript?.src || '';
  const FLOW_ID = 'view_new';
  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));

  /** What a layout looks like, drawn small: rows, columns, a map. One colour, from the card. */
  const box = (x, y, w, h, o = .16, r = 3) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" opacity="${o}"/>`;
  const GLYPHS = {
    list: () => [0, 1, 2, 3].map((n) => box(8, 9 + n * 14, 8, 8, .5, 4) + box(22, 10 + n * 14, 62 - n % 2 * 16, 6, .3) + box(124, 10 + n * 14, 28, 6, n === 1 ? .7 : .16)).join(''),
    board: () => [[0, 3], [1, 2], [2, 3], [3, 1]].map(([n, cards]) => box(6 + n * 38, 6, 34, 4, .6, 2) + Array.from({ length:cards }, (_, k) => box(6 + n * 38, 14 + k * 16, 34, 13, n === 1 && !k ? .5 : .18)).join('')).join(''),
    tiles: () => [0, 1, 2, 3].map((n) => box(6 + n * 38, 6, 34, 30, n === 2 ? .5 : .2, 5) + box(6 + n * 38, 41, 24, 5, .4, 2) + box(6 + n * 38, 50, 16, 4, .16, 2)).join(''),
    calendar: () => Array.from({ length:15 }, (_, n) => box(6 + n % 5 * 30.4, 6 + Math.floor(n / 5) * 18, 27, 15, [2, 6, 8, 12].includes(n) ? .5 : .13)).join(''),
    overview: () => box(6, 6, 46, 20, .5, 5) + box(57, 6, 46, 20, .2, 5) + box(108, 6, 46, 20, .2, 5) + [12, 20, 15, 25, 18, 27].map((h, n) => box(12 + n * 14, 60 - h, 9, h, .3 + n * .06, 2)).join('') + box(98, 34, 56, 26, .16, 5),
    pipeline: () => [0, 1, 2, 3].map((n) => box(6 + n * 39, 14, 31, 36 - n * 5, .2 + n * .13, 5)).join('') + [0, 1, 2].map((n) => `<path d="M${37 + n * 39} 28h8" stroke="currentColor" stroke-width="1.6" opacity=".45"/>`).join(''),
    map: () => `<path d="M0 44C34 30 48 58 82 42S132 18 160 30M58 0C52 22 74 40 66 66M112 0c10 20-8 44 4 66" fill="none" stroke="currentColor" stroke-width="5" opacity=".12"/>${[[34, 22, .5], [78, 34, .8], [104, 14, .5], [128, 42, .5], [52, 48, .4]].map(([x, y, o]) => `<circle cx="${x}" cy="${y}" r="5" opacity="${o}"/>`).join('')}`,
    assistant: () => box(66, 8, 80, 14, .5, 7) + box(14, 28, 96, 28, .18, 8)
  };
  const picture = (layout) => `<svg viewBox="0 0 160 66" fill="currentColor" aria-hidden="true" focusable="false">${(GLYPHS[layout] || GLYPHS.list)()}</svg>`;

  function startersHtml({ ideas, kinds, L, term }){
    const card = (idea, n) => `<button type="button" class="crm-nv-idea" data-nv-idea="${esc(idea.id)}" style="--n:${n}">
        <span class="crm-nv-picture">${picture(text(idea.definition?.layout))}</span>
        <span class="crm-nv-name"><i class="fas ${esc(idea.definition?.icon || 'fa-list')}" aria-hidden="true"></i><b>${esc(idea.name)}</b></span></button>`;
    return `<div class="crm-nv">
        ${arr(ideas).length ? `<div class="crm-nv-ideas" role="group" aria-label="${esc(L('nv_ideas', 'Ideas'))}">${ideas.map(card).join('')}</div>` : ''}
        <div class="crm-nv-kinds" role="group" aria-label="${esc(L('nv_kinds', 'What it shows'))}">${arr(kinds).map((kind) => `<button type="button" class="crm-tap" data-nv-kind="${esc(kind.id)}"><i class="fas ${esc(kind.icon)}" aria-hidden="true"></i>${esc(term(kind.term, kind.label))}</button>`).join('')}</div>
      </div>`;
  }

  let loading = null;
  function player(){
    if (root.FirstMateAgenticFlow?.open) return Promise.resolve(root.FirstMateAgenticFlow);
    const version = root.__FM_APP_FILES?.versions?.['libraries/flows/agentic.js'];
    return loading ||= new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = new URL(`../../flows/agentic.js${version ? `?v=${encodeURIComponent(version)}` : ''}`, scriptSrc || root.location.href).href;
      script.onload = () => root.FirstMateAgenticFlow?.open ? resolve(root.FirstMateAgenticFlow) : reject(new Error('The agentic flow player did not load.'));
      script.onerror = () => { loading = null; reject(new Error('The agentic flow player did not load.')); };
      doc.head.append(script);
    });
  }
  const available = () => typeof root.PlatformAssistant?.mountSurface === 'function';

  /** The conversation beside the view: a column at its left, on a phone a sheet under it that makes way when a view is drawn. */
  function chat(host, { orgId, L, getContext, onView, onRoom }){
    if (!available()) return null;
    const el = doc.createElement('aside');
    el.className = 'crm-nv-chat is-start'; el.setAttribute('aria-label', L('nv_assistant', 'Assistant'));
    el.innerHTML = '<button type="button" class="crm-nv-grab" aria-expanded="true"></button><div class="crm-nv-talk"></div>';
    const talk = el.querySelector('.crm-nv-talk'), grab = el.querySelector('.crm-nv-grab');
    grab.setAttribute('aria-label', L('nv_conversation', 'Conversation'));
    host.append(el);
    let flow = null, closed = false, open = true, release = null;
    const sync = () => { el.classList.toggle('in', open && !closed); onRoom(open && !closed); try { root.PlatformAssistant?.dock?.syncButton?.(); } catch { /* no top bar */ } };
    const setOpen = (on) => { open = on; sync(); };
    // On a phone it starts small, with what it could be asked: the ideas get the room until someone types.
    const size = (tall) => { if (tall) el.classList.remove('is-start'); host.classList.toggle('crm-chat-peek', !tall); el.classList.toggle('is-peek', !tall); grab.setAttribute('aria-expanded', String(tall)); };
    size(false);
    // Its first frame is off to the side, so it slides in.
    void el.offsetWidth; requestAnimationFrame(sync);
    release = root.PlatformAssistant.dock?.host?.(el, { tray:true, isOpen:() => open && !closed, toggle:() => setOpen(!open), setSide:() => {} }) || null;
    grab.addEventListener('click', () => size(el.classList.contains('is-peek')));
    // A tap in the message box makes room for the conversation; the box taking the focus by itself would open the keyboard over the ideas.
    let tapped = 0;
    talk.addEventListener('pointerdown', () => { tapped = Date.now(); }, true);
    talk.addEventListener('focusin', (event) => {
      if (!event.target.matches('textarea, input, [contenteditable="true"]')) return;
      if (Date.now() - tapped < 1200) size(true); else if (root.matchMedia?.('(max-width: 820px)').matches) event.target.blur();
    });
    const shown = (message) => { for (const render of arr(message?.data?.renders)) if (render?.type === 'crm_view') onView(render); };
    const off = () => { if (closed) return; api.close(); };
    player().then((agentic) => {
      if (closed) return;
      flow = agentic.open(talk, {
        orgId:() => orgId, flowId:FLOW_ID, title:L('new_view', 'New view'), reopen:true, header:false, phone:false, themed:true,
        style:{ chat_side:'right', chat_width:100 }, widgets:{}, getContext:() => ({ crm:getContext() }),
        onTurn:(phase) => { if (phase === 'sent') { el.classList.remove('is-picked', 'is-start'); host.classList.remove('crm-chat-picked'); onView(null); } }, onReply:shown,
        // Without the flow (it is off, or could not open) the ideas are enough.
        onError:off
      });
    }, off);
    const api = {
      element: el,
      /** A phone shows the view that was just drawn; the conversation keeps its last line and the message box. */
      peek: () => size(false),
      /** An idea was picked instead of asked for: the questions it opened with no longer fit. */
      picked: () => { el.classList.remove('is-start'); el.classList.add('is-picked'); host.classList.add('crm-chat-picked'); },
      close(){
        if (closed) return;
        closed = true; sync(); host.classList.remove('crm-chat-peek', 'crm-chat-picked');
        try { release?.(); } catch { /* already gone */ }
        const done = () => { try { flow?.close?.({ quiet:true }); } catch { /* already gone */ } flow = null; el.remove(); };
        if (root.matchMedia?.('(prefers-reduced-motion: reduce)').matches) done(); else setTimeout(done, 320);
      }
    };
    return api;
  }

  root.FirstMateCrmNewView = { startersHtml, chat, FLOW_ID };
})(typeof window === 'object' ? window : globalThis);
