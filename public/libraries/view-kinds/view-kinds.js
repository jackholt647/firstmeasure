/**
 * Kinds of view that read and draw themselves (docs/architecture/feed-views.md): Photos, Activity, Team. The Views app,
 * the Photos app, a project's Photos tab, a contact and a dashboard widget are thin hosts: each mounts the same renderer
 * with the same view definition and gives it a scope. The server half is public/v1/crm/kinds.
 *
 *   FirstMateViewKinds.register(id, { styles, mount(node, host) -> { update(), refresh(), destroy(), focus()? }, open(row, host)?,
 *     move(row, { orgId, key, value, from })?, moves: [keys]? })   (cards dragged between a board's columns grouped by one of `moves`)
 *   FirstMateViewKinds.mount(node, { orgId, kind, surface, scope, definition, search, change, tools, open }) -> handle
 *
 * A renderer reads pages with `pager(host)`: through `host.read({ limit, cursor })` in the Views app, else through the kinds route.
 * What a host gives a renderer (`host`): orgId, kind, surface ('view' | 'app' | 'project' | 'contact' | 'widget'), scope,
 * definition(), search(), change(mutate, { save }) (the host redraws and offers Save), tools (an element in the host's
 * header for the kind's own buttons, or null), open.project(id, tab), canChange. The renderer draws one-tap filters and
 * content; the title, the view menu, saving and pinning are the host's.
 */
