/* One header for every schedule (GP-479): the global Scheduling tab and a
 * project window's Schedule tab draw the same row from what they declare.
 *
 *   [icon] Nov 29 - Dec 5, 2026   ‹ Today ›  Day 4 Day Week Month  [cal|route|timeline]
 *                                  [Show] [host toggles] [New event] [To place] [gear]
 *
 * The header is one line at every width (GP-679): it never wraps. What gives way as it narrows is words, then
 * labels (icons stay), then the title's end. So what a person may show or hide (departments, schedule layers,
 * whatever comes next) is a row in the one "Show" menu (`filters`), never a button of its own.
 *
 * Nothing here holds schedule state or binds a click: every control carries
 * the host's own data attribute (`attrs`, written as is) and the host binds
 * it as before, so a guide or test that finds `[data-new-appointment]` still
 * finds it. The only behaviour kept here is a menu's open state (the
 * show menu stays open while the host redraws after each pick).
 *
 * On a phone the host keeps PlatformScheduleView.mobileCalendarToolbarHtml
 * (view menu, month picker, today, ‹ ›) and `phoneToolsHtml` adds the same
 * controls after it, in the same order; what waits to be placed opens in
 * `sheetHtml`, the bottom sheet both apps use. `columnHeadHtml` is the head
 * of the right-hand "to place" column on a desktop.
 */
