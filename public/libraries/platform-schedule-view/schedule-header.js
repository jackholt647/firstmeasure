/* One header for every schedule (GP-479): the global Scheduling tab and a
 * project window's Schedule tab draw the same row from what they declare.
 *
 *   [icon] Nov 29 - Dec 5, 2026   ‹ Today ›  Day 4 Day Week Month  [calendar|team|timeline]
 *                                  [Show] [the view's buttons] [New event] [To schedule] [gear]
 *
 * The header is one line at every width (GP-679): it never wraps. As it narrows, the ranges take their short names,
 * labels fold to icons, New event to its plus, and last the ranges and views fold into one menu (GP-785). Where each
 * step happens is worked out from this header's own words and buttons (foldClass), so no host sets a width.
 *
 * What a person may show, hide, sort or group (departments, types, layers, the open view's own options) is a section of
 * the one "Show" menu (`filters`), never a button or a second menu.
 *
 * Nothing here holds schedule state or binds a click: every control carries
 * the host's own data attribute (`attrs`, written as is) and the host binds
 * it as before, so a guide or test that finds `[data-new-appointment]` still
 * finds it. The only behaviour kept here is a menu's open state (the
 * show menu stays open while the host redraws after each pick).
 *
 * On a phone the host keeps PlatformScheduleView.mobileCalendarToolbarHtml
 * (view menu, month picker, today, ‹ ›) and `phoneToolsHtml` adds the same
 * controls after it, in the same order; what waits to be scheduled opens in
 * `sheetHtml`, the bottom sheet both apps use. `columnHeadHtml` is the head
 * of the right-hand column of that work on a desktop.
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
    // The one name of the column of work with no date yet, here and in the project window.
    column:() => globalThis.PlatformLanguage?.text("platform-schedule-view","column_name","To schedule") ?? "To schedule",
    toPlace:() => words.column(),
    setup:() => globalThis.PlatformLanguage?.text("scheduling","m_b06faf127e1505","Setup") ?? "Setup",
    view:() => globalThis.PlatformLanguage?.text("scheduling","m_view_options_short","View") ?? "View",
    previous:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_bb31fd73cbfe3b","Previous") ?? "Previous",
    next:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_5e03a7c216f500","Next") ?? "Next",
    today:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_23929ba4ba84dd","Today") ?? "Today",
    views:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_a99f089bfd8ec8","Calendar views") ?? "Calendar views",
    close:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_3742924668fb10","Close") ?? "Close",
    otherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_2cb5f708daae7f","Other projects") ?? "Other projects",
    showOtherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_c0c4660a17eb91","Show other projects") ?? "Show other projects",
    hideOtherProjects:() => globalThis.PlatformLanguage?.text("platform-schedule-view","m_a95b910c2fc5aa","Hide other projects") ?? "Hide other projects",
    nothingToPlace:() => globalThis.PlatformLanguage?.text("platform-schedule-view","column_empty","Nothing to schedule") ?? "Nothing to schedule"
  };

  const css = `
    .psh,.psh-phone-tools,.psh-sheet,.psh-column-head{--psh-line:var(--fm-border,#e4e7ec);--psh-surface:var(--fm-surface,#fff);--psh-hover:var(--fm-hover,#f2f4f7);--psh-text:var(--fm-text,#101828);--psh-text-2:var(--fm-text-2,#475467);--psh-text-3:var(--fm-text-3,#667085);--psh-brand:var(--primary,#d93025);--psh-brand-text:var(--primary-readable,var(--primary,#d93025));--psh-tint:color-mix(in srgb,var(--primary,#d93025) 10%,var(--fm-surface,#fff));--psh-ease:cubic-bezier(.4,0,.2,1)}
    .psh{box-sizing:border-box;display:flex;align-items:center;gap:12px;flex-wrap:nowrap;flex:none;min-height:56px;padding:10px 14px;background:var(--psh-surface);border-bottom:1px solid var(--psh-line);color:var(--psh-text);container-type:inline-size;container-name:psh}
    .psh *{box-sizing:border-box}
    .psh-heading{display:flex;align-items:center;gap:10px;flex:1 1 0;min-width:0}
    .psh-icon{display:grid;place-items:center;flex:none;width:32px;height:32px;border-radius:9px;background:var(--psh-brand);color:var(--on-primary,#fff);font-size:15px}
    .psh-title{margin:0;min-width:0;font-size:18px;font-weight:600;line-height:1.2;letter-spacing:0;color:var(--psh-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .psh-status{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0;overflow:hidden}
    .psh-tools{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;flex-wrap:nowrap}
    .psh-group{display:inline-flex;align-items:center;gap:2px;flex:none;height:32px;padding:2px;border:1px solid var(--psh-line);border-radius:9px;background:var(--psh-surface)}
    .psh-group>button,.psh-btn,.psh-menu>summary{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:26px;min-width:26px;padding:0 9px;border:0;border-radius:7px;background:transparent;color:var(--psh-text-2);font:inherit;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background-color .15s var(--psh-ease),color .15s var(--psh-ease),border-color .15s var(--psh-ease)}
    .psh-group>button:hover{background:var(--psh-hover);color:var(--psh-text)}
    .psh-group>button[aria-pressed="true"],.psh-group>button.active{background:var(--psh-tint);color:var(--psh-brand-text)}
    .psh-group>button:disabled{opacity:.45;cursor:default}
    .psh-btn,.psh-menu>summary{flex:none;height:32px;min-width:32px;padding:0 10px;border:1px solid var(--psh-line);border-radius:9px;background:var(--psh-surface)}
    .psh-btn:hover,.psh-menu>summary:hover{border-color:var(--fm-border-strong,#d0d5dd);background:var(--psh-hover);color:var(--psh-text)}
    .psh-btn:disabled{opacity:.55;cursor:default}
    .psh-btn.icon{width:32px;padding:0}
    .psh-btn[aria-pressed="true"]{border-color:color-mix(in srgb,var(--psh-brand) 40%,var(--psh-surface));background:var(--psh-tint);color:var(--psh-brand-text)}
    :is(.psh,.psh-phone-tools,.psh-sheet,.psh-column-head) :is(button,summary):focus-visible{outline:2px solid var(--psh-brand);outline-offset:2px}
    .psh-new{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;height:32px;padding:0 12px;border:0;border-radius:9px;background:var(--psh-brand);color:var(--on-primary,#fff);font:inherit;font-size:12px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;transition:filter .15s var(--psh-ease)}
    .psh-new:hover{filter:brightness(.95)}
    .psh-new>i{font-size:11px}
    .psh-count{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--fm-surface-3,#f2f4f7);color:var(--psh-text-2);font-size:11px;font-weight:600}
    /* A mark on a button's top-right corner: how many wait (GP-496), or that a first setup is to do. The button keeps its size and place. */
    .psh-column-toggle,.psh-new,.psh-phone-new{position:relative}
    :is(.psh,.psh-phone-tools) .psh-column-toggle .psh-count,.psh-setup{position:absolute;z-index:1;top:-7px;right:-7px;display:grid;place-items:center;min-width:17px;height:17px;padding:0 5px;border-radius:999px;background:#fdb022;color:#1d2939;font-size:10px;font-weight:600;line-height:1;box-shadow:0 0 0 2px var(--psh-surface);pointer-events:none}
    .psh-phone-tools :is(.psh-column-toggle .psh-count,.psh-setup){top:-4px;right:-4px}
    .psh-phone-tools .psh-setup{width:10px;min-width:0;height:10px;padding:0;font-size:0}
    .psh-check{display:inline-grid;place-items:center;flex:none;width:14px;height:14px;border:1.5px solid var(--fm-text-4,#98a2b3);border-radius:4px;background:var(--psh-surface);color:transparent;font-size:8px;transition:background-color .15s var(--psh-ease),border-color .15s var(--psh-ease)}
    .psh-check>i{font-size:8px!important}
    :is([aria-pressed="true"],[aria-checked="true"],[aria-checked="mixed"])>.psh-check{border-color:var(--psh-brand);background:var(--psh-brand);color:var(--on-primary,#fff)}
    .psh-check.radio{border-radius:50%}
    .psh-check>.fa-minus,[aria-checked="mixed"]>.psh-check>.fa-check{display:none}
    [aria-checked="mixed"]>.psh-check>.fa-minus{display:inline}
    .psh-menu{position:relative;flex:none}
    .psh-menu>summary{list-style:none}
    .psh-menu>summary::-webkit-details-marker{display:none}
    .psh-menu[open]>summary{border-color:var(--fm-border-strong,#d0d5dd);background:var(--psh-hover);color:var(--psh-text)}
    .psh-menu>summary.active{border-color:color-mix(in srgb,var(--psh-brand) 40%,var(--psh-surface));color:var(--psh-brand-text)}
    .psh-menu>summary .fa-chevron-down{font-size:9px;opacity:.7;transition:rotate .18s var(--psh-ease)}
    .psh-menu[open]>summary .fa-chevron-down{rotate:180deg}
    /* A menu fades and settles in, and leaves the same way. */
    .psh-menu::details-content{opacity:0;transition:opacity .16s var(--psh-ease),content-visibility .16s allow-discrete}
    .psh-menu[open]::details-content{opacity:1}
    /* As tall as the room below it allows (GP-692: fitPop sets --psh-pop-room when it opens), so a long Show menu does not scroll in a small box. */
    .psh-pop{position:absolute;z-index:60;top:calc(100% + 6px);right:0;display:grid;gap:2px;width:max-content;min-width:220px;max-width:min(380px,calc(100vw - 24px));max-height:var(--psh-pop-room,calc(100vh - 140px));overflow:auto;overscroll-behavior:contain;padding:6px;border:1px solid var(--psh-line);border-radius:12px;background:var(--psh-surface);color:var(--psh-text);box-shadow:var(--fm-shadow-lg,0 18px 44px rgba(15,23,42,.16));translate:0 -6px;transition:translate .16s var(--psh-ease)}
    .psh-menu[open]>.psh-pop{translate:0 0}
    @starting-style{.psh-menu[open]>.psh-pop{translate:0 -6px}}
    .psh-pop>button{display:flex;align-items:center;gap:9px;width:100%;min-height:32px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--psh-text-2);font:inherit;font-size:12px;font-weight:600;text-align:left;cursor:pointer;transition:background-color .15s var(--psh-ease)}
    .psh-pop>button:hover{background:var(--psh-hover)}
    .psh-pop>button[aria-checked="true"]{color:var(--psh-text)}
    .psh-pop>button>.fas:not(.fa-check){width:14px;text-align:center;color:var(--psh-text-3)}
    .psh-pop>hr{width:100%;margin:4px 0;border:0;border-top:1px solid var(--psh-line)}
    .psh-pop-head{padding:10px 10px 3px;color:var(--psh-text-3);font-size:11px;font-weight:600}
    .psh-pop-head:first-child{padding-top:4px}
    .psh-pop>button.psh-child{min-height:28px;padding-left:33px;font-weight:500}
    .psh-pop>button.psh-child>.psh-check{width:12px;height:12px}
    .psh-view-short,.psh-viewmenu{display:none}
    /* Phone: the same controls after the shared phone toolbar. */
    .psh-phone-tools{display:inline-flex;align-items:center;gap:2px;flex:none}
    .psh-phone-btn{position:relative;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;padding:0;border:0;border-radius:8px;background:transparent;color:var(--psh-text-2);font:inherit;font-size:14px;cursor:pointer;-webkit-tap-highlight-color:transparent}
    .psh-menu>summary.psh-phone-btn{width:34px;height:34px;min-width:34px;padding:0;border:0;border-radius:8px;background:transparent;font-size:14px}
    .psh-menu[open]>summary.psh-phone-btn{background:var(--psh-hover)}
    .psh-phone-tools .psh-pop{position:fixed;top:auto;right:8px;left:8px;margin:6px 0 0 auto;width:auto;min-width:0;max-width:420px}
    .psh-phone-tools .psh-pop>button{min-height:40px;font-size:13px}
    .psh-phone-btn.active,.psh-phone-btn[aria-pressed="true"]{background:var(--psh-tint);color:var(--psh-brand-text)}
    .psh-phone-new{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;margin-left:2px;border:0;border-radius:9px;background:var(--psh-brand);color:var(--on-primary,#fff);font-size:14px;cursor:pointer}
    /* The right-hand column's head and the phone sheet. */
    .psh-column-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px;padding:0 2px 0 4px;color:var(--psh-text);font-size:13px;font-weight:600}
    .psh-column-head>span{display:inline-flex;align-items:center;gap:7px;min-width:0}
    .psh-column-hide{display:inline-grid;place-items:center;flex:none;width:26px;height:26px;border:0;border-radius:8px;background:transparent;color:var(--psh-text-3);font-size:11px;cursor:pointer;transition:background-color .15s var(--psh-ease),color .15s var(--psh-ease)}
    .psh-column-hide:hover{background:var(--psh-hover);color:var(--psh-text)}
    .psh-sheet-backdrop{position:fixed;z-index:90;inset:0;background:var(--fm-scrim,rgba(15,23,42,.28));animation:psh-fade-in .2s ease-out both}
    .psh-sheet-backdrop.closing{animation:psh-fade-out .18s ease-in both}
    .psh-sheet{position:absolute;left:0;right:0;bottom:0;display:flex;flex-direction:column;max-height:min(72%,560px);border-radius:16px 16px 0 0;background:var(--psh-surface);box-shadow:var(--fm-shadow-lg,0 -16px 42px rgba(15,23,42,.18));animation:psh-sheet-in .24s cubic-bezier(.2,.8,.2,1) both}
    .psh-sheet-backdrop.closing .psh-sheet{animation:psh-sheet-out .18s ease-in both}
    .psh-sheet-grip{flex:none;width:36px;height:4px;margin:8px auto 2px;border-radius:999px;background:var(--fm-border-strong,#d0d5dd)}
    .psh-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex:none;padding:4px 12px 8px 16px;color:var(--psh-text);touch-action:none}
    .psh-sheet-head strong{font-size:15px;font-weight:600}
    .psh-sheet-close{width:32px;height:32px;border:0;border-radius:8px;background:var(--psh-hover);color:var(--psh-text-2);cursor:pointer}
    .psh-sheet-body{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;padding:0 10px calc(14px + var(--fm-window-safe-bottom,0px))}
    /* The smallest phones: every button stays, closer together. */
    @media (max-width:350px){.psh-phone-tools{gap:0}.psh-phone-btn,.psh-menu>summary.psh-phone-btn,.psh-phone-new{width:29px;min-width:0}}
    @keyframes psh-fade-in{from{opacity:0}to{opacity:1}}
    @keyframes psh-fade-out{from{opacity:1}to{opacity:0}}
    @keyframes psh-sheet-in{from{transform:translateY(100%)}to{transform:translateY(0)}}
    @keyframes psh-sheet-out{from{transform:translateY(0)}to{transform:translateY(100%)}}
    @media (prefers-reduced-motion:reduce){.psh-sheet-backdrop,.psh-sheet{animation:none!important}:is(.psh,.psh-phone-tools) *,.psh-menu::details-content{transition:none!important}}
  `;

  /* Where a header gives way, from what is in it: the widths its words, labels and buttons need, as one class whose
   * container queries are added to the page once. Words are measured by their length, which is close enough for a
   * decision and never touches layout. Steps: short range names, icons for labels, a plus for New event, one menu. */
  const textWidth = (text, size = 12) => [...String(text ?? '')].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2e80 ? 1 : letter === ' ' ? .32 : /[ilj1.,'|()\-]/.test(letter) ? .38 : /[mwMW]/.test(letter) ? .98 : /[A-Z]/.test(letter) ? .78 : .66), 0) * size;
  function foldClass(options, summary){
    const views = options.views || [], surfaces = (options.surfaces || []).length > 1 ? options.surfaces.length : 0, actions = options.actions || [];
    const gap = 8, plain = (options.nav ? textWidth(words.today()) + 82 : 0) + (options.settings ? 32 + gap : 0) + (options.extraHtml ? 60 + textWidth(String(options.extraHtml).replace(/<[^>]*>/g, '').trim()) + gap : 0) + 28 + 12;
    const range = (name) => views.length ? views.reduce((sum, view) => sum + Math.max(26, textWidth(name(view)) + 20), 6) + gap : 0;
    const surface = surfaces ? surfaces * 32 + 6 + gap : 0;
    const labels = [summary && textWidth(summary) + 55, ...(options.toggles || []).concat(actions).map((item) => textWidth(item.label) + 40), options.column && textWidth(words.column()) + 40].filter(Boolean);
    const icons = labels.length * (32 + gap), full = labels.reduce((sum, width) => sum + width + gap, 0);
    const fresh = options.newEvent ? textWidth(options.newEvent.label || words.newEvent()) + 42 + gap : 0, plus = options.newEvent ? 32 + gap : 0;
    // The title keeps its words to the third step, then its first ones.
    // A longer or shorter date must not move the buttons under the pointer (Next, Next): room is kept for the longest of
    // its kind. A status without words (a spinner) takes none.
    const said = String(options.title ?? ''), kept = /\s[-–]\s/.test(said) ? 'Dec 27, 2026 - Feb 6, 2027' : said ? 'Wed, Sep 30' : '';
    const title = Math.max(textWidth(said, 18), textWidth(kept, 18)) * 1.02 + 52 + (String(options.statusHtml || '').replace(/<[^>]*>/g, '').trim() ? 90 : 0);
    const at = [title + plain + range((view) => view.label) + surface + full + fresh, title + plain + range((view) => view.short || view.label) + surface + full + fresh, Math.min(title, 190) + plain + range((view) => view.short || view.label) + surface + icons + fresh, Math.min(title, 150) + plain + range((view) => view.short || view.label) + surface + icons + plus]
      .map((width) => Math.ceil(width / 10) * 10);
    const name = `psh-f-${at.join('-')}`;
    const sheet = document.getElementById(STYLE_ID)?.sheet;
    if (sheet && !folds.has(name)) {
      folds.add(name);
      const step = (width, rules) => rules.forEach(([selector, body]) => sheet.insertRule(`@container psh (max-width:${width}px){${selector.split(',').map((one) => `.${name} ${one}`).join(',')}{${body}}}`, sheet.cssRules.length));
      step(at[0], [['.psh-view-long', 'display:none'], ['.psh-view-short', 'display:inline']]);
      step(at[1], [['.psh-label,.psh-menu>summary .fa-chevron-down', 'display:none'], ['.psh-btn.labelled,.psh-menu>summary.labelled', 'width:32px;padding:0']]);
      step(at[2], [['.psh-new-label', 'display:none'], ['.psh-new', 'width:32px;padding:0'], ['.psh-setup', 'top:-4px;right:-4px;width:10px;min-width:0;height:10px;padding:0;font-size:0']]);
      step(at[3], [['.psh-views,.psh-surfaces,.psh-icon', 'display:none'], ['.psh-viewmenu', 'display:block'], ['.psh-title', 'font-size:15px'], ['.psh-tools', 'gap:6px']]);
    }
    return name;
  }
  const folds = new Set();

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
    followFinger(doc);
  }

  /* A phone's bottom tray (the sheet of `sheetHtml`, the calendar's event tray) follows a finger pulling it down: far or
   * fast enough and it closes from where the finger left it, else it glides back. A list in it that is scrolled scrolls. */
  const TRAYS = '.psh-sheet,.prs-event-tray';
  function followFinger(doc){
    doc.addEventListener('touchstart', (event) => {
      const tray = event.touches.length === 1 ? event.target.closest?.(TRAYS) : null;
      if (!tray || tray.closest('.closing')) return;
      for (let node = event.target; node && node !== tray.parentElement; node = node.parentElement) if (node.scrollTop > 0) return;
      const start = event.touches[0], x = start.clientX, y = start.clientY;
      let at = event.timeStamp, last = 0, speed = 0, pulling = false;
      const stop = () => { doc.removeEventListener('touchmove', move); doc.removeEventListener('touchend', end); doc.removeEventListener('touchcancel', end); };
      const move = (next) => {
        const touch = next.touches[0], dy = touch.clientY - y;
        if (!pulling) {
          // Another gesture has it: a second finger, a sideways or upward one, or an item picked up from the list.
          if (next.touches.length > 1 || next.defaultPrevented || dy < -6 || Math.abs(touch.clientX - x) > Math.max(8, Math.abs(dy))) { stop(); return; }
          if (dy < 8) return;
          pulling = true;
          tray.style.transition = 'none';
        }
        if (next.cancelable) next.preventDefault();
        speed = (dy - last) / Math.max(1, next.timeStamp - at); last = dy; at = next.timeStamp;
        tray.style.translate = `0 ${Math.max(0, dy - 8)}px`;
      };
      const end = (up) => {
        stop();
        if (!pulling) return;
        const far = last > Math.min(140, tray.offsetHeight / 3), quick = speed > .5 && last > 24;
        if (up.type === 'touchend' && (far || quick)) {
          const button = tray.querySelector('.psh-sheet-close');
          if (tray.__prsTrayClose) tray.__prsTrayClose();
          else {
            const from = tray.style.translate;
            button?.click();
            // It slides out from where the finger left it. The redraw that closes it may have put a new one in its place.
            const leaving = tray.isConnected ? tray : doc.querySelector('.psh-sheet-backdrop.closing > .psh-sheet');
            if (leaving?.closest('.closing')) leaving.animate?.([{ translate:from }, { translate:from }], 400);
          }
          // Closed, or asked first and still here: then it goes back up.
          if (!tray.isConnected || tray.inert || tray.closest('.closing')) return;
        }
        tray.style.transition = window.matchMedia?.('(prefers-reduced-motion:reduce)').matches ? 'none' : 'translate .22s cubic-bezier(.2,.8,.2,1)';
        tray.style.translate = '0 0';
      };
      doc.addEventListener('touchmove', move, { passive:false });
      doc.addEventListener('touchend', end);
      doc.addEventListener('touchcancel', end);
    }, { passive:true });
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
  /* Everything a person may show, hide, sort or group on the schedule, as one menu (GP-679, GP-785). Its button says how
   * many are shown when some are hidden; a section marked `own` (the open view's options) is not counted. */
  function filterSections(filters){
    return (filters?.sections || []).filter((section) => section?.items?.length || section?.html);
  }
  function filterSummary(filters){
    const items = filterSections(filters).filter((section) => !section.own).flatMap((section) => section.items || []);
    // A row with some of its types off (on:'mixed') is not counted as shown.
    const on = items.filter((item) => item.on === true).length;
    return { less:on < items.length, text:on === items.length ? filters.label : `${filters.label} · ${on}/${items.length}` };
  }
  function filtersHtml(filters, phone = false){
    const sections = filterSections(filters);
    if (!sections.length) return '';
    const summary = filterSummary(filters);
    return menuHtml({
      key:filters.key || 'filters',
      label:filters.title || filters.label,
      summary:summary.text,
      icon:'fa-sliders',
      active:summary.less,
      phone,
      body:sections.map((section, index) => `${index && !section.title ? '<hr>' : ''}${menuSectionHtml(section)}${section.html || ''}`).join('')
    });
  }
  // A button the open view adds ({ id, label, title, icon, on, busy, disabled, primary, attrs }).
  function actionHtml(action, phone = false){
    const tip = esc(action.title || action.label);
    const state = `aria-label="${tip}" title="${tip}"${action.busy || action.disabled ? ' disabled' : ''}${action.on === undefined ? '' : ` aria-pressed="${action.on ? 'true' : 'false'}"`}${attrs(action.attrs)}`;
    const glyph = `<i class="fas ${action.busy ? 'fa-spinner fa-spin' : esc(action.icon || 'fa-bolt')}" aria-hidden="true"></i>`;
    if (phone) return `<button type="button" class="psh-phone-btn" ${state}>${glyph}</button>`;
    return `<button type="button" class="${action.primary ? 'psh-new' : 'psh-btn labelled'}" ${state}>${glyph}<span class="${action.primary ? 'psh-new-label' : 'psh-label'}">${esc(action.label)}</span></button>`;
  }
  // The ranges and the views as one menu, for a header with no room for their buttons.
  function viewMenuHtml(options){
    const views = options.views || [], surfaces = (options.surfaces || []).length > 1 ? options.surfaces : [];
    if (views.length + surfaces.length < 2) return '';
    const open = surfaces.find((item) => item.active), range = views.find((item) => item.active);
    const row = (item) => ({ label:item.label, icon:item.icon, on:item.active, attrs:item.attrs });
    const body = [surfaces, views].filter((list) => list.length).map((list) => menuSectionHtml({ radio:true, items:list.map(row) })).join('<hr>');
    return menuHtml({ key:`${options.filters?.key || 'schedule'}-view`, className:'psh-viewmenu', label:words.views(), summary:range?.label || open?.label || words.view(), icon:open?.icon || 'fa-calendar-days', body });
  }
  function toggleHtml(toggle){
    if (!toggle) return '';
    const label = toggle.label || '';
    const tip = toggle.title || label;
    return `<button type="button" class="psh-btn labelled psh-toggle" aria-pressed="${toggle.on ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(toggle.attrs)}>${icon(toggle.icon)}<span class="psh-label">${esc(label)}</span></button>`;
  }
  /* A dropdown of the host's own settings (GP-645: the Timeline's Group by and Items shown). Its open state survives
   * the host's redraws like the Show menu; the rows inside carry the host's attributes and the host binds them.
   * options: { key, label, summary, icon, active, phone, className, body } */
  function menuHtml(options = {}){
    install(document);
    const key = options.key || 'menu';
    const label = options.label || '';
    const summary = options.phone
      ? `<summary class="psh-phone-btn${options.active ? ' active' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${icon(options.icon)}</summary>`
      : `<summary class="labelled${options.active ? ' active' : ''}" aria-label="${esc(label)}" title="${esc(label)}">${icon(options.icon)}<span class="psh-label">${esc(options.summary || label)}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>`;
    return `<details class="psh-menu${options.className ? ` ${esc(options.className)}` : ''}" data-psh-menu="${esc(key)}"${openMenus.has(key) ? ' open' : ''}>${summary}<div class="psh-pop" role="group" aria-label="${esc(label)}">${options.body || ''}</div></details>`;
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
  // The project version's "Show other projects" toggle, declared by the host into the header's toggle slot.
  function otherProjectsToggle(options = {}){
    const on = options.on !== false;
    return { id:'other_projects', label:words.otherProjects(), title:on ? words.hideOtherProjects() : words.showOtherProjects(), icon:on ? 'fa-eye' : 'fa-eye-slash', on, attrs:options.attrs || 'data-schedule-show-others' };
  }
  function columnToggleHtml(column, phone = false){
    if (!column) return '';
    const tip = words.column();
    const count = Number(column.count) > 0 ? `<span class="psh-count">${esc(column.count)}</span>` : '';
    if (phone) return `<button type="button" class="psh-phone-btn psh-column-toggle" aria-pressed="${column.open ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(column.attrs)}><i class="fas fa-inbox" aria-hidden="true"></i>${count}</button>`;
    return `<button type="button" class="psh-btn labelled psh-column-toggle" aria-pressed="${column.open ? 'true' : 'false'}" aria-label="${esc(tip)}" title="${esc(tip)}"${attrs(column.attrs)}><i class="fas fa-inbox" aria-hidden="true"></i><span class="psh-label">${esc(column.label || words.column())}</span>${count}</button>`;
  }
  // The first setup is still to do: a mark on the button that starts it.
  const setupHtml = (button) => button.setup ? `<span class="psh-setup" aria-hidden="true">${esc(words.setup())}</span>` : '';
  function newEventHtml(newEvent, phone = false){
    if (!newEvent) return '';
    const label = newEvent.label || words.newEvent();
    if (phone) return `<button type="button" class="psh-phone-new" aria-label="${esc(label)}"${newEvent.title ? ` data-fm-tooltip="${esc(newEvent.title)}"` : ` title="${esc(label)}"`}${attrs(newEvent.attrs)}><i class="fas fa-plus" aria-hidden="true"></i>${setupHtml(newEvent)}</button>`;
    return `<button type="button" class="psh-new"${newEvent.title ? ` data-fm-tooltip="${esc(newEvent.title)}"` : ''}${attrs(newEvent.attrs)}><i class="fas fa-plus" aria-hidden="true"></i><span class="psh-new-label">${esc(label)}</span>${setupHtml(newEvent)}</button>`;
  }
  function settingsHtml(settings, phone = false){
    if (!settings) return '';
    return `<button type="button" class="${phone ? 'psh-phone-btn' : 'psh-btn icon'} psh-settings" aria-label="${esc(settings.label)}" title="${esc(settings.label)}"${attrs(settings.attrs)}><i class="fas fa-gear" aria-hidden="true"></i></button>`;
  }

  /* The desktop header.
   * options: { className, attributes, icon, title, titleLong, titleClass, statusHtml,
   *   nav:{ prev, today, next } (attribute strings), views:[{ id, label, short, active, attrs }],
   *   actions:[{ id, label, title, icon, on, busy, disabled, primary, attrs }] (the open view's own buttons),
   *   extraHtml (a host group drawn after the views),
   *   surfaces:[{ id, label, icon, active, attrs }] (drawn when more than one),
   *   filters:{ key, label, title, sections:[{ title, items:[{ label, note, icon, on, attrs, title, children }], html }] },
   *     (the one Show menu: departments, layers, and with own:true the open view's options; add a section, not a button)
   *   toggles:[{ label, title, icon, on, attrs }] (one switch the host itself needs, not a list of filters),
   *   newEvent:{ label, attrs, title, setup },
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
      surfaces,
      viewMenuHtml(options),
      options.extraHtml || '',
      filtersHtml(options.filters),
      ...(options.actions || []).map((action) => actionHtml(action)),
      ...(options.toggles || []).map(toggleHtml),
      newEventHtml(options.newEvent),
      columnToggleHtml(options.column),
      // Settings stays last in a row of buttons (slots: nothing goes right of it).
      settingsHtml(options.settings)
    ].filter(Boolean).join('');
    const titleLong = options.titleLong || options.title || '';
    const fold = foldClass(options, filterSections(options.filters).length ? filterSummary(options.filters).text : '');
    return `<div class="psh ${fold}${options.className ? ` ${esc(options.className)}` : ''}" data-schedule-header${attrs(options.attributes)}>
      <div class="psh-heading">${options.icon === false ? '' : `<span class="psh-icon" aria-hidden="true"><i class="fas ${esc(options.icon || 'fa-calendar-days')}"></i></span>`}<h2 class="psh-title${options.titleClass ? ` ${esc(options.titleClass)}` : ''}" title="${esc(titleLong)}">${esc(options.title || '')}</h2>${options.statusHtml ? `<div class="psh-status">${options.statusHtml}</div>` : ''}</div>
      <div class="psh-tools">${tools}</div>
    </div>`;
  }

  /* The phone form's controls, after the shared phone toolbar's view menu, month and ‹ ›, in the desktop order. */
  function phoneToolsHtml(options = {}){
    install(document);
    const toggles = (options.toggles || []).map((toggle) => `<button type="button" class="psh-phone-btn psh-toggle" aria-pressed="${toggle.on ? 'true' : 'false'}" aria-label="${esc(toggle.title || toggle.label)}" title="${esc(toggle.title || toggle.label)}"${attrs(toggle.attrs)}>${icon(toggle.icon)}</button>`);
    return `<span class="psh-phone-tools">${[
      options.extraHtml || '',
      ...toggles,
      ...(options.actions || []).map((action) => actionHtml(action, true)),
      filtersHtml(options.filters, true),
      columnToggleHtml(options.column, true),
      settingsHtml(options.settings, true),
      newEventHtml(options.newEvent, true)
    ].filter(Boolean).join('')}</span>`;
  }

  /* The right-hand column's head: what it holds, how many, and the button that folds it. */
  function columnHeadHtml(options = {}){
    install(document);
    const count = Number(options.count) > 0 ? `<span class="psh-count">${esc(options.count)}</span>` : '';
    const hide = options.hideAttrs ? `<button type="button" class="psh-column-hide"${attrs(options.hideAttrs)} aria-label="${esc(words.column())}" title="${esc(words.column())}"><i class="fas fa-angles-right" aria-hidden="true"></i></button>` : '';
    return `<div class="psh-column-head${options.className ? ` ${esc(options.className)}` : ''}"><span>${esc(options.title || words.column())}${count}</span>${hide}</div>`;
  }

  /* The phone's bottom sheet for what waits to be placed. */
  function sheetHtml(options = {}){
    install(document);
    const title = options.title || words.column();
    return `<div class="psh-sheet-backdrop${options.closing ? ' closing' : ''}"${attrs(options.backdropAttrs)}><section class="psh-sheet${options.className ? ` ${esc(options.className)}` : ''}" role="dialog" aria-label="${esc(options.label || title)}"${attrs(options.attributes)}><div class="psh-sheet-grip" aria-hidden="true"></div><div class="psh-sheet-head"><strong>${esc(title)}</strong><button type="button" class="psh-sheet-close"${attrs(options.closeAttrs)} aria-label="${esc(words.close())}"><i class="fas fa-xmark" aria-hidden="true"></i></button></div><div class="psh-sheet-body">${options.body || `<p class="psh-empty">${esc(words.nothingToPlace())}</p>`}</div></section></div>`;
  }

  window.PlatformScheduleHeader = { html, phoneToolsHtml, columnHeadHtml, sheetHtml, menuHtml, menuSectionHtml, otherProjectsToggle, install, words };
})();