(function(){
  'use strict';
  if (window.FirstMateViewKinds) return;

  // The words come with the library, whichever app draws a view first.
  window.PlatformLanguage?.ensure?.(['feed_views']);

  const text = (v) => String(v ?? '').trim();
  const arr = (v) => Array.isArray(v) ? v : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const L = (key, fallback, values) => {
    const message = globalThis.PlatformLanguage?.text?.('feed_views', key, fallback, values) ?? fallback;
    return values ? String(message).replace(/\{(\w+)\}/g, (match, name) => values[name] ?? match) : message;
  };
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  /** A person's face: their picture, or their initials on a colour of their own. */
  function face(person, name = ''){
    const full = text(person?.name), words = full.split(/\s+/).filter(Boolean), hue = [...(full || '?')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 360;
    return person?.avatar ? `<span class="fmvk-face ${name}"><img src="${esc(person.avatar)}" alt="" loading="lazy"></span>` : `<span class="fmvk-face ${name}" style="background:hsl(${hue},45%,42%)" aria-hidden="true">${esc(((words[0]?.[0] || '?') + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase())}</span>`;
  }
  const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // ---- Styles: the shared pieces, then each kind's own, once per document ---------------------------------------
  const STYLES = `
.fmvk{--vk-line:var(--fm-border,#eaecf0);--vk-text:var(--fm-text,#101828);--vk-muted:var(--fm-text-3,#667085);--vk-surface:var(--fm-surface,#fff);--vk-hover:var(--fm-hover,#f2f4f7);display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;color:var(--vk-text);container-type:inline-size;container-name:vk}
.fmvk *,.fmvk *::before,.fmvk *::after{box-sizing:border-box}
.fmvk [hidden]{display:none!important}
.fmvk-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 22px 24px}
.fmvk-day{position:sticky;top:0;z-index:2;margin:0 -4px;padding:12px 4px 8px;font-size:13px;font-weight:800;background:var(--vk-back,var(--bg,#f0f2f5))}
.fmvk-end{height:1px}
.fmvk-wait{display:grid;place-items:center;height:56px;color:var(--vk-muted)}
.fmvk-empty{display:grid;place-items:center;align-content:center;gap:10px;min-height:min(320px,60cqh);padding:32px;text-align:center;color:var(--vk-muted);font-weight:600}
.fmvk-empty i{font-size:30px;opacity:.5}
.fmvk-face{display:grid;place-items:center;flex:none;border-radius:50%;overflow:hidden;color:#fff;font-size:12px;font-weight:700;letter-spacing:.02em}
.fmvk-face img{width:100%;height:100%;object-fit:cover}
.fmvk-size{display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 10px;border-radius:9px;color:var(--fm-text-3,#667085)}
.fmvk-size[hidden]{display:none}
.fmvk-size i:first-child{font-size:11px}
.fmvk-size i:last-child{font-size:16px}
.fmvk-size input{-webkit-appearance:none;appearance:none;width:96px;height:20px;margin:0;background:none;cursor:pointer}
.fmvk-size input::-webkit-slider-runnable-track{height:4px;border-radius:4px;background:linear-gradient(to right,var(--primary,#d93025) var(--at,50%),var(--fm-border,#d0d5dd) var(--at,50%))}
.fmvk-size input::-moz-range-track{height:4px;border-radius:4px;background:var(--fm-border,#d0d5dd)}
.fmvk-size input::-moz-range-progress{height:4px;border-radius:4px;background:var(--primary,#d93025)}
.fmvk-size input::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;margin-top:-6px;border-radius:50%;border:0;background:#fff;box-shadow:0 0 0 1px rgba(16,24,40,.12),0 1px 4px rgba(16,24,40,.28);transition:transform .15s ease}
.fmvk-size input::-moz-range-thumb{width:16px;height:16px;border-radius:50%;border:0;background:#fff;box-shadow:0 0 0 1px rgba(16,24,40,.12),0 1px 4px rgba(16,24,40,.28)}
.fmvk-size input:active::-webkit-slider-thumb{transform:scale(1.15)}
.fmvk-size input:focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px;border-radius:6px}
@container vk (max-width:560px){.fmvk-scroll{padding:0 10px 18px}}
.fmvk-pop{position:fixed;z-index:2147483200;box-sizing:border-box;min-width:180px;max-width:min(360px,calc(100vw - 16px));max-height:min(480px,calc(100dvh - 16px));overflow:auto;padding:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-elevated,#fff);color:var(--fm-text,#101828);box-shadow:var(--fm-shadow-lg,0 18px 50px rgba(16,24,40,.18));font:500 14px/1.35 inherit;animation:fmvkPop .16s cubic-bezier(.2,.8,.2,1)}
.fmvk-pop.is-form{width:320px;padding:12px}
.fmvk-pop *{box-sizing:border-box}
.fmvk-pop.leaving{animation:fmvkPop .12s ease-in reverse forwards}
.fmvk-pop[data-sheet]{left:0!important;right:0;bottom:0;top:auto!important;width:100%;max-width:none;max-height:82dvh;padding:8px 12px max(14px,env(safe-area-inset-bottom));border:0;border-radius:18px 18px 0 0;animation-name:fmvkSheet;animation-duration:.28s}
.fmvk-pop[data-sheet]::before{content:'';display:block;width:36px;height:4px;margin:2px auto 10px;border-radius:4px;background:var(--fm-border-strong,#d0d5dd)}
.fmvk-shade{position:fixed;inset:0;z-index:2147483199;background:var(--fm-scrim,rgba(15,23,42,.42));animation:fmvkFade .2s ease-out}
.fmvk-shade.leaving{animation:fmvkFade .14s ease-in reverse forwards}
.fmvk-item{display:flex;align-items:center;gap:11px;width:100%;min-height:36px;padding:7px 10px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}
.fmvk-item:hover,.fmvk-item:focus-visible{background:var(--fm-hover,rgba(16,24,40,.05));outline:none}
.fmvk-item i{width:16px;flex:none;text-align:center;color:var(--fm-text-3,#667085)}
.fmvk-item span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmvk-item.danger,.fmvk-item.danger i{color:var(--fm-danger,#b42318)}
.fmvk-item[disabled]{opacity:.5;cursor:default}
[data-sheet] .fmvk-item{min-height:48px;font-size:16px}
@keyframes fmvkPop{from{opacity:0;transform:scale(.96)}}
@keyframes fmvkSheet{from{transform:translateY(100%)}}
@keyframes fmvkFade{from{opacity:0}}
@media (prefers-reduced-motion:reduce){.fmvk-pop,.fmvk-shade{animation:none!important}}
@media (prefers-reduced-motion:reduce){.fmvk *{transition:none!important;animation:none!important}}
`;
  const styled = new Set();
  function addStyles(id, css){
    if (!css || styled.has(id)) return;
    styled.add(id);
    const tag = document.createElement('style'); tag.dataset.fmvk = id; tag.textContent = css; document.head.appendChild(tag);
  }

  // ---- The server ------------------------------------------------------------------------------------------------
  /** A page of a kind where the Views app is not its host (crm/kinds/api.ts); in Views, `host.read` asks. */
  const api = { query: (orgId, kind, body) => window.PlatformAPI.crm.kindQuery(orgId, kind, body) };

  /**
   * The items of a view, a page at a time. `load()` starts again from the newest, `more()` reads the next page, and
   * `refresh()` reads the newest page in the background and says what changed: only new, changed and removed items
   * (docs/architecture/incremental-refresh.md). An answer to an older question is dropped.
   */
  function pager(host, { limit = 60, arrived, same = (a, b) => JSON.stringify(a) === JSON.stringify(b) } = {}){
    let turn = 0;
    const p = { items: [], next: '', first: null, fields: [], loading: false, error: null, done: false, load, more, refresh, drop };
    let fieldsKey = '';
    const ask = async (cursor) => {
      const more = { limit: typeof limit === 'function' ? limit(cursor) : limit, ...(fieldsKey ? { fields_key: fieldsKey } : {}), ...(cursor ? { cursor } : {}) };
      const page = await (host.read ? host.read(more) : api.query(host.orgId, host.kind, { definition: only(host.definition()), search: host.search?.() || '', scope: host.scope || {}, ...more }));
      if (page.fields) { p.fields = page.fields; fieldsKey = text(page.fields_key); }
      arrived?.(arr(page.rows)); return page;
    };
    /** Only what the server reads: how a view looks is not a new question. */
    function only(def = {}){ return { filter: def.filter || { match:'all', rules:[] }, sort: arr(def.sort) }; }
    async function load(){
      const mine = ++turn; p.loading = true; p.error = null;
      try { const page = await ask(''); if (mine !== turn) return false; p.items = arr(page.rows); p.next = text(page.next); p.first = page; p.done = !p.next; }
      catch (error) { if (mine !== turn) return false; p.error = error; }
      p.loading = false; return true;
    }
    async function more(){
      if (p.loading || !p.next) return [];
      const mine = turn; p.loading = true; p.error = null;
      try {
        const page = await ask(p.next); if (mine !== turn) return [];
        const known = new Set(p.items.map((item) => item.id)), added = arr(page.rows).filter((item) => !known.has(item.id));
        p.items = [...p.items, ...added]; p.next = text(page.next); p.done = !p.next; p.loading = false; return added;
      } catch (error) { if (mine === turn) { p.error = error; p.loading = false; } return []; }
    }
    async function refresh(){
      if (p.loading) return null;
      const mine = turn; let page;
      try { page = await ask(''); } catch { return null; }
      if (mine !== turn || p.loading) return null;
      const fresh = arr(page.rows), ids = new Set(fresh.map((item) => item.id)), known = new Map(p.items.map((item) => [item.id, item]));
      const edge = page.next && fresh.length ? text(fresh.at(-1).at) : '';
      const older = p.items.filter((item) => !ids.has(item.id) && edge && text(item.at) <= edge);
      const removed = p.items.filter((item) => !ids.has(item.id) && !older.includes(item)).map((item) => item.id);
      const added = fresh.filter((item) => !known.has(item.id)), changed = fresh.filter((item) => known.has(item.id) && !same(known.get(item.id), item));
      if (!added.length && !changed.length && !removed.length) return null;
      p.items = [...fresh, ...older]; p.first = page; if (!older.length) { p.next = text(page.next); p.done = !p.next; }
      return { added, changed, removed };
    }
    function drop(ids){ const gone = new Set(ids); p.items = p.items.filter((item) => !gone.has(item.id)); }
    return p;
  }

  /** Reads on as the end comes near. Returns stop(). */
  function whenNear(scroller, sentinel, run, margin = 900){
    const watcher = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) run(); }, { root: scroller, rootMargin: `${margin}px 0px` });
    watcher.observe(sentinel);
    /** Asked again after a page is drawn: a short page may leave the end in sight. */
    return { again(){ watcher.unobserve(sentinel); watcher.observe(sentinel); }, stop(){ watcher.disconnect(); } };
  }

  // ---- Words for times -------------------------------------------------------------------------------------------
  const dayKey = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const locale = () => globalThis.PlatformLanguage?.locale?.() || undefined;
  /** Times are written on every tile that scrolls in: one formatter for each way of writing them. */
  const formats = new Map();
  const format = (options) => { const key = `${locale() || ''}|${JSON.stringify(options)}`; let one = formats.get(key); if (!one) formats.set(key, one = new Intl.DateTimeFormat(locale(), options)); return one; };
  function dayLabel(key){
    const today = new Date(), yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (key === dayKey(today)) return L('today', 'Today');
    if (key === dayKey(yesterday)) return L('yesterday', 'Yesterday');
    const [y, m, d] = key.split('-').map(Number), date = new Date(y, m - 1, d);
    if (!y) return L('no_date', 'No date');
    return format({ weekday:'long', month:'long', day:'numeric', ...(y === today.getFullYear() ? {} : { year:'numeric' }) }).format(date);
  }
  const clock = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? '' : format({ hour:'numeric', minute:'2-digit' }).format(d); };
  /** Items under their day, in order. */
  function byDay(items){
    const days = [];
    for (const item of items) { const key = dayKey(item.at); if (days.at(-1)?.key !== key) days.push({ key, items: [] }); days.at(-1).items.push(item); }
    return days;
  }

  // ---- Filters: a one-tap filter is an ordinary rule of the view's filter -------------------------------------------
  const rulesOf = (definition) => arr(definition?.filter?.rules);
  const ruleOf = (definition, field, operator) => rulesOf(definition).find((r) => r && r.field === field && (!operator || r.operator === operator));
  const valueOf = (definition, field) => { const r = ruleOf(definition, field); return r ? (Array.isArray(r.value) ? r.value : [r.value]) : []; };
  /** Sets the one rule a field has here; null takes it out. For host.change(). */
  function setRule(definition, field, rule, operator){
    const rest = rulesOf(definition).filter((r) => !(r && r.field === field && (!operator || r.operator === operator)));
    definition.filter = { match:'all', ...(definition.filter || {}), rules: rule ? [...rest, { field, ...rule }] : rest };
  }

  // ---- Size ------------------------------------------------------------------------------------------------------
  /** The view's tile size, 1 to 5 (definition `tiles.size`), used by pictures and by the tiles of every collection. */
  const SIZES = [1, 2, 3, 4, 5];
  const sizeOf = (definition) => { const n = Math.round(Number(definition?.tiles?.size)); return SIZES.includes(n) ? n : 3; };
  const setSize = (definition, size) => { definition.tiles = { ...(definition.tiles || {}), size }; };
  /** The least width of a card and the row height of pictures at each size. */
  const TILE_WIDTH = { 1: 150, 2: 190, 3: 240, 4: 320, 5: 430 };
  const ROW_HEIGHT = { 1: 90, 2: 130, 3: 190, 4: 270, 5: 390 };
  /** The size slider. `live(size)` while it moves (draw), `done(size)` when let go (keep). */
  function sizeControl(value, { live, done } = {}){
    const label = L('size', 'Size');
    const node = el(`<label class="fmvk-size" title="${esc(label)}"><i class="fas fa-image" aria-hidden="true"></i><input type="range" min="1" max="5" step="1" value="${value}" aria-label="${esc(label)}"><i class="fas fa-image" aria-hidden="true"></i></label>`);
    const input = node.querySelector('input'), paint = () => input.style.setProperty('--at', `${(Number(input.value) - 1) * 25}%`);
    paint(); addStyles('shared', STYLES);
    input.addEventListener('input', () => { paint(); live?.(Number(input.value)); });
    input.addEventListener('change', () => done?.(Number(input.value)));
    return { node, set(size){ if (Number(input.value) !== size) { input.value = String(size); paint(); } } };
  }

  // ---- The mosaic: whole pictures in even rows ----------------------------------------------------------------------
  /**
   * Rows of pictures at their own shape, every full row exactly `width` wide and near `height` high. The last row keeps
   * the row height. Returns [{ items: [{ item, width }], height }]. Pure: the renderer reads the width once and writes.
   */
  const shapeOf = (item) => { const r = Number(item.width) / Number(item.height); return Number.isFinite(r) && r > 0 ? Math.min(2.6, Math.max(.55, r)) : 4 / 3; };
  function justify(items, width, height, gap = 6){
    const rows = [], shape = shapeOf; let row = [], ratios = 0;
    const close = (full) => {
      const room = width - gap * (row.length - 1), h = full ? room / ratios : Math.min(height, room / ratios);
      let used = 0;
      rows.push({ height: Math.round(h), items: row.map((item, i) => { const w = full && i === row.length - 1 ? room - used : Math.floor(shape(item) * h); used += w; return { item, width: Math.max(1, w) }; }) });
      row = []; ratios = 0;
    };
    for (const item of items) { row.push(item); ratios += shape(item); if ((width - gap * (row.length - 1)) / ratios <= height) close(true); }
    if (row.length) close(false);
    return rows;
  }

  // ---- Parts loaded when they are first needed ------------------------------------------------------------------------
  const LIBRARIES = {
    markup: { file: '/libraries/markup/firstmate-markup.js', has: () => window.FirstMateMarkup },
    'photo-viewer': { file: '/libraries/view-kinds/photo-viewer.js', has: () => window.FirstMatePhotoViewer?.ready && window.FirstMatePhotoViewer },
    'photo-add': { file: '/libraries/view-kinds/photo-add.js', has: () => window.FirstMatePhotoAdd },
    'photo-gallery': { file: '/libraries/view-kinds/photo-gallery.js', has: () => window.FirstMatePhotoGallery },
    'photo-actions': { file: '/libraries/view-kinds/photo-actions.js', has: () => window.FirstMatePhotoActions }
  };
  /** One of the above, loaded if it is not here yet. */
  async function library(name){
    const part = LIBRARIES[name];
    if (!part.has()) await window.FirstMateEmbeddableApps?.ensureFiles?.([part.file]);
    const found = part.has(); if (!found) throw new Error(L('load_failed', 'This could not be loaded.'));
    return found;
  }
  // The viewer waits for the first photo opened; until then these bring it. Activity, Team, a widget and the assistant
  // call the same open() (photo-viewer.js says what it takes).
  if (!window.FirstMatePhotoViewer) window.FirstMatePhotoViewer = {
    open: async (options) => {
      // Where the photo was pressed, before anything is awaited.
      const tile = options?.tile?.(options.id), origin = options?.origin || tile || document.activeElement?.closest?.('button,a') || undefined;
      return (await library('photo-viewer')).open({ ...options, origin });
    },
    restore: async (options) => window.Portal?.navigation?.read?.()?.photo ? (await library('photo-viewer')).restore(options) : null
  };

  // ---- A small window at a button: a menu or a short form; a sheet from the bottom on a phone ---------------------------
  let popped = null;
  /** build(node, close) fills it. Closes on a press outside, Escape, or close(). */
  function popover(anchor, { label = '', className = '', build, onClose } = {}){
    const again = popped?.anchor === anchor; popped?.close(false); if (again) return null;
    addStyles('shared', STYLES);
    const node = document.createElement('div'), sheet = innerWidth <= 700, shade = sheet ? Object.assign(document.createElement('div'), { className: 'fmvk-shade' }) : null;
    node.className = `fmvk-pop ${className}`; node.setAttribute('role', className === 'is-form' ? 'dialog' : 'menu'); node.setAttribute('aria-label', label); node.style.fontFamily = getComputedStyle(anchor).fontFamily;
    if (sheet) node.dataset.sheet = '';
    const close = (focus = true) => {
      if (popped?.node !== node) return; popped = null; sized?.disconnect();
      removeEventListener('keydown', key, true); removeEventListener('pointerdown', down, true); removeEventListener('resize', away);
      anchor.setAttribute?.('aria-expanded', 'false'); onClose?.();
      for (const part of [node, shade]) if (part) { part.classList.add('leaving'); setTimeout(() => part.remove(), reduced() ? 0 : 130); }
      if (focus) anchor.focus?.({ preventScroll:true });
    };
    const away = () => { if (!node.contains(document.activeElement) || !sheet) close(false); };
    const down = (event) => { if (!node.contains(event.target) && !anchor.contains?.(event.target)) { if (sheet) { event.preventDefault(); event.stopPropagation(); } close(false); } };
    const key = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key) || className === 'is-form') return;
      const items = [...node.querySelectorAll('button:not([disabled])')]; if (!items.length) return;
      event.preventDefault(); event.stopPropagation(); items[(items.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : items.length - 1) + (items.includes(document.activeElement) ? 0 : event.key === 'ArrowDown' ? 0 : 1)) % items.length].focus();
    };
    popped = { anchor, node, close };
    if (shade) document.body.append(shade);
    document.body.append(node); build?.(node, close);
    // Under its button, or above it where there is no room; again when what is in it changes its height.
    const place = () => {
      const at = anchor.getBoundingClientRect(), wide = node.offsetWidth, tall = node.offsetHeight; if (!at.width && !at.height) return;
      const under = at.bottom + 6 + tall <= innerHeight - 8 || at.top < tall + 14 && innerHeight - at.bottom >= at.top;
      node.style.left = `${Math.max(8, Math.min(at.left + wide > innerWidth - 8 ? at.right - wide : at.left, innerWidth - wide - 8))}px`;
      node.style.top = `${under ? Math.max(8, Math.min(at.bottom + 6, innerHeight - tall - 8)) : Math.max(8, at.top - tall - 6)}px`; node.style.transformOrigin = under ? 'top' : 'bottom';
    };
    const sized = sheet ? null : new ResizeObserver(place); if (!sheet) { place(); sized.observe(node); }
    anchor.setAttribute?.('aria-expanded', 'true');
    // The press that opened it is over by the next task.
    setTimeout(() => { if (popped?.node !== node) return; addEventListener('keydown', key, true); addEventListener('pointerdown', down, true); addEventListener('resize', away); });
    if (!sheet || className !== 'is-form') node.querySelector('input,button')?.focus({ preventScroll:true });
    return popped;
  }
  /** items: [{ id, icon, label, danger, run() }] */
  const menu = (anchor, items, options = {}) => popover(anchor, { ...options, build(node, close){
    node.innerHTML = items.map((item, i) => `<button type="button" class="fmvk-item${item.danger ? ' danger' : ''}" role="menuitem" data-i="${i}"${item.disabled ? ' disabled' : ''}><i class="fas ${esc(item.icon)}" aria-hidden="true"></i><span>${esc(item.label)}</span></button>`).join('');
    node.addEventListener('click', (event) => { const item = items[event.target.closest('[data-i]')?.dataset.i]; if (item) { close(); item.run?.(); } });
  } });

  // ---- What is behind a view ------------------------------------------------------------------------------------------
  /** A sticky heading covers what scrolls under it, so it is the colour of whatever the host put behind the view, on this
   *  width and in this colour scheme (`--vk-back`). Returns stop(). */
  function backdrop(root){
    let timer = 0;
    const read = () => { if (!root.isConnected) return; for (let node = root.parentElement; node; node = node.parentElement) { const color = getComputedStyle(node).backgroundColor; if (color && !/^(transparent|rgba\(.*,\s*0\))$/.test(color)) { if (root.style.getPropertyValue('--vk-back') !== color) root.style.setProperty('--vk-back', color); return; } } };
    const later = () => { clearTimeout(timer); timer = setTimeout(read, 60); };
    const theme = new MutationObserver(later); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fm-theme'] });
    addEventListener('resize', later); read(); later();
    return () => { clearTimeout(timer); theme.disconnect(); removeEventListener('resize', later); };
  }

  // ---- Kinds -------------------------------------------------------------------------------------------------------
  const kinds = new Map();
  function register(id, kind){ if (!kinds.has(id)) kinds.set(id, kind); }
  function mount(node, options){
    const kind = kinds.get(options.kind); if (!kind) return null;
    addStyles('shared', STYLES); addStyles(options.kind, kind.styles);
    const root = document.createElement('div');
    root.className = `fmvk fmvk-${options.kind}`; root.dataset.surface = options.surface || 'view';
    node.replaceChildren(root);
    const host = { surface:'view', scope:{}, search: () => '', tools: null, canChange: true, change(){}, open:{}, ...options };
    const unback = backdrop(root);
    let handle; try { handle = kind.mount(root, host); } catch (error) { unback(); root.remove(); throw error; }
    return { root, kind: options.kind, update: () => handle?.update?.(), refresh: () => handle?.refresh?.(), focus: () => handle?.focus?.(), destroy(){ unback(); try { handle?.destroy?.(); } finally { root.remove(); host.tools?.replaceChildren?.(); } } };
  }

  /** What a pressed row of a kind opens, where the host draws the rows (a list, a board, tiles). */
  const openRow = (id, row, host) => kinds.get(id)?.open?.(row, host);

  /** Whether cards of a kind can be dragged between the columns of a board grouped by this field, and the writer. */
  const movable = (id, key) => !!kinds.get(id)?.move && arr(kinds.get(id).moves).includes(key);
  const move = (id, { row, ...to }) => kinds.get(id).move(row, to);

  window.FirstMateViewKinds = { register, movable, move, has: (id) => kinds.has(id), mount, openRow, api, pager, whenNear, byDay, dayKey, dayLabel, clock, face, rulesOf, ruleOf, valueOf, setRule, sizeOf, setSize, sizeControl, TILE_WIDTH, ROW_HEIGHT, justify, shapeOf, library, popover, menu, addStyles, reduced, el, esc, text, arr, L };
})();
