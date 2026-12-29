/* public/libraries/app-screens/app-screens.js
 *
 * What an app built from screens stands on (GP-750; drawn from Payroll's core, GP-743): words, money and dates, one
 * store of data shared by every open screen, writes, the small pieces of markup, and screens that mount the same in a
 * tab, a project window, a dashboard tile and beside the assistant. docs/architecture/app-screens.md is the guide.
 *
 *   const core = FirstMateScreens.create({
 *     id,                                  the app's word ('finance'): its language namespace, root class and log name
 *     src, rev, css,                       this app's core.js address, its version, its stylesheet beside it
 *     files: { <screen>: 'list.js' },      the file of each screen, loaded when it is first shown
 *     loads: ['/libraries/…'],             shared files every screen needs besides the data grid, side panel and kit
 *     actions, holds,                      what each control needs ({ all, any }) and how each need is checked
 *     resources: { name: ({ orgId, scope, args }) => Promise }, steady: ['views'],
 *     updated,                             window event a write sends ('fm:payments:updated')
 *     realtime,                            event type the server sends after an agent's write
 *     context(ctx)                         more for every screen's ctx
 *   })
 *
 * A screen: core.defineView(id, { mount(host, ctx) }) returning { destroy(), setActive?, refresh?, show?, serialize?, context?, question? }.
 * ctx: orgId, scope (what narrows the data: { project_id, branch_id }), params, data, can(action), perform(work, options),
 * area(), panel(options), go(next, how), routed, screen, setScope(next), changed().
 */
