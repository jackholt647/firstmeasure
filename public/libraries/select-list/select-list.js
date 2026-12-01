/* FirstMate select list (1M8-240): a styled, keyboard-accessible listbox in the app's menu style (the account switcher and
 * People menus) shown in place of a native <select>. The select stays in the form, hidden, as the submitted value and the
 * source of change events, so form code keeps reading and setting select.value.
 *
 *   const list = FirstMateSelectList.attach(select, {
 *     items: [{ value, label, badge, hint, group }],   // badge: a short code before the label; hint: muted text after it;
 *                                               // GP-422 group: items in a row with the same group get a header (optgroup)
 *     trigger: (item) => html,                  // optional: the closed button's content (default: badge and label)
 *     label: 'Country', compact: false,         // compact: sized to its content (the calling code); else full width
 *     search: false,     // GP-107: true or { placeholder, empty } puts a filter box above the options (long lists);
 *                        // an item with pinned: true stays listed whatever is typed
 *     floating: false,   // GP-107: the open list is placed against the viewport (position:fixed), so a scrolling or
 *                        // clipped container (a dialog body) does not cut it off; it opens upward when there is no room
 *     sheet: false       // GP-422: on a phone-width screen the list opens as a bottom sheet over a scrim, as tall as its
 *                        // options up to most of the visible screen (above the keyboard), and scrolls inside
 *   });
 *   list.sync()      // after setting select.value in code (a change event repaints by itself)
 *   list.setItems(items)
 */
