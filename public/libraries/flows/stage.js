/* libraries/flows/stage.js
 * The stage (docs/architecture/flows.md, "Layouts"): what a workflow's steps look like, once, for everything that shows
 * them: a call and a staff workflow (styles/stage.js), a document's questions (doc-workflow/firstmate-doc-workflow.js)
 * and the editor (flows/workflow-canvas.js). It owns the cards, the way between them and the look of plain words; who
 * uses it puts the questions in the cards.
 *
 *   const deck = FirstMateStage.deck(host, { layout, editing, onPick(id), number(card) })
 *   deck.set([{ id, title, state: 'done' | 'now' | 'next', el }], { now, still })   // el is the card's own element
 *   deck.go(id, { still, from: 'end' })   deck.look()   deck.root   deck.destroy()
 *
 * Layouts: `cards` (every step a card in one long scroll, the one before and the one after in sight), `pages` (one card
 * at a time), `long` (one sheet, every step on it), `focus` (one question at a time, large).
 */
(function(){
  const root = window;
  if (root.FirstMateStage) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (m) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[m]));
  const clean = (value) => String(value ?? '').trim();
  const L = (key, fallback, values) => root.PlatformLanguage?.text?.('flows', `st_${key}`, fallback, values) ?? String(fallback).replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion:reduce)').matches;
  const LAYOUTS = ['cards', 'pages', 'long', 'focus'];

  const css = `
.fms{--fms-card:720px;--fms-in:26px;position:relative;box-sizing:border-box;width:100%;height:100%;min-height:min(420px,62dvh);max-height:var(--fms-max,min(74dvh,820px));display:flex;flex-direction:column;overflow:hidden;color:var(--fm-text,#101828);font-size:15px;background:var(--fms-ground,var(--fm-surface-2,#f8fafc));border-radius:inherit;container:fms/inline-size}
.fms[data-fill]{max-height:none;min-height:0}
.fms *{box-sizing:border-box}
.fms-view{flex:1;min-height:0;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:transparent transparent;outline:none}
.fms-view:hover{scrollbar-color:var(--fm-border-strong,#d0d5dd) transparent}
.fms[data-layout=cards] .fms-view{-webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 var(--fms-fade-top,0px),#000 calc(100% - var(--fms-fade-end,56px)),transparent 100%);mask-image:linear-gradient(to bottom,transparent 0,#000 var(--fms-fade-top,0px),#000 calc(100% - var(--fms-fade-end,56px)),transparent 100%)}
.fms-track{display:flex;flex-direction:column;align-items:center;padding:28px 24px 0 64px;min-width:0}
.fms-end{flex:none;width:1px}
.fms-card{position:relative;width:min(var(--fms-card),100%);flex:none;background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);border-radius:18px;box-shadow:0 1px 3px rgba(16,24,40,.05);padding:22px var(--fms-in) 20px;transition:opacity .35s ease,box-shadow .3s ease,border-color .3s ease;scroll-margin:96px}
.fms-card[data-state=now]{border-color:var(--fm-border-strong,#d0d5dd);box-shadow:0 14px 38px rgba(16,24,40,.11),0 2px 6px rgba(16,24,40,.05)}
.fms-card:is([data-state=done],[data-state=next]){opacity:.62}
.fms-card[data-pick]{cursor:pointer}
.fms-card[data-pick]:hover,.fms-card[data-pick]:focus-visible{opacity:.95;border-color:var(--fm-border-strong,#d0d5dd);outline:none}
.fms-card[data-pick]>.fms-body{pointer-events:none}
.fms[data-editing] .fms-card:is([data-state=done],[data-state=next]){opacity:.7}.fms[data-editing] .fms-card:is(:hover,:focus-within){opacity:1}
.fms-num{position:absolute;right:calc(100% + 12px);top:22px;width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font-size:12.5px;font-weight:900;color:var(--fm-text-3,#667085);background:var(--fm-surface,#fff);border:1px solid var(--fm-border,#e4e7ec);transition:background .3s,color .3s,border-color .3s}
.fms-card[data-state=now]>.fms-num{color:var(--on-primary,#fff);background:var(--primary,#d93025);border-color:var(--primary,#d93025)}
.fms-card[data-state=done]>.fms-num{color:var(--fm-success,#067647);background:var(--fm-success-soft,#ecfdf3);border-color:var(--fm-success-line,#abefc6)}
.fms-gap{position:relative;flex:none;width:min(var(--fms-card),100%);height:38px;display:grid;place-items:center}
.fms-gap::before{content:"";position:absolute;inset:0 auto 0 50%;border-left:2px dashed var(--fm-border-strong,#d0d5dd)}
.fms-title{margin:0 0 14px;font-size:20px;font-weight:900;letter-spacing:-.012em;line-height:1.28;text-wrap:balance;overflow-wrap:anywhere}
.fms-title:last-child{margin-bottom:0}
.fms-lines{display:flex;flex-direction:column;gap:15px;min-width:0}
/* Lines of half or a third of a row share it where there is room. */
.fms [data-rows]{display:grid!important;grid-template-columns:repeat(6,minmax(0,1fr));align-items:start;column-gap:16px}
.fms [data-rows]>*{display:block;grid-column:1/-1;min-width:0}.fms [data-rows]>:is([data-later],[hidden],.fmf-b:empty){display:none}
.fms [data-rows]>[data-width=half]{grid-column:span 3}.fms [data-rows]>[data-width=third]{grid-column:span 2}
@container (max-width:560px){.fms [data-rows]>[data-width]{grid-column:1/-1}}
.fms-return{position:absolute;left:50%;bottom:14px;transform:translate(-50%,14px);opacity:0;pointer-events:none;display:inline-flex;align-items:center;gap:7px;height:36px;padding:0 15px;border:0;border-radius:999px;background:var(--fm-text,#101828);color:var(--fm-surface,#fff);font:inherit;font-size:13px;font-weight:800;cursor:pointer;box-shadow:var(--fm-shadow,0 10px 30px rgba(0,0,0,.18));transition:opacity .2s,transform .2s;z-index:3}
.fms-return[data-on]{opacity:1;transform:translate(-50%,0);pointer-events:auto}
/* Words, the same in the editor, the preview and a run. */
.fms-say{margin:0;font-size:16px;font-weight:500;line-height:1.55;color:var(--fm-text-2,#344054);white-space:pre-wrap;overflow-wrap:anywhere}
.fms[data-kind=call] .fms-say{font-size:17px;font-weight:600;color:var(--fm-text,#101828);border-left:3px solid var(--primary,#d93025);padding-left:14px}
.fms[data-kind=call] .fms-say::before{content:attr(data-say);display:block;font-size:10.5px;font-weight:900;letter-spacing:.07em;text-transform:uppercase;color:var(--primary-readable,var(--primary,#d93025));margin-bottom:3px}
.fms[data-kind=call][data-plain] .fms-say::before{content:none}
.fms-h{margin:2px 0 -5px;font-size:16.5px;font-weight:850;letter-spacing:-.005em;line-height:1.35;overflow-wrap:anywhere}
.fms-note{margin:0;display:flex;gap:9px;align-items:flex-start;padding:10px 13px;border-radius:12px;background:var(--fm-surface-2,#f8fafc);font-size:13.5px;font-weight:600;line-height:1.5;color:var(--fm-text-3,#667085);white-space:pre-wrap;overflow-wrap:anywhere}
.fms-note>i{margin-top:3px;color:var(--fm-text-4,#98a2b3)}
.fms-img{display:block;max-width:100%;max-height:340px;border-radius:13px;object-fit:cover}
.fms-hr{height:1px;border:0;margin:3px 0;background:var(--fm-border,#e4e7ec)}
.fms-q{display:flex;flex-direction:column;gap:7px;min-width:0}
.fms-q>b{font-size:14px;font-weight:800;line-height:1.35;color:var(--fm-text-2,#344054);overflow-wrap:anywhere}
.fms-q>span:not(.fms-ways){font-size:15.5px;font-weight:650;color:var(--fm-text,#101828);white-space:pre-wrap;overflow-wrap:anywhere}
.fms-q>i{display:block;height:44px;border:1.5px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-surface,#fff)}
.fms-ways{display:flex;flex-wrap:wrap;gap:9px}
/* An answer to pick: a button the size of a thumb. The one picked is filled, and the way on follows it. */
.fms-way{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;max-width:100%;padding:9px 17px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:14.5px;font-weight:750;line-height:1.3;text-align:left;cursor:pointer;transition:background .16s,border-color .16s,color .16s,transform .12s,box-shadow .16s;overflow-wrap:anywhere}
@media (hover:hover){.fms-way:hover{border-color:var(--primary,#d93025);box-shadow:0 3px 10px rgba(16,24,40,.08)}}
.fms-way:active{transform:scale(.98)}
.fms [data-look=cards],.fmf[data-style=stage] .fmf-field [data-look=cards]{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr))}
.fms [data-look=cards]>:is(.fms-way,.fmf-option){justify-content:flex-start;gap:12px;min-height:62px;padding:12px 15px;border-radius:14px;text-align:left}
.fms [data-look=list],.fmf[data-style=stage] .fmf-field [data-look=list]{display:flex;flex-direction:column;align-items:stretch;gap:7px}
.fms [data-look=list]>:is(.fms-way,.fmf-option){justify-content:flex-start;text-align:left}
.fms :is(.fms-way:not(.wfc-more-way),.fmf-option)>i:not(.fa-arrow-right,.fa-flag-checkered){flex:none;width:20px;text-align:center;font-size:16px;color:var(--primary-readable,var(--primary,#d93025))}
.fms :is([data-chosen=true],[aria-pressed=true])>i{color:inherit!important}
.fms :is(.fms-way,.fmf-option) small{display:block;margin-top:2px;font-size:12.5px;font-weight:550;line-height:1.35;opacity:.78}
.fms .fmf-option{display:inline-flex;align-items:center;gap:9px}.fms .fmf-option-l{min-width:0}.fms i.fmf-option-x{display:inline-block}
.fms :is(.fms-way,.fmf-option)>img{display:block;flex:none;width:44px;height:44px;border-radius:9px;object-fit:cover}
.fms .fmf-about{display:block;margin-top:-3px;font-size:13px;font-weight:550;line-height:1.45;color:var(--fm-text-3,#667085)}
.fms-way:is([aria-pressed=true],[data-chosen=true]){background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fms-foot{display:flex;align-items:center;gap:9px;flex-wrap:wrap;margin-top:20px;padding-top:16px;border-top:1px solid var(--fm-border,#e4e7ec)}
.fms-foot:empty{display:none}
.fms-foot>.fms-push{margin-left:auto}
.fms-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 18px;border:1.5px solid var(--fm-border-strong,#d0d5dd);border-radius:12px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);font:inherit;font-size:14.5px;font-weight:800;cursor:pointer;transition:filter .15s,transform .12s,background .15s}
.fms-btn:active{transform:scale(.98)}
.fms-btn.quiet{border-color:transparent;background:transparent;padding:0 12px}
@media (hover:hover){.fms-btn.quiet:hover{background:var(--fm-hover,rgba(16,24,40,.05))}}
.fms-btn.primary{background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
.fms-btn[disabled]{opacity:.5;cursor:default}
.fms :is(.fms-btn,.fms-way,.fms-return):focus-visible{outline:3px solid rgba(var(--primary-rgb,217,48,37),.32);outline-offset:2px}
.fms-err{flex:1 1 100%;margin:0;color:var(--fm-danger,#b42318);font-size:13.5px;font-weight:750;line-height:1.4}
.fms-flag{display:inline-flex;align-items:center;gap:8px;min-height:34px;padding:0 14px;border-radius:999px;font-size:13.5px;font-weight:850;color:#fff;background:#667085}
/* Page by page: one card, the bar above it says how far along. */
.fms-bar{flex:none;display:flex;gap:6px;justify-content:center;padding:18px 24px 0}
.fms-bar i{flex:0 1 46px;height:5px;border-radius:999px;background:var(--fm-border,#e4e7ec);transition:background .3s}
.fms-bar i[data-on]{background:var(--primary,#d93025)}
.fms:is([data-layout=pages],[data-layout=focus]) .fms-track{padding:24px 24px 0;min-height:100%}
.fms:is([data-layout=pages],[data-layout=focus]) :is(.fms-gap,.fms-num,.fms-card:not([data-state=now])){display:none}
.fms[data-layout=pages] .fms-track::before,.fms[data-layout=focus] .fms-track::before{content:"";flex:0 1 11%}
/* One long page: the steps are parts of one sheet. */
.fms[data-layout=long] .fms-track{padding:28px 24px 0}
.fms[data-layout=long] .fms-gap{display:none}
.fms[data-layout=long] .fms-num{display:none}
.fms[data-layout=long] .fms-card{border-radius:0;border-width:0 1px;border-color:var(--fm-border,#e4e7ec);box-shadow:none;opacity:1;padding-block:24px 20px}
/* A step that is only likely is fainter in every layout: it is there to look at. */
.fms .fms-card.fms-card[data-maybe]{opacity:.42}
.fms[data-layout=long] .fms-card+.fms-gap+.fms-card::before{content:"";position:absolute;left:var(--fms-in);right:var(--fms-in);top:0;height:1px;background:var(--fm-border,#e4e7ec)}
.fms[data-layout=long] .fms-card[data-first]{border-top-width:1px;border-radius:18px 18px 0 0}
.fms[data-layout=long] .fms-card[data-last]{border-bottom-width:1px;border-bottom-left-radius:18px;border-bottom-right-radius:18px}
/* One question at a time: nothing but it. */
.fms[data-layout=focus]{--fms-card:640px;background:var(--fms-ground,var(--fm-surface,#fff))}
.fms[data-layout=focus] .fms-card{border-color:transparent;box-shadow:none;background:transparent;padding-inline:4px}
.fms[data-layout=focus] .fms-title{font-size:14px;font-weight:800;color:var(--fm-text-3,#667085);letter-spacing:0;margin-bottom:18px}
.fms[data-layout=focus] .fms-say{font-size:23px;line-height:1.42;font-weight:650;color:var(--fm-text,#101828)}
.fms[data-layout=focus] .fms-foot{border-top:0;margin-top:26px;padding-top:0}
.fms[data-layout=focus] [data-later]{display:none!important}
@container fms (max-width:640px){
  .fms-track{padding:18px 12px 0}
  .fms:is([data-layout=pages],[data-layout=focus],[data-layout=long]) .fms-track{padding:16px 12px 0}
  .fms-card{--fms-in:17px;padding-block:18px 16px;border-radius:16px}
  .fms-num{right:auto;left:var(--fms-in);top:16px;width:26px;height:26px;font-size:12px}
  .fms[data-layout=cards] .fms-title{padding-left:36px}
  .fms-card:not(:has(.fms-title))>.fms-num{display:none}
  .fms-title{font-size:18.5px}
  .fms-gap{height:26px}
  .fms-foot>.fms-btn.primary{flex:1 1 auto}
  .fms[data-layout=focus] .fms-say{font-size:20px}
}
@media (max-width:640px){.fms :is(input:not([type=checkbox],[type=radio]),textarea,select){font-size:16px!important}}
@media (prefers-reduced-motion:reduce){.fms *{transition:none!important}}
`;
  function ensureStyles(){
    if (document.getElementById('fm-stage-css')) return;
    const style = document.createElement('style'); style.id = 'fm-stage-css'; style.textContent = css; document.head.appendChild(style);
  }

  /** Moves a scroller to `to` the way a card slides into place: quick off the mark, soft at the end. One at a time per scroller. */
  function glide(view, to, still){
    const max = view.scrollHeight - view.clientHeight, end = Math.max(0, Math.min(Math.round(to), max)), from = view.scrollTop, by = end - from;
    cancelAnimationFrame(view._glide || 0); view._glideTo = end;
    if (still || calm() || Math.abs(by) < 2 || document.hidden) { view.scrollTop = end; view._glide = 0; return Promise.resolve(); }
    return new Promise((resolve) => {
      const began = performance.now(), length = Math.min(620, 340 + Math.abs(by) * .28);
      const step = (time) => {
        const t = Math.min(1, Math.max(0, (time - began) / length)), eased = 1 - Math.pow(1 - t, 4);
        view.scrollTop = from + by * eased;
        if (t < 1) view._glide = requestAnimationFrame(step); else { view._glide = 0; resolve(); }
      };
      view._glide = requestAnimationFrame(step);
    });
  }

  function deck(host, options = {}){
    ensureStyles();
    const layout = LAYOUTS.includes(options.layout) ? options.layout : 'cards', box = document.createElement('div');
    box.className = 'fms'; box.dataset.layout = layout; box.dataset.kind = options.kind || 'workflow';
    if (options.editing) box.dataset.editing = '';
    box.innerHTML = `${layout === 'pages' || layout === 'focus' ? '<div class="fms-bar" aria-hidden="true"></div>' : ''}<div class="fms-view" tabindex="-1"><div class="fms-track"><div class="fms-end"></div></div></div>${options.editing ? '' : `<button type="button" class="fms-return" tabindex="-1"><i class="fas fa-arrow-down" aria-hidden="true"></i><span>${esc(L('back_to_now', 'Back to where you are'))}</span></button>`}`;
    host.append(box);
    // A host with a height of its own is filled; one that grows with what is in it gets a stage of a sensible size.
    const probe = document.createElement('div'); probe.style.cssText = 'height:100%;width:1px;position:static'; box.style.display = 'none'; host.append(probe);
    const bounded = options.fill === true || (options.fill !== false && probe.offsetHeight > 120); probe.remove(); box.style.display = '';
    if (bounded) box.dataset.fill = '';
    const view = box.querySelector('.fms-view'), track = box.querySelector('.fms-track'), end = box.querySelector('.fms-end'), back = box.querySelector('.fms-return'), bar = box.querySelector('.fms-bar');
    const cards = new Map();
    let list = [], now = '', alive = true;

    const cardOf = (id) => cards.get(id)?.node || null;
    /** Where a card stands when it is the one on screen: a little under the top, the end of the one before it above. */
    function restOf(node){
      if (layout === 'pages' || layout === 'focus') return 0;
      const first = list[0]?.id === node.dataset.card, room = view.clientHeight, most = layout === 'long' ? 20 : Math.min(108, Math.max(44, room * .19));
      // A card that would only just not fit gives up some of the one before it, so its buttons are clear of the fade.
      const peek = Math.max(12, Math.min(most, room - node.offsetHeight - 62));
      return first ? 0 : node.offsetTop - peek;
    }
    /** The last card can stand where every other one does, too: there is room under it. */
    function room(){
      const node = cardOf(list[list.length - 1]?.id); if (!node) return;
      if (layout !== 'cards') { end.style.height = '28px'; return; }
      const rest = list.length > 1 ? node.offsetTop - restOf(node) : 28, need = Math.max(56, view.clientHeight - rest - node.offsetHeight);
      const value = `${Math.round(need)}px`; if (end.style.height !== value) end.style.height = value;
    }
    function fade(){
      // The top fades over what is behind the card a run is on, never over its own first line.
      const on = layout === 'cards' && cardOf(now), top = on ? on.offsetTop - view.scrollTop : 64, value = view.scrollTop > 6 ? `${top < -8 ? 40 : Math.round(Math.max(0, Math.min(64, top)) / 4) * 4}px` : '0px'; if (box._fade !== value) { box._fade = value; box.style.setProperty('--fms-fade-top', value); }
      // The card a run is on ends just inside the view: its buttons are there, so nothing fades over them.
      const node = layout === 'cards' && cardOf(now), foot = node ? node.offsetTop + node.offsetHeight - view.scrollTop : 0, end_ = node && foot > view.clientHeight - 62 && foot <= view.clientHeight + 4 ? '0px' : '56px';
      if (box._fadeEnd !== end_) { box._fadeEnd = end_; box.style.setProperty('--fms-fade-end', end_); }
    }
    /** Whether the card a run is on has been scrolled away from. */
    function away(){
      if (!back || layout === 'pages' || layout === 'focus') return;
      const node = cardOf(now); if (!node) return;
      const top = node.offsetTop - view.scrollTop, off = top > view.clientHeight - 70 || top + node.offsetHeight < 70;
      back.toggleAttribute('data-on', off); back.tabIndex = off ? 0 : -1;
      back.firstElementChild.className = `fas ${top > 0 ? 'fa-arrow-down' : 'fa-arrow-up'}`;
    }
    const onScroll = () => { fade(); if (!view._glide) away(); options.onScroll?.(); };
    view.addEventListener('scroll', onScroll, { passive: true });
    // A person's own hand always wins over a slide.
    const stop = () => { if (view._glide) { cancelAnimationFrame(view._glide); view._glide = 0; } };
    view.addEventListener('wheel', stop, { passive: true }); view.addEventListener('touchstart', stop, { passive: true });
    back?.addEventListener('click', () => go(now));
    const pick = (event) => {
      const node = event.target.closest?.('.fms-card[data-pick]');
      if (!node || node.closest('.fms') !== box || (event.type === 'keydown' && (event.target !== node || !['Enter', ' '].includes(event.key)))) return;
      event.preventDefault(); options.onPick?.(node.dataset.card);
    };
    box.addEventListener('click', pick); box.addEventListener('keydown', pick);

    /** Draws these cards: the ones already there stay where they are, so nothing on them is lost or flickers. */
    function set(next, { now: at = now, still = false, hold = false, from } = {}){
      const ids = new Set(next.map((card) => card.id)), was = now, fresh = !list.length;
      for (const [id, entry] of cards) if (!ids.has(id)) { entry.node.remove(); entry.gap?.remove(); cards.delete(id); }
      list = next; now = at;
      let before = null;
      next.forEach((card, index) => {
        let entry = cards.get(card.id);
        if (!entry) {
          const node = document.createElement('section');
          node.className = 'fms-card'; node.dataset.card = card.id;
          node.innerHTML = '<span class="fms-num" aria-hidden="true"></span><div class="fms-body"></div>';
          entry = { node, gap: null, el: null }; cards.set(card.id, entry);
          if (!fresh && !still && !calm() && layout !== 'pages') node.animate?.([{ transform: 'translateY(26px)' }, { transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.2,.8,.2,1)' });
        }
        const node = entry.node, state = card.state || (card.id === at ? 'now' : 'next');
        if (index && !entry.gap) { entry.gap = document.createElement('div'); entry.gap.className = 'fms-gap'; }
        if (!index && entry.gap) { entry.gap.remove(); entry.gap = null; }
        const want = before ? before.nextSibling : track.firstChild;
        if (entry.gap) { if (want !== entry.gap) track.insertBefore(entry.gap, want); if (entry.gap.nextSibling !== node) track.insertBefore(node, entry.gap.nextSibling); }
        else if (want !== node) track.insertBefore(node, want);
        before = node;
        if (node.dataset.state !== state) node.dataset.state = state;
        node.toggleAttribute('data-maybe', !!card.maybe); node.toggleAttribute('data-first', !index); node.toggleAttribute('data-last', index === next.length - 1);
        const picks = !!card.pick; if (node.hasAttribute('data-pick') !== picks) { node.toggleAttribute('data-pick', picks); if (picks) { node.tabIndex = 0; node.setAttribute('role', 'button'); } else { node.removeAttribute('tabindex'); node.removeAttribute('role'); } }
        if (picks) node.setAttribute('aria-label', L('go_to', 'Go to {step}', { step: card.title || card.n || index + 1 }));  else node.removeAttribute('aria-label');
        const mark = node.firstElementChild, number = state === 'done' && !options.editing ? '<i class="fas fa-check"></i>' : esc(card.n ?? index + 1);
        if (mark._html !== number) { mark._html = number; mark.innerHTML = number; }
        if (entry.el !== card.el) { entry.el = card.el; node.lastElementChild.replaceChildren(card.el); }
      });
      if (track.lastElementChild !== end) track.append(end);
      if (bar) {
        const at_ = Math.max(0, next.findIndex((card) => card.id === at)), count = Math.max(next.length, Number(options.count?.()) || 0), html = count > 1 ? Array.from({ length: Math.min(count, 14) }, (_all, n) => `<i ${n <= at_ ? 'data-on' : ''}></i>`).join('') : '';
        if (bar._html !== html) { bar._html = html; bar.innerHTML = html; }
      }
      if ((layout === 'pages' || layout === 'focus') && was !== now && !still && !fresh) slide(cardOf(now), from === 'end' ? -1 : 1);
      room();
      if ((was !== now || fresh) && !hold) go(now, { still: still || fresh }); else { fade(); away(); }
    }
    function slide(node, way){ if (!calm()) node?.animate?.([{ opacity: 0, transform: `translateX(${way * 34}px)` }, { opacity: 1, transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.2,.8,.2,1)' }); }
    function go(id, { still = false } = {}){
      const node = cardOf(id); if (!node) return Promise.resolve();
      room();
      return glide(view, restOf(node), still).then(() => { if (alive) { fade(); away(); } });
    }
    /** The card a run is on grew with an answer: its buttons come back into view while its first line stays. */
    function fit(){
      if (layout !== 'cards') return;
      requestAnimationFrame(() => {
        const node = alive && cardOf(now); if (!node) return; room();
        const top = node.offsetTop - view.scrollTop, over = top + node.offsetHeight - view.clientHeight + 14;
        if (over > 0 && top > 12) glide(view, view.scrollTop + Math.min(over, top - 12)).then(() => { if (alive) { fade(); away(); } }); else fade();
      });
    }
    /** Brings something on a card into view, no further than it has to. */
    function reveal(node, { still = false, pad = 28 } = {}){
      if (!node || !box.contains(node)) return;
      const at = node.getBoundingClientRect(), into = view.getBoundingClientRect(), top = at.top - into.top - pad - (layout === 'cards' ? 36 : 0), under = at.bottom - into.bottom + pad + (layout === 'cards' ? 30 : 0);
      if (top < 0) glide(view, view.scrollTop + top, still); else if (under > 0) glide(view, view.scrollTop + Math.min(under, top), still);
    }
    const sized = root.ResizeObserver ? new ResizeObserver(() => { if (!alive) return; const held = Math.abs(view.scrollTop - (view._glideTo ?? 0)) < 3; room(); fade(); if (held && !view._glide && cardOf(now) && box._width !== box.clientWidth) go(now, { still: true }); box._width = box.clientWidth; }) : null;
    sized?.observe(view); sized?.observe(track);
    return {
      root: box, view, track, layout, set, go, reveal, fit, cardOf,
      gapOf: (id) => cards.get(id)?.gap || null,
      get now(){ return now; }, get cards(){ return list; },
      /** The card nearest to where the current one stands (what a person scrolled to). */
      nearest(){
        const line = view.scrollTop + Math.min(150, view.clientHeight * .3);
        let found = '', most = Infinity;
        for (const card of list) { const node = cardOf(card.id), top = node.offsetTop, off = line >= top && line <= top + node.offsetHeight ? 0 : Math.min(Math.abs(line - top), Math.abs(line - top - node.offsetHeight)); if (off < most) { most = off; found = card.id; } }
        return found;
      },
      refit: room,
      destroy(){ alive = false; stop(); sized?.disconnect(); box.remove(); }
    };
  }

  // ── What is written on a card that is not being filled in ─────────────────
  const answerText = (block, value) => {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '';
    const named = (entry) => (block.options || []).find((option) => option.id === entry || option.value === entry)?.label || String(entry);
    if (block.input === 'yes_no') return value === true || value === 'yes' ? L('yes', 'Yes') : L('no', 'No');
    if (Array.isArray(value)) return value.map(named).join(', ');
    if (typeof value === 'object') return clean(value.label || value.name || value.title) || L('filled_in', 'Filled in');
    if (block.input === 'money' && Number.isFinite(Number(value))) return Number(value).toLocaleString(root.PlatformLanguage?.formatLocale?.('en-US') || 'en-US', { style: 'currency', currency: 'USD' });
    return block.options?.length ? named(value) : String(value);
  };
  /** Words, as every card shows them. */
  const sayHtml = (block) => `${block.heading ? `<h4 class="fms-h">${esc(block.heading)}</h4>` : ''}${block.image ? `<img class="fms-img" src="${esc(block.image)}" alt="${esc(block.alt || '')}">` : ''}${clean(block.text) ? `<p class="fms-say" data-say="${esc(L('say', 'Say'))}">${esc(block.text)}</p>` : ''}`;
  const noteHtml = (block) => `<p class="fms-note"><i class="fas fa-circle-info" aria-hidden="true"></i><span>${esc(block.text)}</span></p>`;
  /** A flow's block as it reads before or after its step: the words, the question and what was answered. */
  const wayInner = (option) => `${option.icon ? `<i class="fas ${esc(option.icon)}" aria-hidden="true"></i>` : ''}${option.description ? `<span>${esc(option.label)}<small>${esc(option.description)}</small></span>` : esc(option.label)}`;
  const look = (block) => ['cards', 'list'].includes(block.display) ? ` data-look="${block.display}"` : '';
  function blockHtml(block, value, done){
    switch (block.kind) {
      case 'say': return sayHtml(block);
      case 'note': return noteHtml(block);
      case 'group': return `${block.title ? `<h4 class="fms-h">${esc(block.title)}</h4>` : ''}${(block.blocks || []).map((inner) => blockHtml(inner, undefined, done)).join('')}`;
      case 'choice': return `<div class="fms-q">${block.label ? `<b>${esc(block.label)}</b>` : ''}<span class="fms-ways"${look(block)}>${(block.options || []).map((option) => `<span class="fms-way" data-chosen="${done && value === option.id}">${wayInner(option)}</span>`).join('')}</span></div>`;
      case 'ask': { const said = answerText(block, value); return done && !said ? '' : `<div class="fms-q"><b>${esc(block.label)}</b>${said ? `<span>${esc(said)}</span>` : ['select', 'multi', 'yes_no'].includes(block.input) && block.display !== 'dropdown' ? `<span class="fms-ways"${look(block)}>${(block.input === 'yes_no' ? [{ label: L('yes', 'Yes') }, { label: L('no', 'No') }] : block.options || []).map((option) => `<span class="fms-way">${wayInner(option)}</span>`).join('')}</span>` : '<i></i>'}</div>`; }
      case 'outcome': case 'buttons': case 'contact': case 'project': return '';
      default: return block.label ? `<div class="fms-q"><b>${esc(block.label)}</b></div>` : '';
    }
  }

  root.FirstMateStage = { LAYOUTS, deck, glide, ensureStyles, blockHtml, sayHtml, noteHtml, answerText, L };
})();
