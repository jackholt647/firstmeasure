/*
 * Stage boards (GP-528): the one look, the one header, the one stage menu and the one drag and drop of a board of
 * stage columns, shared by My Projects' Stages view (apps/projects/viewer.js), the CRM's Board layout (apps/crm/app.js)
 * and the CRM Overview's stage boards (apps/crm/overview.js). Each app draws its own columns and cards with these
 * classes and keeps only what is its own: where the board sits and how it scrolls on a phone, what a card says
 * (addresses, sums, dates) and what it shows under a header (`below`). Change the board's look, its header, its
 * menu or its moves here, never in one app.
 *
 *   .fm-stage-col > .fm-stage-head[data-drop-label] > .fm-stage-title-row > .fm-stage-title > .fm-stage-name (.fm-stage-icon, name)
 *                                                                                           + .fm-stage-count
 *                                                                         + .fm-stage-side > .fm-stage-menu (the stage menu)
 *                                                                                          + .fm-stage-below (the app's stats)
 *
 * The header is two columns: the name and the count on the left, the menu and the stats under it on the right, right
 * aligned (a stat never goes on the left: it only makes the header taller). Two stats share a line when they fit.
 *                 > .fm-stage-list > .fm-stage-card (.fm-stage-card-top > .fm-stage-card-name + .fm-stage-handle,
 *                                                     .fm-stage-card-foot) | .fm-stage-empty
 *
 * FirstMateStageBoard.bindCard(card, { payload, canStart, onStart, onEnd }) makes a card draggable onto
 * bindColumn(zone, { accepts(payload), onDrop(payload) }). move({ root, selector, idOf, id, apply, render, commit,
 * onError }) is a drop: apply() moves the card in the app's data and returns an undo, render() draws that at once, the
 * card flies to its new place, commit() tells the server in the background, and only a refusal flies it back
 * onError says why). Success says nothing: it did what the person saw.
 *
 * The header: headHtml({ name, icon, count, dropLabel, below, classes }) is its markup, for an app that draws in
 * strings; head(col, sameOptions) draws or patches it in a column element (only what changed is written). classes
 * adds an app's own class names ({ head, row, title, name, count, menu }) so its phone rules still reach them.
 *
 * The stage menu (docs/architecture/list-actions.md, "The stage menu"): menu(col, options) draws its button into the
 * column's .fm-stage-menu, or tells the button it drew already of a new count; openMenu(anchor, options) opens it from
 * an app's own button. Bulk actions and Lists come from the list action registry (`surface`, default crm.stage); a
 * Stage group (Rename stage, Remove stage) shows only while options.edit says the pipeline is editable and edit mode is
 * on, and calls the app's own rename and remove (no confirm of its own); More has the rest, the stage's automations
 * and Edit these actions.
 *   options: { surface?, orgId?, name, scope: { kind: 'stage', template_id, stage_id }, subjects: async () => [], count,
 *              subjectTypes?, context?, onDone?, extras?, className?,
 *              edit?: { editable(), editing(), rename({ anchor, scope }), remove({ anchor, scope }) } }
 *
 * Cut-off text: hovering a stage name or card name that ends in "…" shows the whole of it in a small dark tooltip,
 * sized to the text, after a short delay; text that fits shows nothing, and a device without hover gets nothing. An
 * app's own element joins with data-fm-fulltext="<the whole text>": it shows that text when anything inside it is cut
 * off (an automation row puts its trigger and action together there). fullTextTips(doc) installs it (once a document).
 */
