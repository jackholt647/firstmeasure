/* libraries/apps/app-studio/panels.js
 * The right-hand side of an App Studio workspace (docs/architecture/app-studio.md, "The Studio"): what is being
 * built. Preview runs the app's development version in the same sandboxed frame everyone else gets
 * (libraries/app-host); the other tabs are its files, its history, what it reported, publishing, who has it, and its
 * settings. Each tab draws itself when first shown and again when told something changed.
 */
(function () {
  'use strict';
  const root = window;
  const S = root.FirstMateAppStudio = root.FirstMateAppStudio || {};
  const clean = (value) => String(value ?? '').trim();
  const TABS = [
    { id: 'preview', label: 'Preview', icon: 'fa-eye' },
    { id: 'files', label: 'Files', icon: 'fa-folder-tree' },
    { id: 'history', label: 'History', icon: 'fa-clock-rotate-left' },
    { id: 'console', label: 'Console', icon: 'fa-terminal' },
    { id: 'publish', label: 'Publish', icon: 'fa-rocket' },
    { id: 'access', label: 'Access', icon: 'fa-user-group' },
    { id: 'settings', label: 'Settings', icon: 'fa-gear' }
  ];
  const KEYWORDS = new Set('import export from default function return const let var if else for while of in new async await try catch finally throw class extends switch case break continue typeof instanceof null undefined true false this'.split(' '));
  const EFFECT = { read: ['fa-eye', 'Reads'], compute: ['fa-calculator', 'Works out'], write: ['fa-pen', 'Changes'], external: ['fa-paper-plane', 'Sends or charges outside FirstMate'] };

  /** One line of code as coloured spans. Small on purpose: enough to read a file comfortably, not a parser. */
  function tint(line, kind) {
    const out = document.createElement('span');
    if (kind !== 'js' && kind !== 'css' && kind !== 'json') { out.textContent = line || ' '; return out; }
    const pattern = kind === 'css' ? /(\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(--[\w-]+|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|s|ms|fr|vh|vw)?\b)|([\w-]+)(?=\s*:)/g
      : /(\/\/.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_$][\w$]*)\b/g;
    let last = 0, match;
    const push = (text, cls) => { if (!text) return; if (!cls) { out.append(text); return; } const span = document.createElement('span'); span.className = cls; span.textContent = text; out.append(span); };
    while ((match = pattern.exec(line))) {
      push(line.slice(last, match.index));
      if (match[1]) push(match[1], 'c'); else if (match[2]) push(match[2], 's'); else if (match[3]) push(match[3], 'n');
      else if (match[4]) push(match[4], kind === 'css' ? 'p' : KEYWORDS.has(match[4]) ? 'k' : '');
      last = match.index + match[0].length;
    }
    push(line.slice(last));
    if (!out.childNodes.length) out.textContent = ' ';
    return out;
  }
  /** The first plain sentence of a catalog description, which is written for developers and can run long. */
  const brief = (text) => { const first = clean(text).replace(/\s*\([^)]*\)/g, '').split(/(?<=[.!?])\s/)[0] || ''; const line = first.length > 150 ? first.slice(0, 147).replace(/[\s,;:]+\S*$/, '') + '…' : first; return line ? line.charAt(0).toLowerCase() + line.slice(1) : 'no description.'; };
  const kindOf = (path) => /\.(js|mjs|ts)$/.test(path) ? 'js' : /\.css$/.test(path) ? 'css' : /\.json$/.test(path) ? 'json' : /\.(png|jpe?g|webp|gif)$/.test(path) ? 'image' : 'text';
  const fileIcon = (path) => ({ js: 'fa-file-code', css: 'fa-palette', json: 'fa-gear', image: 'fa-image', text: 'fa-file-lines' })[kindOf(path)];

  S.panels = { create };

  function create(ctx) {
    const { api, h, fill, reconcile, icon, button, spinner, toast, problem, ago, empty, dialog, appId } = ctx;
    const app = () => ctx.getApp() || {};
    const state = { tab: 'preview', drawn: new Set(), destroyed: false, surface: '', device: 'desktop', projectId: '', contactId: '', handle: null, file: '', editing: false, dirty: false, diff: null, logs: [], errors: 0 };
    const tabs = h('div', { class: 'aps-tabs', role: 'tablist' });
    const panels = Object.fromEntries(TABS.map((tab) => [tab.id, h('section', { class: 'aps-panel', role: 'tabpanel', hidden: true })]));
    fill(ctx.host, tabs, ...Object.values(panels));

    function drawTabs() {
      fill(tabs, ...TABS.map((tab) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === tab.id), title: tab.label, onClick: () => show(tab.id) }, icon(tab.icon), h('span', {}, tab.label), tab.id === 'console' && state.errors ? h('b', {}, String(state.errors)) : null)));
    }
    async function show(id) {
      if (state.tab === 'files' && id !== 'files' && state.dirty && !(await root.PlatformUI?.confirm?.('Leave without saving your edit?', { title: 'Unsaved edit', okLabel: 'Leave' }))) return;
      if (id !== 'files') { state.dirty = false; state.editing = false; }
      state.tab = id;
      for (const [key, node] of Object.entries(panels)) node.hidden = key !== id;
      if (id === 'console') state.errors = 0;
      // Choosing the tab goes to the list; a comparison is opened from a row or from the conversation.
      if (id === 'history') state.diff = null;
      drawTabs();
      state.handle?.setActive?.(id === 'preview');
      if (!state.drawn.has(id)) { state.drawn.add(id); await DRAW[id](); } else if (id !== 'preview') await DRAW[id]();
      else { const head = ctx.getApp()?.head_commit_id; if (state.handle?.session && head && state.handle.session.commit_id !== head) state.handle.reload(); }
    }

    // --- Preview: the development version, live
    const stage = h('div', { class: 'aps-stage' });
    const stageFrame = h('div', { class: 'aps-stage-frame' });
    stage.append(stageFrame);
    const previewBar = h('div', { class: 'aps-toolbar' });
    panels.preview.append(previewBar, stage);
    function manifestPlaces() { return (state.build?.places || []).filter((kind) => ctx.placeOf(kind)); }
    async function loadBuild() {
      try { const result = await api(`/apps/${appId}/build`); state.build = { ...result, places: Object.keys(result.bundle?.entries || {}) }; } catch (_) { state.build = null; }
      return state.build;
    }
    // What the bar shows: a background refresh redraws it only when this changed, so an open project selector stays open.
    const previewBarKey = () => JSON.stringify([manifestPlaces(), state.surface, state.device, state.projectId, state.contactId]);
    /** Whether mountPreview would open the frame now (not waiting for a project or contact to be chosen). */
    const previewReady = () => !!root.FirstMateAppHost?.mount && !(state.surface === 'project_view' && !state.projectId) && !(state.surface === 'contact_view' && !state.contactId);
    function drawPreviewBar() {
      const places = manifestPlaces();
      state.previewBarKey = previewBarKey();
      const pick = h('span', { class: 'aps-seg', role: 'group', 'aria-label': 'Place' }, places.map((kind) => h('button', { type: 'button', 'aria-pressed': String(state.surface === kind), onClick: () => { state.surface = kind; mountPreview(); } }, icon(ctx.placeOf(kind).icon), ctx.placeOf(kind).label)));
      const device = h('span', { class: 'aps-seg', role: 'group', 'aria-label': 'Size' }, [['desktop', 'fa-desktop', 'Desktop'], ['phone', 'fa-mobile-screen-button', 'Phone']].map(([id, glyph, label]) => h('button', { type: 'button', 'aria-pressed': String(state.device === id), title: label, onClick: () => { state.device = id; stage.dataset.device = id; drawPreviewBar(); } }, icon(glyph))));
      const needsProject = state.surface === 'project_view', needsContact = state.surface === 'contact_view';
      const target = needsProject ? h('div', { style: { width: '220px', maxWidth: '100%' } }) : needsContact ? h('input', { class: 'aps-input', style: { width: '200px', height: '30px' }, placeholder: 'Contact id', ariaLabel: 'Contact to open it on', value: state.contactId, onChange: (event) => { state.contactId = clean(event.target.value); mountPreview(); } }) : null;
      fill(previewBar, places.length > 1 ? pick : null, device, target, h('span', { class: 'spacer' }),
        button({ class: 'ghost icon small', title: 'Reload', onClick: () => state.handle?.reload() }, icon('fa-rotate')),
        button({ class: 'small', title: 'Open the development version where it lives in FirstMate', onClick: openInPlace }, icon('fa-arrow-up-right-from-square'), 'Open in FirstMate'));
      if (needsProject && root.FirstMateProjectSelector?.mount) {
        root.FirstMateProjectSelector.mount(target, { orgId: clean(root.Portal?.cfg?.userOrgId || root.Portal?.cfg?.orgId || root.__APP?.orgId), projectId: state.projectId, onSelect: (id) => { state.projectId = id || ''; mountPreview(); } });
        const field = target.querySelector('input');
        if (field) { field.placeholder = 'Choose a project to open it on'; field.style.padding = '6px 9px'; field.style.fontSize = '12px'; }
      }
    }
    function mountPreview() {
      state.handle?.destroy();
      state.handle = null;
      const places = manifestPlaces();
      if (!places.includes(state.surface)) state.surface = places[0] || 'portal_tab';
      stage.dataset.place = state.surface;
      stage.dataset.device = state.device;
      stage.style.setProperty('--aps-tray', '380px');
      drawPreviewBar();
      if (!root.FirstMateAppHost?.mount) { fill(stageFrame, empty('fa-triangle-exclamation', 'The preview could not load', 'Reload the page and try again.')); return; }
      if (state.surface === 'project_view' && !state.projectId) { fill(stageFrame, empty('fa-folder-open', 'Choose a project', 'A project view is opened on a project. Pick one above to see it with real data.')); return; }
      if (state.surface === 'contact_view' && !state.contactId) { fill(stageFrame, empty('fa-address-card', 'Enter a contact', 'A contact view is opened on a contact. Paste a contact id above to see it with real data.')); return; }
      const holder = h('div', { style: { display: 'flex', flex: '1 1 auto', minWidth: '0', minHeight: '0' } });
      fill(stageFrame, holder);
      state.handle = root.FirstMateAppHost.mount(holder, { appId, surface: state.surface, channel: 'development', banner: false, projectId: state.projectId, contactId: state.contactId,
        onLog: (entry) => { state.logs.push(entry); if (state.logs.length > 300) state.logs.shift(); if (entry.level === 'error' && state.tab !== 'console') { state.errors += 1; drawTabs(); } if (state.tab === 'console') void drawConsole({ logsOnly: true }); },
        onState: (value, detail) => { if (value === 'unbuilt') { state.errors = (detail?.diagnostics || []).filter((item) => item.severity === 'error').length; drawTabs(); } } });
    }
    function openInPlace() {
      root.FirstMateAppHost?.setDevelopment?.(appId, true);
      toast('The development version is now showing in FirstMate for you. It says so at the top, with a button to go back.', 'success');
      if (manifestPlaces().includes('portal_tab')) setTimeout(() => { try { root.Portal?.tabs?.activateTab?.(`custom_${appId}`, false, { history: 'push', source: 'app-studio' }); } catch (_) {} }, 700);
    }

    // --- Files
    /** options.quiet: a background refresh. Nothing happens unless the files changed, and then without a spinner, keeping the scroll. */
    async function drawFiles(options = {}) {
      const panel = panels.files;
      const tree = ctx.getApp() ? (await api(`/apps/${appId}`)).tree : {};
      if (options.quiet && (state.editing || JSON.stringify(tree) === JSON.stringify(state.tree))) return;
      state.tree = tree;
      const paths = Object.keys(tree).sort((a, b) => (a.includes('/') === b.includes('/') ? a.localeCompare(b) : a.includes('/') ? 1 : -1));
      if (!paths.includes(state.file)) state.file = paths.includes('app.json') ? (paths.find((path) => path.startsWith('src/')) || 'app.json') : paths[0] || '';
      const list = h('nav', { class: 'aps-tree', 'aria-label': 'Files' },
        h('div', { class: 'aps-tree-tools' }, button({ class: 'ghost small', onClick: newFile }, icon('fa-plus'), 'New file'), button({ class: 'ghost small icon', title: 'Add a picture', onClick: uploadPicture }, icon('fa-image'))));
      let folder = null;
      for (const path of paths) {
        const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
        if (dir !== folder) { folder = dir; if (dir) list.append(h('div', { class: 'folder' }, dir + '/')); }
        list.append(h('button', { type: 'button', 'aria-current': String(path === state.file), title: path, onClick: () => openFile(path) }, icon(fileIcon(path)), h('span', {}, path.slice(dir ? dir.length + 1 : 0))));
      }
      const code = h('div', { class: 'aps-code' });
      const scrolled = options.quiet ? [...panel.querySelectorAll('.aps-tree, .aps-code-body')].map((node) => node.scrollTop) : null;
      if (!options.quiet) fill(panel, h('div', { class: 'aps-files' }, list, code));
      await drawFile(code, options);
      if (!options.quiet) return;
      fill(panel, h('div', { class: 'aps-files' }, list, code));
      if (scrolled) [...panel.querySelectorAll('.aps-tree, .aps-code-body')].forEach((node, index) => { node.scrollTop = scrolled[index] || 0; });
    }
    async function drawFile(code, options = {}) {
      const bar = h('div', { class: 'aps-toolbar' });
      const body = h('div', { class: 'aps-code-body' });
      fill(code, bar, body);
      if (!state.file) { body.append(empty('fa-folder-open', 'No files yet')); return; }
      if (!options.quiet) fill(body, h('div', { class: 'aps-empty' }, spinner()));
      let file;
      try { file = (await api(`/apps/${appId}/file?path=${encodeURIComponent(state.file)}`)).file; } catch (error) { fill(body, empty('fa-triangle-exclamation', 'This file could not be read', problem(error))); return; }
      const kind = kindOf(state.file);
      const name = h('span', { class: 'aps-mono', style: { fontWeight: '600', color: '#344054' } }, state.file);
      const remove = button({ class: 'ghost small icon', title: 'Delete this file', disabled: state.file === 'app.json', onClick: () => removeFile(state.file) }, icon('fa-trash'));
      if (kind === 'image' || file.encoding === 'base64') {
        bar.append(name, h('span', { class: 'spacer' }), remove);
        const type = state.file.replace(/^.*\./, '').replace('jpg', 'jpeg');
        fill(body, h('img', { src: `data:image/${type};base64,${file.content}`, alt: state.file }));
        return;
      }
      if (state.editing) {
        const area = h('textarea', { spellcheck: 'false', ariaLabel: `Edit ${state.file}` });
        area.value = file.content;
        area.addEventListener('input', () => { state.dirty = area.value !== file.content; save.disabled = !state.dirty; });
        area.addEventListener('keydown', (event) => {
          if (event.key === 'Tab') { event.preventDefault(); const at = area.selectionStart; area.setRangeText('  ', at, area.selectionEnd, 'end'); area.dispatchEvent(new Event('input')); }
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (state.dirty) save.click(); }
        });
        const save = button({ class: 'primary small', disabled: true, onClick: async () => {
          save.disabled = true;
          try {
            await api(`/apps/${appId}/commits`, { method: 'POST', body: { expected_head: file && ctx.getApp()?.head_commit_id, message: `${state.file}: edit by hand`, changes: [{ path: state.file, content: area.value, encoding: 'utf8' }] } });
            state.dirty = false; state.editing = false;
            await ctx.reloadApp();
            toast('Saved.', 'success');
            await drawFiles();
          } catch (error) { toast(error?.data?.error === 'app_head_moved' ? 'The files changed while you were editing. Copy your edit, reload, and apply it again.' : problem(error), 'error'); save.disabled = false; }
        } }, 'Save');
        bar.append(name, h('span', { class: 'spacer' }), button({ class: 'ghost small', onClick: () => { state.editing = false; state.dirty = false; void drawFile(code); } }, 'Cancel'), save);
        fill(code, bar, area);
        area.focus();
        return;
      }
      bar.append(name, h('span', { class: 'aps-hint' }, `${file.content.split('\n').length} lines`), h('span', { class: 'spacer' }),
        button({ class: 'ghost small', onClick: () => ctx.ask(`In ${state.file}, `) }, icon('fa-wand-magic-sparkles'), 'Ask to change'),
        button({ class: 'small', onClick: () => { state.editing = true; void drawFile(code); } }, icon('fa-pen'), 'Edit'), remove);
      const pre = h('pre', {});
      const lines = file.content.split('\n');
      const marked = state.mark?.path === state.file ? state.mark.line : 0;
      lines.slice(0, 4000).forEach((line, index) => { const row = tint(line, kind); if (marked === index + 1) row.className = 'mark'; pre.append(row); });
      if (lines.length > 4000) pre.append(tint(`… ${lines.length - 4000} more lines`, 'text'));
      fill(body, pre);
      if (marked) pre.children[marked - 1]?.scrollIntoView({ block: 'center' });
    }
    async function openFile(path, line) {
      if (state.dirty && !(await root.PlatformUI?.confirm?.('Leave without saving your edit?', { title: 'Unsaved edit', okLabel: 'Leave' }))) return;
      state.file = path; state.editing = false; state.dirty = false; state.mark = line ? { path, line } : null;
      if (state.tab !== 'files') { state.drawn.add('files'); state.tab = 'files'; for (const [key, node] of Object.entries(panels)) node.hidden = key !== 'files'; drawTabs(); state.handle?.setActive?.(false); }
      await drawFiles();
    }
    async function commit(changes, message) {
      try {
        await api(`/apps/${appId}/commits`, { method: 'POST', body: { expected_head: ctx.getApp()?.head_commit_id, message, changes } });
        await ctx.reloadApp();
        return true;
      } catch (error) { toast(error?.data?.error === 'app_head_moved' ? 'The files just changed. Try again.' : problem(error), 'error'); return false; }
    }
    async function newFile() {
      const path = clean(await root.PlatformUI?.prompt?.('Where should the new file go? For example src/views/board.js or styles/board.css.', 'src/', { title: 'New file' }));
      if (!path) return;
      const starter = /\.css$/.test(path) ? '/* Layout for your own elements. Use the --fm- tokens. */\n' : /\.json$/.test(path) ? '{}\n' : /\.(js|mjs|ts)$/.test(path) ? 'import { fm, ui } from "firstmate";\n\n' : '';
      if (await commit([{ path, content: starter, encoding: 'utf8' }], `${path}: new file`)) { state.file = path; state.editing = true; await drawFiles(); }
    }
    function uploadPicture() {
      const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', hidden: true, onChange: async () => {
        const file = input.files?.[0];
        if (!file) return;
        if (file.size > 600000) { toast('Pictures can be up to 600 KB. Make it smaller and try again.', 'error'); return; }
        const safe = file.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[.-]+/, '');
        const path = `assets/${safe}`;
        const svg = /\.svg$/.test(safe);
        const content = svg ? await file.text() : await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] || ''); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
        if (await commit([{ path, content, encoding: svg ? 'utf8' : 'base64' }], `${path}: add picture`)) { state.file = path; toast(`Added. Use it with fm.asset("${path}").`, 'success'); await drawFiles(); }
      } });
      document.body.append(input); input.click(); setTimeout(() => input.remove(), 60000);
    }
    async function removeFile(path) {
      if (!(await root.PlatformUI?.confirm?.(`Delete ${path}? You can get it back from History.`, { title: 'Delete file', okLabel: 'Delete', danger: true }))) return;
      if (await commit([{ path, delete: true }], `${path}: delete`)) { state.file = ''; await drawFiles(); }
    }

    // --- History
    function diffView(files) {
      if (!files.length) return h('p', { class: 'aps-hint' }, 'Nothing changed between these two points.');
      return files.map((file) => h('div', { class: 'aps-diff' },
        h('header', {}, icon(fileIcon(file.path)), h('span', { class: 'p' }, file.path), h('span', { class: 'aps-pill' }, file.kind === 'added' ? 'New' : file.kind === 'deleted' ? 'Deleted' : 'Changed'), file.binary ? null : [h('span', { class: 'add' }, `+${file.added}`), h('span', { class: 'del' }, `−${file.removed}`)]),
        file.binary ? h('p', { class: 'aps-hint', style: { margin: '10px' } }, 'A picture.') : file.truncated ? h('p', { class: 'aps-hint', style: { margin: '10px' } }, 'Too much changed to show line by line. Open the file to read it.')
          : h('pre', {}, file.hunks.flatMap((hunk) => [h('span', { class: 'h' }, `@@ line ${hunk.new_start}`), ...hunk.lines.map((line) => h('span', { class: line.kind === '+' ? 'a' : line.kind === '-' ? 'r' : '' }, `${line.kind} ${line.text}`))]))));
    }
    /** options.quiet: a background refresh. No spinner; a comparison never changes; the list patches its rows by commit id. */
    async function drawHistory(options = {}) {
      const panel = panels.history;
      if (options.quiet && state.diff) return;
      const list = options.quiet && state.historyList?.isConnected && panel.contains(state.historyList) ? state.historyList : null;
      if (options.quiet && !list) return drawHistoryList(null);
      if (list) return drawHistoryList(list);
      state.historyList = null;
      const body = h('div', { class: 'aps-panel-scroll' }, h('div', { class: 'aps-empty' }, spinner()));
      fill(panel, body);
      if (state.diff) {
        const { from, to, path } = state.diff;
        try {
          const result = await api(`/apps/${appId}/diff?from=${encodeURIComponent(from || '')}&to=${encodeURIComponent(to)}${path ? `&path=${encodeURIComponent(path)}` : ''}`);
          fill(body, h('div', { class: 'aps-row', style: { alignItems: 'center' } }, button({ class: 'ghost small', onClick: () => { state.diff = null; void drawHistory(); } }, icon('fa-arrow-left'), 'All history'),
            path ? button({ class: 'ghost small', onClick: () => { state.diff = { from, to }; void drawHistory(); } }, 'Show every file') : null), ...[diffView(result.files || [])].flat());
        } catch (error) { fill(body, empty('fa-triangle-exclamation', 'The changes could not be shown', problem(error))); }
        return;
      }
      await drawHistoryList(null, body);
    }
    async function drawHistoryList(list, body) {
      try {
        const [commits, versions] = await Promise.all([api(`/apps/${appId}/commits?limit=80`), api(`/apps/${appId}/versions`)]);
        const published = new Map((versions.versions || []).map((version) => [version.commit_id, version.version]));
        const head = ctx.getApp()?.head_commit_id;
        const glyph = { user: 'fa-user', assistant: 'fa-wand-magic-sparkles', remote_agent: 'fa-robot', system: 'fa-gear' };
        const who = (commit) => commit.author.kind === 'assistant' ? `Assistant (${commit.author.name})` : commit.author.kind === 'remote_agent' ? `Outside agent: ${commit.author.name}` : commit.author.name || 'Someone';
        const rows = (commits.commits || []).map((commit) => ({ key: commit.id, sig: JSON.stringify([commit.message, commit.id === head, published.get(commit.id) ?? null, published.get(commit.id) === ctx.getApp()?.published_version]), build: () => h('div', { class: `aps-commit ${commit.author.kind}` }, icon(glyph[commit.author.kind] || 'fa-circle'),
            h('div', { class: 'grow' }, h('div', { class: 'm' }, commit.message, ' ', commit.id === head ? h('span', { class: 'aps-pill info' }, 'Now') : null, published.has(commit.id) ? h('span', { class: `aps-pill ${published.get(commit.id) === ctx.getApp()?.published_version ? 'live' : 'off'}` }, `Version ${published.get(commit.id)}`) : null),
              h('div', { class: 'w' }, `${who(commit)} · ${ago(commit.created_at)} · ${commit.changes.length} ${commit.changes.length === 1 ? 'file' : 'files'}`)),
            button({ class: 'ghost small', onClick: () => { state.diff = { from: commit.parent_id, to: commit.id }; void drawHistory(); } }, 'See changes'),
            commit.id === head ? null : button({ class: 'small', onClick: () => restore(commit) }, icon('fa-rotate-left'), 'Restore')) }));
        if (state.destroyed || (list && !list.isConnected)) return;
        if (!list) {
          if (!body) { body = h('div', { class: 'aps-panel-scroll' }); fill(panels.history, body); }
          list = h('div', { class: 'aps-box' });
          fill(body, h('div', { class: 'aps-section' }, h('h3', {}, 'History'), h('p', {}, 'Every save, newest first. Restoring puts all the files back the way they were then, as a new save, so nothing is ever lost.')), list);
          state.historyList = list;
        }
        reconcile(list, rows);
      } catch (error) { if (!list && body) fill(body, empty('fa-triangle-exclamation', 'History could not load', problem(error))); }
    }
    async function restore(commit) {
      if (!(await root.PlatformUI?.confirm?.(`Put every file back the way it was at "${commit.message}"? This is saved as a new point in history, so you can undo it the same way.`, { title: 'Restore this version', okLabel: 'Restore' }))) return;
      try { await api(`/apps/${appId}/restore`, { method: 'POST', body: { commit_id: commit.id } }); await ctx.reloadApp(); toast('Restored.', 'success'); refresh('restore'); } catch (error) { toast(problem(error), 'error'); }
    }
    async function openDiff(from, to, path) { state.diff = { from, to, path }; state.drawn.add('history'); state.tab = 'history'; for (const [key, node] of Object.entries(panels)) node.hidden = key !== 'history'; drawTabs(); state.handle?.setActive?.(false); await drawHistory(); }

    // --- Console: what the build and the running app reported
    /**
     * Patched, never rebuilt (GP-398): a log line or a build report adds its row and keeps the rest, and the list
     * stays where it was scrolled unless it was at the end. options.logsOnly: a new line from the running app, so the
     * build is not asked for again.
     */
    async function drawConsole(options = {}) {
      const panel = panels.console;
      const build = options.logsOnly && state.consoleBuild !== undefined ? state.consoleBuild : await loadBuild();
      if (state.destroyed) return;
      state.consoleBuild = build;
      const problems = (build?.diagnostics || []).concat(build?.publish_issues || []);
      const time = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const rows = [
        ...problems.map((item) => {
          const where = `${item.file}${item.line ? ':' + item.line : ''}`;
          return { key: `build:${item.severity}:${where}:${item.message}`, sig: '', build: () => h('div', { class: item.severity === 'error' ? 'error' : 'warning' }, h('time', {}, 'build'), h('span', {}, h('button', { type: 'button', class: 'aps-mono', style: { border: 0, background: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }, onClick: () => openFile(item.file, item.line) }, where), `  ${item.message}`)) };
        }),
        ...state.logs.map((entry) => ({ key: entry, sig: '', build: () => h('div', { class: entry.level }, h('time', {}, time(entry.at)), h('span', {}, entry.message)) }))
      ];
      const hasErrors = problems.some((item) => item.severity === 'error') || state.logs.some((entry) => entry.level === 'error');
      reconcile(panel, [
        { key: 'bar', sig: `${!!build?.built}|${hasErrors}`, build: () => h('div', { class: 'aps-toolbar' }, build?.built ? h('span', { class: 'aps-pill live' }, icon('fa-circle-check'), 'It builds') : h('span', { class: 'aps-pill bad' }, icon('fa-circle-xmark'), 'It does not build'), h('span', { class: 'spacer' }),
          hasErrors ? button({ class: 'small', onClick: () => ctx.ask('Fix the errors shown in the console.') }, icon('fa-wand-magic-sparkles'), 'Ask the assistant to fix these') : null,
          button({ class: 'ghost small', onClick: () => { state.logs = []; void drawConsole({ logsOnly: true }); } }, 'Clear')) },
        rows.length ? { key: 'list', sig: '', build: () => h('div', { class: 'aps-console', role: 'log' }) } : { key: 'empty', sig: '', build: () => empty('fa-terminal', 'Nothing reported', 'Build problems and errors from the running app show here, with the file and line.') }
      ]);
      const list = rows.length ? panel.querySelector(':scope > .aps-console') : null;
      if (!list) return;
      const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
      reconcile(list, rows);
      if (atEnd) list.scrollTop = list.scrollHeight;
    }

    // --- Publish
    /** options.quiet: a background refresh. No spinner, and a redraw only when what the tab shows changed and nobody is typing a note. */
    async function drawPublish(options = {}) {
      const panel = panels.publish;
      const body = options.quiet ? h('div', { class: 'aps-panel-scroll' }) : h('div', { class: 'aps-panel-scroll' }, h('div', { class: 'aps-empty' }, spinner()));
      if (!options.quiet) { state.publishKey = ''; fill(panel, body); }
      let build, versions;
      try { [build, versions] = await Promise.all([loadBuild(), api(`/apps/${appId}/versions`)]); } catch (error) { if (!options.quiet) fill(body, empty('fa-triangle-exclamation', 'This could not load', problem(error))); return; }
      const current = app();
      const key = JSON.stringify([build?.built, build?.diagnostics, build?.publish_issues, build?.operations, versions.versions, current.published_version, current.head_commit_id]);
      if (options.quiet && (key === state.publishKey || inUse(panel))) return;
      state.publishKey = key;
      if (options.quiet) fill(panel, body);
      const live = (versions.versions || []).find((version) => version.version === current.published_version);
      const upToDate = !!live && live.commit_id === current.head_commit_id;
      const blocking = [...(build?.diagnostics || []), ...(build?.publish_issues || [])].filter((item) => item.severity === 'error');
      const operations = build?.operations || [];
      const notes = h('textarea', { class: 'aps-textarea', rows: '2', maxlength: '600', placeholder: 'What changed in this version (optional)', ariaLabel: 'Notes for this version' });
      const go = button({ class: 'primary', disabled: !!blocking.length || upToDate || !build?.built, onClick: async () => {
        if (!(await root.PlatformUI?.confirm?.(current.published_version ? 'Publish these changes? Everyone who has the app gets the new version the next time they open it.' : 'Publish this app? It will appear for the people you choose under Access.', { title: 'Publish', okLabel: 'Publish' }))) return;
        go.disabled = true;
        try { const result = await api(`/apps/${appId}/publish`, { method: 'POST', body: { notes: notes.value.trim() } }); await ctx.reloadApp(); toast(`Version ${result.version} is live.`, 'success'); root.FirstMateAppHost?.registerApps?.(); await drawPublish(); }
        catch (error) { toast(problem(error), 'error'); await drawPublish(); }
      } }, icon('fa-rocket'), current.published_version ? 'Publish the changes' : 'Publish');
      const status = !build?.built ? h('div', { class: 'aps-notice bad' }, icon('fa-circle-xmark'), h('span', {}, 'The app does not build yet, so it cannot be published. The Console has the details.'))
        : blocking.length ? h('div', { class: 'aps-notice bad' }, icon('fa-circle-xmark'), h('span', {}, h('strong', {}, 'You cannot publish this yet. '), blocking.map((item) => item.message).join(' ')))
        : upToDate ? h('div', { class: 'aps-notice good' }, icon('fa-circle-check'), h('span', {}, `Version ${current.published_version} is live and matches what you see here.`))
        : current.published_version ? h('div', { class: 'aps-notice' }, icon('fa-circle-info'), h('span', {}, `Version ${current.published_version} is live. Your changes since then are not published yet.`))
        : h('div', { class: 'aps-notice' }, icon('fa-circle-info'), h('span', {}, 'This app has never been published. Only people who build apps can see it.'));
      const labelOf = (key) => build?.permission_labels?.[key]?.label || key;
      const uses = operations.length ? h('div', { class: 'aps-box' }, operations.map((operation) => h('div', { class: 'aps-line' }, icon(EFFECT[operation.effect]?.[0] || 'fa-circle', 'lead'),
        h('div', { class: 'grow' }, h('span', { class: 't aps-mono' }, operation.id), h('span', { class: 's' }, `${EFFECT[operation.effect]?.[1] || operation.effect}: ${brief(operation.description)}`)),
        operation.permissions.length ? h('span', { class: 'aps-pill', title: 'The permission someone needs for this part' }, operation.permissions.map((entry) => entry.split('|').map(labelOf).join(' or ')).join(', ')) : h('span', { class: 'aps-pill off' }, 'Any member'))))
        : h('p', { class: 'aps-hint' }, 'This app reads and changes nothing in FirstMate yet.');
      const past = (versions.versions || []).length ? h('div', { class: 'aps-box' }, versions.versions.map((version) => h('div', { class: 'aps-line' },
        h('div', { class: 'grow' }, h('span', { class: 't' }, `Version ${version.version} `, version.version === current.published_version ? h('span', { class: 'aps-pill live' }, 'Live') : null), h('span', { class: 's' }, `${ago(version.published_at)}${version.notes ? ' · ' + version.notes : ''}`)),
        version.version === current.published_version ? null : button({ class: 'small', onClick: () => republish(version) }, icon('fa-rotate-left'), 'Go back to this'))))
        : null;
      fill(body, 
        h('div', { class: 'aps-section' }, h('h3', {}, 'Publish'), h('p', {}, 'Publishing makes the app as it is now the version everyone else runs. Until then your changes are only in the development version.'), status, notes,
          h('div', { class: 'aps-row', style: { alignItems: 'center' } }, go, current.published_version ? button({ class: 'danger', onClick: unpublish }, 'Take it down') : null)),
        h('div', { class: 'aps-section' }, h('h3', {}, 'What this app can do'), h('p', {}, 'Everything the app asks FirstMate for is listed here and nothing else is allowed. It always acts as the person using it: someone without a permission below simply does not get that part.'), uses),
        past ? h('div', { class: 'aps-section' }, h('h3', {}, 'Versions'), past) : null);
    }
    async function republish(version) {
      if (!(await root.PlatformUI?.confirm?.(`Make version ${version.version} the one everyone runs again? It is published as a new version; your development files do not change.`, { title: 'Go back to this version', okLabel: 'Publish it' }))) return;
      try { const result = await api(`/apps/${appId}/publish`, { method: 'POST', body: { commit_id: version.commit_id, notes: `Back to version ${version.version}` } }); await ctx.reloadApp(); toast(`Version ${result.version} is live.`, 'success'); await drawPublish(); } catch (error) { toast(problem(error), 'error'); }
    }
    async function unpublish() {
      if (!(await root.PlatformUI?.confirm?.('Take this app down? It disappears for everyone except people who build apps. You can publish it again at any time.', { title: 'Take it down', okLabel: 'Take it down', danger: true }))) return;
      try { await api(`/apps/${appId}/unpublish`, { method: 'POST', body: {} }); await ctx.reloadApp(); root.FirstMateAppHost?.registerApps?.(); toast('The app is no longer published.', 'success'); await drawPublish(); } catch (error) { toast(problem(error), 'error'); }
    }

    // --- Access: who has the app, and what they were given in it
    /** options.quiet: a background refresh. No spinner, and a redraw only when who has the app changed and no choice is half made. */
    async function drawAccess(options = {}) {
      const panel = panels.access;
      const body = options.quiet ? h('div', { class: 'aps-panel-scroll' }) : h('div', { class: 'aps-panel-scroll' }, h('div', { class: 'aps-empty' }, spinner()));
      if (!options.quiet) { state.accessKey = ''; fill(panel, body); }
      let access;
      try { access = await api(`/apps/${appId}/access`); } catch (error) {
        if (options.quiet) return;
        fill(body, error?.data?.error === 'app_manage_denied' ? empty('fa-lock', 'Managing access needs a permission', 'Ask an administrator for the Manage custom apps permission.') : empty('fa-triangle-exclamation', 'This could not load', problem(error)));
        return;
      }
      const key = JSON.stringify(access);
      if (options.quiet && (key === state.accessKey || inUse(panel))) return;
      state.accessKey = key;
      if (options.quiet) fill(panel, body);
      const people = new Map((access.subjects?.users || []).map((user) => [user.id, user]));
      const roles = new Map((access.subjects?.roles || []).map((role) => [role.id, role]));
      const nameOf = (grant) => grant.subject_kind === 'role' ? `${roles.get(grant.subject_id)?.name || grant.subject_id} (role)` : people.get(grant.subject_id)?.name || grant.subject_id;
      const setVisibility = async (value) => { try { await api(`/apps/${appId}`, { method: 'PATCH', body: { visibility: value } }); await ctx.reloadApp(); root.FirstMateAppHost?.registerApps?.(); await drawAccess(); } catch (error) { toast(problem(error), 'error'); } };
      const who = h('span', { class: 'aps-seg', role: 'group', 'aria-label': 'Who has this app' }, [['everyone', 'Everyone'], ['selected', 'Only people I choose']].map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(access.visibility === value), onClick: () => setVisibility(value) }, label)));
      const grantRow = (permission, grant) => h('div', { class: 'aps-line' }, icon(grant.subject_kind === 'role' ? 'fa-users' : 'fa-user', 'lead'), h('div', { class: 'grow' }, h('span', { class: 't' }, nameOf(grant)), h('span', { class: 's' }, grant.allow ? 'Has this in this app' : 'Turned off in this app')),
        button({ class: 'ghost small', onClick: () => change(permission, grant.subject_kind, grant.subject_id, null) }, 'Remove'));
      async function change(permission, kind, id, allow) {
        try { await api(`/apps/${appId}/grants`, { method: 'PUT', body: { permission, subject_kind: kind, subject_id: id, allow } }); await drawAccess(); } catch (error) { toast(problem(error), 'error'); }
      }
      function adder(permission, custom, grantable) {
        const kind = h('select', { class: 'aps-select', style: { width: '110px' }, ariaLabel: 'Person or role' }, h('option', { value: 'user' }, 'Person'), h('option', { value: 'role' }, 'Role'));
        const subject = h('select', { class: 'aps-select', ariaLabel: 'Who' });
        const choices = () => { const list = kind.value === 'role' ? [...roles.values()] : [...people.values()]; fill(subject, h('option', { value: '' }, list.length ? 'Choose…' : kind.value === 'role' ? 'No roles' : 'People are not listed for you'), ...list.map((item) => h('option', { value: item.id }, item.name + (item.email ? ` (${item.email})` : '')))); };
        kind.addEventListener('change', choices); choices();
        const allow = custom ? h('select', { class: 'aps-select', style: { width: '90px' }, ariaLabel: 'On or off' }, h('option', { value: '1' }, 'On'), h('option', { value: '0' }, 'Off')) : null;
        return h('div', { class: 'aps-row', style: { alignItems: 'center' } }, kind, h('div', { class: 'grow' }, subject), allow,
          button({ class: 'small', disabled: !grantable, title: grantable ? 'Give' : 'You can only give a permission you hold yourself', onClick: () => { if (subject.value) void change(permission, kind.value, subject.value, allow ? allow.value === '1' : true); } }, 'Give'));
      }
      const grants = access.grants || [];
      const platform = (access.requirements?.permissions || []).map((permission) => {
        const mine = grants.filter((grant) => grant.permission === permission);
        const grantable = (access.grantable || []).includes(permission);
        const known = access.permission_labels?.[permission] || { label: permission, description: '' };
        return h('div', { class: 'aps-section' }, h('h3', {}, known.label, ' ', h('span', { class: 'aps-pill aps-mono' }, permission)), known.description ? h('p', {}, known.description) : null,
          h('p', {}, 'People who already have this permission use it here as usual. Anyone you add below gets it in this app only, and nowhere else in FirstMate. It is off for everyone else.', grantable ? '' : ' You do not hold this permission yourself, so you cannot give it.'),
          mine.length ? h('div', { class: 'aps-box' }, mine.map((grant) => grantRow(permission, grant))) : null, adder(permission, false, grantable));
      });
      const custom = (access.requirements?.custom || []).map((item) => {
        const key = `custom:${item.key}`;
        const mine = grants.filter((grant) => grant.permission === key);
        return h('div', { class: 'aps-section' }, h('h3', {}, item.label, ' ', h('span', { class: `aps-pill ${item.default ? 'live' : 'off'}` }, item.default ? 'On unless turned off' : 'Off unless given')),
          item.description ? h('p', {}, item.description) : null, mine.length ? h('div', { class: 'aps-box' }, mine.map((grant) => grantRow(key, grant))) : null, adder(key, true, true));
      });
      fill(body, 
        h('div', { class: 'aps-section' }, h('h3', {}, 'Who has this app'), h('p', {}, 'Having an app only puts it in front of someone. What they see inside it is still their own permissions.'), who,
          h('p', { class: 'aps-hint' }, access.visibility === 'everyone' ? 'Everyone in the organization gets it once it is published. You can hide it for a role, a group, a department or a person in People › App experience.' : 'Nobody gets it until you turn it on for a role, a group, a department or a person in People › App experience.'),
          access.source === 'development' ? h('div', { class: 'aps-notice warn' }, icon('fa-triangle-exclamation'), h('span', {}, 'This app is not published, so nobody else has it yet. What you set here applies once it is.')) : null),
        h('div', { class: 'aps-section' }, h('h3', {}, 'Permissions in this app only'), h('p', {}, 'Use this to share something with a person who could not otherwise see it, without giving them that access everywhere. Nothing here is ever on by itself, and you can only give what you hold yourself.')),
        ...(platform.length ? platform : [h('p', { class: 'aps-hint' }, 'This app does not use anything that needs a permission.')]),
        custom.length ? h('div', { class: 'aps-section' }, h('h3', {}, "The app's own permissions"), h('p', {}, 'Switches the app itself declares and checks.')) : null, ...custom,
        access.subjects?.users_unavailable ? h('p', { class: 'aps-hint' }, 'People are not listed because your account cannot see the people directory. You can still give permissions to roles.') : null);
    }

    // --- Settings
    /** options.quiet: a background refresh. Redraws only when the app's details or places changed, and never over an edit. */
    async function drawSettings(options = {}) {
      const panel = panels.settings;
      const current = app();
      const key = JSON.stringify([current.title, current.description, current.icon, current.color, current.status, state.build?.places || []]);
      const shown = JSON.stringify({ title: current.title, description: current.description, icon: current.icon, color: current.color });
      const edited = !!state.settingsDraft && ![state.settingsBase, shown].includes(JSON.stringify(state.settingsDraft));
      if (options.quiet && (key === state.settingsKey || focusIn(panel) || edited)) return;
      state.settingsKey = key;
      const draft = { title: current.title, description: current.description, icon: current.icon, color: current.color };
      state.settingsDraft = draft; state.settingsBase = JSON.stringify(draft);
      const title = h('input', { class: 'aps-input', value: draft.title, maxlength: '60', ariaLabel: 'App name', onInput: () => { draft.title = title.value; } });
      const description = h('textarea', { class: 'aps-textarea', rows: '3', maxlength: '600', ariaLabel: 'What the app does', onInput: () => { draft.description = description.value; } });
      description.value = draft.description;
      const icons = h('div', { class: 'aps-icons', role: 'group', 'aria-label': 'Icon' });
      const swatches = h('div', { class: 'aps-swatches', role: 'group', 'aria-label': 'Color' });
      const paint = () => {
        fill(icons, ...ctx.icons.map((name) => h('button', { type: 'button', 'aria-pressed': String(draft.icon === name), title: name.replace(/^fa-/, '').replace(/-/g, ' '), onClick: () => { draft.icon = name; paint(); } }, icon(name))));
        fill(swatches, ...ctx.colors.map((color) => h('button', { type: 'button', style: { background: color }, 'aria-pressed': String(draft.color === color), title: color, onClick: () => { draft.color = color; paint(); } })));
      };
      paint();
      const keysHost = h('div', { class: 'aps-section' });
      const places = (state.build?.places || []).map((kind) => ctx.placeOf(kind)).filter(Boolean);
      fill(panel, h('div', { class: 'aps-panel-scroll' },
        h('div', { class: 'aps-section' }, h('h3', {}, 'About this app'), h('div', {}, h('span', { class: 'aps-label' }, 'Name'), title), h('div', {}, h('span', { class: 'aps-label' }, 'Description'), description), h('div', {}, h('span', { class: 'aps-label' }, 'Icon'), icons), h('div', {}, h('span', { class: 'aps-label' }, 'Colour'), swatches),
          h('div', {}, button({ class: 'primary', onClick: async () => { try { await api(`/apps/${appId}`, { method: 'PATCH', body: { details: draft } }); await ctx.reloadApp(); root.FirstMateAppHost?.registerApps?.(); toast('Saved.', 'success'); } catch (error) { toast(problem(error), 'error'); } } }, 'Save'))),
        h('div', { class: 'aps-section' }, h('h3', {}, 'Where it appears'), places.length ? h('div', { class: 'aps-box' }, places.map((place) => h('div', { class: 'aps-line' }, icon(place.icon, 'lead'), h('div', { class: 'grow' }, h('span', { class: 't' }, place.label), h('span', { class: 's' }, place.text))))) : h('p', { class: 'aps-hint' }, 'The app does not build yet.'),
          h('div', {}, button({ onClick: () => ctx.ask('Add another place for this app to appear: ') }, icon('fa-plus'), 'Ask the assistant to add a place'))),
        keysHost,
        h('div', { class: 'aps-section' }, h('h3', {}, 'Take it with you'), h('p', {}, 'Download the app as one file: its details and every file, with none of your organization\'s data, people or permissions. Another organization can import it and review it before they publish.'),
          h('div', {}, button({ onClick: exportPackage }, icon('fa-file-export'), 'Download package'))),
        h('div', { class: 'aps-section' }, h('h3', {}, current.status === 'archived' ? 'Archived' : 'Archive'), h('p', {}, current.status === 'archived' ? 'This app is archived. Nobody can open or change it until it is restored.' : 'Archiving takes the app away from everyone and stops changes. Its files, history and saved data are kept, and you can restore it.'),
          h('div', {}, current.status === 'archived' ? button({ onClick: () => setStatus('active') }, 'Restore') : button({ class: 'danger', onClick: () => setStatus('archived') }, 'Archive this app')))));
      void drawKeys(keysHost);
    }
    async function setStatus(status) {
      if (status === 'archived' && !(await root.PlatformUI?.confirm?.('Archive this app? It is taken away from everyone until someone restores it.', { title: 'Archive', okLabel: 'Archive', danger: true }))) return;
      try { await api(`/apps/${appId}`, { method: 'PATCH', body: { status } }); await ctx.reloadApp(); root.FirstMateAppHost?.registerApps?.(); if (status === 'archived') ctx.goHome(); else await drawSettings(); } catch (error) { toast(problem(error), 'error'); }
    }
    async function exportPackage() {
      try {
        const result = await api(`/apps/${appId}/package`);
        const link = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(result.package, null, 2)], { type: 'application/json' })), download: `${clean(app().title).toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'app'}.firstmate-app.json` });
        document.body.append(link); link.click(); setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 4000);
      } catch (error) { toast(problem(error), 'error'); }
    }
    async function drawKeys(host, fresh) {
      let keys = [];
      try { keys = (await api(`/apps/${appId}/keys`)).keys || []; } catch (_) { keys = []; }
      const origin = location.origin;
      const snippet = (key) => `claude mcp add --transport http firstmate-app ${origin}/v1/app-studio/remote/mcp \\\n  --header "Authorization: Bearer ${key}"`;
      const copy = (value) => navigator.clipboard?.writeText(value).then(() => toast('Copied.', 'success'), () => toast('Copy it by hand: select the text.', 'error'));
      fill(host, h('h3', {}, 'Your own coding agent'),
        h('p', {}, 'Let Claude Code, Codex or another coding agent work on this app from your own computer. A key gives that agent the same tools as the assistant here, for this app only: it can read and change the files, check the build and look at the app, and it sees what the app shows when run as you. It cannot publish or change who has the app. Changes it makes show up in the preview as they happen.'),
        fresh ? h('div', { class: 'aps-section' }, h('div', { class: 'aps-notice warn' }, icon('fa-key'), h('span', {}, h('strong', {}, 'Copy this key now. '), 'It is shown once and cannot be read again.')),
          h('div', { class: 'aps-key' }, h('code', {}, fresh.key), button({ class: 'small', onClick: () => copy(fresh.key) }, icon('fa-copy'), 'Copy')),
          h('span', { class: 'aps-label' }, 'Connect it (Claude Code)'), h('pre', { class: 'aps-snippet' }, snippet(fresh.key)),
          h('div', {}, button({ class: 'small', onClick: () => copy(snippet(fresh.key)) }, icon('fa-copy'), 'Copy the command')),
          h('p', { class: 'aps-hint' }, `Any agent that speaks MCP over HTTP can use ${origin}/v1/app-studio/remote/mcp with this key. Plain HTTP works too: GET ${origin}/v1/app-studio/remote describes it.`)) : null,
        keys.length ? h('div', { class: 'aps-box' }, keys.map((key) => h('div', { class: 'aps-line' }, icon('fa-key', 'lead'), h('div', { class: 'grow' }, h('span', { class: 't' }, key.name, ' ', key.active ? null : h('span', { class: 'aps-pill off' }, key.revoked_at ? 'Revoked' : 'Expired')),
          h('span', { class: 's' }, `${key.prefix}… · ${key.uses ? `used ${ago(key.last_used_at)}` : 'never used'} · ${key.active ? `expires ${new Date(key.expires_at).toLocaleDateString()}` : ''}`)),
          key.active ? button({ class: 'danger small', onClick: async () => { if (!(await root.PlatformUI?.confirm?.('Revoke this key? The agent using it stops at its next request.', { title: 'Revoke key', okLabel: 'Revoke', danger: true }))) return; try { await api(`/apps/${appId}/keys/${key.id}`, { method: 'DELETE' }); await drawKeys(host); } catch (error) { toast(problem(error), 'error'); } } }, 'Revoke') : null))) : null,
        h('div', {}, button({ onClick: async () => {
          const name = clean(await root.PlatformUI?.prompt?.('Name this key so you know which agent it is for.', 'Claude Code on my laptop', { title: 'New access key' }));
          if (!name) return;
          try { const made = await api(`/apps/${appId}/keys`, { method: 'POST', body: { name, days: 14 } }); await drawKeys(host, made); } catch (error) { toast(problem(error), 'error'); }
        } }, icon('fa-plus'), 'Create an access key')));
    }

    const focusIn = (panel) => { const active = document.activeElement; return !!active && panel.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.nodeName); };
    /** Something the person is in the middle of in a panel: a focused field, a note typed (Publish) or a choice made (Access). */
    const inUse = (panel) => focusIn(panel) || [...panel.querySelectorAll('textarea, select')].some((field) => field.nodeName === 'SELECT' ? field.selectedIndex > 0 : field.value.trim() !== '');
    // GP-398: what a background refresh (another save, a turn ending, the app's realtime topic) draws: no spinner, only a change.
    const QUIET = { files: () => drawFiles({ quiet: true }), history: () => drawHistory({ quiet: true }), console: () => drawConsole(), publish: () => drawPublish({ quiet: true }), access: () => drawAccess({ quiet: true }), settings: () => drawSettings({ quiet: true }) };
    const DRAW = { preview: async () => { await loadBuild(); mountPreview(); }, files: drawFiles, history: drawHistory, console: drawConsole, publish: drawPublish, access: drawAccess, settings: async () => { if (!state.build) await loadBuild(); await drawSettings(); } };

    /** Something changed elsewhere (a turn ended, files moved, a publish). The preview follows the files by itself; the rest redraw when showing. */
    function refresh(reason) {
      if (state.destroyed) return;
      if (reason === 'console') { if (state.tab === 'console') void drawConsole(); return; }
      if (reason !== 'published') void loadBuild().then(() => {
        const places = manifestPlaces();
        if (!state.drawn.has('preview')) return;
        if (!places.includes(state.surface) || (!state.handle && previewReady())) { mountPreview(); return; }
        if (previewBarKey() !== state.previewBarKey) drawPreviewBar();
        // The frame follows the files by itself when the page hears about them. If it did not (the stream was down), catch it up.
        clearTimeout(state.catchUp);
        state.catchUp = setTimeout(() => { const head = ctx.getApp()?.head_commit_id; if (!state.destroyed && state.handle && head && state.handle.session && state.handle.session.commit_id !== head) state.handle.reload(); }, 900);
      });
      if (state.tab === 'files' && state.editing) return;
      if (state.tab !== 'preview') void QUIET[state.tab]?.();
    }
    function start() { drawTabs(); void show('preview'); }

    return { start, show, openFile, openDiff, refresh, destroy() { state.destroyed = true; state.handle?.destroy(); } };
  }
})();
