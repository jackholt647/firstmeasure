/*
 * Stage boards (GP-528): the one look and the one drag and drop of a board of stage columns, shared by My Projects'
 * Stages view (apps/projects/viewer.js) and the CRM's boards (apps/crm/app.js). Each app draws its own columns and
 * cards with these classes and keeps only what is its own: where the board sits and how it scrolls on a phone, and
 * what a card says (addresses, sums, dates). Change the board's look or its moves here, never in one app.
 *
 *   .fm-stage-col > .fm-stage-head[data-drop-label] > .fm-stage-title-row > .fm-stage-title (.fm-stage-icon, name)
 *                                                                            + .fm-stage-count
 *                 > .fm-stage-list > .fm-stage-card (.fm-stage-card-top > .fm-stage-card-name + .fm-stage-handle,
 *                                                     .fm-stage-card-foot) | .fm-stage-empty
 *
 * FirstMateStageBoard.bindCard(card, { payload, canStart, onStart, onEnd }) makes a card draggable onto
 * bindColumn(zone, { accepts(payload), onDrop(payload) }). move({ root, selector, idOf, id, apply, render, commit,
 * onError }) is a drop: apply() moves the card in the app's data and returns an undo, render() draws that at once, the
 * card flies to its new place, commit() tells the server in the background, and only a refusal flies it back
 * (onError says why). Success says nothing: it did what the person saw.
 */
(function (root) {
  'use strict';
  if (root.FirstMateStageBoard) return;

  const STYLE_ID = 'fm-stage-board-css';
  const MOVE_MS = 280;
  const EASING = 'cubic-bezier(.2,.8,.2,1)';
  const CSS = `
.fm-stage-col{min-height:0;display:flex;flex-direction:column;overflow:hidden;border:1px solid color-mix(in srgb,var(--stage-color,#667085) 20%,#e3e7ec);border-top:4px solid var(--stage-color,#667085);border-radius:12px;background:linear-gradient(180deg,#fff 0%,#f8fafc 100%);box-shadow:0 10px 24px rgba(15,23,42,.06);transition:border-color .18s ease,box-shadow .18s ease}
.fm-stage-col.is-drop-target{border-color:var(--stage-color,#667085);box-shadow:0 0 0 3px color-mix(in srgb,var(--stage-color,#667085) 18%,transparent),0 16px 32px rgba(15,23,42,.1)}
.fm-stage-head{flex:0 0 auto;z-index:1;padding:12px 12px 10px;background:rgba(255,255,255,.92);border-bottom:1px solid rgba(15,23,42,.07)}
.fm-stage-head[data-drop-label]::after{content:attr(data-drop-label);display:block;height:0;margin-top:0;overflow:hidden;opacity:0;visibility:hidden;transform:translateY(-3px);color:var(--stage-color,#667085);font-size:10px;font-weight:1000;line-height:12px;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s linear .18s}
.fm-stage-col.is-drop-target .fm-stage-head[data-drop-label]::after{height:12px;margin-top:8px;opacity:1;visibility:visible;transform:none;transition:height .18s ease,margin-top .18s ease,opacity .18s ease,transform .18s ease,visibility 0s}
.fm-stage-title-row{display:flex;align-items:center;justify-content:space-between;gap:10px}
.fm-stage-title{flex:1;display:flex;align-items:center;gap:8px;min-width:0;font-size:12px;font-weight:1000;color:#1f2937;letter-spacing:0}
.fm-stage-title>span:not(.fm-stage-icon){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-stage-icon{width:26px;height:26px;flex:none;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;color:var(--stage-color,var(--primary-readable,var(--primary,#d93025)));background:color-mix(in srgb,var(--stage-color,#667085) 10%,#fff);border:1px solid color-mix(in srgb,var(--stage-color,#667085) 22%,#fff);font-size:12px}
.fm-stage-count{display:inline-flex;align-items:center;justify-content:center;flex:none;min-width:26px;height:24px;padding:0 8px;border-radius:999px;background:#eef2f7;color:#536071;font-size:11px;font-weight:1000;font-variant-numeric:tabular-nums}
.fm-stage-list{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:7px;padding:9px;overflow:auto;-webkit-overflow-scrolling:touch;transition:background-color .18s ease}
.fm-stage-col.is-drop-target .fm-stage-list{background:color-mix(in srgb,var(--stage-color,#667085) 7%,#fff)}
.fm-stage-empty{margin:auto;padding:22px 10px;text-align:center;color:#98a2b3;font-size:12px;font-weight:900;line-height:1.35}
.fm-stage-empty i{display:block;margin-bottom:8px;color:#c7ced8}
.fm-stage-card{appearance:none;flex:none;display:flex;flex-direction:column;gap:4px;padding:8px 10px;border:1px solid rgba(15,23,42,.08);border-radius:10px;background:#fff;box-shadow:0 6px 14px rgba(15,23,42,.045);cursor:pointer;text-align:left;transition:transform .16s ease,box-shadow .16s ease,border-color .16s ease,opacity .16s ease}
.fm-stage-card:hover{transform:translateY(-2px);border-color:rgba(var(--primary-rgb,217,48,37),.26);box-shadow:0 14px 28px rgba(15,23,42,.1)}
.fm-stage-card[draggable="true"]{cursor:grab}
.fm-stage-card[draggable="true"]:active{cursor:grabbing}
.fm-stage-card.is-dragging{opacity:.42;transform:scale(.98)}
.fm-stage-card-top{display:flex;align-items:center;gap:8px}
.fm-stage-card-name{flex:1;min-width:0;color:#18222d;font-size:13px;font-weight:1000;line-height:1.15;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fm-stage-handle{display:none;flex:none;color:#98a2b3;font-size:11px}
.fm-stage-card[draggable="true"] .fm-stage-handle{display:inline-flex}
.fm-stage-card[draggable="true"]:hover .fm-stage-handle{color:#1769aa}
.fm-stage-card-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:1px;color:#98a2b3;font-size:10px;font-weight:900}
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

  root.FirstMateStageBoard = { bindCard, bindColumn, animate, move, ensureStyles, dragging: () => dragging?.payload ?? null };
})(typeof window !== 'undefined' ? window : globalThis);