(function(){
  'use strict';
  // Loaded once per document (a second copy would lose the menus' open state).
  if (window.PlatformScheduleHeader) return;
  const STYLE_ID = 'platform_schedule_header_css';
  const openMenus = new Set();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const attrs = (value) => (value ? ` ${String(value).trim()}` : '');
  const icon = (name) => (name ? `<i class="fas ${esc(name)}" aria-hidden="true"></i>` : '');
  const words = {
    newEvent:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_b33a6c1de6132d","New event") ?? "New event",
    toPlace:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_09d2ce75222919","To place") ?? "To place",
    showToPlace:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_cdb081a86dd93c","Show what is waiting to be placed") ?? "Show what is waiting to be placed",
    hideToPlace:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_6804c109e7c6ba","Hide what is waiting to be placed") ?? "Hide what is waiting to be placed",
    previous:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_bb31fd73cbfe3b","Previous") ?? "Previous",
    next:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_5e03a7c216f500","Next") ?? "Next",
    today:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today",
    views:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_a99f089bfd8ec8","Calendar views") ?? "Calendar views",
    close:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_3742924668fb10","Close") ?? "Close",
    otherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_2cb5f708daae7f","Other projects") ?? "Other projects",
    showOtherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_c0c4660a17eb91","Show other projects") ?? "Show other projects",
    hideOtherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_a95b910c2fc5aa","Hide other projects") ?? "Hide other projects",
    nothingToPlace:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_c84f58ddcb713c","Nothing waiting to be placed") ?? "Nothing waiting to be placed"
  };

  const css = `
    .psh{box-sizing:border-box;display:flex;align-items:center;gap:12px;flex-wrap:nowrap;flex:none;min-height:56px;padding:10px 14px;background:#fff;border-bottom:1px solid rgba(15,23,42,.08);color:#101828;container-type:inline-size;container-name:psh}
    .psh *{box-sizing:border-box}
    .psh-heading{display:flex;align-items:center;gap:10px;flex:1 1 0;min-width:0}
    .psh-heading-tools{display:inline-flex;flex:none}
    .psh-icon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:15px}
    .psh-title{margin:0;min-width:0;font-size:18px;font-weight:650;line-height:1.2;letter-spacing:0;color:#101828;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .psh-status{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;overflow:hidden}
    .psh-tools{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;flex-wrap:nowrap}
    .psh-group{display:inline-flex;align-items:center;gap:2px;flex:none;height:32px;padding:2px;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff}
    .psh-group>button,.psh-btn,.psh-menu>summary{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:26px;min-width:26px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:#475467;font:inherit;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .psh-group>button:hover{background:#f2f4f7;color:#101828}
    .psh-group>button[aria-pressed="true"],.psh-group>button.active{background:color-mix(in srgb,var(--primary,#d93025) 10%,#fff);color:var(--primary-readable,var(--primary,#d93025))}
    .psh-group>button:disabled{opacity:.45;cursor:default}
    .psh-group>button i{font-size:12px}
    .psh-btn,.psh-menu>summary{flex:none;height:32px;min-width:32px;padding:0 10px;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff}
    .psh-btn:hover,.psh-menu>summary:hover{border-color:rgba(15,23,42,.24);background:#f8fafc;color:#101828}
    .psh-btn.icon{width:32px;padding:0}
    .psh-btn[aria-pressed="true"]{border-color:color-mix(in srgb,var(--primary,#d93025) 40%,#fff);background:color-mix(in srgb,var(--primary,#d93025) 9%,#fff);color:var(--primary-readable,var(--primary,#d93025))}
    .psh :is(button,summary):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    .psh-new{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;height:32px;padding:0 12px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:650;line-height:1;white-space:nowrap;cursor:pointer}
    .psh-new:hover{filter:brightness(.95)}
    .psh-new>i{font-size:11px}
    .psh-count{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:#f2f4f7;color:#344054;font-size:10.5px;font-weight:700}
    .psh-btn[aria-pressed="true"] .psh-count{background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    /* How many wait to be placed: a yellow badge on the toggle's top-right corner, so the button keeps its size and place (GP-496). */
    .psh-column-toggle{position:relative}
    :is(.psh,.psh-phone-tools) .psh-column-toggle .psh-count{position:absolute;z-index:1;top:-7px;right:-7px;min-width:17px;height:17px;padding:0 4px;background:#fdb022;color:#1d2939;font-size:10px;line-height:1;box-shadow:0 0 0 2px #fff;pointer-events:none}
    .psh-phone-tools .psh-column-toggle .psh-count{top:-3px;right:-3px}
    .psh-check{display:inline-grid;place-items:center;flex:none;width:14px;height:14px;border:1.5px solid #98a2b3;border-radius:4px;background:#fff;color:#fff;font-size:8px}
    .psh-check>i{opacity:0;font-size:8px!important}
    [aria-pressed="true"]>.psh-check,[aria-checked="true"]>.psh-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    [aria-pressed="true"]>.psh-check>i,[aria-checked="true"]>.psh-check>i{opacity:1}
    .psh-menu{position:relative;flex:none}
    .psh-menu>summary{list-style:none}
    .psh-menu>summary::-webkit-details-marker{display:none}
    .psh-menu[open]>summary{border-color:rgba(15,23,42,.24);background:#f2f4f7;color:#101828}
    .psh-menu>summary .fa-chevron-down{font-size:9px;opacity:.7}
    /* As tall as the room below it allows (GP-692: fitPop sets --psh-pop-room when it opens), so a long Show menu does not scroll in a small box. */
    .psh-pop{position:absolute;z-index:60;top:calc(100% + 6px);right:0;display:grid;gap:2px;width:max-content;min-width:240px;max-width:min(380px,calc(100vw - 24px));max-height:var(--psh-pop-room,calc(100vh - 140px));overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid rgba(15,23,42,.10);border-radius:12px;background:#fff;box-shadow:0 18px 45px rgba(15,23,42,.18)}
    .psh-pop>button{display:flex;align-items:center;gap:9px;width:100%;min-height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:#344054;font:inherit;font-size:12.5px;font-weight:600;text-align:left;cursor:pointer}
    .psh-pop>button:hover{background:#f2f4f7}
    .psh-pop>hr{width:100%;margin:4px 0;border:0;border-top:1px solid rgba(15,23,42,.08)}
    .psh-view-short{display:none}
    /* A host's dropdown of its own settings (menuHtml): headed sections of checkable rows, and a row for a control. */
    .psh-menu>summary.active{border-color:color-mix(in srgb,var(--primary,#d93025) 40%,#fff);color:var(--primary-readable,var(--primary,#d93025))}
    .psh-menu.left>.psh-pop{right:auto;left:0}
    .psh-pop-head{padding:8px 10px 3px;color:var(--fm-text-3,#667085);font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
    .psh-pop-head:first-child{padding-top:4px}
    .psh-pop>button>.fas:not(.fa-check){width:14px;text-align:center;color:var(--fm-text-3,#667085)}
    .psh-pop>button[aria-checked="true"]{color:var(--fm-text,#101828)}
    .psh-check.radio{border-radius:50%}
    [aria-checked="mixed"]>.psh-check{border-color:var(--primary,#d93025);background:var(--primary,#d93025);color:var(--on-primary,#fff)}
    .psh-check>.fa-minus{display:none;font-size:8px!important}
    [aria-checked="mixed"]>.psh-check>.fa-check{display:none}
    [aria-checked="mixed"]>.psh-check>.fa-minus{display:inline}
    [aria-checked="mixed"]>.psh-check>i{opacity:1}
    .psh-pop>button.psh-child{min-height:28px;padding-left:33px;font-size:12px;font-weight:500;color:var(--fm-text-2,#475467)}
    .psh-pop>button.psh-child>.psh-check{width:12px;height:12px}
    .psh-pop-row{display:flex;align-items:center;gap:8px;min-height:36px;padding:0 10px}
    .psh-pop-row .psh-zoom{flex:1}
    /* The timeline's zoom (zoomHtml): a slider and Fit, beside the title. */
    .psh-zoom{display:inline-flex;align-items:center;gap:8px;flex:none;height:32px;padding:0 3px 0 10px;border:1px solid var(--fm-border,rgba(15,23,42,.12));border-radius:9px;background:var(--fm-surface,#fff);color:var(--fm-text-3,#667085)}
    .psh-zoom>i{font-size:12px}
    .psh-zoom-slider{width:120px;min-width:0;margin:0;accent-color:var(--primary,#d93025);cursor:pointer}
    .psh-pop-row .psh-zoom-slider{flex:1;width:auto}
    .psh-zoom-fit{display:inline-flex;align-items:center;height:26px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:var(--fm-text-2,#475467);font:inherit;font-size:12px;font-weight:600;cursor:pointer}
    .psh-zoom-fit:hover{background:var(--fm-hover,#f2f4f7);color:var(--fm-text,#101828)}
    .psh-zoom-fit[aria-pressed="true"]{background:color-mix(in srgb,var(--primary,#d93025) 10%,var(--fm-surface,#fff));color:var(--primary-readable,var(--primary,#d93025))}
    .psh-zoom :is(input,button):focus-visible{outline:2px solid var(--primary,#d93025);outline-offset:2px}
    /* The header narrows with its pane (a docked assistant, a project window): words give way to short forms, then to icons. */
    @container psh (max-width:1180px){.psh-view-long{display:none}.psh-view-short{display:inline}}
    @container psh (max-width:980px){.psh-label{display:none}.psh-menu>summary .fa-chevron-down{display:none}:is(.psh-btn,.psh-menu>summary).labelled{width:32px;padding:0}}
    @container psh (max-width:900px){.psh-new .psh-new-label{display:none}.psh-new{width:32px;padding:0}}
    @container psh (max-width:760px){.psh-title{font-size:16px}}
    @container psh (max-width:660px){.psh-icon{display:none}.psh-title{font-size:14px}.psh-tools{gap:5px}.psh-group{gap:0}.psh-group>button{min-width:24px;padding:0 5px}.psh :is(.psh-btn,.psh-menu>summary).labelled,.psh-btn.icon,.psh-new{width:30px;min-width:30px}}
    /* A header with the host's own controls beside the title (the Timeline's zoom) runs out of room sooner; last, they
     * go into the host's menu (a menuHtml body part in .psh-when-narrow). */
    .psh .psh-when-narrow{display:none}
    @container psh (max-width:1400px){.psh-with-heading+.psh-tools .psh-view-long{display:none}.psh-with-heading+.psh-tools .psh-view-short{display:inline}}
    @container psh (max-width:1310px){.psh-with-heading+.psh-tools :is(.psh-label,.psh-menu>summary .fa-chevron-down){display:none}.psh-with-heading+.psh-tools :is(.psh-btn,.psh-menu>summary).labelled{width:32px;padding:0}}
    @container psh (max-width:1120px){.psh-with-heading+.psh-tools .psh-new-label{display:none}.psh-with-heading+.psh-tools .psh-new{width:32px;padding:0}}
    @container psh (max-width:1040px){.psh-heading-tools{display:none}.psh .psh-when-narrow{display:block}}
    /* Phone: the same controls after the shared phone toolbar. */
    .psh-phone-tools{display:inline-flex;align-items:center;gap:2px;flex:none}
    .psh-phone-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;padding:0;border:0;border-radius:8px;background:transparent;color:#344054;font:inherit;font-size:14px;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .psh-menu>summary.psh-phone-btn{width:34px;height:34px;min-width:34px;padding:0;border:0;border-radius:8px;background:transparent;font-size:14px}
    .psh-menu[open]>summary.psh-phone-btn{background:var(--fm-hover,#f2f4f7)}
    .psh-phone-tools .psh-pop{position:fixed;top:auto;right:8px;left:8px;margin-top:6px;width:auto;min-width:0;max-width:420px;margin-left:auto}
    .psh-phone-btn.active,.psh-phone-btn[aria-pressed="true"]{background:color-mix(in srgb,var(--primary,#d93025) 10%,#fff);color:var(--primary-readable,var(--primary,#d93025))}
    .psh-phone-new{position:relative;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;margin-left:2px;border:0;border-radius:9px;background:var(--primary,#d93025);color:var(--on-primary,#fff);font-size:14px;cursor:pointer}
    /* The right-hand column's head and the phone sheet. */
    .psh-column-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;padding:0 2px 0 4px;color:#667085;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
    .psh-column-head>span{display:inline-flex;align-items:center;gap:7px;min-width:0}
    .psh-column-head .psh-count{text-transform:none;letter-spacing:0}
    .psh-column-hide{display:inline-grid;place-items:center;flex:none;width:26px;height:26px;border:1px solid rgba(15,23,42,.12);border-radius:8px;background:#fff;color:#475467;font-size:11px;cursor:pointer}
    .psh-column-hide:hover{border-color:rgba(15,23,42,.24);color:#101828}
    .psh-sheet-backdrop{position:fixed;z-index:90;inset:0;background:rgba(15,23,42,.28);animation:psh-fade-in .2s ease-out both}
    .psh-sheet-backdrop.closing{animation:psh-fade-out .18s ease-in both}
    .psh-sheet{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;max-height:min(72%,560px);border-radius:16px 16px 0 0;background:#fff;box-shadow:0 -16px 42px rgba(15,23,42,.18);animation:psh-sheet-in .24s cubic-bezier(.2,.8,.2,1) both}
    .psh-sheet-backdrop.closing .psh-sheet{animation:psh-sheet-out .18s ease-in both}
    .psh-sheet-grip{flex:none;width:36px;height:4px;margin:8px auto 2px;border-radius:999px;background:#d0d5dd}
    .psh-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:none;padding:4px 12px 8px 16px;color:#101828}
    .psh-sheet-head strong{font-size:15px;font-weight:700}
    .psh-sheet-close{width:32px;height:32px;border:0;border-radius:8px;background:#f2f4f7;color:#475467;cursor:pointer}
    .psh-sheet-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 10px calc(14px + var(--fm-window-safe-bottom,0px))}
    @keyframes psh-fade-in{from{opacity:0}to{opacity:1}}
    @keyframes psh-fade-out{from{opacity:1}to{opacity:0}}
    @keyframes psh-sheet-in{from{transform:translateY(100%)}to{transform:translateY(0)}}
    @keyframes psh-sheet-out{from{transform:translateY(0)}to{transform:translateY(100%)}}
    @media (prefers-reduced-motion:reduce){.psh-sheet-backdrop,.psh-sheet{animation:none!important}}
  `;

  /* Installs the styles and the menus' open-state keeping once per document. */
  function install(doc = document){
    if (!doc?.head || doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = css;
    doc.head.appendChild(style);
    doc.addEventListener('toggle', (event) => {
      const menu = event.target;
      if (!menu?.matches?.('details.psh-menu[data-psh-menu]')) return;
      if (menu.open) { openMenus.add(menu.dataset.pshMenu); fitPop(menu); }
      else openMenus.delete(menu.dataset.pshMenu);
    }, true);
    const closeOutside = (event) => {
      if (!openMenus.size) return;
      doc.querySelectorAll('details.psh-menu[open]').forEach((menu) => {
        if (event.type === 'keydown' ? event.key !== 'Escape' : menu.contains(event.target)) return;
        menu.open = false;
        openMenus.delete(menu.dataset.pshMenu);
        if (event.type === 'keydown') menu.querySelector('summary')?.focus?.();
      });
    };
    doc.addEventListener('pointerdown', closeOutside, true);
    doc.addEventListener('keydown', closeOutside, true);
  }

  /* An open menu's popover may run down to the bottom of the window (GP-692); it scrolls only past that. */
  function fitPop(menu){
    const pop = menu.querySelector(':scope > .psh-pop');
    const view = menu.ownerDocument?.defaultView;
    if (!pop || !view) return;
    const top = pop.getBoundingClientRect().top;
    if (top > 0) pop.style.setProperty('--psh-pop-room', `${Math.max(240, Math.floor(view.innerHeight - top - 12))}px`);
  }
  // A view button's word, with its short form for a narrow header ("Week" / "W").
  function viewLabel(view){
    const label = esc(view.label);
    return view.short ? `<span class="psh-view-long">${label}</span><span class="psh-view-short" aria-hidden="true">${esc(view.short)}</span>` : label;
  }
  function group(items, options = {}){
    if (!items?.length) return '';
    return `<span class="psh-group${options.className ? ` ${esc(options.className)}` : ''}" role="group"${options.label ? ` aria-label="${esc(options.label)}"` : ''}>${items.join('')}</span>`;
  }
  /* Everything a person may show or hide on the schedule, as one menu (GP-679). Its button says how many are shown
   * when some are hidden. */
  function filtersHtml(filters){
    const sections = (filters?.sections || []).filter((section) => section?.items?.length || section?.html);
    const items = sections.flatMap((section) => section.items || []);
    if (!items.length) return '';
    // A row with some of its types off (on:'mixed') is not counted as shown.
    const on = items.filter((item) => item.on === true).length;
    return menuHtml({
      key:filters.key || 'filters',
      label:filters.title || filters.label,
      summary:on === items.length ? filters.label : `${filters.label} · ${on}/${items.length}`,
      icon:'fa-filter',
      active:on < items.length,
      body:sections.map((section, index) => `${index && !section.title ? '<hr>' : ''}${menuSectionHtml(section)}${section.html || ''}`).join('')
    });
  }
  function toggleHtml(toggle){
    if (!toggle) return '';
    const label = toggle.label || '';
    const tip = toggle.title || label;
    return `<button type="button" class="psh-btn labelled psh-toggle" aria-pressed="${toggle.on ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(toggle.attrs)}>${icon(toggle.icon)}<span class="psh-label">${esc(label)}</span></button>`;
  }
  /* A dropdown of the host's own settings (GP-645: the Timeline's Group by and Items shown). Its open state survives
   * the host's redraws like the Show menu; the rows inside carry the host's attributes and the host binds them.
   * options: { key, label, summary, icon, active, phone, align:'left', body } */
  function menuHtml(options = {}){
    install(document);
    const key = options.key || 'menu';
    const label = options.label || '';
    const summary = options.phone
      ? `<summary class="psh-phone-btn${options.active ? ' active' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${icon(options.icon)}</summary>`
      : `<summary class="labelled${options.active ? ' active' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${icon(options.icon)}<span class="psh-label">${esc(options.summary || label)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>`;
    return `<details class="psh-menu${options.align === 'left' ? ' left' : ''}" data-psh-menu="${esc(key)}"${openMenus.has(key) ? ' open' : ''}>${summary}<div class="psh-pop" role="group" aria-label="${esc(label)}">${options.body || ''}</div></details>`;
  }
  /* The rows of a menuHtml body: a heading, then checkable rows ({ label, note, icon, on, attrs, title, children }); radio:true
   * for a pick-one list. on:'mixed' is a row some of whose children are off; children are the same rows, drawn indented
   * under it (GP-690: a department's appointment types). A row's note is its hover tooltip, never a line under it (GP-692). */
  function menuSectionHtml(section = {}){
    const role = section.radio ? 'menuitemradio' : 'menuitemcheckbox';
    const row = (item, child) => {
      const classes = child ? 'psh-child' : '';
      const tip = item.note || item.title;
      const checked = item.on === 'mixed' && !section.radio ? 'mixed' : item.on ? 'true' : 'false';
      return `<button type="button"${classes ? ` class="${classes}"` : ''} role="${role}" aria-checked="${checked}"${attrs(item.attrs)}${tip ? ` title="${esc(tip)}"` : ''}><span class="psh-check${section.radio ? ' radio' : ''}" aria-hidden="true"><i class="fas fa-check"></i><i class="fas fa-minus"></i></span>${icon(item.icon)}<span>${esc(item.label)}</span></button>`;
    };
    return `${section.title ? `<div class="psh-pop-head">${esc(section.title)}</div>` : ''}${(section.items || []).map((item) => row(item, false) + (item.children || []).map((childItem) => row(childItem, true)).join('')).join('')}`;
  }
  /* A timeline's zoom: a 0..100 slider and a Fit button, both carrying the host's attributes (GP-645).
   * options: { value, label, sliderAttrs, fit:{ label, on, attrs, title } } */
  function zoomHtml(options = {}){
    install(document);
    const label = options.label || '';
    const fit = options.fit ? `<button type="button" class="psh-zoom-fit" aria-pressed="${options.fit.on ? 'true' : 'false'}"${options.fit.title ? ` title="${esc(options.fit.title)}"` : ''}${attrs(options.fit.attrs)}>${esc(options.fit.label || 'Fit')}</button>` : '';
    return `<span class="psh-zoom" role="group" aria-label="${esc(label)}"><i class="fas fa-magnifying-glass" aria-hidden="true"></i><input type="range" class="psh-zoom-slider" min="0" max="100" step="1" value="${esc(Math.round(Number(options.value) || 0))}" aria-label="${esc(label)}"${attrs(options.sliderAttrs)}>${fit}</span>`;
  }
  // The project version's "Show other projects" toggle, declared by the host into the header's toggle slot.
  function otherProjectsToggle(options = {}){
    const on = options.on !== false;
    return { id:'other_projects', label:words.otherProjects(), title:on ? words.hideOtherProjects() : words.showOtherProjects(), icon:on ? 'fa-eye' : 'fa-eye-slash', on, attrs:options.attrs || 'data-schedule-show-others' };
  }
  function columnToggleHtml(column, phone = false){
    if (!column) return '';
    const tip = column.open ? words.hideToPlace() : words.showToPlace();
    const count = Number(column.count) > 0 ? `<span class="psh-count">${esc(column.count)}</span>` : '';
    if (phone) return `<button type="button" class="psh-phone-btn psh-column-toggle" aria-pressed="${column.open ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(column.attrs)}><i class="fas fa-inbox" aria-hidden="true"></i>${count}</button>`;
    return `<button type="button" class="psh-btn labelled psh-column-toggle" aria-pressed="${column.open ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(column.attrs)}><i class="fas fa-inbox" aria-hidden="true"></i><span class="psh-label">${esc(column.label || words.toPlace())}</span>${count}</button>`;
  }
  function newEventHtml(newEvent, phone = false){
    if (!newEvent) return '';
    const label = newEvent.label || words.newEvent();
    if (phone) return `<button type="button" class="psh-phone-new" aria-label="${esc(label)}"${newEvent.title ? ` data-fm-tooltip="${esc(newEvent.title)}"` : ` title="${esc(label)}"`}${attrs(newEvent.attrs)}><i class="fas fa-plus" aria-hidden="true"></i>${newEvent.html || ''}</button>`;
    return `<button type="button" class="psh-new"${newEvent.title ? ` data-fm-tooltip="${esc(newEvent.title)}"` : ''}${attrs(newEvent.attrs)}><i class="fas fa-plus" aria-hidden="true"></i><span class="psh-new-label">${esc(label)}</span>${newEvent.html || ''}</button>`;
  }
  function settingsHtml(settings, phone = false){
    if (!settings) return '';
    return `<button type="button" class="${phone ? 'psh-phone-btn' : 'psh-btn icon'} psh-settings" aria-label="${esc(settings.label)}" title="${esc(settings.label)}"${attrs(settings.attrs)}><i class="fas fa-gear" aria-hidden="true"></i></button>`;
  }

  /* The desktop header.
   * options: { className, attributes, icon, title, titleLong, titleClass, statusHtml,
   *   headingHtml (host controls drawn after the title, top left: the Timeline's zoom; hidden on a narrow header, so
   *   the host repeats them in a menu inside .psh-when-narrow),
   *   nav:{ prev, today, next } (attribute strings), views:[{ id, label, short, active, attrs }],
   *   extraHtml (a host group drawn after the views: Routing's target, Timeline's Add section),
   *   surfaces:[{ id, label, icon, active, attrs }] (drawn when more than one),
   *   filters:{ key, label, title, sections:[{ title, items:[{ label, note, icon, on, attrs, title, children }], html }] },
   *     (the one Show menu: departments, layers; add a row or a section, not a button)
   *   toggles:[{ label, title, icon, on, attrs }] (one switch the host itself needs, not a list of filters),
   *   newEvent:{ label, attrs, title, html },
   *   column:{ open, count, attrs, label }, settings:{ label, attrs } } */
  function html(options = {}){
    install(document);
    const nav = options.nav ? group([
      `<button type="button"${attrs(options.nav.prev)} aria-label="${esc(words.previous())}" title="${esc(words.previous())}"><i class="fas fa-chevron-left" aria-hidden="true"></i></button>`,
      `<button type="button"${attrs(options.nav.today)}>${esc(words.today())}</button>`,
      `<button type="button"${attrs(options.nav.next)} aria-label="${esc(words.next())}" title="${esc(words.next())}"><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`
    ], { className:'psh-nav' }) : '';
    const views = group((options.views || []).map((view) => `<button type="button" aria-pressed="${view.active ? 'true' : 'false'}"${view.short ? ` title="${esc(view.label)}" aria-label="${esc(view.label)}"` : ''}${attrs(view.attrs)}>${viewLabel(view)}</button>`), { className:'psh-views', label:words.views() });
    const surfaces = (options.surfaces || []).length > 1
      ? group(options.surfaces.map((surface) => `<button type="button" aria-pressed="${surface.active ? 'true' : 'false'}" aria-label="${esc(surface.label)}" title="${esc(surface.label)}"${attrs(surface.attrs)}>${icon(surface.icon)}</button>`), { className:'psh-surfaces' })
      : '';
    const tools = [
      nav,
      views,
      options.extraHtml || '',
      surfaces,
      filtersHtml(options.filters),
      ...(options.toggles || []).map(toggleHtml),
      newEventHtml(options.newEvent),
      columnToggleHtml(options.column),
      // Settings stays last in a row of buttons (slots: nothing goes right of it).
      settingsHtml(options.settings)
    ].filter(Boolean).join('');
    const titleLong = options.titleLong || options.title || '';
    return `<div class="psh${options.className ? ` ${esc(options.className)}` : ''}" data-schedule-header${attrs(options.attributes)}>
      <div class="psh-heading${options.headingHtml ? ' psh-with-heading' : ''}">${options.icon === false ? '' : `<span class="psh-icon" aria-hidden="true"><i class="fas ${esc(options.icon || 'fa-calendar-days')}"></i></span>`}<h2 class="psh-title${options.titleClass ? ` ${esc(options.titleClass)}` : ''}" title="${esc(titleLong)}">${esc(options.title || '')}</h2>${options.headingHtml ? `<span class="psh-heading-tools">${options.headingHtml}</span>` : ''}${options.statusHtml ? `<div class="psh-status">${options.statusHtml}</div>` : ''}</div>
      <div class="psh-tools">${tools}</div>
    </div>`;
  }

  /* The phone form's controls, after the shared phone toolbar's view menu, month and ‹ ›, in the desktop order. */
  function phoneToolsHtml(options = {}){
    install(document);
    const toggles = (options.toggles || []).map((toggle) => `<button type="button" class="psh-phone-btn psh-toggle" aria-pressed="${toggle.on ? 'true' : 'false'}" aria-label="${esc(toggle.title || toggle.label)}" title="${esc(toggle.title || toggle.label)}"${attrs(toggle.attrs)}>${icon(toggle.icon)}</button>`);
    return `<span class="psh-phone-tools">${[
      options.departmentsHtml || '',
      ...toggles,
      options.extraHtml || '',
      columnToggleHtml(options.column, true),
      settingsHtml(options.settings, true),
      newEventHtml(options.newEvent, true)
    ].filter(Boolean).join('')}</span>`;
  }

  /* The right-hand column's head: what it holds, how many, and the button that folds it. */
  function columnHeadHtml(options = {}){
    install(document);
    const count = Number(options.count) > 0 ? `<span class="psh-count">${esc(options.count)}</span>` : '';
    const hide = options.hideAttrs ? `<button type="button" class="psh-column-hide"${attrs(options.hideAttrs)} aria-label="${esc(words.hideToPlace())}" title="${esc(words.hideToPlace())}"><i class="fas fa-angles-right" aria-hidden="true"></i></button>` : '';
    return `<div class="psh-column-head${options.className ? ` ${esc(options.className)}` : ''}"><span>${esc(options.title || words.toPlace())}${count}</span>${hide}</div>`;
  }

  /* The phone's bottom sheet for what waits to be placed. */
  function sheetHtml(options = {}){
    install(document);
    const title = options.title || words.toPlace();
    return `<div class="psh-sheet-backdrop${options.closing ? ' closing' : ''}"${attrs(options.backdropAttrs)}><section class="psh-sheet${options.className ? ` ${esc(options.className)}` : ''}" role="dialog" aria-label="${esc(options.label || title)}"${attrs(options.attributes)}><div class="psh-sheet-grip" aria-hidden="true"></div><div class="psh-sheet-head"><strong>${esc(title)}</strong><button type="button" class="psh-sheet-close"${attrs(options.closeAttrs)} aria-label="${esc(words.close())}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="psh-sheet-body">${options.body || `<p class="psh-empty">${esc(words.nothingToPlace())}</p>`}</div></section></div>`;
  }

  window.PlatformScheduleHeader = { html, phoneToolsHtml, columnHeadHtml, sheetHtml, menuHtml, menuSectionHtml, zoomHtml, otherProjectsToggle, install, words };
})();
