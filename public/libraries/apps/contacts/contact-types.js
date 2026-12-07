/* public/libraries/apps/contacts/contact-types.js
 * GP-233: what kind of contact someone is, and the one filter that shows contacts (or what was said with them) by kind.
 *
 * A contact's types are derived, never stored (docs/architecture/contacts.md, "Contact types"):
 *  - lead: on a project with an open opportunity (a new lead counts);
 *  - customer: on a project that was won or is work under way, or tagged `customer`;
 *  - supplier: one of the organization's suppliers (Materials), matched by email or phone, or tagged `vendor`;
 *  - each of the organization's own contact tags (Contacts settings), as `tag:<id>`;
 *  - other: none of these.
 * Suppliers are read from the supplier list as they are (a projection): nothing is copied into the contact store.
 *
 * The filter is a button that opens a list of checkboxes, one per type, with how many contacts (or emails, texts or
 * calls) are of that type. Types with none are behind "More types". Everything is on until someone turns a type off;
 * what is off is kept per list in this browser.
 */
(function(){
  if (window.FirstMateContactTypes) return;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const clean = (value) => String(value ?? '').trim();
  const t = (key, fallback, vars = {}) => globalThis.PlatformLanguage?.text?.('contacts', key, fallback, vars) ?? fallback.replace(/\{(\w+)\}/g, (match, name) => name in vars ? String(vars[name]) : match);
  const term = (key, fallback) => window.PlatformTerminology?.get?.(key, fallback) || fallback;

  // The built-in types, in the order the filter lists them. The organization's tags go between supplier and other.
  const BUILT_IN = [
    { id:'lead', icon:'fa-bullseye', label:() => t('contacts_type_lead', 'Leads') },
    { id:'customer', icon:'fa-house-user', label:() => t('contacts_type_customer', 'Customers') },
    { id:'supplier', icon:'fa-store', label:() => t('contacts_type_supplier', 'Suppliers') }
  ];
  const OTHER = { id:'other', icon:'fa-user', label:() => t('contacts_type_other', 'Other') };
  // Tags that are the built-in types already, and the classification tag (person or company), which is not a type.
  const TAG_TYPES = { customer:'customer', customers:'customer', vendor:'supplier', vendors:'supplier', supplier:'supplier', suppliers:'supplier' };

  const emailKey = (value) => { const text = clean(value).toLowerCase(); return text.includes('@') ? text : ''; };
  function phoneKey(value){
    const digits = clean(value).replace(/\D/g, '');
    if (digits.length < 7) return '';
    return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  }
  const addressKey = (value) => emailKey(value) || phoneKey(value);

  /** Every type the organization has, from its contact tags (Contacts settings): built-ins, its own tags, then Other. */
  function catalog(tags = []){
    const own = (Array.isArray(tags) ? tags : [])
      .filter((tag) => tag && tag.enabled !== false && clean(tag.id) && clean(tag.id) !== 'org' && !TAG_TYPES[clean(tag.id)])
      .map((tag) => ({ id:`tag:${clean(tag.id)}`, icon:'fa-tag', label:clean(tag.label) || clean(tag.id), tag:clean(tag.id) }));
    return [...BUILT_IN.map((type) => ({ ...type, label:type.label() })), ...own, { ...OTHER, label:OTHER.label() }];
  }

  // What a project says about the people on it (docs/architecture/opportunities.md): an open opportunity (or a new
  // lead) makes them leads; a won one, or work that is not a sale at all and was not lost, makes them customers.
  function projectFacts(project = {}){
    const lifecycle = project?.lifecycle && typeof project.lifecycle === 'object' ? project.lifecycle : (project?.work_projection?.lifecycle || {});
    const opportunities = lifecycle.opportunities && typeof lifecycle.opportunities === 'object' ? lifecycle.opportunities : {};
    const status = clean(lifecycle.status).toLowerCase();
    const won = Number(opportunities.won || 0) > 0 || !!clean(lifecycle.sold_at);
    const open = Number(opportunities.open || 0) > 0 || lifecycle.new_lead === true;
    const closed = ['lost', 'canceled', 'cancelled'].includes(status) || Number(opportunities.lost || 0) > 0 && !open && !won;
    return { lead:open && !won, customer:won || (!open && !closed) };
  }

  /** The types of one stored contact: from its tags, the projects it is on (their facts) and whether it is a supplier. */
  function ofContact(contact = {}, options = {}){
    const types = new Set();
    for (const facts of options.projects || []) {
      if (facts?.lead || facts?.openLead || facts?.newLead) types.add('lead');
      if (facts?.customer || facts?.won) types.add('customer');
    }
    for (const raw of Array.isArray(contact.tags) ? contact.tags : []) {
      const tag = clean(raw);
      if (!tag || tag === 'org') continue;
      types.add(TAG_TYPES[tag] || `tag:${tag}`);
    }
    if (options.supplier || options.suppliers?.matches?.(contact)) types.add('supplier');
    if (!types.size) types.add('other');
    return [...types];
  }

  /** Suppliers by email and phone (each location's too), so an address or a contact can be told to be one. */
  function supplierIndex(suppliers = []){
    const byKey = new Map();
    for (const supplier of Array.isArray(suppliers) ? suppliers : []) {
      if (!supplier || supplier.archived) continue;
      const places = [supplier, ...(Array.isArray(supplier.locations) ? supplier.locations : [])];
      for (const place of places) for (const value of [place.order_email, place.email, place.phone]) {
        const key = addressKey(value);
        if (key && !byKey.has(key)) byKey.set(key, supplier);
      }
    }
    const of = (address) => byKey.get(addressKey(address)) || null;
    return {
      size:byKey.size,
      of,
      matches(contact = {}){
        const values = [contact.email, contact.phone, ...(contact.emails || []).map((point) => point?.value ?? point), ...(contact.phones || []).map((point) => point?.value ?? point)];
        return values.some((value) => !!of(value));
      }
    };
  }

  /** The organization's suppliers and contact tags, read once per page and organization. Either may be missing. */
  const loads = new Map();
  function load(orgId, options = {}){
    const org = clean(orgId);
    if (!org) return Promise.resolve({ tags:[], suppliers:[] });
    if (options.fresh) loads.delete(org);
    if (!loads.has(org)) {
      const api = window.PlatformAPI;
      const tags = Promise.resolve(api?.contacts?.settings?.(org)).then((result) => result?.settings?.tags || []).catch(() => []);
      const suppliers = Promise.resolve(window.MaterialsAPI?.suppliers?.list ? window.MaterialsAPI.suppliers.list(org) : api?.request?.(`/organizations/${encodeURIComponent(org)}/suppliers`))
        .then((result) => Array.isArray(result?.suppliers) ? result.suppliers : []).catch(() => []);
      loads.set(org, Promise.all([tags, suppliers]).then(([tagRows, supplierRows]) => ({ tags:tagRows, suppliers:supplierRows })));
    }
    return loads.get(org);
  }

  // What is turned off, per list (for example `comms-email`), in this browser. Nothing stored means everything shows.
  const storageKey = (list) => `fm_contact_types_hidden_v1:${list}`;
  function readHidden(list){
    try { const value = JSON.parse(localStorage.getItem(storageKey(list)) || '[]'); return new Set(Array.isArray(value) ? value.map(clean).filter(Boolean) : []); } catch (error) { return new Set(); }
  }
  function saveHidden(list, hidden){
    try { if (hidden.size) localStorage.setItem(storageKey(list), JSON.stringify([...hidden])); else localStorage.removeItem(storageKey(list)); } catch (error) {}
  }
  /** Whether something of these types shows: any one of its types is on. */
  const shown = (types, hidden) => !hidden?.size || (types || []).some((type) => !hidden.has(type));

  function counts(items, typesOf){
    const totals = new Map();
    for (const item of items || []) for (const type of new Set(typesOf(item) || [])) totals.set(type, (totals.get(type) || 0) + 1);
    return totals;
  }

  /** The button that opens the filter. `hidden` is what is off; the button says so when anything is. */
  function buttonHtml(options = {}){
    styles(document);
    const types = options.types || [];
    const hidden = options.hidden || new Set();
    const some = (type) => (options.counts?.get(type.id) || 0) > 0;
    // The button names what shows among the types there are: All, the one type, None, or how many.
    const off = types.filter((type) => hidden.has(type.id) && some(type)).length;
    const on = types.filter((type) => !hidden.has(type.id) && some(type));
    const label = !off ? t('contacts_type_filter_all', 'All') : on.length === 1 ? on[0].label : !on.length ? t('contacts_type_filter_nothing', 'None') : t('contacts_type_filter_some', '{count} types', { count:on.length });
    const title = options.title || t('contacts_type_filter_title', 'Show contacts');
    return `<button type="button" class="fm-ctf-button${off ? ' on' : ''}${options.className ? ` ${esc(options.className)}` : ''}" data-contact-type-filter="${esc(options.list || '')}" aria-haspopup="true" aria-expanded="false" aria-label="${esc(title)}: ${esc(label)}" title="${esc(title)}"><i class="fa-solid fa-filter" aria-hidden="true"></i><span>${esc(label)}</span><i class="fa-solid fa-chevron-down fm-ctf-chevron" aria-hidden="true"></i></button>`;
  }

  function styles(doc){
    if (doc.getElementById('fm-ctf-css')) return;
    const style = doc.createElement('style');
    style.id = 'fm-ctf-css';
    style.textContent = `
      .fm-ctf-button{display:inline-flex;align-items:center;gap:7px;min-height:30px;max-width:100%;padding:0 10px;border:1px solid #d0d5dd;border-radius:9px;background:#fff;color:#344054;font:inherit;font-size:12px;font-weight:700;white-space:nowrap;cursor:pointer}
      .fm-ctf-button>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
      .fm-ctf-button i{font-size:11px;color:#667085}.fm-ctf-button .fm-ctf-chevron{font-size:9px;margin-left:1px}
      .fm-ctf-button:hover{background:#f9fafb}.fm-ctf-button:focus-visible{outline:none;border-color:var(--primary,#d93025);box-shadow:0 0 0 3px rgba(var(--primary-rgb,217,48,37),.14)}
      .fm-ctf-button.on,.fm-ctf-button.on i{border-color:var(--primary-readable,var(--primary,#d93025));color:var(--primary-readable,var(--primary,#d93025))}
      .fm-ctf-menu{position:fixed;z-index:2147483646;box-sizing:border-box;width:280px;max-width:calc(100vw - 16px);max-height:min(460px,calc(100vh - 16px));overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid #e4e7ec;border-radius:14px;background:#fff;box-shadow:0 18px 44px rgba(16,24,40,.2),0 2px 6px rgba(16,24,40,.06);color:#101828;font-family:inherit;font-size:13px;animation:fm-ctf-in .14s ease-out}
      @keyframes fm-ctf-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
      .fm-ctf-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 8px 8px}
      .fm-ctf-head strong{font-size:12px;font-weight:800;color:#344054}
      .fm-ctf-head button{border:0;background:transparent;padding:4px;color:var(--primary-readable,var(--primary,#d93025));font:inherit;font-size:11px;font-weight:800;cursor:pointer}
      .fm-ctf-opt{display:grid;grid-template-columns:18px 18px minmax(0,1fr) auto;align-items:center;gap:8px;width:100%;min-height:36px;box-sizing:border-box;padding:6px 8px;border:0;border-radius:9px;background:transparent;color:#344054;font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer}
      .fm-ctf-opt:hover,.fm-ctf-opt:focus-visible{background:#f2f4f7;outline:none}
      .fm-ctf-opt>i{color:#667085;font-size:12px;text-align:center}
      .fm-ctf-opt>span:nth-of-type(2){min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fm-ctf-opt em{font-style:normal;font-size:11px;font-weight:800;color:#667085;font-variant-numeric:tabular-nums}
      .fm-ctf-check{width:16px;height:16px;box-sizing:border-box;border:1px solid #d0d5dd;border-radius:5px;background:#fff;display:flex;align-items:center;justify-content:center}
      .fm-ctf-check i{font-size:9px;color:#fff;opacity:0}
      .fm-ctf-opt[aria-checked="true"] .fm-ctf-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
      .fm-ctf-opt[aria-checked="true"] .fm-ctf-check i{opacity:1}
      .fm-ctf-opt.zero{color:#98a2b3}
      .fm-ctf-more{display:flex;align-items:center;gap:7px;width:100%;margin-top:2px;padding:8px;border:0;border-top:1px solid #f2f4f7;background:transparent;color:#667085;font:inherit;font-size:12px;font-weight:700;text-align:left;cursor:pointer}
      .fm-ctf-more:hover{color:#344054}.fm-ctf-more i{font-size:10px}
      .fm-ctf-empty{padding:10px 8px;color:#98a2b3;font-size:12px}
      @media (max-width:760px){
        .fm-ctf-menu{left:0!important;right:0;bottom:0;top:auto!important;width:auto;max-width:none;max-height:78vh;border:0;border-radius:20px 20px 0 0;padding:6px 10px calc(14px + env(safe-area-inset-bottom,0px));box-shadow:0 0 0 100vmax rgba(15,23,42,.34),0 -14px 40px rgba(16,24,40,.22);animation:fm-ctf-up .24s cubic-bezier(.2,.8,.2,1)}
        .fm-ctf-menu::before{content:'';display:block;width:38px;height:4px;margin:4px auto 6px;border-radius:2px;background:#d0d5dd}
        .fm-ctf-opt{min-height:48px;font-size:15px}.fm-ctf-head strong{font-size:14px}
      }
      @keyframes fm-ctf-up{from{transform:translateY(100%)}to{transform:none}}
      @media (prefers-reduced-motion:reduce){.fm-ctf-menu{animation:none}}
    `;
    doc.head.append(style);
  }

  let current = null;
  function close(refocus){
    if (!current) return;
    const { menu, button, cleanup } = current;
    current = null;
    cleanup();
    menu.remove();
    button?.setAttribute?.('aria-expanded', 'false');
    if (refocus && button?.isConnected) button.focus({ preventScroll:true });
  }

  /**
   * Opens the filter under `button`. `options`: types (from catalog), counts (Map of type id to how many), hidden (Set
   * of type ids that are off; changed in place), title, onChange(hidden) after every change. Clicking the same button
   * again closes it.
   */
  function open(button, options = {}){
    if (current?.button === button) { close(true); return; }
    close();
    const doc = button.ownerDocument, win = doc.defaultView || window;
    styles(doc);
    const hidden = options.hidden || new Set();
    let showZero = false;
    const menu = doc.createElement('div');
    menu.className = 'fm-ctf-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('data-fmr-ignore', '');
    menu.setAttribute('data-contact-type-menu', '');
    const draw = () => {
      const types = options.types || [], totals = options.counts || new Map();
      const withSome = types.filter((type) => (totals.get(type.id) || 0) > 0);
      const zero = types.filter((type) => !(totals.get(type.id) || 0));
      const all = types.every((type) => !hidden.has(type.id));
      const row = (type) => {
        const count = totals.get(type.id) || 0, on = !hidden.has(type.id);
        return `<button type="button" class="fm-ctf-opt${count ? '' : ' zero'}" role="menuitemcheckbox" aria-checked="${on}" data-contact-type="${esc(type.id)}"><span class="fm-ctf-check"><i class="fa-solid fa-check" aria-hidden="true"></i></span><i class="fa-solid ${esc(type.icon || 'fa-tag')}" aria-hidden="true"></i><span>${esc(type.label)}</span><em>${count}</em></button>`;
      };
      menu.setAttribute('aria-label', options.title || t('contacts_type_filter_title', 'Show contacts'));
      menu.innerHTML = `<div class="fm-ctf-head"><strong>${esc(options.title || t('contacts_type_filter_title', 'Show contacts'))}</strong><button type="button" data-contact-type-all="${all ? 'none' : 'all'}">${esc(all ? t('contacts_type_filter_none', 'Hide all') : t('contacts_type_filter_show_all', 'Show all'))}</button></div>`
        + (withSome.length ? withSome.map(row).join('') : `<div class="fm-ctf-empty">${esc(options.empty || t('contacts_type_filter_empty', 'Nothing here yet.'))}</div>`)
        + (zero.length ? (showZero ? zero.map(row).join('') : '') + `<button type="button" class="fm-ctf-more" data-contact-type-more aria-expanded="${showZero}"><i class="fa-solid fa-chevron-${showZero ? 'up' : 'down'}" aria-hidden="true"></i>${esc(showZero ? t('contacts_type_filter_fewer', 'Fewer types') : t('contacts_type_filter_more', 'More types ({count})', { count:zero.length }))}</button>` : '');
    };
    draw();
    doc.body.append(menu);
    // The list may draw its button again while the menu is open (refresh moves `current.button` to the new one).
    const anchor = () => current?.menu === menu ? current.button : button;
    const place = () => {
      if (win.matchMedia?.('(max-width:760px)').matches || !anchor().isConnected) return;
      const box = anchor().getBoundingClientRect(), width = menu.offsetWidth, height = menu.offsetHeight;
      const below = win.innerHeight - box.bottom - 8, up = height > below && box.top > below;
      menu.style.left = Math.max(8, Math.min(box.left, win.innerWidth - width - 8)) + 'px';
      menu.style.top = (up ? Math.max(8, box.top - 6 - height) : box.bottom + 6) + 'px';
    };
    place();
    const changed = () => { draw(); place(); options.onChange?.(hidden); };
    menu.addEventListener('click', (event) => {
      const option = event.target.closest('[data-contact-type]');
      if (option) {
        const id = option.dataset.contactType;
        if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
        changed();
        menu.querySelector(`[data-contact-type="${CSS.escape(id)}"]`)?.focus({ preventScroll:true });
        return;
      }
      const toggle = event.target.closest('[data-contact-type-all]');
      if (toggle) {
        if (toggle.dataset.contactTypeAll === 'none') (options.types || []).forEach((type) => hidden.add(type.id)); else hidden.clear();
        changed();
        menu.querySelector('[data-contact-type-all]')?.focus({ preventScroll:true });
        return;
      }
      if (event.target.closest('[data-contact-type-more]')) {
        showZero = !showZero;
        draw(); place();
        menu.querySelector('[data-contact-type-more]')?.focus({ preventScroll:true });
      }
    });
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      const items = [...menu.querySelectorAll('button')];
      if (!items.length) return;
      event.preventDefault();
      const at = items.indexOf(doc.activeElement);
      items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1) + items.length) % items.length].focus();
    };
    const onDown = (event) => {
      // A tour's card over the open menu (GP-256) is not outside it: the tour puts the menu away when it moves on.
      if (menu.contains(event.target) || anchor().contains(event.target) || event.target?.closest?.('[data-gx-overlay]')) return;
      // On a phone the sheet dims the page: a tap there only puts the sheet away, it does not reach what is under it.
      if (win.matchMedia?.('(max-width:760px)').matches) doc.addEventListener('click', (click) => { click.preventDefault(); click.stopPropagation(); }, { capture:true, once:true });
      close();
    };
    const onScroll = (event) => { if (!menu.contains(event.target) && !win.matchMedia?.('(max-width:760px)').matches) close(); };
    win.addEventListener('keydown', onKey, true);
    doc.addEventListener('pointerdown', onDown, true);
    doc.addEventListener('scroll', onScroll, true);
    win.addEventListener('resize', place);
    button.setAttribute('aria-expanded', 'true');
    current = { menu, button, update(next = {}){ Object.assign(options, next); draw(); place(); }, cleanup(){ win.removeEventListener('keydown', onKey, true); doc.removeEventListener('pointerdown', onDown, true); doc.removeEventListener('scroll', onScroll, true); win.removeEventListener('resize', place); } };
    menu.querySelector('.fm-ctf-opt')?.focus({ preventScroll:true });
  }

  /** The list behind an open filter redrew its button: keep the menu on the new button with the new counts. */
  function refresh(root, options = {}){
    if (!current) return;
    const button = root?.querySelector?.(`[data-contact-type-filter="${CSS.escape(current.button.dataset.contactTypeFilter || '')}"]`);
    if (!button) { if (!current.button.isConnected) close(); return; }
    if (button !== current.button) { current.button = button; button.setAttribute('aria-expanded', 'true'); }
    current.update(options);
  }

  window.FirstMateContactTypes = { catalog, projectFacts, ofContact, supplierIndex, addressKey, load, readHidden, saveHidden, shown, counts, buttonHtml, open, close, refresh, styles };
})();
