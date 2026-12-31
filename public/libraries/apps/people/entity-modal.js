/* public/libraries/apps/people/entity-modal.js
 *
 * The large entity modal: summary on the left, actions and sub-tabs on the
 * right. One job per tab, so a tab fits on screen without scrolling. Used for
 * a user and a role today; a group, a department and an outside company open
 * in the same modal.
 *
 *   const modal = FirstMatePeople.entityModal.open({
 *     label: 'Ana Lopez',                     // accessible name of the dialog
 *     opener: element,                        // focus returns here on close
 *     returnFocus() => element,               // or find it at close time, when the opener may have been redrawn
 *     summary(host, modal) {},                // draw the left column into host; called again by modal.refreshSummary()
 *     actions(modal) => [{ id, icon, label, tone, disabled, onClick(button, modal) }],   // icon buttons, top right
 *     tabs: [{ id, label, icon, mount(panel, ctx) => ({ save(), destroy(), show() }) }],
 *     tab: 'permissions',                     // tab to open on
 *     onSave: async (modal) => {},            // persist what the caller's own tabs edited
 *     footer: false,                          // no Save bar, for a modal whose every change saves itself
 *     onClose() {}
 *   });
 *
 *   A tab's mount receives ctx = { modal, setDirty(bool), setStatus(state, text) } and may return
 *   { save: async () => {}, destroy() {}, show() {} }. Save in the footer runs every dirty tab's
 *   save() and then onSave. Tabs mount on first view and stay mounted.
 *
 *   modal.close(force)   modal.selectTab(id)   modal.setDirty(id, bool)   modal.isDirty()
 *   modal.setStatus('saving'|'saved'|'error'|'notice'|'', text)   modal.refreshSummary()   modal.refreshActions()
 *   modal.setTabBadge(id, text)   modal.el
 *
 *   icon: 'fa-user',                        // the window's title icon (also its minimized bar)
 *   plain: true | 'wide',                   // a settings window over the page: its title once, a Close, one list. No tabs, left column or
 *                                           // window controls. 'wide' when what it lists opens in it (pay sheets)
 *   viewKind: 'person',                     // 'person' | 'group' | 'company': the person arranges its tabs (GP-703)
 *
 * GP-701: it is a shared entity window (docs/architecture/window-shell.md), the same kind as the project and contact
 * windows: FirstMateWindows places it (modal by default, docked, floating, full screen, minimized) and
 * FirstMateWindowShell draws its header (title row, tabs under it) and its left column, which the title opens and
 * closes (remembered in this browser, `fm.people.summaryOpen`). Person, group, outside company, role and department
 * windows are all this one window.
 *
 * Behaviour: in modal and full screen focus is trapped and restored and Escape closes (after confirming unsaved
 * changes); docked or floating it is a window beside the page. Tabs follow the arrow keys. Below 760px it is the
 * whole screen with the summary on top, collapsed to who it is. Every close dispatches `fm:people-entity-close`.
 */
