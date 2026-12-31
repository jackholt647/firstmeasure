/**
 * FMPresentationTaps: what a tap does, in the presentation editor (docs/architecture/presentation-visuals.md, "Taps").
 *
 * "When clicked" for any element and for what is inside a widget (a point, an answer, a chapter), the pop-ups that hang
 * under their slides, and the parts of a holder that show one at a time (tabs, a list that opens, a card that turns).
 * FMPresentationEditor makes one of these and asks it; every change goes through the editor's commands, so one undo
 * takes back one thing.
 *
 *   const taps = FMPresentationTaps.create(host)   // host: what create() takes apart below
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));
  const attr = (value) => CSS.escape(String(value ?? ''));
  const Actions = () => root.FMPresentActions, Widgets = () => root.FMSlideWidgets || null;
  const PLAYS = /^doc\.(video|audio|video_swipe)@/, MODES = [['toggle', 'Show or hide'], ['show', 'Show'], ['hide', 'Hide'], ['only', 'Show only this']];

  const CSS_TEXT = `
.fmpe .fmwe-ch-pstrip.fmpe-tall:not(.hidden){max-height:156px}.fmpe .fmwe-ch-pagecard .label{flex:none}
.fmpe-pops{flex:none;display:flex;justify-content:center;gap:3px;height:22px;padding:0 2px}
.fmpe .fmde-stage .fmdoc-page[data-fmde-current]{left:var(--fmpe-mid,0)}
.fmpe .fmpe-pop{display:flex;align-items:center;gap:5px;min-width:22px;height:20px;padding:0 6px;border:0;border-radius:7px;background:var(--fm-surface-3,#eef0f3);color:var(--fm-text-3,#667085);font:inherit;font-size:9.5px;font-weight:700;line-height:1;cursor:pointer;overflow:hidden;transition:background .14s ease,color .14s ease}
.fmpe-pop i{flex:none;font-size:9px}.fmpe-pop span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmpe .fmpe-pop:hover{color:var(--fm-text,#101828)}.fmpe .fmpe-pop.on{background:var(--fmwe-primary);color:#fff}
.fmpe .fmwe-ch-pagecard.fmpe-holds .thumb{border-color:var(--fmwe-primary)}.fmpe .fmwe-ch-pagecard.fmpe-holds .label{color:var(--fmwe-primary)}
.fmpe-up{position:absolute;left:12px;top:10px;z-index:30;display:flex;align-items:center;gap:7px;height:32px;padding:0 13px 0 11px;border:0;border-radius:16px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);font:700 12px/1 Inter,ui-sans-serif,system-ui,sans-serif;box-shadow:0 2px 10px rgba(16,24,40,.16);cursor:pointer;animation:fmpe-up .2s cubic-bezier(.2,.8,.25,1)}
.fmpe-up[hidden]{display:none}.fmpe-up:hover{color:var(--primary-readable,var(--fmwe-primary))}@keyframes fmpe-up{from{opacity:0;transform:translateX(-8px)}}
.fmpe .fmde-stage [data-fmpe-off]{display:none!important}
.fmpe .fmde-stage [data-fmpe-later]:not([data-fmpe-picked]){opacity:.5}
.fmpe .fmde-stage [data-fmpe-picked]{outline:3px solid var(--fmde-accent,var(--primary,#d93025));outline-offset:2px}
.fmpe.is-picking .fmde-overlay{cursor:crosshair}.fmpe.is-picking .fmde-selbox{opacity:0}.fmpe.is-picking-slide .fmwe-ch-pagecard:hover .thumb{border-color:var(--fmwe-primary);box-shadow:0 0 0 3px var(--fmwe-tint)}
.fmpe-sides{position:fixed;z-index:2147483150;display:flex;gap:2px;padding:3px;border-radius:11px;background:var(--fm-surface,#fff);box-shadow:0 4px 16px rgba(16,24,40,.2);font:600 11.5px/1 Inter,ui-sans-serif,system-ui,sans-serif}.fmpe-sides[hidden]{display:none}
.fmpe .fmpe-sides button{height:26px;padding:0 11px;border:0;border-radius:8px;background:none;color:var(--fm-text-2,#475467);font:inherit;cursor:pointer}.fmpe .fmpe-sides button.on{background:var(--fmde-accent,var(--primary,#d93025));color:var(--on-primary,#fff)}
.fmpe-what{display:flex;flex-direction:column;gap:7px;min-width:0}
.fmpe-what .fmpe-two{display:flex;gap:6px;align-items:center}.fmpe-what .fmpe-two>:first-child{flex:1;min-width:0}
.fmpe .fmpe-mini{flex:none;display:grid;place-items:center;width:30px;height:28px;border:1px solid var(--fm-border,rgba(17,24,39,.12));border-radius:7px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);font-size:11px;cursor:pointer}.fmpe .fmpe-mini:hover{border-color:var(--fmde-accent);color:var(--primary-readable,var(--fmde-accent))}
.fmpe-chosen{display:flex;flex-wrap:wrap;gap:5px}
.fmpe-chosen>span{display:inline-flex;align-items:center;gap:2px;max-width:100%;height:26px;padding:0 3px 0 9px;border-radius:8px;background:var(--fm-surface-3,#eef0f3);color:var(--fm-text,#101828);font-size:11.5px;font-weight:600}.fmpe-chosen>span>b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.fmpe .fmpe-chosen button{display:grid;place-items:center;width:20px;height:20px;border:0;border-radius:5px;background:none;color:var(--fm-text-3,#667085);font-size:9.5px;cursor:pointer}.fmpe .fmpe-chosen button:hover{background:var(--fm-hover,rgba(17,24,39,.08));color:var(--fm-text,#101828)}
.fmpe .fmpe-chosen>button{width:auto;height:26px;padding:0 10px;display:inline-flex;align-items:center;gap:6px;border:1px dashed var(--fm-border-strong,rgba(17,24,39,.25));border-radius:8px;font:inherit;font-size:11.5px;font-weight:600}
.fmpe-gone{color:var(--fm-danger,#b42318);font-size:11.5px;font-weight:600}
.fmpe-edit{position:fixed;z-index:2147483160;margin:0;padding:0 2px;border:0;border-radius:3px;outline:2px solid var(--fmde-accent,var(--primary,#d93025));background:#fff;color:#101828;resize:none;overflow:hidden;box-sizing:border-box}
.fmpe-parts{display:flex;flex-direction:column;gap:5px}
.fmpe-parts>div{display:flex;align-items:center;gap:3px;border-radius:7px;background:var(--fm-surface,#fff)}.fmpe-parts input{flex:1;min-width:0}
.fmpe-parts .on input{border-color:var(--fmde-accent)}
@media (prefers-reduced-motion:reduce){.fmpe-up{animation:none}}
`;

  function create(host) {
    const { M, opts, frame, page: pageEl, current, getDoc, getDocCached, apply, toast, esc, icon, nodeName, findNode, background, holder } = host;
    if (!document.getElementById('fmpe-taps')) { const style = document.createElement('style'); style.id = 'fmpe-taps'; style.textContent = CSS_TEXT; document.head.appendChild(style); }
    const visual = () => host.visual();
    const active = new Map();   // group -> the element shown on the canvas now
    let picking = null, editing = null;
    const el = (tag, cls, words) => { const node = document.createElement(tag); if (cls) node.className = cls; if (words !== undefined) node.textContent = words; return node; };
    const press = (cls, html, title, run) => { const node = el('button', cls); node.type = 'button'; node.innerHTML = html; if (title) { node.title = title; node.setAttribute('aria-label', title); } node.addEventListener('click', (event) => { event.stopPropagation(); run(event); }); return node; };
    const choose = (value, list, commit, title) => {
      const select = el('select', 'fmde-input fmde-select');
      const add = (parent, entries) => entries.forEach((entry) => { if (entry.group) { const group = document.createElement('optgroup'); group.label = entry.group; add(group, entry.options); if (entry.options.length) parent.appendChild(group); return; } const option = document.createElement('option'); [option.value, option.textContent] = entry; option.selected = entry[0] === value; parent.appendChild(option); });
      add(select, list); if (title) select.setAttribute('aria-label', title);
      select.addEventListener('change', () => commit(select.value)); select.addEventListener('keydown', (event) => event.stopPropagation());
      return select;
    };
    const field = (value, commit, placeholder, title) => { const input = el('input', 'fmde-input'); input.type = 'text'; input.value = value || ''; input.placeholder = placeholder || ''; if (title) input.setAttribute('aria-label', title); input.addEventListener('change', () => commit(input.value)); input.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Enter') input.blur(); }); return input; };

    // -------------------------------------------------------------- pop-ups
    const isPopup = (page) => !!Actions().popupOf(page);
    const slides = (doc) => Actions().slides(doc);
    const ownerOf = (doc, id) => Actions().owners(doc).get(id) || '';
    /** The slide being worked on: the one on the canvas, or the one the pop-up on the canvas hangs under. */
    const slideId = (doc) => { const id = current(), page = obj(M.findPage(doc, id)).page; return page && isPopup(page) ? ownerOf(doc, id) || text(obj(slides(doc)[0]).id) : id; };
    const nameOf = (doc, id) => { const page = obj(M.findPage(doc, id)).page; if (!page) return ''; const at = slides(doc).findIndex((entry) => entry.id === id); return at >= 0 ? `${at + 1} \u00b7 ${text(page.name) || `Slide ${at + 1}`}` : text(page.name) || 'Pop-up'; };
    const freeName = (doc, name) => { const taken = new Set(arr(doc.pages).map((page) => text(page.name))); let at = 1, next = name; while (taken.has(next)) { at += 1; next = `${name} ${at}`; } return next; };
    /** A pop-up always knows its own size, so the canvas, the pictures and the presentation agree on it. */
    const popupProps = (doc, style, more) => { const size = Actions().popupSize({ popup: { style } }, M.paperDimensions(doc)); return { style, w_pt: size.w, h_pt: size.h, ...more }; };
    const popupSize = (doc, page) => Actions().popupSize(page, M.paperDimensions(doc));

    /** A new pop-up after its slide, from a template (FMSlideWidgets.popups) or empty: { page, commands }. */
    function makePopup(doc, options) {
      const ask = obj(options), template = arr(obj(Widgets()).popups).find((entry) => entry.id === ask.template) || null, popup = popupProps(doc, text(ask.style) || (template ? template.style : 'window'));
      const page = M.createPage('custom', { name: freeName(doc, text(ask.name) || (template && template.id !== 'blank' ? template.name : 'Pop-up')), children: [] });
      page.popup = popup;
      const size = { w: popup.w_pt, h: popup.h_pt };
      page.children = [background(doc, '#ffffff', size), ...(template ? template.build(M, size) : [])];
      const under = text(ask.slide) || slideId(doc), hung = Actions().popupsOf(doc, under), last = hung.length ? hung[hung.length - 1].id : under, after = M.findPage(doc, last);
      return { page, commands: [{ type: 'page.insert', page, index: after ? after.index + 1 : undefined }] };
    }
    /** Make one and go to it. `link(action)` gives the commands that make something open it. */
    function newPopup(options, link) {
      const doc = getDoc(), made = makePopup(doc, options);
      const result = apply([...made.commands, ...(link ? arr(link({ type: 'open', page: made.page.id })) : [])], 'new-popup');
      if (result && result.ok === false) { toast('Could not add a pop-up here.', false); return ''; }
      visual().showPage(made.page.id);
      return made.page.id;
    }
    /** Commands that take away every tap that names one of these pages. */
    function forget(doc, ids) {
      const gone = new Set(ids), commands = [];
      arr(doc.pages).filter((page) => !gone.has(page.id)).forEach((page) => M.walkNodes({ ...doc, pages: [page] }, (node) => {
        const props = Actions().rewrite(node, (action) => ((action.type === 'open' || action.type === 'goto') && gone.has(action.page) ? null : action));
        if (props) commands.push({ type: 'node.set', node_id: node.id, prop: 'props', value: props });
      }));
      return commands;
    }
    /** The pop-ups that go with a slide: those only it leads to. */
    function goesWith(doc, id) {
      const left = { ...doc, pages: arr(doc.pages).filter((page) => page.id !== id) }, held = new Set(), reach = (page) => Actions().opens(page).forEach((next) => { const found = arr(left.pages).find((entry) => entry.id === next); if (found && isPopup(found) && !held.has(next)) { held.add(next); reach(found); } });
      slides(left).forEach(reach);
      return Actions().popupsOf(doc, id).map((page) => page.id).filter((entry) => !held.has(entry));
    }
    function removePopup(id) {
      const doc = getDoc(), back = ownerOf(doc, id);
      if (id === current()) visual().showPage(back);
      apply([...forget(doc, [id]), { type: 'page.remove', page_id: id }], 'delete-popup');
    }
    function renamePopup(id, name) { if (text(name)) apply([{ type: 'page.set', page_id: id, prop: 'name', value: text(name) }]); }
    function copyPopup(id) {
      const doc = getDoc(), found = M.findPage(doc, id);
      if (!found) return '';
      const copy = host.copyOf(doc, found.page);
      copy.page.name = freeName(doc, `${text(found.page.name) || 'Pop-up'} copy`);
      apply([copy.assemblies ? { type: 'doc.set', prop: 'assemblies', value: copy.assemblies } : null, { type: 'page.insert', page: copy.page, index: found.index + 1 }], 'duplicate-popup');
      visual().showPage(copy.page.id);
      return copy.page.id;
    }
    /** A slide's copies of its own pop-ups, with the taps of the copy leading to them. `made` is the copied slide. */
    function copyHung(doc, id, made) {
      const map = new Map(), pages = [];
      let assemblies = null;
      Actions().popupsOf(doc, id).forEach((page) => { const copy = host.copyOf({ ...doc, assemblies: assemblies || doc.assemblies }, page); copy.page.name = text(page.name); map.set(page.id, copy.page.id); if (copy.assemblies) assemblies = copy.assemblies; pages.push(copy.page); });
      if (map.size) [made, ...pages].forEach((page) => M.walkNodes({ ...doc, pages: [page] }, (node) => { const props = Actions().rewrite(node, (action) => (action.type === 'open' && map.has(action.page) ? { ...action, page: map.get(action.page) } : action)); if (props) node.props = props; }));
      return { pages, assemblies };
    }
    /** What has to move for a slide to stand somewhere else, its pop-ups with it. */
    function moveCommands(doc, id, targetId, after) {
      const hung = Actions().popupsOf(doc, id).map((page) => page.id), block = [id, ...hung], rest = arr(doc.pages).map((page) => page.id).filter((entry) => !block.includes(entry));
      let at = rest.indexOf(targetId);
      if (at < 0) return [];
      if (after) { at += 1; while (at < rest.length && isPopup(obj(M.findPage(doc, rest[at])).page)) at += 1; }
      const wanted = [...rest.slice(0, at), ...block, ...rest.slice(at)], order = arr(doc.pages).map((page) => page.id), commands = [];
      wanted.forEach((entry, index) => { const from = order.indexOf(entry); if (from === index) return; order.splice(index, 0, order.splice(from, 1)[0]); commands.push({ type: 'page.move', page_id: entry, index }); });
      return commands;
    }
    /** An older pop-up without a size of its own gets the one it was shown at. */
    function settlePopup(id) { const doc = getDoc(), page = obj(M.findPage(doc, id)).page; if (!page || !isPopup(page) || (page.popup.w_pt && page.popup.h_pt)) return; apply([{ type: 'page.set', page_id: id, prop: 'popup', value: { ...page.popup, w_pt: popupSize(doc, page).w, h_pt: popupSize(doc, page).h } }]); }
    function setPopup(id, patch) {
      const doc = getDoc(), page = obj(M.findPage(doc, id)).page;
      if (!page) return;
      const before = popupSize(doc, page), next = { ...page.popup, ...patch };
      if (patch.style) Object.assign(next, popupProps(doc, patch.style));
      for (const key of Object.keys(next)) if (next[key] === undefined || next[key] === null) delete next[key];
      const size = Actions().popupSize({ popup: next }, M.paperDimensions(doc)), commands = [{ type: 'page.set', page_id: id, prop: 'popup', value: next }];
      // What reaches the edges goes on reaching them.
      // The rest keeps its place in it: a pop-up turned from a side into a window is not left half empty or cut off.
      const wide = size.w / before.w, tall = size.h / before.h, near = (value) => Math.round(value * 100) / 100;
      // Words get smaller with it, so they still fit; and larger again on the way back.
      const lettered = !patch.style || Math.abs(wide - 1) < .1 ? 1 : wide < 1 ? Math.max(.6, wide) : Math.min(1 / .6, wide);
      const pt = (value) => (typeof value === 'number' ? Math.max(9, Math.round(value * lettered * 2) / 2) : value);
      const letter = (props) => ({ ...props, blocks: arr(obj(props).blocks).map((block) => ({ ...block, ...(arr(block.runs).length ? { runs: block.runs.map((run) => ('size_pt' in run ? { ...run, size_pt: pt(run.size_pt) } : run)) } : {}) })) });
      const fit = (node) => { const f = obj(node.frame), high = typeof f.h === 'number', still = node.type === 'text'; return { ...f, x: near(f.x * wide), y: near(f.y * tall), w: near(f.w * wide), ...(high ? { h: near(still ? Math.max(f.h * tall, Math.min(f.h * lettered, Math.max(0, size.h - f.y * tall))) : f.h * tall) } : {}) }; };
      const inner = (list) => arr(list).map((child) => ({ ...child, frame: fit(child), ...(child.type === 'text' && lettered !== 1 ? { props: letter(child.props) } : {}), ...(arr(child.children).length ? { children: inner(child.children) } : {}) }));
      if (Math.abs(wide - 1) > .002 || Math.abs(tall - 1) > .002) arr(page.children).forEach((node) => {
        const f = obj(node.frame), whole = Math.abs(f.w - before.w) < 1.5 && !f.x;
        commands.push({ type: 'node.set', node_id: node.id, prop: 'frame', value: { ...fit(node), ...(whole ? { x: 0, w: size.w } : {}), ...(Math.abs(f.h - before.h) < 1.5 && !f.y ? { y: 0, h: size.h } : {}) } });
        if (node.type === 'text' && lettered !== 1) commands.push({ type: 'node.set', node_id: node.id, prop: 'props.blocks', value: letter(node.props).blocks });
        if (arr(node.children).length && node.type === 'frame') commands.push({ type: 'node.set', node_id: node.id, prop: 'children', value: inner(node.children) });
      });
      apply(commands, 'popup-look');
      visual().zoom('fit-width');
    }

    /** The strip: a slide's pop-ups hang under it, small. */
    function strip(card, entry) {
      const doc = getDocCached(), list = Actions().popupsOf(doc, entry.id), now = current();
      if (list.some((page) => page.id === now)) { card.classList.add('fmpe-holds'); requestAnimationFrame(() => { if (card.isConnected) card.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }); }
      card.parentElement?.classList.toggle('fmpe-tall', Actions().popups(doc).length > 0);
      if (!list.length) return;
      const row = el('div', 'fmpe-pops'), shown = list.slice(0, 5);
      shown.forEach((page) => {
        const style = Actions().POPUPS.find((item) => item.style === obj(page.popup).style) || Actions().POPUPS[0], pill = press(`fmpe-pop${page.id === now ? ' on' : ''}`, `${icon(style.icon)}<span>${esc(text(page.name) || 'Pop-up')}</span>`, text(page.name) || 'Pop-up', () => { if (page.id === current()) menu(pill, page.id); else visual().showPage(page.id); });
        pill.setAttribute('data-fmpe-popup', page.id);
        pill.addEventListener('contextmenu', (event) => { event.preventDefault(); event.stopPropagation(); menu(pill, page.id); });
        row.appendChild(pill);
      });
      if (list.length > shown.length) row.appendChild(press('fmpe-pop', `+${list.length - shown.length}`, 'More pop-ups', (event) => frame().menu(event.currentTarget, list.slice(5).map((page) => ({ icon: 'fa-window-restore', label: text(page.name) || 'Pop-up', run: () => visual().showPage(page.id) })))));
      row.addEventListener('pointerdown', (event) => event.stopPropagation());
      card.appendChild(row);
    }
    function menu(anchor, id) {
      frame().menu(anchor, [
        { icon: 'fa-pen', label: 'Rename', run: () => { visual().showPage(id); requestAnimationFrame(() => holder.querySelector('[data-fmpe-popup-name]')?.focus()); } },
        { icon: 'fa-clone', label: 'Duplicate', run: () => copyPopup(id) },
        { icon: 'fa-trash', label: 'Delete', danger: true, run: () => removePopup(id) }
      ]);
    }
    const up = press('fmpe-up', '', '', () => back());
    /** A pop-up is smaller than the canvas is wide: it stays in the middle of what is seen when a panel opens beside it. */
    let watched = null;
    const middle = () => { if (watched && !up.hidden) watched.scrollLeft = Math.round((watched.scrollWidth - watched.clientWidth) / 2); };
    const sized = root.ResizeObserver ? new root.ResizeObserver(() => { middle(); holder.querySelector('.fmwe-ch-pagecard.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); requestAnimationFrame(placeSides); }) : null;
    const keepMiddle = () => { const canvas = holder.querySelector('.fmde-canvas'); if (canvas && canvas !== watched) { if (watched) sized?.unobserve(watched); watched = canvas; sized?.observe(canvas); } middle(); };
    up.hidden = true;
    /** Back to the slide, on what opens this pop-up. */
    function back() {
      const doc = getDoc(), id = current(), to = ownerOf(doc, id);
      let opener = '';
      arr(doc.pages).filter((page) => page.id === to).forEach((page) => M.walkNodes({ ...doc, pages: [page] }, (node) => { if (!opener && Actions().actionsOf(node).some((action) => action.type === 'open' && action.page === id)) opener = node.id; }));
      visual().showPage(to);
      if (opener) visual().select([opener]);
    }

    /** Design, with nothing selected in a pop-up: the pop-up itself. */
    function popupPanel(ctx, page) {
      const ui = ctx.ui, doc = getDoc(), paper = M.paperDimensions(doc), size = popupSize(doc, page), popup = page.popup;
      const head = ui.sectionBox(null), row = ui.el('div', { class: 'fmde-inspector-head' }, ui.el('span', { class: 'fmde-inspector-type', html: icon('fa-window-restore') }), ui.el('span', { text: 'Pop-up', style: { flex: '1' } }));
      row.append(press('fmpe-ibtn', icon('fa-clone'), 'Duplicate', () => copyPopup(page.id)), press('fmpe-ibtn danger', icon('fa-trash'), 'Delete', () => removePopup(page.id)));
      head.body.appendChild(row);
      const name = ui.textInputField(page.name || '', (value) => renamePopup(page.id, value), { placeholder: 'Pop-up' }); name.setAttribute('data-fmpe-popup-name', '');
      head.body.appendChild(ui.fieldRow('Name', name));
      const opened = arr(doc.pages).some((entry) => Actions().opens(entry).includes(page.id));
      if (!opened) head.body.appendChild(ui.el('p', { class: 'fmpe-hint', text: 'Nothing opens it yet.' }));
      ctx.target.appendChild(head.root);
      const templates = arr(obj(Widgets()).popups).filter((entry) => entry.id !== 'blank');
      if (templates.length && arr(page.children).every((node) => node.name === 'Background')) {
        const start = ui.sectionBox('Start with', { persistKey: 'fmpe:popup-start' }), tiles = ui.el('div', { class: 'fmpe-tiles' });
        templates.forEach((entry) => { const tile = press('fmpe-tile', `${icon(entry.icon)}<span>${esc(entry.name)}</span>`, '', () => fill(page.id, entry)); tile.setAttribute('data-fmpe-popup-start', entry.id); tiles.appendChild(tile); });
        start.body.appendChild(tiles); ctx.target.appendChild(start.root);
      }
      const look = ui.sectionBox('Opens as', { persistKey: 'fmpe:popup' }), tiles = ui.el('div', { class: 'fmpe-tiles' });
      Actions().POPUPS.forEach((style) => { const tile = press(`fmpe-tile${style.style === size.style ? ' on' : ''}`, `${icon(style.icon)}<span>${esc(style.name)}</span>`, '', () => { setPopup(page.id, { style: style.style }); ctx.refresh(); }); tile.setAttribute('data-fmpe-popup-style', style.style); tiles.appendChild(tile); });
      look.body.appendChild(tiles);
      if (size.style !== 'full') {
        const pair = ui.el('div', { class: 'fmpe-pair' });
        [['Width', 'w', paper.w_pt], ['Height', 'h', paper.h_pt]].forEach(([label, key, whole]) => {
          if ((key === 'w' && size.style === 'bottom') || (key === 'h' && size.style === 'side')) return;
          const input = ui.numberInput(Math.round(size[key] / whole * 100), (value) => { setPopup(page.id, { [`${key}_pt`]: Math.round(whole * Math.max(10, Math.min(100, Number(value) || 0)) / 100) }); ctx.refresh(); }, { min: 10, max: 100 }); input.setAttribute('data-fmpe-popup-size', key);
          pair.appendChild(ui.el('div', null, ui.el('label', { text: `${label} (% of the slide)` }), input));
        });
        look.body.appendChild(pair);
      }
      const ground = host.slideBackground(doc, page), color = obj(obj(obj(ground).style).fill).color;
      look.body.appendChild(ui.fieldRow('Background', ui.colorField(typeof color === 'string' ? color : '', (value) => { if (text(value)) ctx.apply([...host.inkCommands(getDoc(), obj(M.findPage(getDoc(), page.id)).page, color, value), ground ? { type: 'node.set', node_id: ground.id, prop: 'style.fill', value: { type: 'solid', color: value } } : { type: 'node.insert', node: background(doc, value, size), page_id: page.id, index: 0 }], 'popup-background'); })));
      if (!['beside', 'full'].includes(size.style)) look.body.appendChild(ui.fieldRow('Dim behind', ui.toggleField(popup.scrim !== false, (value) => setPopup(page.id, { scrim: value ? undefined : false }))));
      look.body.appendChild(ui.fieldRow('Close button', ui.toggleField(popup.close !== false, (value) => setPopup(page.id, { close: value ? undefined : false }))));
      ctx.target.appendChild(look.root);
    }
    /** An empty pop-up made from a template: its look, its size and what stands in it. */
    function fill(id, template) {
      const doc = getDoc(), page = obj(M.findPage(doc, id)).page;
      if (!page) return;
      const popup = popupProps(doc, template.style), size = { w: popup.w_pt, h: popup.h_pt }, ground = host.slideBackground(doc, page), commands = [{ type: 'page.set', page_id: id, prop: 'popup', value: { ...page.popup, ...popup } }];
      if (/^Pop-up( \d+)?$/.test(text(page.name))) commands.push({ type: 'page.set', page_id: id, prop: 'name', value: freeName(doc, template.name) });
      if (ground) commands.push({ type: 'node.set', node_id: ground.id, prop: 'frame', value: { ...ground.frame, w: size.w, h: size.h } });
      template.build(M, size).forEach((node, index) => { node.frame = { z: index + 1, ...node.frame }; commands.push({ type: 'node.insert', node, page_id: id }); });
      apply(commands, 'popup-template');
      visual().zoom('fit-width');
    }

    // ------------------------------------------------------------ pointing
    function stopPicking() {
      if (!picking) return;
      const was = picking; picking = null;
      holder.classList.remove('is-picking', 'is-picking-slide');
      pageEl()?.querySelectorAll('[data-fmpe-picked]').forEach((node) => node.removeAttribute('data-fmpe-picked'));
      host.banner(null);
      document.removeEventListener('keydown', was.key, true);
      was.done?.();
    }
    /** Point at elements on the slide (each tap adds or takes away), or at one slide in the strip. */
    function pick(ask) {
      stopPicking();
      picking = { ...ask, key: (event) => { if (event.key === 'Escape' || event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); stopPicking(); } } };
      holder.classList.add(ask.kind === 'slide' ? 'is-picking-slide' : 'is-picking');
      host.banner(ask.kind === 'slide' ? 'Click a slide' : 'Click what it shows or hides', ask.kind === 'slide' ? 'Cancel' : 'Done', stopPicking);
      document.addEventListener('keydown', picking.key, true);
      showPicked();
    }
    const showPicked = () => { if (picking?.kind !== 'nodes') return; const now = new Set(picking.now()); pageEl()?.querySelectorAll('[data-node-id]').forEach((node) => node.toggleAttribute('data-fmpe-picked', now.has(node.getAttribute('data-node-id')))); };
    /** The element under the pointer: the largest one that does not hold what is being given the tap. */
    function under(event, actor) {
      const stage = pageEl(), doc = getDoc();
      for (const hit of document.elementsFromPoint(event.clientX, event.clientY)) {
        if (!stage?.contains(hit) || hit.closest('.fmde-overlay')) continue;
        const chain = [];
        for (let node = hit.closest('[data-node-id]'); node && stage.contains(node); node = node.parentElement?.closest('[data-node-id]')) if (findNode(doc, node.getAttribute('data-node-id'))) chain.push(node);
        const best = chain.reverse().find((node) => { const id = node.getAttribute('data-node-id'); return id !== actor && !node.querySelector(`[data-node-id="${attr(actor)}"]`) && text(obj(findNode(doc, id)).name) !== 'Background'; });
        if (best) return best.getAttribute('data-node-id');
      }
      return '';
    }

    // -------------------------------------------------------- when clicked
    const onPage = (doc, test) => { const found = [], page = obj(M.findPage(doc, current())).page; if (page) M.walkNodes({ ...doc, pages: [page] }, (node) => { if (node.type === 'widget' && test(text(obj(node.props).widget))) found.push(node); }); return found; };
    const visuals = new Map();
    let others = null;
    /** What a 3D view can be told, from its own set: its sides, its layers, its choices. */
    function visualSet(id) {
      if (!visuals.has(id)) visuals.set(id, (opts.visualSet ? Promise.resolve(opts.visualSet(id)) : (root.PlatformAPI?.fetch || root.fetch)(`/v1/visuals/organizations/${encodeURIComponent(text(obj(opts.chrome).orgId))}/sets/${encodeURIComponent(id)}`, { credentials: 'same-origin' }).then(async (response) => { if (!response.ok) throw new Error(); return (await response.json()).visual; })).catch(() => { visuals.delete(id); return null; }));
      return visuals.get(id);
    }
    function commandList(found) {
      const set = obj(obj(found).set), views = [...arr(set.views), ...arr(obj(obj(found).scene).views)].filter((view, i, all) => all.findIndex((other) => other.id === view.id) === i), as = (command) => JSON.stringify(command), layers = arr(set.layers), fresh = layers.filter((layer) => !layer.old);
      return [
        { group: 'Turn to', options: views.map((view) => [as({ do: 'look', view: view.id }), text(view.name) || view.id]) },
        { group: 'Layers', options: fresh.length > 1 || !found ? [...(layers.some((layer) => layer.old) ? [[as({ do: 'layers', show: 'before' }), 'As it is now']] : []), ...fresh.slice(0, -1).map((layer) => [as({ do: 'layers', show: layer.id }), `Up to ${text(layer.name).toLowerCase()}`]), [as({ do: 'layers', show: 'finished' }), 'Finished'], [as({ do: 'step', by: 1 }), 'Next layer'], [as({ do: 'play' }), 'One after the other'], [as({ do: 'spread', on: true }), 'Pulled apart'], [as({ do: 'spread', on: false }), 'Back together']] : [] },
        ...arr(set.choices).map((choice) => ({ group: text(choice.name) || 'Choose', options: arr(choice.options).flatMap((ref) => { const id = text(ref).split('#')[0], material = obj(obj(obj(found).materials)[id]), colors = arr(material.colors); return colors.length > 1 ? colors.map((color) => [as({ do: 'choose', choice: choice.id, option: `${id}#${color.id}` }), `${text(material.name)} \u00b7 ${text(color.name)}`]) : [[as({ do: 'choose', choice: choice.id, option: ref }), text(material.name) || id]]; }) })),
        [as({ do: 'reset' }), 'Start again']
      ];
    }
    const sameCommand = (a, b) => { const keys = new Set([...Object.keys(obj(a)), ...Object.keys(obj(b))]); return [...keys].every((key) => JSON.stringify(obj(a)[key]) === JSON.stringify(obj(b)[key])); };

    /**
     * What a tap does, for one element or one thing inside a widget. `commit(action, more)` writes it (`more`: commands
     * that belong to the same undo step); `draw()` draws the field again.
     */
    function what(value, commit, ask) {
      const box = el('div', 'fmpe-what'), action = obj(value), doc = getDoc(), page = obj(M.findPage(doc, current())).page, inPopup = !!page && isPopup(page), actor = text(ask.nodeId);
      box.setAttribute('data-fmpe-what', '');
      if (ask.disabled) { box.appendChild(el('span', 'fmpe-hint', text(obj(Actions().get(action.type)).name) || 'Nothing')); return box; }
      const three = onPage(doc, (ref) => /^doc\.visual@/.test(ref)), playable = onPage(doc, (ref) => PLAYS.test(ref)).filter((node) => node.id !== actor || ask.inside);
      const offered = Actions().ACTIONS.filter((entry) => entry.type === action.type || !((entry.type === 'close' && !inPopup) || (entry.type === 'visual' && !three.length) || (entry.type === 'play' && !playable.length) || (entry.type === 'open' && !Actions().popups(doc).length) || (entry.type === 'first' && inPopup) || (entry.type === 'presentation' && !opts.presentations)));
      const pageOf = (type) => (type === 'goto' ? text(obj(slides(doc).find((entry) => entry.id !== slideId(doc)) || slides(doc)[0]).id) : text(obj(Actions().popupsOf(doc, slideId(doc)).find((entry) => entry.id !== current()) || Actions().popups(doc)[0]).id));
      const start = { goto: () => ({ page: pageOf('goto') }), open: () => ({ page: pageOf('open') }), show: () => ({ nodes: [], mode: 'toggle' }), visual: () => ({ node: text(obj(three[0]).id), command: { do: 'play' } }), play: () => ({ node: text(obj(playable[0]).id) }), link: () => ({ url: '' }), file: () => ({ file: null }), custom: () => ({ name: '' }), presentation: () => ({ module: '' }) };
      const select = choose(text(action.type), [['', 'Nothing'], ['new', 'New pop-up'], ...offered.map((entry) => [entry.type, entry.name])], (type) => {
        stopPicking();
        if (type === 'new') { newPopup({}, (open) => ask.commands(open)); return; }
        commit(type ? { type, ...(start[type] ? start[type]() : {}) } : null);
        if (type === 'show') pickNodes();
        if (type === 'file') void pickFile();
      }, 'When clicked');
      select.setAttribute('data-fmpe-action', '');
      box.appendChild(select);
      const two = (...nodes) => { const row = el('div', 'fmpe-two'); row.append(...nodes.filter(Boolean)); box.appendChild(row); return row; }, set = (patch, more) => commit({ ...action, ...patch }, more);
      const pickNodes = () => pick({ kind: 'nodes', actor, now: () => arr(obj(ask.read()).nodes), hit(id) {
        const now = obj(ask.read()), list = arr(now.nodes), has = list.includes(id), next = has ? list.filter((entry) => entry !== id) : [...list, id], node = findNode(getDoc(), id);
        // What a tap brings up waits for it, unless it is one of a set.
        const waits = !has && ['toggle', 'show'].includes(now.mode || 'toggle') && !obj(obj(node).props).hidden && !text(obj(obj(node).props).group) ? [{ type: 'node.set', node_id: id, prop: 'props.hidden', value: true }] : [];
        commit({ ...now, type: 'show', nodes: next }, waits);
      } });
      const pickFile = async () => { const file = await host.pickMedia({ accept: '*/*', mediaKind: 'file' }); if (file) commit({ type: 'file', file }); };
      if (action.type === 'goto') {
        const list = slides(doc).map((entry) => [entry.id, nameOf(doc, entry.id)]), pages = choose(text(action.page), list, (id) => set({ page: id }), 'Slide');
        pages.setAttribute('data-fmpe-action-page', '');
        two(pages, press('fmpe-mini', icon('fa-crosshairs'), 'Point at it in the strip', () => pick({ kind: 'slide', hit(id) { stopPicking(); set({ page: id }); } })));
      } else if (action.type === 'open') {
        const list = Actions().popups(doc).filter((entry) => entry.id !== current()).map((entry) => [entry.id, nameOf(doc, entry.id)]);
        if (!list.some(([id]) => id === action.page)) list.unshift([text(action.page), 'Choose\u2026']);
        const pages = choose(text(action.page), list, (id) => set({ page: id }), 'Pop-up'); pages.setAttribute('data-fmpe-action-popup', '');
        two(pages, press('fmpe-mini', icon('fa-arrow-right'), 'Go to it', () => { if (M.findPage(getDoc(), action.page)) visual().showPage(action.page); }));
      } else if (action.type === 'show') {
        const chips = el('div', 'fmpe-chosen');
        arr(action.nodes).forEach((id) => {
          const node = findNode(doc, id), chip = el('span'), later = obj(obj(node).props).hidden === true;
          chip.appendChild(el('b', node ? '' : 'fmpe-gone', node ? nodeName(node) : 'Gone'));
          if (node && !text(node.props.group)) chip.appendChild(press('', icon(later ? 'fa-eye-slash' : 'fa-eye'), later ? 'Hidden until then' : 'There from the start', () => { apply([{ type: 'node.set', node_id: id, prop: 'props.hidden', value: later ? null : true }]); ask.draw(); }));
          chip.appendChild(press('', icon('fa-xmark'), 'Take away', () => set({ nodes: arr(action.nodes).filter((entry) => entry !== id) }))); chips.appendChild(chip);
        });
        const point = press('', `${icon('fa-crosshairs')}<span>${arr(action.nodes).length ? 'More' : 'Point at it'}</span>`, '', pickNodes); point.setAttribute('data-fmpe-point', ''); chips.appendChild(point);
        box.appendChild(chips);
        two(choose(text(action.mode) || 'toggle', MODES, (mode) => set({ mode }), 'How'), choose(text(action.effect) || 'rise', [['rise', 'Rises'], ['fade', 'Fades'], ['flip', 'Turns over']], (effect) => set({ effect }), 'Motion')).lastChild.style.flex = '1';
      } else if (action.type === 'visual') {
        if (three.length > 1) box.appendChild(choose(text(action.node), three.map((node) => [node.id, nodeName(node)]), (node) => set({ node }), '3D view'));
        const set3 = text(obj(obj(obj(findNode(doc, action.node)).props).config).set), place = el('div'); box.appendChild(place);
        const list = (found) => { const all = commandList(found), flat = all.flatMap((entry) => (entry.group ? entry.options : [entry])), now = flat.find(([key]) => sameCommand(JSON.parse(key), action.command)); place.replaceChildren(choose(now ? now[0] : '', now ? all : [['', 'Choose\u2026'], ...all], (key) => { if (key) set({ command: JSON.parse(key) }); }, 'What it does')); place.firstChild.setAttribute('data-fmpe-action-command', ''); };
        list(null); if (set3) void visualSet(set3).then((found) => { if (found && box.isConnected) list(found); });
      } else if (action.type === 'play') {
        two(choose(text(action.node), playable.map((node) => [node.id, nodeName(node)]), (node) => set({ node }), 'What plays'));
        const from = field(action.at === undefined ? '' : String(action.at), (words) => { const at = obj(Widgets()).seconds?.(words); const next = { ...action }; if (at === null || at === undefined) delete next.at; else next.at = at; commit(next); }, 'From 0:45', 'From');
        box.appendChild(from);
      } else if (action.type === 'link') {
        const url = field(text(action.url), (words) => { const given = text(words), link = !given ? '' : /^[a-z][a-z0-9+.-]*:/i.test(given) ? given : /^[^\s@]+@[^\s@]+\.\w+$/.test(given) ? `mailto:${given}` : /^[+()\d][\d\s().-]{6,}$/.test(given) ? `tel:${given.replace(/[^\d+]/g, '')}` : `https://${given}`; if (link && !Actions().safeLink(link)) { toast('That address cannot be opened.', false); return; } set({ url: link }); }, 'example.com', 'Address');
        url.setAttribute('data-fmpe-action-url', ''); box.appendChild(url);
      } else if (action.type === 'file') {
        const file = obj(action.file); two(el('span', 'fmpe-hint', text(file.file_name || file.name) || (file.media_id ? 'File' : 'No file yet')), press('fmpe-mini', icon('fa-folder-open'), 'Choose a file', () => void pickFile()));
      } else if (action.type === 'presentation') {
        // Which one is asked for once and kept; until it is known the field says what is chosen.
        const place = el('div'), show = (list) => place.replaceChildren(choose(text(action.module), [...(list.some((entry) => entry.id === action.module) ? [] : [[text(action.module), action.module ? (list.length ? 'Gone' : '\u2026') : 'Choose\u2026']]), ...list.map((entry) => [entry.id, text(entry.name) || 'Untitled'])], (module) => set({ module }), 'Presentation'));
        place.setAttribute('data-fmpe-action-presentation', ''); show(others || []); box.appendChild(place);
        if (!others && opts.presentations) Promise.resolve(opts.presentations()).then((list) => { others = arr(list); if (box.isConnected) show(others); }, () => {});
      } else if (action.type === 'custom') {
        const known = [['sign', 'Sign the agreement'], ['send', 'Send the estimate']], name = choose(text(action.name), [...(known.some(([id]) => id === action.name) ? [] : [[text(action.name), text(action.name) || 'Choose\u2026']]), ...known], (words) => set({ name: words }), 'What it does');
        name.setAttribute('data-fmpe-action-name', ''); box.appendChild(name);
      }
      return box;
    }
    /** "When clicked" for a selected element. */
    function clickSection(ctx, node) {
      const section = ctx.ui.sectionBox('When clicked', { persistKey: 'fmpe:click' });
      const read = () => obj(obj(findNode(getDoc(), node.id)).props).action, write = (value) => ({ type: 'node.set', node_id: node.id, prop: 'props.action', value });
      const draw = () => { if (section.root.isConnected || !section.body.childElementCount) section.body.replaceChildren(what(read(), commit, { nodeId: node.id, read, commands: (open) => [write(open)], draw })); };
      const commit = (value, more) => { apply([write(value), ...arr(more)], 'click-action'); showPicked(); draw(); };
      draw();
      return section.root;
    }
    /**
     * The same, for a widget's own field (FMDocEditor fieldKinds.action). An action that is not at one place in the config
     * (what a tap on a layer of a visualization does) brings `info.read(config)` and `info.write(config, action)`.
     */
    function actionField(value, commit, info) {
      const path = text(obj(info.field).path || obj(info.field).key), id = info.nodeId, box = el('div');
      const config = () => { const node = findNode(getDoc(), id); return clone(obj(obj(node).props).config) || {}; }, read = () => (info.read ? info.read(config()) : M.getPath(config(), path));
      const write = (next) => { const whole = config(); if (info.write) info.write(whole, next); else M.setPath(whole, path, next); return { type: 'node.set', node_id: id, prop: 'props.config', value: whole }; };
      const draw = () => box.replaceChildren(what(read(), give, { nodeId: id, inside: true, read, commands: (open) => [write(open)], draw, disabled: info.disabled }));
      const give = (next, more) => { apply([write(next), ...arr(more)], 'click-action'); showPicked(); draw(); };
      draw();
      return box;
    }

    // --------------------------------------------- one at a time: the parts
    const groupsOn = (doc) => { const page = obj(M.findPage(doc, current())).page, groups = new Map(); if (page) M.walkNodes({ ...doc, pages: [page] }, (node) => { const group = text(obj(node.props).group); if (group) { if (!groups.has(group)) groups.set(group, []); groups.get(group).push(node); } }); return groups; };
    const holds = (node, ids) => { let found = false; (function look(entry) { if (ids.has(entry.id)) found = true; arr(entry.children).forEach(look); })(node); return found; };
    /** Which element of a set stands on the canvas: the one worked in, the one chosen, or the one shown first. */
    function shownOf(group, members) {
      const ids = new Set(visual() ? visual().selection() : []), inside = ids.size ? members.find((node) => holds(node, ids)) : null;
      if (inside) active.set(group, inside.id);
      return members.find((node) => node.id === active.get(group)) || members.find((node) => obj(node.props).hidden !== true) || members[0];
    }
    /** Elements that are not on the canvas now, by id. */
    let away = new Set(), awayDoc = null;
    const onCanvas = (node) => { const doc = getDocCached(); if (awayDoc !== doc) { awayDoc = doc; away = new Set(); groupsOn(doc).forEach((members, group) => { const up = shownOf(group, members); members.forEach((entry) => { if (entry !== up) away.add(entry.id); }); }); } return !away.has(node.id); };
    function openPart(id) { const doc = getDoc(), node = findNode(doc, id), group = text(obj(obj(node).props).group); if (!group) return; if (visual().selection().length && !holds(node, new Set(visual().selection()))) visual().select([]); active.set(group, id); awayDoc = null; decorate(); }
    const sides = el('div', 'fmpe-sides'); sides.hidden = true; let shownEl = null;
    /** Under the side that shows, where the slide is seen: a panel that opens beside it moves both. */
    function placeSides() { if (sides.hidden || !shownEl?.isConnected) return; sides.style.left = sides.style.top = '0'; const from = sides.getBoundingClientRect(), box = shownEl.getBoundingClientRect(), view = holder.querySelector('.fmde-canvas').getBoundingClientRect(); sides.style.left = `${-from.left + Math.max(view.left + 8, Math.min(view.right - sides.offsetWidth - 8, box.left + box.width / 2 - sides.offsetWidth / 2))}px`; sides.style.top = `${-from.top + Math.min(view.bottom - 40, box.bottom + 10)}px`; }

    /** After every render of the canvas. */
    function decorate() {
      const stage = pageEl(), doc = getDoc(), page = obj(M.findPage(doc, current())).page;
      awayDoc = null;
      up.hidden = !(page && isPopup(page));
      // The canvas is as wide as the widest page: a smaller one goes in the middle of it.
      const widths = arr(doc.pages).map((entry) => (isPopup(entry) ? popupSize(doc, entry).w : M.paperDimensions(doc).w_pt));
      holder.style.setProperty('--fmpe-mid', up.hidden ? '0' : `${(Math.max(M.paperDimensions(doc).w_pt, ...widths) - popupSize(doc, page).w) / 2}pt`);
      keepMiddle();
      if (!up.hidden) up.innerHTML = `${icon('fa-arrow-left')}<span>${esc(`Slide ${slides(doc).findIndex((entry) => entry.id === ownerOf(doc, page.id)) + 1}`)}</span>`;
      sides.hidden = true;
      if (!stage) return;
      const at = (id) => stage.querySelector(`[data-node-id="${attr(id)}"]`);
      stage.querySelectorAll('[data-fmpe-off],[data-fmpe-later]').forEach((node) => { node.removeAttribute('data-fmpe-off'); node.removeAttribute('data-fmpe-later'); });
      const picked = new Set(visual().selection());
      groupsOn(doc).forEach((members, group) => {
        const shown = shownOf(group, members);
        members.forEach((node) => at(node.id)?.toggleAttribute('data-fmpe-off', node !== shown));
        const parent = obj(M.findNode(doc, shown.id)).parent, head = parent && arr(parent.children).find((child) => /^doc\.(tabs|accordion)@/.test(text(obj(child.props).widget)));
        if (head) at(head.id)?.querySelector('.fmsw')?.dispatchEvent(new CustomEvent('fmsw:open', { detail: shown.id }));
        // Without buttons of its own a set is turned here, while it is worked on.
        if (!head && picked.size && (members.some((node) => holds(node, picked)) || (parent && picked.has(parent.id)))) {
          shownEl = at(shown.id);
          if (shownEl) { sides.replaceChildren(...members.map((node, i) => { const side = press(node === shown ? 'on' : '', esc(text(node.name) || String(i + 1)), '', () => openPart(node.id)); side.setAttribute('data-fmpe-side', node.id); return side; })); sides.hidden = false; placeSides(); requestAnimationFrame(placeSides); setTimeout(placeSides, 400); }
        }
      });
      if (page) M.walkNodes({ ...doc, pages: [page] }, (node) => { if (obj(node.props).hidden === true && !text(node.props.group) && !holds(node, picked)) at(node.id)?.setAttribute('data-fmpe-later', ''); });
      showPicked();
    }

    /** The parts of tabs or of a list, in Design: named, moved, added and taken away together with what they hold. */
    function partsSection(ctx, node) {
      const doc = getDoc(), lib = Widgets();
      if (!lib) return null;
      let holderNode = null;
      for (let found = M.findNode(doc, node.id); found && !holderNode; found = found.parent ? M.findNode(doc, found.parent.id) : null) if (obj(lib.panes(found.node)).head) holderNode = found.node;
      if (!holderNode) return null;
      const now = lib.panes(holderNode), look = text(obj(now.head.props.config).look), section = ctx.ui.sectionBox(now.kind === 'tabs' ? 'Tabs' : 'Parts', { persistKey: 'fmpe:parts' }), list = el('div', 'fmpe-parts');
      const write = (items, nextLook) => { const next = lib.setPanes(M, findNode(getDoc(), holderNode.id), items, nextLook); apply([{ type: 'node.set', node_id: holderNode.id, prop: 'children', value: next.children }], 'parts'); ctx.refresh(); return next; };
      const group = text(obj(arr(holderNode.children).find((child) => text(obj(child.props).group))?.props).group), up2 = active.get(group);
      now.items.forEach((item, i) => {
        const row = el('div', item.pane === up2 ? 'on' : ''), name = field(text(item.label), (words) => write(now.items.map((entry, k) => (k === i ? { ...entry, label: text(words) || entry.label } : entry))), '', 'Name');
        name.addEventListener('focus', () => { if (active.get(group) !== item.pane) { active.set(group, item.pane); awayDoc = null; decorate(); } });
        row.append(name, press('fmpe-ibtn', icon('fa-arrow-up'), 'Up', () => { if (i) { const next = now.items.slice(); next.splice(i - 1, 0, next.splice(i, 1)[0]); write(next); } }), press('fmpe-ibtn danger', icon('fa-trash'), 'Remove', () => { if (now.items.length > 1) write(now.items.filter((entry, k) => k !== i)); }));
        row.querySelector('.fmpe-ibtn').disabled = !i; list.appendChild(row);
      });
      const add = press('fmpe-link', `${icon('fa-plus')} Add`, '', () => { const made = write([...now.items, { label: `${now.kind === 'tabs' ? 'Tab' : 'Part'} ${now.items.length + 1}` }]), fresh = lib.panes(made).items; active.set(group, fresh[fresh.length - 1].pane); awayDoc = null; decorate(); });
      add.setAttribute('data-fmpe-part-add', '');
      section.body.append(list, add);
      const looks = arr(obj(root.FMDocWidgets?.get(now.head.props.widget.split('@')[0])).configPanel).find((entry) => entry.key === 'look');
      if (looks) section.body.appendChild(ctx.ui.fieldRow('Look', choose(look || looks.options[0].value, looks.options.map((option) => [option.value, option.label]), (value) => write(now.items, value), 'Look')));
      return section.root;
    }

    // ------------------------------------------------- directly on the slide
    /** What of a widget is under the pointer: something to write in, to fill, to drag or to open. */
    const inside = (event, what2) => { const stage = pageEl(); for (const hit of document.elementsFromPoint(event.clientX, event.clientY)) { if (!stage?.contains(hit) || hit.closest('.fmde-overlay')) continue; const node = hit.closest(`[${what2}]`); return node && stage.contains(node) ? node : null; } return null; };
    const nodeIdOf = (node) => node.closest('[data-node-id]')?.getAttribute('data-node-id') || '';
    /** Write one setting of a widget; the ones it never changed come from its defaults. */
    function setConfig(id, path, value, label) {
      const doc = getDoc(), node = findNode(doc, id);
      if (!node) return;
      const defaults = obj(obj(obj(root.FMDocWidgets?.get(text(node.props.widget).split('@')[0])).defaults).config), config = { ...clone(defaults), ...clone(obj(node.props.config)) };
      Object.entries(typeof path === 'string' ? { [path]: value } : path).forEach(([key, next]) => M.setPath(config, key, next));
      apply([{ type: 'node.set', node_id: id, prop: 'props.config', value: config }], label || 'widget-config');
    }
    function stopEditing(keep) { if (!editing) return; const { input, id, path, was, node } = editing; editing = null; const next = input.value; input.remove(); if (node.isConnected) node.style.visibility = ''; if (keep && next !== was) setConfig(id, path, next, 'widget-words'); }
    /** The words of a widget are written where they stand. */
    function writeIn(node) {
      stopEditing(true);
      const id = nodeIdOf(node), path = node.getAttribute('data-fmsw-text'), box = node.getBoundingClientRect(), scale = box.width / (node.offsetWidth || box.width) || 1, look = getComputedStyle(node), was = text(M.getPath({ ...clone(obj(obj(obj(root.FMDocWidgets?.get(text(obj(obj(findNode(getDoc(), id)).props).widget).split('@')[0])).defaults).config)), ...obj(obj(obj(findNode(getDoc(), id)).props).config) }, path));
      const input = el('textarea', 'fmpe-edit'), size = parseFloat(look.fontSize) * scale, light = (look.color.match(/[\d.]+/g) || []).slice(0, 3).every((part) => part > 190);
      input.value = was;
      const wide = Math.max(90, box.width + 14);
      Object.assign(input.style, { left: `${look.textAlign === 'center' ? box.left + (box.width - wide) / 2 : box.left - 2}px`, top: `${box.top}px`, width: `${wide}px`, height: `${Math.max(size * 1.4, box.height)}px`, font: `${look.fontWeight} ${size}px/${look.lineHeight === 'normal' ? 1.25 : `${parseFloat(look.lineHeight) * scale}px`} ${look.fontFamily}`, textAlign: look.textAlign, color: look.color, background: light ? '#1d2939' : '#fff' });
      const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.max(input.scrollHeight, size * 1.4)}px`; };
      node.style.visibility = 'hidden';
      holder.appendChild(input); editing = { input, id, path, was, node }; grow(); input.focus(); input.select();
      input.addEventListener('input', grow);
      input.addEventListener('blur', () => stopEditing(true));
      input.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); stopEditing(false); } else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); stopEditing(true); } });
    }
    async function fillIn(node) {
      const id = nodeIdOf(node), path = node.getAttribute('data-fmsw-media'), type = text(obj(obj(findNode(getDoc(), id)).props).widget).split('@')[0], panel = arr(obj(root.FMDocWidgets?.get(type)).configPanel);
      const spec = panel.find((entry) => entry.key === path) || {}, list = spec.kind === 'list' && spec.addPicks ? arr(spec.itemFields).find((entry) => entry.key === spec.addPicks) : null;
      const given = await host.pickMedia({ accept: obj(list || spec).accept || 'image/*', mediaKind: obj(list || spec).mediaKind || 'image', multiple: !!list });
      const refs = (Array.isArray(given) ? given : [given]).filter(Boolean);
      if (!refs.length) return;
      if (list) setConfig(id, path, [...arr(M.getPath(obj(obj(findNode(getDoc(), id)).props).config, path)), ...refs.map((ref) => ({ ...clone(obj(spec.itemNew)), [spec.addPicks]: ref }))]);
      else setConfig(id, path, refs[0]);
    }
    /** Points and dividers are dragged where they stand. */
    function dragHandle(event, node) {
      const id = nodeIdOf(node), path = node.getAttribute('data-fmsw-handle'), axis = node.getAttribute('data-fmsw-axis') || '', area = (node.closest('[data-fmsw-area]') || node.offsetParent || node.parentElement).getBoundingClientRect();
      let to = null, began = false;
      const share = (at) => ({ x: Math.max(0, Math.min(1, (at.clientX - area.left) / area.width)), y: Math.max(0, Math.min(1, (at.clientY - area.top) / area.height)) });
      const move = (at) => { if (!began && Math.hypot(at.clientX - event.clientX, at.clientY - event.clientY) < 3) return; began = true; to = share(at); if (axis !== 'y') node.style.left = `${to.x * 100}%`; if (axis !== 'x') node.style.top = `${to.y * 100}%`; node.dispatchEvent(new CustomEvent('fmsw:moved', { bubbles: true, detail: to })); };
      const end = (at) => { document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerup', end, true); document.removeEventListener('pointercancel', end, true); if (!to || at.type !== 'pointerup') return; const round = (value) => Math.round(value * 1000) / 1000; setConfig(id, axis ? { [path]: round((axis === 'y' ? to.y : to.x) * 100) } : { [`${path}.x`]: round(to.x), [`${path}.y`]: round(to.y) }, 'widget-point'); };
      document.addEventListener('pointermove', move, true); document.addEventListener('pointerup', end, true); document.addEventListener('pointercancel', end, true);
    }
    const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
    function wire(canvas) {
      canvas.addEventListener('pointerdown', (event) => {
        if (picking?.kind === 'nodes') { stop(event); const id = under(event, picking.actor); if (id) picking.hit(id); return; }
        if (event.button) return;
        const head = inside(event, 'data-fmsw-pane');
        if (head) openPart(head.getAttribute('data-fmsw-pane'));
        const handle = inside(event, 'data-fmsw-handle');
        if (handle && visual().selection().includes(nodeIdOf(handle))) { stop(event); dragHandle(event, handle); }
      }, true);
      ['mousedown', 'click', 'dblclick'].forEach((name) => canvas.addEventListener(name, (event) => { if (picking?.kind === 'nodes') stop(event); }, true));
      canvas.addEventListener('dblclick', (event) => {
        if (event.target.closest('.fmpe-edit')) return;
        const words = inside(event, 'data-fmsw-text'), media = words ? null : inside(event, 'data-fmsw-media'), node = words || media;
        if (!node) return;
        const id = nodeIdOf(node), locked = obj(obj(findNode(getDoc(), id)).locks).content === true;
        if (locked) return;
        stop(event); if (!visual().selection().includes(id)) visual().select([id]);
        if (words) requestAnimationFrame(() => { const fresh = [...(pageEl()?.querySelector(`[data-node-id="${attr(id)}"]`)?.querySelectorAll('[data-fmsw-text]') || [])].find((entry) => entry.getAttribute('data-fmsw-text') === words.getAttribute('data-fmsw-text')); if (fresh) writeIn(fresh); });
        else void fillIn(media);
      }, true);
      canvas.addEventListener('scroll', () => { sides.hidden = true; stopEditing(true); }, { passive: true });
      holder.addEventListener('click', (event) => { if (picking?.kind !== 'slide') return; const card = event.target.closest('[data-ch-page-card]'); if (card) { stop(event); picking.hit(card.dataset.chPageCard); } }, true);
      holder.append(sides);
      canvas.parentElement.appendChild(up);
    }

    return {
      isPopup, slides, slideId, ownerOf, makePopup, newPopup, removePopup, renamePopup, copyPopup, copyHung, moveCommands, forget, goesWith, settlePopup, setPopup, fillPopup: (id, template) => { const found = arr(obj(Widgets()).popups).find((entry) => entry.id === template); if (found) fill(id, found); },
      strip, popupPanel, clickSection, actionField, partsSection, openPart, onCanvas, decorate, wire, back,
      picking: () => picking, stopPicking, stopEditing, setConfig,
      destroy() { stopPicking(); stopEditing(false); sized?.disconnect(); sides.remove(); up.remove(); }
    };
  }
  root.FMPresentationTaps = { create };
})(typeof window !== 'undefined' ? window : globalThis);
