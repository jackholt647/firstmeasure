/* public/libraries/guided-experiences/supplier-columns.js
 * Supplier columns: one thin column per supplier, side by side, showing the price book items it carries and what
 * they cost from it. Two show at a time (one on a phone) in a native horizontal scroller (scrollbar, trackpad,
 * shift-wheel) snapping to a column. When there are more, the neighbours peek in at each edge, faded, so it reads as a
 * carousel (GP-246): pressing a peeking column brings it into view, and a large arrow on each side scrolls one column,
 * shown while there is more that way. Used by the price book setup's "Who provides your materials?" step.
 *
 *   window.FirstMateSupplierColumns.mount(el, { suppliers, items, onChange, onPriceSheet, labels })
 *     suppliers: [{ key, name, color, kind, item_ids: [], prices: { [item_id]: dollars }, base_prices }]
 *                prices are the ones typed here; base_prices (shown until one is typed) are what the supplier usually charges
 *     items:     [{ id, name, unit, price, group }]   price book items a supplier can carry
 *     onChange(suppliers)       after a supplier gains or drops an item, or a price is typed
 *     onPriceSheet(supplier)    the column's "Price sheet" button
 *     emptyText                 what a column with no items says (default "No products yet.")
 *     orderEmail                each column also asks for the supplier's order email (supplier.order_email)
 *   -> { update(suppliers), destroy() }
 *
 *   window.FirstMateSupplierColumns.openSetup({ signal })
 *     The supplier setup in a full-width window over whatever is open (the Order Materials window's "Choose supplier"
 *     setup tag, GP-231; Materials settings › Suppliers). It is the launch point `operations.suppliers.setup` (GP-575):
 *     the agentic supplier setup (flow_template/suppliers_setup, the platform default) or the guided one
 *     (operations.suppliers.setup); the guided one plays when the assistant is off or the flow cannot open. Resolves with
 *     the outcome ({ status: 'completed' | 'dismissed' | 'closed' | 'unavailable' | ... }) once the window has closed.
 *
 *   window.FirstMateSupplierColumns.priceSheet({ supplier: { id, name }, assistant, accept })
 *     Asks for a supplier's price sheet file and hands it to the assistant (an instance, or the global one) with the
 *     supplier named, so the agent sets that supplier's costs (suppliers.prices.update). Re-runnable any time.
 *
 * Suppliers are the organization's existing supplier records (materials/suppliers.ts); this draws and edits them,
 * it stores nothing itself. Copy goes through PlatformLanguage (`guided-experiences` namespace).
 */