(function (root) {
  'use strict';
  if (root.FirstMateStageBoard) return;

  const STYLE_ID = 'fm-stage-board-css';
  const MOVE_MS = 280;
  const EASING = 'cubic-bezier(.2,.8,.2,1)';
  const CSS = `
.fm-stage-col{min-height:0;display:flex;flex-direction:column;overflow:hidden;border:1px solid color-mix(in srgb,var(--stage-color,#667085) 20%,var(--fm-border,#e3e7ec));border-top:3px solid var(--stage-color,#667085);border-radius:12px;background:linear-gradient(180deg,var(--fm-surface,#fff) 0%,var(--fm-surface-2,#f8fafc) 100%);box-shadow:0 10px 24px rgba(15,23,42,.06);transition:border-color .18s ease,box-shadow .18s ease}
.fm-stage-col.is-drop-target{border-color:var(--stage-color,#667085);box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 18%,transparent),0 16px 32px rgba(15,23,42,.1)}
.fm-stage-head{flex:0 0 auto;z-index:1;padding:8px 10px 6px;background:color-mix(in srgb,var(--fm-surface,#fff) 92%,transparent);border-bottom:1px solid color-mix(in srgb,var(--fm-text,#0f172a) 8%,transparent)}
.fm-stage-head[data-drop-label]::after{content:attr(data-drop-label);display:block;height:0;margin-top:0;overflow:hidden;opacity:0;visibility:hidden;transform:translateY(-3px);color:var(--stage-color,#667085);font-size:10px;font-weight:1000;line-height:12px;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s linear .18s}
.fm-stage-col.is-drop-target .fm-stage-head[data-drop-label]::after{height:12px;margin-top:8px;opacity:1;visibility:visible;transform:none;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s}
.fm-stage-title-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
.fm-stage-title{flex:1;display:flex;flex-direction:column;align-items:flex-start;gap:2px;min-width:0}
.fm-stage-name{display:flex;align-items:center;gap:6px;max-width:100%;min-width:0;font-size:12px;font-weight:900;line-height:1.2;color:var(--fm-text,#1f2937);letter-spacing:0}
.fm-stage-name>span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-stage-icon{flex:none;font-size:11px;color:var(--stage-color,#667085)}
.fm-stage-count{font-size:20px;line-height:1.1;font-weight:900;color:var(--fm-text,#101828);font-variant-numeric:tabular-nums;white-space:nowrap}
.fm-stage-menu{flex:none;display:inline-flex;align-items:center;margin-left:-4px}
/* Two columns in a grid: the name beside the menu, then the count with the stats on its right (under the menu); the
   stats never take width from the name. */
.fm-stage-title-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;column-gap:10px;row-gap:2px}
.fm-stage-title-row>.fm-stage-title,.fm-stage-title-row>.fm-stage-side{display:contents}
.fm-stage-title-row .fm-stage-name{grid-area:1/1/2/2}
.fm-stage-side>.fm-stage-menu{grid-area:1/2/2/3;justify-self:end;margin:-5px -4px -5px 0}
.fm-stage-title-row .fm-stage-count{grid-area:2/1/3/3;justify-self:start;align-self:end}
.fm-stage-side>.fm-stage-below{grid-area:2/1/3/3;justify-self:end;align-self:center;max-width:calc(100% - 3.2em);min-width:0;text-align:right}
.fm-stage-side>.fm-stage-below>*{justify-content:flex-end;margin-top:0;text-align:right}
.fm-stage-head.has-stats .fm-stage-count{font-size:22px}
.fm-stage-menu:empty{display:none}
.fm-stage-action{display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 6px;border:0;border-radius:7px;background:none;color:var(--fm-text-3,#667085);cursor:pointer;font-size:12px}
.fm-stage-action:hover:not(:disabled),.fm-stage-action[aria-expanded="true"]{background:var(--fm-surface-3,#eef2f7);color:var(--fm-text,#1f2937)}
.fm-stage-action:disabled{opacity:.4;cursor:default}
.fm-stage-below:empty{display:none}
.fm-stage-list{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:7px;padding:9px;overflow:auto;-webkit-overflow-scrolling:touch;transition:background-color .18s ease}
.fm-stage-col.is-drop-target .fm-stage-list{background:color-mix(in srgb,var(--stage-color,#667085) 7%,var(--fm-surface,#fff))}
.fm-stage-empty{margin:auto;padding:22px 10px;text-align:center;color:var(--fm-text-4,#98a2b3);font-size:12px;font-weight:900;line-height:1.35}
.fm-stage-empty i{display:block;margin-bottom:8px;color:color-mix(in srgb,var(--fm-text-4,#98a2b3) 60%,transparent)}
.fm-stage-card{appearance:none;flex:none;display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid color-mix(in srgb,var(--fm-text,#0f172a) 9%,transparent);border-radius:10px;background:var(--fm-surface,#fff);box-shadow:0 6px 14px rgba(15,23,42,.045);cursor:pointer;text-align:left;transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease,opacity .16s ease}
.fm-stage-card:hover{border-color:rgba(var(--primary-rgb,217,48,37),.26);box-shadow:0 14px 28px rgba(15,23,42,.1)}
.fm-stage-card[draggable="true"]{cursor:grab}
.fm-stage-card[draggable="true"]:active{cursor:grabbing}
.fm-stage-card.is-dragging{opacity:.42;transform:scale(.98)}
.fm-stage-card-top{display:flex;align-items:center;gap:8px}
.fm-stage-card-name{flex:1;min-width:0;color:var(--fm-text,#18222d);font-size:13px;font-weight:1000;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-stage-handle{display:none;flex:none;color:var(--fm-text-4,#98a2b3);font-size:11px}
.fm-stage-card[draggable="true"] .fm-stage-handle{display:inline-flex}
.fm-stage-card[draggable="true"]:hover .fm-stage-handle{color:#1769aa}
.fm-stage-card-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:1px;color:var(--fm-text-4,#98a2b3);font-size:10px;font-weight:900}
.fm-stage-ghost{pointer-events:none;transition:none!important;box-shadow:0 18px 36px rgba(15,23,42,.18)!important}
@media (prefers-reduced-motion:reduce){.fm-stage-col,.fm-stage-list,.fm-stage-card,.fm-stage-head[data-drop-label]::after{transition:none!important}.fm-stage-card:hover{transform:none}}
`;

  // First in <head>, so an app's own rules for the same elements (its phone layout) come after it and win.
  function ensureStyles(doc) {
    if (!doc?.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    doc.head.prepend(style);
  }
  ensureStyles(root.document);

  let dragging = null;

  function clearDropTargets(doc) {
    doc.querySelectorAll('.fm-stage-drop.is-drop-target').forEach((zone) => zone.classList.remove('is-drop-target'));
  }

  /** Makes a card draggable onto stage columns. Binding again only replaces the options. */
  function bindCard(card, options = {}) {
    if (!card) return;
    const bound = !!card.__fmStageCard;
    card.__fmStageCard = options;
    if (bound) return;
    card.addEventListener('dragstart', (event) => {
      const opts = card.__fmStageCard || {};
      if (opts.canStart && !opts.canStart()) { event.preventDefault(); return; }
      const payload = typeof opts.payload === 'function' ? opts.payload() : opts.payload;
      dragging = { payload };
      card.classList.add('is-dragging');
      event.dataTransfer.effectAllowed = 'move';
      try { event.dataTransfer.setData('text/plain', JSON.stringify(payload ?? '')); } catch (_) {}
      opts.onStart?.(payload);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('is-dragging');
      dragging = null;
      clearDropTargets(card.ownerDocument);
      card.__fmStageCard?.onEnd?.();
    });
  }

  /** Makes a column (or a list group) take dropped cards it accepts; it eases into its drop look while one is over it. */
  function bindColumn(zone, options = {}) {
    if (!zone) return;
    const bound = !!zone.__fmStageDrop;
    zone.__fmStageDrop = options;
    zone.classList.add('fm-stage-drop');
    if (bound) return;
    const accepts = () => !!dragging && (!zone.__fmStageDrop?.accepts || zone.__fmStageDrop.accepts(dragging.payload));
    zone.addEventListener('dragover', (event) => {
      if (!accepts()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (!zone.classList.contains('is-drop-target')) zone.classList.add('is-drop-target');
    });
    zone.addEventListener('dragleave', (event) => {
      if (!zone.contains(event.relatedTarget)) zone.classList.remove('is-drop-target');
    });
    zone.addEventListener('drop', (event) => {
      if (!accepts()) return;
      event.preventDefault();
      zone.classList.remove('is-drop-target');
      const payload = dragging.payload;
      dragging = null;
      zone.__fmStageDrop?.onDrop?.(payload);
    });
  }

  const reducedMotion = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);

  /**
   * Draws a change and animates it: the moved card's look flies from where it was to where it is now while the real
   * card waits hidden, and the cards around it slide to their new places (FLIP: transform and opacity only). The
   * flight follows the card's live position every frame, so it lands exactly where the card ends up even while the
   * column around it is still settling (the drop hint folding away), and never snaps at the end.
   */
  function animate({ root: board, selector, idOf = (node) => node.dataset.id, id, change }) {
    id = String(id ?? '');
    const motion = !!board && !reducedMotion();
    const before = new Map();
    let source = null;
    if (motion) {
      board.querySelectorAll(selector).forEach((node) => {
        const key = String(idOf(node) ?? '');
        if (before.has(key) && !node.classList.contains('is-dragging')) return;
        before.set(key, node.getBoundingClientRect());
        if (key === id) source = node;
      });
    }
    change();
    if (!motion || !board.isConnected || !before.size) return;
    const find = () => Array.from(board.querySelectorAll(selector)).find((node) => String(idOf(node) ?? '') === id) || null;
    const nodes = Array.from(board.querySelectorAll(selector));
    let landed = nodes.find((node) => String(idOf(node) ?? '') === id) || null;
    let ghost = null;
    const from = before.get(id);
    if (source && from) {
      ghost = source.cloneNode(true);
      ghost.classList.remove('is-dragging');
      ghost.classList.add('fm-stage-ghost');
      ghost.removeAttribute('draggable');
      ghost.removeAttribute('tabindex');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
      ghost.style.cssText = `position:fixed;left:0;top:0;margin:0;width:${from.width}px;height:${from.height}px;box-sizing:border-box;z-index:2147483000;opacity:.9;transform:none`;
      board.appendChild(ghost);
    }
    // One read of everything after the change, then only writes.
    const origin = ghost ? ghost.getBoundingClientRect() : null;
    const after = nodes.map((node) => [node, node.getBoundingClientRect()]);
    for (const [node, rect] of after) {
      const key = String(idOf(node) ?? '');
      if (key === id) continue;
      const old = before.get(key);
      if (!old) continue;
      const dx = old.left - rect.left, dy = old.top - rect.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      node.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: EASING });
    }
    if (!ghost) return;
    // origin: where position:fixed;left:0;top:0 really is (a transformed or contained ancestor moves it).
    const offset = { left: -origin.left, top: -origin.top };
    ghost.style.transform = `translate(${from.left + offset.left}px,${from.top + offset.top}px) scale(.98)`;
    let hidden = landed?.animate([{ opacity: 0 }, { opacity: 0 }], { duration: MOVE_MS * 4, fill: 'forwards' }) || null;
    const started = performance.now();
    let done = false;
    const settle = () => {
      if (done) return;
      done = true;
      ghost.remove();
      hidden?.cancel();
      if (landed?.isConnected) landed.animate([
        { boxShadow: '0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 45%,transparent)' },
        { boxShadow: '0 0 0 0 transparent' }
      ], { duration: 520, easing: 'ease-out' });
    };
    const frame = (now) => {
      if (done) return;
      if (!ghost.isConnected) { settle(); return; }
      if (landed && !landed.isConnected) {
        // A refresh swapped the card's node mid-flight: follow the new one.
        hidden?.cancel();
        landed = find();
        hidden = landed?.animate([{ opacity: 0 }, { opacity: 0 }], { duration: MOVE_MS * 4, fill: 'forwards' }) || null;
      }
      const t = Math.min(1, (now - started) / MOVE_MS);
      const e = easeOut(t);
      const to = landed ? landed.getBoundingClientRect() : null;
      let x = from.left, y = from.top, scale = 0.98 - 0.06 * e, opacity = 0.9 * (1 - e), width = from.width;
      if (to) {
        x = from.left + (to.left - from.left) * e;
        y = from.top + (to.top - from.top) * e;
        scale = 0.98 + 0.02 * e + 0.03 * Math.sin(Math.PI * t);
        opacity = 0.9 + 0.1 * e;
        width = from.width + (to.width - from.width) * e;
      }
      if (Math.abs(width - from.width) >= 1) ghost.style.width = `${width}px`;
      ghost.style.transform = `translate(${x + offset.left}px,${y + offset.top}px) scale(${scale})`;
      ghost.style.opacity = String(opacity);
      if (t < 1) root.requestAnimationFrame(frame);
      else settle();
    };
    root.requestAnimationFrame(frame);
    // A hidden tab runs no frames: the card still shows.
    root.setTimeout(settle, MOVE_MS + 400);
  }

  /** A drop: move at once, commit in the background, fly back and say why only if the server refuses. */
  async function move({ root: board, selector, idOf, id, apply, render, commit, onError }) {
    let undo = null;
    animate({ root: board, selector, idOf, id, change: () => { undo = apply(); if (undo) render(); } });
    if (!undo) return false;
    try {
      await commit();
      return true;
    } catch (error) {
      animate({ root: board?.isConnected ? board : null, selector, idOf, id, change: () => { undo(); render(); } });
      onError?.(error);
      return false;
    }
  }

  // ---- The header ----------------------------------------------------------------
  const str = (v) => String(v ?? '').trim();
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = root.PlatformLanguage?.text?.('stage-board', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const ICON = /^fa-[a-z0-9-]+$/;
  const cls = (base, extra) => (str(extra) ? `${base} ${str(extra)}` : base);
  const iconHtml = (icon) => (ICON.test(str(icon)) ? `<i class="fas ${escHtml(icon)} fm-stage-icon" aria-hidden="true"></i>` : '');
  const countText = (count) => (count === null || count === undefined ? '' : String(count));

  /** The header's markup. `below` is the app's own HTML under the menu on the right (a sum, stats); `count` may be HTML via countHtml. */
  function headHtml(options = {}) {
    const o = obj(options), c = obj(o.classes);
    const drop = str(o.dropLabel) ? ` data-drop-label="${escHtml(o.dropLabel)}"` : '';
    const count = o.countHtml !== undefined ? String(o.countHtml) : escHtml(countText(o.count));
    return `<${o.tag === 'div' ? 'div' : 'header'} class="${cls(o.below ? 'fm-stage-head has-stats' : 'fm-stage-head', c.head)}"${drop}><div class="${cls('fm-stage-title-row', c.row)}"><div class="${cls('fm-stage-title', c.title)}"><span class="${cls('fm-stage-name', c.name)}">${iconHtml(o.icon)}<span data-stage-title>${escHtml(o.name)}</span></span><b class="${cls('fm-stage-count', c.count)}">${count}</b></div><span class="fm-stage-side"><span class="${cls('fm-stage-menu', c.menu)}"></span><span class="fm-stage-below">${o.below || ''}</span></span></div></${o.tag === 'div' ? 'div' : 'header'}>`;
  }
  /** Draws the header into a column, or patches the one there: only what changed is written (incremental-refresh.md). */
  function head(col, options = {}) {
    if (!col) return null;
    const o = obj(options);
    let el = col.querySelector(':scope > .fm-stage-head');
    if (!el) { col.insertAdjacentHTML('afterbegin', headHtml(o)); return col.querySelector(':scope > .fm-stage-head'); }
    const drop = str(o.dropLabel);
    if ((el.getAttribute('data-drop-label') || '') !== drop) { if (drop) el.setAttribute('data-drop-label', drop); else el.removeAttribute('data-drop-label'); }
    const name = el.querySelector('[data-stage-title]');
    if (name && name.textContent !== str(o.name)) name.textContent = str(o.name);
    const icon = el.querySelector('.fm-stage-name > .fm-stage-icon');
    const wanted = ICON.test(str(o.icon)) ? str(o.icon) : '';
    if (!wanted) icon?.remove();
    else if (!icon) el.querySelector('.fm-stage-name')?.insertAdjacentHTML('afterbegin', iconHtml(wanted));
    else if (!icon.classList.contains(wanted)) icon.className = `fas ${wanted} fm-stage-icon`;
    const count = el.querySelector('.fm-stage-count');
    if (count && o.countHtml === undefined && count.textContent !== countText(o.count)) count.textContent = countText(o.count);
    if (count && o.countHtml !== undefined && count.innerHTML !== String(o.countHtml)) count.innerHTML = String(o.countHtml);
    const below = el.querySelector('.fm-stage-side > .fm-stage-below');
    if (below && o.below !== undefined && below.innerHTML !== String(o.below || '')) below.innerHTML = String(o.below || '');
    if (o.below !== undefined && el.classList.contains('has-stats') !== Boolean(o.below)) el.classList.toggle('has-stats', Boolean(o.below));
    return el;
  }

  // ---- The stage menu --------------------------------------------------------------
  /** The Stage group: rename and remove, only while the app says the pipeline is editable and edit mode is on. */
  function stageSection(options) {
    const edit = obj(options.edit), scope = obj(options.scope);
    const on = typeof edit.editable === 'function' && edit.editable() && (typeof edit.editing !== 'function' || edit.editing());
    if (!on || !str(scope.stage_id)) return [];
    const items = [];
    if (typeof edit.rename === 'function') items.push({ id: 'rename', icon: 'fa-pen', label: L('rename', 'Rename stage'), run: (at) => edit.rename({ ...at, scope }) });
    if (typeof edit.remove === 'function') items.push({ id: 'remove', icon: 'fa-trash-can', danger: true, label: L('remove', 'Remove stage'), run: (at) => edit.remove({ ...at, scope }) });
    return items.length ? [{ id: 'stage', heading: L('group_stage', 'Stage'), items }] : [];
  }
  /** Under More: the stage's automations (crm.md "Automations"), when that screen is loaded. */
  function automationExtras(scope) {
    const s = obj(scope);
    if (!str(s.template_id) || !str(s.stage_id) || !root.FirstMateCrmAutomations?.open) return [];
    return [{ id: 'automations', icon: 'fa-robot', label: L('automations', 'Automations for this stage'), run: () => root.FirstMateCrmAutomations?.open?.({ template_id: s.template_id, stage_id: s.stage_id }) }];
  }
  /** What FirstMateListActions.button and .openMenu take, for one stage. `get` returns the stage's options as they are now. */
  function menuOptions(get) {
    const o = obj(get());
    return {
      surface: str(o.surface) || 'crm.stage', orgId: o.orgId, scope: obj(o.scope),
      className: str(o.className) || 'fm-stage-action', variant: 'icon', icon: 'fa-bolt',
      label: L('actions_for', 'Actions for {name}', { name: str(o.name) }),
      subjects: (...args) => obj(get()).subjects?.(...args) || [],
      count: o.count, subjectTypes: o.subjectTypes, context: o.context,
      onDone: (detail) => obj(get()).onDone?.(detail),
      extras: [...automationExtras(o.scope), ...(Array.isArray(o.extras) ? o.extras : [])],
      // Read when the menu opens, so turning edit mode on or off needs no redraw of the button.
      sections: () => stageSection(obj(get()))
    };
  }
  /**
   * Draws the stage menu's button into the column's .fm-stage-menu (or `col` itself when it is that slot). Drawn
   * again only when the stage or the library changed; a new count is told to the button it drew. `options` null
   * takes it away.
   */
  function menu(col, options) {
    const slot = col?.classList?.contains('fm-stage-menu') ? col : col?.querySelector?.('.fm-stage-menu');
    if (!slot) return null;
    const lib = root.FirstMateListActions;
    const held = slot.__fmStageMenu;
    if (!options || !lib?.button) {
      try { held?.button?.destroy?.(); } catch { /* a button of a library that is gone */ }
      slot.__fmStageMenu = null; slot.innerHTML = '';
      return null;
    }
    const scopeKey = JSON.stringify([str(options.surface) || 'crm.stage', obj(options.scope), str(options.orgId)]);
    if (held && held.lib === lib && held.scopeKey === scopeKey) {
      const before = held.options;
      held.options = { ...options };
      // An open dropdown is not redrawn under the person; the next draw brings the new count.
      if (before.count !== options.count && !slot.querySelector('[aria-expanded="true"]')) held.button?.refresh?.({ count: options.count });
      return held.handle;
    }
    try { held?.button?.destroy?.(); } catch { /* a button of a library that is gone */ }
    const state = { lib, scopeKey, options: { ...options } };
    state.button = lib.button(slot, menuOptions(() => state.options)) || null;
    state.handle = {
      refresh(next) { if (next) menu(col, { ...state.options, ...next }); },
      destroy() { menu(col, null); }
    };
    slot.__fmStageMenu = state;
    return state.handle;
  }
  /** Opens the stage menu from an app's own button. */
  function openMenu(anchor, options = {}) {
    const current = { ...options };
    return root.FirstMateListActions?.openMenu?.(anchor, menuOptions(() => current)) || null;
  }

  const TIP_ID = 'fm-fulltext-tip';
  const TIP_DELAY_MS = 350;
  const TIP_SELECTOR = '[data-fm-fulltext], .fm-stage-name>span, .fm-stage-card-name';
  const TIP_CSS = `
#${TIP_ID}{position:fixed;z-index:2147483000;left:0;top:0;max-width:min(360px,calc(100vw - 16px));padding:4px 8px;border-radius:6px;background:#1f2937;color:#fff;font:600 12px/1.35 system-ui,-apple-system,"Segoe UI",sans-serif;white-space:normal;overflow-wrap:anywhere;pointer-events:none;box-shadow:0 4px 12px rgba(15,23,42,.18);opacity:0;transition:opacity .08s ease}
#${TIP_ID}.is-on{opacity:1}
@media (prefers-reduced-motion:reduce){#${TIP_ID}{transition:none}}
`;
  /** Whether el (or, for a data-fm-fulltext host, anything inside it) is cut off. */
  function cutOff(el) {
    const over = (node) => node.scrollWidth > node.clientWidth + 1;
    if (!el.hasAttribute('data-fm-fulltext')) return over(el);
    if (over(el)) return true;
    for (const node of el.querySelectorAll('*')) if (node.clientWidth && over(node)) return true;
    return false;
  }
  function fullTextTips(doc = root.document) {
    const win = doc?.defaultView;
    if (!doc?.body || doc.__fmFullTextTips || !win?.matchMedia) return;
    doc.__fmFullTextTips = true;
    // Phones and tablets have no hover: nothing to install (checked per hover too, for a convertible).
    const canHover = () => win.matchMedia('(hover: hover) and (pointer: fine)').matches;
    let host = null, timer = 0, tip = null;
    const hide = () => {
      win.clearTimeout(timer); timer = 0; host = null;
      if (tip) { tip.classList.remove('is-on'); tip.hidden = true; }
    };
    const show = (el) => {
      if (!el.isConnected || el.getAttribute('aria-expanded') === 'true' || !cutOff(el)) return;
      const text = (el.getAttribute('data-fm-fulltext') || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) return;
      if (!doc.getElementById(TIP_ID + '-css')) {
        const style = doc.createElement('style'); style.id = TIP_ID + '-css'; style.textContent = TIP_CSS; doc.head.append(style);
      }
      if (!tip || !tip.isConnected) {
        tip = doc.createElement('div'); tip.id = TIP_ID; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
        doc.body.append(tip);
      }
      if (tip.textContent !== text) tip.textContent = text;
      tip.hidden = false;
      // Read layout once, then write: below the text, above when there is no room, always inside the viewport.
      const r = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      const vw = doc.documentElement.clientWidth, vh = doc.documentElement.clientHeight, m = 8;
      const left = Math.max(m, Math.min(r.left, vw - w - m));
      const top = r.bottom + 6 + h <= vh - m ? r.bottom + 6 : Math.max(m, r.top - 6 - h);
      tip.style.transform = `translate(${Math.round(left)}px,${Math.round(top)}px)`;
      tip.classList.add('is-on');
    };
    doc.addEventListener('pointerover', (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const el = event.target?.closest?.(TIP_SELECTOR);
      const next = el?.closest?.('[data-fm-fulltext]') || el;
      if (next === host) return;
      hide();
      if (!next || !canHover()) return;
      host = next;
      timer = win.setTimeout(() => { timer = 0; if (host === next) show(next); }, TIP_DELAY_MS);
    });
    doc.addEventListener('pointerout', (event) => {
      if (host && !host.contains(event.relatedTarget)) hide();
    });
    for (const type of ['pointerdown', 'keydown', 'wheel']) doc.addEventListener(type, hide, { capture: true, passive: true });
    win.addEventListener('scroll', hide, { capture: true, passive: true });
    win.addEventListener('blur', hide);
  }
  if (root.document?.body) fullTextTips(root.document);
  else root.document?.addEventListener?.('DOMContentLoaded', () => fullTextTips(root.document), { once: true });

  root.FirstMateStageBoard = { fullTextTips, bindCard, bindColumn, animate, move, ensureStyles, dragging: () => dragging?.payload ?? null, headHtml, head, menu, openMenu };
})(typeof window !== 'undefined' ? window : globalThis);
