/* Slots: every row of buttons is data (docs/architecture/slots.md). One library draws every declared slot from its
   defaults (config library `slot_defaults`), the library overlay (`slot_overlay`) and the organization's overlay,
   resolved by the same `resolveSlot` the server runs (slot-resolve.js, generated). Apps register handlers, controls
   and sources by id and mount slots; they never hand-build a row of buttons or add click delegation for one.
   Who sees an item is App experience (roles, groups, departments, device) through `when`, never a permission. */
(function(root){
  'use strict';
  // Loaded again (a page that replaced its document): put the library's stylesheets back, keep everything else.
  if (root.AppSlots) { root.AppSlots.restyle?.(); return; }
  const doc = root.document;
  const SCRIPT_SRC = String(doc?.currentScript?.src || '');
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const devWarn = (...args) => { if (/(^|\.)dev\.|localhost|127\.0\.0\.1|\.test$/.test(root.location?.hostname || '')) root.console?.warn?.('[AppSlots]', ...args); };

  const data = { declarations: new Map(), defaults: {}, library: {}, overlays: {}, version: '', org: '', loaded: false, test: null };
  const handlers = new Map(), controls = new Map(), sources = new Map();
  const instances = new Set();
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  // ---- language -------------------------------------------------------------------------------------------------
  /** A LanguageRef (`{ key: "<catalog>.<key>", fallback }`) through the platform language, or an organization's text. */
  function text(value){
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (!isObject(value)) return String(value);
    const key = String(value.key || ''), at = key.indexOf('.');
    const fallback = String(value.fallback ?? '');
    const translated = at > 0 ? root.PlatformLanguage?.text?.(key.slice(0, at), key.slice(at + 1), fallback) : null;
    return String(translated ?? fallback).trim();
  }

  // ---- context --------------------------------------------------------------------------------------------------
  const list = (value) => Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  /** The app-experience device type of this browser (the session's device types; desktop when none match). */
  function deviceType(){
    const types = root.Portal?.appExperience?.device_types || {};
    const all = Array.isArray(types.types) && types.types.length ? types.types : [{ id:'desktop', match:{} }, { id:'mobile', match:{ max_width:820 } }];
    const width = Number(root.innerWidth || doc?.documentElement?.clientWidth || 0);
    const coarse = !!root.matchMedia?.('(pointer: coarse)')?.matches;
    const matches = (match = {}) => !(match.max_width != null && !(width <= Number(match.max_width)))
      && !(match.min_width != null && !(width >= Number(match.min_width)))
      && !(match.pointer === 'coarse' && !coarse) && !(match.pointer === 'fine' && coarse);
    for (const id of list(types.classify || ['mobile', 'desktop'])) {
      const type = all.find((entry) => entry.id === id);
      if (type && Object.keys(type.match || {}).length && matches(type.match)) return type.id;
    }
    return all.find((entry) => !Object.keys(entry.match || {}).length)?.id || 'desktop';
  }
  /** The context every slot's `when` may read (slots.md, "Visibility"): the person, the device, the organization's
      switches and the app's options. No permission is ever put here. */
  function commonContext(declaration){
    const user = root.Portal?.currentUser || {};
    const profile = user.accessProfile || user.access_profile || {};
    const entitlements = Array.isArray(user.appEntitlements) ? user.appEntitlements : [];
    const app = entitlements.find((entry) => entry?.id === declaration?.app);
    const capabilities = root.Portal?.capabilities?.values || root.Portal?.capabilityValues || {};
    return {
      person: {
        id: String(user.id || root.__APP?.userId || ''),
        role_ids: list(user.role_ids || user.roleIds || profile.access_role_ids || profile.role_ids),
        group_ids: list(user.group_ids || profile.group_ids),
        department_ids: list(user.department_ids || profile.department_ids),
        branch_ids: list(user.branch_ids || profile.branch_ids)
      },
      device: deviceType(),
      organization: { capabilities: isObject(capabilities) ? capabilities : {} },
      app: { options: isObject(app?.option_values) ? app.option_values : {} }
    };
  }
  function merge(target, patch){
    for (const [key, value] of Object.entries(patch || {})) {
      target[key] = isObject(value) && isObject(target[key]) ? merge({ ...target[key] }, value) : value;
    }
    return target;
  }

  // ---- data -----------------------------------------------------------------------------------------------------
  const orgId = () => String(root.__APP?.userOrgId || root.__APP?.orgId || '');
  /** Takes the organization's slots answer (GET /v1/platform/organizations/:orgId/slots), or a fixture in tests. */
  function receive(answer = {}){
    data.declarations = new Map((Array.isArray(answer.declarations) ? answer.declarations : []).map((slot) => [slot.id, slot]));
    data.defaults = isObject(answer.defaults) ? answer.defaults : {};
    data.library = isObject(answer.library) ? answer.library : {};
    data.overlays = isObject(answer.overlays) ? answer.overlays : {};
    data.version = String(answer.version || '');
    // The signed-in person's own test draft (edit-mode.md, "Test mode"): the server sends it to its owner only.
    data.test = isObject(answer.test) ? answer.test : null;
    data.loaded = true;
    applyLooks();
    resolveReady();
    instances.forEach((instance) => instance.render());
    root.dispatchEvent?.(new CustomEvent('fm:slots:updated', { detail: { version: data.version } }));
  }
  let loading = null, subscribed = '';
  function load(){
    const org = orgId();
    if (!org || !root.PlatformAPI?.request) return Promise.resolve(false);
    if (loading && data.org === org) return loading;
    data.org = org;
    loading = root.PlatformAPI.request(`/organizations/${encodeURIComponent(org)}/slots`).then((answer) => {
      if (orgId() !== org) return false;
      receive(answer);
      if (subscribed !== org && root.PlatformRealtime?.subscribe) {
        subscribed = org;
        // An overlay saved anywhere redraws open slots in place: never a reload, no stream of our own.
        root.PlatformRealtime.subscribe(org, 'platform.slots.', () => { loading = null; void load(); }, { onResync: () => { loading = null; void load(); } });
      }
      return true;
    }).catch((error) => { devWarn('could not load slots', error?.message || error); loading = null; return false; });
    return loading;
  }
  /** Fetches the slots answer again, as for a change no realtime event announces (the person's own test-mode draft,
      which the agent navigator is about to point at: docs/architecture/agent-navigation.md). */
  function reload(){ loading = null; return load(); }
  // ---- looks: each declared slot's style (and variant) as custom properties, read by the zero-specificity rules ------
  /* styles.ts holds the measured parameters; a legacy class still wins over every one of these (slots.md, "Keeping
     today's exact look"). */
  let lookStyle = null;
  const px = (value) => `${Number(value)}px`;
  function lookVars(look){
    const vars = { h: px(look.height), r: px(look.radius), fs: px(look.font_size), fw: String(look.font_weight), px: px(look.padding_x),
      bw: px(look.border_width), gap: px(look.gap), icon: px(look.icon_size) };
    const out = Object.entries(vars).map(([key, value]) => `--fm-slot-${key}:${value}`);
    for (const [emphasis, fill] of Object.entries(look.fills || {})) {
      out.push(`--fm-slot-${emphasis}-bg:${fill.bg}`, `--fm-slot-${emphasis}-fg:${fill.fg}`, `--fm-slot-${emphasis}-bd:${fill.border}`);
    }
    return out.join(';');
  }
  function applyLooks(){
    if (!doc?.head) return;
    if (!lookStyle) { lookStyle = doc.createElement('style'); lookStyle.dataset.appSlotLooks = ''; doc.head.appendChild(lookStyle); }
    lookStyle.textContent = [...data.declarations.values()].filter((slot) => slot.look && /^[a-z0-9_.]+$/.test(slot.id))
      .map((slot) => `:where(app-slot[data-slot="${slot.id}"]){${lookVars(slot.look)}}`).join(' ');
  }

  /** Whether an item is in the signed-in person's test draft (and edit mode is not drawing its own draft). */
  function isTest(slotId, itemId){
    const ids = data.test?.items?.[slotId];
    return Array.isArray(ids) && ids.includes(itemId);
  }
  /** The person's test draft as the server sent it (tests and the navigator read it). */
  function testDraft(){ return data.test; }

  /** True when the slot is declared and its defaults are here: an app may mount it now. */
  function has(slotId){ return data.loaded && data.declarations.has(slotId) && Array.isArray(data.defaults[slotId]); }

  function resolveItems(declaration, context, options = {}){
    const resolver = root.FirstMateSlotResolve;
    if (!resolver || !declaration) return [];
    const sourceItems = (declaration.sources || []).map((id) => {
      const source = sources.get(id);
      if (!source) { devWarn(`source ${id} is not registered`); return []; }
      let found = [];
      try { found = source.items(context); } catch (error) { devWarn(`source ${id} failed`, error); return []; }
      // A source's items are data like any other: an id the overlay can name and a kind; anything else is dropped.
      return (Array.isArray(found) ? found : []).filter((item) => {
        const ok = isObject(item) && /^[a-z0-9_.:-]{1,80}$/.test(String(item.id || '')) && typeof item.kind === 'string';
        if (!ok) devWarn(`source ${id} gave an item without an id or kind`, item);
        return ok;
      });
    });
    return resolver.resolveSlot({
      slot: declaration,
      defaults: data.defaults[declaration.id] || [],
      sources: sourceItems,
      library: data.library[declaration.id] || null,
      // Edit mode's draft is the whole organization overlay with the editor's changes: it replaces the published one,
      // so a change the editor took back (a button shown again) is gone, not stacked under the published overlay.
      overlay: options.draft ? null : (data.overlays[declaration.id] || null),
      draft: options.draft || null,
      context,
      device: context.device,
      includeHidden: !!options.includeHidden,
      keepHiddenOptions: !!declaration.legacy?.keep_hidden_options
    }).items;
  }

  // ---- registration ---------------------------------------------------------------------------------------------
  /** run(ctx, item, event, option), state(ctx, item) → { disabled, pressed, busy, badge, value, order, label, tooltip, hidden },
      attributes(ctx, item, option?) → extra attributes (today's ids and test hooks), mounted(element, ctx, item). */
  /** GP-474: a segmented option for an app's view (its `subview`, "<app id>:<view id>") that a person pinned to the left
      column on its own is that view's own app (left-column-pins.js): it leaves the switch, and where the view was opened
      from its pin the switch is not drawn ('alone'). Null when nothing changes; never hides every option. */
  function pinnedOptions(item){
    const pins = root.FirstMateLeftColumnPins, options = item.options || [];
    if (!pins?.isPinned || !options.some((option) => option.subview)) return null;
    const lone = pins.standaloneKey?.();
    if (lone && options.some((option) => option.subview === lone)) return 'alone';
    const out = new Set(options.filter((option) => option.subview && !option.hidden && pins.isPinned(option.subview)).map((option) => option.id));
    if (!out.size || options.every((option) => option.hidden || out.has(option.id))) return null;
    return { ...item, options: options.map((option) => (out.has(option.id) ? { ...option, hidden: true } : option)) };
  }
  root.addEventListener?.('fm:app-subviews:updated', () => instances.forEach((instance) => instance.render()));
  function handler(id, definition){ handlers.set(String(id), definition || {}); instances.forEach((instance) => instance.render()); }
  function control(id, definition){ controls.set(String(id), definition || {}); instances.forEach((instance) => instance.render()); }
  /** A runtime item source: `fn(ctx)` → SlotItem[], or `{ items(ctx), subscribe?(notify) → unsubscribe }`. Its items
      join the slot after the defaults and obey the same overlay; `AppSlots.invalidate(id)` (or the source's own
      `notify`) redraws every slot that lists it, by item id. */
  function source(id, definition){
    const key = String(id);
    sources.get(key)?.unsubscribe?.();
    const entry = typeof definition === 'function' ? { items: definition } : { ...(definition || {}) };
    if (typeof entry.items !== 'function') throw new Error(`Source ${key} needs items(ctx).`);
    try { entry.unsubscribe = entry.subscribe?.(() => invalidate(key)) || null; } catch (error) { devWarn(`source ${key} could not subscribe`, error); }
    sources.set(key, entry);
    invalidate(key);
  }
  function invalidate(sourceId){
    instances.forEach((instance) => { if (!sourceId || (instance.declaration.sources || []).includes(sourceId)) instance.render(); });
  }

  // ---- drawing --------------------------------------------------------------------------------------------------
  /** What a group wrapper may be (slots.md, "Migrating a template-drawn row"); contracts.ts checks declarations too. */
  const GROUP_WRAPPER_TAGS = ['div', 'section', 'span'];
  const GROUP_WRAPPER_ATTRIBUTE = /^(aria-[a-z]+|data-[a-z0-9-]+)$/;
  function setAttributes(el, attributes){
    for (const [name, value] of Object.entries(attributes || {})) {
      if (value === false || value == null) el.removeAttribute(name);
      else el.setAttribute(name, value === true ? '' : String(value));
    }
  }
  function iconHtml(icon){ return icon ? `<i class="fas ${esc(icon)}" aria-hidden="true"></i>` : ''; }
  /** The item's badge from its handler state: a count, a pill of text, or a dot (`badge` on the item picks the look). */
  function badgeHtml(item, state){
    if (state.badge == null || state.badge === '' || state.badge === false) return '';
    const kind = item.badge || 'count';
    return kind === 'dot' ? '<span class="fm-slot-badge" data-badge="dot" aria-hidden="true"></span>' : `<span class="fm-slot-badge" data-badge="${esc(kind)}">${esc(state.badge)}</span>`;
  }
  function labelHtml(label, declaration){
    const legacy = declaration.legacy?.label_class;
    return `<span class="${esc(legacy || 'fm-slot-label')}">${esc(label)}</span>`;
  }

  /** A number for an element, the same for as long as it is the same element (a fit's record of what it saw). */
  const serials = new WeakMap();
  let serialSeq = 0;
  const serial = (node) => { let id = serials.get(node); if (!id) serials.set(node, id = ++serialSeq); return id; };
  /** A ResizeObserver entry's border-box width, as getBoundingClientRect() reads it. */
  const boxWidth = (entry) => entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width;

  class SlotInstance {
    constructor(element, declaration, options = {}){
      this.el = element;
      this.declaration = declaration;
      this.context = merge({}, options.context || {});
      this.nodes = new Map();
      this.items = [];
      this.editable = null;
      element.__appSlot = this;
      element.dataset.slot = declaration.id;
      element.setAttribute('role', 'group');
      element.setAttribute('aria-label', text(declaration.label));
      if (declaration.legacy?.container_class) element.classList.add(...declaration.legacy.container_class.split(/\s+/).filter(Boolean));
      element.classList.add('fm-slot', `fm-slot-${declaration.style}`);
      if (declaration.fills_row) element.classList.add('fm-slot-fills');
      this.observe();
      this.register();
      instances.add(this);
      this.render();
    }
    fullContext(){ return merge({ ...commonContext(this.declaration), slot: { id: this.declaration.id } }, this.context); }
    target(){ return `slot:${this.declaration.id}`; }
    // Hidden items are drawn (faded) while editing; edit mode's Preview draws the page as it will be.
    editing(){ return !!root.FirstMateEditables?.active && !root.FirstMateEditables?.previewing; }
    resolve(draft){
      const editables = root.FirstMateEditables;
      // Edit mode's live draft first; outside edit mode, the owner's saved test draft draws their Test buttons.
      const pending = draft !== undefined ? draft : (editables?.draftFor?.(this.target()) || data.test?.slots?.[this.declaration.id] || null);
      return resolveItems(this.declaration, this.fullContext(), { draft: pending, includeHidden: this.editing() });
    }
    update(patch = {}){ merge(this.context, patch); this.render(); return this; }
    render(draft){
      if (!this.el.isConnected && this.rendered) { this.destroy(); return; }
      const context = this.fullContext();
      const items = this.resolve(draft);
      this.items = items;
      const keep = new Set();
      if (this.declaration.legacy?.group_wrappers) this.placeWrapped(items, context, keep);
      else {
        let previous = null;
        for (const item of items) {
          const node = this.draw(item, context);
          if (!node) continue;
          keep.add(item.id);
          const expected = this.after(previous);
          if (expected !== node) this.el.insertBefore(node, expected);
          previous = node;
        }
      }
      for (const [id, node] of this.nodes) if (!keep.has(id)) { node.remove(); this.nodes.delete(id); }
      this.rendered = true;
      this.editable?.changed?.();
      this.scheduleFit();
    }
    /** The slot's child after `previous` (its first without one), stepping over the More menu, which the fit places:
        a redraw that kept every element moves nothing. */
    after(previous){
      let next = previous ? previous.nextSibling : this.el.firstChild;
      while (next?.classList?.contains('fm-slot-more')) next = next.nextSibling;
      return next;
    }
    // -- group wrappers (`legacy.group_wrappers`, migrations only): a group's items drawn inside one element, as an app's
    //    markup grouped them (the gallery dock's host actions, the document viewer rail's sections). Declaration data:
    //    the tag, class, role and aria / data attributes, never HTML. A wrapper is drawn only while it holds an item, at
    //    its group's place; items still belong to the one slot (edit mode moves them between groups as anywhere). --
    groupWrap(groupId){
      this.wraps ||= new Map();
      let wrap = this.wraps.get(groupId);
      if (wrap) return wrap;
      const spec = this.declaration.legacy.group_wrappers[groupId];
      wrap = doc.createElement(GROUP_WRAPPER_TAGS.includes(spec.tag) ? spec.tag : 'div');
      if (spec.class) wrap.className = spec.class;
      if (spec.role) wrap.setAttribute('role', spec.role);
      for (const [name, value] of Object.entries(spec.attributes || {})) if (GROUP_WRAPPER_ATTRIBUTE.test(name)) wrap.setAttribute(name, String(value));
      wrap.dataset.slotGroup = groupId;
      this.wraps.set(groupId, wrap);
      return wrap;
    }
    placeWrapped(items, context, keep){
      const specs = this.declaration.legacy.group_wrappers;
      const used = new Set();
      let previous = null, inner = null;
      const place = (parent, node, after) => { const expected = parent === this.el ? this.after(after) : after ? after.nextSibling : parent.firstChild; if (expected !== node) parent.insertBefore(node, expected); };
      for (const item of items) {
        const node = this.draw(item, context);
        if (!node) continue;
        keep.add(item.id);
        if (!specs[item.group]) { place(this.el, node, previous); previous = node; continue; }
        const wrap = this.groupWrap(item.group);
        if (!used.has(item.group)) { used.add(item.group); place(this.el, wrap, previous); previous = wrap; inner = null; }
        place(wrap, node, inner);
        inner = node;
      }
      for (const [groupId, wrap] of this.wraps || []) if (!used.has(groupId)) { wrap.remove(); this.wraps.delete(groupId); }
    }
    /** One item's element: kept while its resolved data and handler state are unchanged, so focus, hover and an open
        menu survive a context update. */
    draw(item, context){
      const handlerId = item.action?.type === 'handler' ? item.action.id : '';
      const stateId = item.handler_state || handlerId;
      const code = handlerId ? handlers.get(handlerId) : null;
      if (handlerId && !code) { devWarn(`handler ${handlerId} is not registered; ${this.declaration.id}/${item.id} is not drawn`); return null; }
      if (item.kind === 'control' && !controls.has(item.control)) { devWarn(`control ${item.control} is not registered`); return null; }
      const stateCode = stateId ? handlers.get(stateId) : null;
      // An item whose action is not a handler (a flow, say) still takes its page hooks (kept ids, content) from its handler state.
      const hooks = code || stateCode;
      let state = {};
      try { state = stateCode?.state ? (stateCode.state(context, item) || {}) : {}; } catch (error) { devWarn(`state of ${stateId} failed`, error); }
      // Hidden by the app's own state (its part is not drawn, the feature behind it is off): not drawn, in edit mode
      // too, since Show could not bring it back (GP-333). Only what the organization hid is drawn there, faded.
      const pinned = item.kind === 'segmented' ? pinnedOptions(item) : null;
      const empty = item.action?.type === 'menu' && !this.editing() && item.items?.length && !menuEntries(item.items, context).length;
      if (state.hidden === true || pinned === 'alone' || empty) { const old = this.nodes.get(item.id); old?.remove(); this.nodes.delete(item.id); return null; }
      if (pinned) item = pinned;
      // What a search holds is typed into it: it is put in place, never a reason to draw the box again.
      const searching = item.kind === 'search';
      const signature = JSON.stringify([item, searching ? { ...state, value: null } : state, this.editing(), isTest(this.declaration.id, item.id)]);
      const existing = this.nodes.get(item.id);
      if (searching && existing && state.value != null && existing.value !== String(state.value)) existing.value = String(state.value);
      if (item.kind === 'control') {
        const definition = controls.get(item.control);
        if (existing) { definition.update?.(existing, context, item); return existing; }
        const element = definition.render(context, item);
        if (!element) return null;
        element.dataset.slotItem = item.id; element.dataset.fmSlotItem = item.id;
        this.nodes.set(item.id, element);
        return element;
      }
      if (existing && existing.__slotSignature === signature) return existing;
      const node = this.build(item, context, state, hooks);
      node.__slotSignature = signature;
      if (existing) {
        // Keep focus on the same button when an item redraws.
        const focused = existing.contains(doc.activeElement) ? doc.activeElement : null;
        const focusKey = focused?.dataset?.slotOption || (focused?.dataset?.slotItem ? '' : null);
        existing.replaceWith(node);
        keepPopover(existing, node);
        if (focused && !node.contains(doc.activeElement)) (focusKey ? node.querySelector(`[data-slot-option="${CSS.escape(focusKey)}"]`) : (node.matches('[data-slot-item]') ? node : node.querySelector('[data-slot-item]')))?.focus({ preventScroll: true });
      }
      this.nodes.set(item.id, node);
      // A new element for the item (first draw or a redraw): the handler puts back what it owns there (a panel).
      try { hooks?.mounted?.(node, context, item); } catch (error) { devWarn(`mounted of ${handlerId} failed`, error); }
      return node;
    }
    build(item, context, state, code){
      const declaration = this.declaration, legacy = declaration.legacy || {};
      const label = state.label != null ? String(state.label) : text(item.label);
      const tooltip = state.tooltip != null ? String(state.tooltip) : text(item.tooltip);
      const itemClass = legacy.item_classes?.[item.id] || `fm-slot-item fm-slot-${item.kind}`;
      const attributes = (option) => { try { return code?.attributes?.(context, item, option) || {}; } catch (error) { devWarn('attributes failed', error); return {}; } };
      let element;
      if (item.kind === 'segmented') {
        element = doc.createElement('div');
        element.className = itemClass;
        element.setAttribute('role', 'group');
        element.setAttribute('aria-label', label);
        element.dataset.slotItem = item.id;
        let options = item.options || [];
        if (Array.isArray(state.order)) {
          // Options in the person's order of the app's views: dragged sideways to reorder (left-column-pins.js, GP-589).
          if (!this.editing() && item.options?.some((option) => option.subview)) element.setAttribute('data-app-subview-order', '');
          const rank = new Map(state.order.map((id, index) => [id, index]));
          options = options.map((option, index) => [option, index]).sort((a, b) => (rank.get(a[0].id) ?? 1e3 + a[1]) - (rank.get(b[0].id) ?? 1e3 + b[1])).map(([option]) => option);
        }
        const optionClass = legacy.option_classes?.[item.id] || 'fm-slot-option';
        for (const option of options) {
          const button = doc.createElement('button');
          button.type = 'button';
          const optionLabel = text(option.label);
          const selected = state.value === option.id;
          button.className = optionClass + (selected && legacy.selected_class ? ` ${legacy.selected_class}` : '');
          setAttributes(button, attributes(option));
          button.setAttribute('aria-label', optionLabel);
          button.setAttribute('aria-pressed', selected ? 'true' : 'false');
          if (option.subview) button.setAttribute('data-app-subview', option.subview);
          button.dataset.slotOption = option.id;
          if (option.hidden) button.hidden = true;
          button.innerHTML = `${iconHtml(option.icon)}${labelHtml(optionLabel, declaration)}`;
          element.appendChild(button);
        }
      } else if (item.kind === 'search') {
        element = doc.createElement('input');
        element.type = 'search';
        element.className = itemClass;
        element.setAttribute('aria-label', label);
        element.placeholder = tooltip || label;
        element.dataset.slotItem = item.id;
        if (state.value != null) element.value = String(state.value);
        setAttributes(element, attributes());
      } else if (item.kind === 'filter') {
        // Chips with counts: each option a toggle; the selected ids (a list or one id) and counts are the handler's state.
        element = doc.createElement('div');
        element.className = itemClass;
        element.setAttribute('role', 'group');
        element.setAttribute('aria-label', label);
        element.dataset.slotItem = item.id;
        const selected = new Set(Array.isArray(state.value) ? state.value.map(String) : state.value != null ? [String(state.value)] : []);
        for (const option of item.options || []) {
          const chip = doc.createElement('button');
          chip.type = 'button';
          chip.className = legacy.option_classes?.[item.id] || 'fm-slot-chip';
          setAttributes(chip, attributes(option));
          chip.dataset.slotOption = option.id;
          chip.setAttribute('aria-pressed', selected.has(option.id) ? 'true' : 'false');
          if (option.hidden) chip.hidden = true;
          const count = state.counts?.[option.id];
          chip.innerHTML = `${iconHtml(option.icon)}${labelHtml(text(option.label), declaration)}${count != null ? `<span class="fm-slot-count">${esc(count)}</span>` : ''}`;
          element.appendChild(chip);
        }
      } else if (item.kind === 'select') {
        element = doc.createElement('select');
        element.className = itemClass;
        element.setAttribute('aria-label', label);
        element.dataset.slotItem = item.id;
        for (const option of item.options || []) {
          if (option.hidden) continue;
          const entry = doc.createElement('option');
          entry.value = option.id;
          entry.textContent = text(option.label);
          element.appendChild(entry);
        }
        if (state.value != null) element.value = String(state.value);
        if (state.disabled) element.disabled = true;
        setAttributes(element, attributes());
      } else if (item.kind === 'date_range') {
        element = doc.createElement('span');
        element.className = itemClass;
        element.setAttribute('role', 'group');
        element.setAttribute('aria-label', label);
        element.dataset.slotItem = item.id;
        const value = isObject(state.value) ? state.value : {};
        element.innerHTML = ['from', 'to'].map((edge) => `<input type="date" class="fm-slot-date" data-slot-edge="${edge}" aria-label="${esc(text({ key: `platform.slot_date_${edge}`, fallback: edge === 'from' ? 'From' : 'To' }))}" value="${esc(value[edge] || '')}">`).join('<span class="fm-slot-date-sep" aria-hidden="true">–</span>');
        setAttributes(element, attributes());
      } else if (item.kind === 'status') {
        // Text or a badge the app keeps current; never clickable.
        element = doc.createElement('span');
        element.className = itemClass;
        element.setAttribute('role', 'status');
        element.dataset.slotItem = item.id;
        element.innerHTML = `${iconHtml(item.icon)}${labelHtml(state.value != null ? String(state.value) : label, declaration)}${badgeHtml(item, state)}`;
        setAttributes(element, attributes());
      } else {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = itemClass;
        setAttributes(button, attributes());
        button.dataset.slotItem = item.id;
        if (!button.hasAttribute('aria-label')) button.setAttribute('aria-label', label);
        if (item.emphasis && item.emphasis !== 'default') button.dataset.emphasis = item.emphasis;
        if (tooltip) button.setAttribute('data-fm-tooltip', tooltip);
        if (state.pressed != null) button.setAttribute('aria-pressed', state.pressed ? 'true' : 'false');
        if (state.disabled) button.setAttribute('aria-disabled', 'true');
        if (state.busy) button.setAttribute('aria-busy', 'true');
        if (state.done) button.dataset.state = 'done';
        if (item.kind === 'toggle' && !button.hasAttribute('aria-pressed')) button.setAttribute('aria-pressed', state.pressed ? 'true' : 'false');
        if (item.kind === 'menu') { button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); }
        if (item.kind === 'popover') { button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', state.open ? 'true' : 'false'); }
        const content = code?.content?.(context, item, { label, icon: item.icon || '', state });
        button.innerHTML = content != null ? String(content) : `${iconHtml(item.icon)}${labelHtml(label, declaration)}${badgeHtml(item, state)}`;
        element = button;
        const wrapper = legacy.item_wrappers?.[item.id];
        if (wrapper || item.kind === 'menu' || item.kind === 'popover') {
          const wrap = doc.createElement('div');
          if (wrapper?.class) wrap.className = wrapper.class;
          else wrap.className = 'fm-slot-menu-wrap';
          if (wrapper?.id) wrap.id = wrapper.id;
          wrap.dataset.slotWrap = item.id;
          wrap.appendChild(button);
          element = wrap;
        }
      }
      element.dataset.fmSlotItem = item.id;
      // A button only its owner sees until it is published: a small Test pill, and its flow plays as a test run.
      if (isTest(declaration.id, item.id)) {
        element.dataset.slotTest = '';
        const host = element.matches('button') ? element : element.querySelector('button');
        if (host && !host.querySelector('.fm-slot-test-pill')) host.insertAdjacentHTML('beforeend', `<span class="fm-slot-test-pill" data-fmr-ignore>${esc(text({ key: 'platform.slot_test_pill', fallback: 'Test' }))}</span>`);
        host?.setAttribute('aria-label', `${host.getAttribute('aria-label') || label} (${text({ key: 'platform.slot_test_pill_aria', fallback: 'test, only you see it' })})`);
      }
      if (item.hidden) element.dataset.slotHidden = ''; // hidden by the organization's overlay: faded in edit mode
      if (item.origin) element.dataset.slotOrigin = item.origin;
      // Behaviour that used to key on presentation (Settings autosave hid buttons by label) reads these flags instead.
      if (item.locked || declaration.locked) element.dataset.slotLocked = '';
      if (item.autosave_exempt) element.dataset.autosaveExempt = '';
      return element;
    }
    itemById(id){ return this.items.find((item) => item.id === id) || null; }
    element(id){ return this.nodes.get(id) || null; }

    // -- fitting: by the slot's own width, never the screen (layout by available space). A fit whose inputs are what
    //    the last fit left (the same room, elements and widths) reads the layout once and writes nothing; any other fit
    //    measures in a few passes, not one per item, and writes only what changes (GP-439). --
    observe(){
      if (typeof ResizeObserver !== 'function') return;
      this.resize = new ResizeObserver((entries) => {
        // The widths the last fit left the slot and its parent at are its own doing: nothing to fit again.
        const left = this.fitWidths;
        if (left && entries.every((entry) => Math.abs(boxWidth(entry) - (entry.target === this.el ? left.el : left.parent)) < 0.5)) return;
        this.scheduleFit();
      });
      this.resize.observe(this.el);
      if (this.el.parentElement) this.resize.observe(this.el.parentElement);
    }
    scheduleFit(){
      // A slot that never gives way fits only while an item has a presentation, or to undo the last fit's.
      if (this.fitFrame || (this.declaration.overflow === 'none' && !this.items.some((item) => item.presentation?.length) && !this.fitted)) return;
      this.fitFrame = root.requestAnimationFrame(() => { this.fitFrame = 0; this.fit(); });
    }
    /** The room the slot has: its own width when it fills its row, else its parent's (a content-sized slot). */
    room(){ return this.declaration.fills_row || !this.el.parentElement ? this.el.clientWidth : this.el.parentElement.clientWidth; }
    /** An item's `presentation` for this width: the rule with the smallest `below` the room is under. */
    presentationFor(item, room){
      const rules = Array.isArray(item.presentation) ? item.presentation.filter((rule) => room < rule.below) : [];
      return rules.sort((a, b) => a.below - b.below)[0]?.show || 'label';
    }
    /** Everything a fit's result depends on, read from the current layout without changing it: the room, the slot's
        and its parent's widths, the slot's children in order and each item's element, presentation and width. */
    fitKey(room){
      const el = this.el, parent = el.parentElement;
      const elWidth = el.getBoundingClientRect().width, parentWidth = parent ? parent.getBoundingClientRect().width : 0;
      const parts = [room, elWidth, parentWidth, this.editing() ? 'editing' : '', this.declaration.overflow, [...el.children].map(serial).join('.')];
      for (const item of this.items) {
        const node = this.nodes.get(item.id);
        parts.push(`${item.id}:${node ? `${serial(node)}:${node.getBoundingClientRect().width}` : '-'}:${JSON.stringify(item.presentation || '')}`);
      }
      return { key: parts.join('|'), el: elWidth, parent: parentWidth };
    }
    fit(){
      const el = this.el;
      if (!el.isConnected) return;
      // Nothing changed since the last fit (its own resize, a redraw that kept every element): its result stands.
      if (this.fitLast && this.fitKey(this.room()).key === this.fitLast) {
        const moved = new Set((this.overflowed || []).map((item) => item.id));
        this.overflowed = this.items.filter((item) => moved.has(item.id));
        return;
      }
      const rooms = this.fitPass();
      // A slot whose room depends on its own items (a parent sized by them) is fitted in full every time.
      const after = this.room();
      const left = rooms.every((room) => room === after) ? this.fitKey(after) : null;
      this.fitLast = left?.key || '';
      this.fitWidths = left ? { el: left.el, parent: left.parent } : null;
    }
    fitPass(){
      const el = this.el;
      const setData = (node, key, value) => {
        if (value == null) { if (node.dataset[key] != null) delete node.dataset[key]; }
        else if (node.dataset[key] !== value) node.dataset[key] = value;
      };
      const setHidden = (node, value) => { if (node.hidden !== value) node.hidden = value; };
      el.querySelector(':scope > .fm-slot-more')?.remove();
      // Per-width presentation first (data on the item), then the style's own giving way. Every item starts from
      // its labels, shown unless something other than a fit hid it.
      const forced = [];
      // While editing, an item its presentation puts in More stays in the row (marked), so it can be picked and moved.
      const editing = this.editing();
      const fixed = new Set(['segmented', 'control', 'status', 'select', 'date_range', 'filter', 'search']);
      const base = new Map();
      for (const node of this.nodes.values()) {
        const fitHid = (node.dataset.slotShow != null && node.dataset.slotShow !== 'icon') || node.dataset.slotOverflowed != null;
        base.set(node, fitHid ? false : node.hidden);
        setData(node, 'slotShow', null); setData(node, 'slotOverflowed', null); setHidden(node, base.get(node));
      }
      // The room as the row stands with every item at its labels (a parent sized by the slot's content changes with it).
      const room = this.room();
      for (const item of this.items) {
        const node = this.nodes.get(item.id);
        if (!node) continue;
        let show = this.presentationFor(item, room);
        if (show === 'overflow' && fixed.has(item.kind)) show = 'label'; // only what a menu can list goes into More
        if (show === 'hidden' && !editing) base.set(node, true);
        if (show === 'overflow' && !editing) forced.push(item);
        if (show !== 'label') node.dataset.slotShow = show;
      }
      for (const [node, hidden] of base) setHidden(node, hidden);
      this.fitted = this.items.some((item) => item.presentation?.length);
      setData(el, 'fit', 'full');
      const tooWide = () => el.scrollWidth > el.clientWidth + 1;
      const tooltips = (on) => el.querySelectorAll('[data-slot-item],[data-slot-option]').forEach((button) => {
        if (button.tagName !== 'BUTTON') return;
        const iconOnly = on || button.closest('[data-slot-show="icon"]');
        if (iconOnly) { if (!button.hasAttribute('data-fm-tooltip')) { button.setAttribute('data-fm-tooltip', button.getAttribute('aria-label') || ''); button.dataset.slotTip = ''; } }
        else if (button.dataset.slotTip != null) { button.removeAttribute('data-fm-tooltip'); delete button.dataset.slotTip; }
      });
      tooltips(false);
      const overflow = this.declaration.overflow;
      // The room at full labels too, read from the layout this check needs anyway.
      const rooms = [room];
      if (overflow !== 'none' && (rooms.push(this.room()), tooWide())) { el.dataset.fit = 'icons'; tooltips(true); }
      if (overflow !== 'more_menu' && !forced.length) { this.overflowed = []; return rooms; }
      if (!forced.length && !tooWide()) { this.overflowed = []; return rooms; }
      // Into a trailing More menu: first what `presentation` sends there, then by `overflow_priority` (lower first) and
      // from the end of the actions; never Settings, a primary item, a segmented group, a control or a status.
      const movable = this.items.map((item, index) => ({ item, index }))
        .filter(({ item }) => item.group !== 'settings' && item.emphasis !== 'primary' && !fixed.has(item.kind) && this.nodes.get(item.id) && !forced.includes(item))
        .sort((a, b) => ((a.item.overflow_priority ?? 500) - (b.item.overflow_priority ?? 500)) || (b.index - a.index))
        .map(({ item }) => item);
      const focused = [...this.nodes.values()].find((node) => node.contains(doc.activeElement)) || null;
      const more = doc.createElement('div');
      more.className = 'fm-slot-menu-wrap fm-slot-more';
      more.innerHTML = `<button type="button" class="fm-slot-item fm-slot-button" data-slot-more aria-haspopup="menu" aria-expanded="false" aria-label="${esc(text({ key:'platform.slot_more', fallback:'More' }))}" data-fm-tooltip="${esc(text({ key:'platform.slot_more', fallback:'More' }))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>`;
      const settings = [...this.nodes.entries()].find(([id]) => this.itemById(id)?.group === 'settings')?.[1] || null;
      el.insertBefore(more, settings && settings.parentNode !== el ? settings.closest('[data-slot-group]') : settings);
      const hide = (item) => { const node = this.nodes.get(item.id); node.hidden = true; node.dataset.slotOverflowed = ''; };
      const show = (item) => { const node = this.nodes.get(item.id); setHidden(node, base.get(node)); delete node.dataset.slotOverflowed; };
      forced.forEach(hide);
      // As many items as it takes, from the end: the first count with which the row is not too wide. The widths in one
      // layout say which count that should be; the page then confirms it (that count fits, one fewer does not).
      let count = 0;
      if (overflow === 'more_menu' && movable.length) {
        const excess = el.scrollWidth - el.clientWidth - 1;
        if (excess > 0) {
          const gap = parseFloat(root.getComputedStyle(el).columnGap) || 0;
          let freed = 0, guess = 0;
          while (guess < movable.length && freed < excess) {
            const node = this.nodes.get(movable[guess++].id), width = node.getBoundingClientRect().width;
            if (!width) continue;
            const style = root.getComputedStyle(node);
            freed += width + (parseFloat(style.marginLeft) || 0) + (parseFloat(style.marginRight) || 0) + (node.parentNode === el ? gap : 0);
          }
          const hideCount = (wanted) => { for (let i = 0; i < movable.length; i++) { if (i < wanted) { if (this.nodes.get(movable[i].id).dataset.slotOverflowed == null) hide(movable[i]); } else if (this.nodes.get(movable[i].id).dataset.slotOverflowed != null) show(movable[i]); } };
          count = Math.max(1, guess - 1);
          hideCount(count);
          if (count > 1 && !tooWide()) { do { count--; hideCount(count); } while (count > 1 && !tooWide()); if (tooWide()) hideCount(++count); }
          else while (count < movable.length && tooWide()) hideCount(++count);
        }
      }
      const moved = [...forced, ...movable.slice(0, count)];
      if (focused && moved.some((item) => this.nodes.get(item.id) === focused)) more.querySelector('button').focus({ preventScroll: true });
      if (!moved.length) more.remove();
      // The More menu lists them in the slot's order.
      this.overflowed = this.items.filter((item) => moved.includes(item));
      return rooms;
    }

    // -- edit mode (docs/architecture/edit-mode.md, "The registration contract") --
    register(){
      const editables = root.FirstMateEditables;
      this.el.setAttribute('data-fm-editable', this.target());
      if (!editables?.register || this.declaration.overlay === 'none') return;
      const self = this;
      this.editable = editables.register(this.el, {
        kind: 'slot',
        target: this.target(),
        label: [this.declaration.label.key, this.declaration.label.fallback],
        describe(){ return self.describe(); },
        preview(draft){ self.render(draft || null); },
        // Edit mode's Try: one button as the draft has it, run as a click would (a flow is played in preview by edit mode).
        try(itemId){ const item = self.items.find((entry) => entry.id === itemId); if (item) return run(self, item, { target: self.nodes.get(itemId) || self.el }); }
      });
      this.offChange = editables.on?.('change', () => this.render());
    }
    describe(){
      const context = this.fullContext();
      const record = context.project?.id ? { type: 'project', id: context.project.id } : context.contact?.id ? { type: 'contact', id: context.contact.id } : undefined;
      const style = this.declaration.style;
      return {
        kind: 'slot',
        slot_id: this.declaration.id,
        context: { app: this.declaration.app, ...(record ? { record } : {}) },
        layout: style === 'menu' ? 'menu' : style === 'tab_strip' ? 'tabs' : style === 'section_toolbar' ? 'toolbar' : 'row',
        items: resolveItems(this.declaration, context, { includeHidden: true }).map((item) => ({
          id: item.id, label: text(item.label), tooltip: item.tooltip ? text(item.tooltip) : '', icon: item.icon || '', emphasis: item.emphasis || 'default', hidden: item.hidden === true,
          presentation: Array.isArray(item.presentation) ? item.presentation : [],
          origin: item.origin, group: item.group, priority: item.priority, kind: item.kind, action: item.action || null,
          locked: item.group === 'settings' || item.origin === 'code' || item.locked === true || (!!this.declaration.locked && item.origin !== 'organization'),
          restyle_only: item.locked === true || (!!this.declaration.locked && item.origin !== 'organization')
        })),
        accepts: {
          emphasis: ['default', 'primary', 'quiet'],
          actions: ['flow', 'action', 'route'],
          groups: (this.declaration.groups || []).filter((group) => group.overlay_add !== false && group.id !== 'settings').map((group) => group.id)
        }
      };
    }
    destroy(){
      instances.delete(this);
      this.resize?.disconnect();
      this.editable?.unregister?.();
      this.offChange?.();
      if (this.el.__appSlot === this) delete this.el.__appSlot;
    }
  }

  // ---- actions --------------------------------------------------------------------------------------------------
  /** `{{project.id}}` from the slot's context; anything else is left as written. */
  function template(input, context){
    const out = {};
    for (const [key, value] of Object.entries(input || {})) {
      out[key] = typeof value === 'string' ? value.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_match, path) => {
        const found = path.split('.').reduce((at, part) => (isObject(at) ? at[part] : undefined), context);
        return found == null ? '' : String(found);
      }) : value;
    }
    return out;
  }
  async function confirmText(message){
    if (!message) return true;
    if (root.PlatformUI?.confirm) return !!(await root.PlatformUI.confirm(message));
    return !!root.confirm?.(message);
  }
  let launchLoading = null;
  /** The flow launch library (libraries/flows/launch.js) beside this one, once; null when it cannot load. */
  function flowLaunch(){
    if (root.FirstMateFlowLaunch?.chooseFlow) return Promise.resolve(root.FirstMateFlowLaunch);
    if (!launchLoading) launchLoading = new Promise((resolve) => {
      const tag = doc.createElement('script');
      try { tag.src = new URL('../flows/launch.js?v=20261207-demo', SCRIPT_SRC || `${root.location.origin}/libraries/app-runtime/app-slots.js`).href; } catch (_) { tag.src = '/libraries/flows/launch.js?v=20261207-demo'; }
      tag.async = true;
      tag.onload = () => resolve(root.FirstMateFlowLaunch?.chooseFlow ? root.FirstMateFlowLaunch : null);
      tag.onerror = () => { launchLoading = null; resolve(null); };
      doc.head.appendChild(tag);
    });
    return launchLoading;
  }
  /** The visit (a project event) a slot's context is about, if any. */
  const visitId = (context) => text(context.event?.id || context.visit?.id);
  let viewerLoading = null;
  /** The run viewer (libraries/flows/run-view.js) beside this one, once; null when it cannot load. */
  function runViewer(){
    if (root.FirstMateFlowRunView?.open) return Promise.resolve(root.FirstMateFlowRunView);
    if (!viewerLoading) viewerLoading = new Promise((resolve) => {
      const tag = doc.createElement('script');
      try { tag.src = new URL('../flows/run-view.js?v=20261207-run-view', SCRIPT_SRC || `${root.location.origin}/libraries/app-runtime/app-slots.js`).href; } catch (_) { tag.src = '/libraries/flows/run-view.js?v=20261207-run-view'; }
      tag.async = true;
      tag.onload = () => resolve(root.FirstMateFlowRunView?.open ? root.FirstMateFlowRunView : null);
      tag.onerror = () => { viewerLoading = null; resolve(null); };
      doc.head.appendChild(tag);
    });
    return viewerLoading;
  }
  async function run(instance, item, event, option){
    const action = item.action || {};
    const context = instance.fullContext();
    if (action.type === 'handler') {
      const code = handlers.get(action.id);
      const state = code?.state ? (code.state(context, item) || {}) : {};
      if (state.disabled) return;
      return code?.run?.(context, item, event, option);
    }
    if (action.type === 'menu') return openMenu(instance, item, event.target.closest('button'));
    if (action.type === 'flow') {
      const source = { kind: 'slot', slot: instance.declaration.id, item: item.id };
      // A Test button's flow is a test run: the server plays its newest version and every effect is a dry run.
      if (isTest(instance.declaration.id, item.id)) source.test = true;
      if (context.project?.id) source.project_id = String(context.project.id);
      if (context.contact?.id) source.contact_id = String(context.contact.id);
      // A visit's button (a project event in the context) files the run under that visit, so it can be read back by it.
      if (source.project_id && visitId(context)) source.event_id = visitId(context);
      // The flow's own launch point (`flow:<flow id>`, GP-324): with a flow tagged for it, another may be picked (the
      // selector on development); alone, it opens as it always did, with no UI and no read of the point. A Test button
      // tests its own flow.
      if (!source.test) {
        const launch = await flowLaunch();
        const pick = launch ? await launch.chooseFlow(action.flow_id, { label: text(item.label) }).catch(() => undefined) : undefined;
        if (pick === null) return;
        if (pick && pick.flow_id && pick.flow_id !== action.flow_id) {
          return launch.open(`flow:${action.flow_id}`, pick, { ...(source.project_id ? { projectId: source.project_id } : {}), source });
        }
      }
      // The page may dress a flow it knows (its project, style and refresh): the item's handler state offers `openFlow`, which
      // returns null to leave the flow to the generic open below.
      const dresser = item.handler_state ? handlers.get(item.handler_state) : null;
      if (dresser?.openFlow) { const opened = dresser.openFlow(action, context, item, source); if (opened !== null) return opened; }
      if (!root.FirstMateFlows?.open) { devWarn('the flow library is not on this page'); return; }
      return root.FirstMateFlows.open(action.flow_id, { source, label: text(item.label), surface: action.surface || 'modal', input: template(action.input, context), ...(source.test ? { test: true } : {}) });
    }
    if (action.type === 'action') {
      if (!(await confirmText(text(action.confirm)))) return;
      const org = orgId();
      const key = `slot_${instance.declaration.id}_${item.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      return root.PlatformAPI.request(new URL(`/v1/publication/organizations/${encodeURIComponent(org)}/actions/invoke`, root.location.origin).href, {
        method: 'POST', body: { action: action.action_id, target: { scope: 'organization', organizationId: org }, input: template(action.input, context), idempotencyKey: key }
      }).catch((error) => root.PlatformUI?.toast?.(error?.message || String(error), { kind: 'error' }));
    }
    if (action.type === 'route') {
      const route = action.route || {};
      if (route.url) {
        const url = new URL(route.url, root.location.origin);
        if (url.origin === root.location.origin) root.location.assign(url.href);
        else if (url.protocol === 'https:') root.open(url.href, '_blank', 'noopener');
        return;
      }
      const params = { tab: String(route.tab || '').replace(/^portal\./, ''), ...(route.params || {}) };
      if (root.Portal?.routeState?.set) return root.Portal.routeState.set(params, { history: 'push', source: 'slot' });
      const url = new URL(root.location.href);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      root.location.assign(url.href);
    }
  }

  /**
   * A slot action outside a slot (the job view's and Overview's button tiles, a visit stage's button): the same `flow`
   * and `action` contract as an item (SlotAction, docs/architecture/slots.md), with the caller's context and run source.
   * `options`: { context (what `input` templates read: { project: { id } }), label, source (added to the run's source;
   * kind defaults to slot), onDone (a flow's run ended: the player's view), confirmed (a confirm already shown) }.
   * Resolves to what the action answered (action) or the flow's window (flow); other types are refused.
   */
  async function performAction(action, options = {}){
    action = action || {};
    const context = options.context || {};
    if (action.type === 'flow') {
      if (!root.FirstMateFlows?.open) await root.FirstMateEmbeddableApps?.need?.('FirstMateFlows')?.catch?.(() => null);
      if (!root.FirstMateFlows?.open) throw new Error('The flow library is not on this page.');
      const source = { kind: 'slot', ...(context.project?.id ? { project_id: String(context.project.id) } : {}), ...(options.source || {}) };
      return root.FirstMateFlows.open(action.flow_id, { source, label: text(options.label), surface: action.surface || 'modal', input: template(action.input, context),
        ...(source.project_id ? { projectId: source.project_id } : {}), ...(options.onDone ? { onDone: options.onDone } : {}) });
    }
    if (action.type === 'action') {
      if (!options.confirmed && !(await confirmText(text(action.confirm)))) return null;
      const org = orgId();
      const target = context.project?.id ? { scope: 'project', organizationId: org, projectId: String(context.project.id) } : { scope: 'organization', organizationId: org };
      const key = options.idempotencyKey || `action_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      return root.PlatformAPI.request(new URL(`/v1/publication/organizations/${encodeURIComponent(org)}/actions/invoke`, root.location.origin).href, {
        method: 'POST', body: { action: action.action_id, target, input: template(action.input, context), idempotencyKey: key }
      });
    }
    throw new Error(`A ${text(action.type) || 'missing'} action cannot run here.`);
  }

  /** An item with `busy: true` shows aria-busy while its action's promise runs. */
  async function busy(instance, item, pending){
    if (!item.busy || !pending || typeof pending.then !== 'function') return pending;
    const node = instance.element(item.id);
    const button = node?.matches?.('button') ? node : node?.querySelector?.('button');
    button?.setAttribute('aria-busy', 'true');
    try { return await pending; } finally { button?.removeAttribute('aria-busy'); }
  }

  // ---- popovers: a button whose panel the app fills (Manage view, Shown, Display) ---------------------------------
  /* The handler's `popover(panel, ctx, item)` fills the panel each time it opens (it may return a cleanup function).
     Escape or a click outside closes it and returns focus to the button. A handler without `popover` keeps its own
     panel and gets the click through `run` (My Projects' Manage view, which predates this kind). */
  let openPopoverState = null;
  /** What was open goes the way it came: up into its button, or down off a phone. Nothing in it can be pressed meanwhile. */
  function leave(panel){
    panel.dataset.leaving = ''; panel.inert = true;
    if (root.matchMedia?.('(prefers-reduced-motion:reduce)').matches || !panel.animate) { panel.remove(); return; }
    const sheet = panel.classList.contains('fm-slot-shown') && root.getComputedStyle(panel).position === 'fixed';
    const away = panel.animate([{ opacity: 1, transform: 'none' }, sheet ? { opacity: 1, transform: 'translateY(100%)' } : { opacity: 0, transform: 'translateY(-4px) scale(.98)' }], { duration: sheet ? 200 : 110, easing: 'ease-in', fill: 'forwards' });
    away.onfinish = away.oncancel = () => panel.remove();
  }
  function closePopover(focusButton){
    if (!openPopoverState) return;
    const { panel, button, cleanup } = openPopoverState;
    openPopoverState = null;
    try { cleanup?.(); } catch (error) { devWarn('popover cleanup failed', error); }
    leave(panel);
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus({ preventScroll: true });
  }
  /** The item redrew (its label says something new) while its panel is open: the panel stays, under the new button. */
  function keepPopover(before, after){
    const open = openPopoverState, button = after.querySelector('button');
    if (!open || !before.contains(open.button) || !button) return;
    const focused = open.panel.contains(open.focused) ? open.focused : null, top = open.panel.scrollTop;
    after.appendChild(open.panel);
    open.button = button;
    button.setAttribute('aria-expanded', 'true');
    open.panel.scrollTop = top;
    focused?.focus({ preventScroll: true });
  }
  /* What is shown, for a list with an item kind `popover` (Docs' and Feed's Shown menu): sections of options that are
     each on or off, with Show all and Hide all. `sections()` is read again after every change, and only what differs is
     written: [{ id, label, icon, options: [{ id, label, icon, count, on }] }]. `set(section, ids, on)` may return a
     promise. A sheet from the bottom at phone widths. */
  function shown(panel, { title = '', sections, set }){
    const word = (key, fallback) => text({ key: `platform.${key}`, fallback });
    panel.classList.add('fm-slot-shown');
    panel.innerHTML = `<div class="fm-slot-shown-head"><strong>${esc(title)}</strong><button type="button" data-shown-close aria-label="${esc(word('slot_shown_close', 'Close'))}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div data-shown-sections></div>`;
    if (title) panel.setAttribute('aria-label', title);
    const host = panel.lastElementChild;
    const shape = (list) => list.map((section) => `${section.id}:${section.options.map((option) => option.id).join()}`).join('|');
    const draw = () => {
      const list = sections();
      if (host.dataset.shape !== shape(list)) {
        host.dataset.shape = shape(list);
        host.innerHTML = list.map((section) => `<section data-shown-section="${esc(section.id)}">${section.label ? `<div class="fm-slot-shown-label">${section.icon ? iconHtml(section.icon) : ''}<strong>${esc(section.label)}</strong><em></em><button type="button" data-shown-all></button></div>` : ''}
          <div class="fm-slot-shown-options">${section.options.map((option) => `<button type="button" class="fm-slot-shown-option" data-shown-option="${esc(option.id)}"><span class="fm-slot-shown-check"><i class="fas fa-check" aria-hidden="true"></i></span>${iconHtml(option.icon || 'fa-circle')}<span>${esc(option.label)}</span><small></small></button>`).join('')}</div></section>`).join('');
      }
      for (const section of list) {
        const el = host.querySelector(`[data-shown-section="${CSS.escape(section.id)}"]`), on = section.options.filter((option) => option.on).length;
        if (section.label) {
          const all = el.querySelector('[data-shown-all]');
          el.querySelector('em').textContent = `${on} / ${section.options.length}`;
          all.dataset.shownAll = on === section.options.length ? 'off' : 'on';
          all.textContent = on === section.options.length ? word('slot_shown_none', 'Hide all') : word('slot_shown_all', 'Show all');
        }
        for (const option of section.options) {
          const button = el.querySelector(`[data-shown-option="${CSS.escape(option.id)}"]`);
          button.setAttribute('aria-pressed', option.on ? 'true' : 'false');
          button.querySelector('small').textContent = option.count ?? '';
        }
      }
    };
    const click = async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-shown-close')) { closePopover(true); return; }
      const id = button.closest('[data-shown-section]')?.dataset.shownSection, section = sections().find((entry) => entry.id === id);
      if (!section) return;
      if (openPopoverState?.panel === panel) openPopoverState.focused = button;
      const all = button.dataset.shownAll;
      if (all) await set(id, section.options.map((option) => option.id), all === 'on');
      else await set(id, [button.dataset.shownOption], button.getAttribute('aria-pressed') !== 'true');
      if (panel.isConnected) draw();
    };
    panel.addEventListener('click', click);
    draw();
  }
  function openPopover(instance, item, button){
    if (!button) return;
    if (openPopoverState?.button === button) { closePopover(true); return; }
    closePopover(false); closeMenu(false);
    const panel = doc.createElement('div');
    panel.className = 'fm-slot-popover-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', button.getAttribute('aria-label') || text(item.label));
    button.parentElement.appendChild(panel);
    button.setAttribute('aria-expanded', 'true');
    let cleanup = null;
    try { cleanup = handlers.get(item.action.id).popover(panel, instance.fullContext(), item); } catch (error) { devWarn(`popover of ${item.action.id} failed`, error); }
    openPopoverState = { panel, button, cleanup: typeof cleanup === 'function' ? cleanup : null };
    panel.querySelector('button,select,input,textarea,[tabindex]')?.focus({ preventScroll: true });
  }
  doc?.addEventListener('pointerdown', (event) => {
    if (openPopoverState && event.target instanceof Element && !openPopoverState.panel.contains(event.target) && !openPopoverState.button.contains(event.target)) closePopover(false);
  }, true);
  // Escape closes the open menu or popover and nothing behind it: heard on the window, before the modal stack (which
  // listens on the document, capturing) closes the project window or dialog the slot is in.
  root.addEventListener?.('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || (!openMenuState && !openPopoverState)) return;
    event.preventDefault(); event.stopPropagation();
    if (openMenuState) closeMenu(true); else closePopover(true);
  }, true);

  // ---- menus: Enter, Space, ArrowDown open; arrows, Home, End, type-ahead move; Escape closes to the button --------
  let openMenuState = null;
  function closeMenu(focusButton){
    if (!openMenuState) return;
    const { popup, button } = openMenuState;
    openMenuState = null;
    leave(popup);
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus({ preventScroll: true });
  }
  /** A menu under a slot that scrolls or clips (a header row that scrolls sideways on a phone, a short pane with
      overflow hidden) would be cut off: it is drawn fixed under its button instead, measured against where fixed
      (0, 0) really lands. */
  function placeOverClip(popup, button, slotEl){
    let clipped = false;
    for (let node = popup.parentElement; node && !clipped; node = node === slotEl ? null : node.parentElement) {
      const style = root.getComputedStyle?.(node);
      clipped = !!style && (style.overflowX !== 'visible' || style.overflowY !== 'visible');
    }
    if (!clipped && typeof doc.elementFromPoint === 'function') {
      // Cut off further out: its top or bottom edge is not what the page shows there.
      const box = popup.getBoundingClientRect(), x = box.left + box.width / 2;
      clipped = box.bottom > root.innerHeight - 4 || [box.top + 4, box.bottom - 4].some((y) => y >= 0 && y < root.innerHeight && !popup.contains(doc.elementFromPoint(x, y)));
    }
    if (!clipped) return;
    Object.assign(popup.style, { position: 'fixed', left: '0px', top: '0px', right: 'auto', width: 'max-content', maxWidth: 'calc(100vw - 16px)' });
    const origin = popup.getBoundingClientRect(), at = button.getBoundingClientRect();
    const view = doc.documentElement.clientWidth;
    const left = Math.max(8, Math.min(at.right - popup.offsetWidth, view - popup.offsetWidth - 8));
    // Under its button, or above it where a bar sits at the bottom of the window.
    const tall = popup.offsetHeight, above = at.bottom + 6 + tall > root.innerHeight - 8 && at.top - 6 - tall >= 8;
    Object.assign(popup.style, { left: `${Math.round(left - origin.left)}px`, top: `${Math.round((above ? at.top - 6 - tall : at.bottom + 6) - origin.top)}px` });
    popup.dataset.slotFixed = '';
  }
  /** A menu's entries as they stand: one whose own handler says it is hidden (its part is off) is not offered. */
  function menuEntries(entries, context){
    return (entries || []).filter((entry) => {
      const id = entry?.handler_state || (entry?.action?.type === 'handler' ? entry.action.id : ''), code = id ? handlers.get(id) : null;
      try { return code?.state?.(context, entry)?.hidden !== true; } catch (error) { devWarn(`state of ${id} failed`, error); return true; }
    });
  }
  function openMenu(instance, item, button, entries){
    if (openMenuState?.button === button) { closeMenu(true); return; }
    closeMenu(false);
    const context = instance.fullContext();
    const menuItems = menuEntries(entries || item?.items, context);
    const popup = doc.createElement('div');
    popup.className = 'fm-slot-popup';
    popup.setAttribute('role', 'menu');
    popup.setAttribute('aria-label', button.getAttribute('aria-label') || '');
    popup.innerHTML = menuItems.map((entry) => `<button type="button" role="menuitem" class="fm-slot-menuitem" data-slot-menuitem="${esc(entry.id)}"${entry.emphasis && entry.emphasis !== 'default' ? ` data-emphasis="${esc(entry.emphasis)}"` : ''}>${iconHtml(entry.icon)}<span>${esc(text(entry.label))}</span></button>`).join('');
    button.parentElement.appendChild(popup);
    placeOverClip(popup, button, instance.el);
    button.setAttribute('aria-expanded', 'true');
    openMenuState = { popup, button, instance, entries: menuItems, context };
    popup.querySelector('[role=menuitem]')?.focus({ preventScroll: true });
  }
  function moreMenu(instance, button){
    const entries = instance.overflowed || [];
    openMenu(instance, null, button, entries);
  }

  // A menu drawn fixed (placeOverClip) does not follow its button: it closes when anything under it scrolls.
  doc?.addEventListener('scroll', (event) => { if (openMenuState?.popup.dataset.slotFixed != null && !openMenuState.popup.contains(event.target)) closeMenu(false); }, true);
  root.addEventListener?.('resize', () => { if (openMenuState?.popup.dataset.slotFixed != null) closeMenu(false); });
  doc?.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (openMenuState && !openMenuState.popup.contains(target) && target.closest('button') !== openMenuState.button) closeMenu(false);
    const menuItem = target.closest('[data-slot-menuitem]');
    if (menuItem && openMenuState?.popup.contains(menuItem)) {
      const { instance, entries } = openMenuState;
      const entry = entries.find((candidate) => candidate.id === menuItem.dataset.slotMenuitem);
      closeMenu(true);
      if (entry) void run(instance, entry, event);
      return;
    }
    const slotEl = target.closest('app-slot');
    const instance = slotEl?.__appSlot;
    if (!instance) return;
    const more = target.closest('[data-slot-more]');
    if (more) { moreMenu(instance, more); return; }
    const itemEl = target.closest('[data-slot-item]');
    if (!itemEl || !slotEl.contains(itemEl) || itemEl.tagName === 'INPUT') return;
    const item = instance.itemById(itemEl.dataset.slotItem);
    if (!item) return;
    if (item.kind === 'control') return;
    if (['select', 'date_range', 'status'].includes(item.kind)) return;
    const optionEl = target.closest('[data-slot-option]');
    if (item.kind === 'segmented' || item.kind === 'filter') {
      if (!optionEl) return;
      const option = (item.options || []).find((entry) => entry.id === optionEl.dataset.slotOption);
      if (option) void busy(instance, item, run(instance, item, event, option));
      return;
    }
    if (item.kind === 'menu' && item.action?.type !== 'handler') { openMenu(instance, item, itemEl); return; }
    if (item.kind === 'popover' && handlers.get(item.action?.id)?.popover) { openPopover(instance, item, itemEl.matches('button') ? itemEl : itemEl.querySelector('button')); return; }
    void busy(instance, item, run(instance, item, event));
  });
  // A select's option and a date range's edges are changes, not clicks.
  doc?.addEventListener('change', (event) => {
    const control = event.target instanceof Element ? event.target.closest('app-slot :is(select[data-slot-item],[data-slot-item] input.fm-slot-date)') : null;
    const itemEl = control?.closest('[data-slot-item]');
    const instance = itemEl?.closest('app-slot')?.__appSlot;
    const item = instance?.itemById(itemEl.dataset.slotItem);
    if (!item) return;
    if (item.kind === 'select') {
      const option = (item.options || []).find((entry) => entry.id === control.value);
      if (option) void busy(instance, item, run(instance, item, event, option));
    } else if (item.kind === 'date_range') {
      const value = Object.fromEntries([...itemEl.querySelectorAll('input.fm-slot-date')].map((input) => [input.dataset.slotEdge, input.value]));
      void busy(instance, item, run(instance, item, event, value));
    }
  });
  doc?.addEventListener('input', (event) => {
    const input = event.target instanceof Element ? event.target.closest('app-slot input[data-slot-item]') : null;
    const instance = input?.closest('app-slot')?.__appSlot;
    const item = instance?.itemById(input.dataset.slotItem);
    if (item) void run(instance, item, event);
  });
  doc?.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (openMenuState && openMenuState.popup.contains(target)) {
      const items = [...openMenuState.popup.querySelectorAll('[role=menuitem]')];
      const at = items.indexOf(doc.activeElement);
      const go = (index) => { event.preventDefault(); items[(index + items.length) % items.length]?.focus(); };
      if (event.key === 'ArrowDown') go(at + 1);
      else if (event.key === 'ArrowUp') go(at - 1);
      else if (event.key === 'Home') go(0);
      else if (event.key === 'End') go(items.length - 1);
      else if (event.key === 'Tab') closeMenu(false);
      else if (event.key.length === 1 && /\S/.test(event.key)) {
        const next = items.slice(at + 1).concat(items.slice(0, at + 1)).find((entry) => entry.textContent.trim().toLowerCase().startsWith(event.key.toLowerCase()));
        if (next) { event.preventDefault(); next.focus(); }
      }
      return;
    }
    const button = target?.closest?.('app-slot button[aria-haspopup="menu"]');
    if (button && event.key === 'ArrowDown') { event.preventDefault(); button.click(); }
  });

  // ---- the app_header and tab_strip styles' renderers (AppChrome.header / .tabStrip / .fitStrip forward here) -------
  /* The markup every AppChrome app (Partners, Financials, Payroll, Communications, channels' wrapper) drew before
     slots, unchanged: the header's identity on the start side, its tools on the end side (a declared slot when `end`
     names one, with the app's `actions` HTML as the fallback until the slot's data is here), and the FM-550 strip. */
  const escT = (value) => esc(String(value ?? '').trim());
  const faIcon = (name) => { name = String(name || ''); return !name || name.startsWith('fa-') ? name : `fa-${name}`; };
  const pendingContexts = new Map();
  let contextSeq = 0;
  function headerHtml({ title, icon = 'fa-layer-group', subtitle = '', tabs = '', actions = '', row = '', strip = '', end = '', context = null } = {}){
    let tools = `<div class="app-header-tools">${tabs}${actions}</div>`;
    if (end) {
      const key = `c${++contextSeq}`;
      pendingContexts.set(key, context || {});
      tools = `<app-slot class="app-header-tools" data-slot-mount="${escT(end)}" data-slot-context="${key}">${tabs}${actions}</app-slot>`;
    }
    // The heading is the page title the phone bar already shows (data-fm-page-title, app-experience.md); tools stay.
    return `<header data-app-header="shared"><div class="app-heading" data-fm-page-title><i class="fas ${escT(icon)}" aria-hidden="true"></i><div><h1>${escT(title)}</h1>${subtitle ? `<p class="app-subtitle">${escT(subtitle)}</p>` : ''}</div></div>${strip ? `<div class="app-header-strip">${strip}</div>` : ''}${tools}</header>${row ? `<div data-app-tab-row>${row}</div>` : ''}`;
  }
  function tabStripHtml({ label = '', attribute = 'data-tab', selected = '', items = [] } = {}){
    return `<app-tab-strip class="app-tabstrip" role="navigation" aria-label="${escT(label)}">${items.map((item) => {
      const title = String(item.title || item.id), short = item.short && item.short !== title ? String(item.short) : '', icon = faIcon(item.icon);
      return `<button type="button" ${item.attribute || attribute}="${escT(item.id)}" aria-current="${item.id === selected ? 'page' : 'false'}" aria-label="${escT(title)}">${icon ? `<i class="fas ${escT(icon)}" aria-hidden="true"></i>` : ''}<span class="app-tab-label"><span class="app-tab-long">${escT(title)}</span>${short ? `<span class="app-tab-short" aria-hidden="true">${escT(short)}</span>` : ''}</span></button>`;
    }).join('')}</app-tab-strip>`;
  }
  // Full labels, then short labels, then icons only (as the project view, FM-371). On a phone, a strip under 600 px
  // gives every tab an equal column with its label under the icon, and short labels once any full one is cut off;
  // a desktop strip is a segmented control and never stacks (GP-63).
  const STACK_BELOW = 600, phone = root.matchMedia?.('(max-width:800px)');
  // A fit with the same room and the same tabs as the last one (its own resize, a redraw that kept the labels) keeps
  // its result without measuring; fonts arriving or the phone breakpoint changing fit again regardless (GP-439).
  function fitStrip(strip, force){
    const room = strip.clientWidth;
    if (!strip.isConnected || !room) return;
    const stack = room < STACK_BELOW && (!phone || phone.matches);
    if (!force && strip.__fitKey === `${room}|${stack}|${strip.dataset.fit}|${strip.innerHTML}`) return;
    const buttons = [...strip.children].filter((el) => el.matches('button'));
    const setFit = (value) => { if (strip.dataset.fit !== value) strip.dataset.fit = value; };
    let fit = 'full';
    if (stack) {
      if (strip.dataset.stacked == null) strip.dataset.stacked = '';
      setFit('full');
      const range = doc.createRange();
      const cut = [...strip.querySelectorAll('.app-tab-label')].some((label) => { range.selectNodeContents(label); return range.getBoundingClientRect().width > label.getBoundingClientRect().width + 0.01; });
      if (cut && strip.querySelector('.app-tab-short')) fit = 'short';
    } else {
      if (strip.dataset.stacked != null) delete strip.dataset.stacked;
      strip.dataset.measure = ''; setFit('full');
      if (strip.getBoundingClientRect().width > room + 1) { strip.dataset.fit = 'short'; fit = strip.getBoundingClientRect().width > room + 1 ? 'icons' : 'short'; }
      delete strip.dataset.measure;
    }
    setFit(fit);
    // Icons only: the platform tooltip names each tab.
    for (const button of buttons) {
      const tip = fit === 'icons' ? button.getAttribute('aria-label') || '' : null;
      if (tip == null) { if (button.hasAttribute('data-fm-tooltip')) button.removeAttribute('data-fm-tooltip'); }
      else if (button.getAttribute('data-fm-tooltip') !== tip) button.setAttribute('data-fm-tooltip', tip);
    }
    strip.__fitKey = `${room}|${stack}|${fit}|${strip.innerHTML}`;
  }
  const pendingFits = new Map(); let stripFrame = 0;
  function scheduleStripFit(strip, force){
    pendingFits.set(strip, !!force || !!pendingFits.get(strip));
    if (!stripFrame) stripFrame = root.requestAnimationFrame(() => { stripFrame = 0; const strips = [...pendingFits]; pendingFits.clear(); strips.forEach(([entry, forced]) => fitStrip(entry, forced)); });
  }
  const stripResize = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => entries.forEach((entry) => scheduleStripFit(entry.target))) : null;
  if (root.customElements && !customElements.get('app-tab-strip')) customElements.define('app-tab-strip', class extends HTMLElement {
    connectedCallback(){ fitStrip(this, true); stripResize?.observe(this); }
    disconnectedCallback(){ stripResize?.unobserve(this); }
  });
  doc?.fonts?.ready?.then(() => doc.querySelectorAll('app-tab-strip').forEach((strip) => scheduleStripFit(strip, true)));
  phone?.addEventListener?.('change', () => doc.querySelectorAll('app-tab-strip').forEach((strip) => scheduleStripFit(strip, true)));
  /** An <app-slot data-slot-mount> that a header string put on the page: mounted once its slot's data is here; until
      then (and for good, without data) it keeps the app's fallback markup. */
  function autoMount(element){
    if (!element?.dataset?.slotMount || element.__appSlot || element.__slotWaiting) return;
    const slotId = element.dataset.slotMount;
    const go = () => {
      element.__slotWaiting = false;
      if (!element.isConnected || element.__appSlot || !has(slotId)) return;
      const context = pendingContexts.get(element.dataset.slotContext || '') || {};
      element.replaceChildren();
      mount(element, slotId, { context });
    };
    if (has(slotId)) go(); else { element.__slotWaiting = true; ready.then(go); }
  }

  // ---- adopting a row an app's template drew (migrations that keep today's markup exactly) -------------------------
  /* Many apps redraw a whole panel from one template string and bind its buttons afterwards. `adopt` mounts the slot
     over the row the template just drew: each child element is the markup of one built-in item, named by
     `part(element)` (an item id of the slot's defaults). A built-in item's handler spreads `AppSlots.legacy(slot, id)`
     into its definition, so the slot draws exactly that markup (classes, data attributes, states the app computed this
     render) and hides the item when the template drew nothing for it; an organization's label or icon replaces
     today's. Parts that are not buttons (a separator, a hidden file input, a group of toggles) are items of kind
     `control` naming `platform.adopted`, which draws the part as it was. Call it before the app binds the row, and make
     the app's own binders skip `app-slot` descendants: the slot owns the click and calls the handler. */
  const adoptedParts = new Map();
  function adopt(row, slotId, { part, context = {} } = {}){
    if (!row?.parentNode || !has(slotId) || typeof part !== 'function') return null;
    const parts = new Map();
    for (const element of [...row.children]) {
      const id = String(part(element) || '');
      if (!id) { devWarn(`${slotId}: a part of the row has no item id`, element.outerHTML.slice(0, 120)); continue; }
      parts.set(id, element.cloneNode(true));
    }
    adoptedParts.set(slotId, parts);
    const host = doc.createElement('app-slot');
    row.replaceWith(host);
    return mount(host, slotId, { context });
  }
  function adoptedPart(slotId, itemId){ return adoptedParts.get(slotId)?.get(itemId)?.cloneNode(true) || null; }
  /** Handler hooks that draw a built-in item as its adopted markup. */
  function legacy(slotId, itemId){
    const idOf = (item) => itemId || item.id;
    return {
      state: (ctx, item) => (adoptedPart(slotId, idOf(item)) ? {} : { hidden: true }),
      attributes: (ctx, item) => {
        const element = adoptedPart(slotId, idOf(item));
        if (!element) return {};
        const attributes = { class: element.getAttribute('class') || false };
        for (const attribute of element.attributes) attributes[attribute.name] = attribute.value === '' ? true : attribute.value;
        if (item.changed?.includes('label')) attributes['aria-label'] = text(item.label);
        return attributes;
      },
      content: (ctx, item) => {
        const element = adoptedPart(slotId, idOf(item));
        if (!element) return '';
        if (item.changed?.includes('label')) { const label = [...element.querySelectorAll('span')].filter((span) => !span.children.length).pop(); if (label) label.textContent = text(item.label); }
        if (item.changed?.includes('icon') && item.icon) { const icon = element.querySelector('i'); if (icon) icon.className = icon.className.replace(/\bfa-(?!spin\b|fw\b)[a-z0-9-]+/, item.icon); }
        return element.innerHTML;
      }
    };
  }
  /** Which slot an adopted control belongs to: the instance passes its declaration in the context it renders with. */
  controls.set('platform.adopted', {
    render: (ctx, item) => adoptedPart(ctx.slot?.id, item.id),
    update(){}
  });

  /** "View dispo": shows a finished run read-only (flows.md "Reading a run back"), the run `input.run_id` names, else the
   *  latest finished run of `input.flow_id` about the slot's visit (`event`, with its project), project or contact.
   *  Injectable, so `input` is untrusted: ids are checked here and the server decides who may read the run. */
  const RUN_ID = /^[A-Za-z0-9_.:@-]{1,400}$/;
  const FLOW_ID = /^[a-z0-9_:.-]{1,120}$/;
  handlers.set('flows.run_view', {
    async run(context, item){
      const input = template(isObject(item.action?.input) ? item.action.input : {}, context);
      const runId = RUN_ID.test(text(input.run_id)) ? text(input.run_id) : '';
      const flowId = FLOW_ID.test(text(input.flow_id)) ? text(input.flow_id) : '';
      if (!runId && !flowId) { devWarn('flows.run_view needs input.flow_id or input.run_id'); return; }
      const viewer = await runViewer();
      if (!viewer) { devWarn('the run viewer could not load'); return; }
      const projectId = text(context.project?.id);
      return viewer.open(runId ? { runId } : { flowId, ...(projectId ? { projectId } : {}), ...(projectId && visitId(context) ? { eventId: visitId(context) } : {}),
        ...(context.contact?.id ? { contactId: text(context.contact.id) } : {}) });
    }
  });

  // ---- mounting -------------------------------------------------------------------------------------------------
  if (root.customElements && !customElements.get('app-slot')) customElements.define('app-slot', class extends HTMLElement {
    connectedCallback(){ autoMount(this); }
    disconnectedCallback(){ const instance = this.__appSlot; if (instance) queueMicrotask(() => { if (!this.isConnected) instance.destroy(); }); }
  });
  /** Fills `element` (an <app-slot>, or a host that gets one appended) with the slot's items. */
  function mount(element, slotId, options = {}){
    const declaration = data.declarations.get(slotId);
    if (!declaration) throw new Error(`${slotId} is not a declared slot, or the slots have not loaded (AppSlots.ready).`);
    let host = element;
    if (!host || host.tagName !== 'APP-SLOT') { const slot = doc.createElement('app-slot'); element.appendChild(slot); host = slot; }
    host.__appSlot?.destroy();
    const instance = new SlotInstance(host, declaration, options);
    return {
      element: host,
      update: (patch) => instance.update(patch),
      refresh: () => instance.render(),
      item: (id) => instance.element(id),
      items: () => instance.items.slice(),
      destroy: () => instance.destroy()
    };
  }
  /** A whole app header: identity on the start side, the `end` slot on the other. */
  function header(element, { title = '', icon = 'fa-layer-group', subtitle = '', end = '', context = {} } = {}){
    element.setAttribute('data-app-header', 'shared');
    element.innerHTML = `<div class="app-heading"><i class="fas ${esc(icon)}" aria-hidden="true"></i><div><h1>${esc(title)}</h1>${subtitle ? `<p class="app-subtitle">${esc(subtitle)}</p>` : ''}</div></div>`;
    const slot = doc.createElement('app-slot');
    slot.className = 'app-header-tools';
    element.appendChild(slot);
    return end ? mount(slot, end, { context }) : null;
  }
  /** The resolved items of a slot for a context (menus drawn elsewhere, agents, tests). */
  function items(slotId, context = {}, options = {}){
    const declaration = data.declarations.get(slotId);
    return declaration ? resolveItems(declaration, merge(commonContext(declaration), context), { includeHidden: !!options.includeHidden }) : [];
  }

  // Zero specificity, so an app's legacy classes win while they exist (slots.md, "Keeping today's exact look").
  const style = doc?.createElement('style');
  if (style) {
    // First the app_header and tab_strip markup AppChrome draws (moved here unchanged from app-chrome.js), then the
    // slots' own rules.
    style.dataset.appSlots = '';
    style.textContent = `
    [data-app-header="shared"]{box-sizing:border-box;display:flex!important;align-items:center!important;justify-content:space-between;gap:16px!important;flex-wrap:wrap;flex:none;padding:18px 22px!important;background:var(--bg,#f0f2f5);border-bottom:0;min-height:80px}
    [data-app-header="shared"]>.app-heading{display:flex;align-items:center;gap:12px;min-width:0}
    [data-app-header="shared"] :is(h1,h2,strong){font-size:24px!important;font-weight:650!important;line-height:1.2;margin:0!important;color:var(--text,#202124)}
    [data-app-header="shared"] .app-heading>i{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:var(--radius-md,10px);background:var(--primary,#d93025);color:var(--on-primary,#fff)!important;font-size:18px!important}
    [data-app-header="shared"] .app-subtitle{font-size:12px;color:#667085;margin:4px 0 0}
    :where([data-app-header="shared"]) button{min-height:34px;border-radius:8px;padding:8px 11px;font-family:inherit;font-size:12px;font-weight:600}
    [data-app-header="shared"]>:first-child i{color:var(--primary-readable,var(--primary,#3b6ef6));font-size:24px;margin-right:10px}
    [data-app-header="shared"] .app-heading>i{margin-right:0}
    .app-header-tools{display:flex;align-items:center;gap:8px;margin-left:auto;min-width:0;flex-wrap:wrap}
    .app-tabs,[data-app-tab-row]{display:flex;align-items:center;gap:4px;max-width:100%;overflow-x:auto}.app-header-tools>.app-tabs{padding:3px;border:1px solid var(--border,#dadce0);border-radius:10px;background:var(--panel,#fff);gap:2px;scrollbar-width:thin}.app-header-tools>button{display:inline-flex;align-items:center;justify-content:center;min-width:36px;border:1px solid var(--border,#dadce0);background:var(--panel,#fff);color:var(--muted,#5f6368);cursor:pointer}.app-header-tools>button:hover{color:var(--primary-readable,var(--primary,#d93025));border-color:var(--primary,#d93025)}
    [data-app-header="shared"] .app-tabs button,.app-tabs button{border:0;background:transparent;padding:8px 10px;border-radius:7px;white-space:nowrap;color:var(--muted,#5f6368);font-family:inherit;font-size:12px;font-weight:600;line-height:1.3;cursor:pointer}
    [data-app-header="shared"] .app-tabs button[aria-current=page],.app-tabs button[aria-current=page]{color:var(--primary-readable,var(--primary,#245cc5));background:color-mix(in srgb,var(--primary,#245cc5) 9%,var(--fm-surface,#fff))}
    .app-tabs button:focus-visible{outline:2px solid var(--primary,#245cc5);outline-offset:2px}
    /* FM-550: the shared app tab strip, a full-width row of icon + label tabs like the project view's. When the full
       labels do not fit it uses each tab's short label, then icons only; a narrow strip gives every tab an equal
       column with its label under the icon. */
    app-tab-strip.app-tabstrip{box-sizing:border-box;display:flex;align-items:stretch;flex:none;width:100%;min-width:0;max-width:100%;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;background:var(--panel,#fff);border-top:1px solid var(--fm-border,#e4e7ec);border-bottom:1px solid var(--fm-border,#e4e7ec)}
    app-tab-strip.app-tabstrip::-webkit-scrollbar{display:none}
    app-tab-strip.app-tabstrip>button{box-sizing:border-box;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-width:0;min-height:46px;margin:0;padding:10px 16px;border:0;border-right:1px solid rgba(15,23,42,.10);border-radius:0;background:transparent;box-shadow:none;color:var(--fm-text-2,#475467);font-family:inherit;font-size:12px;font-weight:650;line-height:1.2;white-space:nowrap;cursor:pointer;transition:background .16s ease,color .16s ease}
    app-tab-strip.app-tabstrip>button:hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text,#101828);border-color:rgba(15,23,42,.10)}
    app-tab-strip.app-tabstrip>button[aria-current=page]{background:transparent;color:var(--primary-readable,var(--primary,#d93025));box-shadow:inset 0 -3px 0 var(--primary,#d93025)}
    app-tab-strip.app-tabstrip>button:focus-visible{outline:2px solid var(--primary,#245cc5);outline-offset:-2px}
    app-tab-strip.app-tabstrip>button>i{flex:none;font-size:13px;margin:0}
    app-tab-strip .app-tab-label{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis}
    app-tab-strip .app-tab-short{display:none}
    app-tab-strip[data-fit=short] .app-tab-label:has(>.app-tab-short)>.app-tab-long{display:none}
    app-tab-strip[data-fit=short] .app-tab-short{display:inline}
    app-tab-strip.app-tabstrip[data-fit=icons]>button:has(>i){gap:0;min-width:44px;padding:0 13px}
    app-tab-strip[data-fit=icons]>button:has(>i) .app-tab-label{display:none}
    app-tab-strip.app-tabstrip[data-fit=icons]>button>i{font-size:15px}
    app-tab-strip.app-tabstrip[data-stacked]>button{flex:1 1 0;flex-direction:column;gap:4px;min-height:52px;padding:7px 4px 6px;font-size:11px}
    app-tab-strip.app-tabstrip[data-stacked]>button>i{font-size:15px}
    app-tab-strip.app-tabstrip[data-stacked]>button:last-child{border-right:0}
    app-tab-strip.app-tabstrip[data-stacked] .app-tab-label{max-width:100%}
    app-tab-strip.app-tabstrip[data-measure]{flex:none!important;width:max-content!important;max-width:none!important;overflow:visible!important}
    /* GP-63: in a header the strip takes the room beside the title. On a desktop every strip is a segmented
       control like My Projects' and My Contacts' views (right-aligned in a header); on a phone it stays the
       full-width row under the title. */
    [data-app-header="shared"]>.app-header-strip{display:flex;flex:1 1 0;min-width:0}
    [data-app-header="shared"]>.app-header-strip:not(:has(>app-tab-strip,>*>app-tab-strip)){display:none}
    [data-app-header="shared"]>.app-header-strip>*{flex:1 1 auto;min-width:0}
    [data-app-header="shared"]>.app-header-strip+.app-header-tools:empty{display:none}
    @media(min-width:801px){
      app-tab-strip.app-tabstrip{align-items:center;background:transparent;border:0}
      app-tab-strip.app-tabstrip>button{min-height:38px;padding:0 12px;gap:8px;border:1px solid var(--fm-border-strong,#d0d5dd);border-width:1px 0 1px 1px;border-left-color:var(--fm-border,#eaecf0);background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085);font-size:12px;font-weight:900}
      app-tab-strip.app-tabstrip>button:first-child{border-left-color:var(--fm-border-strong,#d0d5dd);border-radius:10px 0 0 10px}
      app-tab-strip.app-tabstrip>button:last-child{border-right-width:1px;border-radius:0 10px 10px 0}
      app-tab-strip.app-tabstrip>button:only-child{border-radius:10px}
      app-tab-strip.app-tabstrip>button:hover{background:var(--fm-surface-2,#f8fafc);color:var(--fm-text-2,#344054);border-color:var(--fm-border-strong,#d0d5dd) var(--fm-border-strong,#d0d5dd) var(--fm-border-strong,#d0d5dd) var(--fm-border,#eaecf0)}
      app-tab-strip.app-tabstrip>button:first-child:hover{border-left-color:var(--fm-border-strong,#d0d5dd)}
      app-tab-strip.app-tabstrip>button[aria-current=page]{background:var(--fm-surface,#fff) linear-gradient(rgba(var(--primary-rgb,217,48,37),.1),rgba(var(--primary-rgb,217,48,37),.1));color:var(--primary-readable,var(--primary,#d93025));box-shadow:none}
      app-tab-strip.app-tabstrip[data-fit=icons]>button:has(>i){min-width:40px;padding:0 12px}
      app-tab-strip.app-tabstrip[data-fit=icons]>button>i{font-size:14px}
      .app-header-strip app-tab-strip.app-tabstrip>button:first-child{margin-left:auto}
    }
    @media(max-width:800px){[data-app-header="shared"]>.app-header-strip{order:1;flex:0 0 calc(100% + 28px);margin:2px -14px -14px}}
    [data-app-tab-row]{padding:10px 22px;border-bottom:1px solid #e7eaf0;background:white;flex:none}
    @media(max-width:800px){[data-app-header="shared"]{padding:14px!important;gap:12px!important}.app-header-tools{width:100%;margin:0;flex-wrap:nowrap}.app-header-tools .app-tabs{flex:1;min-width:0}.app-header-tools:not(:has(>.app-tabs)){width:auto;margin-left:auto}[data-app-header="shared"] :is(h1,h2,strong){font-size:20px!important}}
      :where(app-slot){display:flex;align-items:center;gap:var(--fm-slot-gap,8px);min-width:0;flex-wrap:nowrap}
      :where(app-slot.fm-slot > *){flex:none}
      :where(app-slot.fm-slot-fills){container-type:inline-size;width:100%}
      :where(app-slot .fm-slot-item){display:inline-flex;align-items:center;justify-content:center;gap:7px;box-sizing:border-box;min-height:var(--fm-slot-h,34px);min-width:36px;padding:0 var(--fm-slot-px,11px);border:var(--fm-slot-bw,1px) solid var(--fm-slot-default-bd,var(--border,#dadce0));border-radius:var(--fm-slot-r,8px);background:var(--fm-slot-default-bg,var(--panel,#fff));color:var(--fm-slot-default-fg,var(--muted,#5f6368));font:inherit;font-size:var(--fm-slot-fs,12px);font-weight:var(--fm-slot-fw,600);white-space:nowrap;cursor:pointer}
      :where(app-slot .fm-slot-item>i){font-size:var(--fm-slot-icon,13px)}
      :where(app-slot .fm-slot-item:hover){color:var(--primary-readable,var(--primary,#d93025));border-color:var(--primary,#d93025)}
      :where(app-slot .fm-slot-item[data-emphasis=primary]){background:var(--fm-slot-primary-bg,var(--primary,#d93025));border-color:var(--fm-slot-primary-bd,var(--primary,#d93025));color:var(--fm-slot-primary-fg,var(--on-primary,#fff))}
      :where(app-slot .fm-slot-item[data-emphasis=quiet]){border-color:var(--fm-slot-quiet-bd,transparent);background:var(--fm-slot-quiet-bg,transparent);color:var(--fm-slot-quiet-fg,#667085)}
      :where(app-slot .fm-slot-item[data-emphasis=danger]){border-color:var(--fm-slot-danger-bd,#fda29b);background:var(--fm-slot-danger-bg,#fff);color:var(--fm-slot-danger-fg,#b42318)}
      :where(app-slot .fm-slot-item[aria-pressed=true]){border-color:var(--fm-slot-active-bd,#d0d5dd);background:var(--fm-slot-active-bg,color-mix(in srgb,var(--primary,#d93025) 10%,#fff));color:var(--fm-slot-active-fg,var(--primary-readable,var(--primary,#d93025)))}
      :where(app-slot .fm-slot-item[data-state=done]){border-color:var(--fm-slot-done-bd,#abefc6);background:var(--fm-slot-done-bg,#ecfdf3);color:var(--fm-slot-done-fg,#079455)}
      :where(app-slot .fm-slot-item[aria-disabled=true]){opacity:.55;cursor:not-allowed}
      :where(app-slot .fm-slot-item[aria-busy=true])::after{content:"";width:10px;height:10px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:fm-slot-spin .8s linear infinite}
      @keyframes fm-slot-spin{to{transform:rotate(360deg)}}
      :where(app-slot .fm-slot-segmented,app-slot .fm-slot-filter){display:inline-flex;padding:3px;gap:2px;border:1px solid var(--border,#dadce0);border-radius:10px;background:var(--panel,#fff)}
      :where(app-slot .fm-slot-filter){padding:0;border:0;background:transparent;gap:6px}
      :where(app-slot .fm-slot-option){display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;padding:8px 10px;border-radius:7px;color:var(--muted,#5f6368);font:inherit;font-size:var(--fm-slot-fs,12px);font-weight:var(--fm-slot-fw,600);white-space:nowrap;cursor:pointer}
      :where(app-slot .fm-slot-option[aria-pressed=true]){color:var(--primary-readable,var(--primary,#245cc5));background:color-mix(in srgb,var(--primary,#245cc5) 9%,white)}
      :where(app-slot .fm-slot-chip){display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:0 10px;border:1px solid var(--border,#d0d5dd);border-radius:999px;background:var(--panel,#fff);color:#475467;font:inherit;font-size:11px;font-weight:700;white-space:nowrap;cursor:pointer}
      :where(app-slot .fm-slot-chip[aria-pressed=true]){border-color:var(--primary,#d93025);color:var(--primary-readable,var(--primary,#d93025));background:color-mix(in srgb,var(--primary,#d93025) 9%,white)}
      :where(app-slot .fm-slot-count){min-width:16px;padding:0 5px;border-radius:999px;background:#f2f4f7;color:#344054;font-size:10px;line-height:16px;text-align:center}
      :where(app-slot select.fm-slot-item,app-slot .fm-slot-date){font:inherit;font-size:var(--fm-slot-fs,12px);min-height:var(--fm-slot-h,34px);padding:0 10px;border:1px solid var(--border,#d0d5dd);border-radius:var(--fm-slot-r,8px);background:var(--panel,#fff);color:#344054}
      :where(app-slot .fm-slot-date_range){display:inline-flex;align-items:center;gap:6px;cursor:default;padding:0;border:0;background:transparent}
      :where(app-slot .fm-slot-status){display:inline-flex;align-items:center;gap:6px;color:#667085;font-size:var(--fm-slot-fs,12px);font-weight:var(--fm-slot-fw,600);white-space:nowrap;cursor:default;border:0;background:transparent;padding:0}
      :where(app-slot[data-fit=icons] :is(i ~ .fm-slot-label,.fm-slot-label:has(~ i)),app-slot [data-slot-show=icon] :is(i ~ .fm-slot-label,.fm-slot-label:has(~ i))){display:none}
      :where(app-slot :is(button,input,select):focus-visible){outline:2px solid var(--primary,#245cc5);outline-offset:2px}
      :where(app-slot .fm-slot-menu-wrap){position:relative}
      :where(.fm-slot-popup,.fm-slot-popover-panel){position:absolute;right:0;top:calc(100% + 6px);z-index:50;min-width:200px;max-height:min(60vh,420px);overflow:auto;padding:6px;border:1px solid var(--fm-border,#e4e7ec);border-radius:12px;background:var(--fm-elevated,#fff);box-shadow:0 14px 34px rgba(15,23,42,.16)}
      @media (prefers-reduced-motion:no-preference){:where(.fm-slot-popup,.fm-slot-popover-panel){transform-origin:100% 0;animation:fm-slot-popup .14s cubic-bezier(.2,.8,.2,1)}@keyframes fm-slot-popup{from{opacity:0;transform:translateY(-4px) scale(.98)}}}
      :where(.fm-slot-popover-panel){padding:12px;min-width:240px}
      .fm-slot-shown{width:min(430px,calc(100vw - 32px));max-height:min(620px,70vh);padding:8px;border-radius:16px;box-sizing:border-box;box-shadow:0 24px 70px rgba(15,23,42,.22);background:var(--fm-surface,#fff);border-color:var(--fm-border,#e4e7ec);color:var(--fm-text,#101828);animation:fm-slot-shown-in .16s ease-out}
      @keyframes fm-slot-shown-in{from{opacity:0;transform:translateY(-6px)}}@keyframes fm-slot-shown-up{from{transform:translateY(100%)}}
      .fm-slot-shown button{font:inherit;cursor:pointer}.fm-slot-shown button:focus-visible{outline:2px solid var(--primary,#245cc5);outline-offset:1px}
      .fm-slot-shown-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 8px 10px 10px}.fm-slot-shown-head strong{font-size:15px}.fm-slot-shown-head button{width:32px;height:32px;border:0;border-radius:9px;background:var(--fm-surface-2,#f2f4f7);color:var(--fm-text-2,#475467)}
      .fm-slot-shown section{padding:12px 10px;border-top:1px solid var(--fm-border,#f2f4f7)}
      .fm-slot-shown-label{display:flex;align-items:center;gap:7px;margin-bottom:9px;color:var(--fm-text-2,#344054);font-size:12px}.fm-slot-shown-label>i{width:20px;text-align:center;color:var(--fm-text-3,#667085)}.fm-slot-shown-label em{font-size:10px;font-style:normal;font-weight:800;color:var(--fm-text-3,#98a2b3)}.fm-slot-shown-label button{margin-left:auto;border:0;background:transparent;padding:4px;font-size:11px;font-weight:800;color:var(--primary-readable,var(--primary,#d93025))}
      .fm-slot-shown-options{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
      .fm-slot-shown-option{min-width:0;height:38px;display:grid;grid-template-columns:18px 18px minmax(0,1fr) auto;align-items:center;gap:7px;padding:0 9px;border:1px solid var(--fm-border,#e4e7ec);border-radius:10px;background:var(--fm-surface,#fff);color:var(--fm-text-2,#475467);text-align:left;font-size:11px!important;font-weight:700!important;transition:background-color .12s ease,border-color .12s ease}
      .fm-slot-shown-option>span:nth-of-type(2){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fm-slot-shown-option small{font-size:10px;color:var(--fm-text-3,#98a2b3)}
      .fm-slot-shown-option[aria-pressed=true]{border-color:rgba(var(--primary-rgb,217,48,37),.28);background:rgba(var(--primary-rgb,217,48,37),.06);color:var(--fm-text,#101828)}
      .fm-slot-shown-check{width:16px;height:16px;display:flex;align-items:center;justify-content:center;border:1px solid var(--fm-border-strong,#d0d5dd);border-radius:5px;box-sizing:border-box}.fm-slot-shown-check i{font-size:8px;opacity:0}.fm-slot-shown-option[aria-pressed=true] .fm-slot-shown-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}.fm-slot-shown-option[aria-pressed=true] .fm-slot-shown-check i{opacity:1}
      @media(max-width:700px){.fm-slot-shown{position:fixed;inset:auto 0 0;width:auto;max-height:78vh;border-width:0;border-radius:20px 20px 0 0;padding:6px 10px calc(12px + env(safe-area-inset-bottom));z-index:2147483000;box-shadow:0 0 0 100vmax rgba(15,23,42,.35);overscroll-behavior:contain;animation:fm-slot-shown-up .26s cubic-bezier(.2,.8,.2,1)}.fm-slot-shown-options{grid-template-columns:1fr;gap:0}.fm-slot-shown-option{height:48px;border-color:transparent;font-size:14px!important}.fm-slot-shown-option[aria-pressed=true]{border-color:transparent;background:transparent}.fm-slot-shown-option small{font-size:12px}}
      @media(prefers-reduced-motion:reduce){.fm-slot-shown{animation:none}}
      :where(.fm-slot-menuitem){display:flex;width:100%;align-items:center;gap:10px;min-height:34px;padding:8px 10px;border:0;border-radius:8px;background:transparent;font:inherit;font-size:13px;text-align:left;color:var(--fm-text,#101828);cursor:pointer}
      :where(.fm-slot-menuitem>i:first-child){flex:none;width:17px;text-align:center;color:var(--fm-text-3,#667085)}
      :where(.fm-slot-menuitem[data-emphasis=danger]>i:first-child){color:inherit}
      :where(.fm-slot-menuitem:hover,.fm-slot-menuitem:focus-visible){background:var(--fm-hover,#f2f4f7);outline:none}
      :where(.fm-slot-menuitem[data-emphasis=danger]){color:var(--fm-danger,#b42318)}
      :where(app-slot [data-slot-hidden]){opacity:.4}:where(app-slot [data-slot-show="overflow"]){outline:1px dashed #98a2b3;outline-offset:2px}app-slot :is([data-slot-overflowed],[data-slot-show="hidden"])[hidden]{display:none!important}
      :where(.fm-slot-badge){min-width:16px;padding:0 5px;border-radius:999px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:10px;line-height:16px}
      :where(.fm-slot-badge[data-badge=dot]){min-width:0;width:8px;height:8px;padding:0}
      :where(.fm-slot-test-pill){display:inline-flex;align-items:center;margin-left:6px;padding:0 6px;height:16px;border-radius:999px;border:1px dashed currentColor;font-size:10px;font-weight:600;letter-spacing:.02em;line-height:1;opacity:.85;text-transform:uppercase}
      :where([data-slot-test]){outline:1px dashed color-mix(in srgb,currentColor 45%,transparent);outline-offset:2px}
      :where(.fm-slot-badge[data-badge=pill]){background:color-mix(in srgb,var(--primary,#d93025) 12%,white);color:var(--primary-readable,var(--primary,#d93025))}
      @media (pointer:coarse){:where(app-slot .fm-slot-item,app-slot .fm-slot-option,app-slot .fm-slot-chip,.fm-slot-menuitem){min-height:44px}}
      @media (prefers-reduced-motion:reduce){:where(app-slot *){transition:none!important}}
    `;
    doc.head.appendChild(style);
  }
  function restyle(){
    if (style && !style.isConnected) doc.head.appendChild(style);
    if (lookStyle && !lookStyle.isConnected) doc.head.appendChild(lookStyle);
  }

  /** The ids this page registered (tests check them against public/v1/platform/slots/handlers.ts). */
  const registered = () => ({ handlers: [...handlers.keys()].sort(), controls: [...controls.keys()].sort(), sources: [...sources.keys()].sort() });
  root.AppSlots = { handler, control, source, shown, invalidate, restyle, adopt, legacy, mount, header, items, has, load, reload, receive, ready, text, registered, isTest, testDraft, performAction, runViewer,
    chrome: Object.freeze({ headerHtml, tabStripHtml, fitStrip: (strip) => fitStrip(strip, true) }), declaration: (id) => data.declarations.get(id) || null, get version(){ return data.version; } };
  root.addEventListener?.('fm:platform-session:updated', () => { if (orgId() && orgId() !== data.org) { loading = null; void load(); } });
  void load();
})(typeof window !== 'undefined' ? window : globalThis);
