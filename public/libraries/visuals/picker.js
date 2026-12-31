/**
 * FMPicker: finding something to add, by looking (docs/architecture/presentation-visuals.md, "Finding things").
 *
 * One search box over everything that can go on a slide, a page or a website, and over materials in the set builder.
 * Every tile is a picture of the thing itself, drawn when it is first seen. Before anything is typed: what fits this
 * slide, what was used last, then each kind; what only other trades use is closed at the end. Order is FMFind's, which
 * the assistant's search uses too.
 *
 *   const picker = FMPicker.mount(host, {
 *     items: async () => [{ id, kind, name, trades, tags, terms, own, paint(stage) }],   // or an array
 *     groups: [{ id: 'three_d', name: '3D', kinds: ['visual_set'] }],                    // the order, and the chips
 *     trades, names,                   // the company's trades, and what trades are called (may come with items())
 *     slide: () => ({ text, estimate, here }),
 *     recentKey: 'presentation',
 *     onPick(item), wire(tile, item, shot)   // `wire` replaces the plain tap where the host also lets it be dragged
 *   });
 *   picker.refresh() / picker.search('shingles') / picker.destroy()
 */
(function (root) {
  'use strict';
  const arr = (value) => (Array.isArray(value) ? value : []);
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const lt = (key, fallback, values) => { const said = root.PlatformLanguage?.text?.('visuals', key, fallback, values) ?? fallback; return values ? said.replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : said; };
  const el = (tag, cls, label) => { const node = document.createElement(tag); if (cls) node.className = cls; if (label !== undefined) node.textContent = label; if (tag === 'button') node.type = 'button'; return node; };
  const icon = (name) => { const node = el('i', `fas ${name}`); node.setAttribute('aria-hidden', 'true'); return node; };
  const FEW = 6, MORE = 40;

  const CSS = `
.fmpk{display:flex;flex-direction:column;gap:12px;min-width:0;color:var(--fm-text,#101828);font-family:inherit}
.fmpk-top{position:sticky;top:-14px;z-index:2;display:flex;flex-direction:column;gap:8px;margin:-14px -4px 0;padding:14px 4px 6px;background:var(--fmpk-ground,var(--fm-surface,#fff))}
.fmpk-title{font-size:14.5px;font-weight:900;letter-spacing:-.01em;line-height:1.2;padding:2px 34px 2px 0}
.fmpk-find{position:relative}
.fmpk-find>i{position:absolute;left:12px;top:50%;translate:0 -50%;color:var(--fm-text-4,#98a2b3);font-size:12px;pointer-events:none}
.fmpk .fmpk-find input{box-sizing:border-box;width:100%;min-height:38px;padding:7px 12px 7px 32px;border:1px solid var(--fm-border-strong,#d6dae2);border-radius:10px;background:var(--fm-surface,#fff);color:inherit;font:600 13px/1.2 inherit;font-family:inherit}
.fmpk .fmpk-find input:focus{outline:none;border-color:var(--primary-readable,var(--fm-primary,#2563eb));box-shadow:0 0 0 3px color-mix(in srgb,var(--primary-readable,#2563eb) 16%,transparent)}
.fmpk-chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:1px}
.fmpk-chips::-webkit-scrollbar{display:none}
.fmpk .fmpk-chip{flex:none;min-height:28px;padding:0 11px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:transparent;color:var(--fm-text-2,#475467);font:700 11.5px/1 inherit;font-family:inherit;cursor:pointer;transition:background .14s,color .14s,border-color .14s}
.fmpk .fmpk-chip:hover{background:var(--fm-surface-3,#f2f4f7)}
.fmpk .fmpk-chip[aria-pressed=true]{border-color:transparent;background:var(--fm-text,#101828);color:var(--fm-surface,#fff)}
.fmpk-list{display:flex;flex-direction:column;gap:18px;min-width:0}
.fmpk-group{display:flex;flex-direction:column;gap:8px;min-width:0}
.fmpk-head{display:flex;align-items:center;gap:8px;min-height:22px;font-size:12px;font-weight:800;color:var(--fm-text-2,#475467)}
.fmpk .fmpk-head button{margin-left:auto;border:0;background:none;padding:4px 0 4px 8px;color:var(--fm-text-3,#667085);font:700 11.5px/1 inherit;font-family:inherit;cursor:pointer}
.fmpk .fmpk-head button:hover{color:inherit}
.fmpk-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(134px,46%),1fr));gap:10px;min-width:0}
.fmpk.small .fmpk-grid{grid-template-columns:repeat(auto-fill,minmax(78px,1fr));gap:8px}
.fmpk .fmpk-tile{position:relative;display:flex;flex-direction:column;min-width:0;padding:0;border:0;background:none;color:inherit;font-family:inherit;text-align:left;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;content-visibility:auto;contain-intrinsic-size:auto 130px}
.fmpk-shot{position:relative;display:grid;place-items:center;width:100%;aspect-ratio:4/3;border-radius:10px;background:var(--fm-surface-3,#f1f3f6);overflow:hidden;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--fm-text,#101828) 7%,transparent);transition:box-shadow .15s,translate .15s}
.fmpk-shot.paper{background:#f1f3f6}
.fmpk.small .fmpk-shot{aspect-ratio:1}
.fmpk .fmpk-tile:hover .fmpk-shot{box-shadow:inset 0 0 0 2px var(--primary-readable,var(--fm-primary,#2563eb))}
.fmpk .fmpk-tile:focus-visible{outline:none}.fmpk .fmpk-tile:focus-visible .fmpk-shot{box-shadow:inset 0 0 0 3px var(--primary-readable,var(--fm-primary,#2563eb))}
.fmpk .fmpk-tile[aria-pressed=true] .fmpk-shot{box-shadow:inset 0 0 0 3px var(--primary-readable,var(--fm-primary,#2563eb))}
.fmpk .fmpk-tile:active .fmpk-shot{translate:0 1px}
.fmpk-shot>*{pointer-events:none}
.fmpk-shot>img{width:100%;height:100%;object-fit:cover;animation:fmpk-in .25s ease both}
.fmpk-shot>.fmpk-mark{color:var(--fm-text-4,#98a2b3);font-size:22px}
.fmpk-shot.cut{justify-items:start}.fmpk-shot.cut>.fmpk-holder{margin-left:6px}.fmpk-shot.cut.tall{align-items:start}.fmpk-shot.cut.tall>.fmpk-holder{margin-top:6px}
.fmpk-shot.cut::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(90deg,transparent 80%,#f1f3f6 98%)}.fmpk-shot.cut.tall::after{background:linear-gradient(90deg,transparent 80%,#f1f3f6 98%),linear-gradient(transparent 74%,#f1f3f6 98%)}
.fmpk-holder{animation:fmpk-in .25s ease both}
.fmpk-holder .fmdoc-page{box-shadow:none!important;background:transparent!important}
.fmpk-name{padding:6px 2px 0;font-size:11.5px;font-weight:700;line-height:1.25;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.fmpk-name small{display:block;font-size:10.5px;font-weight:600;color:var(--fm-text-3,#667085);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fmpk .fmpk-others{display:flex;align-items:center;gap:8px;width:100%;min-height:38px;padding:0;border:0;border-top:1px solid var(--fm-border,#eaecf0);background:none;color:var(--fm-text-2,#475467);font:800 12px/1 inherit;font-family:inherit;cursor:pointer}
.fmpk-others i{margin-left:auto;font-size:10px;transition:rotate .2s}
.fmpk-others[aria-expanded=true] i{rotate:180deg}
.fmpk-fold{display:grid;grid-template-rows:0fr;transition:grid-template-rows .24s cubic-bezier(.2,.8,.25,1)}
.fmpk-fold.open{grid-template-rows:1fr}
.fmpk-fold>div{min-height:0;overflow:hidden}
.fmpk-none{padding:26px 0;color:var(--fm-text-3,#667085);font-size:12.5px;font-weight:600;text-align:center}
@keyframes fmpk-in{from{opacity:0}}
.fmsb-pop+.fmpk .fmpk-top{margin-top:0;padding-top:12px}.fmpk-pop{position:fixed;z-index:2147483600;box-sizing:border-box;width:min(340px,calc(100vw - 24px));max-height:min(520px,calc(100dvh - 24px));overflow:auto;overscroll-behavior:contain;padding:14px;border-radius:16px;background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 24px 60px rgba(16,24,40,.28),0 0 0 1px color-mix(in srgb,var(--fm-text,#101828) 8%,transparent);animation:fmpk-pop .2s cubic-bezier(.2,.8,.25,1) both;font-family:Inter,ui-sans-serif,system-ui,sans-serif}
.fmpk-pop.sheet{left:0!important;right:0;top:auto!important;bottom:0;width:100%;max-height:78dvh;border-radius:20px 20px 0 0;padding-bottom:max(18px,env(safe-area-inset-bottom));animation-name:fmpk-sheet}
.fmpk-pop.is-leaving{animation:fmpk-pop-out .15s ease both;pointer-events:none}.fmpk-pop.sheet.is-leaving{animation:fmpk-sheet-out .2s ease both}
.fmpk-veil{position:fixed;inset:0;z-index:2147483599;background:transparent}.fmpk-veil.dim{background:rgba(16,24,40,.32);animation:fmpk-in .2s ease both}.fmpk-veil.is-leaving{opacity:0;transition:opacity .2s;pointer-events:none}
@keyframes fmpk-pop{from{opacity:0;scale:.97;translate:0 6px}}@keyframes fmpk-pop-out{to{opacity:0;scale:.98}}@keyframes fmpk-sheet{from{translate:0 100%}}@keyframes fmpk-sheet-out{to{translate:0 100%}}
@media (prefers-reduced-motion:reduce){.fmpk *,.fmpk-pop,.fmpk-veil{transition:none!important;animation:none!important}}`;
  function styles(doc) { if (doc.getElementById('fmpk-styles')) return; const style = doc.createElement('style'); style.id = 'fmpk-styles'; style.textContent = CSS; doc.head.appendChild(style); }

  const recentOf = (key) => { try { return arr(JSON.parse(root.localStorage.getItem(`fm_picker_recent_${key}`) || '[]')).map(text).filter(Boolean); } catch (error) { return []; } };
  function used(key, id) { try { root.localStorage.setItem(`fm_picker_recent_${key}`, JSON.stringify([id, ...recentOf(key).filter((other) => other !== id)].slice(0, 12))); } catch (error) { /* private window */ } }

  // ------------------------------------------------------------------------------- pictures
  let painting = 0;
  const line = [];
  /** Two tiles are drawn at a time, so a long list never holds up a finger. */
  function paintSoon(work) { line.push(work); go(); }
  function go() { while (painting < 2 && line.length) { const work = line.shift(); painting += 1; Promise.resolve().then(work).catch(() => {}).finally(() => { painting -= 1; (root.requestIdleCallback || ((fn) => setTimeout(fn, 8)))(go, { timeout: 120 }); }); } }

  /**
   * Draws document elements as they will be on the page, fitted into a tile.
   * { nodes, w, h, assemblies?, widgetData?, theme?, themeContext?, orgId?, page? (a whole slide), read? (something made of
   * small text: where the whole of it would be a gray blur, its beginning at a size one can read), after(holder, document) }
   */
  async function paintNodes(stage, input) {
    const M = root.FMDocModel, renderer = root.FMDocRenderer;
    if (!M || !renderer || !stage.isConnected) return null;
    const pad = input.page ? 0 : 6, w = input.w + pad * 2, h = input.h + pad * 2;
    const document_ = input.document || M.createDocument({ kind: 'document' });
    if (!input.document) {
      // Print set: the sheet is only this, without the theme's own header and lines.
      document_.settings.paper = { size: { w_pt: w, h_pt: h } }; document_.settings.print = {};
      document_.assemblies = obj(input.assemblies);
      document_.pages = [M.createPage('custom', { children: arr(input.nodes).map((node) => ({ ...node, frame: { ...node.frame, x: (Number(node.frame.x) || 0) + pad, y: (Number(node.frame.y) || 0) + pad } })) })];
    }
    const natural = { w: w * 96 / 72, h: h * 96 / 72 }, room = input.page ? 0 : 10, box = stage.getBoundingClientRect();
    if (!box.width) return null;
    const scale = (input.page ? Math.max : Math.min)((box.width - room) / natural.w, (box.height - room) / natural.h), small = !!input.read && scale < .32, fitted = small ? .38 : Math.min(input.most || 1.2, scale);
    const holder = el('div', 'fmpk-holder');
    holder.style.cssText = `width:${natural.w * fitted}px;height:${natural.h * fitted}px`;
    stage.classList.add('paper'); stage.classList.toggle('cut', small); stage.classList.toggle('tall', small && natural.h * fitted > box.height - room);
    stage.replaceChildren(holder);
    const handle = renderer.render(holder, { document: document_, theme: input.theme, themeContext: input.themeContext, mode: 'static', widgetData: obj(input.widgetData), widgetContext: { preview: true }, scale: fitted, orgId: input.orgId });
    await Promise.resolve(handle.ready ? handle.ready() : null).catch(() => {});
    if (stage.isConnected) input.after?.(holder, document_);
    return handle;
  }

  // ------------------------------------------------------------------------------- the list
  function mount(host, options) {
    const opts = obj(options), key = text(opts.recentKey) || 'all', groups = arr(opts.groups);
    styles(host.ownerDocument);
    let data = { items: [], trades: arr(opts.trades), names: obj(opts.names) }, loaded = false, gone = false;
    let query = text(opts.value), chip = '', othersOpen = false, whole = '';
    const tiles = new Map(), handles = new Set();
    const box = el('div', `fmpk${opts.small ? ' small' : ''}`), top = el('div', 'fmpk-top'), list = el('div', 'fmpk-list');
    if (opts.title) top.append(el('strong', 'fmpk-title', opts.title));
    const find = el('div', 'fmpk-find'), input = el('input');
    input.type = 'search'; input.value = query; input.placeholder = opts.placeholder || lt('picker_search', 'Search'); input.setAttribute('aria-label', input.placeholder); input.dataset.fmpkSearch = '';
    input.autocomplete = 'off'; input.spellcheck = false;
    find.append(icon('fa-magnifying-glass'), input);
    const chips = el('div', 'fmpk-chips');
    top.append(find, chips);
    box.append(top, list);
    host.append(box);

    // A picture is drawn when its tile is about to be seen, and not again.
    const near = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      near.unobserve(entry.target);
      const { item } = entry.target.fmpk, shot = entry.target;
      paintSoon(async () => { if (gone || !shot.isConnected) { near.observe(shot); return; } const handle = await item.paint?.(shot); if (handle?.destroy) gone ? handle.destroy() : handles.add(handle); shot.dataset.fmpkPainted = ''; });
    }), { rootMargin: '240px' });
    const ends = new IntersectionObserver((entries) => entries.forEach((entry) => { if (entry.isIntersecting) { ends.unobserve(entry.target); entry.target.fmpkMore?.(); } }), { rootMargin: '400px' });

    function tile(item, place) {
      const id = `${place}|${item.id}`;
      if (tiles.has(id) && tiles.get(id).fmpk.item === item) return tiles.get(id);
      const node = el('button', 'fmpk-tile'), shot = el('span', 'fmpk-shot'), name = el('span', 'fmpk-name', item.name);
      if (item.brand || item.detail) name.append(el('small', '', item.detail || item.brand));
      node.title = text(item.about) || item.name; node.setAttribute('aria-label', item.name);
      node.dataset.fmpkItem = item.id; node.dataset.fmpkKind = item.kind || '';
      if (item.selected) node.setAttribute('aria-pressed', 'true');
      shot.append(Object.assign(icon(item.icon || 'fa-shapes'), { className: `fas ${item.icon || 'fa-shapes'} fmpk-mark` }));
      node.append(shot, name); node.fmpk = shot.fmpk = { item };
      if (opts.wire) opts.wire(node, item, shot); else node.addEventListener('click', () => pick(item));
      if (item.paint) near.observe(shot);
      tiles.set(id, node);
      return node;
    }
    function pick(item) { used(key, item.id); opts.onPick?.(item); }

    /** The first few of a group, or all of them a screenful at a time. */
    function grid(items, place, few) {
      const node = el('div', 'fmpk-grid');
      let at = 0;
      const more = () => {
        node.append(...items.slice(at, at + (few || MORE)).map((item) => tile(item, place)));
        at += few || MORE;
        if (few || at >= items.length) return;
        const end = el('span'); end.style.cssText = 'grid-column:1/-1;height:1px'; end.fmpkMore = () => { end.remove(); more(); };
        node.append(end); ends.observe(end);
      };
      more();
      return node;
    }
    function group(name, items, place, all, count = items.length) {
      const node = el('section', 'fmpk-group'), head = el('div', 'fmpk-head');
      node.dataset.fmpkGroup = place;
      head.append(el('span', '', name));
      const few = all ? 0 : Math.max(FEW, 0);
      if (few && count > few) { const more = el('button', '', lt('picker_all', 'All {count}', { count })); more.addEventListener('click', () => { chip = place; whole = place; draw(); box.scrollIntoView({ block: 'start' }); }); head.append(more); }
      node.append(head, grid(items, place, few));
      return node;
    }
    const inGroup = (entry) => (item) => arr(entry.kinds).includes(item.kind);
    const shown = () => groups.filter((entry) => data.items.some(inGroup(entry)));
    function draw() {
      if (gone) return;
      const have = shown(), own = data.items.some((item) => item.own);
      const options_ = [...have.map((entry) => [entry.id, entry.name]), ...(own ? [['own', lt('picker_yours', 'Yours')]] : [])];
      if (chip && !options_.some(([id]) => id === chip)) chip = '';
      chips.hidden = options_.length < 2;
      if (chips.dataset.key !== options_.map(([id]) => id).join()) {
        chips.dataset.key = options_.map(([id]) => id).join();
        chips.replaceChildren(...options_.map(([id, name]) => { const node = el('button', 'fmpk-chip', name); node.dataset.fmpkChip = id; node.addEventListener('click', () => { chip = chip === id ? '' : id; whole = ''; draw(); }); return node; }));
      }
      chips.querySelectorAll('.fmpk-chip').forEach((node) => node.setAttribute('aria-pressed', String(node.dataset.fmpkChip === chip)));
      const wanted = have.find((entry) => entry.id === chip), pool = data.items.filter((item) => (chip === 'own' ? item.own : wanted ? inGroup(wanted)(item) : true));
      const F = root.FMFind, asked = { trades: data.trades, names: data.names, recent: recentOf(key) };
      let slide = null; try { slide = opts.slide?.() || null; } catch (error) { /* the host is busy */ }
      const parts = [];
      let others = [];
      if (query) {
        const found = F.find(pool, { ...asked, slide, query });
        if (found.items.length) parts.push(grid(found.items, `q${chip}`));
        others = found.others;
        if (!found.items.length && !others.length) parts.push(el('div', 'fmpk-none', loaded ? lt('picker_nothing', 'Nothing by that name') : ''));
      } else {
        const seen = F.arrange(pool, { ...asked, slide, few: 4 });
        others = seen.others;
        if (chip) { if (seen.items.length) parts.push(grid(seen.items, chip)); }
        else {
          if (seen.fits.length) parts.push(group(opts.fitsName || lt('picker_fits', 'Fits this slide'), seen.fits, 'fits', true));
          if (seen.recent.length) parts.push(group(lt('picker_recent', 'Recently used'), seen.recent, 'recent', true));
          if (have.length < 2) { if (seen.items.length) parts.push(grid(seen.items, 'all')); }
          else {
            // What is already shown above is not repeated right below it: its kind's chip, or "All", has everything.
            const above = new Set([...seen.fits, ...seen.recent]);
            have.forEach((entry) => { const items = seen.items.filter(inGroup(entry)), rest = items.filter((item) => !above.has(item)); if (rest.length) parts.push(group(entry.name, rest, entry.id, false, items.length)); });
          }
        }
      }
      if (others.length) {
        const node = el('section', 'fmpk-group'), button = el('button', 'fmpk-others', lt('picker_others', 'Other trades')), fold = el('div', 'fmpk-fold'), inner = el('div');
        node.dataset.fmpkGroup = 'others';
        const show = () => { button.setAttribute('aria-expanded', String(othersOpen)); fold.classList.toggle('open', othersOpen); fold.inert = !othersOpen; if (othersOpen && !inner.firstChild) inner.append(grid(others, `o${chip}${query ? 'q' : ''}`)); };
        button.append(icon('fa-chevron-down')); fold.append(inner);
        // A search that only another trade's things answer shows them.
        if (query && !parts.some((part) => part.classList.contains('fmpk-grid'))) othersOpen = true;
        show();
        button.addEventListener('click', () => { othersOpen = !othersOpen; show(); });
        node.append(button, fold); parts.push(node);
      }
      list.replaceChildren(...parts);
    }
    let timer = null;
    input.addEventListener('input', () => { query = text(input.value); opts.onSearch?.(input.value); clearTimeout(timer); timer = setTimeout(draw, 60); });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); draw(); if (query) list.querySelector('.fmpk-tile')?.click(); }
      if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); input.value = ''; query = ''; opts.onSearch?.(''); draw(); }
    });
    async function load() {
      try {
        const answer = typeof opts.items === 'function' ? await opts.items((early) => { data = { ...data, items: arr(early) }; draw(); }) : opts.items;
        if (gone) return;
        data = Array.isArray(answer) ? { ...data, items: answer } : { items: arr(obj(answer).items), trades: arr(obj(answer).trades), names: obj(obj(answer).names) };
      } catch (error) { if (!data.items.length) list.replaceChildren(el('div', 'fmpk-none', text(error?.message))); }
      loaded = true;
      if (!gone && data.items.length) draw(); else if (!gone && !list.firstChild) draw();
    }
    const ready = load();
    return {
      element: box, ready, pick, used: (id) => used(key, id),
      /** The slide changed: the same tiles, in the order that suits it now. */
      refresh() { if (!query) draw(); },
      reload() { tiles.clear(); return load(); },
      search(value) { input.value = value; query = text(value); draw(); },
      destroy() { gone = true; clearTimeout(timer); near.disconnect(); ends.disconnect(); handles.forEach((handle) => { try { handle.destroy(); } catch (error) { /* gone */ } }); box.remove(); }
    };
  }
  /** A card beside what was pressed, or a sheet on a phone. `fill(card, close)`; closes on Escape or a tap outside. */
  function popover(anchor, fill, options) {
    const doc = anchor.ownerDocument, opts = obj(options), sheet = root.innerWidth < 640, veil = el('div', `fmpk-veil${sheet ? ' dim' : ''}`), card = el('div', `fmpk-pop${sheet ? ' sheet' : ''}`);
    styles(doc);
    card.setAttribute('role', 'dialog'); if (opts.label) card.setAttribute('aria-label', opts.label);
    if (opts.width && !sheet) card.style.width = `min(${opts.width}px,calc(100vw - 24px))`;
    let open = true, inside = null;
    const place = () => {
      if (sheet || !open) return;
      const at = anchor.getBoundingClientRect(), box = { w: card.offsetWidth, h: card.offsetHeight }, below = root.innerHeight - at.bottom - 12, left = Math.max(12, Math.min(at.left, root.innerWidth - box.w - 12));
      card.style.left = `${left}px`; card.style.top = `${Math.max(12, below >= box.h || below > at.top ? Math.min(at.bottom + 6, root.innerHeight - box.h - 12) : at.top - box.h - 6)}px`;
    };
    function close() {
      if (!open) return; open = false;
      sized.disconnect(); doc.removeEventListener('keydown', key, true); inside?.destroy?.();
      card.classList.add('is-leaving'); veil.classList.add('is-leaving');
      const done = () => { card.remove(); veil.remove(); }; setTimeout(done, 210);
      if (anchor.isConnected) anchor.focus?.({ preventScroll: true });
      opts.onClose?.();
    }
    const key = (event) => { if (event.key !== 'Escape' || (event.target.matches?.('.fmpk-find input') && event.target.value)) return; event.preventDefault(); event.stopPropagation(); close(); };
    const sized = new ResizeObserver(place);
    veil.addEventListener('pointerdown', (event) => { event.preventDefault(); close(); });
    doc.addEventListener('keydown', key, true);
    doc.body.append(veil, card);
    inside = fill(card, close) || null;
    sized.observe(card); place();
    return { close, element: card, place };
  }
  /** The picker in a popover: one thing chosen, and it closes. */
  const choose = (anchor, options) => popover(anchor, (card, close) => mount(card, { ...options, onPick(item) { close(); options.onPick?.(item); } }), { label: options.title || options.placeholder, width: options.width });
  root.FMPicker = { mount, paintNodes, popover, choose };
})(typeof globalThis !== 'undefined' ? globalThis : this);