(function(){
  'use strict';
  const People = window.FirstMatePeople = window.FirstMatePeople || {};
  if (People.entityModal) return;
  const kit = People.kit;
  const { esc, t, tip } = kit;

  function ensureStyles(){
    if (document.getElementById('pp_modal_css')) return;
    const style = document.createElement('style');
    style.id = 'pp_modal_css';
    style.textContent = `
      /* The overlay is the window's stack element: a scrim in modal and full screen, nothing (and no pointer) docked or floating. */
      .pp-win-overlay{position:fixed;inset:0;z-index:2147483300;display:flex;align-items:center;justify-content:center;background:rgba(11,16,24,.58);opacity:0;transition:opacity .16s ease}
      .pp-win-overlay.open{opacity:1}
      .pp-win-overlay.window-managed:not([data-window-mode="modal"]):not([data-window-mode="fullscreen"]){background:transparent;pointer-events:none}
      .pp-win{position:relative;display:flex;flex-direction:column;width:min(1480px,94vw);height:min(940px,90vh);background:var(--pp-panel);box-shadow:0 36px 120px rgba(15,23,42,.28);overflow:hidden;pointer-events:auto}
      .pp-win-overlay:not(.window-managed) .pp-win{border-radius:14px}
      .pp-win[data-window="minimized"] .pp-win-content{display:none}
      .pp-win-header{background:var(--pp-panel)}
      .pp-win-identity>i{color:var(--primary-readable,var(--primary,#d93025));font-size:14px}
      .pp-win-header>.pp-modal-actions{grid-row:2;grid-column:3;align-self:center;padding:0 6px}
      .pp-win-overlay:not(.window-managed) .pp-win-header{display:grid;grid-template-columns:minmax(0,1fr) auto auto;grid-template-rows:36px auto}
      .pp-win-overlay:not(.window-managed) .pp-win-identity{grid-row:1;grid-column:1 / -1;display:flex;align-items:center;gap:8px;padding:0 16px;font-size:16px;font-weight:800}
      .pp-win-overlay:not(.window-managed) .pp-win-header>.pp-tabs{grid-row:2;grid-column:1}
      .pp-win-content{display:flex;flex:1;min-height:0;min-width:0}
      .pp-modal-summary{display:flex;flex-direction:column;flex:0 0 292px;min-height:0;padding:22px 20px 18px;border-right:1px solid var(--pp-line);background:var(--pp-soft);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box}
      .pp-modal-summary-toggle{display:none}
      .pp-modal-main{display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
      .pp-tabs{display:flex;align-items:stretch;gap:0;min-width:0;height:32px;overflow-x:auto;scrollbar-width:none}
      .pp-tabs::-webkit-scrollbar{display:none}
      .pp-tab{position:relative;display:inline-flex;align-items:center;gap:7px;flex:none;padding:0 12px;border:0;background:transparent;color:var(--pp-muted);font-family:inherit;font-size:11px;font-weight:800;white-space:nowrap;cursor:pointer;transition:color .12s ease}
      .pp-tab>i{font-size:11px;opacity:.85}
      .pp-tabs>.pp-tab[hidden]{display:none!important}
      .pp-tab:hover{color:var(--pp-text)}
      .pp-tab[aria-selected="true"]{color:var(--primary-readable,var(--primary,#d93025));box-shadow:inset 0 -3px 0 var(--primary,#d93025)}
      .pp-tab:focus-visible{outline-offset:-3px;border-radius:6px}
      .pp-tab-badge{display:inline-grid;place-items:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:var(--pp-warn-bg);color:var(--pp-warn);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}
      .pp-tab-badge:empty{display:none}
      .pp-win.plain{width:min(720px,94vw);height:min(660px,88vh)}
      .pp-win.plain[data-plain=wide]{width:min(1080px,94vw);height:min(820px,90vh)}
      .pp-win-overlay .pp-win.plain>.pp-win-header{display:flex;align-items:center;min-height:60px;padding:8px 14px 4px 24px}
      .pp-win-overlay .pp-win.plain .pp-win-identity{flex:1;padding:0;font-size:18px;font-weight:700;letter-spacing:-.01em}
      .pp-win-overlay .pp-win.plain>.pp-win-header>.pp-modal-actions{padding:0}
      .pp-win.plain :is(.pp-tabs,.pp-modal-summary,.pp-win-identity>i,.r-window-bar-actions){display:none}
      .pp-win.plain .pp-modal-panel{padding:6px 24px 24px}
      .pp-modal-actions{display:flex;align-items:center;gap:2px;flex:none}
      .pp-modal-actions .pp-icon-btn{width:32px;height:32px;font-size:13px}
      .pp-modal-actions .pp-modal-sep{width:1px;height:18px;margin:0 5px;background:var(--pp-line)}
      .pp-modal-panels{position:relative;flex:1;min-height:0}
      .pp-modal-panel{position:absolute;inset:0;padding:16px 18px;overflow:auto;overscroll-behavior:contain;animation:pp-panel-in .16s ease}
      @keyframes pp-panel-in{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}
      .pp-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;min-height:54px;padding:0 18px;border-top:1px solid var(--pp-line)}
      .pp-modal-status{display:inline-flex;align-items:center;gap:6px;margin-right:auto;min-width:0;color:var(--pp-muted);font-size:12px;font-weight:600}
      .pp-modal-status[data-state="saved"]{color:var(--pp-ok)}
      .pp-modal-status[data-state="error"]{color:var(--pp-danger)}
      .pp-modal-status[data-state="notice"]{color:var(--pp-strong)}
      .pp-modal-status[data-state="notice"]::before{content:'';flex:none;width:7px;height:7px;border-radius:50%;background:var(--pp-accent)}
      .pp-modal-status[data-state="dirty"]::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--pp-warn)}
      .pp-modal-status>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

      @media (max-width:760px){
        .pp-win,.pp-win.plain,.pp-win.plain[data-plain=wide]{width:100%;height:100%;border-radius:0!important}
        .pp-win-content{flex-direction:column}
        .pp-modal-summary{flex:0 0 auto;padding:12px 14px;border-right:0;border-bottom:1px solid var(--pp-line);max-height:58vh}
        .pp-modal-summary .pp-sum.panel{gap:10px}
        .pp-modal-summary .pp-sum.panel .pp-sum-head{grid-template-columns:auto minmax(0,1fr) auto;justify-items:start;align-items:center;text-align:left;gap:12px;padding-right:var(--pp-modal-actions-width,118px)}
        .pp-modal-summary .pp-sum.panel .pp-sum-edit{position:static;order:3}
        .pp-modal-summary .pp-sum.panel .pp-sum-id{justify-items:start}
        .pp-modal-summary .pp-sum.panel .pp-sum-pills{justify-content:flex-start}
        .pp-modal-summary .pp-sum.panel .pp-avatar{--pp-avatar:46px!important}
        .pp-modal-summary .pp-sum.panel .pp-sum-camera{font-size:13px}
        .pp-modal-summary:not(.expanded) .pp-sum-facts,.pp-modal-summary:not(.expanded) .pp-sum-sections,.pp-modal-summary:not(.expanded) .pp-modal-summary-extra{display:none}
        .pp-modal-summary-toggle{display:inline-flex;align-items:center;justify-content:center;gap:6px;align-self:center;height:22px;margin:6px 0 -6px;padding:0 10px;border:0;border-radius:999px;background:transparent;color:var(--pp-muted);font-size:11px;font-weight:650;cursor:pointer}
        .pp-modal-summary-toggle>i{font-size:9px;transition:transform .16s ease}
        .pp-modal-summary.expanded .pp-modal-summary-toggle>i{transform:rotate(180deg)}
        .pp-modal-summary .pp-sum.panel .pp-sum-head{padding-right:0}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true]{grid-template-columns:minmax(0,1fr) auto auto!important;grid-template-rows:48px auto!important;min-height:48px!important}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true]>.fm-shell-identity{padding:0 8px 0 14px!important;font-size:16px!important}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true]>.pp-modal-actions{grid-row:1;grid-column:2;padding:0}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true]>.r-window-bar-actions{grid-row:1;grid-column:3}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true] .fm-window-controls{height:48px!important}
        .pp-win .pp-win-header.fm-shell-header[data-window-mobile=true] .fm-window-controls button[data-window-action=close]{width:36px!important;height:36px!important;min-height:36px!important;border-radius:11px!important}
        .pp-win-header>.pp-tabs{grid-row:2;grid-column:1 / -1}
        .pp-modal-panel{padding:12px 14px}
        .pp-win.plain .pp-modal-panel{padding:6px 14px 24px}
        .pp-win-overlay .pp-win.plain>.pp-win-header{padding:8px 10px 4px 16px}
        .pp-modal-foot{padding:0 14px}
      }
      @media (prefers-reduced-motion:reduce){.pp-win-overlay,.pp-tab{transition:none}.pp-modal-panel{animation:none}}
    `;
    document.head.appendChild(style);
  }

  // The left column's open state on a desktop, the person's last choice in this browser (as fm.contacts.detailsOpen).
  const SUMMARY_OPEN_KEY = 'fm.people.summaryOpen';
  function summaryStartsOpen(){ try { return localStorage.getItem(SUMMARY_OPEN_KEY) !== 'false'; } catch (_) { return true; } }
  function rememberSummaryOpen(open){ try { localStorage.setItem(SUMMARY_OPEN_KEY, String(!!open)); } catch (_) {} }

  const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  let current = null;
  const VIEW_KINDS = ['person', 'group', 'company'];
  let viewEditorLoading = null;

  function open(options = {}){
    ensureStyles();
    current?.close(true);
    /* Tabs and actions say what they need (FirstMatePeople.data.ACTIONS); what cannot be done here is not offered. */
    const gate = ((list, where) => (window.FirstMatePeople?.data?.gate ? window.FirstMatePeople.data.gate(list, where) : (list || []).filter(Boolean)));
    const tabs = gate(options.tabs, 'tab');
    /* The window view editor (GP-703, docs/architecture/window-view-editor.md): a person, group or outside company
       window gets the thin "+" at the end of its tabs, pins and dragged order, saved per person under
       window_views.<viewKind>. Unpinned tabs are not drawn except while open. Tabs stay what `needs` allows. */
    const viewKind = VIEW_KINDS.includes(options.viewKind) ? options.viewKind : '';
    const views = () => (viewKind && window.FirstMateWindowViewEditor) || null;
    const tabAppId = (id) => `${viewKind}.${id}`;
    const tabPinned = (id) => views()?.pinned?.(viewKind, tabAppId(id), true) ?? true;
    const orderedTabs = () => views()?.sortByOrder?.(viewKind, tabs, (tab) => tabAppId(tab.id)) || tabs;
    const opener = options.opener || document.activeElement;
    const back = document.createElement('div');
    back.className = 'pp pp-win-overlay pp-modal-back';
    back.dataset.settingsAutosave = 'off';
    back.dataset.windowMode = 'modal';
    const uid = `pp_modal_${Math.random().toString(36).slice(2, 8)}`;
    const icon = String(options.icon || 'fa-id-badge').replace(/[^a-z0-9 -]/gi, '');
    back.innerHTML = `<div class="pp-win pp-modal${options.plain ? ' plain' : ''}"${options.plain ? ` data-plain="${options.plain === 'wide' ? 'wide' : 'list'}"` : ''} role="dialog" aria-modal="true" aria-label="${esc(options.label || '')}">
      <div class="pp-win-header">
        <div class="pp-win-identity"><i class="fas ${icon}" aria-hidden="true"></i><span data-modal-title>${esc(options.label || '')}</span></div>
        <div class="r-window-bar-actions"></div>
        <div class="pp-tabs" role="tablist" aria-label="${esc(options.label || '')}">${tabs.map((tab) => `<button type="button" class="pp-tab" role="tab" id="${uid}_tab_${esc(tab.id)}" aria-controls="${uid}_panel_${esc(tab.id)}" aria-selected="false" tabindex="-1" data-tab="${esc(tab.id)}" data-modal-tab="${esc(tab.id)}"${tip(tab.tooltip)}>${tab.icon ? `<i class="fas ${esc(tab.icon)}" aria-hidden="true"></i>` : ''}<span class="pv-tab-label">${esc(tab.label)}</span><span class="pp-tab-badge" data-tab-badge></span></button>`).join('')}</div>
        <div class="pp-modal-actions" data-modal-actions></div>
      </div>
      <div class="pp-win-content">
        <aside class="pp-modal-summary"><div data-modal-summary></div><button type="button" class="pp-modal-summary-toggle" data-modal-summary-toggle aria-expanded="false"><span>${esc(t('details', 'Details'))}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></button></aside>
        <section class="pp-modal-main">
          <div class="pp-modal-panels">${tabs.map((tab) => `<div class="pp-modal-panel" role="tabpanel" id="${uid}_panel_${esc(tab.id)}" aria-labelledby="${uid}_tab_${esc(tab.id)}" data-modal-panel="${esc(tab.id)}" tabindex="-1" hidden></div>`).join('')}</div>
          <footer class="pp-modal-foot"><span class="pp-modal-status" role="status" aria-live="polite" data-state=""><span></span></span><button type="button" class="pp-btn quiet" data-modal-discard hidden>${esc(t('discard', 'Discard'))}</button><button type="button" class="pp-btn primary" data-modal-save disabled>${esc(t('save', 'Save'))}</button></footer>
        </section>
      </div>
    </div>`;
    if (options.footer === false) back.querySelector('.pp-modal-foot').hidden = true;
    const dialog = back.querySelector('.pp-win');
    const header = back.querySelector('.pp-win-header');
    let win = null;
    let shell = null;
    const windowMode = () => win?.state?.mode || 'modal';
    const covering = () => ['modal', 'fullscreen'].includes(windowMode());
    const summaryHost = back.querySelector('[data-modal-summary]');
    const summaryColumn = back.querySelector('.pp-modal-summary');
    const actionsHost = back.querySelector('[data-modal-actions]');
    const statusEl = back.querySelector('.pp-modal-status');
    const saveButton = back.querySelector('[data-modal-save]');
    const discardButton = back.querySelector('[data-modal-discard]');
    const dirty = new Set();
    const handles = new Map();
    let activeTab = '';
    let closed = false;
    let saving = false;
    let statusTimer = 0;
    let actionList = [];
    let modalHandle = null;
    let viewEditor = null;
    let viewEditorColumnWasOpen = false;

    /* The shared window (GP-701): placement and controls from FirstMateWindows, header, tabs and the collapsible left
       column from FirstMateWindowShell, as the contact window (apps/contacts/modal.js ensureContactWindow/Shell). */
    const pageHost = () => document.querySelector('main.main') || document.querySelector('.main');
    function placeOverlay(mode){
      back.dataset.windowMode = mode;
      const parent = ['modal', 'fullscreen'].includes(mode) ? document.body : (pageHost() || document.body);
      if (back.parentElement !== parent) parent.append(back);
    }
    function mountWindow(){
      const Windows = window.FirstMateWindows, Shell = window.FirstMateWindowShell, host = pageHost();
      if (options.plain || !Windows?.attach || !Shell?.mount || !host) return;
      try {
        win = Windows.attach({
          element:dialog, host, stackElement:back, menuHost:back, header,
          controlsHost:header.querySelector('.r-window-bar-actions'),
          title:header.querySelector('.pp-win-identity'),
          contentTarget:document.getElementById('mainPanels'),
          customChrome:true, titleMenu:false, presentationModes:true, mobileFullscreen:true, viewportCoordinates:true, nativeModalLayout:true,
          name:'people', label:options.label || t('details', 'Details'), mode:'modal', width:1100, height:760,
          dockWidth:720, minWidth:360, minimizedHeight:32,
          topInset:() => document.getElementById('platformTopbar')?.offsetHeight || 0,
          onClose:() => modal.close(),
          minimizedTooltip:() => ({ name:options.label || '' }),
          onChange:({ mode }) => placeOverlay(mode)
        });
        back.classList.add('window-managed');
        shell = Shell.mount({
          element:dialog, header, identity:header.querySelector('.pp-win-identity'), tabs:header.querySelector('.pp-tabs'),
          sidebar:back.querySelector('.pp-modal-summary'), panes:{ available:() => [], apply(){} }, headerRows:2,
          sidebarToggle:{ open:summaryStartsOpen(), onChange:rememberSummaryOpen }
        });
        placeOverlay(win.state?.mode || 'modal');
      } catch (error) {
        console.warn('People window fell back to a plain modal', error);
        try { win?.destroy?.(); } catch (_) {}
        win = null; shell = null;
        back.classList.remove('window-managed');
        if (!back.isConnected) document.body.append(back);
        if (!dialog.isConnected) back.append(dialog);
      }
    }

    const modal = {
      el:back,
      dialog,
      isDirty:() => dirty.size > 0,
      setDirty(id, value = true){
        if (value) dirty.add(id); else dirty.delete(id);
        syncFooter();
      },
      setStatus(state = '', text = ''){
        window.clearTimeout(statusTimer);
        statusEl.dataset.state = state;
        statusEl.firstElementChild.textContent = text;
        if (state === 'saved') statusTimer = window.setTimeout(() => { if (!dirty.size) modal.setStatus(); }, 2200);
      },
      setTabBadge(id, text){ const badge = back.querySelector(`[data-modal-tab="${CSS.escape(id)}"] [data-tab-badge]`); if (badge) badge.textContent = text ? String(text) : ''; },
      /* GP-411 (docs/architecture/incremental-refresh.md): the summary is drawn again on every store update, so it is
         drawn into a detached node (presence dots painted there too) and patched into the column: only what changed
         changes, and focus, a caret and scroll survive. Its controls are delegated on the column, so nothing is bound. */
      refreshSummary(){
        if (!options.summary) return;
        const draft = document.createElement('div');
        options.summary(draft, modal);
        kit.presence.paint(draft);
        kit.patch(summaryHost, draft.innerHTML);
      },
      refreshActions(){
        actionList = gate(typeof options.actions === 'function' ? options.actions(modal) : options.actions, 'modal');
        // The window's own controls (minimize, dock, close) are in its title row; without the window manager a Close is drawn here.
        const closeButton = win ? '' : `${actionList.length ? '<span class="pp-modal-sep" aria-hidden="true"></span>' : ''}<button type="button" class="pp-icon-btn" data-modal-close aria-label="${esc(t('close', 'Close'))}"${tip(t('close', 'Close'))}><i class="fas fa-xmark" aria-hidden="true"></i></button>`;
        actionsHost.innerHTML = `${actionList.map((action, index) => `<button type="button" class="pp-icon-btn ${action.tone === 'danger' ? 'danger' : ''}" data-modal-action="${index}" aria-label="${esc(action.label)}"${tip(action.label)} ${action.disabled ? 'disabled' : ''}><i class="fas ${esc(action.icon)}" aria-hidden="true"></i></button>`).join('')}${closeButton}`;
      },
      selectTab(id, focus = false){
        const tab = tabs.find((entry) => entry.id === id) || tabs[0];
        if (!tab) return;
        activeTab = tab.id;
        back.querySelectorAll('[data-modal-tab]').forEach((button) => {
          const selected = button.dataset.modalTab === tab.id;
          button.setAttribute('aria-selected', String(selected));
          button.tabIndex = selected ? 0 : -1;
          if (selected && focus) button.focus();
          if (selected) button.scrollIntoView?.({ block:'nearest', inline:'nearest' });
        });
        back.querySelectorAll('[data-modal-panel]').forEach((panel) => { panel.hidden = panel.dataset.modalPanel !== tab.id; });
        syncViewTabs();
        const panel = back.querySelector(`[data-modal-panel="${CSS.escape(tab.id)}"]`);
        if (!handles.has(tab.id)) {
          let handle = null;
          try {
            handle = tab.mount?.(panel, { modal, setDirty:(value = true) => modal.setDirty(tab.id, value), setStatus:modal.setStatus }) || {};
          } catch (error) {
            panel.innerHTML = `<div class="pp-list-state" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><strong>${esc(error?.message || t('load_failed', 'Could not load'))}</strong></div>`;
            handle = {};
          }
          handles.set(tab.id, handle);
        }
        handles.get(tab.id)?.show?.();
        options.onTab?.(tab.id, modal);
      },
      activeTab:() => activeTab,
      async save(){
        if (saving || !dirty.size) return false;
        saving = true;
        syncFooter();
        modal.setStatus('saving', t('saving', 'Saving…'));
        try {
          for (const [id, handle] of handles) {
            if (!dirty.has(id) || typeof handle?.save !== 'function') continue;
            try { await handle.save(); dirty.delete(id); }
            catch (notice) {
              /* A tab that owns its own save (a slot) may decline once, to show what the change would do. That is a message, not a failure:
                 the tab shows its own detail, the modal stays open and still dirty, and Save can be pressed again. */
              saving = false;
              syncFooter();
              modal.selectTab(id);
              modal.setStatus('notice', notice?.message || t('check_and_save_again', 'Check, then save again'));
              return false;
            }
          }
          if (typeof options.onSave === 'function') await options.onSave(modal);
          dirty.clear();
          saving = false;
          syncFooter();
          modal.setStatus('saved', t('saved', 'Saved'));
          return true;
        } catch (error) {
          saving = false;
          syncFooter();
          modal.setStatus('error', error?.message || t('save_failed', 'Could not save'));
          return false;
        }
      },
      async close(force = false){
        if (closed) return true;
        if (!force && dirty.size) {
          if (windowMode() === 'minimized') win?.restore?.();
          const leave = await kit.confirm(back.querySelector('[data-modal-close],[data-window-action="close"]') || saveButton, { title:t('discard_changes', 'Discard unsaved changes?'), confirmLabel:t('discard', 'Discard'), cancelLabel:t('keep_editing', 'Keep editing'), tone:'danger' });
          if (!leave) return false;
        }
        closed = true;
        window.clearTimeout(statusTimer);
        document.removeEventListener('keydown', onKey, true);
        handles.forEach((handle) => { try { handle?.destroy?.(); } catch (_) {} });
        modalHandle?.unregister?.();
        modalHandle = null;
        window.removeEventListener('fm:window-views:updated', syncViewTabs);
        try { viewEditor?.destroy(); } catch (_) {}
        viewEditor = null;
        back.classList.remove('open');
        window.setTimeout(() => { try { win?.destroy?.(); } catch (_) {} back.remove(); }, 170);
        if (current === modal) current = null;
        window.dispatchEvent(new CustomEvent('fm:people-entity-close', { detail:{ label:options.label || '' } }));
        const back2 = (typeof options.returnFocus === 'function' && options.returnFocus()) || (opener?.isConnected ? opener : null);
        back2?.focus?.({ preventScroll:true });
        options.onClose?.(modal);
        return true;
      }
    };
    /* Unpinned tabs are hidden unless open, in the person's order; the "+" stays last (the editor puts it back). */
    function syncViewTabs(){
      if (!viewKind || closed) return;
      const strip = header.querySelector('.pp-tabs');
      for (const tab of tabs) {
        const button = strip.querySelector(`:scope > [data-modal-tab="${CSS.escape(tab.id)}"]`);
        if (button) button.hidden = !tabPinned(tab.id) && tab.id !== activeTab;
      }
      const wanted = orderedTabs().map((tab) => tab.id);
      const drawn = [...strip.querySelectorAll(':scope > [data-modal-tab]')].map((button) => button.dataset.modalTab);
      if (drawn.join('|') !== wanted.filter((id) => drawn.includes(id)).join('|')) {
        for (const id of wanted) { const button = strip.querySelector(`:scope > [data-modal-tab="${CSS.escape(id)}"]`); if (button) strip.append(button); }
      }
      viewEditor?.sync();
    }
    function ensureViewEditor(){
      if (!viewKind || viewEditor || !shell || closed) return;
      const create = (library) => {
        if (!library || viewEditor || closed) return;
        viewEditor = library.create({
          kind:viewKind,
          strip:() => header.querySelector('.pp-tabs'),
          cover:() => back.querySelector('.pp-modal-panels'),
          apps:() => orderedTabs().map((tab) => ({ appId:tabAppId(tab.id), tabId:tab.id, label:tab.label || tab.id, icon:tab.icon || '', pinned:tabPinned(tab.id), defaultPinned:true, offered:false, active:tab.id === activeTab })),
          header:() => [],
          onOpenApp:(app) => modal.selectTab(app.tabId, true),
          onChange:syncViewTabs,
          onToggle:(open) => {
            if (!shell?.setSidebarOpen || win?.state?.mobile || window.matchMedia?.('(max-width:760px)').matches) return;
            if (open) { viewEditorColumnWasOpen = shell.sidebarOpen; if (viewEditorColumnWasOpen) shell.setSidebarOpen(false); }
            else if (viewEditorColumnWasOpen) { viewEditorColumnWasOpen = false; shell.setSidebarOpen(true); }
          }
        });
        syncViewTabs();
      };
      if (window.FirstMateWindowViewEditor) { create(window.FirstMateWindowViewEditor); return; }
      viewEditorLoading ||= new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = new URL('../libraries/window-view-editor/window-view-editor.js?v=20261206-unlisted-default-place', location.href).href;
        script.onload = () => resolve(window.FirstMateWindowViewEditor || null);
        script.onerror = () => { viewEditorLoading = null; resolve(null); };
        document.head.append(script);
      });
      void viewEditorLoading.then(create);
    }
    function syncFooter(){
      const isDirty = dirty.size > 0;
      saveButton.disabled = !isDirty || saving;
      discardButton.hidden = !isDirty || saving || typeof options.onDiscard !== 'function';
      if (isDirty && !saving && !['error', 'notice'].includes(statusEl.dataset.state)) modal.setStatus('dirty', t('unsaved_changes', 'Unsaved changes'));
      else if (!isDirty && statusEl.dataset.state === 'dirty') modal.setStatus();
    }
    function onKey(event){
      if (closed || !back.isConnected) return;
      // An open menu or confirmation owns the keyboard until it closes.
      if (document.querySelector('.pp-layer')) return;
      // Docked, floating or minimized it is a window beside the page: the page keeps its keys (Escape, Tab).
      if (!covering()) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); modal.close(); return; }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(back.querySelectorAll(FOCUSABLE)).filter((node) => node.getClientRects().length && !node.closest('[hidden]'));
      if (!focusable.length) { event.preventDefault(); dialog.focus(); return; }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!back.contains(document.activeElement)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    back.addEventListener('click', (event) => {
      if (event.target.closest('[data-modal-close]')) { modal.close(); return; }
      const action = event.target.closest('[data-modal-action]');
      if (action && !action.disabled) { actionList[Number(action.dataset.modalAction)]?.onClick?.(action, modal); return; }
      const tab = event.target.closest('[data-modal-tab]');
      if (tab) { modal.selectTab(tab.dataset.modalTab); return; }
      if (event.target.closest('[data-modal-save]')) { modal.save(); return; }
      if (event.target.closest('[data-modal-discard]')) { options.onDiscard?.(modal); return; }
      const toggle = event.target.closest('[data-modal-summary-toggle]');
      if (toggle) { const expanded = summaryColumn.classList.toggle('expanded'); toggle.setAttribute('aria-expanded', String(expanded)); }
    });
    let downOnBackdrop = false;
    back.addEventListener('pointerdown', (event) => { downOnBackdrop = event.target === back && windowMode() === 'modal'; });
    back.addEventListener('pointerup', (event) => { if (downOnBackdrop && event.target === back) modal.close(); downOnBackdrop = false; });
    back.querySelector('.pp-tabs').addEventListener('keydown', (event) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key) || !event.target.closest('[data-modal-tab]')) return;
      // The tabs as drawn: the person's order, without the unpinned ones (GP-703).
      const shown = [...event.currentTarget.querySelectorAll(':scope > [data-modal-tab]:not([hidden])')].map((button) => button.dataset.modalTab);
      if (!shown.length) return;
      const index = shown.indexOf(activeTab);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? shown.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + shown.length) % shown.length;
      event.preventDefault();
      modal.selectTab(shown[next], true);
    });
    document.addEventListener('keydown', onKey, true);

    const font = kit.uiFont(opener);
    if (font) back.style.fontFamily = font;
    document.body.appendChild(back);
    mountWindow();
    current = modal;
    if (viewKind) window.addEventListener('fm:window-views:updated', syncViewTabs);
    window.dispatchEvent(new CustomEvent('fm:people-entity-open', { detail:{ label:options.label || '' } }));
    modal.refreshSummary();
    modal.refreshActions();
    // Opens on the tab asked for (shown while open, pinned or not), else the person's first pinned tab.
    modal.selectTab(options.tab || orderedTabs().find((tab) => tabPinned(tab.id))?.id || orderedTabs()[0]?.id);
    ensureViewEditor();
    dialog.tabIndex = -1;
    requestAnimationFrame(() => {
      back.classList.add('open');
      ((!options.plain && back.querySelector('[data-modal-tab][aria-selected="true"]')) || dialog).focus({ preventScroll:true });
    });
    return modal;
  }

  People.entityModal = { open, current:() => current, ensureStyles };
})();
