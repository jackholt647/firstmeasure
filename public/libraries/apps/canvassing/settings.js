/* libraries/apps/canvassing/settings.js
 * Canvassing settings (`you.can_configure`, manage_company_settings): the outcomes list and the appointment types a
 * rep may book at a door. Saved with PUT /config, which writes the branch module; until an organization changes the
 * list it reads the config library's default live. Canvassing itself is switched by the organization's app flag.
 *
 * Each outcome is one line (GP-656): a drag grip on its left edge (pointer drag on touch and mouse, Up/Down arrows
 * on the focused grip), the label, its colour (the whole box is the colour), its icon (a menu of icons) and a ⋯ menu
 * with Delete. Under it its tags: the behaviour tags are the outcome's flags (`contact`, `lead_eligible`,
 * `appointment`, `do_not_knock`, marked with a bolt), the rest are the organization's own words (`tags`); then
 * Revisit after.
 */
(function(){
  const NS = window.FirstMateCanvassing = window.FirstMateCanvassing || {};
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const T = (key, text) => globalThis.PlatformLanguage?.text('canvassing', key, text) ?? text;
  const ICONS = ['fa-door-closed', 'fa-door-open', 'fa-house', 'fa-thumbs-down', 'fa-thumbs-up', 'fa-clock', 'fa-hourglass-half', 'fa-calendar-check',
    'fa-ban', 'fa-hand', 'fa-comment', 'fa-comments', 'fa-phone', 'fa-envelope', 'fa-handshake', 'fa-user-check', 'fa-user-slash', 'fa-user-plus',
    'fa-circle-check', 'fa-circle-xmark', 'fa-circle-question', 'fa-circle-info', 'fa-triangle-exclamation', 'fa-star', 'fa-flag', 'fa-tag',
    'fa-bell', 'fa-key', 'fa-lock', 'fa-hammer', 'fa-wrench', 'fa-dollar-sign', 'fa-umbrella', 'fa-cloud-rain', 'fa-dog', 'fa-language'];
  /** The behaviour tags: the outcome's flags, shown as tags that change what a knock does. */
  const BEHAVIOUR = [
    { key: 'contact', label: () => T('m_4cd5e2d9c65130', 'Conversation'), hint: () => T('m_2b9d702ba62c03', 'Counts toward the contact rate.') },
    { key: 'lead_eligible', label: () => T('m_a114f476640683', 'Can become a lead'), hint: () => T('m_fb8557627f41a9', 'The door can be turned into a lead.') },
    { key: 'appointment', label: () => T('m_394e955aa43b81', 'Requires appointment'), hint: () => T('m_80d7db430af12d', 'Opens the booking form; the knock counts once an appointment is booked.') },
    { key: 'do_not_knock', label: () => T('m_ae307351b4522b', 'Do not knock again'), hint: () => T('m_abdbe9632607ac', 'Marks the door do not knock.') }
  ];
  const safeColor = (value) => /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '#64748b';
  const safeIcon = (value) => /^fa-[a-z0-9-]{1,40}$/.test(String(value || '')) ? String(value) : 'fa-circle-question';
  const cleanTag = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
  const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function slug(label, taken){
    const base = String(label || 'outcome').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^[^a-z]+/, '').slice(0, 40) || 'outcome';
    let id = base, n = 2;
    while (taken.has(id)) id = `${base.slice(0, 36)}_${n++}`;
    return id;
  }

  /** ctx: { outcomes, orgId, appointmentTypeIds, onSave({ outcomes, appointment_type_ids? }), onCancel() } → { destroy } */
  function render(body, ctx){
    let seq = 0;
    const rows = (ctx.outcomes || []).slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map((outcome) => ({ ...outcome, tags: Array.isArray(outcome.tags) ? outcome.tags.slice() : [], _k: String(++seq) }));
    const rowOf = (key) => rows.find((row) => row._k === key) || null;
    let types = null;   // the appointment types once read: [{ id, label }]
    // The types a rep may book at a door, as the server resolved them: the ones picked, or (never saved) the sales types
    // (GP-661). Picked is allowed; every type picked is every type.
    const chosenTypes = new Set(Array.isArray(ctx.appointmentTypeIds) ? ctx.appointmentTypeIds : []);
    const typesTip = () => T('m_e29dcce7616577', 'The appointment types a rep can book from a door. New companies start with their sales appointments.');
    let menu = null;    // { kind, key, el }
    let drag = null;

    function tagsHtml(row){
      const behaviour = BEHAVIOUR.filter((tag) => row[tag.key]).map((tag) => `
        <span class="cv-oe-tag is-behaviour" title="${esc(tag.hint())}"><i class="fas fa-bolt" aria-hidden="true"></i><span>${esc(tag.label())}</span><button type="button" data-cv-tag-off="${tag.key}" aria-label="${esc(`${T('m_cc0fe15c22053c', 'Remove tag')} ${tag.label()}`)}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`).join('');
      const own = row.tags.map((tag, index) => `
        <span class="cv-oe-tag"><span>${esc(tag)}</span><button type="button" data-cv-tag-drop="${index}" aria-label="${esc(`${T('m_cc0fe15c22053c', 'Remove tag')} ${tag}`)}"><i class="fas fa-xmark" aria-hidden="true"></i></button></span>`).join('');
      return `${behaviour}${own}<button type="button" class="cv-oe-tag-add" data-cv-menu-open="tags" aria-haspopup="menu" aria-expanded="false"><i class="fas fa-plus" aria-hidden="true"></i>${esc(T('m_2a3f740f777841', 'Tag'))}</button>`;
    }

    function rowHtml(row){
      const color = safeColor(row.color);
      return `
        <li class="cv-oe" data-cv-row="${row._k}" style="--outcome:${esc(color)}">
          <button type="button" class="cv-oe-grip" data-cv-grip aria-label="${esc(T('m_c5f13da790d919', 'Drag to reorder'))}"><i class="fas fa-grip-vertical" aria-hidden="true"></i></button>
          <div class="cv-oe-body">
            <div class="cv-oe-line">
              <input class="cv-oe-label" data-cv-k="label" value="${esc(row.label || '')}" maxlength="40" placeholder="${esc(T('m_07eee163f89cc1', 'Outcome name'))}" aria-label="${esc(T('m_9fd79f4276d659', 'Label'))}">
              <label class="cv-oe-color" title="${esc(T('m_f6432b36ef62df', 'Colour'))}"><input type="color" data-cv-k="color" value="${esc(color)}" aria-label="${esc(T('m_f6432b36ef62df', 'Colour'))}"></label>
              <button type="button" class="cv-oe-icon" data-cv-menu-open="icon" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(T('m_3e4ee0ace818e7', 'Icon'))}"><i class="fas ${esc(safeIcon(row.icon))}" aria-hidden="true"></i></button>
              <button type="button" class="cv-icon-btn cv-oe-more" data-cv-menu-open="more" aria-haspopup="menu" aria-expanded="false" aria-label="${esc(T('m_ead6d3b487e677', 'More'))}"><i class="fas fa-ellipsis-vertical" aria-hidden="true"></i></button>
            </div>
            <div class="cv-oe-tags">
              ${tagsHtml(row)}
              <label class="cv-oe-revisit"><span>${esc(T('m_81d649d0f78b72', 'Revisit after'))}</span><input type="number" inputmode="numeric" min="1" max="730" data-cv-k="revisit_days" value="${row.revisit_days == null ? '' : esc(row.revisit_days)}" placeholder="–" aria-label="${esc(T('m_ea3b74cc585527', 'Revisit after (days)'))}"><span>${esc(T('m_d1521758bf5fc0', 'days'))}</span></label>
            </div>
          </div>
        </li>`;
    }

    function typesHtml(){
      if (!types) return `<p class="cv-meta">${esc(T('m_52f1e0c10e6706', 'Loading appointment types…'))}</p>`;
      if (!types.length) return `<p class="cv-meta">${esc(T('m_c838ad8399d9c4', 'No appointment types yet.'))}</p>`;
      return `<div class="cv-oe-types">${types.map((type) => `<button type="button" class="cv-oe-tag cv-oe-type" data-cv-type="${esc(type.id)}" aria-pressed="${chosenTypes.has(type.id)}"><i class="fas fa-check" aria-hidden="true"></i><span>${esc(type.label)}</span></button>`).join('')}</div>`;
    }

    function draw(){
      body.innerHTML = `
        <form class="cv-panel-pad cv-form cv-oe-form" data-cv-settings-form>
          <h3 class="cv-h">${esc(T('m_ee90b9040c832b', 'Outcomes'))}</h3>
          <ol class="cv-oe-list" data-cv-oe-list>${rows.map(rowHtml).join('')}</ol>
          <button type="button" class="cv-btn cv-oe-add" data-cv-add><i class="fas fa-plus" aria-hidden="true"></i>${esc(T('m_5f980c8e0a1ee8', 'Add outcome'))}</button>
          <section class="cv-oe-appts" data-cv-appts>
            <h3 class="cv-h cv-oe-appts-h">${esc(T('m_a49ad366b259b0', 'Appointments at the door'))}<button type="button" class="cv-icon-btn cv-oe-tip" data-cv-types-tip data-fm-tooltip="${esc(typesTip())}" aria-label="${esc(typesTip())}"><i class="fas fa-circle-info" aria-hidden="true"></i></button></h3>
            <div data-cv-types>${typesHtml()}</div>
          </section>
          <div class="cv-row-actions cv-oe-actions">
            <button type="submit" class="cv-btn cv-btn-primary">${esc(T('m_b8922fd82d4c02', 'Save settings'))}</button>
            <button type="button" class="cv-btn" data-cv-settings-cancel>${esc(T('m_cbef679b21abb4', 'Cancel'))}</button>
          </div>
          <div class="cv-oe-menu" data-cv-menu role="menu" hidden></div>
        </form>`;
    }
    const list = () => body.querySelector('[data-cv-oe-list]');
    const liOf = (key) => body.querySelector(`[data-cv-row="${CSS.escape(key)}"]`);
    function redrawRow(row){
      const li = liOf(row._k);
      if (li) li.outerHTML = rowHtml(row);
    }
    function redrawTags(row){
      const li = liOf(row._k);
      const tags = li?.querySelector('.cv-oe-tags');
      if (!tags) return;
      // Everything before the revisit field is the tag row.
      const revisit = tags.querySelector('.cv-oe-revisit');
      while (tags.firstChild && tags.firstChild !== revisit) tags.firstChild.remove();
      revisit.insertAdjacentHTML('beforebegin', tagsHtml(row));
    }

    /* ---------- Menus: icon, ⋯ and add tag, one at a time, anchored under their button ---------- */
    function closeMenu(){
      if (!menu) return;
      menu.anchor?.setAttribute('aria-expanded', 'false');
      menu.el.hidden = true;
      menu.el.innerHTML = '';
      menu = null;
    }
    function menuHtml(kind, row){
      if (kind === 'icon') {
        const icons = [...new Set([safeIcon(row.icon), ...ICONS])];
        return `<div class="cv-oe-icons">${icons.map((icon) => `<button type="button" role="menuitemradio" aria-checked="${icon === safeIcon(row.icon)}" data-cv-pick-icon="${esc(icon)}" aria-label="${esc(icon.replace(/^fa-/, '').replace(/-/g, ' '))}"><i class="fas ${esc(icon)}" aria-hidden="true"></i></button>`).join('')}</div>`;
      }
      if (kind === 'more') return `<button type="button" role="menuitem" class="cv-oe-menu-item is-danger" data-cv-remove><i class="fas fa-trash" aria-hidden="true"></i>${esc(T('m_4fc60207629a44', 'Delete'))}</button>`;
      const off = BEHAVIOUR.filter((tag) => !row[tag.key]);
      const have = new Set(row.tags.map((tag) => tag.toLowerCase()));
      const others = [...new Set(rows.flatMap((other) => other.tags))].filter((tag) => !have.has(tag.toLowerCase()));
      return `
        ${off.length ? `<div class="cv-oe-menu-h">${esc(T('m_6bb341dcb573b8', 'Behaviour'))}</div>${off.map((tag) => `<button type="button" role="menuitem" class="cv-oe-menu-item" data-cv-tag-on="${tag.key}"><i class="fas fa-bolt" aria-hidden="true"></i><span><b>${esc(tag.label())}</b><small>${esc(tag.hint())}</small></span></button>`).join('')}` : ''}
        ${others.length ? `<div class="cv-oe-menu-h">${esc(T('m_ed30453c714219', 'Your tags'))}</div><div class="cv-oe-menu-tags">${others.map((tag) => `<button type="button" role="menuitem" class="cv-oe-tag" data-cv-tag-add="${esc(tag)}"><span>${esc(tag)}</span></button>`).join('')}</div>` : ''}
        <div class="cv-oe-menu-new">${row.tags.length >= 12 ? `<p class="cv-meta">${esc(T('m_d4d0446a8f866a', 'An outcome has at most 12 tags.'))}</p>` : `<input data-cv-tag-new maxlength="30" placeholder="${esc(T('m_53a88147a7ddf9', 'New tag'))}" aria-label="${esc(T('m_53a88147a7ddf9', 'New tag'))}"><button type="button" class="cv-btn cv-btn-sm" data-cv-tag-create>${esc(T('m_c807a71e1c06f5', 'Add'))}</button>`}</div>`;
    }
    function openMenu(kind, anchor){
      const li = anchor.closest('[data-cv-row]');
      const row = li && rowOf(li.dataset.cvRow);
      if (!row) return;
      const same = menu && menu.kind === kind && menu.key === row._k;
      closeMenu();
      if (same) return;
      const form = body.querySelector('[data-cv-settings-form]');
      const el = body.querySelector('[data-cv-menu]');
      el.className = `cv-oe-menu is-${kind}`;
      el.innerHTML = menuHtml(kind, row);
      el.hidden = false;
      menu = { kind, key: row._k, el, anchor };
      anchor.setAttribute('aria-expanded', 'true');
      // Read once, then place: under the button, kept inside the form; above it when there is no room below.
      const box = form.getBoundingClientRect(), at = anchor.getBoundingClientRect(), own = el.getBoundingClientRect(), view = body.getBoundingClientRect();
      const left = Math.max(8, Math.min(box.width - own.width - 8, (kind === 'tags' ? at.left : at.right - own.width) - box.left));
      const roomBelow = view.bottom - at.bottom, roomAbove = at.top - view.top;
      const below = roomBelow >= own.height + 6 || roomBelow >= roomAbove;
      const top = below ? at.bottom - box.top + 6 : at.top - box.top - own.height - 6;
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      if (below && at.bottom + 6 + own.height > view.bottom) body.scrollBy?.({ top: at.bottom + 12 + own.height - view.bottom, behavior: reducedMotion() ? 'auto' : 'smooth' });
      (el.querySelector('[aria-checked="true"]') || el.querySelector('button'))?.focus({ preventScroll: true });
    }
    function menuRow(){ return menu ? rowOf(menu.key) : null; }
    function addTag(row, value){
      const tag = cleanTag(value);
      if (!tag || row.tags.length >= 12) return false;
      const special = BEHAVIOUR.find((entry) => entry.label().toLowerCase() === tag.toLowerCase());
      if (special) row[special.key] = true;
      else if (!row.tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) row.tags.push(tag);
      return true;
    }

    /* ---------- Reordering: drag the grip (touch or mouse), or Up/Down on the focused grip ---------- */
    function moveRow(key, delta){
      const from = rows.findIndex((row) => row._k === key), to = from + delta;
      if (from < 0 || to < 0 || to >= rows.length) return;
      const [row] = rows.splice(from, 1);
      rows.splice(to, 0, row);
      const li = liOf(key), ol = list();
      ol.insertBefore(li, delta > 0 ? li.nextElementSibling?.nextElementSibling || null : li.previousElementSibling);
      li.querySelector('[data-cv-grip]')?.focus({ preventScroll: true });
    }
    function startDrag(event, grip){
      if (drag || (event.button || 0) !== 0) return;
      const li = grip.closest('[data-cv-row]'), ol = list();
      const items = [...ol.children];
      if (items.length < 2) return;
      event.preventDefault();
      closeMenu();
      try { grip.setPointerCapture(event.pointerId); } catch (_) {}
      const from = items.indexOf(li);
      const rects = items.map((el) => el.getBoundingClientRect());   // read once
      const gap = rects[1].top - rects[0].bottom;
      const view = body.getBoundingClientRect();
      drag = { pointer: event.pointerId, grip, li, ol, items, from, to: from, rects, size: rects[from].height + gap, view, startY: event.clientY, y: event.clientY, scroll0: body.scrollTop, frame: 0, shown: '' };
      li.classList.add('is-dragging');
      ol.classList.add('is-sorting');
      const frame = () => {
        if (!drag) return;
        // Near the top or bottom of the panel the list scrolls along.
        const edge = 56, d = drag;
        const speed = d.y < d.view.top + edge ? -Math.ceil((d.view.top + edge - d.y) / 4) : d.y > d.view.bottom - edge ? Math.ceil((d.y - d.view.bottom + edge) / 4) : 0;
        if (speed) body.scrollTop += speed;
        place();
        d.frame = requestAnimationFrame(frame);
      };
      drag.frame = requestAnimationFrame(frame);
      grip.addEventListener('pointermove', onDragMove);
      grip.addEventListener('pointerup', endDrag);
      grip.addEventListener('pointercancel', endDrag);
    }
    function place(){
      const d = drag;
      const dy = d.y - d.startY + (body.scrollTop - d.scroll0);
      const value = `0 ${Math.round(dy)}px`;
      if (d.shown !== value) { d.li.style.translate = value; d.shown = value; }
      const center = d.rects[d.from].top + d.rects[d.from].height / 2 + dy;
      let to = d.from;
      d.rects.forEach((rect, i) => {
        const mid = rect.top + rect.height / 2;
        if (i < d.from && center < mid && i < to) to = i;
        if (i > d.from && center > mid && i > to) to = i;
      });
      if (to === d.to) return;
      d.to = to;
      d.items.forEach((el, i) => {
        if (i === d.from) return;
        const shift = d.from < to && i > d.from && i <= to ? -d.size : to < d.from && i >= to && i < d.from ? d.size : 0;
        const next = shift ? `0 ${shift}px` : '';
        if (el.style.translate !== next) el.style.translate = next;
      });
    }
    function onDragMove(event){ if (drag && event.pointerId === drag.pointer) drag.y = event.clientY; }
    function endDrag(event){
      const d = drag;
      if (!d || event.pointerId !== d.pointer) return;
      cancelAnimationFrame(d.frame);
      // Where the pointer let go decides the place, even when no frame ran since its last move (a quick flick).
      if (event.type === 'pointerup') { d.y = event.clientY; place(); }
      drag = null;
      d.grip.removeEventListener('pointermove', onDragMove);
      d.grip.removeEventListener('pointerup', endDrag);
      d.grip.removeEventListener('pointercancel', endDrag);
      const to = event.type === 'pointerup' ? d.to : d.from;
      const final = to > d.from ? d.rects[to].bottom - d.rects[d.from].bottom : to < d.from ? d.rects[to].top - d.rects[d.from].top : 0;
      const settle = () => {
        if (to !== d.from) {
          const [row] = rows.splice(d.from, 1);
          rows.splice(to, 0, row);
          d.ol.insertBefore(d.li, to > d.from ? d.items[to].nextElementSibling : d.items[to]);
        }
        d.ol.classList.add('is-settling');
        for (const el of d.items) el.style.translate = '';
        d.li.classList.remove('is-dragging', 'is-dropping');
        d.ol.classList.remove('is-sorting');
        void d.ol.offsetHeight;
        d.ol.classList.remove('is-settling');
      };
      if (reducedMotion()) { settle(); return; }
      d.li.classList.add('is-dropping');
      d.li.style.translate = `0 ${Math.round(final)}px`;
      setTimeout(settle, 190);
    }

    /* ---------- Events ---------- */
    const onClick = (event) => {
      const target = event.target;
      if (target.closest('[data-cv-add]')) {
        closeMenu();
        const row = { id: '', label: '', color: '#2563eb', icon: 'fa-circle-question', contact: true, lead_eligible: false, appointment: false, do_not_knock: false, tags: [], _new: true, _k: String(++seq) };
        rows.push(row);
        list().insertAdjacentHTML('beforeend', rowHtml(row));
        const input = liOf(row._k)?.querySelector('[data-cv-k="label"]');
        input?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
        input?.focus({ preventScroll: true });
        return;
      }
      const opener = target.closest('[data-cv-menu-open]');
      if (opener) { openMenu(opener.dataset.cvMenuOpen, opener); return; }
      // Touch has no hover: a tap on the info mark shows its tip (the shared tooltip).
      const tip = target.closest('[data-cv-types-tip]');
      if (tip) { window.PlatformUI?.showTooltip?.(tip, { force: true }); return; }
      const type = target.closest('[data-cv-type]');
      if (type) {
        const id = type.dataset.cvType;
        body.querySelector('[data-cv-types-note]')?.remove();
        if (chosenTypes.has(id)) chosenTypes.delete(id); else chosenTypes.add(id);
        type.setAttribute('aria-pressed', String(chosenTypes.has(id)));
        return;
      }
      const li = target.closest('[data-cv-row]');
      const row = li ? rowOf(li.dataset.cvRow) : null;
      const off = target.closest('[data-cv-tag-off]');
      if (off && row) { row[off.dataset.cvTagOff] = false; redrawTags(row); return; }
      const drop = target.closest('[data-cv-tag-drop]');
      if (drop && row) { row.tags.splice(Number(drop.dataset.cvTagDrop), 1); redrawTags(row); return; }
      if (target.closest('[data-cv-menu]')) {
        const owner = menuRow();
        if (!owner) return;
        const icon = target.closest('[data-cv-pick-icon]');
        if (icon) { owner.icon = safeIcon(icon.dataset.cvPickIcon); const anchor = liOf(owner._k)?.querySelector('[data-cv-menu-open="icon"] i'); if (anchor) anchor.className = `fas ${owner.icon}`; closeMenu(); liOf(owner._k)?.querySelector('[data-cv-menu-open="icon"]')?.focus({ preventScroll: true }); return; }
        if (target.closest('[data-cv-remove]')) {
          closeMenu();
          rows.splice(rows.indexOf(owner), 1);
          liOf(owner._k)?.remove();
          return;
        }
        const on = target.closest('[data-cv-tag-on]');
        if (on) { owner[on.dataset.cvTagOn] = true; closeMenu(); redrawTags(owner); return; }
        const pick = target.closest('[data-cv-tag-add]');
        if (pick) { addTag(owner, pick.dataset.cvTagAdd); closeMenu(); redrawTags(owner); return; }
        if (target.closest('[data-cv-tag-create]')) { createTag(owner); return; }
        return;
      }
      if (target.closest('[data-cv-settings-cancel]')) { closeMenu(); ctx.onCancel?.(); }
    };
    function createTag(owner){
      const input = menu?.el.querySelector('[data-cv-tag-new]');
      if (!input) return;
      if (!addTag(owner, input.value)) { input.focus(); return; }
      closeMenu();
      redrawTags(owner);
    }
    const onKeydown = (event) => {
      if (event.target.matches?.('[data-cv-tag-new]') && event.key === 'Enter') { event.preventDefault(); const owner = menuRow(); if (owner) createTag(owner); return; }
      if (event.key === 'Escape' && menu) { event.preventDefault(); event.stopPropagation(); const anchor = menu.anchor; closeMenu(); anchor?.focus({ preventScroll: true }); return; }
      const grip = event.target.closest?.('[data-cv-grip]');
      if (grip && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) { event.preventDefault(); moveRow(grip.closest('[data-cv-row]').dataset.cvRow, event.key === 'ArrowUp' ? -1 : 1); }
    };
    const onPointerdown = (event) => {
      const grip = event.target.closest('[data-cv-grip]');
      if (grip) { startDrag(event, grip); return; }
      if (menu && !event.target.closest('[data-cv-menu],[data-cv-menu-open]')) closeMenu();
    };
    const onInput = (event) => {
      const input = event.target, li = input.closest?.('[data-cv-row]'), row = li && rowOf(li.dataset.cvRow);
      if (!row || !input.dataset.cvK) return;
      const key = input.dataset.cvK;
      if (key === 'color') { row.color = safeColor(input.value); li.style.setProperty('--outcome', row.color); }
      else if (key === 'label') row.label = input.value;
      else if (key === 'revisit_days') {
        const days = Math.round(Number(input.value));
        if (input.value === '' || !Number.isFinite(days) || days < 1) delete row.revisit_days; else row.revisit_days = Math.min(730, days);
      }
    };
    const onSubmit = (event) => {
      event.preventDefault();
      closeMenu();
      // At least one type stays bookable at a door (the server refuses none).
      if (types && !types.some((type) => chosenTypes.has(type.id))) {
        const host = body.querySelector('[data-cv-types]');
        if (host && !host.querySelector('[data-cv-types-note]')) host.insertAdjacentHTML('beforeend', `<p class="cv-meta cv-oe-types-note" data-cv-types-note role="alert">${esc(T('m_d33da0f65b1567', 'Pick at least one appointment type.'))}</p>`);
        host?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
        return;
      }
      const taken = new Set(rows.filter((row) => !row._new).map((row) => row.id));
      const outcomes = rows.filter((row) => String(row.label || '').trim()).map((row, index) => {
        const { _new, _k, ...clean } = row;
        clean.label = String(row.label).trim().slice(0, 40);
        if (_new) { clean.id = slug(clean.label, taken); taken.add(clean.id); }
        if (clean.tags.length) clean.tags = clean.tags.slice(0, 12); else delete clean.tags;
        if (clean.revisit_days == null) delete clean.revisit_days;
        return { ...clean, order: (index + 1) * 10 };
      });
      ctx.onSave?.({ outcomes, ...(types ? { appointment_type_ids: types.map((type) => type.id).filter((id) => chosenTypes.has(id)) } : {}) });
    };

    draw();
    body.addEventListener('click', onClick);
    body.addEventListener('submit', onSubmit);
    body.addEventListener('input', onInput);
    body.addEventListener('keydown', onKeydown);
    body.addEventListener('pointerdown', onPointerdown);
    let gone = false;
    // The appointment types the organization has (the booking dialog's catalog).
    Promise.resolve(ctx.orgId && window.PlatformAPI?.appointments?.catalog ? window.PlatformAPI.appointments.catalog(ctx.orgId) : null)
      .then((answer) => (answer?.catalog?.presets || []).filter((preset) => preset?.id && preset.status !== 'archived').map((preset) => ({ id: String(preset.id), label: String(preset.label || preset.id) })))
      .catch(() => null)
      .then((found) => {
        if (gone) return;
        const host = body.querySelector('[data-cv-types]');
        if (!found) { body.querySelector('[data-cv-appts]')?.remove(); return; }
        types = found;
        if (host) host.innerHTML = typesHtml();
      });
    return {
      destroy(){
        gone = true;
        if (drag) cancelAnimationFrame(drag.frame);
        drag = null;
        body.removeEventListener('click', onClick); body.removeEventListener('submit', onSubmit); body.removeEventListener('input', onInput);
        body.removeEventListener('keydown', onKeydown); body.removeEventListener('pointerdown', onPointerdown);
        body.innerHTML = '';
      }
    };
  }

  NS.Settings = { render };
})();