(function(root){
  'use strict';
  if (root.FirstMateScreens) return;

  const document = root.document;
  const SCRIPT_SRC = String(document?.currentScript?.src || '');
  const REV = '20261229-gp750n';
  const clean = (value) => String(value ?? '').trim();
  const obj = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const arr = (value) => Array.isArray(value) ? value : [];
  const num = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (match) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[match]));
  const fill = (text, values) => String(text ?? '').replace(/\{(\w+)\}/g, (match, name) => (values && values[name] != null ? String(values[name]) : match));
  const tip = (text) => (text ? ` data-fm-tooltip="${esc(text)}"` : '');
  const kit = () => root.FirstMatePeople?.kit;
  const toast = (title, message = '', ok = true) => { try { root.Portal?.ui?.showToast?.(title, message, ok); } catch (_) {} };
  const word = (key, fallback, values) => { const readable = fill(fallback, values); return root.PlatformLanguage?.text?.('app-screens', key, readable, values) ?? readable; };

  // ---- Dates and money -------------------------------------------------------------------------------------

  const locale = () => root.PlatformLanguage?.formatLocale?.() || undefined;
  // Making a format costs a phone about a millisecond and a list says hundreds of dates and amounts: each is made once.
  const formats = new Map();
  function format(Kind, options, where = locale()){
    const key = `${Kind.name}|${where || ''}|${JSON.stringify(options)}`;
    if (!formats.has(key)) formats.set(key, new Kind(where, options));
    return formats.get(key);
  }
  function dayKey(value = new Date()){
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  const dateOf = (value) => { const raw = clean(value); return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00`) : new Date(raw); };
  function addDays(key, days){ const date = dateOf(key); date.setDate(date.getDate() + num(days)); return dayKey(date); }
  /** "Dec 24", with the year when it is another one. A plain day stays that day in every time zone. */
  function dateLabel(value, options = {}){
    const date = clean(value) ? dateOf(value) : null;
    if (!date || !Number.isFinite(date.getTime())) return clean(value);
    const year = options.year ?? date.getFullYear() !== new Date().getFullYear();
    return format(Intl.DateTimeFormat, { ...(options.weekday ? { weekday:'short' } : {}), month:'short', day:'numeric', ...(year ? { year:'numeric' } : {}) }).format(date);
  }
  /** A due date as people say it: its year only when it is far enough away to be mistaken. */
  const dateNear = (value, options = {}) => dateLabel(value, Math.abs(dateOf(value) - Date.now()) < 300 * 86400000 ? { ...options, year:false } : options);
  const monthLabel = (value) => { const date = dateOf(value); return format(Intl.DateTimeFormat, { month:'long', year:'numeric' }).format(date); };
  function timeLabel(value){ const date = new Date(clean(value)); return Number.isFinite(date.getTime()) ? format(Intl.DateTimeFormat, { hour:'numeric', minute:'2-digit' }).format(date) : ''; }
  function dateTimeLabel(value){ const raw = clean(value); return raw ? `${dateLabel(raw)}${raw.length > 10 ? ` ${timeLabel(raw)}` : ''}` : ''; }
  function money(cents, currency = 'USD', options = {}){
    const code = clean(currency || 'USD').toUpperCase();
    try { return format(Intl.NumberFormat, { style:'currency', currency:code, ...options }).format(num(cents) / 100).replace('-', '\u2212'); }
    catch (_) { return `${(num(cents) / 100).toFixed(2)} ${code}`; }
  }
  /** Whole amounts, for figures at the top of a screen and charts. */
  const moneyShort = (cents, currency) => money(cents, currency, { maximumFractionDigits:0, minimumFractionDigits:0 });
  /** As few characters as it can be said in: $12.4K, for a tile or an axis. */
  const moneyTiny = (cents, currency) => (Math.abs(num(cents)) < 1000000 ? moneyShort(cents, currency) : money(cents, currency, { notation:'compact', maximumFractionDigits:1, minimumFractionDigits:0 }));
  const minus = (cents, currency) => (num(cents) ? `\u2212${money(Math.abs(num(cents)), currency)}` : money(0, currency));
  const percent = (value) => format(Intl.NumberFormat, { style:'percent', maximumFractionDigits:0 }).format(num(value));
  const decimalSign = () => { try { return new Intl.NumberFormat(locale()).formatToParts(1.5).find((part) => part.type === 'decimal').value; } catch (_) { return '.'; } };
  /** What someone typed as an amount, in cents; null when it is not one. */
  function centsOf(text){
    const raw = clean(text).replace(/[^\d.,-]/g, '');
    if (!raw) return null;
    // The last separator is the decimal one when one or two digits follow it, and in every other case but thousands
    // (12,345), where it is this language's own decimal sign: 12.345 in English is a slip for 12.35, not twelve thousand.
    const at = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(',')), after = raw.length - at - 1;
    const decimals = at >= 0 && (after <= 2 || (raw[at] === decimalSign() && raw.indexOf(raw[at]) === at));
    const value = Number(decimals ? `${raw.slice(0, at).replace(/[.,]/g, '')}.${raw.slice(at + 1)}` : raw.replace(/[.,]/g, ''));
    return Number.isFinite(value) ? Math.round(value * 100) : null;
  }

  // ---- What this person may do -----------------------------------------------------------------------------

  /** A permission of the signed-in person. */
  function perm(key, context){
    if (typeof root.Portal?.util?.hasPerm === 'function') return root.Portal.util.hasPerm(key) === true;
    const permissions = obj(context?.permissions || root.Portal?.currentUser?.permissions);
    if (permissions[key] === false) return false;
    return permissions['*'] === true || permissions[key] === true;
  }
  /** An organization switch. Until its state has loaded nothing is hidden for it: the server decides. */
  function feature(key){
    const state = (root.Portal?.capabilities || root.PlatformAPI?.capabilities)?.current?.();
    if (!state?.definitions_by_key || !state?.effective_by_key) return true;
    return state.effective_by_key[key] === true;
  }
  const orgOf = (context) => clean(context?.orgId || root.__APP?.userOrgId || root.__APP?.orgId);

  // ---- Files -----------------------------------------------------------------------------------------------

  const loads = new Map();
  function loadFile(url){
    if (!loads.has(url)) loads.set(url, Promise.resolve(root.FirstMateEmbeddableApps.ensureFiles([url])).catch((error) => { loads.delete(url); throw error; }));
    return loads.get(url);
  }
  const siblingUrl = (path, src = SCRIPT_SRC) => new URL(`../${path}?v=${REV}`, src || new URL('../libraries/app-screens/', root.location.href)).href;
  function addStyles(id, href){
    if (document.getElementById(id)) return;
    const link = document.createElement('link');
    link.id = id; link.rel = 'stylesheet'; link.href = href;
    document.head.appendChild(link);
  }
  function ensureShared(){
    addStyles('fms-styles', siblingUrl('app-screens/app-screens.css'));
    return Promise.all([
      root.FirstMateDataGrid ? null : loadFile(siblingUrl('data-grid/data-grid.js')),
      root.FirstMateSidePanel ? null : loadFile(siblingUrl('side-panel/side-panel.js')),
      kit() ? null : loadFile(siblingUrl('apps/people/people-kit.js'))
    ].filter(Boolean)).then(() => {
      // Asked for now, not when the first rows or the first panel are there: neither is ever seen without its styles.
      root.FirstMateDataGrid.ensureStyles(); root.FirstMateSidePanel.ensureStyles?.(); kit()?.ensureStyles?.();
    });
  }

  // ---- Markup every screen shares --------------------------------------------------------------------------

  /*
   * Pages over each other in one area: opening something slides it in from the right over what it came from, Back slides
   * it out again. What it came from stays as it was (scroll, focus). `host` needs a height; each page scrolls itself.
   *   const pages = ui.slides(host);
   *   pages.first                         the page at the bottom
   *   pages.push((el) => {...})           draws the next page; may return a function that runs when it is gone
   *   pages.back(), pages.depth(), pages.top(), pages.destroy()
   */
  function slides(host){
    host.classList.add('fms-slides');
    const stack = [];
    const make = () => { const el = document.createElement('div'); el.className = 'fms-slide'; el.tabIndex = -1; host.appendChild(el); return el; };
    const under = (el, on) => { el.classList.toggle('under', on); el.inert = on; };
    stack.push({ el:make() });
    return {
      first:stack[0].el, depth:() => stack.length - 1, top:() => stack.at(-1).el,
      push(draw){
        const below = stack.at(-1), el = make(), entry = { el, opener:document.activeElement, gone:null };
        el.classList.add('coming');
        stack.push(entry);
        entry.gone = draw(el) || null;
        void el.offsetWidth;
        el.classList.remove('coming');
        under(below.el, true);
        // Keys (Escape, Tab) go to the page now shown.
        if (!el.contains(document.activeElement)) el.focus({ preventScroll:true });
        return el;
      },
      back(){
        if (stack.length < 2) return false;
        const entry = stack.pop();
        under(stack.at(-1).el, false);
        entry.el.inert = true;
        entry.el.classList.add('going');
        let done = false;
        const finish = () => { if (done) return; done = true; try { entry.gone?.(); } finally { entry.el.remove(); } };
        entry.el.addEventListener('transitionend', (event) => { if (event.target === entry.el) finish(); });
        setTimeout(finish, 400);
        // What opened it may have been drawn again meanwhile: then the page itself takes the focus.
        (entry.opener?.isConnected ? entry.opener : stack.at(-1).el).focus?.({ preventScroll:true });
        return true;
      },
      destroy(){ while (stack.length) stack.pop().gone?.(); host.replaceChildren(); }
    };
  }

  const icon = (name) => (name ? `<i class="fas ${esc(name)}" aria-hidden="true"></i>` : '');
  const ui = {
    icon, slides,
    /** tone: '' | primary | quiet | danger | warn. In a tight place the words leave and the icon stays (`collapse`). */
    button({ label, icon:name = '', tone = '', attrs = '', tooltip = '', collapse = false, count = 0, disabled = false }){
      return `<button type="button" class="fms-btn${tone ? ` ${esc(tone)}` : ''}${collapse ? ' collapse' : ''}" aria-label="${esc(label)}" ${attrs}${disabled ? ' disabled' : ''}${tip(tooltip || (collapse ? label : ''))}>${icon(name)}<span>${esc(label)}</span>${count ? `<b class="fms-count">${esc(count)}</b>` : ''}</button>`;
    },
    iconButton:({ label, icon:name, attrs = '', tone = '', pressed = null, disabled = false }) => `<button type="button" class="fms-icon-btn${tone ? ` ${esc(tone)}` : ''}" aria-label="${esc(label)}"${pressed === null ? '' : ` aria-pressed="${!!pressed}"`} ${attrs}${disabled ? ' disabled' : ''}${tip(label)}>${icon(name)}</button>`,
    /** A short state with its colour: neutral, ok, warn, danger, info, muted. */
    status:({ label, tone = 'neutral', tooltip = '' }) => `<span class="fms-status ${esc(tone)}"${tip(tooltip)}><i aria-hidden="true"></i>${esc(label)}</span>`,
    /** Something to settle, that opens where it is settled. */
    flag:({ label, tone = 'warn', attrs = '', tooltip = '', icon:name = 'fa-triangle-exclamation' }) => `<button type="button" class="fms-flag ${esc(tone)}" ${attrs}${tip(tooltip)}>${icon(name)}<span>${esc(label)}</span></button>`,
    /** The mark at the start of a row: an icon on its colour. */
    mark:(name, tone = 'neutral') => `<span class="fms-mark ${esc(tone)}" aria-hidden="true">${icon(name)}</span>`,
    /** A row's name and one short line under it. */
    name:(title, under = '', lead = '') => `<span class="fms-name">${lead}<span><b>${esc(title)}</b>${under ? `<small>${under}</small>` : ''}</span></span>`,
    /** One choice of a few, always visible: [{ id, label, icon, count }]. */
    segments:(items, value, { attr = 'data-seg', label = '' } = {}) => `<div class="fms-seg" role="radiogroup" aria-label="${esc(label)}">${items.map((item) => `<button type="button" role="radio" aria-checked="${item.id === value}" ${attr}="${esc(item.id)}">${icon(item.icon)}<span>${esc(item.label)}</span>${item.count ? `<b class="fms-count">${esc(item.count)}</b>` : ''}</button>`).join('')}</div>`,
    search:({ value = '', label = word('search', 'Search'), attrs = 'data-search' } = {}) => `<label class="fms-search">${icon('fa-magnifying-glass')}<input type="search" data-fm-escape value="${esc(value)}" placeholder="${esc(label)}" aria-label="${esc(label)}" autocomplete="off" ${attrs}></label>`,
    /** Nothing here, or it could not be read. `retry` adds the button (data-act="retry"). */
    state:({ icon:name = 'fa-circle-info', title, retry = false, action = '' }) => `<div class="fms-state">${icon(name)}<strong>${esc(title)}</strong>${retry ? ui.button({ label:word('try_again', 'Try again'), icon:'fa-rotate', attrs:'data-act="retry"' }) : action}</div>`,
    /** Label and figure. `act` makes it a button to what it counts. A figure still being read is a bar, one not known is said in words. `mark` shows that the tooltip says something about this very figure. */
    figure:({ label, value, tone = '', tooltip = '', attrs = '', wait = false, mark = false }) => `<${attrs ? 'button type="button"' : 'div'} class="fms-figure ${esc(tone)}" ${attrs}${tip(tooltip)}><span>${mark ? esc(label).replace(/\S+$/, (last) => `<span class="fms-glue">${last} <i class="fas fa-circle-info" aria-hidden="true"></i></span>`) : esc(label)}</span>${wait ? '<i class="fms-wait" aria-hidden="true"></i>' : `<b>${esc(value)}</b>`}</${attrs ? 'button' : 'div'}>`,
    skeleton:(rows = 5, { lead = true } = {}) => `<div class="fms-skel" aria-hidden="true">${`<div>${lead ? '<i class="lead"></i>' : ''}<span><i></i><i></i></span><i class="part"></i></div>`.repeat(rows)}</div>`,
    patch:(host, html, options = {}) => { if (kit()?.patch) return kit().patch(host, html, { key:(node) => node.getAttribute?.('data-key') || null, ...options }); if (host.innerHTML !== html) host.innerHTML = html; return true; },
    /** A menu, a small form or a question at the thing it is about: the People kit's. */
    menu:(anchor, options) => kit().menu(anchor, { onSelect:(item) => item.onSelect?.(), ...options }),
    form:(anchor, options) => kit().form(anchor, options),
    confirm:(anchor, options) => kit().confirm(anchor, options),
    /** Asked before something typed and not saved is let go. */
    discard:(anchor) => kit().confirm(anchor, { title:word('discard_changes', 'Discard your changes?'), confirmLabel:word('discard', 'Discard'), tone:'danger' }),
    select:(options) => kit().select(options)
  };

  /*
   * Changes where the page is. `keys` are the route params the app owns. What was opened from here and is closed again
   * goes back to that entry (`replace`): a new one like it would be a Back that does nothing.
   */
  function travel(nav, route, { source, keys, replace = false }){
    const ownedKeys = arr(keys).length ? keys : Object.keys(route).filter((key) => key !== 'tab');
    if (!nav?.navigate) return;
    if (!replace || !nav.replace) { nav.navigate(route, { source, ownedKeys }); return; }
    const entries = root.navigation?.entries?.() || [], before = entries[root.navigation?.currentEntry?.index - 1];
    if (before?.url && before.url !== root.location.href && before.url === nav.urlFor?.(route)?.href) Promise.resolve(root.navigation.traverseTo(before.key).finished).catch(() => {});
    else nav.replace(route, { source, ownedKeys });
  }

  // ---- An app ----------------------------------------------------------------------------------------------

  const ECHO_MS = 1500;

  function create(app){
    const NS = clean(app.id), names = `fms fms-${NS}`;
    const t = (key, fallback, values) => { const readable = fill(fallback, values); return root.PlatformLanguage?.text?.(NS, key, readable, values) ?? readable; };
    const steady = new Set(arr(app.steady));
    const resources = obj(app.resources);

    function allows(id, context){
      const entry = obj(app.actions)[id];
      if (!entry) { console.warn(`[${NS}] an action nobody declared`, id); return false; }
      const holds = (key) => app.holds?.[key] ? app.holds[key](context) === true : perm(key, context);
      return arr(entry.all).every(holds) && (!entry.any || entry.any.some(holds));
    }

    // ---- Data ----
    /*
     * One store per organization and scope, shared by every open screen and widget. A screen watches the names it draws
     * and is told only when an answer differs from the last one. A name may carry its own arguments
     * ('records?direction=in&states=overdue'): each question is kept apart. Kept answers show at once and are read again.
     */
    const stores = new Map();
    let wroteAt = 0;
    const followed = new Set();
    function follow(orgId){
      if (!app.realtime || !orgId || followed.has(orgId) || !root.PlatformRealtime?.subscribe) return;
      followed.add(orgId);
      let later = 0;
      // This page's own write comes back as well, just after the screens began to read it: that one waits until they have.
      const changed = () => { clearTimeout(later); later = setTimeout(() => root.dispatchEvent(new Event(app.updated)), Date.now() - wroteAt < ECHO_MS ? 2 * ECHO_MS : 0); };
      for (const type of arr(app.realtime)) root.PlatformRealtime.subscribe(orgId, type, changed, { onResync:changed });
    }
    const scopeKey = (scope) => JSON.stringify(Object.entries(obj(scope)).filter(([, value]) => clean(value)).sort());
    function store(orgId, scope = {}){
      const id = `${orgId}|${scopeKey(scope)}`;
      if (stores.has(id)) return stores.get(id);
      const entries = new Map(), watches = new Set();
      const sibling = [...stores.values()].find((other) => other.orgId === orgId);
      if (sibling) for (const name of steady) { const known = sibling.known(name); if (known) entries.set(name, known); }
      const entry = (name) => { if (!entries.has(name)) entries.set(name, { value:undefined, key:'', error:'', at:0, busy:null, again:false, began:0 }); return entries.get(name); };
      const tell = (changed) => { for (const watch of [...watches]) { const mine = changed.filter((name) => watch.names.includes(name)); if (mine.length) { try { watch.fn(mine); } catch (error) { console.error(`[${NS}] a screen failed to draw`, error); } } } };
      let held = 0, timer = 0;
      function read(name){
        const it = entry(name);
        if (it.busy) { it.again = true; return it.busy; }
        const [resource, query = ''] = name.split('?');
        const failed = word('unavailable', 'This could not be loaded.'), began = it.began = Date.now();
        it.busy = Promise.resolve().then(() => { if (!resources[resource]) throw new Error(failed); return resources[resource]({ orgId, scope, args:{ ...scope, ...Object.fromEntries(new URLSearchParams(query)) } }); })
          .then((value) => ({ value }), (error) => ({ error:clean(error?.message) || failed })).then((result) => {
            it.busy = null;
            const again = it.again;
            it.again = false;
            // Asked again meanwhile: an answer from before the last write is not shown, a later one is until the next.
            if (again && (held || began < wroteAt)) return read(name);
            const first = !it.at;
            it.at = Date.now();
            if (result.error) { const changed = first || it.error !== result.error; it.error = result.error; if (changed) tell([name]); return again ? read(name) : undefined; }
            const key = JSON.stringify(result.value) || '', changed = first || it.key !== key || !!it.error;
            it.value = result.value; it.key = key; it.error = '';
            if (changed) tell([name]);
            return again ? read(name) : undefined;
          });
        return it.busy;
      }
      const watched = () => [...new Set([...watches].flatMap((watch) => (watch.paused ? [] : watch.names)))];
      const self = {
        orgId, scope,
        get:(name) => entry(name).value,
        error:(name) => entry(name).error,
        loading:(name) => !entry(name).at,
        known:(name) => { const it = entries.get(name); return it?.at && !it.error ? { ...it, busy:null, again:false } : null; },
        /** `watch.names` may be changed with `watch.use(names)`: a list whose question changed. */
        watch(list, fn){
          const watch = { names:arr(list), fn, paused:false };
          const start = (every) => { for (const name of watch.names) if (!entry(name).at || (every && !steady.has(name) && Date.now() - entry(name).at > 4000)) read(name); };
          watches.add(watch); start(true);
          return {
            stop(){ watches.delete(watch); },
            use(next){ watch.names = arr(next); start(true); },
            pause(value){ const was = watch.paused; watch.paused = !!value; if (was && !value) self.reload(watch.names.filter((name) => !steady.has(name))); }
          };
        },
        reload(list, since = Infinity){
          const wanted = (list ? arr(list) : watched().filter((name) => !steady.has(name))).filter((name) => !(entry(name).busy && entry(name).began >= since));
          // What nobody shows now would be old when it is shown next.
          if (!list) for (const [name, it] of entries) if (!steady.has(name) && !wanted.includes(name) && !it.busy) it.at = Math.min(it.at, 1);
          return Promise.all(wanted.map(read));
        },
        /** One read, for code that does not draw it. */
        async once(name){ if (!entry(name).at) await (entry(name).busy || read(name)); if (entry(name).error) throw new Error(entry(name).error); return entry(name).value; },
        /** Changes a kept answer in place, before the server says the same: a settled item leaves at once. */
        put(name, change){ const it = entry(name); if (!it.at || it.value === undefined) return; it.value = change(it.value); it.key = JSON.stringify(it.value) || ''; tell([name]); },
        soon(){ if (held) return; const since = Date.now(); clearTimeout(timer); timer = setTimeout(() => self.reload(null, since), 60); },
        /** While a write of several steps runs nothing half done is read or shown. */
        hold(on){ held = Math.max(0, held + (on ? 1 : -1)); if (held) clearTimeout(timer); if (!on) wroteAt = Date.now(); }
      };
      if (app.updated) root.addEventListener(app.updated, self.soon);
      follow(orgId);
      stores.set(id, self);
      return self;
    }

    /*
     * Runs a write. `root` shows it is busy (and takes no second press), an error is said in a toast, and whatever the
     * screens show is read again. Resolves with the write's answer, or null when it failed.
     */
    const busy = new WeakSet();
    /* The button that was pressed turns while its write is on the way (or a form's own button, sent from the keyboard). */
    let pressed = null;
    document.addEventListener('click', (event) => { pressed = event.target?.closest?.('.fms-btn,.fms-icon-btn') || null; }, true);
    async function perform(work, { root:area = null, button:own = null, done = '', note = '', data = null, failed = '' } = {}){
      if (area && busy.has(area)) return null;
      const button = area ? own || (pressed && area.contains(pressed) ? pressed : area.querySelector('[data-submit]')) : null;
      if (area) { busy.add(area); area.classList.add('fms-busy'); button?.classList.add('fms-working'); button?.setAttribute('aria-busy', 'true'); }
      data?.hold(true);
      try {
        const result = await work();
        if (done) toast(done, note);
        return result ?? true;
      } catch (error) {
        toast(failed || word('not_done', 'That did not work'), clean(error?.message), false);
        return null;
      } finally {
        data?.hold(false);
        if (area) { busy.delete(area); area.classList.remove('fms-busy'); button?.classList.remove('fms-working'); button?.removeAttribute('aria-busy'); }
        // Every scope's store hears of it: a payment taken on a project is in the company's list as well.
        for (const other of stores.values()) if (other !== data && other.orgId === data?.orgId) other.soon();
        Promise.resolve(data?.reload()).catch(() => {});
      }
    }

    /*
     * Columns and lists are data (config library kind collection_view). `views` is the resource of that name: a map of
     * id to entry. An entry picks and orders the columns a screen declared; without one every declared column shows.
     */
    function columnsFor(declared, view){
      const known = new Map(declared.map((column) => [column.id, column])), wanted = arr(obj(view).columns);
      if (!wanted.length) return declared;
      return wanted.map((entry) => { const column = known.get(entry.id); return column ? { ...column, ...(entry.priority !== undefined ? { priority:entry.priority } : {}) } : null; }).filter(Boolean);
    }

    // ---- Screens ----
    const views = new Map(), waiting = new Map();
    function defineView(id, view){ views.set(id, view); waiting.get(id)?.forEach((resolve) => resolve(view)); waiting.delete(id); }
    const fileUrl = (file) => `${clean(app.src).replace(/[^/]+(\?.*)?$/, file)}?v=${app.rev}`;
    function ensureStyles(){ addStyles('fms-styles', siblingUrl('app-screens/app-screens.css')); if (app.css) addStyles(`fms-${NS}-styles`, fileUrl(app.css)); }
    async function view(id){
      ensureStyles();
      if (views.has(id) && root.FirstMateDataGrid && root.FirstMateSidePanel && kit()) return views.get(id);
      await Promise.all([ensureShared(), views.has(id) ? null : loadFile(fileUrl(obj(app.files)[id] || `${id}.js`))]);
      return views.get(id) || new Promise((resolve) => waiting.set(id, [...(waiting.get(id) || []), resolve]));
    }
    const load = (file) => loadFile(fileUrl(file));

    /** Mounts a screen in `host`. Returns its handle at once; the screen draws when its file is there. */
    function mountView(id, host, context = {}, options = {}){
      ensureStyles();
      const orgId = orgOf(context), params = { ...obj(context.params), ...obj(options.params) };
      const el = document.createElement('div');
      el.className = `${names} fms-view-${id}${params.widget ? ' in-widget' : ''}`;
      host.appendChild(el);
      // Words cut short say the rest when pointed at.
      el.addEventListener('pointerover', ({ target }) => { if (target.scrollWidth > target.clientWidth && !target.closest('[data-fm-tooltip]') && getComputedStyle(target).textOverflow === 'ellipsis') target.dataset.fmTooltip = clean(target.textContent); });
      let inner = null, dead = false, active = true, pending = null, suggested = '', scope = { ...obj(options.scope) };
      const tellAssistant = () => {
        const next = params.widget ? '' : clean(obj(inner?.context?.()).suggest);
        if (next !== suggested) { suggested = next; root.dispatchEvent(new Event('fm:assistant-context:updated')); }
      };
      const ctx = {
        orgId, context, params, root:el,
        get scope(){ return scope; },
        get data(){ return store(orgId, scope); },
        can:(action) => allows(action, context),
        perform:(work, more = {}) => perform(work, { root:el, data:store(orgId, scope), ...more }),
        /** A panel in this screen's area, or in the app's when it is only a part of it (`options.area`). */
        panel:(panelOptions) => root.FirstMateSidePanel.open(ctx.area(), panelOptions),
        /** Another screen inside this one (its data, routes and panels are this one's). */
        child:(childId, childHost, childParams = {}) => mountView(childId, childHost, context, { ...options, params:childParams, scope, area:ctx.area, onChange:tellAssistant }),
        /** Where panels open: this screen, or the app's whole area when it is a part of it. */
        area:() => options.area?.() || el,
        go:(next, how) => options.go?.(next, how),
        routed:!!options.go,
        /** What this screen shows, for another one about it (Export): its name, its question to the server and its words. */
        screen:{ id, question:() => inner?.question?.() || null, context:() => obj(inner?.context?.()) },
        setScope(next){
          if (scopeKey({ ...scope, ...next }) === scopeKey(scope)) return;
          root.FirstMateSidePanel?.of(el)?.close('host');
          scope = { ...scope, ...next }; inner?.destroy?.(); inner = null; el.replaceChildren(); start();
        },
        changed(){ options.onChange?.(); tellAssistant(); }
      };
      Object.defineProperties(ctx, Object.getOwnPropertyDescriptors(app.context?.(ctx, options) || {}));
      async function start(){
        // A file that takes its time leaves no blank screen.
        const slow = setTimeout(() => { if (!dead && !inner && !el.firstChild) el.innerHTML = `<div class="fms-opening">${ui.skeleton(6, { lead:false })}</div>`; }, 120);
        try {
          const loaded = await view(id).finally(() => clearTimeout(slow));
          if (dead || inner) return;
          el.querySelector(':scope>.fms-opening')?.remove();
          inner = loaded.mount(el, ctx) || {};
          if (!active) inner.setActive?.(false);
          if (pending) { const target = pending; pending = null; inner.show?.(target); }
          tellAssistant();
        } catch (error) {
          console.error(`[${NS}] a screen could not be opened`, error);
          if (dead) return;
          el.innerHTML = ui.state({ icon:'fa-triangle-exclamation', title:word('unavailable', 'This could not be loaded.'), retry:true });
          el.querySelector('[data-act="retry"]')?.addEventListener('click', () => { el.replaceChildren(); start(); });
        }
      }
      start();
      return {
        id, root:el, ctx,
        show(target){ if (inner) inner.show?.(target); else pending = target; },
        setActive(value){ active = !!value; inner?.setActive?.(active); },
        setVisible(value){ this.setActive(value); },
        refresh:() => (inner?.refresh ? inner.refresh() : store(orgId, scope).reload()),
        serialize:() => obj(inner?.serialize?.()),
        context:() => obj(inner?.context?.()),
        destroy(){ dead = true; try { root.FirstMateSidePanel?.of(el)?.close('host'); } catch (_) {} inner?.destroy?.(); el.remove(); }
      };
    }

    return { app, t, allows, store, perform, columnsFor, defineView, view, load, mountView, ensureStyles, REV:app.rev };
  }

  root.FirstMateScreens = {
    create, ensureShared, loadFile, travel, ui, clean, obj, arr, num, esc, fill, tip, toast, kit, perm, feature, orgOf,
    locale, dayKey, addDays, dateLabel, dateNear, monthLabel, timeLabel, dateTimeLabel, money, moneyShort, moneyTiny, minus, percent, centsOf
  };
})(window);