(function (root) {
  'use strict';
  if (root.FirstMateSelectList) return;
  let sequence = 0;

  const CSS = `
    .fm-select-list{position:relative;display:flex;min-width:0}
    .fm-select-list.full{width:100%}
    .fm-select-list.compact{flex:0 0 auto}
    .fm-select-list-trigger{display:flex;align-items:center;gap:6px;width:100%;height:100%;min-height:40px;margin:0;padding:0 10px 0 12px;border:1px solid #d0d5dd;border-radius:8px;background:#fff;color:#202124;font:inherit;font-size:14px;line-height:1.2;text-align:left;cursor:pointer;white-space:nowrap;box-sizing:border-box}
    .fm-select-list.compact .fm-select-list-trigger{width:auto}
    .fm-select-list-trigger:hover{border-color:#98a2b3}
    .fm-select-list-trigger:focus-visible{outline:2px solid rgba(26,115,232,.35);outline-offset:1px;border-color:#1a73e8}
    .fm-select-list-trigger[aria-expanded="true"]{border-color:#1a73e8}
    .fm-select-list-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
    .fm-select-list-placeholder{color:#80868b}
    .fm-select-list-badge{font-weight:700;letter-spacing:.02em}
    .fm-select-list-hint{color:#5f6368}
    .fm-select-list-chevron{flex:0 0 auto;width:10px;height:10px;color:#5f6368;transition:transform .15s ease}
    .fm-select-list-trigger[aria-expanded="true"] .fm-select-list-chevron{transform:rotate(180deg)}
    .fm-select-list-menu{position:absolute;z-index:2147483000;top:calc(100% + 6px);left:0;min-width:100%;max-height:300px;overflow:auto;margin:0;padding:6px;border:1px solid #dadce0;border-radius:12px;background:#fff;box-shadow:0 12px 34px rgba(60,64,67,.28);list-style:none;box-sizing:border-box;font-size:14px;color:#202124;text-align:left}
    .fm-select-list.compact .fm-select-list-menu{min-width:250px}
    .fm-select-list-menu.has-search{display:flex;flex-direction:column;overflow:hidden;padding:0}
    .fm-select-list-search{flex:0 0 auto;margin:6px 6px 0;height:36px;padding:0 10px 0 32px;border:1px solid #d0d5dd;border-radius:8px;background:#fff url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='7' cy='7' r='4.6' fill='none' stroke='%235f6368' stroke-width='1.6'/%3E%3Cpath d='m10.4 10.4 3.2 3.2' stroke='%235f6368' stroke-width='1.6' stroke-linecap='round'/%3E%3C/svg%3E") no-repeat 10px center/14px;color:#202124;font:inherit;font-size:14px;outline:none;box-sizing:border-box;min-width:0}
    .fm-select-list-search:focus{border-color:#1a73e8;box-shadow:0 0 0 2px rgba(26,115,232,.18)}
    .fm-select-list-options{flex:1 1 auto;min-height:0;overflow:auto;margin:0;padding:6px;list-style:none}
    .fm-select-list-option[hidden],.fm-select-list-empty[hidden]{display:none}
    .fm-select-list-empty{padding:9px 10px;color:#5f6368}
    .fm-select-list-menu[hidden]{display:none}
    .fm-select-list-option{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;cursor:pointer;line-height:1.25}
    .fm-select-list-option.has-badge{grid-template-columns:30px minmax(0,1fr) auto}
    .fm-select-list-option[aria-selected="true"]{background:#e8f0fe;color:#174ea6}
    .fm-select-list-option.active{background:#f1f3f4}
    .fm-select-list-option[aria-selected="true"].active{background:#d2e3fc}
    .fm-select-list-option[aria-disabled="true"]{display:none}
    .fm-select-list-option-badge{font-size:12px;font-weight:700;color:#5f6368}
    .fm-select-list-option[aria-selected="true"] .fm-select-list-option-badge{color:inherit}
    .fm-select-list-option-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .fm-select-list-option-hint{color:#5f6368;font-variant-numeric:tabular-nums}
    .fm-select-list-group{padding:10px 10px 4px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#80868b;cursor:default;list-style:none}
    .fm-select-list-group:first-child{padding-top:4px}
    .fm-select-list-group[hidden]{display:none}
    .fm-select-list-sheet-title{display:none}
    .fm-select-list-scrim{position:fixed;z-index:2147482999;inset:auto;margin:0;padding:0;border:0;background:rgba(15,23,42,.38);touch-action:none}
    .fm-select-list-scrim[hidden]{display:none}
    .fm-select-list-menu.sheet{inset:auto;margin:0;border-radius:16px 16px 0 0;border-width:1px 0 0;box-shadow:0 -10px 30px rgba(15,23,42,.22);padding-bottom:calc(6px + var(--fm-window-safe-bottom,0px));animation:fm-select-list-up .16s ease-out}
    .fm-select-list-menu.sheet.has-search{padding:0 0 var(--fm-window-safe-bottom,0px)}
    .fm-select-list-menu.sheet .fm-select-list-sheet-title{display:block;flex:0 0 auto;padding:14px 16px 4px;font-size:15px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .fm-select-list-menu.sheet .fm-select-list-search{margin:8px 12px 2px;height:42px;font-size:16px}
    .fm-select-list-menu.sheet .fm-select-list-options{padding:6px 8px 10px;overscroll-behavior:contain}
    .fm-select-list-menu.sheet .fm-select-list-option{padding:12px;font-size:15px}
    .fm-select-list-menu.sheet .fm-select-list-group{padding:12px 12px 4px}
    @keyframes fm-select-list-up{from{transform:translateY(24px);opacity:.4}}
    @media (prefers-reduced-motion:reduce){.fm-select-list-menu.sheet{animation:none}}
    @media (max-width:520px){.fm-select-list.compact .fm-select-list-menu{min-width:min(280px,calc(100vw - 32px))}}
  `;
  const CHEVRON = '<svg class="fm-select-list-chevron" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function injectStyles(node) {
    const scope = node.getRootNode?.();
    const host = typeof ShadowRoot !== 'undefined' && scope instanceof ShadowRoot ? scope : node.ownerDocument.head;
    if (host.querySelector?.('style[data-fm-select-list]')) return;
    const style = node.ownerDocument.createElement('style');
    style.setAttribute('data-fm-select-list', '');
    style.textContent = CSS;
    host.appendChild(style);
  }

  function attach(select, { items = null, trigger: triggerContent = null, label = '', compact = false, placeholder = '', search = false, floating = false, sheet = false } = {}) {
    const doc = select.ownerDocument, view = doc.defaultView || root;
    const id = 'fm-select-list-' + (++sequence);
    injectStyles(select);
    // Measure the select's own look before it is hidden, so the button matches the host form's controls.
    let look = null;
    try {
      const box = select.getBoundingClientRect(), style = root.getComputedStyle(select);
      look = { height: box.height, radius: style.borderRadius, font: style.fontFamily, size: style.fontSize };
    } catch (_) {}

    const wrap = doc.createElement('div'); wrap.className = 'fm-select-list ' + (compact ? 'compact' : 'full');
    const button = doc.createElement('button');
    button.type = 'button'; button.className = 'fm-select-list-trigger'; button.id = id + '-trigger';
    button.setAttribute('aria-haspopup', 'listbox'); button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', id + '-menu');
    if (look) {
      if (look.height > 0) button.style.height = look.height + 'px';
      if (look.radius) button.style.borderRadius = look.radius;
      if (look.font) button.style.fontFamily = look.font;
      if (look.size && !compact) button.style.fontSize = look.size;
    }
    const menu = doc.createElement('ul');
    menu.className = 'fm-select-list-menu'; menu.id = id + '-menu'; menu.setAttribute('role', 'listbox'); menu.tabIndex = -1; menu.hidden = true;
    if (label) { menu.setAttribute('aria-label', label); }
    // With search the popup is a panel holding the filter box and the listbox; without it the listbox is the popup.
    let popup = menu, filter = null, empty = null;
    if (search) {
      const copy = typeof search === 'object' ? search : {};
      popup = doc.createElement('div'); popup.className = 'fm-select-list-menu has-search'; popup.hidden = true;
      menu.className = 'fm-select-list-options'; menu.hidden = false; menu.tabIndex = -1;
      filter = doc.createElement('input');
      filter.type = 'search'; filter.className = 'fm-select-list-search'; filter.autocomplete = 'off'; filter.spellcheck = false;
      filter.placeholder = copy.placeholder || 'Search';
      filter.setAttribute('role', 'combobox'); filter.setAttribute('aria-expanded', 'true'); filter.setAttribute('aria-autocomplete', 'list');
      filter.setAttribute('aria-controls', menu.id); filter.setAttribute('aria-label', copy.placeholder || label || 'Search');
      empty = doc.createElement('div'); empty.className = 'fm-select-list-empty'; empty.hidden = true; empty.textContent = copy.empty || 'No matches';
      popup.append(filter, menu, empty);
      if (sheet && label) {
        const title = doc.createElement('div'); title.className = 'fm-select-list-sheet-title'; title.textContent = label;
        popup.prepend(title);
      }
    }
    // An empty tooltip: the portal's hover tooltip of a row around the list (its title) is not drawn over the options.
    popup.setAttribute('data-fm-tooltip', '');
    wrap.append(button, popup);
    // GP-422: the phone sheet's scrim; a tap on it closes the list without reaching the page under it.
    let scrim = null;
    if (sheet) {
      scrim = doc.createElement('div'); scrim.className = 'fm-select-list-scrim'; scrim.hidden = true; scrim.setAttribute('data-fm-tooltip', '');
      scrim.addEventListener('mousedown', (event) => event.preventDefault());
      scrim.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); close(); });
      wrap.append(scrim);
    }
    select.after(wrap);
    select.hidden = true; select.style.display = 'none'; select.tabIndex = -1;
    // A <label for> pointing at the select now focuses the button.
    if (select.id) {
      const scope = select.getRootNode?.() || doc;
      scope.querySelectorAll?.(`label[for="${select.id}"]`).forEach((element) => { element.htmlFor = button.id; });
    }

    let list = [], active = '', side = 'below', sheetOpen = false;
    const fromSelect = () => [...select.options].map((option) => ({ value: option.value, label: option.textContent, disabled: option.disabled }));
    const item = (value) => list.find((entry) => entry.value === value);
    const optionNodes = () => [...menu.querySelectorAll('[role="option"]')];
    const fold = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    // Every typed word must start a word of the label, badge or hint ("an zo" finds Ana Zorić); pinned items always stay.
    const shown = (entry) => {
      const words = filter ? fold(filter.value).split(/\s+/).filter(Boolean) : [];
      if (!words.length || entry.pinned) return true;
      const parts = fold([entry.label, entry.badge, entry.hint, entry.group].filter(Boolean).join(' ')).split(/[^\p{L}\p{N}]+/u);
      return words.every((word) => parts.some((part) => part.startsWith(word)));
    };
    const usable = () => list.filter((entry) => !entry.disabled && shown(entry));
    // A group header shows while any option under it does.
    function syncGroups() {
      let header = null, any = false;
      const finish = () => { if (header) header.hidden = !any; };
      [...menu.children].forEach((node) => {
        if (node.classList.contains('fm-select-list-group')) { finish(); header = node; any = false; }
        else if (!node.hidden && node.getAttribute('aria-disabled') !== 'true') any = true;
      });
      finish();
    }
    function applyFilter() {
      if (!filter) { syncGroups(); return; }
      const visible = new Set(usable().map((entry) => entry.value));
      optionNodes().forEach((node) => { node.hidden = !visible.has(node.dataset.value); });
      empty.hidden = !filter.value.trim() || list.some((entry) => !entry.disabled && !entry.pinned && visible.has(entry.value));
      syncGroups();
      if (!visible.has(active)) active = [...visible][0] ?? null;
      paintActive(); place();
    }
    // floating: position:fixed against the viewport. The popup's own offset at 0,0 is the containing block's origin
    // (a transformed or backdrop-filtered ancestor moves it), so the placement is corrected by it.
    function place() {
      if (popup.hidden) return;
      if (sheetOpen) return placeSheet();
      if (!floating) return;
      const anchor = button.getBoundingClientRect(), gap = 6, pad = 8;
      Object.assign(popup.style, { position: 'fixed', top: '0px', left: '0px', right: 'auto', bottom: 'auto', maxHeight: '', minWidth: anchor.width + 'px' });
      if (!compact) popup.style.width = anchor.width + 'px';
      const origin = popup.getBoundingClientRect(), natural = popup.offsetHeight;
      const viewHeight = view.innerHeight, viewWidth = view.innerWidth;
      const below = viewHeight - anchor.bottom - gap - pad, above = anchor.top - gap - pad;
      popup.style.maxHeight = Math.max(120, Math.min(natural, side === 'above' ? above : below)) + 'px';
      const height = popup.offsetHeight;
      const top = side === 'above' ? anchor.top - gap - height : anchor.bottom + gap;
      const left = Math.max(pad, Math.min(anchor.left, viewWidth - popup.offsetWidth - pad));
      popup.style.top = Math.round(top - origin.top) + 'px'; popup.style.left = Math.round(left - origin.left) + 'px';
    }
    // GP-422: the sheet spans the screen's width at the bottom of what is visible (above an open keyboard), as tall as
    // its options up to most of that height; the options scroll inside it. The scrim covers the whole viewport.
    function placeSheet() {
      const viewHeight = view.innerHeight, viewWidth = view.innerWidth, visual = view.visualViewport;
      const visibleTop = visual ? Math.max(0, visual.offsetTop) : 0;
      const visibleBottom = visual ? Math.min(viewHeight, visual.offsetTop + visual.height) : viewHeight;
      // The scrim measures the containing block's origin: the sheet's own box is moved by its opening animation.
      Object.assign(scrim.style, { top: '0px', left: '0px', width: viewWidth + 'px', height: viewHeight + 'px' });
      Object.assign(popup.style, { position: 'fixed', top: '0px', left: '0px', right: 'auto', bottom: 'auto', maxHeight: 'none', minWidth: '0px', width: viewWidth + 'px' });
      const origin = scrim.getBoundingClientRect(), natural = popup.offsetHeight;
      popup.style.maxHeight = Math.max(160, Math.min(natural, visibleBottom - visibleTop - 24, Math.round(viewHeight * 0.8))) + 'px';
      popup.style.top = Math.round(visibleBottom - popup.offsetHeight - origin.top) + 'px';
      popup.style.left = Math.round(-origin.left) + 'px';
      Object.assign(scrim.style, { top: Math.round(-origin.top) + 'px', left: Math.round(-origin.left) + 'px' });
    }
    function follow(event) {
      if (event?.target?.nodeType && popup.contains(event.target)) return;
      if (sheetOpen) { if (!button.isConnected) close(false); else place(); return; }
      const anchor = button.getBoundingClientRect();
      if (!button.isConnected || !anchor.width || anchor.bottom < 0 || anchor.top > view.innerHeight) close(false);
      else place();
    }
    // Escape closes only the list. It is caught in window capture, ahead of a dialog's or project window's own
    // Escape (which would close them), and only while the list is open.
    function onEscape(event) {
      if (event.key !== 'Escape' || popup.hidden) return;
      event.preventDefault(); event.stopImmediatePropagation(); close();
    }
    function renderMenu() {
      menu.innerHTML = list.map((entry, index) => `${entry.group && entry.group !== list[index - 1]?.group ? `<li class="fm-select-list-group" role="presentation">${esc(entry.group)}</li>` : ''}<li class="fm-select-list-option${entry.badge ? ' has-badge' : ''}" role="option" id="${id}-${esc(entry.value)}" data-value="${esc(entry.value)}" aria-selected="false"${entry.disabled ? ' aria-disabled="true"' : ''}>${entry.badge ? `<span class="fm-select-list-option-badge">${esc(entry.badge)}</span>` : ''}<span class="fm-select-list-option-label">${esc(entry.label)}</span><span class="fm-select-list-option-hint">${esc(entry.hint || '')}</span></li>`).join('');
    }
    function sync() {
      button.disabled = select.disabled;
      const current = item(select.value);
      const content = current && !current.disabled
        ? (triggerContent ? triggerContent(current) : `${current.badge ? `<span class="fm-select-list-badge">${esc(current.badge)}</span>` : ''}<span class="fm-select-list-value">${esc(current.label)}</span>`)
        : `<span class="fm-select-list-value fm-select-list-placeholder">${esc(placeholder || item('')?.label || '')}</span>`;
      button.innerHTML = content + CHEVRON;
      button.setAttribute('aria-label', [label, current && !current.disabled ? [current.label, current.hint].filter(Boolean).join(' ') : ''].filter(Boolean).join(': '));
      optionNodes().forEach((node) => node.setAttribute('aria-selected', String(node.dataset.value === select.value)));
    }
    function setItems(next) {
      list = (next || fromSelect()).map((entry) => ({ ...entry, value: String(entry.value) }));
      renderMenu(); sync(); applyFilter();
    }
    function paintActive(scroll = true) {
      optionNodes().forEach((node) => node.classList.toggle('active', node.dataset.value === active));
      const node = active == null ? null : menu.querySelector(`[data-value="${CSS_escape(active)}"]`);
      (filter || menu).setAttribute('aria-activedescendant', node ? node.id : '');
      if (node && scroll) node.scrollIntoView?.({ block: 'nearest' });
    }
    function open() {
      if (!popup.hidden || select.disabled) return;
      sheetOpen = !!sheet && !!view.matchMedia?.('(max-width: 560px)').matches;
      popup.classList.toggle('sheet', sheetOpen);
      if (scrim) scrim.hidden = !sheetOpen;
      popup.hidden = false; button.setAttribute('aria-expanded', 'true');
      if (sheetOpen) {
        // The top layer: no transformed, clipping or stacked container around the list can cut the sheet off or cover it.
        if (popup.showPopover) { scrim.popover = 'manual'; popup.popover = 'manual'; scrim.showPopover(); popup.showPopover(); }
        view.addEventListener('scroll', follow, true); view.addEventListener('resize', follow);
        view.visualViewport?.addEventListener('resize', follow); view.visualViewport?.addEventListener('scroll', follow);
      } else if (floating) {
        const anchor = button.getBoundingClientRect(), natural = Math.min(popup.offsetHeight, 220);
        side = view.innerHeight - anchor.bottom < natural + 14 && anchor.top > view.innerHeight - anchor.bottom ? 'above' : 'below';
        view.addEventListener('scroll', follow, true); view.addEventListener('resize', follow);
      }
      view.addEventListener('keydown', onEscape, true);
      if (filter) { filter.value = ''; applyFilter(); }
      active = item(select.value) && !item(select.value).disabled ? select.value : (usable()[0]?.value || '');
      place(); paintActive();
      // On a phone the search box waits for a tap, so the keyboard does not cover the list as it opens.
      (sheetOpen ? menu : filter || menu).focus({ preventScroll: true });
    }
    function close(focusButton = true) {
      if (popup.hidden) return;
      popup.hidden = true; button.setAttribute('aria-expanded', 'false');
      if (scrim) scrim.hidden = true;
      [popup, scrim].forEach((node) => { if (node?.popover) { if (node.matches(':popover-open')) node.hidePopover(); node.removeAttribute('popover'); } });
      view.removeEventListener('scroll', follow, true); view.removeEventListener('resize', follow);
      view.visualViewport?.removeEventListener('resize', follow); view.visualViewport?.removeEventListener('scroll', follow);
      view.removeEventListener('keydown', onEscape, true);
      if (focusButton) button.focus({ preventScroll: true });
    }
    function choose(value) {
      close();
      const entry = item(value);
      if (!entry || entry.disabled || value === select.value) return;
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    button.addEventListener('click', () => (popup.hidden ? open() : close()));
    button.addEventListener('keydown', (event) => { if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); open(); } });
    popup.addEventListener('mousedown', (event) => { if (event.target !== filter) event.preventDefault(); });
    menu.addEventListener('click', (event) => { const node = event.target.closest?.('[role="option"]'); if (node) choose(node.dataset.value); });
    menu.addEventListener('mousemove', (event) => { const node = event.target.closest?.('[role="option"]'); if (node && node.dataset.value !== active) { active = node.dataset.value; paintActive(false); } });
    let typed = '', typedAt = 0;
    filter?.addEventListener('input', applyFilter);
    filter?.addEventListener('keydown', (event) => {
      const values = usable().map((entry) => entry.value), at = values.indexOf(active);
      if (event.key === 'ArrowDown') { active = values[Math.min(values.length - 1, at + 1)] ?? null; paintActive(); }
      else if (event.key === 'ArrowUp') { active = values[Math.max(0, at - 1)] ?? null; paintActive(); }
      else if (event.key === 'Enter') { if (active != null) choose(active); }
      else if (event.key === 'Tab') { close(false); return; }
      else return;
      event.preventDefault();
    });
    menu.addEventListener('keydown', (event) => {
      const values = usable().map((entry) => entry.value), at = Math.max(0, values.indexOf(active));
      if (event.key === 'ArrowDown') { active = values[Math.min(values.length - 1, at + 1)]; paintActive(); }
      else if (event.key === 'ArrowUp') { active = values[Math.max(0, at - 1)]; paintActive(); }
      else if (event.key === 'Home') { active = values[0]; paintActive(); }
      else if (event.key === 'End') { active = values[values.length - 1]; paintActive(); }
      else if (event.key === 'Enter' || event.key === ' ') choose(active);
      else if (event.key === 'Tab') close(false);
      else if (event.key.length === 1 && /\S/.test(event.key)) {
        typed = (Date.now() - typedAt < 700 ? typed : '') + event.key.toLowerCase(); typedAt = Date.now();
        const match = usable().find((entry) => String(entry.label).toLowerCase().startsWith(typed)) || usable().find((entry) => String(entry.badge || '').toLowerCase().startsWith(typed));
        if (match) { active = match.value; paintActive(); }
      } else return;
      event.preventDefault();
    });
    popup.addEventListener('focusout', (event) => { if (!wrap.contains(event.relatedTarget)) close(false); });
    doc.addEventListener('mousedown', (event) => { if (!event.composedPath().includes(wrap)) close(false); });
    select.addEventListener('change', sync);
    setItems(items);
    return { wrap, button, menu, popup, filter, scrim, sync, setItems, open, close, select };
  }
  const CSS_escape = (value) => (root.CSS?.escape ? root.CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&'));

  root.FirstMateSelectList = { attach };
})(globalThis);
