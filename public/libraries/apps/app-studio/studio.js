/* libraries/apps/app-studio/studio.js
 * App Studio (docs/architecture/app-studio.md, "The Studio"): where an organization builds its own apps.
 * Home lists the apps; an app opens as a workspace of three panes: its conversations, the conversation with the
 * coding assistant, and what is being built (preview, files, history, console, publish, access, settings: panels.js).
 * Everything here is FirstMate's own page; the app being built only ever runs in libraries/app-host's sandboxed frame.
 */
(function () {
  'use strict';
  const root = window;
  const Portal = root.Portal = root.Portal || {};
  const S = root.FirstMateAppStudio = root.FirstMateAppStudio || {};
  const clean = (value) => String(value ?? '').trim();
  const orgId = () => clean(Portal.cfg?.userOrgId || Portal.cfg?.orgId || root.__APP?.userOrgId || root.__APP?.orgId);
  const apiBase = () => new URL((clean(root.PlatformAPI?.baseUrl?.()) || `${location.origin}/v1/platform`).replace(/\/platform\/?$/, '/app-studio'), location.href).href.replace(/\/$/, '');
  const api = (path, options) => root.PlatformAPI.request(`${apiBase()}/organizations/${encodeURIComponent(orgId())}${path}`, options);

  /** Elements from data: children are nodes or text (always inserted as text), props are attributes, `on*` listeners and a few properties. */
  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'style' && typeof value === 'object') { for (const [name, entry] of Object.entries(value)) { if (name.startsWith('--')) node.style.setProperty(name, entry); else node.style[name] = entry; } }
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key === 'title') { node.dataset.fmTooltip = value; node.setAttribute('aria-label', value); }
      else if (key === 'ariaLabel') node.setAttribute('aria-label', value);
      else if (['value', 'checked', 'disabled', 'hidden', 'selected', 'placeholder'].includes(key)) node[key] = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    const add = (child) => { if (child === null || child === undefined || child === false) return; if (Array.isArray(child)) child.forEach(add); else node.append(child instanceof Node ? child : document.createTextNode(String(child))); };
    children.forEach(add);
    return node;
  }
  /** Replace what is inside `node`. Children may be nodes, text, arrays of those, or nothing. */
  function fill(node, ...children) {
    while (node.firstChild) node.firstChild.remove();
    const add = (child) => { if (child === null || child === undefined || child === false) return; if (Array.isArray(child)) child.forEach(add); else node.append(child instanceof Node ? child : document.createTextNode(String(child))); };
    children.forEach(add);
    return node;
  }
  /**
   * GP-398: bring `parent`'s children to `items` without rebuilding what has not changed
   * (docs/architecture/incremental-refresh.md). Each item is { key, sig, build, update }: a child drawn earlier with
   * the same key and sig stays the same node, so its listeners, what is open in it and the pictures it loaded survive.
   * A child whose sig changed (or that has no sig) is patched by update(node) when that returns true, and otherwise
   * built again; children no item names are removed. Returns whether anything changed.
   */
  function reconcile(parent, items) {
    const old = new Map();
    for (const node of parent.children) if (node.__apsKey !== undefined && !old.has(node.__apsKey)) old.set(node.__apsKey, node);
    let changed = false;
    const want = [];
    for (const item of items) {
      if (!item) continue;
      let node = old.get(item.key);
      old.delete(item.key);
      if (node && (item.sig === undefined || node.__apsSig !== item.sig)) {
        if (item.update && item.update(node) === true) { if (item.sig !== undefined) changed = true; }
        else node = null;
      }
      if (!node) { node = item.build(); if (!node) continue; node.__apsKey = item.key; changed = true; }
      node.__apsSig = item.sig;
      want.push(node);
    }
    const keep = new Set(want);
    for (const node of [...parent.childNodes]) if (!keep.has(node)) { node.remove(); changed = true; }
    let cursor = parent.firstChild;
    for (const node of want) {
      if (node === cursor) cursor = cursor.nextSibling;
      else { parent.insertBefore(node, cursor); changed = true; }
    }
    return changed;
  }
  const icon = (name, extra) => h('i', { class: `fas ${name}${extra ? ' ' + extra : ''}`, 'aria-hidden': 'true' });
  const button = (props, ...children) => h('button', { type: 'button', ...props, class: `aps-btn ${props.class || ''}`.trim() }, ...children);
  const spinner = () => h('i', { class: 'aps-spin', role: 'status' });
  const toast = (message, tone) => root.PlatformUI?.showToast?.('App Studio', message, tone === undefined ? 'info' : tone);
  const problem = (error) => clean(error?.data?.message || error?.message) || 'Something went wrong.';
  function ago(value) {
    const time = typeof value === 'number' ? value : Date.parse(value);
    if (!time) return '';
    const seconds = Math.round((Date.now() - time) / 1000);
    if (seconds < 45) return 'just now';
    const units = [['year', 31536000], ['month', 2592000], ['day', 86400], ['hour', 3600], ['minute', 60]];
    const format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
    for (const [unit, size] of units) if (seconds >= size) return format.format(-Math.round(seconds / size), unit);
    return format.format(-seconds, 'second');
  }
  function empty(iconName, title, text, action) { return h('div', { class: 'aps-empty' }, icon(iconName), h('strong', {}, title), text ? h('p', {}, text) : null, action || null); }
  /** A dialog over the page. Returns { close, body, foot }. Escape and the X close it unless `locked`. */
  function dialog(options) {
    const overlay = h('div', { class: 'aps-overlay', role: 'presentation' });
    const body = h('div', { class: 'aps-dialog-body' });
    const foot = h('footer', { class: 'aps-dialog-foot' });
    const previous = document.activeElement;
    function close() { overlay.remove(); document.removeEventListener('keydown', onKey, true); previous?.focus?.(); options.onClose?.(); }
    function onKey(event) { if (event.key === 'Escape' && !options.locked) { event.stopPropagation(); close(); } }
    const heading = h('h2', {}, options.title || '');
    const box = h('div', { class: `aps-dialog${options.narrow ? ' narrow' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': options.title || 'Dialog' },
      h('header', { class: 'aps-dialog-head' }, heading, options.locked ? null : button({ class: 'ghost icon small', title: 'Close', onClick: close }, icon('fa-xmark'))), body, foot);
    overlay.append(box);
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay && !options.locked) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    return { close, body, foot, heading, box };
  }

  const PLACES = [
    { kind: 'portal_tab', label: 'Global app', icon: 'fa-table-columns', text: 'Its own page, opened from the apps menu. You can pin it to the left column like any other app.',
      mock: () => [h('b', { class: 'bar' }), h('b', { class: 'side' }), h('b', { class: 'nav', style: { top: '24px' } }), h('b', { class: 'nav', style: { top: '36px' } }), h('b', { class: 'nav hot', style: { top: '48px' } }), h('b', { class: 'nav', style: { top: '60px' } }), h('b', { class: 'page' }), h('b', { class: 'fill', style: { left: '30%', right: '8%', top: '30px', bottom: '16px' } })] },
    { kind: 'project_view', label: 'Project view', icon: 'fa-folder-open', text: 'A tab inside every project, beside Overview and Photos. It knows which project it is open on.',
      mock: () => [h('b', { class: 'bar' }), h('b', { class: 'win' }), h('b', { class: 'tab', style: { left: '18%' } }), h('b', { class: 'tab', style: { left: '31%' } }), h('b', { class: 'tab hot', style: { left: '44%' } }), h('b', { class: 'tab', style: { left: '57%' } }), h('b', { class: 'pane' })] },
    { kind: 'contact_view', label: 'Contact view', icon: 'fa-address-card', text: 'A tab inside every contact, beside Projects and Photos. It knows which contact it is open on.',
      mock: () => [h('b', { class: 'bar' }), h('b', { class: 'win' }), h('b', { class: 'line', style: { left: '18%', top: '34px', width: '16%' } }), h('b', { class: 'line', style: { left: '18%', top: '44px', width: '12%' } }), h('b', { class: 'line', style: { left: '18%', top: '54px', width: '14%' } }),
        h('b', { class: 'tab', style: { left: '42%' } }), h('b', { class: 'tab hot', style: { left: '55%' } }), h('b', { class: 'fill', style: { left: '42%', right: '18%', top: '42px', bottom: '12px' } })] },
    { kind: 'tray', label: 'Tray', icon: 'fa-inbox', text: 'A panel that opens from a button in the top bar and stays beside whatever else is open, like To Do or the phone.',
      mock: () => [h('b', { class: 'bar' }), h('b', { class: 'dot', style: { right: '26%' } }), h('b', { class: 'dot hot', style: { right: '20%' } }), h('b', { class: 'dot', style: { right: '14%' } }), h('b', { class: 'side' }), h('b', { class: 'page' }), h('b', { class: 'tray' })] }
  ];
  const ICONS = ['fa-cube', 'fa-table-columns', 'fa-list-check', 'fa-chart-line', 'fa-chart-column', 'fa-calendar-days', 'fa-clock', 'fa-address-card', 'fa-users', 'fa-folder-open', 'fa-file-lines', 'fa-image', 'fa-camera', 'fa-location-dot', 'fa-house', 'fa-building',
    'fa-truck', 'fa-hammer', 'fa-screwdriver-wrench', 'fa-box', 'fa-dollar-sign', 'fa-receipt', 'fa-phone', 'fa-comment', 'fa-envelope', 'fa-bell', 'fa-flag', 'fa-star', 'fa-inbox', 'fa-gear', 'fa-magnifying-glass', 'fa-bolt', 'fa-shield', 'fa-clipboard-list', 'fa-tags', 'fa-map'];
  const COLORS = ['#4f46e5', '#2563eb', '#0891b2', '#0f766e', '#15803d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#7c3aed', '#475467'];
  const placeOf = (kind) => PLACES.find((place) => place.kind === kind);

  /** The terms, accepted once by typing a name. Resolves true when accepted. */
  function acceptTerms(disclosure) {
    return new Promise((resolve) => {
      let accepted = false;
      const view = dialog({ title: disclosure.title || 'Before you build', narrow: false, onClose: () => resolve(accepted) });
      const name = h('input', { class: 'aps-input', placeholder: 'Type your full name', ariaLabel: 'Your full name', autocomplete: 'name' });
      const agree = h('input', { type: 'checkbox' });
      const go = button({ class: 'primary', disabled: true, onClick: async () => {
        go.disabled = true;
        try { await api('/studio/disclosure', { method: 'POST', body: { name: name.value } }); accepted = true; view.close(); }
        catch (error) { toast(problem(error), 'error'); refresh(); }
      } }, 'Accept and continue');
      const refresh = () => { go.disabled = !(agree.checked && name.value.trim().length >= 2); };
      name.addEventListener('input', refresh); agree.addEventListener('change', refresh);
      view.body.append(h('div', { class: 'aps-terms', tabindex: '0' }, (disclosure.paragraphs || []).map((paragraph) => h('p', {}, paragraph))),
        h('label', { class: 'aps-check' }, agree, h('span', {}, disclosure.accept || 'I have read this and accept it.')),
        h('div', {}, h('span', { class: 'aps-label' }, 'Your name'), name));
      view.foot.append(button({ class: 'ghost', onClick: view.close }, 'Not now'), go);
      name.focus();
    });
  }

  /** New app: what it is, then where it appears. Resolves the created app, or null. */
  function newAppWizard(state) {
    return new Promise((resolve) => {
      let created = null, step = 0, advanced = false;
      const draft = { title: '', description: '', icon: 'fa-cube', color: COLORS[0], surfaces: ['portal_tab'] };
      const view = dialog({ title: 'New app', onClose: () => resolve(created) });
      const steps = h('div', { class: 'aps-steps' });
      const back = button({ class: 'ghost', onClick: () => { step = 0; draw(); } }, 'Back');
      const next = button({ class: 'primary' });
      view.foot.append(h('div', { class: 'aps-row', style: { alignItems: 'center' } }, steps), h('div', { class: 'aps-row' }, back, next));
      const title = h('input', { class: 'aps-input', placeholder: 'Crew punch list', ariaLabel: 'App name', maxlength: '60', onInput: () => { draft.title = title.value; sync(); } });
      const description = h('textarea', { class: 'aps-textarea', rows: '4', maxlength: '600', placeholder: 'A list on every project where the crew ticks off what is left before we call it done, with a photo for each item.', ariaLabel: 'What the app does', onInput: () => { draft.description = description.value; } });
      const preview = h('span', { class: 'aps-app-icon' });
      function sync() { preview.style.setProperty('--aps-app', draft.color); fill(preview, icon(draft.icon)); next.disabled = step === 0 ? draft.title.trim().length < 2 : !draft.surfaces.length; }
      function drawWhat() {
        const icons = h('div', { class: 'aps-icons', role: 'group', 'aria-label': 'Icon' }, ICONS.map((name) => h('button', { type: 'button', 'aria-pressed': String(draft.icon === name), title: name.replace(/^fa-/, '').replace(/-/g, ' '), onClick: () => { draft.icon = name; drawWhat(); } }, icon(name))));
        const swatches = h('div', { class: 'aps-swatches', role: 'group', 'aria-label': 'Color' }, COLORS.map((color) => h('button', { type: 'button', style: { background: color }, 'aria-pressed': String(draft.color === color), title: color, onClick: () => { draft.color = color; drawWhat(); } })));
        fill(view.body, 
          h('div', { class: 'aps-row' }, preview, h('div', { class: 'grow' }, h('span', { class: 'aps-label' }, 'What is it called?'), title)),
          h('div', {}, h('span', { class: 'aps-label' }, 'What do you want to build?'), description, h('p', { class: 'aps-hint', style: { margin: '6px 0 0' } }, 'Describe it the way you would to a colleague. The assistant starts from this, and you can change anything later.')),
          h('div', {}, h('span', { class: 'aps-label' }, 'Icon'), icons), h('div', {}, h('span', { class: 'aps-label' }, 'Color'), swatches));
        sync();
      }
      function drawWhere() {
        const choose = (kind) => {
          if (advanced) draft.surfaces = draft.surfaces.includes(kind) ? draft.surfaces.filter((entry) => entry !== kind) : [...draft.surfaces, kind];
          else draft.surfaces = [kind];
          drawWhere();
        };
        const more = h('input', { type: 'checkbox', checked: advanced, onChange: () => { advanced = more.checked; if (!advanced) draft.surfaces = draft.surfaces.slice(0, 1); drawWhere(); } });
        fill(view.body, 
          h('div', { class: 'aps-places' }, PLACES.map((place) => h('button', { type: 'button', class: 'aps-place', 'aria-pressed': String(draft.surfaces.includes(place.kind)), onClick: () => choose(place.kind) },
            h('div', { class: 'aps-mock', 'aria-hidden': 'true' }, place.mock()), h('strong', {}, icon(place.icon), place.label, icon('fa-circle-check')), h('span', { class: 'text' }, place.text)))),
          h('label', { class: 'aps-check' }, more, h('span', {}, h('strong', {}, 'Show it in more than one place. '), 'Each place gets its own screen that can look and behave differently. You can add places later too.')));
        sync();
      }
      async function create() {
        next.disabled = true; back.disabled = true;
        fill(next, spinner(), 'Creating');
        try {
          if (!state.studio.disclosure.accepted) {
            if (!(await acceptTerms(state.studio.disclosure))) { draw(); return; }
            state.studio.disclosure.accepted = true;
          }
          const result = await api('/apps', { method: 'POST', body: { details: { title: draft.title.trim(), description: draft.description.trim(), icon: draft.icon, color: draft.color }, surfaces: draft.surfaces } });
          created = { app: result.app, prompt: draft.description.trim() };
          view.close();
        } catch (error) { toast(problem(error), 'error'); back.disabled = false; draw(); }
      }
      function draw() {
        view.heading.textContent = step === 0 ? 'New app' : 'Where should it appear?';
        fill(steps, h('i', { class: 'on' }), h('i', { class: step === 1 ? 'on' : '' }));
        back.hidden = step === 0;
        back.disabled = false;
        fill(next, step === 0 ? 'Next' : 'Create and start building');
        next.onclick = step === 0 ? () => { step = 1; draw(); } : create;
        if (step === 0) { drawWhat(); title.focus(); } else drawWhere();
      }
      draw();
    });
  }

  function statusPill(app) {
    if (app.status === 'archived') return h('span', { class: 'aps-pill off' }, 'Archived');
    if (!app.published_version) return h('span', { class: 'aps-pill draft' }, 'Not published');
    return h('span', { class: 'aps-pill live' }, icon('fa-circle-check'), `Published · version ${app.published_version}`);
  }

  // --- Home
  async function renderHome(state) {
    const host = state.root;
    fill(host, h('div', { class: 'aps-empty' }, spinner()));
    try { state.studio = await api(`/studio${state.showArchived ? '?archived=1' : ''}`); } catch (error) {
      const code = error?.data?.error;
      fill(host, h('div', { class: 'aps' }, code === 'app_build_denied'
        ? empty('fa-lock', 'Building apps needs a permission', 'Ask an administrator to give your role the Build custom apps permission in People › Roles & access.')
        : empty('fa-triangle-exclamation', 'App Studio could not load', problem(error), button({ onClick: () => renderHome(state) }, 'Try again'))));
      return;
    }
    const apps = state.studio.apps || [];
    const start = async () => {
      const made = await newAppWizard(state);
      if (made) openApp(state, made.app.id, { prompt: made.prompt });
    };
    const importApp = () => {
      const input = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onChange: async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          if (!state.studio.disclosure.accepted) { if (!(await acceptTerms(state.studio.disclosure))) return; state.studio.disclosure.accepted = true; }
          const result = await api('/apps/import', { method: 'POST', body: { package: parsed.package || parsed } });
          toast('The app was imported. Check it, then publish it when you are ready.', 'success');
          openApp(state, result.app.id);
        } catch (error) { toast(error instanceof SyntaxError ? 'That file is not an app package.' : problem(error), 'error'); }
      } });
      document.body.append(input); input.click(); setTimeout(() => input.remove(), 60000);
    };
    const header = h('header', { 'data-app-header': 'shared' },
      h('div', { class: 'app-heading' }, icon('fa-cubes'), h('div', {}, h('h1', {}, 'App Studio'), h('p', { class: 'app-subtitle' }, "Build your organization's own apps with an AI coding assistant."))),
      h('div', { class: 'app-header-tools' },
        button({ class: 'ghost', onClick: () => { state.showArchived = !state.showArchived; renderHome(state); } }, icon(state.showArchived ? 'fa-eye-slash' : 'fa-box-archive'), state.showArchived ? 'Hide archived' : 'Show archived'),
        button({ onClick: importApp }, icon('fa-file-import'), 'Import'),
        apps.length ? button({ class: 'primary', onClick: start }, icon('fa-plus'), 'New app') : null));
    const body = h('div', { class: 'aps-home' });
    if (!apps.length) {
      body.append(empty('fa-cubes', 'Build your first app', 'Describe what you need and the assistant writes it. Your app can be its own page, a tab on every project or contact, or a tray in the top bar, and it only ever shows people what they are already allowed to see.',
        button({ class: 'primary', onClick: start }, icon('fa-plus'), 'New app')));
    } else {
      body.append(h('div', { class: 'aps-grid' },
        apps.map((app) => h('button', { type: 'button', class: 'aps-card', onClick: () => openApp(state, app.id) },
          h('div', { class: 'aps-card-top' }, h('span', { class: 'aps-app-icon', style: { '--aps-app': app.color } }, icon(app.icon)), h('div', { style: { minWidth: '0' } }, h('div', { class: 'aps-card-title' }, app.title), statusPill(app))),
          h('div', { class: 'aps-card-text' }, app.description || 'No description yet.'),
          h('div', { class: 'aps-card-foot' }, h('span', {}, `Changed ${ago(app.updated_at)}`), icon('fa-arrow-right')))),
        h('button', { type: 'button', class: 'aps-card new', onClick: start }, icon('fa-plus'), h('strong', {}, 'New app'))));
    }
    fill(host, h('div', { class: 'aps' }, header, body));
  }

  function navigate(state, appId) {
    state.appId = appId || '';
    try { Portal.navigation?.push?.({ tab: 'app_studio', studioApp: appId || null, studioThread: null }, { source: 'app-studio', ownedKeys: ['studioApp', 'studioThread'] }); } catch (_) { /* the route is a convenience */ }
  }
  function openApp(state, appId, options = {}) { state.workspace?.destroy(); navigate(state, appId); state.workspace = workspace(state, appId, options); }
  function goHome(state) { state.workspace?.destroy(); state.workspace = null; navigate(state, ''); void renderHome(state); }

  // --- Workspace
  const LAYOUT_KEY = 'fm.appStudio.layout';
  const readLayout = () => { try { return JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}'); } catch (_) { return {}; } };
  const saveLayout = (layout) => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (_) { /* a preference, not data */ } };

  function workspace(state, appId, options = {}) {
    const ws = { destroyed: false, app: null, threads: [], threadId: '', thread: null, messages: [], turns: [], live: null, models: [], model: '', poll: 0, stops: [], pendingPrompt: clean(options.prompt), changes: new Map() };
    const layout = { threads: 232, side: 0, hideThreads: false, ...readLayout() };
    const top = h('div', { class: 'aps-top' });
    const threadList = h('div', { class: 'aps-thread-list' });
    // The conversations list is a column when there is room for three, and a drawer over the conversation when there is not.
    const threadsToggle = button({ class: 'ghost icon small', title: 'Hide conversations', onClick: () => { layout.hideThreads = shell.dataset.mode === 'three'; saveLayout(layout); applyLayout(); } }, icon('fa-angles-left'));
    const threadsPane = h('aside', { class: 'aps-threads' },
      h('div', { class: 'aps-threads-head' }, h('span', {}, 'Conversations'), h('span', { class: 'aps-threads-tools' }, button({ class: 'ghost icon small', title: 'New conversation', onClick: () => selectThread('') }, icon('fa-plus')), threadsToggle)), threadList);
    const feed = h('div', { class: 'aps-feed' });
    const scroll = h('div', { class: 'aps-scroll' }, feed);
    const input = h('textarea', { rows: '1', placeholder: 'Describe what to build or change', ariaLabel: 'Message the assistant' });
    const modelPick = h('select', { class: 'aps-model', ariaLabel: 'Model' });
    const send = h('button', { type: 'button', class: 'aps-send', title: 'Send', disabled: true }, icon('fa-arrow-up'));
    const composer = h('div', { class: 'aps-composer' }, input, h('div', { class: 'aps-composer-bar' }, modelPick, h('span', { class: 'spacer' }), send));
    const chatTitle = h('span', { class: 't' }, 'New conversation');
    const chatHead = h('div', { class: 'aps-chat-head' },
      button({ class: 'ghost small', title: 'Conversations', onClick: () => setDrawer(work.dataset.threads !== 'open') }, icon('fa-comments'), chatTitle, icon('fa-chevron-down')),
      h('span', { class: 'spacer' }),
      button({ class: 'ghost icon small', title: 'New conversation', onClick: () => selectThread('') }, icon('fa-pen-to-square')));
    const chat = h('section', { class: 'aps-chat' }, chatHead, scroll, composer);
    const side = h('aside', { class: 'aps-side' });
    const dividerA = h('div', { class: 'aps-divider', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Resize conversations' });
    const dividerB = h('div', { class: 'aps-divider', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': 'Resize the app panel' });
    const scrim = h('div', { class: 'aps-scrim', onClick: () => setDrawer(false) });
    const work = h('div', { class: 'aps-work', dataset: { threads: 'closed' } }, threadsPane, dividerA, chat, dividerB, side, scrim);
    // With room for only one pane, this switch (in the top bar) says which.
    const paneSwitch = h('div', { class: 'aps-switch', role: 'tablist', 'aria-label': 'Show' },
      h('button', { type: 'button', role: 'tab', dataset: { pane: 'chat' }, onClick: () => setPane('chat') }, icon('fa-comments'), h('span', {}, 'Assistant')),
      h('button', { type: 'button', role: 'tab', dataset: { pane: 'app' }, onClick: () => setPane('app') }, icon('fa-cube'), h('span', {}, 'App')));
    const shell = h('div', { class: 'aps', dataset: { mode: 'three', pane: 'chat' } }, top, work);
    fill(state.root, shell);

    function setPane(pane) { shell.dataset.pane = pane; for (const tab of paneSwitch.children) tab.setAttribute('aria-selected', String(tab.dataset.pane === pane)); }
    function setDrawer(open) { work.dataset.threads = open ? 'open' : 'closed'; }
    /** Shows the app side when only one pane fits (a file, a change or Publish was asked for from the conversation). */
    const showSide = () => { if (shell.dataset.mode === 'stack') setPane('app'); };
    setPane('chat');
    // The layout follows the room this panel has, not the screen: three panes, two with the list as a drawer, or one.
    const THREE_AT = 1040; const TWO_AT = 700;
    const modeOf = () => { const width = work.clientWidth || state.root.clientWidth; return width < TWO_AT ? 'stack' : width < THREE_AT || layout.hideThreads ? 'two' : 'three'; };
    const sideWidth = (mode = shell.dataset.mode) => {
      const taken = mode === 'three' ? threadsPane.offsetWidth : 0;
      return Math.round(Math.max(320, Math.min(work.clientWidth - taken - 340, layout.side || work.clientWidth * (mode === 'three' ? 0.46 : 0.52))));
    };
    function applyLayout() {
      const mode = modeOf();
      if (shell.dataset.mode !== mode) { shell.dataset.mode = mode; setDrawer(false); }
      threadsPane.style.width = mode === 'three' ? `${Math.max(180, Math.min(360, layout.threads))}px` : '';
      side.style.width = mode === 'stack' ? '' : `${sideWidth(mode)}px`;
      // The list can be kept open only where three panes fit.
      threadsToggle.hidden = mode !== 'three' && work.clientWidth < THREE_AT;
      fill(threadsToggle, icon(mode === 'three' ? 'fa-angles-left' : 'fa-thumbtack'));
      threadsToggle.dataset.fmTooltip = mode === 'three' ? 'Hide conversations' : 'Keep conversations open';
      threadsToggle.setAttribute('aria-label', threadsToggle.dataset.fmTooltip);
    }
    function drag(divider, apply) {
      const move = (delta) => { apply(delta); applyLayout(); saveLayout(layout); };
      divider.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault(); divider.setPointerCapture(event.pointerId); divider.classList.add('dragging');
        let last = event.clientX;
        // The preview is a frame: while a divider is dragged it must not swallow the pointer.
        side.style.pointerEvents = 'none';
        divider.onpointermove = (moveEvent) => { move(moveEvent.clientX - last); last = moveEvent.clientX; };
        divider.onpointerup = divider.onpointercancel = () => { divider.onpointermove = null; divider.classList.remove('dragging'); side.style.pointerEvents = ''; };
      });
      divider.addEventListener('keydown', (event) => { if (event.key === 'ArrowLeft') { event.preventDefault(); move(-24); } if (event.key === 'ArrowRight') { event.preventDefault(); move(24); } });
    }
    drag(dividerA, (delta) => { layout.threads = Math.max(180, Math.min(360, threadsPane.offsetWidth + delta)); threadsPane.style.width = `${layout.threads}px`; });
    drag(dividerB, (delta) => { layout.side = sideWidth() - delta; });
    const onResize = () => applyLayout();
    if (root.ResizeObserver) { const observer = new ResizeObserver(onResize); observer.observe(work); ws.stops.push(() => observer.disconnect()); }
    else { root.addEventListener('resize', onResize); ws.stops.push(() => root.removeEventListener('resize', onResize)); }
    applyLayout();

    const panels = S.panels.create({ api, h, fill, reconcile, icon, button, spinner, toast, problem, ago, empty, dialog, places: PLACES, placeOf, icons: ICONS, colors: COLORS, appId, host: side,
      getApp: () => ws.app, reloadApp, goHome: () => goHome(state), statusPill,
      ask: (text) => { setPane('chat'); input.value = text; grow(); input.focus(); syncSend(); } });
    ws.stops.push(() => panels.destroy());

    function drawTop() {
      const app = ws.app;
      // A background reload (the app's realtime topic) changes the top bar only when what it shows changed.
      const topKey = app ? JSON.stringify([app.title, app.color, app.icon, app.status, app.published_version, !!(app.published_version && ws.behind)]) : '';
      if (topKey && top.__apsKey === topKey) return;
      top.__apsKey = topKey;
      if (!app) { fill(top, button({ class: 'ghost icon', title: 'All apps', onClick: () => goHome(state) }, icon('fa-arrow-left')), spinner()); return; }
      fill(top, 
        button({ class: 'ghost icon', title: 'All apps', onClick: () => goHome(state) }, icon('fa-arrow-left')),
        h('span', { class: 'aps-app-icon small', style: { background: app.color } }, icon(app.icon)),
        h('h1', {}, app.title), statusPill(app),
        app.published_version && ws.behind ? h('span', { class: 'aps-pill info' }, 'Unpublished changes') : null,
        h('span', { class: 'spacer' }),
        paneSwitch,
        button({ class: 'primary', title: 'Publish', onClick: () => { showSide(); panels.show('publish'); } }, icon('fa-rocket'), h('span', {}, 'Publish')));
    }
    async function reloadApp() {
      const result = await api(`/apps/${appId}`);
      ws.app = result.app; ws.tree = result.tree; ws.versions = result.versions || [];
      const live = ws.versions.find((version) => version.version === ws.app.published_version);
      ws.behind = !!live && live.commit_id !== ws.app.head_commit_id;
      drawTop();
      return result;
    }

    // --- Conversations
    function drawThreads() {
      chatTitle.textContent = ws.threads.find((thread) => thread.id === ws.threadId)?.title || 'New conversation';
      // Patched by conversation id: a reload after a turn rebuilds only the rows that changed.
      reconcile(threadList, [
        { key: 'new', sig: String(!ws.threadId), build: () => h('button', { type: 'button', class: 'aps-thread', 'aria-current': String(!ws.threadId), onClick: () => selectThread('') }, icon('fa-pen-to-square'), h('span', { class: 't' }, 'New conversation')) },
        ...ws.threads.map((thread) => ({ key: `thread:${thread.id}`, sig: JSON.stringify([thread.title, !!thread.working, thread.updated_at, thread.id === ws.threadId]), build: () => h('div', { class: 'aps-thread', role: 'button', tabindex: '0', 'aria-current': String(thread.id === ws.threadId), onClick: () => selectThread(thread.id), onKeydown: (event) => { if (event.key === 'Enter') selectThread(thread.id); } },
          thread.working ? spinner() : icon('fa-message'), h('span', { class: 't' }, thread.title), h('span', { class: 'w' }, ago(thread.updated_at)),
          h('button', { type: 'button', class: 'more', title: 'More', onClick: (event) => { event.stopPropagation(); threadMenu(thread); } }, icon('fa-ellipsis'))) }))]);
    }
    async function threadMenu(thread) {
      const choice = await root.PlatformUI?.choose?.(thread.title, [{ label: 'Rename', value: 'rename' }, { label: 'Delete', value: 'delete', danger: true }], { title: 'Conversation' });
      if (choice === 'rename') {
        const title = await root.PlatformUI?.prompt?.('Name this conversation', thread.title, { title: 'Rename' });
        if (title && title.trim()) { await api(`/apps/${appId}/threads/${thread.id}`, { method: 'PATCH', body: { title: title.trim() } }).catch((error) => toast(problem(error), 'error')); await loadThreads(); }
      }
      if (choice === 'delete') {
        if (!(await root.PlatformUI?.confirm?.('Delete this conversation? The files it changed stay as they are.', { title: 'Delete conversation', okLabel: 'Delete', danger: true }))) return;
        try { await api(`/apps/${appId}/threads/${thread.id}`, { method: 'DELETE' }); if (ws.threadId === thread.id) selectThread(''); await loadThreads(); } catch (error) { toast(problem(error), 'error'); }
      }
    }
    async function loadThreads() { try { ws.threads = (await api(`/apps/${appId}/threads`)).threads || []; drawThreads(); } catch (_) { /* the list is not worth an error of its own */ } }

    let stopLive = null;
    // A turn's steps and its end arrive on the realtime stream (watch below); the timed read is only the safety
    // net for a missed event, so it is slow while the stream is watched and 3 s where there is no stream.
    const turnPollMs = () => stopLive ? 30000 + Math.floor(Math.random() * 10000) : 3000;
    function watch(threadId) {
      try { stopLive?.(); } catch (_) {}
      stopLive = null;
      if (!threadId || !root.PlatformRealtime?.subscribe) return;
      stopLive = root.PlatformRealtime.subscribe(orgId(), `app-studio.turn.${threadId}`, (message) => {
        const data = message?.payload || {};
        if (ws.destroyed || data.thread_id !== ws.threadId) return;
        if (data.kind === 'step' && ws.live && ws.live.id === data.turn_id) {
          const at = ws.live.steps.findIndex((step) => step.id === data.step.id);
          if (at >= 0) ws.live.steps[at] = data.step; else ws.live.steps.push(data.step);
          drawFeed({ keep: true });
        }
        if (data.kind === 'finished') void settle();
      }, { onResync: () => { if (!ws.destroyed && ws.live) void loadThread(); } });
    }
    async function selectThread(threadId) {
      clearInterval(ws.poll); ws.poll = 0;
      ws.threadId = threadId; ws.thread = null; ws.messages = []; ws.turns = []; ws.live = null;
      setDrawer(false);
      drawThreads();
      watch(threadId);
      if (!threadId) { drawFeed(); syncSend(); input.focus(); return; }
      fill(feed, h('div', { class: 'aps-status', style: { justifyContent: 'center', padding: '40px 0' } }, spinner()));
      await loadThread();
    }
    async function loadThread() {
      if (!ws.threadId) return;
      const id = ws.threadId;
      const wasWorking = !!ws.live;
      try {
        const result = await api(`/apps/${appId}/threads/${id}`);
        if (ws.destroyed || id !== ws.threadId) return;
        ws.thread = result.thread; ws.messages = result.messages || []; ws.turns = result.turns || [];
        const running = ws.turns.find((turn) => turn.status === 'running');
        ws.live = running ? { id: running.id, steps: running.steps || [], started_at: running.started_at, message: running.message } : null;
        if (result.thread.model && [...modelPick.options].some((option) => option.value === result.thread.model)) modelPick.value = result.thread.model;
        if (running && !ws.poll) ws.poll = setInterval(() => void loadThread(), turnPollMs());
        if (!running) { clearInterval(ws.poll); ws.poll = 0; }
        drawFeed({ keep: !!running });
        syncSend();
        // A turn just ended (heard on the stream, or noticed here): bring everything it may have changed up to date.
        if (wasWorking && !running) { await Promise.all([loadThreads(), reloadApp().catch(() => null)]); panels.refresh('turn'); }
      } catch (error) { fill(feed, empty('fa-triangle-exclamation', 'This conversation could not load', problem(error))); }
    }
    /** A turn ended: show the answer. loadThread brings the rest up to date when it sees the turn is over. */
    async function settle() {
      clearInterval(ws.poll); ws.poll = 0;
      await loadThread();
    }

    const stepIcon = (step) => step.kind === 'text' ? 'fa-comment-dots' : !step.done ? '' : step.ok === false ? 'fa-circle-xmark' : 'fa-check';
    function stepNode(step) {
      if (step.kind === 'text') return h('li', { class: 'aps-step say' }, icon('fa-comment-dots'), h('span', { class: 'l' }, step.label));
      const label = step.path ? h('button', { type: 'button', class: 'link', onClick: () => { showSide(); panels.openFile(step.path); } }, step.label) : h('span', {}, step.label);
      const line = h('span', { class: 'l' }, label, step.detail ? h('span', { class: 'd' }, step.detail) : null);
      if (step.preview_id) {
        const picture = h('img', { alt: 'What the app looked like', loading: 'lazy' });
        api(`/apps/${appId}/previews/${step.preview_id}`).then((result) => { picture.src = result.preview.image; picture.addEventListener('click', () => lightbox(result.preview.image)); }).catch(() => picture.remove());
        line.append(picture);
      }
      return h('li', { class: `aps-step${step.done ? (step.ok === false ? ' bad' : ' ok') : ''}` }, step.done ? icon(stepIcon(step)) : spinner(), line);
    }
    function worklog(turn, running) {
      const list = h('ol', {});
      const head = h('button', { type: 'button', onClick: () => { const open = box.dataset.open !== 'true'; box.dataset.open = String(open); (ws.openLogs ||= new Set())[open ? 'add' : 'delete'](turn.id); } });
      const box = h('div', { class: 'aps-worklog' }, head, list);
      patchWorklog(box, turn, running);
      return box;
    }
    /** A turn's steps patched by id: a new step is added, a finished one redrawn, the rest (and their pictures) kept. */
    function patchWorklog(box, turn, running) {
      const [head, list] = box.children;
      const steps = turn.steps || [];
      const tools = steps.filter((step) => step.kind === 'tool');
      const seconds = Math.max(1, Math.round(((turn.finished_at || Date.now()) - turn.started_at) / 1000));
      const summary = running ? (tools.length ? tools[tools.length - 1].label : 'Thinking') : `Worked for ${seconds < 90 ? `${seconds}s` : `${Math.round(seconds / 60)} min`} · ${tools.length} ${tools.length === 1 ? 'step' : 'steps'}`;
      if (box.__apsRunning !== running) { box.__apsRunning = running; box.dataset.open = String(running || ws.openLogs?.has(turn.id) === true); head.setAttribute('aria-expanded', String(running)); }
      if (head.__apsSummary !== `${running}|${summary}`) { head.__apsSummary = `${running}|${summary}`; fill(head, running ? spinner() : icon('fa-list-check'), h('span', {}, summary), icon('fa-chevron-right', 'c')); }
      reconcile(list, steps.map((step, index) => ({ key: step.id || `step:${index}`, sig: JSON.stringify([step.kind, step.label, step.detail, step.path, step.preview_id, !!step.done, step.ok]), build: () => stepNode(step) })));
      return true;
    }
    function lightbox(source) { const view = h('div', { class: 'aps-shot', onClick: () => view.remove() }, h('img', { src: source, alt: 'Preview' })); document.body.append(view); }
    function changeChips(turn) {
      if (!turn.head_before && !turn.head_after) return null;
      if (turn.head_before === turn.head_after) return null;
      const holder = h('div', { class: 'aps-changes' });
      const key = `${turn.head_before}:${turn.head_after}`;
      const paint = (files) => {
        if (!files.length) { holder.remove(); return; }
        fill(holder, h('span', { class: 'aps-hint' }, 'Changed'), files.slice(0, 12).map((file) => h('button', { type: 'button', class: 'aps-chip', title: 'See what changed', onClick: () => { showSide(); panels.openDiff(turn.head_before, turn.head_after, file.path); } },
          h('span', {}, file.path), file.kind === 'deleted' ? h('b', { class: 'del' }, 'deleted') : [h('b', { class: 'add' }, `+${file.added}`), h('b', { class: 'del' }, `−${file.removed}`)])),
          files.length > 12 ? h('span', { class: 'aps-hint' }, `and ${files.length - 12} more`) : null,
          h('button', { type: 'button', class: 'aps-chip', onClick: () => undoTurn(turn) }, icon('fa-rotate-left'), h('span', {}, 'Undo these changes')));
      };
      if (ws.changes.has(key)) paint(ws.changes.get(key));
      else api(`/apps/${appId}/diff?from=${encodeURIComponent(turn.head_before)}&to=${encodeURIComponent(turn.head_after)}`).then((result) => { ws.changes.set(key, result.files || []); paint(result.files || []); }).catch(() => holder.remove());
      return holder;
    }
    async function undoTurn(turn) {
      if (!turn.head_before) return;
      if (!(await root.PlatformUI?.confirm?.('Put the files back the way they were before this request? Later changes are undone too. Nothing is lost: you can restore any version from History.', { title: 'Undo these changes', okLabel: 'Undo' }))) return;
      try { await api(`/apps/${appId}/restore`, { method: 'POST', body: { commit_id: turn.head_before } }); toast('The files are back the way they were.', 'success'); await reloadApp(); panels.refresh('restore'); } catch (error) { toast(problem(error), 'error'); }
    }
    /** The parts of one turn under its request: what it did, the answer or that it is working, what it changed. */
    function turnParts(turn, answer, running) {
      const shown = running && ws.live && ws.live.id === turn?.id ? { ...turn, steps: ws.live.steps } : turn;
      const markdown = (content) => () => { const body = h('div', { class: 'aps-answer' }); if (root.FMMarkdown?.render) body.innerHTML = root.FMMarkdown.render(content || ''); else body.textContent = content || ''; return body; };
      const failed = turn && !running && turn.status === 'failed' && turn.error && !answer;
      const chipsKey = turn && !running && turn.head_before !== turn.head_after && (turn.head_before || turn.head_after) ? `chips:${turn.head_before}:${turn.head_after}` : '';
      return [
        shown && (shown.steps?.length || running) ? { key: 'log', build: () => worklog(shown, running), update: (box) => patchWorklog(box, shown, running) } : null,
        answer ? { key: 'answer', sig: answer.content || '', build: markdown(answer.content) } : running ? { key: 'working', sig: '', build: () => h('div', { class: 'aps-status' }, 'Working. You can keep reading or open the files while it goes.') } : null,
        chipsKey ? { key: chipsKey, sig: '', build: () => changeChips(turn) } : null,
        failed ? { key: 'failed', sig: turn.error, build: () => h('div', { class: 'aps-notice bad' }, icon('fa-circle-exclamation'), h('span', {}, turn.error)) } : null
      ].filter(Boolean);
    }
    const turnBlock = (key, parts) => parts.length ? { key, build: () => { const block = h('div', { class: 'aps-turn' }); reconcile(block, parts); return block; }, update: (block) => { reconcile(block, parts); return true; } } : null;
    /**
     * The conversation, patched (GP-398): the stream and the 3 s poll while a turn runs call this for every step, so
     * requests, answers and steps already drawn stay the same nodes, and step pictures are not asked for again.
     */
    function drawFeed(options = {}) {
      const stick = options.keep ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120 : true;
      if (!ws.threadId || (!ws.messages.length && !ws.live)) {
        const suggestions = ws.pendingPrompt ? [] : ['Show me what you can build', 'Add a search box', 'Make it work well on a phone', 'Explain how this app works'];
        reconcile(feed, [{ key: 'welcome', sig: JSON.stringify([ws.app?.title, ws.app?.color, ws.app?.icon, suggestions.length]), build: () => h('div', { class: 'aps-welcome' },
          h('span', { class: 'aps-app-icon', style: { background: ws.app?.color || '#4f46e5' } }, icon(ws.app?.icon || 'fa-cube')),
          h('h2', {}, ws.app ? `What should ${ws.app.title} do?` : 'What do you want to build?'),
          h('p', { style: { margin: 0, maxWidth: '52ch' } }, 'Describe it in your own words. The assistant writes the code, checks that it runs, and shows you the result on the right as it goes.'),
          suggestions.length ? h('div', { class: 'aps-suggest' }, suggestions.map((text) => h('button', { type: 'button', onClick: () => { input.value = text; grow(); syncSend(); input.focus(); } }, text))) : null) }]);
        return;
      }
      const items = [];
      let turnIndex = 0;
      const turnFor = () => ws.turns[turnIndex++] || null;
      for (let index = 0; index < ws.messages.length; index += 1) {
        const message = ws.messages[index];
        const id = message.id || `message:${index}`;
        if (message.role === 'user') {
          const turn = turnFor();
          const key = turn?.id || id;
          items.push({ key: `user:${key}`, sig: message.content || '', build: () => h('div', { class: 'aps-user' }, message.content) });
          const answer = ws.messages[index + 1]?.role === 'assistant' ? ws.messages[index + 1] : null;
          const running = !!turn && turn.status === 'running';
          items.push(turnBlock(`turn:${key}`, turnParts(turn, answer, running)));
          if (answer) index += 1;
        } else {
          items.push(turnBlock(`turn:${id}`, [{ key: 'answer', sig: message.content || '', build: () => { const body = h('div', { class: 'aps-answer' }); body.innerHTML = root.FMMarkdown?.render ? root.FMMarkdown.render(message.content || '') : ''; return body; } }]));
        }
      }
      // A turn that has started but whose message is not in the list yet (just sent). Same keys as once it is listed.
      if (ws.live && !ws.turns.some((turn) => turn.id === ws.live.id)) {
        const live = { id: ws.live.id, steps: ws.live.steps, started_at: ws.live.started_at };
        items.push({ key: `user:${ws.live.id}`, sig: ws.live.message || '', build: () => h('div', { class: 'aps-user' }, ws.live.message || '') },
          turnBlock(`turn:${ws.live.id}`, [{ key: 'log', build: () => worklog(live, true), update: (box) => patchWorklog(box, live, true) }]));
      }
      reconcile(feed, items);
      if (stick) scroll.scrollTop = scroll.scrollHeight;
    }

    // --- The composer
    const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(220, input.scrollHeight)}px`; };
    function syncSend() {
      const working = !!ws.live;
      send.classList.toggle('stop', working);
      fill(send, icon(working ? 'fa-stop' : 'fa-arrow-up'));
      send.dataset.fmTooltip = working ? 'Stop' : 'Send';
      send.setAttribute('aria-label', working ? 'Stop' : 'Send');
      send.disabled = working ? false : !input.value.trim();
    }
    async function submit() {
      if (ws.live) {
        send.disabled = true;
        try { await api(`/apps/${appId}/turns/${ws.live.id}/stop`, { method: 'POST', body: {} }); } catch (error) { toast(problem(error), 'error'); }
        setTimeout(() => void settle(), 600);
        return;
      }
      const message = input.value.trim();
      if (!message) return;
      send.disabled = true;
      try {
        if (!ws.threadId) {
          const made = await api(`/apps/${appId}/threads`, { method: 'POST', body: { model: modelPick.value } });
          ws.threadId = made.thread.id; ws.thread = made.thread; ws.messages = []; ws.turns = [];
          watch(ws.threadId);
          try { Portal.navigation?.replace?.({ studioThread: ws.threadId }, { source: 'app-studio' }); } catch (_) {}
        }
        const started = await api(`/apps/${appId}/threads/${ws.threadId}/messages`, { method: 'POST', body: { message, model: modelPick.value } });
        input.value = ''; grow();
        ws.live = { id: started.turn_id, steps: [], started_at: started.started_at || Date.now(), message };
        ws.messages = [...ws.messages];
        drawFeed();
        syncSend();
        void loadThreads();
        clearInterval(ws.poll);
        ws.poll = setInterval(() => void loadThread(), turnPollMs());
      } catch (error) { toast(problem(error), 'error'); syncSend(); }
    }
    input.addEventListener('input', () => { grow(); syncSend(); });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); if (!ws.live) void submit(); } });
    send.addEventListener('click', () => void submit());
    modelPick.addEventListener('change', () => { if (ws.threadId) api(`/apps/${appId}/threads/${ws.threadId}`, { method: 'PATCH', body: { model: modelPick.value } }).catch(() => null); });

    // Files changing anywhere (this assistant, a save by hand, an outside agent) keep the top bar and panels current.
    let stopApp = null;
    try {
      let timer = 0;
      stopApp = root.PlatformRealtime?.subscribe?.(orgId(), `app-studio.app.${appId}.`, (message) => {
        const topic = clean(message?.topic);
        if (topic.endsWith('.console')) { panels.refresh('console'); return; }
        clearTimeout(timer);
        timer = setTimeout(() => { if (ws.destroyed) return; reloadApp().then(() => panels.refresh(topic.endsWith('.published') ? 'published' : 'head')).catch(() => null); }, 250);
      }) || null;
    } catch (_) { stopApp = null; }

    (async () => {
      try {
        const [, models] = await Promise.all([reloadApp(), api('/studio/models').catch(() => ({ models: [] }))]);
        if (ws.destroyed) return;
        ws.models = models.models || [];
        fill(modelPick, ...ws.models.map((model) => h('option', { value: model.id }, model.label)));
        if (models.default) modelPick.value = models.default;
        panels.start();
        await loadThreads();
        const wanted = clean(options.threadId);
        if (ws.pendingPrompt) {
          // A new app starts building at once from what its maker wrote.
          input.value = ws.pendingPrompt; ws.pendingPrompt = '';
          grow(); drawFeed(); syncSend();
          await submit();
        } else if (wanted && ws.threads.some((thread) => thread.id === wanted)) await selectThread(wanted);
        else if (ws.threads.length) await selectThread(ws.threads[0].id);
        else { drawFeed(); syncSend(); input.focus(); }
      } catch (error) {
        fill(state.root, h('div', { class: 'aps' }, empty('fa-triangle-exclamation', 'This app could not open', problem(error), button({ onClick: () => goHome(state) }, 'Back to all apps'))));
      }
    })();

    return { destroy() { ws.destroyed = true; clearInterval(ws.poll); try { stopLive?.(); } catch (_) {} try { stopApp?.(); } catch (_) {} ws.stops.forEach((stop) => { try { stop(); } catch (_) {} }); } };
  }

  function mountStudio(panel, context = {}) {
    const state = { root: panel, studio: null, workspace: null, showArchived: false, appId: '' };
    panel.classList.add('aps-root');
    panel.style.height = '100%';
    const wanted = clean(context.params?.studioApp || context.route?.studioApp);
    if (/^capp_[a-z0-9]{12}$/.test(wanted)) {
      api('/studio').then((studio) => { state.studio = studio; state.workspace = workspace(state, wanted, { threadId: clean(context.params?.studioThread) }); state.appId = wanted; }).catch(() => void renderHome(state));
    } else void renderHome(state);
    return { destroy() { state.workspace?.destroy(); fill(panel); } };
  }

  S.api = api;
  S.h = h;
  Portal.apps?.registerPortalApp?.({ id: 'portal.app_studio', tabId: 'app_studio', title: 'App Studio', icon: 'fa-cubes', order: 61, fullBleed: true, mount: mountStudio });
})();
