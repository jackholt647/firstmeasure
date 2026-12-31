/* Website forms: an organization's list of them, and what a new one starts from (docs/architecture/forms.md).
 *
 * The same component is mounted in Templates' Forms section (documents/studio.js: `look: 'templates'`, Templates' own
 * tiles under Templates' own bar, New in Templates' header, the editor in Templates' workspace through `ctx.workspace`)
 * and as the Forms page of Views' settings (crm/settings-sources.js: rows that also say what becomes of a lead, with the
 * starting points under them, the editor over the whole window).
 * Each place keeps its own gate and the server checks every read and write (manage_company_settings). Call scripts and
 * workflows are not here: they are Templates' Workflows (flows/flow-editor.js).
 *
 * A form opens in the form editor (settings/form-editor.js), which edits it on the form itself; it is loaded when the
 * first form is opened (docs/architecture/lazy-apps.md).
 *
 * mount(host, ctx) returns the handle Templates uses: rows(), query(text), shown(), makeOptions(), create(), open(id,
 * place), destroy().
 */
(function(root){
  'use strict';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const clean = (value) => String(value ?? '').trim();
  const controllers = new WeakMap();
  /** Copy goes through the language catalog (settings namespace); new wording needs a new key. */
  const T = (key, english, values) => {
    const text = root.PlatformLanguage?.text?.('settings', key, english, values) ?? english;
    return values && text === english ? english.replace(/\{(\w+)\}/g, (match, name) => (name in values ? String(values[name]) : match)) : text;
  };
  const STATUS = { live: ['ok', 'fa-circle-check', () => T('fw_live', 'Live')], draft: ['muted', 'fa-pen', () => T('fw_draft', 'Draft')], paused: ['warn', 'fa-pause', () => T('fw_paused', 'Paused')] };
  const PURPOSE = { booking: ['fa-calendar-check', () => T('fw_booking', 'Appointment booking')], estimate: ['fa-calculator', () => T('fw_instant_estimate', 'Instant estimate')], lead: ['fa-address-card', () => T('fw_lead', 'Lead form')] };
  const statusOf = (form) => STATUS[form.status] ? form.status : 'draft';
  const purposeOf = (form) => form.features?.appointment ? 'booking' : form.features?.estimate ? 'estimate' : 'lead';

  function injectCss(){
    if (document.getElementById('fmFormsSettingsCss')) return;
    const style = document.createElement('style');
    style.id = 'fmFormsSettingsCss';
    style.textContent = `
      .fms-root{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--fm-text,#17212b)}.fms-root *,.fms-dialog *{box-sizing:border-box}
      .fms-scroll{flex:1;min-height:0;overflow-y:auto;padding:2px 2px 24px}
      .fms-state{display:grid;place-items:center;align-content:center;gap:12px;min-height:240px;color:var(--fm-text-3,#667085);font-size:13px;font-weight:700}
      .fms-spinner{width:24px;height:24px;border-radius:50%;border:3px solid var(--fm-border,#e4e7ec);border-top-color:var(--primary,#d93025);animation:fms-spin .8s linear infinite}@keyframes fms-spin{to{transform:rotate(1turn)}}
      .fms-btn{appearance:none;border:1px solid var(--fm-border,#d0d5dd);background:var(--fm-surface,#fff);color:var(--fm-text-2,#344054);border-radius:10px;height:34px;padding:0 13px;font:inherit;font-size:12.5px;font-weight:750;cursor:pointer}.fms-btn:hover{background:var(--fm-hover,#f9fafb)}
      .fms-icon-btn{appearance:none;border:0;background:transparent;color:var(--fm-text-3,#667085);width:32px;height:32px;border-radius:9px;display:inline-grid;place-items:center;cursor:pointer;font-size:12.5px}.fms-icon-btn:hover{background:var(--fm-hover,#f2f4f7);color:var(--fm-text,#101828)}
      .fms-list{display:grid;grid-template-columns:minmax(0,1fr);gap:8px}
      .fms-row{display:flex;gap:14px;align-items:center;padding:11px 12px 11px 14px;border:1px solid var(--fm-border,#e4e7ec);border-radius:14px;background:var(--fm-surface,#fff);cursor:pointer;color:inherit}
      .fms-row:hover{border-color:var(--fm-border-strong,#c7cdd6);box-shadow:0 2px 10px rgba(16,24,40,.06);transform:translateY(-1px)}
      .fms-row-icon{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;background:var(--fm-hover,#f2f4f7);color:var(--fm-text-2,#475467);font-size:16px}
      .fms-row-text{flex:1;min-width:0}.fms-row-text>*{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fms-row-text b{font-size:14px}.fms-row-text small{margin-top:2px;color:var(--fm-text-3,#667085);font-size:12px}
      .fms-row-text>.fms-becomes{display:flex;flex-wrap:wrap;gap:2px 14px;white-space:normal}.fms-becomes>span{display:inline-flex;align-items:center;gap:6px;min-width:0}.fms-becomes i{width:13px;color:var(--fm-text-4,#98a2b3);font-size:10.5px;text-align:center}
      .fms-pill{flex:none;display:inline-flex;align-items:center;height:22px;padding:0 9px;border-radius:999px;font-size:11px;font-weight:800;white-space:nowrap;background:color-mix(in srgb,var(--tone,#667085) 14%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--tone,#667085) 72%,var(--fm-text,#101828))}
      .fms-pill.ok{--tone:#079455}.fms-pill.warn{--tone:#dc6803}
      .fms-start{margin-top:22px}.fms-start h4{margin:0 0 10px;font-size:13px;font-weight:800;color:var(--fm-text-2,#475467)}
      .fms-first{max-width:980px}.fms-first h3{margin:4px 0 14px;font-size:17px;color:var(--fm-text,#101828)}
      .fms-templates{display:grid;grid-template-columns:repeat(auto-fill,minmax(164px,1fr));gap:10px;text-align:left}
      .fms-template{--tone:#475467;appearance:none;border:1px solid color-mix(in srgb,var(--tone) 22%,var(--fm-border,#e4e7ec));border-radius:14px;background:color-mix(in srgb,var(--tone) 7%,var(--fm-surface,#fff));padding:12px;text-align:left;cursor:pointer;font:inherit;color:inherit;display:flex;flex-direction:column;gap:9px;min-height:112px}
      .fms-template:hover{border-color:var(--tone);box-shadow:0 4px 14px rgba(16,24,40,.08);transform:translateY(-1px)}.fms-template[disabled]{opacity:.55}
      .fms-template i.ico{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:var(--tone);color:#fff;font-size:15px;flex:none}
      .fms-template b{font-size:13.5px;line-height:1.25;color:var(--fm-text,#101828)}
      .fms-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:auto}
      .fms-tag{display:inline-flex;align-items:center;gap:4px;height:20px;padding:0 7px;border-radius:999px;background:color-mix(in srgb,var(--tone) 14%,var(--fm-surface,#fff));color:color-mix(in srgb,var(--tone) 70%,var(--fm-text,#101828));font-size:10.5px;font-weight:800;white-space:nowrap}.fms-tag i{font-size:9px}
      .fms-template.own{--tone:var(--primary-readable,var(--primary,#d93025));background:var(--fm-surface,#fff);border:1px dashed var(--fm-border-strong,#d0d5dd)}
      .fms-template.own i.ico{background:var(--fm-brand-soft,rgba(217,48,37,.1));color:var(--primary-readable,var(--primary,#d93025))}
      .fm-settings-fullscreen{position:relative}.fm-settings-fullscreen>:not(.fms-fs-layer){visibility:hidden}
      .fms-fs-layer{position:absolute;inset:0;z-index:30;display:flex;padding:10px;background:var(--fm-surface-muted,var(--fm-bg,#eef0f3));box-sizing:border-box;animation:fms-fs-in .2s ease both}.fms-fs-layer.is-fixed{position:fixed}
      @media(max-width:900px){.fms-fs-layer{padding:0}}
      .fms-fs-layer.is-leaving{animation:fms-fs-out .16s ease both}
      @keyframes fms-fs-in{from{opacity:0;transform:scale(.99)}}@keyframes fms-fs-out{to{opacity:0;transform:scale(.99)}}
      .fms-editor{flex:1;min-width:0;min-height:0;height:100%;display:flex;flex-direction:column;position:relative}
      .fms-dialog{border:0;border-radius:18px;padding:0;width:min(880px,calc(100vw - 32px));max-height:calc(100vh - 48px);background:var(--fm-surface,#fff);color:var(--fm-text,#101828);box-shadow:0 30px 80px rgba(16,24,40,.3)}.fms-dialog::backdrop{background:rgba(16,24,40,.45)}
      .fms-dialog-head{display:flex;align-items:center;justify-content:space-between;padding:14px 14px 8px 22px}.fms-dialog-head h3{margin:0;font-size:17px}.fms-dialog-body{padding:4px 22px 24px;overflow-y:auto;max-height:calc(100vh - 140px)}
      .fms-dialog[open]{animation:fms-rise .2s ease both}.fms-dialog.is-leaving{animation:fms-fs-out .14s ease both}
      @keyframes fms-rise{from{opacity:0;transform:translateY(6px)}}
      .fms-list>.fms-row,.fms-templates>.fms-template{animation:fms-rise .2s ease both}
      .fms-row,.fms-template,.fms-btn,.fms-icon-btn{transition:border-color .15s,box-shadow .15s,transform .15s,background .15s}
      .fms-root :is(button,[role=button]):focus-visible,.fms-dialog button:focus-visible{outline:2px solid var(--primary-readable,#1570ef);outline-offset:1px}
      @media(max-width:1200px){.fms-root{height:auto}}
      @media(prefers-reduced-motion:reduce){.fms-root *,.fms-dialog,.fms-fs-layer{animation:none!important;transition:none!important}}
    `;
    document.head.appendChild(style);
  }
  const calm = () => !!root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /** Plays an element's way out, then takes it away. */
  function leave(el, done){
    let gone = false;
    const finish = () => { if (!gone) { gone = true; done(); } };
    if (calm() || !el.isConnected) { finish(); return; }
    el.classList.add('is-leaving');
    el.addEventListener('animationend', (event) => { if (event.target === el) finish(); });
    setTimeout(finish, 260);
  }

  /**
   * Settings full screen: something opened from a settings page fills the whole space it is in, over its title and tabs.
   *   FirstMateSettingsFullScreen.open(fromElement) -> { body, close() }
   */
  const fullScreen = root.FirstMateSettingsFullScreen || {
    open(from){
      // Settings' own space, or a host that names one (Views' settings: `data-fms-space`).
      const space = from?.closest?.('.cs-wrap')?.parentElement || from?.closest?.('[data-fms-space]') || null;
      const layer = document.createElement('div');
      layer.className = `fms-fs-layer${space ? '' : ' is-fixed'}`;
      const body = document.createElement('div');
      layer.append(body);
      (space || document.body).append(layer);
      space?.classList.add('fm-settings-fullscreen');
      return { body, close(){
        if (space && [...space.querySelectorAll(':scope>.fms-fs-layer:not(.is-leaving)')].every((el) => el === layer)) space.classList.remove('fm-settings-fullscreen');
        leave(layer, () => layer.remove());
      } };
    }
  };
  root.FirstMateSettingsFullScreen = fullScreen;

  let editorLoading = null;
  /** The form editor: waiting on the portal page until a form is opened, loaded from /libraries elsewhere. */
  function formEditor(){
    if (root.FirstMateFormEditor) return Promise.resolve(root.FirstMateFormEditor);
    return editorLoading ||= (async () => {
      const load = (src, ready) => ready() ? null : new Promise((resolve, reject) => {
        const tag = document.createElement('script');
        tag.src = src;
        tag.onload = () => (ready() ? resolve() : reject(new Error(src)));
        tag.onerror = () => { tag.remove(); reject(new Error(src)); };
        document.head.append(tag);
      });
      try {
        const apps = root.FirstMateEmbeddableApps;
        if (apps?.need) await Promise.all([apps.need('FirstMateEditorFrame'), apps.need('FirstMateFormEditor')]).catch(() => null);
        await load('/libraries/editor-frame/editor-frame.js', () => !!root.FirstMateEditorFrame);
        await load('/libraries/apps/settings/form-editor.js', () => !!root.FirstMateFormEditor);
        return root.FirstMateFormEditor;
      } catch (_) {
        editorLoading = null;
        throw new Error(T('fw_editor_missing', 'The form editor could not be loaded.'));
      }
    })();
  }

  function mount(host, ctx){
    injectCss();
    controllers.get(host)?.destroy();
    const api = root.FormsAPI, orgId = ctx.orgId, tiled = ctx.look === 'templates';
    const toast = (title, body, ok = true) => ctx.showToast?.(title, body, ok);
    const ask = (message, options) => ctx.confirm ? ctx.confirm(message, options) : Promise.resolve(root.confirm(message));
    const failed = (error) => toast(T('fw_failed', 'That did not work.'), error.message, false);
    const state = { context: null, forms: [], allowed: false, query: '', hidden: { status: new Set(), purpose: new Set() }, editor: null, screen: null, destroyed: false };
    host.innerHTML = '<div class="fms-root"><div class="fms-state"><div class="fms-spinner" role="status"></div></div></div>';
    const rootEl = host.firstElementChild;
    const byId = (id) => state.forms.find((form) => form.id === id);

    // --- the list ------------------------------------------------------------
    const lineOf = (form) => {
      const count = Number(form.submissions?.count || 0);
      return [PURPOSE[purposeOf(form)][1](), ...(tiled ? [STATUS[statusOf(form)][2]()] : []), form.has_unpublished_changes && form.published ? T('fw_unpublished', 'Unpublished changes') : '', count === 1 ? T('fw_submission_one', '1 submission') : count ? T('fw_submissions_count', '{count} submissions', { count: count.toLocaleString() }) : ''].filter(Boolean).join(' \u00b7 ');
    };
    /** Each form as a list reads it. */
    const rows = () => state.forms.map((form) => ({ id: form.id, name: form.name, kind: 'website_form', status: statusOf(form), purpose: purposeOf(form), icon: PURPOSE[purposeOf(form)][0], line: lineOf(form), submissions: Number(form.submissions?.count || 0), updated_at: form.updated_at }));
    function matching(){
      const words = state.query.toLowerCase().split(/\s+/).filter(Boolean);
      return rows().filter((row) => !state.hidden.status.has(row.status) && !state.hidden.purpose.has(row.purpose) && words.every((word) => `${row.name} ${row.line}`.toLowerCase().includes(word)));
    }
    /** What the bar's "Shown" control needs: its words, and the sections and `set` that AppSlots.shown takes. */
    function shown(){
      const all = rows(), section = (id, label, icon, entries) => ({ id, label, icon, options: Object.entries(entries).map(([key, entry]) => ({ id: key, label: entry.at(-1)(), icon: entry.at(-2), count: all.filter((row) => row[id] === key).length, on: !state.hidden[id].has(key) })).filter((option) => option.count || !option.on) });
      const sections = () => [section('purpose', T('fw_kinds', 'Kinds'), 'fa-layer-group', PURPOSE), section('status', T('fw_status', 'Status'), 'fa-circle-half-stroke', STATUS)];
      const partly = sections().filter((entry) => entry.options.some((option) => !option.on)), names = partly.map((entry) => entry.options.filter((option) => option.on).map((option) => option.label).join(', '));
      return {
        label: !partly.length ? T('fw_everything', 'Everything') : names.every(Boolean) ? names.join(' \u00b7 ') : T('fw_nothing', 'Nothing'), pressed: partly.length > 0, title: T('fw_shown_title', 'Shown in this list'), sections,
        set(id, ids, value){ for (const key of ids) state.hidden[id][value ? 'delete' : 'add'](key); draw(); }
      };
    }
    const menuButton = (row) => { const label = T('fw_actions', 'Actions'); return `<button type="button" class="${tiled ? 'fmdx-icon-btn' : 'fms-icon-btn'}" data-card-menu data-act="menu" data-id="${esc(row.id)}" aria-label="${esc(label)}" data-fm-tooltip="${esc(label)}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>`; };
    // Templates' own icon tile (documents.css), as its Workflows are drawn.
    const tile = (row) => `<div class="fmdx-tile fmdx-tile-compact" role="listitem" data-row="${esc(row.id)}"><button type="button" class="fmdx-tile-open" data-act="open" data-id="${esc(row.id)}"><span class="fmdx-thumb fmdx-thumb-icon"><i class="fas ${esc(row.icon)}" aria-hidden="true"></i></span><span class="fmdx-tile-info"><strong>${esc(row.name)}</strong><small><span>${esc(row.line)}</span></small></span></button>${menuButton(row)}</div>`;
    /** What becomes of a lead from it, where the host says (`ctx.becomes(form)` -> [{ icon, label }]). */
    const becomes = (row) => { const all = ctx.becomes?.(byId(row.id)) || []; return all.length ? `<small class="fms-becomes">${all.map((one) => `<span><i aria-hidden="true" class="fas ${esc(one.icon)}"></i>${esc(one.label)}</span>`).join('')}</small>` : ''; };
    const line = (row) => `<div class="fms-row" role="button" tabindex="0" data-row="${esc(row.id)}" data-act="open" data-id="${esc(row.id)}"><span class="fms-row-icon"><i class="fas ${esc(row.icon)}" aria-hidden="true"></i></span><span class="fms-row-text"><b>${esc(row.name)}</b><small>${esc(row.line)}</small>${becomes(row)}</span><span class="fms-pill ${STATUS[row.status][0]}">${esc(STATUS[row.status][2]())}</span>${menuButton(row)}</div>`;

    const TONES = { General: '#1570ef', Scheduling: '#7a5af8', Estimates: '#079455', Staff: '#e04f16' };
    const tag = (icon, label) => `<span class="fms-tag"><i aria-hidden="true" class="fas ${icon}"></i>${esc(label)}</span>`;
    const tagsOf = (template) => template.category === 'Staff' ? tag('fa-user-tie', T('fw_staff', 'Your team'))
      : template.category === 'Scheduling' ? tag('fa-calendar-check', T('fw_tag_booking', 'Booking')) : template.category === 'Estimates' ? tag('fa-dollar-sign', T('fw_tag_estimate', 'Estimate')) : tag('fa-address-card', T('fw_tag_lead', 'Lead'));
    /** What a new form starts from. One the organization cannot use is not offered. */
    const starts = () => state.context.templates.filter((template) => template.id !== 'blank' && template.available);
    const gallery = () => `<div class="fms-templates"><button type="button" class="fms-template own" data-act="create" data-template="blank"><i aria-hidden="true" class="ico fas fa-plus"></i><b>${esc(T('fw_own', 'Create your own'))}</b></button>${starts().map((template) => `<button type="button" class="fms-template" style="--tone:${TONES[template.category] || '#475467'}" data-act="create" data-template="${esc(template.id)}"><i aria-hidden="true" class="ico fas ${esc(template.icon)}"></i><b>${esc(template.name)}</b><span class="fms-tags">${tagsOf(template)}</span></button>`).join('')}</div>`;

    /** Draws the list. Drawn again, only the forms that differ change, so a menu, the scroll and the focus stay. */
    function draw(){
      if (state.destroyed || !state.context) return;
      const found = matching(), page = !state.forms.length ? 'first' : !found.length ? 'none' : 'list';
      if (rootEl.dataset.page !== page || page !== 'list') {
        rootEl.dataset.page = page;
        rootEl.innerHTML = page === 'first' ? `<div class="fms-scroll fms-first"><h3>${esc(T('fw_first', 'Create your first form'))}</h3>${gallery()}</div>`
          : page === 'none' ? `<div class="fms-scroll"><div class="fms-state">${esc(T('fw_none', 'Nothing matches'))}<button type="button" class="fms-btn" data-act="show-all">${esc(T('fw_show_all', 'Show everything'))}</button></div></div>`
            : `<div class="fms-scroll"><div class="${tiled ? 'fmdx-tile-grid fmdx-tile-grid-compact' : 'fms-list'}" role="list" data-rows></div>${tiled ? '' : `<div class="fms-start"><h4>${esc(T('fw_create', 'Create new'))}</h4>${gallery()}</div>`}</div>`;
      }
      const list = rootEl.querySelector('[data-rows]');
      if (!list) return;
      const now = new Map([...list.children].map((el) => [el.dataset.row, el]));
      found.forEach((row, index) => {
        const html = (tiled ? tile : line)(row);
        let el = now.get(row.id);
        now.delete(row.id);
        if (!el || el.drawnAs !== html) {
          const fresh = document.createRange().createContextualFragment(html).firstElementChild;
          fresh.drawnAs = html;
          el?.replaceWith(fresh);
          el = fresh;
        }
        if (list.children[index] !== el) list.insertBefore(el, list.children[index] || null);
      });
      for (const el of now.values()) el.remove();
    }

    // --- making, opening and what the menu does --------------------------------
    async function make(templateId, name = ''){
      const own = templateId === 'blank' ? T('fw_new_form', 'New form') : '';
      const form = await api.create(orgId, { template: templateId, ...(clean(name) || own ? { name: clean(name) || own } : {}) });
      state.forms.unshift(form);
      return form;
    }
    async function duplicate(form){
      try {
        const copy = await api.duplicate(orgId, form.id);
        state.forms.unshift(copy);
        toast(T('fw_duplicated', 'Duplicated'), copy.name, true);
        await openEditor(copy);
      } catch (error) { failed(error); }
    }
    async function remove(form){
      const question = form.published ? T('fw_delete_live', 'Delete "{name}"? It stops working on your website. Leads it made are kept.', { name: form.name }) : T('fw_delete_ask', 'Delete "{name}"?', { name: form.name });
      if (!(await ask(question, { title: T('fw_delete', 'Delete'), okLabel: T('fw_delete', 'Delete'), danger: true }))) return;
      try {
        await api.remove(orgId, form.id);
        state.forms = state.forms.filter((entry) => entry.id !== form.id);
        toast(T('fw_deleted', 'Deleted'), form.name, true);
        closeEditor({ drop: true });
        draw();
      } catch (error) { failed(error); }
    }
    let opening = 0;
    async function openEditor(form, place = ''){
      if (!form) return;
      const token = ++opening;
      closeEditor({ keepRoute: true });
      const screen = state.screen = ctx.workspace?.() || fullScreen.open(host);
      screen.body.classList.add('fms-editor');
      screen.body.innerHTML = '<div class="fms-state"><div class="fms-spinner" role="status"></div></div>';
      ctx.onNavigate?.(form.id);
      try {
        const library = await formEditor();
        if (token !== opening || state.destroyed) return;
        state.editor = library.open(screen.body, {
          orgId, form, context: state.context, branding: ctx.branding, roles: ctx.roles, place, ...(tiled ? { tab: 'documents_studio' } : {}),
          back: { label: T('fw_forms', 'Forms'), run: () => closeEditor() },
          confirm: ask, toast, openProject: ctx.openProject, duplicate, remove,
          onForm: (saved) => { const at = state.forms.findIndex((entry) => entry.id === saved.id); if (at >= 0) state.forms[at] = saved; }
        });
      } catch (error) {
        if (token !== opening) return;
        closeEditor();
        failed(error);
      }
    }
    /** Back to the list, at once: what was typed last is saved behind it. */
    function closeEditor({ drop = false, keepRoute = false } = {}){
      const { editor, screen } = state;
      if (!screen) return;
      state.editor = state.screen = null;
      if (!keepRoute) opening += 1;
      const saved = editor?.close({ drop });
      screen.close();
      if (keepRoute || state.destroyed) return;
      ctx.onNavigate?.('');
      draw();
      if (!drop) void Promise.resolve(saved).then(() => reload()).catch(() => {});
    }
    async function reload(){
      const forms = await api.list(orgId);
      if (state.destroyed || state.screen) return;
      state.forms = forms;
      draw();
    }
    function openMenu(trigger){
      const form = byId(trigger.dataset.id);
      if (!form) return;
      const entries = [
        { icon: 'fa-pen', label: T('fw_edit', 'Edit'), run: () => openEditor(form) },
        { icon: 'fa-code', label: T('fw_add_to_website', 'Add to website'), run: () => openEditor(form, 'embed') },
        { icon: 'fa-inbox', label: T('fw_submissions', 'Submissions'), run: () => openEditor(form, 'submissions') },
        { icon: 'fa-copy', label: T('fw_duplicate', 'Duplicate'), run: () => duplicate(form) },
        { icon: 'fa-trash', label: T('fw_delete', 'Delete'), danger: true, run: () => remove(form) }
      ];
      if (typeof ctx.menu === 'function') { ctx.menu(trigger, entries.map(({ run, ...entry }) => ({ ...entry, onSelect: () => void run() }))); return; }
      void formEditor().then(() => root.FirstMateEditorFrame.menu(trigger, entries)).catch(failed);
    }
    const ACTS = {
      menu: openMenu,
      open: (el) => openEditor(byId(el.dataset.id)),
      'show-all'(){ state.query = ''; for (const hidden of Object.values(state.hidden)) hidden.clear(); draw(); ctx.onFilter?.(); },
      async create(el){
        el.disabled = true;
        try { await openEditor(await make(el.dataset.template)); } catch (error) { failed(error); }
        el.disabled = false;
      }
    };
    /** New without Templates' own window for it: the starting points in a dialog. */
    function create(){
      if (!state.allowed) return false;
      const dialog = document.createElement('dialog');
      dialog.className = 'fms-dialog';
      dialog.innerHTML = `<div class="fms-dialog-head"><h3>${esc(T('fw_create', 'Create new'))}</h3><button type="button" class="fms-icon-btn" data-dialog-close aria-label="${esc(T('fw_close', 'Close'))}"><i aria-hidden="true" class="fas fa-xmark"></i></button></div><div class="fms-dialog-body">${gallery()}</div>`;
      const close = () => leave(dialog, () => dialog.remove());
      dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
      dialog.addEventListener('click', (event) => {
        const pick = event.target.closest('[data-act="create"]');
        event.stopPropagation();
        if (pick) void ACTS.create(pick);
        if (pick || event.target === dialog || event.target.closest('[data-dialog-close]')) close();
      });
      rootEl.append(dialog);
      dialog.showModal();
      return true;
    }
    /**
     * What New makes here, for Templates' New window (studio.js openMaker): each starting point as
     * { id, label, note, icon, make(name) -> opener }; the opener opens the form that was made.
     */
    async function makeOptions(){
      await loaded;
      if (!state.allowed) return [];
      const option = (id, label, icon, note) => ({ id: `form:${id}`, label, note, icon, make: async (name) => { const form = await make(id, name); return () => openEditor(form); } });
      const own = T('fw_staff', 'Your team');
      return [option('blank', T('fw_own', 'Create your own'), 'fa-plus'), ...starts().map((template) => option(template.id, template.name, template.icon, template.category === 'Staff' ? own : ''))];
    }

    async function load(){
      try {
        const [context, forms] = await Promise.all([api.context(orgId), api.list(orgId)]);
        if (state.destroyed) return;
        Object.assign(state, { context, forms, allowed: true });
        const asked = byId(clean(ctx.initialFormId));
        draw();
        ctx.onFilter?.();
        if (asked) void openEditor(asked);
      } catch (error) {
        const denied = error?.status === 403 || error?.code === 'forbidden';
        rootEl.innerHTML = `<div class="fms-state">${esc(denied || !api ? T('fw_unavailable', 'Forms are not available here.') : error.message)}</div>`;
      }
    }

    rootEl.addEventListener('click', (event) => {
      const target = event.target.closest('[data-act]');
      if (!target || target.disabled || !rootEl.contains(target)) return;
      event.preventDefault();
      void ACTS[target.dataset.act]?.(target);
    });
    rootEl.addEventListener('keydown', (event) => { if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('.fms-row')) { event.preventDefault(); void ACTS.open(event.target); } });
    const leaving = () => { void state.editor?.flush(); };
    root.addEventListener('beforeunload', leaving);
    const loaded = load();
    const controller = {
      rows, shown, makeOptions, create,
      /** Shows only the forms whose name, kind or status has these words; without any argument, the words now. */
      query(text){ if (text !== undefined) { state.query = clean(text); draw(); } return state.query; },
      // One made since the list was read (by the assistant) is read first.
      open: async (id, place) => {
        await loaded;
        if (!byId(id)) { state.forms = await api.list(orgId); draw(); ctx.onFilter?.(); }
        return openEditor(byId(id), place);
      },
      destroy(){
        state.destroyed = true;
        closeEditor({ keepRoute: true });
        root.removeEventListener('beforeunload', leaving);
        controllers.delete(host);
      }
    };
    controllers.set(host, controller);
    return controller;
  }

  root.FirstMateFormsSettings = { mount };
})(window);
