/* Slots: every row of buttons is data (docs/architecture/slots.md). One library draws every declared slot from its
   defaults (config library `slot_defaults`), the library overlay (`slot_overlay`) and the organization's overlay,
   resolved by the same `resolveSlot` the server runs (slot-resolve.js, generated). Apps register handlers, controls
   and sources by id and mount slots; they never hand-build a row of buttons or add click delegation for one.
   Who sees an item is App experience (roles, groups, departments, device) through `when`, never a permission. */
(function(root){
  'use strict';
  if (root.AppSlots) return;
  const doc = root.document;
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const devWarn = (...args) => { if (/(^|\.)dev\.|localhost|127\.0\.0\.1|\.test$/.test(root.location?.hostname || '')) root.console?.warn?.('[AppSlots]', ...args); };

  const data = { declarations: new Map(), defaults: {}, library: {}, overlays: {}, version: '', org: '', loaded: false };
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
    data.loaded = true;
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
  /** True when the slot is declared and its defaults are here: an app may mount it now. */
  function has(slotId){ return data.loaded && data.declarations.has(slotId) && Array.isArray(data.defaults[slotId]); }

  function resolveItems(declaration, context, options = {}){
    const resolver = root.FirstMateSlotResolve;
    if (!resolver || !declaration) return [];
    const sourceItems = (declaration.sources || []).map((id) => {
      const source = sources.get(id);
      if (!source) { devWarn(`source ${id} is not registered`); return []; }
      try { return Array.isArray(source(context)) ? source(context) : []; } catch (error) { devWarn(`source ${id} failed`, error); return []; }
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
  function handler(id, definition){ handlers.set(String(id), definition || {}); instances.forEach((instance) => instance.render()); }
  function control(id, definition){ controls.set(String(id), definition || {}); instances.forEach((instance) => instance.render()); }
  function source(id, fn){ sources.set(String(id), fn); instances.forEach((instance) => instance.render()); }

  // ---- drawing --------------------------------------------------------------------------------------------------
  function setAttributes(el, attributes){
    for (const [name, value] of Object.entries(attributes || {})) {
      if (value === false || value == null) el.removeAttribute(name);
      else el.setAttribute(name, value === true ? '' : String(value));
    }
  }
  function iconHtml(icon){ return icon ? `<i class="fas ${esc(icon)}" aria-hidden="true"></i>` : ''; }
  function labelHtml(label, declaration){
    const legacy = declaration.legacy?.label_class;
    return `<span class="${esc(legacy || 'fm-slot-label')}">${esc(label)}</span>`;
  }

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
    fullContext(){ return merge(commonContext(this.declaration), this.context); }
    target(){ return `slot:${this.declaration.id}`; }
    // Hidden items are drawn (faded) while editing; edit mode's Preview draws the page as it will be.
    editing(){ return !!root.FirstMateEditables?.active && !root.FirstMateEditables?.previewing; }
    resolve(draft){
      const editables = root.FirstMateEditables;
      const pending = draft !== undefined ? draft : (editables?.draftFor?.(this.target()) || null);
      return resolveItems(this.declaration, this.fullContext(), { draft: pending, includeHidden: this.editing() });
    }
    update(patch = {}){ merge(this.context, patch); this.render(); return this; }
    render(draft){
      if (!this.el.isConnected && this.rendered) { this.destroy(); return; }
      const context = this.fullContext();
      const items = this.resolve(draft);
      this.items = items;
      const keep = new Set();
      let previous = null;
      for (const item of items) {
        const node = this.draw(item, context);
        if (!node) continue;
        keep.add(item.id);
        const expected = previous ? previous.nextSibling : this.el.firstChild;
        if (expected !== node) this.el.insertBefore(node, expected);
        previous = node;
      }
      for (const [id, node] of this.nodes) if (!keep.has(id)) { node.remove(); this.nodes.delete(id); }
      this.rendered = true;
      this.editable?.changed?.();
      this.scheduleFit();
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
      let state = {};
      try { state = stateCode?.state ? (stateCode.state(context, item) || {}) : {}; } catch (error) { devWarn(`state of ${stateId} failed`, error); }
      if (state.hidden === true && !this.editing()) { const old = this.nodes.get(item.id); old?.remove(); this.nodes.delete(item.id); return null; }
      const signature = JSON.stringify([item, state, this.editing()]);
      const existing = this.nodes.get(item.id);
      if (item.kind === 'control') {
        const definition = controls.get(item.control);
        if (existing) { definition.update?.(existing, context, item); return existing; }
        const element = definition.render(context, item);
        element.dataset.slotItem = item.id; element.dataset.fmSlotItem = item.id;
        this.nodes.set(item.id, element);
        return element;
      }
      if (existing && existing.__slotSignature === signature) return existing;
      const node = this.build(item, context, state, code);
      node.__slotSignature = signature;
      if (existing) {
        // Keep focus on the same button when an item redraws.
        const focused = existing.contains(doc.activeElement) ? doc.activeElement : null;
        const focusKey = focused?.dataset?.slotOption || (focused?.dataset?.slotItem ? '' : null);
        existing.replaceWith(node);
        if (focused) (focusKey ? node.querySelector(`[data-slot-option="${CSS.escape(focusKey)}"]`) : (node.matches('[data-slot-item]') ? node : node.querySelector('[data-slot-item]')))?.focus({ preventScroll: true });
      }
      this.nodes.set(item.id, node);
      // A new element for the item (first draw or a redraw): the handler puts back what it owns there (a panel).
      try { code?.mounted?.(node, context, item); } catch (error) { devWarn(`mounted of ${handlerId} failed`, error); }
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
        if (item.kind === 'menu') { button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false'); }
        button.innerHTML = `${iconHtml(item.icon)}${labelHtml(label, declaration)}${state.badge != null && state.badge !== '' ? `<span class="fm-slot-badge">${esc(state.badge)}</span>` : ''}`;
        element = button;
        const wrapper = legacy.item_wrappers?.[item.id];
        if (wrapper || item.kind === 'menu') {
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
      if (item.hidden) element.dataset.slotHidden = '';
      if (item.origin) element.dataset.slotOrigin = item.origin;
      return element;
    }
    itemById(id){ return this.items.find((item) => item.id === id) || null; }
    element(id){ return this.nodes.get(id) || null; }

    // -- fitting: by the slot's own width, never the screen (layout by available space) --
    observe(){
      if (typeof ResizeObserver !== 'function') return;
      this.resize = new ResizeObserver(() => this.scheduleFit());
      this.resize.observe(this.el);
      if (this.el.parentElement) this.resize.observe(this.el.parentElement);
    }
    scheduleFit(){
      if (this.declaration.overflow === 'none' || this.fitFrame) return;
      this.fitFrame = root.requestAnimationFrame(() => { this.fitFrame = 0; this.fit(); });
    }
    fit(){
      const el = this.el;
      if (!el.isConnected) return;
      el.querySelector(':scope > .fm-slot-more')?.remove();
      for (const node of this.nodes.values()) {
        if (node.dataset.slotOverflowed == null) continue;
        node.hidden = false;
        delete node.dataset.slotOverflowed;
      }
      el.dataset.fit = 'full';
      const tooWide = () => el.scrollWidth > el.clientWidth + 1;
      const tooltips = (on) => el.querySelectorAll('[data-slot-item],[data-slot-option]').forEach((button) => {
        if (button.tagName !== 'BUTTON') return;
        if (on) { if (!button.hasAttribute('data-fm-tooltip')) { button.setAttribute('data-fm-tooltip', button.getAttribute('aria-label') || ''); button.dataset.slotTip = ''; } }
        else if (button.dataset.slotTip != null) { button.removeAttribute('data-fm-tooltip'); delete button.dataset.slotTip; }
      });
      tooltips(false);
      if (!tooWide()) return;
      el.dataset.fit = 'icons';
      tooltips(true);
      if (!tooWide() || this.declaration.overflow !== 'more_menu') return;
      // Into a trailing More menu, from the end of the actions: never Settings, a primary item or a segmented group.
      const movable = this.items.filter((item) => item.group !== 'settings' && item.emphasis !== 'primary' && item.kind !== 'segmented' && item.kind !== 'control' && this.nodes.get(item.id)).reverse();
      const moved = [];
      const more = doc.createElement('div');
      more.className = 'fm-slot-menu-wrap fm-slot-more';
      more.innerHTML = `<button type="button" class="fm-slot-item fm-slot-button" data-slot-more aria-haspopup="menu" aria-expanded="false" aria-label="${esc(text({ key:'platform.slot_more', fallback:'More' }))}" data-fm-tooltip="${esc(text({ key:'platform.slot_more', fallback:'More' }))}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>`;
      const settings = [...this.nodes.entries()].find(([id]) => this.itemById(id)?.group === 'settings')?.[1] || null;
      el.insertBefore(more, settings);
      for (const item of movable) {
        if (!tooWide()) break;
        const node = this.nodes.get(item.id);
        const focused = node.contains(doc.activeElement);
        node.hidden = true; node.dataset.slotOverflowed = '';
        moved.unshift(item);
        if (focused) more.querySelector('button').focus({ preventScroll: true });
      }
      if (!moved.length) more.remove();
      this.overflowed = moved;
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
          id: item.id, label: text(item.label), icon: item.icon || '', emphasis: item.emphasis || 'default', hidden: item.hidden === true,
          origin: item.origin, group: item.group, priority: item.priority, kind: item.kind, action: item.action || null,
          locked: item.group === 'settings' || item.origin === 'code'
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
      if (context.project?.id) source.project_id = String(context.project.id);
      if (context.contact?.id) source.contact_id = String(context.contact.id);
      if (!root.FirstMateFlows?.open) { devWarn('the flow library is not on this page'); return; }
      return root.FirstMateFlows.open(action.flow_id, { source, label: text(item.label), surface: action.surface || 'modal', input: template(action.input, context) });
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

  // ---- menus: Enter, Space, ArrowDown open; arrows, Home, End, type-ahead move; Escape closes to the button --------
  let openMenuState = null;
  function closeMenu(focusButton){
    if (!openMenuState) return;
    const { popup, button } = openMenuState;
    openMenuState = null;
    popup.remove();
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus({ preventScroll: true });
  }
  function openMenu(instance, item, button, entries){
    if (openMenuState?.button === button) { closeMenu(true); return; }
    closeMenu(false);
    const context = instance.fullContext();
    const menuItems = entries || item?.items || [];
    const popup = doc.createElement('div');
    popup.className = 'fm-slot-popup';
    popup.setAttribute('role', 'menu');
    popup.setAttribute('aria-label', button.getAttribute('aria-label') || '');
    popup.innerHTML = menuItems.map((entry) => `<button type="button" role="menuitem" class="fm-slot-menuitem" data-slot-menuitem="${esc(entry.id)}"${entry.emphasis && entry.emphasis !== 'default' ? ` data-emphasis="${esc(entry.emphasis)}"` : ''}>${iconHtml(entry.icon)}<span>${esc(text(entry.label))}</span></button>`).join('');
    button.parentElement.appendChild(popup);
    button.setAttribute('aria-expanded', 'true');
    openMenuState = { popup, button, instance, entries: menuItems, context };
    popup.querySelector('[role=menuitem]')?.focus({ preventScroll: true });
  }
  function moreMenu(instance, button){
    const entries = instance.overflowed || [];
    openMenu(instance, null, button, entries);
  }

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
    const optionEl = target.closest('[data-slot-option]');
    if (item.kind === 'segmented') {
      if (!optionEl) return;
      const option = (item.options || []).find((entry) => entry.id === optionEl.dataset.slotOption);
      if (option) void run(instance, item, event, option);
      return;
    }
    if (item.kind === 'menu' && item.action?.type !== 'handler') { openMenu(instance, item, itemEl); return; }
    void run(instance, item, event);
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
      if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
      else if (event.key === 'ArrowDown') go(at + 1);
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

  // ---- mounting -------------------------------------------------------------------------------------------------
  if (root.customElements && !customElements.get('app-slot')) customElements.define('app-slot', class extends HTMLElement {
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
  function items(slotId, context = {}){
    const declaration = data.declarations.get(slotId);
    return declaration ? resolveItems(declaration, merge(commonContext(declaration), context)) : [];
  }

  // Zero specificity, so an app's legacy classes win while they exist (slots.md, "Keeping today's exact look").
  const style = doc?.createElement('style');
  if (style) {
    style.dataset.appSlots = '';
    style.textContent = `
      :where(app-slot){display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:nowrap}
      :where(app-slot.fm-slot > *){flex:none}
      :where(app-slot.fm-slot-fills){container-type:inline-size;width:100%}
      :where(app-slot .fm-slot-item){display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:34px;min-width:36px;padding:8px 11px;border:1px solid var(--border,#dadce0);border-radius:8px;background:var(--panel,#fff);color:var(--muted,#5f6368);font:inherit;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer}
      :where(app-slot .fm-slot-item:hover){color:var(--primary-readable,var(--primary,#d93025));border-color:var(--primary,#d93025)}
      :where(app-slot .fm-slot-item[data-emphasis=primary]){background:var(--primary,#d93025);border-color:var(--primary,#d93025);color:var(--on-primary,#fff)}
      :where(app-slot .fm-slot-item[data-emphasis=quiet]){border-color:transparent;background:transparent}
      :where(app-slot .fm-slot-item[aria-disabled=true]){opacity:.55;cursor:not-allowed}
      :where(app-slot .fm-slot-segmented){display:inline-flex;padding:3px;gap:2px;border:1px solid var(--border,#dadce0);border-radius:10px;background:var(--panel,#fff)}
      :where(app-slot .fm-slot-option){display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;padding:8px 10px;border-radius:7px;color:var(--muted,#5f6368);font:inherit;font-size:12px;font-weight:600;white-space:nowrap;cursor:pointer}
      :where(app-slot .fm-slot-option[aria-pressed=true]){color:var(--primary-readable,var(--primary,#245cc5));background:color-mix(in srgb,var(--primary,#245cc5) 9%,white)}
      :where(app-slot[data-fit=icons] .fm-slot-label){display:none}
      :where(app-slot :is(button,input):focus-visible){outline:2px solid var(--primary,#245cc5);outline-offset:2px}
      :where(app-slot .fm-slot-menu-wrap){position:relative}
      :where(.fm-slot-popup){position:absolute;right:0;top:calc(100% + 6px);z-index:50;min-width:200px;max-height:min(60vh,420px);overflow:auto;padding:6px;border:1px solid #e4e7ec;border-radius:12px;background:#fff;box-shadow:0 14px 34px rgba(15,23,42,.16)}
      :where(.fm-slot-menuitem){display:flex;width:100%;align-items:center;gap:10px;min-height:34px;padding:8px 10px;border:0;border-radius:8px;background:transparent;font:inherit;font-size:13px;text-align:left;color:#101828;cursor:pointer}
      :where(.fm-slot-menuitem:hover,.fm-slot-menuitem:focus-visible){background:#f2f4f7;outline:none}
      :where(app-slot [data-slot-hidden]){opacity:.4}
      :where(.fm-slot-badge){min-width:16px;padding:0 5px;border-radius:999px;background:var(--primary,#d93025);color:#fff;font-size:10px;line-height:16px}
      @media (pointer:coarse){:where(app-slot .fm-slot-item,app-slot .fm-slot-option,.fm-slot-menuitem){min-height:44px}}
      @media (prefers-reduced-motion:reduce){:where(app-slot *){transition:none!important}}
    `;
    doc.head.appendChild(style);
  }

  /** The ids this page registered (tests check them against public/v1/platform/slots/handlers.ts). */
  const registered = () => ({ handlers: [...handlers.keys()].sort(), controls: [...controls.keys()].sort(), sources: [...sources.keys()].sort() });
  root.AppSlots = { handler, control, source, mount, header, items, has, load, receive, ready, text, registered, declaration: (id) => data.declarations.get(id) || null, get version(){ return data.version; } };
  root.addEventListener?.('fm:platform-session:updated', () => { if (orgId() && orgId() !== data.org) { loading = null; void load(); } });
  void load();
})(typeof window !== 'undefined' ? window : globalThis);
