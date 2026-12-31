/**
 * Opens a presentation in the shared editor frame, over the page it was opened from.
 *
 *   const result = await FMPresentationEditorHost.open({ orgId, moduleId });
 *   // -> { saved, module } once the editor is closed; saved: a version was published while it was open
 *
 * The slides are the module definition's `renderer` (a paged DocModel). Every change is kept as the presentation's
 * draft; Publish makes it the version proposals use from then on (docs/architecture/presentation-modules.md, "Editing").
 * The head, saving, the assistant and the way back are the editor frame's (libraries/editor-frame), the slides are
 * FMPresentationEditor's. Changing one needs manage_company_settings; the server decides.
 */
(function (global) {
  'use strict';

  const EF = () => global.FirstMateEditorFrame;
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const text = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const lt = (key, fallback) => global.PlatformLanguage?.text?.('documents', key, fallback) ?? fallback;
  const STYLE_ID = 'fm-presentation-editor-host-styles';
  const CSS = `
.fmpeh{position:fixed;inset:0;z-index:2147483210;display:flex;flex-direction:column;background:var(--fm-bg,#f4f6f8);color:var(--fm-text,#101828);font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;padding-top:var(--fm-window-safe-top,env(safe-area-inset-top,0px));animation:fmpeh-in .28s cubic-bezier(.2,.8,.25,1) backwards}
.fmpeh.is-inline{position:absolute;z-index:5;padding-top:0}
.fmpeh.is-leaving{animation:fmpeh-out .18s ease both;pointer-events:none}
.fmpeh-body{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}
.fmpeh .fmaf-pane{overflow:clip}
.fmpeh-slides{height:100%;min-height:0;display:flex;flex-direction:column}
.fmpeh-wait{margin:auto;display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--fm-text-2,#475467);font-size:13px;font-weight:600}
@keyframes fmpeh-in{from{opacity:0;transform:translateY(14px)}}
@keyframes fmpeh-out{to{opacity:0;transform:translateY(10px)}}
@media (prefers-reduced-motion:reduce){.fmpeh,.fmpeh.is-leaving{animation:none}}
`;
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /** The document-modules API for one organization (the same base program-panel.js derives). */
  function moduleRequest(orgId) {
    const api = global.PlatformAPI;
    const base = new URL(api.baseUrl().replace(/\/platform\/?$/, '/document-modules'), location.href).href.replace(/\/$/, '');
    return (path, method = 'GET', body) => api.request(`${base}/organizations/${encodeURIComponent(orgId)}${path}`, { method, ...(body === undefined ? {} : { body }) });
  }

  let active = null;

  /**
   * options: { orgId, moduleId, container? (drawn inside it instead of over the page), request?, scope? (what the slides
   * are filled with that the host knows: `{ customer }`), agent? (false: without the assistant), thread? (the conversation it goes
   * on in), tab? (the portal tab it is on), backLabel?, onSaved?(presentation) }
   * `request(path, method, body)` replaces the default API client (tests, other hosts).
   */
  function open(options) {
    const opts = obj(options);
    const orgId = text(opts.orgId) || text(global.Portal?.cfg?.userOrgId) || text(global.__APP?.userOrgId);
    const moduleId = text(opts.moduleId);
    if (!moduleId) return Promise.reject(new Error('FMPresentationEditorHost.open: moduleId required'));
    if (!global.FMPresentationEditor || !EF()) return Promise.reject(new Error('The presentation editor is not loaded.'));
    if (active) return active.done;
    ensureStyles();
    const request = typeof opts.request === 'function' ? opts.request : moduleRequest(orgId);
    const at = (path = '') => `/presentation-modules/${encodeURIComponent(moduleId)}/${path}`;
    const call = async (path, method, body) => obj(obj(await request(at(path), method, body)).presentation);
    const overlay = document.createElement('div');
    overlay.className = opts.container ? 'fmpeh is-inline' : 'fmpeh';
    overlay.setAttribute('data-fm-presentation-editor', moduleId);
    overlay.innerHTML = '<div class="fmpeh-body"></div>';
    (opts.container || document.body).appendChild(overlay);
    const host = overlay.firstChild;

    let open = null;        // the presentation as last read: name, layout, revision, version, has_draft
    let editor = null;
    let head = null;
    let place = null;       // where the workspace put the editor: { el, frame }
    let workspace = null;
    let broken = null;
    let baseline = '';
    let rename = '';        // a name typed and not saved yet
    let busy = false;       // publishing
    let published = null;
    let closing = false;
    let unfollow = null;
    let settleDone;
    const done = new Promise((resolve) => { settleDone = resolve; });
    const listeners = new Set();
    // What the slides are filled with: the company and "your customer" (the server's `company`, as in the card's picture),
    // what the host knows better (`scope`: this customer), and sample prices.
    const branding = obj(global.__APP?.orgBranding || global.Portal?.cfg?.branding), sample = global.FMRoofingPresentation;
    let company = {}, media = null;
    const tell = () => { listeners.forEach((fn) => fn()); };

    // ---------------------------------------------------------------- saving
    const saver = EF().saver({ after: 900, onState: tell, save: async () => {
      const name = rename;
      const next = await call('draft', 'PUT', { ...(baseline ? { layout: JSON.parse(baseline) } : {}), ...(name ? { name } : {}), ...(open.revision ? { expected_revision: open.revision } : {}) });
      if (rename === name) rename = '';
      open = { ...open, ...next, layout: open.layout };
    } });
    const settle = (doc = editor?.getDocument()) => { const next = doc && JSON.stringify(doc); if (!next || next === baseline) return; baseline = next; saver.touch(); };
    const flush = async () => { if (editor) settle(); await saver.flush(); };
    const source = {
      get name() { return rename || text(open?.name); },
      async rename(name) { rename = name; tell(); saver.touch(); await saver.flush(); if (saver.state === 'error') throw saver.error; },
      state: () => {
        if (!open) return { id: 'loading' };
        if (saver.state !== 'saved') return { id: saver.state, text: saver.state === 'error' ? text(saver.error?.message) : '' };
        return open.has_draft ? { id: 'draft', text: lt('present_draft_tip', 'Saved, not published. New proposals still use the published one.') } : { id: 'published', text: lt('present_published_tip', 'New proposals use it') };
      },
      subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      retry: () => saver.retry(),
      /** Changed elsewhere: theirs is read again, or this is saved over it. */
      async settle(mine) {
        const next = await call('editing');
        if (mine) { open = { ...open, revision: next.revision, has_draft: next.has_draft }; return saver.settle(true); }
        rename = '';
        await saver.settle(false);
        return take(next);
      }
    };
    /** What was read again is shown in place, as one undo step; what is being typed here is never replaced. */
    function take(next) {
      if (closing || !next.layout || saver.dirty) return;
      const drawn = JSON.stringify(next.layout) !== JSON.stringify(open.layout);
      open = next;
      if (drawn && editor && JSON.stringify(next.layout) !== baseline) { editor.setDocument(clone(next.layout), { source: 'agent' }); baseline = JSON.stringify(editor.getDocument()); }
      tell();
    }
    const reload = async () => { if (closing || saver.dirty || saver.state === 'saving' || !open) return; const next = await call('editing').catch(() => null); if (next && next.revision !== open.revision) take(next); };
    async function publish() {
      if (busy) return;
      busy = true; tell();
      try {
        await flush();
        if (saver.state !== 'saved') return;
        open = { ...open, ...await call('publish', 'POST', open.revision ? { expected_revision: open.revision } : {}), layout: open.layout };
        published = { id: open.id || moduleId, name: open.name, kind: 'presentation', version: open.version };
        EF().toast(lt('present_published', 'Published. New proposals use it.'), true);
        try { opts.onSaved?.(published); } catch (error) { /* the host's own */ }
      } catch (error) { EF().toast(text(error?.message) || lt('present_publish_failed', 'It could not be published.'), false); }
      finally { busy = false; tell(); }
    }
    async function discard() {
      try { await flush(); const next = await call('draft', 'DELETE'); take(next); }
      catch (error) { EF().toast(text(error?.message) || lt('present_discard_failed', 'The changes could not be discarded.'), false); }
    }

    // ---------------------------------------------------------------- editor
    const makeHead = () => EF().head({
      ...place.frame, source, kind: 'presentation', icon: 'fa-desktop', nameLabel: lt('present_name', 'Name'), untitled: lt('present_untitled', 'Untitled'),
      actions: () => [
        { id: 'publish', label: lt('present_publish', 'Publish'), icon: 'fa-rocket', tip: lt('present_publish_tip', 'New proposals use what you publish'), hidden: !open?.has_draft && saver.state === 'saved', disabled: busy || !open, busy, run: () => void publish() },
        { id: 'present', label: lt('present_go', 'Present'), icon: 'fa-play', primary: true, disabled: !open, run: () => editor?.present() }
      ],
      menu: () => (open?.has_draft ? [{ label: lt('present_discard', 'Discard changes'), icon: 'fa-rotate-left', danger: true, run: () => void discard() }] : [])
    });
    const selected = () => {
      const picked = editor?.selected?.();
      return { ...(editor ? { slide_id: editor.currentSlide() } : {}), ...(picked ? { selected_id: picked.id, selected_kind: picked.kind, selected_name: picked.name } : {}) };
    };
    function mount() {
      if (!place || !open || closing) return;
      const slide = editor?.currentSlide?.();
      editor?.destroy(); head?.destroy();
      head = makeHead();
      place.el.innerHTML = '';
      editor = global.FMPresentationEditor.mount(place.el, {
        document: baseline ? JSON.parse(baseline) : clone(open.layout),
        shell: (extra) => head.shell(extra), palette: EF().palette('presentation'),
        ...(company.theme ? { theme: company.theme } : {}), themeContext: opts.themeContext || { branding, ...(company.theme_vars ? { overrides: company.theme_vars } : {}) },
        media: opts.media || (media ||= global.FMPresentationMedia?.create({ orgId, owner: { type: 'document_template', id: moduleId }, dropped: (id) => editor?.dropMedia(id) })),
        scope: { org: company.org, customer: company.customer, ...obj(opts.scope) }, ...(sample ? { sampleState: sample.priceSample(sample.sampleState(text(obj(obj(open.layout?.metadata).presentation).deck))), priceSample: sample.priceSample } : {}),
        chrome: { orgId },
        agent: place.frame.agent,
        // A slide that plays another presentation plays it here too, as it is published.
        openPresentation: async (id) => { const played = obj(obj(await request(`/presentation-modules/${encodeURIComponent(id)}/play`, 'GET')).presentation); return { document: played.layout, widgetData: obj(played.widgetData), theme: played.theme, themeContext: { branding, overrides: obj(played.theme_vars) } }; },
        presentations: async () => (obj(await request('/presentation-modules', 'GET')).modules || []).filter((entry) => entry.id !== moduleId).map((entry) => ({ id: entry.id, name: entry.name })),
        onChange: (doc) => settle(doc)
      });
      if (slide) editor.showSlide(slide);
      const mounted = JSON.stringify(editor.getDocument());
      if (!baseline) baseline = mounted;
    }
    function unmount() { if (editor) settle(); head?.destroy(); head = null; editor?.destroy(); editor = null; place = null; }
    const failure = () => { if (!place) return; place.el.innerHTML = `<div class="fmpeh-wait" role="alert"><span>${esc(text(broken?.message) || lt('present_open_failed', 'The presentation could not be opened.'))}</span><button type="button" class="efr-btn">${esc(lt('present_close', 'Close'))}</button></div>`; place.el.querySelector('button').addEventListener('click', () => void close()); };

    // ------------------------------------------------------------- open, close
    const beforeUnload = (event) => { if (saver.dirty || saver.state === 'saving' || media?.busy()) { event.preventDefault(); event.returnValue = ''; } };
    async function close() {
      if (closing) return;
      if (open) await flush();
      // What could not be saved is still here, and the head says so: nothing is thrown away by closing.
      if (saver.dirty) { EF().toast(lt('present_not_saved', 'Your last change is not saved yet.'), false); return; }
      closing = true;
      active = null;
      global.removeEventListener('beforeunload', beforeUnload);
      unfollow?.();
      void saver.destroy();
      overlay.classList.add('is-leaving');
      let gone = false;
      const finish = () => { if (gone) return; gone = true; workspace?.close(); if (place) unmount(); overlay.remove(); settleDone({ saved: !!published, module: published }); };
      if (global.matchMedia?.('(prefers-reduced-motion: reduce)').matches) finish();
      else { overlay.addEventListener('animationend', (event) => { if (event.target === overlay) finish(); }); setTimeout(finish, 320); }
    }

    active = { done, close };
    global.addEventListener('beforeunload', beforeUnload);
    const ready = Promise.resolve().then(() => request(at('editing'))).then((answer) => {
      const found = obj(obj(answer).presentation);
      company = obj(obj(answer).company);
      if (!Array.isArray(obj(found.layout).pages)) throw new Error(lt('present_not_slides', 'This presentation is not made of slides.'));
      open = found; tell(); mount();
      unfollow = global.PlatformRealtime?.subscribe?.(orgId, `documents.presentation.${moduleId}`, (message) => {
        const change = obj(obj(message).payload || message);
        if (open && change.revision !== open.revision) void reload();
      }, { onResync: () => void reload() }) || null;
      if (closing) unfollow?.();
    }).catch((error) => { broken = error; failure(); });
    async function openWorkspace() {
      const opened = await EF().workspace(host, {
        orgId, kind: 'presentation', flowId: 'presentation_edit', agent: opts.agent !== false, tab: text(opts.tab), ...(text(opts.thread) ? { thread: text(opts.thread) } : {}), subject: { presentation_id: moduleId }, ready,
        back: { label: text(opts.backLabel) || lt('present_close', 'Close'), run: () => void close() },
        widget: { id: 'presentation', label: () => lt('present_widget', 'Presentation'),
          mount(el, frame) {
            el.insertAdjacentHTML('beforeend', '<div class="fmpeh-slides"><div class="efr-wait" role="status"></div></div>');
            place = { el: el.lastElementChild, frame };
            if (open) mount(); else if (broken) failure();
            return { refresh() {}, destroy: unmount };
          } },
        context: selected,
        // The assistant reads the slides as they are saved, and what it changed is read back when its answer is there.
        onTurn: (phase) => { if (phase === 'sent') void flush(); },
        onReply: () => void reload(),
        redraw: () => { if (closing) return; if (editor) settle(); workspace?.close(); if (place) unmount(); void openWorkspace(); }
      });
      workspace = opened;
      if (closing) opened.close();
    }
    void openWorkspace();
    return done;
  }

  global.FMPresentationEditorHost = { open, close() { return active?.close(); }, isOpen: () => !!active };
})(window);