(function(root){
  'use strict';
  if (root.FirstMateSupplierColumns) return;
  const document = root.document;
  const NS = 'guided-experiences';
  const clean = (value) => String(value ?? '').trim();
  const array = (value) => Array.isArray(value) ? value : [];
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback) => root.FirstMateGuides?.L ? root.FirstMateGuides.L(key, fallback) : (root.PlatformLanguage?.text?.(NS, key, fallback) ?? fallback);
  const H = (key, fallback) => root.FirstMateGuides?.copyHtml ? root.FirstMateGuides.copyHtml(key, fallback) : esc(L(key, fallback));
  const reduced = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const initials = (name) => clean(name).split(/\s+/).filter((word) => /^[A-Za-z0-9]/.test(word)).slice(0, 2).map((word) => word[0].toUpperCase()).join('') || '?';

  const css = `
    .gxsc{position:relative;--gxsc-gap:12px;--gxsc-per:2;--gxsc-peek:0px;--gxsc-l:#000;--gxsc-r:#000;display:flex;flex-direction:column;height:100%;min-height:0}
    /* More suppliers than fit (GP-246): the neighbours show at each edge, faded toward the edge, and can be pressed. */
    .gxsc[data-overflow=true]{--gxsc-peek:64px}
    .gxsc[data-more-left=true]{--gxsc-l:rgba(0,0,0,.18)}.gxsc[data-more-right=true]{--gxsc-r:rgba(0,0,0,.18)}
    .gxsc-viewport{flex:1 1 auto;min-height:0;overflow-x:auto;overflow-y:hidden;scroll-snap-type:x mandatory;scroll-behavior:smooth;overscroll-behavior-x:contain;padding:0 0 8px var(--gxsc-peek);scroll-padding-inline:var(--gxsc-peek);scrollbar-width:thin;scrollbar-color:#c4c9d2 transparent;-webkit-mask-image:linear-gradient(to right,var(--gxsc-l) 0,#000 var(--gxsc-peek),#000 calc(100% - var(--gxsc-peek)),var(--gxsc-r) 100%);mask-image:linear-gradient(to right,var(--gxsc-l) 0,#000 var(--gxsc-peek),#000 calc(100% - var(--gxsc-peek)),var(--gxsc-r) 100%)}
    .gxsc-viewport::-webkit-scrollbar{height:6px}
    .gxsc-viewport::-webkit-scrollbar-track{background:transparent}
    .gxsc-viewport::-webkit-scrollbar-thumb{background:#c4c9d2;border-radius:999px}
    .gxsc-viewport::-webkit-scrollbar-thumb:hover{background:#98a2b3}
    .gxsc-track{display:flex;gap:var(--gxsc-gap);height:100%}
    .gxsc-col{flex:0 0 calc((100% - var(--gxsc-peek) - var(--gxsc-gap) * (var(--gxsc-per) - 1)) / var(--gxsc-per));box-sizing:border-box;min-width:0;height:100%;scroll-snap-align:start;border:1px solid #eaecf0;border-top:4px solid var(--supplier,#344054);border-radius:12px;background:#fff;display:flex;flex-direction:column;transition:opacity .2s,box-shadow .2s}
    /* The room after the last column, so it can come into full view (a scroller's end padding is not scrolled to). */
    .gxsc[data-overflow=true] .gxsc-track::after{content:'';flex:0 0 max(1px,calc(var(--gxsc-peek) - var(--gxsc-gap)))}
    .gxsc-col[data-peek=true]{cursor:pointer}.gxsc-col[data-peek=true]>*{pointer-events:none}
    .gxsc-col[data-peek=true]:hover{box-shadow:0 6px 20px rgba(16,24,40,.12)}
    .gxsc-head{display:flex;align-items:center;gap:8px;padding:9px 10px 8px;border-bottom:1px solid #f2f4f7}
    .gxsc-badge{flex:none;width:26px;height:26px;border-radius:7px;background:var(--supplier,#344054);color:#fff;display:grid;place-items:center;font:800 11px/1 system-ui,sans-serif;letter-spacing:.02em}
    .gxsc-badge img{width:100%;height:100%;object-fit:contain;background:#fff;border-radius:7px}
    .gxsc-head strong{flex:1;min-width:0;font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gxsc-email{flex:none;display:flex;align-items:center;gap:7px;margin:6px 8px 2px;height:30px;padding:0 9px;border:1px solid #e4e7ec;border-radius:8px;background:#fff;color:#98a2b3;font-size:12px}
    .gxsc-email:focus-within{border-color:var(--supplier,#344054)}
    .gxsc-email input{flex:1;min-width:0;border:0;padding:0;font:inherit;font-size:12.5px;color:#101828;background:transparent;outline:none}
    .gxsc-email input[aria-invalid=true]{color:#b42318}
    .gxsc-setup-dialog{border:0;padding:0;background:transparent;overflow:visible;max-width:none;max-height:none;width:min(1440px,calc(100vw - 48px));height:min(920px,calc(100vh - 48px))}
    .gxsc-setup-dialog::backdrop{background:rgba(15,23,42,.48);backdrop-filter:blur(5px)}
    .gxsc-setup-pane{position:relative;width:100%;height:100%;border-radius:16px;overflow:hidden;background:#fff;box-shadow:0 30px 90px rgba(15,23,42,.3)}
    @media(max-width:640px){.gxsc-setup-dialog{width:100vw;height:100vh}.gxsc-setup-pane{border-radius:0}}
    .gxsc-body{flex:1 1 auto;overflow:auto;padding:2px 8px 8px;min-height:0}
    .gxsc-foot{flex:none;padding:8px 10px;border-top:1px solid #f2f4f7}
    .gxsc-sheet{width:100%;height:32px;display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#344054;font:inherit;font-size:12.5px;font-weight:650;cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s}
    .gxsc-sheet:hover{background:#f9fafb;border-color:#98a2b3}
    .gxsc-group{position:sticky;top:0;z-index:1;background:#fff;margin:0 -2px;padding:7px 4px 3px;font-size:11px;font-weight:750;color:#344054;letter-spacing:.01em}
    .gxsc-item{display:flex;align-items:center;gap:7px;padding:3px 2px;font-size:12.5px;border-radius:6px}
    .gxsc-item:hover{background:#f9fafb}
    .gxsc-item input[type=checkbox]{accent-color:var(--supplier,#344054);margin:0;flex:none}
    .gxsc-item>span:first-of-type{flex:1;min-width:0;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;line-height:1.25;white-space:normal;overflow-wrap:anywhere}
    .gxsc-item[data-carried=false]>span:first-of-type{color:#98a2b3}
    .gxsc-price{flex:none;display:inline-flex;align-items:center;height:26px;border:1px solid #e4e7ec;border-radius:7px;background:#fff;padding:0 5px;font-size:12px;color:#667085;gap:1px}
    .gxsc-price:focus-within{border-color:var(--supplier,#344054)}
    .gxsc-price input{width:6ch!important;min-width:0;border:0;padding:0;text-align:right;font:inherit;font-size:12px;color:#101828;background:transparent;outline:none;-moz-appearance:textfield;appearance:textfield}
    .gxsc-price input::-webkit-outer-spin-button,.gxsc-price input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}
    .gxsc-price small{font-size:10.5px;color:#98a2b3;white-space:nowrap;padding-left:2px}
    .gxsc-item[data-carried=false] .gxsc-price{visibility:hidden}
    .gxsc-empty{color:#98a2b3;font-size:12px;padding:10px 4px}
    .gxsc-body:has(>.gxsc-empty:only-child){display:flex}
    .gxsc-body>.gxsc-empty:only-child{margin:auto;max-width:30ch;text-align:center;font-size:12.5px;line-height:1.5;color:#667085}
    /* Side controls over the peeking neighbours, never over a column in full view: a round button with the count. */
    .gxsc-arrow{position:absolute;top:calc(50% - 4px);transform:translateY(-50%);width:44px;height:44px;border-radius:999px;border:1px solid #d0d5dd;background:#fff;box-shadow:0 6px 18px rgba(16,24,40,.18);cursor:pointer;display:grid;place-items:center;font-size:16px;color:#101828;z-index:2;transition:opacity .2s,transform .2s,background .15s}
    .gxsc-arrow[data-dir=prev]{left:10px}
    .gxsc-arrow[data-dir=next]{right:10px}
    .gxsc-arrow:hover{background:#f9fafb;transform:translateY(-50%) scale(1.06)}
    .gxsc-arrow[data-off=true]{opacity:0;pointer-events:none}
    .gxsc-arrow b{position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;padding:0 5px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:700 11px/20px system-ui,sans-serif;box-sizing:border-box}
    .gxsc-arrow[data-dir=prev] b{right:auto;left:-6px}
    .gxsc-arrow b:empty{display:none}
    .gxsc-arrow.gxsc-nudge{animation:gxscNudge .6s cubic-bezier(.22,1,.36,1)}
    @keyframes gxscNudge{0%,100%{transform:translateY(-50%)}40%{transform:translateY(-50%) translateX(3px);background:#eff8ff;border-color:#84caff}}
    .gxsc-arrow:focus-visible,.gxsc-sheet:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    @media(max-width:560px){.gxsc[data-overflow=true]{--gxsc-peek:36px}.gxsc-arrow{width:36px;height:36px;font-size:14px}.gxsc-arrow[data-dir=prev]{left:2px}.gxsc-arrow[data-dir=next]{right:2px}}
    @media(prefers-reduced-motion:reduce){.gxsc-viewport{scroll-behavior:auto}.gxsc-arrow{transition:none}}
  `;
  function injectCss(doc){
    if (doc.getElementById('gx-supplier-columns-css')) return;
    const style = doc.createElement('style'); style.id = 'gx-supplier-columns-css'; style.textContent = css; doc.head.appendChild(style);
  }

  function mount(el, options = {}){
    const doc = el.ownerDocument || document;
    injectCss(doc);
    let suppliers = array(options.suppliers).map((supplier) => ({ ...supplier, item_ids: [...new Set(array(supplier.item_ids))], prices: { ...(supplier.prices || {}) } }));
    const items = array(options.items);
    el.classList.add('gxsc');
    el.innerHTML = `<div class="gxsc-viewport" tabindex="-1"><div class="gxsc-track"></div></div><button type="button" class="gxsc-arrow" data-dir="prev" data-off="true" aria-label="${esc(L('gx_sc_prev', 'Previous supplier'))}"><i class="fas fa-chevron-left" aria-hidden="true"></i><b></b></button><button type="button" class="gxsc-arrow" data-dir="next" data-off="true" aria-label="${esc(L('gx_sc_next', 'Next supplier'))}"><i class="fas fa-chevron-right" aria-hidden="true"></i><b></b></button>`;
    const viewport = el.querySelector('.gxsc-viewport'), track = el.querySelector('.gxsc-track');
    const prev = el.querySelector('[data-dir=prev]'), next = el.querySelector('[data-dir=next]');
    const groups = () => { const out = new Map(); for (const item of items) { const key = clean(item.group) || L('gx_sc_items', 'Items'); if (!out.has(key)) out.set(key, []); out.get(key).push(item); } return [...out]; };
    const column = (supplier) => {
      const carried = new Set(supplier.item_ids);
      return `<section class="gxsc-col" data-supplier="${esc(supplier.key)}" style="--supplier:${esc(supplier.color || '#344054')}" aria-label="${esc(supplier.name)}">
        <header class="gxsc-head"><span class="gxsc-badge" aria-hidden="true">${supplier.logo && /^(data:image\/|https?:|\/)/.test(String(supplier.logo)) ? `<img src="${esc(supplier.logo)}" alt="">` : esc(initials(supplier.name))}</span><strong title="${esc(supplier.name)}">${esc(supplier.name)}</strong></header>
        ${options.orderEmail ? `<label class="gxsc-email" title="${esc(L('gx_sc_order_email_tip', 'Where material orders to this supplier are emailed'))}"><i class="fas fa-envelope" aria-hidden="true"></i><input type="email" data-order-email maxlength="320" autocomplete="off" value="${esc(supplier.order_email || '')}" placeholder="${esc(L('gx_sc_order_email', 'Order email (optional)'))}" aria-label="${esc(supplier.name)}: ${esc(L('gx_sc_order_email_label', 'Order email'))}"></label>` : ''}
        <div class="gxsc-body">${items.length ? groups().map(([group, entries]) => `<div class="gxsc-group">${esc(group)}</div>${entries.map((item) => `<label class="gxsc-item" data-carried="${carried.has(item.id)}"><input type="checkbox" data-carry="${esc(item.id)}" ${carried.has(item.id) ? 'checked' : ''} aria-label="${esc(supplier.name)}: ${esc(item.name)}"><span title="${esc(item.name)}">${esc(item.label || item.name)}</span><span class="gxsc-price"><span aria-hidden="true">$</span><input type="number" min="0" step="0.01" inputmode="decimal" data-cost="${esc(item.id)}" value="${esc(supplier.prices[item.id] ?? supplier.base_prices?.[item.id] ?? item.price ?? '')}" aria-label="${esc(L('gx_sc_cost', 'Cost'))}: ${esc(item.name)}${item.unit ? ` / ${esc(item.unit)}` : ''}">${item.unit ? `<small>/ ${esc(item.unit)}</small>` : ''}</span></label>`).join('')}`).join('') : `<div class="gxsc-empty">${options.emptyText ? esc(options.emptyText) : H('gx_sc_no_items', 'No products yet.')}</div>`}</div>
        ${options.onPriceSheet && !(options.singleSheetElsewhere && suppliers.length === 1) ? `<div class="gxsc-foot"><button type="button" class="gxsc-sheet" data-sheet="${esc(supplier.key)}" title="${esc(L('gx_sc_sheet_title', 'Do you have a supplier price sheet?'))}"><i class="fas fa-file-arrow-up" aria-hidden="true"></i>${H('gx_sc_sheet_upload', 'Upload price sheet')}</button></div>` : ''}
      </section>`;
    };
    /** Two columns to a view (one on a phone); with more than fit, the neighbours peek in at the edges. */
    function layout(){
      const per = el.clientWidth && el.clientWidth < 560 ? 1 : 2;
      el.style.setProperty('--gxsc-per', String(per));
      el.dataset.overflow = String(suppliers.length > per);
    }
    /** The full view: the viewport less the peeking edges. */
    const fullView = () => { const box = viewport.getBoundingClientRect(), peek = parseFloat(getComputedStyle(viewport).paddingLeft) || 0; return { left: box.left + peek, right: box.right - peek }; };
    /** The arrows follow the scroll position, however it got there: each shows while there is more that way. */
    function syncArrow(){
      const max = viewport.scrollWidth - viewport.clientWidth;
      const set = (arrow, off) => { arrow.dataset.off = String(off); arrow.tabIndex = off ? -1 : 0; arrow.setAttribute('aria-hidden', String(off)); };
      set(prev, viewport.scrollLeft <= 1);
      set(next, viewport.scrollLeft >= max - 1);
      // How many columns are out of full view each way, on the arrow: "+1". One cut by an edge peeks and can be pressed.
      const view = fullView();
      const nodes = [...track.querySelectorAll('.gxsc-col')], cols = nodes.map((col) => col.getBoundingClientRect());
      // A column more than a few pixels out of full view counts as out (rounding and the snap leave a pixel or two).
      const outLeft = (box) => box.left < view.left - 8, outRight = (box) => box.right > view.right + 8;
      nodes.forEach((node, index) => { node.dataset.peek = String(outLeft(cols[index]) || outRight(cols[index])); });
      const left = cols.filter(outLeft).length, right = cols.filter(outRight).length;
      el.dataset.moreLeft = String(left > 0); el.dataset.moreRight = String(right > 0);
      prev.querySelector('b').textContent = left ? `+${left}` : ''; next.querySelector('b').textContent = right ? `+${right}` : '';
      prev.setAttribute('aria-label', left ? `${L('gx_sc_prev', 'Previous supplier')} (${left} ${L('gx_sc_more', 'more')})` : L('gx_sc_prev', 'Previous supplier'));
      next.setAttribute('aria-label', right ? `${L('gx_sc_next', 'Next supplier')} (${right} ${L('gx_sc_more', 'more')})` : L('gx_sc_next', 'Next supplier'));
    }
    const columnStep = () => { const col = track.querySelector('.gxsc-col'); return col ? col.getBoundingClientRect().width + (parseFloat(getComputedStyle(track).columnGap) || 12) : viewport.clientWidth / 2; };
    const scrollColumns = (count) => viewport.scrollBy({ left: count * columnStep(), behavior: reduced() ? 'auto' : 'smooth' });
    viewport.addEventListener('scroll', syncArrow, { passive: true });
    viewport.addEventListener('scrollend', syncArrow, { passive: true });
    function draw(){ layout(); track.innerHTML = suppliers.map(column).join(''); syncArrow(); }
    /** A peeking column, pressed, scrolls into full view; nothing inside it is pressed while it peeks. */
    el.addEventListener('click', (event) => {
      const col = event.target.closest('.gxsc-col[data-peek=true]'); if (!col) return;
      event.preventDefault(); event.stopPropagation();
      const view = fullView(), box = col.getBoundingClientRect();
      viewport.scrollBy({ left: box.left < view.left ? box.left - view.left : box.right - view.right, behavior: reduced() ? 'auto' : 'smooth' });
    }, true);
    const notify = () => options.onChange?.(suppliers.map((supplier) => ({ ...supplier, item_ids: [...supplier.item_ids], prices: { ...supplier.prices } })));
    el.addEventListener('change', (event) => {
      const col = event.target.closest('[data-supplier]'); if (!col) return;
      const supplier = suppliers.find((entry) => entry.key === col.dataset.supplier); if (!supplier) return;
      const carry = event.target.closest('[data-carry]');
      if (carry) {
        const set = new Set(supplier.item_ids);
        if (carry.checked) set.add(carry.dataset.carry); else set.delete(carry.dataset.carry);
        supplier.item_ids = [...set];
        carry.closest('.gxsc-item').dataset.carried = String(carry.checked);
      }
      const cost = event.target.closest('[data-cost]');
      if (cost) { const value = Number(cost.value); if (Number.isFinite(value) && value >= 0) supplier.prices[cost.dataset.cost] = value; }
      // An order email that is not an address is not kept (the supplier writer would refuse the whole save).
      const email = event.target.closest('[data-order-email]');
      if (email) { const value = clean(email.value); const ok = !value || EMAIL.test(value); email.setAttribute('aria-invalid', String(!ok)); supplier.order_email = ok ? value : ''; }
      notify();
    });
    el.addEventListener('click', (event) => {
      const arrow = event.target.closest('.gxsc-arrow');
      if (arrow) { scrollColumns(arrow.dataset.dir === 'prev' ? -1 : 1); return; }
      const sheet = event.target.closest('[data-sheet]');
      if (sheet) options.onPriceSheet?.(suppliers.find((entry) => entry.key === sheet.dataset.sheet));
    });
    const resize = doc.defaultView?.ResizeObserver ? new doc.defaultView.ResizeObserver(() => { layout(); syncArrow(); }) : null;
    resize?.observe(el);
    draw();
    return {
      // The row stays where it was, so the first supplier stays in view. A supplier added out of sight is counted on
      // its arrow ("+1"), which nudges, rather than scrolling the first one away.
      update(list){
        const keys = new Set(suppliers.map((supplier) => supplier.key));
        suppliers = array(list).map((supplier) => ({ ...supplier, item_ids: [...new Set(array(supplier.item_ids))], prices: { ...(supplier.prices || {}) } }));
        const left = viewport.scrollLeft; draw(); viewport.scrollLeft = left;
        syncArrow();
        const added = suppliers.find((supplier) => !keys.has(supplier.key));
        const col = added && track.querySelector(`[data-supplier="${CSS.escape(added.key)}"]`);
        if (col && !reduced()) {
          const box = col.getBoundingClientRect(), view = fullView();
          const arrow = box.left >= view.right - 2 ? next : box.right <= view.left + 2 ? prev : null;
          if (arrow) { arrow.classList.remove('gxsc-nudge'); void arrow.offsetWidth; arrow.classList.add('gxsc-nudge'); }
        }
      },
      suppliers: () => suppliers,
      destroy(){ resize?.disconnect(); el.innerHTML = ''; el.classList.remove('gxsc'); }
    };
  }

  /**
   * A supplier's price sheet to the agent: pick the file, then send it with the supplier named (and its id when it is
   * saved) so the agent sets that supplier's costs. `assistant` is an assistant instance; without one the global
   * assistant opens. `before(files)` runs first (the setup saves the supplier so it has an id).
   */
  function priceSheet({ supplier, assistant, accept = '.csv,.xlsx,.xls,.pdf,.txt', before } = {}){
    return new Promise((resolve) => {
      const picker = document.createElement('input'); picker.type = 'file'; picker.accept = accept;
      picker.addEventListener('change', async () => {
        const files = [...(picker.files || [])];
        if (!files.length) return resolve(null);
        let saved = supplier;
        try { saved = (await before?.(files, supplier)) || supplier; } catch (error) { console.warn('Supplier could not be saved before its price sheet.', error); }
        const name = clean(saved?.name) || L('gx_sc_this_supplier', 'this supplier');
        const id = clean(saved?.id);
        const message = sheetMessage({ id, name });
        const target = assistant || root.PlatformAssistant;
        if (!assistant) root.PlatformAssistant?.open?.();
        resolve(await target?.sendWithFiles?.(message, files));
      }, { once: true });
      picker.click();
    });
  }

  /** What is said to the agent with a supplier's price sheet: the supplier, its id when it is saved, and that these are costs. */
  function sheetMessage({ id, name }){
    return `${L('gx_sc_sheet_message', 'Here is my price sheet from')} ${clean(name) || L('gx_sc_this_supplier', 'this supplier')}${clean(id) ? ` (supplier id ${clean(id)})` : ''}. ${L('gx_sc_sheet_ask', 'Please set this supplier\u2019s costs from it. These are costs, not sell prices, so no markup.')}`;
  }
  const SETUP_POINT = 'operations.suppliers.setup';
  const AGENTIC_VERSION = '20261207-gp575';
  const currentOrg = () => clean(root.__APP?.userOrgId || root.__APP?.orgId || root.Portal?.currentUser?.orgId);
  /** The setup's window: a <dialog> shown modally, so it goes above an open one (the Order Materials window). */
  function setupWindow(){
    injectCss(document);
    const dialog = document.createElement('dialog');
    dialog.className = 'gxsc-setup-dialog';
    dialog.setAttribute('data-fmr-ignore', '');
    dialog.setAttribute('aria-label', L('gx_ops_suppliers_title', 'Set up your suppliers'));
    dialog.innerHTML = '<div class="gxsc-setup-pane"></div>';
    document.body.appendChild(dialog);
    dialog.showModal();
    return dialog;
  }
  const loaded = new Map();
  function loadScript(src, ready){
    if (ready()) return Promise.resolve(true);
    if (!loaded.has(src)) loaded.set(src, new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.onload = () => resolve(!!ready());
      tag.onerror = () => { loaded.delete(src); resolve(false); };
      document.head.appendChild(tag);
    }));
    return loaded.get(src);
  }
  /** The assistant's switch as the flow player reads it: flags not read yet count as on. */
  function assistantOn(){
    try {
      const flags = root.Portal?.appFlags || root.PlatformAPI?.appFlags;
      if (flags?.current?.() && flags.has?.('apps', 'assistant') !== true && flags.value?.('apps', 'assistant', false) !== true) return false;
    } catch (_) {}
    return true;
  }
  /**
   * The agentic supplier setup (GP-575) in the setup's window: the agent on one side, the supplier picker, price list
   * and ordering beside it. Resolves { status: 'closed' } once the person closes it; null when it could not open.
   */
  async function openAgentic(flowId, { signal, orgId = currentOrg() } = {}){
    if (!clean(flowId) || !orgId || !assistantOn()) return null;
    const ready = await loadScript(`/libraries/flows/agentic.js?v=${AGENTIC_VERSION}`, () => !!root.FirstMateAgenticFlow?.open);
    if (!ready) return null;
    // Its widgets, here even when this page has an older flow player that does not know the source yet.
    await loadScript(`/libraries/flows/agentic-supplier-widgets.js?v=${AGENTIC_VERSION}`, () => !!root.FirstMateAgenticSupplierWidgets);
    let dialog = null, handle = null;
    try {
      dialog = setupWindow();
      const pane = dialog.firstElementChild;
      return await new Promise((resolve) => {
        const finish = (status) => { signal?.removeEventListener?.('abort', abort); if (dialog.open) dialog.close(); dialog.remove(); resolve({ status }); };
        const abort = () => { try { handle?.close?.(); } catch (_) {} finish('dismissed'); };
        signal?.addEventListener?.('abort', abort, { once: true });
        // Escape closes the workspace (its own close), never the window under it.
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); try { handle?.close?.(); } catch (_) { finish('closed'); } });
        handle = root.FirstMateAgenticFlow.open(pane, { orgId, flowId: clean(flowId), subject: {}, onClose: () => finish('closed') });
      });
    } catch (error) {
      console.warn('The agentic supplier setup could not open; playing the guided one', error);
      if (dialog?.open) dialog.close();
      dialog?.remove();
      return null;
    }
  }
  /** Which setup: the launch point's pick (its default for everyone; on development the selector), else the guided one. */
  async function chooseSetup(id, orgId){
    const guided = { id: 'guided', kind: 'guided_setup', experience_id: id, label: L('gx_ops_suppliers_title', 'Set up your suppliers'), icon: 'fa-list-check', steps: 3 };
    let launch = root.FirstMateFlowLaunch;
    if (!launch?.choose) { await loadScript('/libraries/flows/launch.js', () => !!root.FirstMateFlowLaunch?.choose); launch = root.FirstMateFlowLaunch; }
    if (!launch?.choose) return guided;
    try { return await launch.choose(SETUP_POINT, { orgId, candidates: [guided], context: { title: guided.label } }); }
    catch (_) { return guided; }
  }
  // The guided runtime asks the point before the setup plays (its launch_point): a pick of the agentic setup opens here.
  (root.__fmFlowLaunchOpeners ||= []).push([SETUP_POINT, (pick, context = {}) => {
    if (clean(pick?.kind) !== 'agentic' || !clean(pick?.flow_id) || !assistantOn()) return false;
    void openAgentic(pick.flow_id, { orgId: clean(context.orgId) || currentOrg() });
    return true;
  }]);

  /**
   * The supplier setup in a window of its own, as wide as the Order Materials window, over whatever is open in this page.
   * The agentic one opens when the launch point picks it (GP-575). The guided one plays inside that window with this
   * page's guide player (the `container` option); with only the portal's player around this frame it plays over the
   * window instead. Resolves with the setup's outcome ({ status: 'completed' | 'dismissed' | 'closed' | 'unavailable' |
   * ... }) once the window has closed. `signal` aborting closes it.
   */
  async function openSetup({ signal, id = SETUP_POINT } = {}){
    const orgId = currentOrg();
    const pick = await chooseSetup(id, orgId);
    // The selector closed (development): nothing opens.
    if (pick === null) return { status: 'dismissed' };
    if (clean(pick?.kind) === 'agentic' && clean(pick?.flow_id)) {
      const outcome = await openAgentic(pick.flow_id, { signal, orgId });
      if (outcome) return outcome;
    }
    const guides = root.FirstMateGuides;
    const again = { replay: true, force: true };
    if (typeof guides?.play !== 'function') {
      let top = null;
      try { top = root.top?.FirstMateGuides || null; } catch (_) {}
      return typeof top?.play === 'function' ? top.play(id, again) : { status: 'unavailable' };
    }
    let dialog = null;
    const stop = new AbortController();
    const abort = () => stop.abort();
    signal?.addEventListener?.('abort', abort, { once: true });
    try {
      dialog = setupWindow();
      // Escape belongs to the setup (it asks before closing); the window never closes on it by itself.
      dialog.addEventListener('cancel', (event) => event.preventDefault());
      return await guides.play(id, { ...again, container: dialog.firstElementChild, signal: stop.signal });
    } catch (error) {
      return { status: 'failed', error };
    } finally {
      signal?.removeEventListener?.('abort', abort);
      if (dialog?.open) dialog.close();
      dialog?.remove();
    }
  }
  root.FirstMateSupplierColumns = { mount, priceSheet, sheetMessage, openSetup };

})(window);
