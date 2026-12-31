/* public/libraries/doc-editor/widget-tray.js
 *
 * The document editor's settings tray and full view (docs/architecture/document-widgets.md, "The tray"). One column,
 * closed until an item is clicked. Another item's settings replace what it shows without moving the document; words and
 * empty space leave it as it is; only its own button closes it. An editor has it when its host passes `settingsTray`
 * (and `samplePreviews`); every other editor keeps its panel.
 *
 * What an item offers comes from the item: a library widget's definition, the platform widgets' list in
 * doc-widgets/widget-previews.js, or the editor's own controls for pictures, tables and shapes. Nothing here knows a
 * widget by name.
 *
 * Nothing in a tray or the full view is a paragraph: labels are short, and what needs saying is behind an info button
 * (`FMDocWidgetTray.tip`), which works by mouse, keyboard and touch.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FMDocWidgetTray = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) => (Array.isArray(value) ? value : []);
  const text = (value) => String(value === undefined || value === null ? '' : value).trim();
  const t = (key, fallback) => (root.PlatformLanguage && root.PlatformLanguage.text ? root.PlatformLanguage.text('doc-editor', key, fallback) : null) || fallback;
  const fill = (words, values) => words.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
  const calm = () => !!(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const money = (cents) => (Number(cents) / 100).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  const EASE = 'cubic-bezier(.2,.8,.25,1)';

  const CSS = `
.fmde-tray-on .fmde-insp-tabs,.fmde-tray-on .fmde-insp-panels,.fmde-tray-on .fmde-insp-inspect{display:none!important}
/* A phone's settings lie over the page: what is drawn on the page stays under them. */
@media(max-width:900px){.fmde-shell-open:not(.fmde-insp-collapsed) .fmde-canvas{isolation:isolate}}
.fmde-tray{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0;color:var(--fmde-text,#1d2939);font-size:13px}
.fmde-tray-head{display:flex;align-items:center;gap:10px;flex:0 0 auto;padding:12px 10px 12px 16px;border-bottom:1px solid var(--fmde-border-soft,#eaecf0)}
.fmde-tray-icon{display:grid;place-items:center;flex:none;width:30px;height:30px;border-radius:9px;background:var(--fmde-accent-soft);color:var(--fmde-accent);font-size:13px}
.fmde-tray-title{flex:1 1 auto;min-width:0;font-size:15px;font-weight:700;line-height:1.25;overflow-wrap:anywhere}
.fmde-tray-x{display:grid;place-items:center;flex:none;width:32px;height:32px;border:0;border-radius:9px;background:transparent;color:var(--fmde-muted,#667085);font-size:15px;cursor:pointer}
.fmde-tray-x:hover{background:var(--fmde-hover,rgba(16,24,40,.06));color:inherit}
.fmde-tray-scroll{position:relative;flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain}
.fmde-tray-body{display:flex;flex-direction:column;gap:14px;padding:14px 16px}
.fmde-tray-leaving{position:absolute;inset:0 0 auto 0;pointer-events:none}
.fmde-tray-h{margin:0 0 8px;font-size:12px;font-weight:700;color:var(--fmde-text,#344054)}
.fmde-tray-note{margin:0;font-size:12px;line-height:1.45;color:var(--fmde-muted,#667085)}
.fmde-tray-note+.fmde-tray-note{margin-top:6px}
.fmde-tray-sample{padding:10px 12px;border:1px dashed color-mix(in srgb,var(--fmde-accent) 45%,transparent);border-radius:12px;background:color-mix(in srgb,var(--fmde-accent) 5%,transparent)}
.fmde-tray-h{display:flex;align-items:center;gap:7px}.fmde-tray-sample .fmde-tray-h{color:var(--fmde-accent)}
.fmde-tip{display:inline-grid;place-items:center;flex:none;width:22px;height:22px;margin:-3px 0;padding:0;border:0;border-radius:50%;background:transparent;color:var(--fmde-muted,var(--fm-text-3,#667085));font-size:12.5px;cursor:help}
.fmde-tip:hover,.fmde-tip[aria-expanded=true]{color:var(--fmde-accent,var(--primary,#1570ef));background:var(--fmde-hover,rgba(16,24,40,.06))}
.fmde-tipcard{position:fixed;z-index:100000;box-sizing:border-box;max-width:min(280px,calc(100vw - 16px));padding:9px 12px;border-radius:10px;background:#1d2939;color:#fff;font:500 12.5px/1.45 system-ui,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(16,24,40,.24);pointer-events:none;white-space:pre-line}
.fmde-tray-title{display:flex;align-items:center;gap:4px}
.fmde-labeled{display:flex;align-items:center;gap:2px}.fmde-labeled>:first-child{flex:1 1 auto;min-width:0}
.fmde-tray-chips{display:flex;flex-wrap:wrap;gap:6px}
.fmde-tray-chip{border:1px solid var(--fmde-border,#d0d5dd);border-radius:999px;padding:5px 11px;background:var(--fmde-panel,#fff);color:inherit;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.fmde-tray-chip:hover{border-color:var(--fmde-accent)}
.fmde-tray-chip[aria-pressed=true]{border-color:var(--fmde-accent);background:var(--fmde-accent);color:var(--fmde-on-accent,#fff)}
.fmde-tray-range{display:grid;grid-template-columns:1fr auto;gap:2px 10px;align-items:center;margin-top:9px;font-size:12.5px;font-weight:600}
.fmde-tray-range output{font-variant-numeric:tabular-nums;min-width:2ch;text-align:right}
.fmde-tray-range input{grid-column:1/-1;width:100%;margin:0;accent-color:var(--fmde-accent)}
.fmde-tray-looks{display:grid;grid-template-columns:repeat(auto-fill,minmax(84px,1fr));gap:8px}
.fmde-tray-look{display:flex;flex-direction:column;gap:0;padding:0;overflow:hidden;border:1px solid var(--fmde-border,#d0d5dd);border-radius:11px;background:var(--fmde-panel,#fff);color:inherit;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.fmde-tray-look:hover{border-color:var(--fmde-accent)}
.fmde-tray-look[aria-pressed=true]{border-color:var(--fmde-accent);box-shadow:0 0 0 1px var(--fmde-accent)}
.fmde-tray-look-pic [data-chrome],.fmde-full-page [data-chrome]{display:none!important}
.fmde-tray-look-pic{position:relative;height:60px;overflow:hidden;background:#fff;border-bottom:1px solid var(--fmde-border-soft,#eaecf0)}
.fmde-tray-look-pic>*{position:absolute!important;top:0;left:0;pointer-events:none}
.fmde-tray-look-pic .fmdoc-page,.fmde-full-page .fmdoc-page{box-shadow:none!important;border:0!important;margin:0!important}
.fmde-tray-look span{padding:5px 4px}
.fmde-tray-fields{display:flex;flex-direction:column;gap:7px}
.fmde-tray-fields .fmde-field,.fmde-tray-fields .fmde-fieldrow{margin:0}
.fmde-tray-fields .fmde-field:not(.fmde-field-stack)>.fmde-field-label{flex-basis:104px;overflow:visible;white-space:normal;line-height:1.3}
.fmde-tray-fields .fmde-input{height:34px;border-radius:9px}.fmde-tray-fields textarea.fmde-input{height:auto}
.fmde-tray-more>summary{display:flex;align-items:center;gap:7px;padding:4px 0;font-size:12.5px;font-weight:700;cursor:pointer;list-style:none}
.fmde-tray-more>summary::-webkit-details-marker{display:none}
.fmde-tray-more>summary i{font-size:10px;transition:transform .16s ease}
.fmde-tray-more[open]>summary i{transform:rotate(90deg)}
.fmde-tray-more>.fmde-tray-fields{padding-top:10px}
.fmde-tray-more .fmde-section{padding-left:0;padding-right:0}
.fmde-tray-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:36px;padding:7px 14px;border:1px solid var(--fmde-border,#d0d5dd);border-radius:10px;background:var(--fmde-panel,#fff);color:inherit;font:inherit;font-size:12.5px;font-weight:650;cursor:pointer}
.fmde-tray-btn:hover{border-color:var(--fmde-accent);color:var(--fmde-accent)}
.fmde-tray-btn.wide{width:100%}
.fmde-tray-btn.danger:hover{border-color:#b42318;color:#b42318}
.fmde-tray-ask{padding:12px;border-radius:12px;background:color-mix(in srgb,#f79009 12%,transparent)}
.fmde-tray-ask .fmde-tray-fields{margin-top:10px}
.fmde-tray-foot{display:flex;flex-wrap:wrap;gap:8px;padding-top:2px}
.fmde-tray-on.fmde-mode-doc .fmde-stage :is([data-node-type=repeater],[data-node-type=component_ref],[data-node-type=image],[data-node-type=widget]):not(.fmde-picked):hover{outline:1px solid color-mix(in srgb,var(--fmde-accent) 55%,transparent);outline-offset:4px;border-radius:3px}
.fmde-tray-on.fmde-mode-doc .fmde-stage :is([data-node-type=repeater],[data-node-type=component_ref],[data-node-type=image],[data-node-type=widget]) *{outline-color:transparent!important}
.fmde-tray-on.fmde-mode-doc .fmde-stage :is([data-node-type=repeater],[data-node-type=component_ref],[data-node-type=image]){cursor:pointer}
.fmde-docedit .fmdoc-run--sample,.fmde-textedit .fmdoc-run--sample{border-radius:3px;box-shadow:0 1px 0 0 color-mix(in srgb,var(--fmde-accent) 40%,transparent);cursor:default}
.fmde-has-field .fmdoc-run--sample::selection{background:transparent;color:inherit}
.fmde-tray-variable .fmdf-body>.fmdf-head:first-child>.fmdf-title{font-size:0;line-height:0}
.fmde-fieldbox{position:absolute;pointer-events:none;border-radius:calc(3px*var(--fmde-px,1));box-shadow:0 0 0 calc(2px*var(--fmde-px,1)) var(--fmde-accent);background:color-mix(in srgb,var(--fmde-accent) 14%,transparent);z-index:6}
/* Words selected beside others: as the browser draws selected text. */
.fmde-textbox{position:absolute;pointer-events:none;border-radius:calc(2px*var(--fmde-px,1));background:color-mix(in srgb,var(--fmde-accent) 22%,transparent);z-index:6}
.fmde-docedit .fmdoc-run--sample:hover{background:var(--fmde-accent-soft)}
.fmde-full{position:absolute;inset:0;z-index:40;display:flex;flex-direction:column;gap:12px;min-height:0;outline:none;pointer-events:none}.fmde-full-top>*,.fmde-full-body{pointer-events:auto}
.fmde-full-body{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;container:fmde-full/inline-size}
.fmde-full-top{display:flex;align-items:center;gap:12px;flex:0 0 auto;min-height:44px}
.fmde-full-back{display:inline-flex;align-items:center;gap:9px;height:44px;padding:0 16px 0 14px;border:1px solid var(--fmde-open-line,var(--fmde-border));border-radius:14px;background:var(--fmde-open-card,var(--fmde-panel));box-shadow:var(--fmde-open-shadow,none);color:inherit;font:inherit;font-size:13px;font-weight:650;cursor:pointer}
.fmde-full-back:hover{color:var(--fmde-accent)}
.fmde-full-title .fmde-tip{margin-left:6px;vertical-align:2px}
.fmde-full-title{flex:1 1 auto;min-width:0;font-size:17px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmde-full-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:14px;flex:1 1 auto;min-height:0}
.fmde-full-col{display:flex;flex-direction:column;gap:14px;min-width:0;min-height:0;overflow:auto;padding:2px 2px 20px}
.fmde-full-card{flex:none;padding:18px;border:1px solid var(--fmde-open-line,var(--fmde-border));border-radius:16px;background:var(--fmde-open-card,var(--fmde-panel));box-shadow:var(--fmde-open-shadow,none)}
.fmde-full-card>h3{display:flex;align-items:center;gap:6px;margin:0 0 12px;font-size:14.5px;font-weight:700}
.fmde-full-page{overflow:hidden;border-radius:10px;background:#fff}
.fmde-full table{width:100%;border-collapse:collapse;font-size:12.5px}
.fmde-full th{padding:6px 8px;text-align:left;font-size:11.5px;font-weight:650;color:var(--fmde-muted,#667085);border-bottom:1px solid var(--fmde-border-soft,#eaecf0)}
.fmde-full td{padding:8px;vertical-align:top;border-bottom:1px solid var(--fmde-border-soft,#eaecf0);overflow-wrap:break-word}
.fmde-full tr:last-child td{border-bottom:0}
.fmde-full .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.fmde-full-scrollx{overflow-x:auto}
.fmde-full-source+.fmde-full-source{margin-top:16px}
.fmde-full-source>.fmde-fieldrow,.fmde-full-source>.fmde-field{margin:0 0 8px}.fmde-full-value{font-size:13px}
.fmde-full-rule{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}.fmde-full-rule>:first-child{flex:1 1 110px}
.fmde-full-edit{flex:none;min-height:28px;padding:3px 10px;font-size:12px}
.fmde-full-yesno{display:flex;gap:6px;flex:none}
.fmde-full-measures{display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:10px;margin:12px 0}
.fmde-full-measures label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;font-weight:600;color:var(--fmde-muted,#667085)}
.fmde-full-measures input{height:34px;padding:0 10px;border:1px solid var(--fmde-border,#d0d5dd);border-radius:9px;background:var(--fmde-panel,#fff);color:var(--fmde-text,#1d2939);font:inherit;font-size:13px}
.fmde-full-total{display:flex;justify-content:space-between;padding:10px 8px 0;font-weight:700}
.fmde-covered{pointer-events:none}
.fmde-full-own{max-width:980px;width:100%;margin:0 auto}
@container fmde-full (max-width:820px){.fmde-full-grid{grid-template-columns:minmax(0,1fr);overflow:auto}.fmde-full-col{overflow:visible;padding-bottom:0}}
`;

  function styles() {
    if (document.getElementById('fmde-tray-styles')) return;
    const style = document.createElement('style');
    style.id = 'fmde-tray-styles';
    style.textContent = CSS;
    document.head.appendChild(style);
    listenForTips();
  }

  // ---- what an info button says ------------------------------------------------------------------------------------

  const TIP = '[data-fmde-tip]';
  /** A small "i" that says `words` on hover, on focus, and on a tap. The markup, for a host that writes HTML. */
  const tipHtml = (words) => (text(words) ? `<button type="button" class="fmde-tip" aria-expanded="false" aria-label="${t('tip_about', 'About this').replace(/"/g, '&quot;')}" data-fmde-tip="${text(words).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"><i class="fa-solid fa-circle-info" aria-hidden="true"></i></button>` : '');
  function tip(words) {
    if (!text(words)) return null;
    const holder = document.createElement('span');
    holder.innerHTML = tipHtml(words);
    return holder.firstChild;
  }
  let shown = null, listening = false;
  function hideTip() {
    if (!shown) return;
    shown.card.remove();
    shown.at.setAttribute('aria-expanded', 'false'); shown.at.removeAttribute('aria-describedby');
    shown = null;
  }
  function showTip(at, held) {
    if (shown && shown.at === at) { shown.held = shown.held || held; return; }
    hideTip();
    const card = document.createElement('div');
    card.className = 'fmde-tipcard'; card.id = 'fmde-tipcard'; card.setAttribute('role', 'tooltip'); card.textContent = at.getAttribute('data-fmde-tip');
    document.body.appendChild(card);
    const spot = at.getBoundingClientRect(), size = card.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(root.innerWidth - size.width - 8, spot.left + spot.width / 2 - size.width / 2))}px`;
    card.style.top = `${spot.bottom + size.height + 8 > root.innerHeight ? Math.max(8, spot.top - size.height - 6) : spot.bottom + 6}px`;
    at.setAttribute('aria-expanded', 'true'); at.setAttribute('aria-describedby', card.id);
    shown = { at, card, held };
  }
  function listenForTips() {
    if (listening) return;
    listening = true;
    const find = (event) => (event.target && event.target.closest ? event.target.closest(TIP) : null);
    document.addEventListener('pointerover', (event) => { const at = event.pointerType === 'touch' ? null : find(event); if (at) showTip(at, false); else if (shown && !shown.held) hideTip(); });
    document.addEventListener('focusin', (event) => { const at = find(event); if (at && at.matches(':focus-visible')) showTip(at, true); else if (shown && shown.at !== at) hideTip(); });
    document.addEventListener('focusout', () => { if (shown && shown.at === document.activeElement) return; hideTip(); });
    document.addEventListener('click', (event) => {
      const at = find(event);
      if (!at) { hideTip(); return; }
      event.preventDefault(); event.stopPropagation();
      if (shown && shown.at === at && shown.held) hideTip(); else showTip(at, true);
    }, true);
    document.addEventListener('keydown', (event) => { if (shown && event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); hideTip(); } }, true);
    document.addEventListener('scroll', hideTip, true);
  }

  /** editor: what the document editor lends (its node index, controls and commands). host: the `settingsTray` option. */
  function create(editor) {
    const { state, dom, M, el, samples } = editor;
    const host = obj(editor.host);
    styles();
      const head = el('div', { class: 'fmde-tray-head' });
    const scroll = el('div', { class: 'fmde-tray-scroll' });
    const tray = el('div', { class: 'fmde-tray' }, head, scroll);
    dom.inspector.appendChild(tray);
    dom.inspector.setAttribute('role', 'complementary');
    dom.inspector.setAttribute('aria-label', t('tray_label', 'Settings'));
    let subject = null, drawn = '', full = null, leave = null, openMore = false;

    const nodeOf = (id) => { const info = state.nodeIndex.get(id); return info ? info.node : null; };
    const fa = (name) => el('i', { class: `fa-solid ${name || 'fa-sliders'}`, 'aria-hidden': 'true' });
    const same = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id;

    // ---- which item a click means --------------------------------------------------------------------------------

    /** Where a template draws a list itself, its column titles, rows and totals are one item, led by the list. */
    function groupOf(id) {
      const info = state.nodeIndex.get(id);
      if (!info || !/^(repeater|component_ref)$/.test(info.node.type)) return { id, ids: [id] };
      const parent = info.parentId ? nodeOf(info.parentId) : null;
      const page = parent ? null : M.findPage(state.doc, info.pageId);
      const siblings = arr(parent ? parent.children : page && page.page.children);
      const at = siblings.findIndex((node) => node.id === id), part = (node) => node && /^(repeater|component_ref)$/.test(node.type);
      let from = at, to = at;
      const named = (node, words) => node.type === 'component_ref' && words.test(text(obj(node.props).component));
      const lists = () => siblings.slice(from, to + 1).filter((node) => node.type === 'repeater').length;
      while (part(siblings[from - 1]) && !named(siblings[from - 1], /total/) && !(siblings[from - 1].type === 'repeater' && lists())) from -= 1;
      while (part(siblings[to + 1]) && !named(siblings[to + 1], /header/) && !(siblings[to + 1].type === 'repeater' && lists())) to += 1;
      const group = siblings.slice(from, to + 1), list = group.find((node) => node.type === 'repeater');
      return list ? { id: list.id, ids: group.map((node) => node.id) } : { id, ids: [id] };
    }

    // An empty frame in the text flow with nothing drawn is only room between things: a click there is in the text.
    const room = (node) => { const style = obj(node.style); return node.anchor !== 'page' && !(node.children || []).length && !style.fill && !style.stroke && !style.border && !obj(node.props).background; };
    const framed = (node) => { const style = obj(node.style); return !obj(node.props).page_region && !obj(node.props).chain && !room(node) && (!!style.fill || !!style.stroke || !!style.border || !!text(node.name)); };
    /** Whether a node is an item the tray opens for, and the item of the body a node is (words are not one). */
    const offers = (node) => /^(widget|repeater|component_ref|image|table|shape)$/.test(node.type) || (node.type === 'frame' && framed(node));
    function itemOf(id) {
      const info = state.nodeIndex.get(id);
      if (!info || !offers(info.node)) return '';
      for (let at = info; at; at = at.parentId ? state.nodeIndex.get(at.parentId) : null) if (editor.isBody(at.node)) return groupOf(id).id;
      return '';
    }
    /** The item an element belongs to, or null when it is words or empty page. */
    function subjectOf(target) {
      let at = target && target.closest ? target.closest('[data-node-id]') : null;
      while (at && dom.stage.contains(at)) {
        if (at.closest('[data-chrome]')) return null;
        const id = editor.rawNodeId(at.getAttribute('data-node-id') || ''), node = nodeOf(id);
        if (node) {
          if (node.type === 'text') return null;
          if (node.type !== 'frame' && offers(node)) { const group = groupOf(id); return { kind: 'node', id: group.id, ids: group.ids }; }
          if (node.type === 'frame' && framed(node) && at === target.closest('[data-node-id]')) return { kind: 'node', id, ids: [id] };
        }
        at = at.parentElement ? at.parentElement.closest('[data-node-id]') : null;
      }
      return null;
    }
    function subjectAt(x, y) {
      for (const entry of document.elementsFromPoint(x, y)) {
        if (!dom.stage.contains(entry) || !entry.closest('[data-node-id]')) continue;
        return subjectOf(entry);
      }
      return null;
    }

    let down = null;
    dom.canvas.addEventListener('pointerdown', (event) => { down = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey ? { x: event.clientX, y: event.clientY } : null; }, true);
    dom.canvas.addEventListener('pointerup', (event) => {
      const from = down; down = null;
      if (editor.tookClick && editor.tookClick()) return;
      // host.takes: a value the host edits where it was tapped is not a question about its item.
      if (host.takes && host.takes(event)) return;
      if (!from || state.mode === 'preview' || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 5) return;
      if (event.target.closest && event.target.closest('.fmde-handle,.fmde-doc-object-chrome button,.fmde-popover,.fmde-menu,.fmde-doc-add-page,.fmde-object-layout')) return;
      const behind = editor.itemBehind(event.clientX, event.clientY), found = behind ? subjectOf(dom.stage.querySelector(`[data-node-id="${behind.replace(/"/g, '\\"')}"]`)) : subjectAt(event.clientX, event.clientY);
      // After the editor has made its own selection from the same click.
      if (found) root.setTimeout(() => { if (!state.destroyed) show(found); }, 0);
    }, true);

    // ---- opening, changing and closing ---------------------------------------------------------------------------

    const isOpen = () => !state.inspectorCollapsed;
    function show(next) {
      // host.words: whoever only changes the words and values of a document has no settings of its items.
      if (host.words && next.kind !== 'template') return;
      const before = subject;
      subject = next;
      if (next.kind === 'node' && state.mode !== 'preview' && !state.textEditing) editor.select(next.id);
      if (!isOpen()) { openMore = false; draw(false); editor.setOpen(true); emit(); return; }
      if (!same(before, next)) { openMore = false; draw(true); emit(); }
    }
    function close() {
      if (!isOpen()) return;
      editor.setOpen(false);
      if (leave) { const done = leave; root.setTimeout(() => { try { done(); } catch (error) { /* gone */ } }, 300); leave = null; }
      subject = null;
      emit();
      if (dom.root.focus) dom.root.focus({ preventScroll: true });
    }
    const emit = () => editor.emit('tray', subject ? Object.assign({ open: isOpen() }, subject) : { open: false });

    // ---- what an item offers -------------------------------------------------------------------------------------

    const LISTS = [
      [/^(li|scope)_/, 'fa-table-list', t('tray_line_items', 'Line items')], [/option/, 'fa-layer-group', t('tray_options', 'Options')],
      [/media_text/, 'fa-image', t('tray_photos_words', 'Photos and words')], [/^inv_/, 'fa-file-invoice', t('tray_invoice_lines', 'Invoice lines')],
      [/^po_/, 'fa-truck', t('tray_order_lines', 'Order lines')], [/^(cl|sl)_/, 'fa-list-check', t('tray_list', 'List')]
    ];
    const listWords = (component) => LISTS.find(([match]) => match.test(component)) || [null, 'fa-table-list', t('tray_list', 'List')];
    const isLogo = (node) => /logo/i.test(`${text(node.name)} ${text(obj(node.props).alt)} ${JSON.stringify(obj(obj(node.bind).props))}`);

    function facts(node) {
      const props = obj(node.props);
      if (node.type === 'widget') {
        const ref = samples.refOf(node), custom = samples.isCustom(ref.id);
        const entry = custom ? samples.definition(ref.id, ref.version) : null;
        const def = custom ? obj(obj(entry).definition) : obj(editor.findWidgetDef(ref.id, ref.version));
        const known = custom ? null : samples.builtin(ref.id);
        const panel = arr(def.configPanel);
        const fields = custom ? arr(def.settings)
          : known && known.settings ? known.settings.map((field) => Object.assign({}, panel.find((other) => other.key === field.key), field)) : panel;
        return {
          title: text(known && known.title) || text(def.title) || t('tray_widget', 'Widget'), icon: text(def.icon) || 'fa-cube', explain: arr(custom ? def.explain : known && known.explain), custom, ref, entry,
          samples: samples.samplesFor(node, arr(custom ? def.samples : known && known.samples).map((sample) => ({ id: sample.id, title: sample.title }))),
          controls: arr(custom ? def.preview : known && known.preview), looks: arr(custom ? def.looks : known && known.looks), fields,
          inputs: obj(def.inputs), outputs: obj(def.outputs), full: custom ? def.full_view : null,
          defaults: Object.fromEntries(fields.filter((field) => field.default !== undefined).map((field) => [field.key, field.default]))
        };
      }
      if (node.type === 'repeater') {
        const words = listWords(text(props.component)), source = samples.listName(props.source);
        const scope = /^(scope|line)_(items|rows)$/.test(source);
        return {
          title: words[2], icon: words[1], samples: samples.listSamples(props.source),
          controls: [{ key: 'count', kind: 'range', label: t('tray_line_count', 'Number of lines'), min: 1, max: 40, whole: true }], looks: [], fields: [],
          explain: scope ? [t('tray_scope_explain', 'The lines come from the document. On a proposal they are made from the work you choose, your price book and the job’s measurements.'), t('tray_scope_total', 'Our pricing adds the lines up.')]
            : [fill(t('tray_list_explain', 'One for each entry in “{list}”.'), { list: editor.fieldLabel(source) })]
        };
      }
      if (node.type === 'component_ref') {
        const name = text(props.component);
        const totals = /total/.test(name);
        return { title: totals ? t('tray_totals', 'Totals') : listWords(name)[2], icon: totals ? 'fa-calculator' : listWords(name)[1], samples: [], controls: [], looks: [], fields: [], explain: totals ? [t('tray_totals_explain', 'Our pricing adds up the lines, with any tax.')] : [] };
      }
      if (node.type === 'image') {
        const logo = isLogo(node), bound = !!obj(obj(node.bind).props)['props.media'];
        return {
          title: logo ? t('tray_logo', 'Logo') : t('tray_picture', 'Picture'), icon: logo ? 'fa-building' : 'fa-image', samples: [], controls: [], looks: [], fields: [],
          explain: logo && bound ? [host.hasLogo === false ? t('tray_logo_sample', 'Your company has no logo yet, so this shows a sample. Add yours in company settings and every document has it.') : t('tray_logo_explain', 'Your company’s logo. Change it once in company settings and every document has it.')]
            : bound && !(editor.pictureField && editor.pictureField(node)) ? [t('tray_picture_bound', 'This picture comes from the job when a document is made.')] : []
        };
      }
      const names = { table: [t('tray_table', 'Table'), 'fa-table'], shape: [t('tray_shape', 'Shape'), 'fa-shapes'], frame: [text(node.name) || t('tray_section', 'Section'), 'fa-square'], text: [t('tray_text', 'Text'), 'fa-font'] };
      const named = names[node.type] || [node.type, 'fa-cube'];
      return { title: named[0], icon: named[1], samples: [], controls: [], looks: [], fields: [], explain: [] };
    }

    // ---- drawing -------------------------------------------------------------------------------------------------

    const heading = (words, icon, about) => el('h4', { class: 'fmde-tray-h' }, icon ? fa(icon) : null, el('span', { text: words }), tip(about));
    /** A row's control with an info button beside it. */
    const explained = (row, words) => { if (words) row.appendChild(tip(words)); return row; };
    const note = (words) => el('p', { class: 'fmde-tray-note', text: words });
    const block = (...children) => el('section', { class: 'fmde-tray-block' }, ...children.filter(Boolean));
    function button(label, icon, run, extra) {
      const made = el('button', { type: 'button', class: `fmde-tray-btn ${extra || ''}` }, icon ? fa(icon) : null, label);
      made.addEventListener('click', run);
      return made;
    }

    const setConfig = (node, values, label) => editor.commit(Object.entries(values).map(([key, value]) => ({ type: 'node.set', node_id: node.id, prop: `props.config.${key}`, value })), label || 'widget-config');
    const configOf = (node, about) => Object.assign({}, about.defaults, obj(obj(node.props).config));
    /** What a setting the document fills in shows now, as that setting's own kind of value; its default when it shows nothing usable. */
    function shownSetting(node, field) {
      const fallback = field.default === undefined ? null : field.default;
      let value;
      try { value = samples.configFor(node, editor.definition())[field.key]; } catch (error) { return fallback; }
      if (value === null || value === undefined || value === '' || typeof value === 'object') return fallback;
      if (field.kind === 'number') return Number.isFinite(Number(value)) ? Number(value) : fallback;
      if (field.kind === 'toggle' || field.kind === 'checkbox' || field.kind === 'boolean') return value === true || value === 'true' || value === 1 || value === '1';
      if (Array.isArray(field.options) && field.options.length) return field.options.some((option) => String(option && typeof option === 'object' ? option.value : option) === String(value)) ? value : fallback;
      return value;
    }

    /** Which situation and how many lines: only what the person looks at here changes. */
    function samplePart(node, about, after) {
      // A document with its own values has no sample to choose.
      if (samples.real || (about.samples.length < 2 && !about.controls.length)) return null;
      const chosen = samples.choice(node.id), part = block(heading(t('tray_preview', 'Preview'), 'fa-eye', t('tray_preview_note', 'Only changes what you see here. Real documents show the job’s own information.')));
      part.classList.add('fmde-tray-sample');
      const choose = (next) => { samples.setChoice(node.id, next); if (after) after(); };
      if (about.samples.length > 1) {
        const chips = el('div', { class: 'fmde-tray-chips', role: 'group', 'aria-label': t('tray_preview', 'Preview') });
        for (const sample of about.samples) {
          const chip = el('button', { type: 'button', class: 'fmde-tray-chip', 'data-tray-sample': sample.id, 'aria-pressed': String((chosen.sample || about.samples[0].id) === sample.id), text: sample.title });
          chip.addEventListener('click', () => {
            for (const other of chips.children) other.setAttribute('aria-pressed', String(other === chip));
            choose({ sample: sample.id, controls: undefined, count: undefined });
            for (const row of part.querySelectorAll('[data-tray-control]')) row.reset(countIn(node, about, row.counts));
          });
          chips.appendChild(chip);
        }
        part.appendChild(chips);
      }
      for (const control of about.controls) {
        const input = el('input', { type: 'range', min: control.min, max: control.max, step: 1, 'aria-label': control.label });
        const value = el('output', {});
        const row = el('label', { class: 'fmde-tray-range', 'data-tray-control': control.key }, control.label, value, input);
        row.counts = control;
        row.reset = (count) => { input.value = count; value.textContent = count; };
        const given = control.whole ? chosen.count : obj(chosen.controls)[control.key];
        row.reset(given === undefined || given === null ? countIn(node, about, control) : given);
        // The page follows the hand: one redraw a frame, with what was fetched when the tray opened.
        let frame = 0;
        input.addEventListener('input', () => {
          value.textContent = input.value;
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            const count = Number(input.value), now = samples.choice(node.id);
            if ((control.whole ? now.count : obj(now.controls)[control.key]) === count) return;
            choose(control.whole ? { count } : { controls: Object.assign({}, now.controls, { [control.key]: count }) });
          });
        });
        part.appendChild(row);
      }
      const ahead = () => samples.warm(() => state.doc, nodeOf(node.id) || node, about.controls.map((control) => Object.assign({}, control, { at: Number((part.querySelector(`[data-tray-control="${control.key}"] input`) || {}).value) })), about.samples);
      ahead();
      part.addEventListener('pointerover', ahead);
      return part;
    }
    /** How many lines the chosen sample has before the slider is touched. */
    function countIn(node, about, control) {
      const sampleId = samples.choice(node.id).sample;
      if (about.custom) { const list = arr(obj(obj(about.entry).definition).samples), found = list.find((entry) => entry.id === sampleId) || list[0]; return arr(obj(obj(found).inputs)[control.input]).length || control.min; }
      if (control.whole) { const rows = M.getPath(samples.scope(state.doc).params, samples.listName(obj(node.props).source)); return arr(rows).length || 1; }
      const known = samples.builtin(about.ref.id), list = arr(known && known.samples), found = list.find((entry) => entry.id === sampleId) || list[0];
      return arr(obj(obj(found).data)[control.input]).length || control.min;
    }

    function looksPart(node, about) {
      if (about.looks.length < 2) return null;
      const config = configOf(node, about), grid = el('div', { class: 'fmde-tray-looks', role: 'group', 'aria-label': t('tray_look', 'Look') });
      for (const look of about.looks) {
        const on = Object.entries(look.settings).every(([key, value]) => (config[key] === undefined || config[key] === null ? '' : config[key]) === value || (value === false && !config[key]));
        const pic = el('div', { class: 'fmde-tray-look-pic', 'aria-hidden': 'true' });
        const tile = el('button', { type: 'button', class: 'fmde-tray-look', 'data-tray-look': look.id, 'aria-pressed': String(on) }, pic, el('span', { text: look.title }));
        tile.addEventListener('click', () => { for (const other of grid.children) other.setAttribute('aria-pressed', String(other === tile)); setConfig(nodeOf(node.id) || node, look.settings, 'widget-look'); });
        grid.appendChild(tile);
        void picture(pic, node, about, Object.assign({}, obj(obj(node.props).config), look.settings), 0.5, true);
      }
      return block(heading(t('tray_look', 'Look')), grid);
    }

    /** The item alone on a small page, drawn by the same renderer as the document. */
    async function picture(target, node, about, config, scale, fit) {
      const only = M.deepClone(node);
      only.props = Object.assign({}, only.props, { config: editor.plainConfig(node, config) });
      only.anchor = 'flow'; only.bind = null;
      let data;
      if (about.custom) {
        const view = await samples.drawing(node, only.props.config);
        if (!view) return;
        data = { view };
      } else {
        const picked = samples.builtinSample(node);
        data = picked ? Object.assign({}, obj(picked.data), picked.output ? { sample_output: picked.output } : {}) : null;
        only.props.config = Object.assign({}, only.props.config, picked ? picked.config : {});
      }
      if (fit) await null; // in the tray by now: as small as its tile
      if (!target.isConnected && !target.parentNode) return;
      // As wide as it stands in the document, so a small box is a readable picture too.
      const placed = dom.stage.querySelector(`[data-node-id="${node.id}"]`);
      const width = Math.max(150, Math.min(fit ? 270 : 560, (placed && placed.offsetWidth * 72 / 96) || Number(obj(node.frame).w) || 540));
      only.frame = Object.assign({}, only.frame, { x: 0, y: 0, w: width, h: 'auto', layout: 'flow', rotation: 0, constraints: { h: 'stretch', v: 'top' } });
      const page = M.createPage ? M.createPage({}) : { id: 'look', role: 'body' };
      page.children = [M.createNode('frame', { frame: { x: 14, y: 14, w: width, h: 'auto', rotation: 0, z: 0, layout: 'absolute' }, props: { flow: { direction: 'column', gap: 0, padding: [0, 0, 0, 0], align: 'stretch', wrap: false }, overflow: 'visible' }, children: [only] })];
      const tiny = M.createDocument({});
      tiny.settings = Object.assign({}, tiny.settings, { paper: { size: { w_pt: width + 28, h_pt: 1400 }, orientation: 'portrait' } });
      tiny.styles = state.doc.styles; tiny.pages = [page];
      const stage = el('div', {});
      target.textContent = ''; target.appendChild(stage);
      if (fit) scale = (target.clientWidth || 138) / ((width + 28) * 96 / 72);
      try { editor.draw(stage, { document: tiny, widgetData: { [only.id]: data }, scale }); } catch (error) { target.textContent = ''; }
      return stage;
    }

    function fieldRows(node, about, fields, redraw) {
      const box = el('div', { class: 'fmde-tray-fields' }), config = configOf(node, about), locked = editor.locked(node);
      // What the document itself keeps (who signs, whether it must be signed): read from and written to its own record.
      const record = host.record && fields.some((field) => field.record) ? host.record.read(node) : null;
      if (record) for (const field of fields) if (field.record && record[field.key] !== undefined) config[field.key] = record[field.key];
      for (const field of fields) {
        if (!editor.fieldVisible(field, config) || (field.record === 'only' && !record)) continue;
        const value = config[field.key];
        if (typeof value === 'string' && value.indexOf('{{') !== -1 && field.kind !== 'text' && field.kind !== 'textarea' && field.kind !== 'binding') {
          // As Plain text: it stops following the document and keeps what it shows now, to be changed here. One undo follows again.
          const row = editor.fieldRow(field.label, button(t('tray_set_by_document', 'Set by the document'), 'fa-link', () => {
            setConfig(node, { [field.key]: shownSetting(node, field) }); redraw();
            root.setTimeout(() => { const input = tray.querySelector(`[data-tray-field="${field.key}"] input, [data-tray-field="${field.key}"] select, [data-tray-field="${field.key}"] textarea`); if (input) { input.focus({ preventScroll: true }); if (input.select) input.select(); } }, 60);
          }));
          explained(row, t('tray_keep_shown', 'Keep what it shows now, to change here'));
          box.appendChild(row);
          continue;
        }
        if (field.kind === 'range') {
          const input = el('input', { type: 'range', min: field.min === undefined ? 0 : field.min, max: field.max === undefined ? 100 : field.max, step: field.step || 1, value: value === undefined || value === null ? field.min || 0 : value, 'aria-label': field.label });
          const out = el('output', { text: input.value });
          input.addEventListener('input', () => { out.textContent = input.value; });
          input.addEventListener('change', () => setConfig(node, { [field.key]: Number(input.value) }));
          box.appendChild(el('label', { class: 'fmde-tray-range', style: { marginTop: '0' } }, field.label, out, input));
          continue;
        }
        const row = editor.renderField(Object.assign({}, field), config, (key, next) => {
          if (field.record && record) host.record.write(node, { [key]: next });
          if (field.record !== 'only') setConfig(node, { [key]: next });
          redraw();
        }, locked);
        if (!row) continue;
        row.setAttribute('data-tray-field', field.key);
        box.appendChild(explained(row, field.help));
      }
      return box;
    }

    // ---- a widget that needs something this template does not have ---------------------------------------------------

    function gaps(node, about) {
      if (!about.custom) return [];
      const mapped = obj(obj(node.props).inputs), fields = editor.hostFields(), known = new Set(fields.map((field) => field.path));
      const derived = { 'params.scope_rows': 'params.scope_items', 'params.line_rows': 'params.line_items', 'params.pricing_rows': 'params.pricing_adjustments' };
      return Object.entries(about.inputs).filter(([name, input]) => {
        const source = mapped[name] || input.source;
        if (!input.required) return false;
        if (!source) return true;
        if (source.kind !== 'document') return false;
        const paths = String(source.path).match(/\b(?:params|computed|org|project|customer|doc|outputs)(?:\.[A-Za-z_][A-Za-z0-9_]*)?/g) || [];
        return !paths.some((path) => !/^(params|computed)\./.test(path) || known.has(path) || known.has(derived[path]));
      });
    }
    function sourcePicker(node, name, input, redraw) {
      const current = obj(obj(node.props).inputs)[name], fields = editor.hostFields().filter((field) => fits(input.type, field.type));
      const options = [{ value: '', label: input.source ? t('tray_source_usual', 'Its usual place') : t('tray_source_choose', 'Choose where it comes from') }].concat(fields.map((field) => ({ value: field.path, label: field.label })));
      if (host.addField) options.push({ value: '+', label: fill(t('tray_source_add', 'Ask for “{label}” when a document is made'), { label: input.label }) });
      const value = current && current.kind === 'document' ? current.path : '';
      if (value && !options.some((option) => option.value === value)) options.push({ value, label: samples.label(value, editor.definition()) });
      const accepts = { rows: 'list', image: 'image', text: 'text' }[input.type];
      const put = (path) => { editor.commit([{ type: 'node.set', node_id: node.id, prop: `props.inputs.${name}`, value: path ? { kind: 'document', path } : null }], 'widget-data'); redraw(); };
      if (accepts && editor.hasValues()) {
        const box = el('div', { class: 'fmde-tray-source' }, editor.valueField(value, put, { accepts, bare: true, nodeId: node.id }));
        if (host.addField && !value) box.appendChild(button(options[options.length - 1].label, 'fa-plus', () => put(host.addField(input, name))));
        return box;
      }
      return editor.selectField(value, options, (next) => {
        const path = next === '+' ? host.addField(input, name) : next;
        editor.commit([{ type: 'node.set', node_id: node.id, prop: `props.inputs.${name}`, value: path ? { kind: 'document', path } : null }], 'widget-data');
        redraw();
      });
    }
    const fits = (want, have) => {
      const kinds = { rows: ['list', 'payment_schedule', 'pricebook_line', 'multi_select'], money: ['currency', 'number'], number: ['number', 'currency', 'percent'], date: ['date', 'datetime'], boolean: ['boolean'], image: ['media'], object: ['object', 'entity', 'measurements', 'address'] };
      return want === 'text' ? ['list', 'object', 'media', 'payment_schedule'].indexOf(have) === -1 : (kinds[want] || []).indexOf(have) !== -1;
    };
    function gapPart(node, about, redraw) {
      const missing = gaps(node, about);
      if (!missing.length) return null;
      const box = el('div', { class: 'fmde-tray-fields' });
      for (const [name, input] of missing) box.appendChild(editor.fieldRow(input.label, sourcePicker(node, name, input, redraw), 'fmde-field-stack'));
      const part = block(heading(t('tray_needs_short', 'Choose where this comes from'), 'fa-circle-question', t('tray_needs_note', 'This template does not have it yet.')), box);
      part.classList.add('fmde-tray-ask');
      return part;
    }

    function versionPart(node, about, redraw) {
      if (!about.custom || !about.entry) return null;
      const latest = Math.max(...arr(about.entry.versions).map(Number), Number(about.entry.version) || 0);
      if (!(latest > about.ref.version)) return null;
      const next = samples.definition(about.ref.id, latest), changes = text(obj(obj(next).definition).changes);
      return block(heading(t('tray_newer', 'A newer version is available'), '', changes), button(t('tray_update', 'Update it in this template'), 'fa-arrow-up', () => {
        editor.commit([{ type: 'node.set', node_id: node.id, prop: 'props.widget', value: `${about.ref.id}@${latest}` }], 'widget-version');
        redraw();
      }));
    }

    // ---- the parts of a tray -------------------------------------------------------------------------------------

    function more(title, fillIn) {
      const inside = el('div', { class: 'fmde-tray-fields' });
      const part = el('details', { class: 'fmde-tray-more' }, el('summary', {}, fa('fa-chevron-right'), title), inside);
      let filled = false;
      const ready = () => { if (!filled) { filled = true; fillIn(inside); } };
      part.addEventListener('toggle', () => { openMore = part.open; if (part.open) ready(); });
      if (openMore) { ready(); part.open = true; }
      return part;
    }

    function remove(current) {
      const node = nodeOf(current.id);
      if (!node || editor.locked(node) || !editor.can('widget_insert')) return null;
      return button(t('tray_remove', 'Remove'), 'fa-trash', () => {
        editor.commit((current.ids || [current.id]).filter(nodeOf).map((id) => ({ type: 'node.remove', node_id: id })), 'remove');
        close();
      }, 'danger');
    }

    function bodyFor(current) {
      const body = el('div', { class: 'fmde-tray-body' }), redraw = () => draw(false);
      const add = (part) => { if (part) body.appendChild(part); };
      if (current.kind === 'template') { leave = host.template.render(body, { tools: editor, heading, note, button, openPage }) || null; return { title: host.template.title, icon: 'fa-sliders', body }; }
      if (current.kind === 'page') { editor.renderPage(body, current.id); return { title: t('tray_page', 'Page'), icon: 'fa-file', body }; }
      if (current.kind === 'document') { editor.renderDocument(body); return { title: t('tray_document', 'Document'), icon: 'fa-file-lines', body }; }
      if (current.kind === 'several') { editor.renderMulti(body); return { title: fill(t('tray_several', '{count} items'), { count: editor.picked() }), icon: 'fa-object-group', body }; }
      if (current.kind === 'field') return fieldBody(current, body);
      const node = nodeOf(current.id);
      if (!node) return null;
      const about = facts(node);
      add(gapPart(node, about, redraw));
      add(samplePart(node, about));
      const trouble = node.type === 'widget' ? samples.problem(node, editor.plainConfig(node, obj(obj(node.props).config))) : '';
      if (trouble) { const part = block(heading(t('tray_not_drawn', 'It could not be drawn'), 'fa-triangle-exclamation'), note(trouble)); part.classList.add('fmde-tray-ask'); add(part); }
      add(looksPart(node, about));
      const simple = about.fields.filter((field) => !field.advanced), advanced = about.fields.filter((field) => field.advanced);
      if (simple.length) add(block(heading(t('tray_settings', 'Settings')), fieldRows(node, about, simple, redraw)));
      if (node.type === 'image') { const part = el('div', { class: 'fmde-tray-fields' }); editor.renderImageBasics(part, node); if (part.childNodes.length) add(block(heading(t('tray_settings', 'Settings')), part)); }
      if (node.type === 'repeater') add(block(heading(t('tray_settings', 'Settings')), listFields(node)));
      if (host.sections) { const part = el('div', { class: 'fmde-tray-extra' }); host.sections(part, { node, ids: current.ids, about, redraw, tools: editor, heading, note, button }); if (part.childNodes.length) add(part); }
      add(versionPart(node, about, redraw));
      if (about.full) add(button(about.full.button, 'fa-up-right-and-down-left-from-center', () => openFull(node.id), 'wide'));
      const gone = remove(current), own = /^(table|shape|frame|text)$/.test(node.type);
      if (own) editor.renderNode(body, node.id);
      if (!own || gone) add(more(t('tray_more', 'More settings'), (inside) => {
        if (advanced.length) inside.appendChild(fieldRows(node, about, advanced, redraw));
        if (!own) editor.renderNode(inside, node.id, { settings: true });
        if (gone) inside.appendChild(el('div', { class: 'fmde-tray-foot' }, gone));
      }));
      return { title: about.title, icon: about.icon, body, about: about.explain.join('\n') };
    }

    // ---- a filled-in value ----

    const fieldSubject = (ref) => ({ kind: 'field', id: [ref.node_id, ref.block_id, ref.nth].join('/'), ref });
    let mounted = null;
    /** Where it comes from and how it is written, by the library that knows (libraries/doc-fields). Its look is the toolbar's. */
    function fieldBody(current, body) {
      const fields = root.FirstMateDocFields, blocks = root.FMVariableBlocks, place = host.variables ? host.variables() : null;
      if (fields && blocks && place) {
        const part = el('div', { class: 'fmde-tray-variable' });
        const asked = () => ({ ...place, context: blocks.contextFor(editor.definition(), current.ref.node_id), expr: current.ref.expr });
        const named = (title) => { const at = head.querySelector('.fmde-tray-title span'); if (title && subject === current && at) at.textContent = title; };
        const piece = fields.mountDetails(part, { ...asked(), accepts: 'text', canEdit: editor.canFill(current.ref),
          onChange: (change) => { const ref = editor.changeField(current.ref, change); if (ref) { current.ref = ref; named(change.title); piece.update(asked()); } },
          // Plain text: the words it shows now, as ordinary text. The tray is then the text's, or none (Doc has no text tray).
          onText: () => { const ref = current.ref; close(); if (editor.valueToText(ref) && state.mode !== 'doc') { const group = groupOf(ref.node_id); if (nodeOf(group.id)) show({ kind: 'node', id: group.id, ids: group.ids }); } } });
        mounted = { current, again: () => { piece.update(asked()); tell(); } };
        const tell = () => fields.describe({ ...asked(), exprs: [current.ref.expr] }).then((found) => named(found[0] && found[0].title), () => {});
        tell();
        leave = () => { mounted = null; piece.destroy(); };
        body.appendChild(part);
      }
      return { title: samples.label(current.ref.expr, state.doc), icon: 'fa-pen-to-square', body };
    }

    function listFields(node) {
      const box = el('div', { class: 'fmde-tray-fields' }), props = obj(node.props), set = (prop, value) => editor.commit([{ type: 'node.set', node_id: node.id, prop, value }], 'list');
      box.appendChild(editor.renderField({ key: 'columns', label: t('tray_list_columns', 'Side by side'), kind: 'number', min: 1, max: 4 }, { columns: obj(props.layout).columns || 1 }, (_, value) => set('props.layout.columns', Math.max(1, Math.min(4, Number(value) || 1)))));
      box.appendChild(editor.renderField({ key: 'gap', label: t('tray_list_gap', 'Space between'), kind: 'number', min: 0, max: 60 }, { gap: obj(props.layout).gap_pt === undefined ? 6 : obj(props.layout).gap_pt }, (_, value) => set('props.layout.gap_pt', Math.max(0, Number(value) || 0))));
      if (obj(props.break_rules).repeat_header !== undefined) box.appendChild(editor.renderField({ key: 'repeat', label: t('tray_list_titles', 'Column titles on every page'), kind: 'toggle' }, { repeat: props.break_rules.repeat_header }, (_, value) => set('props.break_rules.repeat_header', !!value)));
      return box;
    }

    /** Draws the tray for its item. `morph` is another item's settings taking the place of these. */
    function draw(morph) {
      if (!subject) return;
      if (leave) { try { leave(); } catch (error) { /* its part is gone */ } leave = null; }
      const made = bodyFor(subject);
      if (!made) { if (isOpen()) close(); return; }
      const key = `${subject.kind}:${subject.id || ''}`, top = key === drawn ? scroll.scrollTop : 0, focused = key === drawn ? focusPath() : null;
      const before = scroll.querySelector('.fmde-tray-body:not(.fmde-tray-leaving)');
      drawn = key;
      head.textContent = '';
      const title = el('div', { class: 'fmde-tray-title' }, el('span', { text: made.title }), tip(made.about));
      const x = el('button', { type: 'button', class: 'fmde-tray-x', title: t('tray_close', 'Close settings'), 'aria-label': t('tray_close', 'Close settings') }, fa('fa-xmark'));
      x.addEventListener('click', close);
      head.append(el('span', { class: 'fmde-tray-icon' }, fa(made.icon)), title, x);
      for (const old of scroll.querySelectorAll('.fmde-tray-leaving')) old.remove();
      if (morph && before && !calm() && before.animate) {
        before.classList.add('fmde-tray-leaving');
        before.style.top = `${-scroll.scrollTop}px`;
        const leave = before.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease-out', fill: 'forwards' });
        leave.onfinish = () => before.remove();
        scroll.appendChild(made.body);
        made.body.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 240, delay: 60, easing: EASE, fill: 'backwards' });
        for (const part of [head.firstChild, title]) part.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: EASE });
      } else { if (before) before.remove(); scroll.appendChild(made.body); }
      scroll.scrollTop = top;
      if (focused) { const at = scroll.querySelector(focused); if (at) at.focus({ preventScroll: true }); }
    }
    function focusPath() {
      const at = document.activeElement, row = at && scroll.contains(at) ? at.closest('[data-tray-field]') : null;
      return row ? `[data-tray-field="${row.getAttribute('data-tray-field')}"] ${at.tagName.toLowerCase()}` : null;
    }

    // ---- the full view -------------------------------------------------------------------------------------------

    const columnWords = (key) => { const words = key.replace(/_cents$/, '').replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
    function cell(value, type, key) {
      if (value === null || value === undefined || value === '') return '';
      if (type === 'money' || /_cents$/.test(key || '')) return money(value);
      if (typeof value === 'boolean') return value ? t('yes', 'Yes') : t('no', 'No');
      if (typeof value === 'object') return obj(value).name || obj(value).label || JSON.stringify(value).slice(0, 60);
      return String(value);
    }
    function table(columns, rows) {
      const body = el('tbody', {});
      for (const row of rows) body.appendChild(el('tr', {}, ...columns.map((column) => el('td', { class: column.num ? 'num' : '', text: cell(row[column.key], column.type, column.key) }))));
      return el('div', { class: 'fmde-full-scrollx' }, el('table', {}, el('thead', {}, el('tr', {}, ...columns.map((column) => el('th', { class: column.num ? 'num' : '', text: column.label })))), body));
    }
    const card = (title, words, ...children) => el('section', { class: 'fmde-full-card' }, el('h3', {}, el('span', { text: title }), tip(words)), ...children.filter(Boolean));
    const sourceWords = (source) => {
      if (!source) return t('full_no_source', 'Not connected in this template.');
      if (source.kind === 'published') return t('full_published', 'FirstMate’s live information, read as the person viewing.');
      if (source.kind === 'widget') return t('full_widget', 'Another part of this document.');
      const names = (String(source.path).match(/\b(?:params|computed|project|customer|org|doc|outputs)\.[A-Za-z_][A-Za-z0-9_]*/g) || []).map((path) => editor.fieldLabel(path.replace(/^params\./, '').replace(/^(scope|line)_rows$/, '$1_items')));
      return fill(t('full_document', 'From the document: {names}.'), { names: [...new Set(names)].join(', ') });
    };

    function fullSections(node, about) {
      const def = obj(obj(about.entry).definition), list = arr(def.samples), chosen = samples.choice(node.id), redraw = () => refreshFull();
      const sample = list.find((entry) => entry.id === chosen.sample) || list[0] || {}, out = [];
      for (const name of arr(obj(about.full).sections)) {
        if (name === 'data') {
          const parts = Object.entries(about.inputs).map(([key, input]) => {
            const value = samples.real ? undefined : obj(sample.inputs)[key], rows = input.type === 'rows' ? samples.sampleRows(node, def, sample, key) : [], source = obj(obj(node.props).inputs)[key] || input.source;
            const fields = Object.keys(obj(input.fields)).filter((field) => rows.some((row) => row && row[field] !== undefined && row[field] !== '' && row[field] !== 0));
            const columns = fields.map((field) => ({ key: field, label: columnWords(field), type: input.fields[field], num: /money|number/.test(input.fields[field]) }));
            return el('div', { class: 'fmde-full-source' }, explained(editor.fieldRow(input.label, sourcePicker(node, key, input, redraw)), `${sourceWords(source)} ${input.description || ''}`),
              input.type === 'rows' ? samples.real ? null : table(columns, rows.slice(0, 8)) : value === undefined ? null : editor.fieldRow(t('full_sample', 'In this sample'), el('span', { class: 'fmde-full-value', text: cell(value, input.type, key) })),
              rows.length > 8 ? note(fill(t('full_more_rows', 'and {count} more'), { count: rows.length - 8 })) : null);
          });
          out.push(card(t('full_data', 'What it reads'), samples.real ? '' : t('full_data_note', 'The rows are this sample’s. A real document shows its own.'), ...parts));
        }
        if (name === 'price_book_lines' && host.priceBookLines) out.push(priceBookCard());
        if (name === 'settings') out.push(card(t('full_settings', 'Settings'), '', fieldRows(node, about, about.fields, redraw)));
        if (name === 'outputs' && Object.keys(about.outputs).length) {
          const given = samples.outputs(node, editor.plainConfig(node, obj(obj(node.props).config)));
          out.push(card(t('full_outputs', 'What it gives the rest of the document'), t('full_outputs_note', 'Other parts can use these.'), table([{ key: 'label', label: t('full_value', 'Value') }, { key: 'sample', label: samples.real ? t('full_here', 'In this document') : t('full_sample', 'In this sample') }],
            Object.entries(about.outputs).map(([key, output]) => ({ label: output.label, sample: Array.isArray(given[key]) ? fill(t('full_rows', '{count} rows'), { count: given[key].length }) : cell(given[key], output.type, key) })))));
        }
      }
      return out;
    }

    /** A line's quantity rule with the way to change it, in the price book, for every document that uses it. */
    function ruleCell(line, reload) {
      const box = el('div', { class: 'fmde-full-rule' }), words = el('span', { text: line.formula || t('full_by_hand', 'Entered by hand') });
      const edit = button(t('full_edit_rule', 'Edit in price book'), 'fa-pen', () => {
        const go = button(t('full_edit_rule_open', 'Open price book'), '', () => {
          rest(true);
          host.editPriceBookRule({ item_id: line.item_id, name: line.name }, () => { void reload().then(() => { const again = document.querySelector(`.fmde-full [data-rule-item="${line.item_id}"]`); if (again) again.focus(); }); });
        });
        go.classList.add('fmde-full-edit');
        const cancel = button(t('full_edit_rule_cancel', 'Cancel'), '', () => rest(true));
        cancel.classList.add('fmde-full-edit');
        box.replaceChildren(el('strong', { role: 'alert', text: t('full_edit_rule_warning', 'Changes every proposal and materials list that uses this rule') }), el('span', { class: 'fmde-full-yesno' }, go, cancel));
        go.focus();
      });
      edit.classList.add('fmde-full-edit');
      edit.setAttribute('data-rule-item', line.item_id);
      edit.setAttribute('aria-label', `${t('full_edit_rule', 'Edit in price book')}: ${line.name}`);
      edit.title = t('full_edit_rule_warning', 'Changes every proposal and materials list that uses this rule');
      const rest = (focus) => { box.replaceChildren(words, edit); if (focus) edit.focus(); };
      rest(false);
      return box;
    }

    /** How the organization's own price book turns measurements into lines, with measurements to try. */
    const priceBookAsked = { piece: '', measurements: {} };
    function priceBookCard() {
      const part = card(t('full_price_book', 'How your price book makes the lines'), t('full_price_book_tip', 'Try some measurements. Nothing here is saved.'));
      const area = el('div', {});
      part.appendChild(area);
      part.setAttribute('data-keep', 'price-book');
      const asked = priceBookAsked;
      // The assistant may have changed a rule: the results are read again when it answers.
      const replied = () => { if (!part.isConnected) { root.removeEventListener('fm:agentic-flow:reply', replied); return; } if (!(area.contains(document.activeElement) && document.activeElement.tagName === 'INPUT')) void load(); };
      root.addEventListener('fm:agentic-flow:reply', replied);
      async function load(first) {
        let answer;
        try { answer = await host.priceBookLines(asked); } catch (error) { area.textContent = ''; area.appendChild(note(text(error && error.message) || t('full_price_book_failed', 'The price book could not be read.'))); return; }
        if (!part.isConnected && !first) return;
        const active = document.activeElement && area.contains(document.activeElement) ? document.activeElement.getAttribute('data-measure') : '';
        area.textContent = '';
        const chips = el('div', { class: 'fmde-tray-chips' });
        for (const piece of arr(answer.pieces)) {
          const chip = el('button', { type: 'button', class: 'fmde-tray-chip', 'aria-pressed': String(piece.id === answer.piece), text: piece.title });
          chip.addEventListener('click', () => { asked.piece = piece.id; asked.measurements = {}; void load(); });
          chips.appendChild(chip);
        }
        const measures = el('div', { class: 'fmde-full-measures' });
        for (const entry of arr(answer.measurements)) {
          const input = el('input', { type: 'number', min: 0, step: 'any', value: entry.value, 'data-measure': entry.key });
          input.addEventListener('change', () => { asked.measurements[entry.key] = input.value; void load(); });
          measures.appendChild(el('label', {}, `${entry.label} (${entry.unit})`, input));
        }
        area.append(chips, measures);
        if (answer.problem) area.appendChild(note(answer.problem));
        else {
          const lines = table([{ key: 'name', label: t('full_line', 'Line') }, { key: 'formula', label: t('full_formula', 'Quantity comes from') }, { key: 'quantity_words', label: t('full_quantity', 'Quantity'), num: true }, { key: 'unit_price_cents', label: t('full_price', 'Price'), num: true }, { key: 'amount_cents', label: t('full_amount', 'Amount'), num: true }],
            arr(answer.lines).map((line) => Object.assign({}, line, { quantity_words: `${Number(line.quantity).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${line.unit}` })));
          if (answer.can_edit && host.editPriceBookRule) arr(answer.lines).forEach((line, at) => {
            const spot = lines.querySelectorAll('tbody tr')[at];
            if (spot && line.item_id) spot.children[1].replaceChildren(ruleCell(line, () => load()));
          });
          area.appendChild(lines);
          area.appendChild(el('div', { class: 'fmde-full-total' }, el('span', { text: t('full_total', 'Total') }), el('span', { text: money(answer.total_cents) })));
        }
        if (active) { const at = area.querySelector(`[data-measure="${active}"]`); if (at) at.focus(); }
      }
      void load(true);
      return part;
    }

    function refreshFull() {
      if (!full) return;
      if (full.page) return;
      const node = nodeOf(full.id);
      if (!node) { closeFull(); return; }
      const about = facts(node), tops = [full.left.scrollTop, full.right.scrollTop];
      full.title.replaceChildren(el('span', { text: text(obj(about.full).title) || about.title }));
      const steps = tip(about.explain.join('\n'));
      if (steps) full.title.appendChild(steps);
      const page = el('div', { class: 'fmde-full-page' }), sample = samplePart(node, about, () => { redrawPage(); refreshRight(); });
      const redrawPage = async () => {
        const width = Math.max(300, Math.min(560, Number(obj(node.frame).w) || 540)) + 28, scale = Math.min(1.35, Math.max(0.5, (full ? full.left.clientWidth - 42 : 560) / (width * 96 / 72)));
        const hold = el('div', { style: { position: 'absolute', visibility: 'hidden', left: '0', top: '0' } });
        page.appendChild(hold);
        const stage = await picture(hold, node, facts(node), obj(obj(node.props).config), scale);
        if (!stage || !page.isConnected) { hold.remove(); return; }
        await new Promise((done) => root.requestAnimationFrame(done));
        for (const old of [...page.children]) if (old !== hold) old.remove();
        hold.removeAttribute('style');
        const inside = [...stage.querySelectorAll('.fmdoc-page-content [data-node-id]')], box = stage.querySelector('.fmdoc-page') || stage;
        if (inside.length) page.style.height = `${Math.ceil(Math.max(...inside.map((entry) => entry.getBoundingClientRect().bottom)) - box.getBoundingClientRect().top + 18)}px`;
      };
      const refreshRight = () => { const at = full.right.scrollTop; const parts = fullSections(nodeOf(full.id), facts(nodeOf(full.id))); const keep = full.right.querySelector('[data-keep]'); full.right.textContent = ''; for (const part of parts) full.right.appendChild(keep && part.dataset.keep ? keep : part); full.right.scrollTop = at; };
      full.left.textContent = '';
      full.left.appendChild(el('section', { class: 'fmde-full-card' }, page));
      if (sample) full.left.appendChild(el('section', { class: 'fmde-full-card', style: { padding: '12px' } }, sample));
      full.right.textContent = '';
      for (const part of fullSections(node, about)) full.right.appendChild(part);
      full.left.scrollTop = tops[0]; full.right.scrollTop = tops[1];
      void redrawPage();
    }

    const covered = () => [...dom.root.children].filter((child) => !child.classList.contains('fmde-full') && !child.classList.contains('fmde-menu'));
    /** The right side becomes this item's own page. The document stays as it is underneath, and comes back the same. */
    function openFull(id) {
      const node = nodeOf(id);
      if (!node || !facts(node).full) return false;
      if (full && full.page) closeFull();
      if (full) { if (full.id !== id) { full.id = id; refreshFull(); } return true; }
      return cover(id, null);
    }
    /** The same, for a page of the host's own: { title, render(container) -> cleanup }. */
    function openPage(page) { if (full) closeFull(); return cover('', page); }
    function cover(id, page) {
      editor.commitText();
      const back = el('button', { type: 'button', class: 'fmde-full-back' }, fa('fa-arrow-left'), t('full_back', 'Back to document'));
      const title = el('div', { class: 'fmde-full-title', role: 'heading', 'aria-level': '2' });
      const left = el('div', { class: 'fmde-full-col' }), right = el('div', { class: 'fmde-full-col' });
      const view = el('div', { class: 'fmde-full', tabindex: '-1' }, el('div', { class: 'fmde-full-top' }, back, title), el('div', { class: 'fmde-full-body' }, el('div', { class: 'fmde-full-grid' }, left, right)));
      const scrolls = [dom.canvas.scrollTop, dom.canvas.scrollLeft, scroll.scrollTop];
      back.addEventListener('click', () => closeFull());
      view.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape' && !/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) closeFull(); });
      full = { id, page, view, title, left, right, scrolls, leave: null };
      if (getComputedStyle(dom.root).position === 'static') dom.root.style.position = 'relative';
      dom.root.appendChild(view);
      const under = covered();
      for (const part of under) { part.inert = true; part.classList.add('fmde-covered'); }
      if (page) {
        title.textContent = page.title;
        const only = el('div', { class: 'fmde-full-card fmde-full-own' });
        view.lastChild.firstChild.replaceWith(el('div', { class: 'fmde-full-col' }, only));
        full.leave = page.render(only) || null;
      } else refreshFull();
      if (!calm() && view.animate) {
        view.animate([{ opacity: 0, transform: 'translateX(48px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE });
        for (const part of under) part.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-32px)' }], { duration: 220, easing: EASE, fill: 'forwards' }).id = 'fmde-full';
      } else for (const part of under) part.style.opacity = '0';
      view.focus({ preventScroll: true });
      editor.emit('fullview', { open: true, id });
      return true;
    }
    function closeFull() {
      if (!full) return false;
      const { view, scrolls, id, leave: done } = full;
      if (done) { try { done(); } catch (error) { /* gone */ } }
      full = null;
      for (const part of covered()) {
        part.inert = false; part.classList.remove('fmde-covered'); part.style.opacity = '';
        for (const move of part.getAnimations ? part.getAnimations() : []) if (move.id === 'fmde-full') move.cancel();
        if (!calm() && part.animate) part.animate([{ opacity: 0, transform: 'translateX(-32px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: EASE });
      }
      view.inert = true;
      if (!calm() && view.animate) view.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(48px)' }], { duration: 200, easing: EASE, fill: 'forwards' }).onfinish = () => view.remove();
      else view.remove();
      if (subject && subject.kind !== 'template') draw(false);
      dom.canvas.scrollTop = scrolls[0]; dom.canvas.scrollLeft = scrolls[1]; scroll.scrollTop = scrolls[2];
      editor.emit('fullview', { open: false, id });
      return true;
    }

    return {
      subjectOf, subjectAt, offers, itemOf, parts: (id) => groupOf(id).ids, show, close, openFull, closeFull, isOpen,
      showNode(id) { const group = groupOf(id); if (nodeOf(group.id)) show({ kind: 'node', id: group.id, ids: group.ids }); },
      /** Something was selected another way than by a click on the page: an open tray goes to it. */
      follow(ids) {
        if (!isOpen() || full) return;
        if (ids.length > 1) { show({ kind: 'several', id: ids.join(' ') }); return; }
        const node = nodeOf(ids[0]);
        if (!node || (node.type === 'frame' && !framed(node)) || (node.type === 'text' && state.mode === 'doc')) return;
        const group = groupOf(ids[0]);
        show({ kind: 'node', id: group.id, ids: group.ids });
      },
      /** Several were selected and are not any more: nothing to say, and the keyboard stays where it is. */
      settle() { if (isOpen() && !full && subject && subject.kind === 'several' && editor.picked() < 2) { editor.setOpen(false); subject = null; emit(); } },
      /** The value selected in the text. */
      field(then) {
        if (state.field) show(fieldSubject(state.field));
        if (then) (function ask(tries) { const at = tray.querySelector(`[data-do="${then}"]`); if (at) at.click(); else if (tries) setTimeout(() => ask(tries - 1), 80); })(40);
      },
      showTemplate() { if (isOpen() && subject && subject.kind === 'template') close(); else show({ kind: 'template' }); },
      showOther(kind, id) { show({ kind, id }); }, openPage,
      hasTemplate: () => !!(host.template && host.template.render),
      subject: () => (subject ? Object.assign({}, subject) : null),
      fullView: () => (full ? full.id : ''),
      /** The document changed, or the item was drawn again. */
      refresh(reason) {
        if (subject && subject.kind === 'field') {
          if (reason === 'render') return;
          const ref = editor.fieldNow(subject.ref);
          if (!ref) { close(); return; }
          const changed = ref.expr !== subject.ref.expr;
          subject.ref = ref; subject.id = fieldSubject(ref).id;
          if (changed && mounted) mounted.again();
          return;
        }
        if (subject && subject.kind === 'node' && !nodeOf(subject.id)) { close(); return; }
        if (subject && subject.kind === 'several' && editor.picked() < 2) { if (reason !== 'render') close(); return; }
        if (reason === 'render') return;
        if (full && full.page) return;
        if (full) { if (!full.view.contains(document.activeElement) || document.activeElement === full.view) refreshFull(); return; }
        if (isOpen() && subject && subject.kind !== 'template' && (reason === 'history' || !(scroll.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)))) draw(false);
      },
      destroy() { if (full) full.view.remove(); tray.remove(); }
    };
  }

  return { create, styles, tip, tipHtml };
});
