/* public/libraries/apps/comms/settings.js
 *
 * Communications' settings (docs/architecture/communications-app.md, "Settings"). There is one set of them, drawn by
 * `mount(host, { orgId, section, page, onView })`: the window behind the gear in Communications (`open`) and Settings ›
 * Communications are thin hosts. What is here is the frame, saving and the controls; the pages are registered with
 * `define` by settings-phone.js and settings-messages.js.
 *
 * Everything saves itself. A record is a `doc`: what was typed is shown at once and stays on screen, one save goes out
 * at a time, and when somebody else saved first theirs is read and only what was changed here is put on top.
 * It lays itself out by its own width (data-size), so it is the same beside the assistant and on a phone.
 */
(function(root){
  'use strict';
  if (root.FirstMateCommsSettings?.define) return;
  const doc = root.document, Portal = root.Portal = root.Portal || {};
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('comms', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  const fa = (name, style = 'fa-solid') => `<i class="${style} ${name}" aria-hidden="true"></i>`;
  const still = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };
  const locale = () => root.PlatformLanguage?.locale?.() || doc.documentElement.lang || undefined;
  const phoneText = (value) => Portal.PhoneTray?.formatPhone?.(value) || clean(value).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
  /** A phone number as it is stored, or '' when it is not one yet. */
  const phoneValue = (value) => { const compact = clean(value).replace(/[\s().-]/g, ''); return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : /^\d{10}$/.test(compact) ? `+1${compact}` : /^1\d{10}$/.test(compact) ? `+${compact}` : ''; };
  const initials = (name) => { const words = clean(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean); return ((words[0]?.[0] || '') + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase(); };
  const dig = (value, path) => String(path).split('.').reduce((at, key) => at?.[key], value);
  const put = (value, path, next) => { const keys = String(path).split('.'), last = keys.pop(); let at = value; for (const key of keys) { if (!at[key] || typeof at[key] !== 'object') at[key] = {}; at = at[key]; } at[last] = next; };

  // ---- Pages ----------------------------------------------------------------------------------------------------------
  /** { id, title, icon, mine?, alone?, allowed(ctx), load(ctx), draw(ctx, page) -> html | { html, title, ready(view) } }
   *  Search in Settings finds it by its title, or `search` where that says more, and the words in `find`
   *  (v1/scripts/settings-search-index.mjs).
   *  An `alone` page is in no list: it is drawn by itself with mount({ only:id }), as a project's own settings are. */
  const sections = [];
  const define = (section) => { const at = sections.findIndex((one) => one.id === section.id); if (at >= 0) sections[at] = section; else sections.push(section); };
  // What older links and buttons called these pages.
  const OLD = { setup:'me', personal:'me', general:'inbox', email:'inbox', call_workflows:'lists', numbers:'numbers', groups:'numbers', ports:'numbers', messaging:'texts', registration:'texts', service:'calls', sms:'texts', live_chat:'chat', widget:'chat', hours:'chat', routing:'chat', team:'chat', ai:'chat' };

  // ---- A record that saves itself ---------------------------------------------------------------------------------------
  function record({ id, value, view, before, valid, write, read, told }){
    const me = { id, value, error:'', busy:false, get, set, flush, changed:null, take };
    let edits = [], timer = 0, running = null;
    function get(path){ const shown = view ? view(me.value) : me.value; return path ? dig(shown, path) : shown; }
    function set(path, next, { soon = false } = {}){
      const draft = clone(me.value);
      before?.(draft, path);
      put(draft, path, clone(next));
      me.value = draft;
      edits.push([path, clone(next)]);
      me.error = '';
      clearTimeout(timer);
      if (soon) timer = setTimeout(() => void flush(), 650); else void flush();
      me.changed?.(path);
    }
    /** What the server has now, with what is still to be saved on top. */
    function take(next){
      const fresh = clone(next);
      for (const [path, change] of edits) { before?.(fresh, path); put(fresh, path, clone(change)); }
      me.value = fresh;
    }
    function flush(){
      clearTimeout(timer);
      if (running) return running;
      if (!edits.length) return Promise.resolve(true);
      const wait = valid?.(get()) || '';
      if (wait) { told(me, 'wait', wait); return Promise.resolve(false); }
      running = (async () => {
        me.busy = true; told(me, 'saving');
        const sent = edits.length;
        try {
          let saved;
          try { saved = await write(clone(me.value)); }
          catch (error) {
            // Someone else saved first: theirs, with these changes on top, once.
            if (!read || !/revision|conflict|stale/i.test(`${error?.code} ${error?.message}`)) throw error;
            take(await read());
            saved = await write(clone(me.value));
          }
          edits = edits.slice(sent);
          if (saved && typeof saved === 'object') take(edits.length ? saved : { ...me.value, ...clone(saved) });
          me.error = ''; told(me, 'saved');
        } catch (error) { me.error = clean(error?.message) || t('set_not_saved', 'Not saved'); told(me, 'failed', me.error); }
        me.busy = false; running = null;
        if (!me.error && edits.length) return flush();
        return !me.error;
      })();
      return running;
    }
    return me;
  }

  // ---- What a page is made of --------------------------------------------------------------------------------------------
  /*
   * A control names what it changes with data-path; the record is the nearest [data-doc]. data-when="path" (or
   * "path=value", "!path") folds a part away with a motion while that is not so.
   */
  const row = ({ icon = '', label = '', note = '', control = '', attrs = '', tag = 'div', chevron = false }) => `<${tag} class="cks-row" ${tag === 'button' ? 'type="button"' : ''} ${attrs}>${icon ? `<span class="cks-row-icon">${icon.startsWith('<') ? icon : fa(icon)}</span>` : ''}<span class="cks-row-text"><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span>${control}${chevron ? `<span class="cks-go">${fa('fa-chevron-right')}</span>` : ''}</${tag}>`;
  const group = (title, inner, { tools = '', attrs = '', tip = '' } = {}) => `<section class="cks-group" ${attrs}>${title || tools ? `<header><h3${tip ? ` title="${esc(tip)}"` : ''}>${esc(title)}</h3>${tools}</header>` : ''}<div class="cks-card">${inner}</div></section>`;
  const sw = (path, label, attrs = '') => `<label class="cks-switch"><input type="checkbox" role="switch" data-path="${esc(path)}" data-as="bool" aria-label="${esc(label)}" ${attrs}><span></span></label>`;
  const toggle = (path, label, { note = '', icon = '', attrs = '' } = {}) => `<label class="cks-row">${icon ? `<span class="cks-row-icon">${fa(icon)}</span>` : ''}<span class="cks-row-text"><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span><span class="cks-switch"><input type="checkbox" role="switch" data-path="${esc(path)}" data-as="bool" ${attrs}><span></span></span></label>`;
  const seg = (path, options, label = '') => `<span class="cks-seg" role="radiogroup" aria-label="${esc(label)}" data-seg="${esc(path)}">${options.map(([value, name]) => `<button type="button" role="radio" data-value="${esc(value)}">${esc(name)}</button>`).join('')}</span>`;
  const input = (path, { type = 'text', as = '', label = '', placeholder = '', after = '', before = '', width = '', attrs = '' } = {}) => `<span class="cks-input"${width ? ` style="width:${width}"` : ''}>${before ? `<i>${esc(before)}</i>` : ''}<input type="${type}" data-path="${esc(path)}" data-as="${as || (type === 'number' ? 'number' : 'text')}" aria-label="${esc(label)}" placeholder="${esc(placeholder)}" autocomplete="off" ${attrs}>${after ? `<i>${esc(after)}</i>` : ''}</span>`;
  const words = (path, { label = '', placeholder = '', max = 1500 } = {}) => `<textarea class="cks-words" rows="2" data-path="${esc(path)}" data-as="text" aria-label="${esc(label)}" placeholder="${esc(placeholder)}" maxlength="${max}"></textarea>`;
  const fold = (when, inner) => `<div class="cks-fold" data-when="${esc(when)}"><div>${inner}</div></div>`;
  const part = (kind, path, options = {}) => `<div class="cks-part" data-part="${kind}" data-path-of="${esc(path)}" data-options="${esc(JSON.stringify(options))}"></div>`;
  const button = (label, attrs = '', { icon = '', tone = '' } = {}) => `<button type="button" class="cks-btn ${tone}" ${attrs}>${icon ? fa(icon) : ''}${esc(label)}</button>`;
  const chip = (label, tone = '') => `<span class="cks-chip ${tone}">${esc(label)}</span>`;
  const empty = (icon, label, action = '') => `<div class="cks-empty">${fa(icon)}<b>${esc(label)}</b>${action}</div>`;

  // ---- A menu ---------------------------------------------------------------------------------------------------------------
  let openMenu = null;
  /** items: [{ id, label, note?, icon?, on?, head? }]. pick(item) may return false to keep it open. */
  function menu(anchor, items, pick, { search = items.length > 9, label = '' } = {}){
    const again = openMenu?.anchor === anchor;
    openMenu?.close();
    if (again) return null;
    const box = doc.createElement('div');
    box.className = 'cks-menu'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', label || anchor.getAttribute('aria-label') || clean(anchor.textContent));
    box.innerHTML = `${search ? `<label class="cks-menu-find">${fa('fa-magnifying-glass')}<input type="search" placeholder="${esc(t('kit_search', 'Search'))}" aria-label="${esc(t('kit_search', 'Search'))}"></label>` : ''}<div class="cks-menu-list" role="listbox"></div>`;
    const list = box.lastElementChild, find = box.querySelector('input');
    const draw = () => {
      const say = clean(find?.value).toLowerCase(), shown = items.filter((item) => item.head ? !say : !say || `${item.label} ${item.note || ''}`.toLowerCase().includes(say)).slice(0, 200);
      list.innerHTML = shown.map((item) => item.head ? `<p>${esc(item.head)}</p>` : `<button type="button" role="option" aria-selected="${!!item.on}" data-item="${items.indexOf(item)}">${item.avatar ? `<span class="cks-avatar">${esc(initials(item.label))}</span>` : item.icon ? `<span class="cks-menu-icon">${fa(item.icon)}</span>` : ''}<span><b>${esc(item.label)}</b>${item.note ? `<small>${esc(item.note)}</small>` : ''}</span>${fa('fa-check')}</button>`).join('') || `<p>${esc(t('set_none_found', 'Nothing found'))}</p>`;
    };
    draw();
    const host = anchor.closest('.fm-settings-modal-backdrop,dialog') || doc.body;
    host.append(box);
    const at = anchor.getBoundingClientRect(), high = Math.min(box.offsetHeight, 340), below = root.innerHeight - at.bottom - 12, up = below < high && at.top > below;
    box.style.left = `${Math.max(8, Math.min(at.left, root.innerWidth - box.offsetWidth - 8))}px`;
    box.style.top = up ? `${Math.max(8, at.top - high - 5)}px` : `${at.bottom + 5}px`;
    box.style.maxHeight = `${Math.min(340, up ? at.top - 14 : below)}px`;
    box.classList.toggle('up', up);
    anchor.setAttribute('aria-expanded', 'true');
    const away = (event) => { if (!box.contains(event.target) && !anchor.contains(event.target)) close(); };
    const key = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(true); return; }
      if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      const all = [...list.querySelectorAll('button')], here = all.indexOf(doc.activeElement);
      event.preventDefault(); all[(here + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
    };
    const moved = (event) => { if (!box.contains(event.target)) close(); };
    function close(focus = false){
      if (openMenu?.box !== box) return;
      openMenu = null;
      root.removeEventListener('pointerdown', away, true); root.removeEventListener('keydown', key, true); root.removeEventListener('scroll', moved, true);
      anchor.removeAttribute('aria-expanded');
      if (focus) anchor.focus?.({ preventScroll:true });
      box.inert = true;
      if (still()) return box.remove();
      box.classList.add('is-leaving'); setTimeout(() => box.remove(), 140);
    }
    root.addEventListener('pointerdown', away, true); root.addEventListener('keydown', key, true); root.addEventListener('scroll', moved, true);
    list.addEventListener('click', (event) => {
      const hit = event.target.closest('[data-item]');
      if (!hit) return;
      const item = items[Number(hit.dataset.item)];
      if (pick(item) === false) { draw(); return; }
      close(true);
    });
    find?.addEventListener('input', draw);
    openMenu = { box, anchor, close };
    (find || list.querySelector('[aria-selected=true]') || list.querySelector('button'))?.focus({ preventScroll:true });
    return openMenu;
  }

  // ---- Controls made of more than one thing ---------------------------------------------------------------------------------
  const DAYS = [0, 1, 2, 3, 4, 5, 6];
  const dayName = (day, style = 'long') => new Intl.DateTimeFormat(locale(), { weekday:style, timeZone:'UTC' }).format(new Date(Date.UTC(2024, 8, 1 + day)));
  const clock = (value) => { const [hour, minute] = clean(value).split(':').map(Number); return new Intl.DateTimeFormat(locale(), { hour:'numeric', minute:'2-digit', timeZone:'UTC' }).format(new Date(Date.UTC(2024, 0, 1, hour % 24, minute || 0))); };
  const zoneName = (zone) => { try { const say = new Intl.DateTimeFormat(locale(), { timeZone:zone, timeZoneName:'longGeneric' }).formatToParts(new Date()).find((one) => one.type === 'timeZoneName')?.value; return say || zone; } catch (_) { return zone; } };
  const NEAR = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Halifax', 'America/St_Johns'];
  const zoneItems = (now) => { const all = Intl.supportedValuesOf?.('timeZone') || NEAR; return [...new Set([...NEAR, ...all])].map((id) => ({ id, label:zoneName(id), note:id.split('/').pop().replaceAll('_', ' '), on:id === now })); };
  /** "Mon – Fri 8:00 AM – 5:00 PM" */
  function hoursLine(schedule){
    const per = DAYS.map((day) => array(schedule?.business_hours).filter((one) => one.day === day).sort((a, b) => a.open < b.open ? -1 : 1).map((one) => `${clock(one.open)} – ${clock(one.close)}`).join(', '));
    const order = [1, 2, 3, 4, 5, 6, 0], runs = [];
    for (const day of order) { const last = runs.at(-1); if (last && last.say === per[day]) last.to = day; else runs.push({ from:day, to:day, say:per[day] }); }
    const open = runs.filter((run) => run.say);
    if (!open.length) return t('set_closed_always', 'Always closed');
    if (open.length === 1 && open[0].from === 1 && open[0].to === 0) return t('set_every_day', 'Every day {hours}', { hours:open[0].say });
    return open.map((run) => `${dayName(run.from, 'short')}${run.to !== run.from ? ` – ${dayName(run.to, 'short')}` : ''} ${run.say}`).join('  ·  ');
  }

  const PARTS = {
    /* Hours: one line that opens into the week. options.inherit names what "no hours of its own" means. */
    hours(host, at, ctx){
      const { inherit = '', fallback = null, own = '', holidays = true } = at.options;
      let open = false;
      const now = () => object(at.get() || at.shown?.());
      const shut = (value) => value === '00:00' ? '24:00' : value;
      const span = (day, one, index) => `<span class="cks-span"><input type="time" data-picker-near data-day="${day}" data-index="${index}" data-edge="open" value="${esc(one.open)}" aria-label="${esc(t('set_day_from', '{day} from', { day:dayName(day) }))}"><i>–</i><input type="time" data-picker-near data-day="${day}" data-index="${index}" data-edge="close" value="${esc(one.close === '24:00' ? '00:00' : one.close)}" aria-label="${esc(t('set_day_to', '{day} to', { day:dayName(day) }))}">${index ? `<button type="button" class="cks-x" data-span-off="${day}:${index}" aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button>` : ''}</span>`;
      const of = (day) => array(now().business_hours).filter((one) => one.day === day).sort((a, b) => a.open < b.open ? -1 : 1);
      const week = () => [1, 2, 3, 4, 5, 6, 0].map((day) => { const list = of(day); return `<div class="cks-day${list.length ? ' on' : ''}"><label class="cks-switch small"><input type="checkbox" role="switch" data-day-on="${day}" ${list.length ? 'checked' : ''} aria-label="${esc(dayName(day))}"><span></span></label><b><span>${esc(dayName(day))}</span><span aria-hidden="true">${esc(dayName(day, 'short'))}</span></b><span class="cks-spans">${list.length ? list.map((one, index) => span(day, one, index)).join('') : `<em>${esc(t('set_closed', 'Closed'))}</em>`}</span>${list.length && list.length < 3 ? `<button type="button" class="cks-x" data-span-add="${day}" aria-label="${esc(t('set_more_hours', 'More hours'))}" title="${esc(t('set_more_hours', 'More hours'))}">${fa('fa-plus')}</button>` : ''}</div>`; }).join('');
      const closed = () => { const today = new Date().toISOString().slice(0, 10); return array(now().holidays).filter((date) => date >= today).sort().map((date) => `<span class="cks-tag">${esc(new Date(`${date}T12:00`).toLocaleDateString(locale(), { weekday:'short', month:'short', day:'numeric' }))}<button type="button" class="cks-x" data-holiday-off="${esc(date)}" aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`).join(''); };
      const save = (business_hours, more = {}) => {
        const next = { ...now(), ...more, business_hours:business_hours || array(now().business_hours) };
        for (const day of DAYS) { const list = next.business_hours.filter((one) => one.day === day).sort((a, b) => a.open < b.open ? -1 : 1); if (list.some((one, index) => !one.open || !one.close || one.close <= one.open || (index && one.open < list[index - 1].close))) { ctx.say('wait', t('set_hours_wrong', '{day}: the end has to be after the start.', { day:dayName(day) })); return false; } }
        at.set({ timezone:next.timezone, business_hours:next.business_hours, holidays:array(next.holidays) });
        return true;
      };
      const draw = () => {
        const mine = !inherit || !!at.get();
        host.innerHTML = `${inherit ? `<span class="cks-seg" role="radiogroup"><button type="button" role="radio" data-own="0" aria-checked="${!mine}">${esc(inherit)}</button><button type="button" role="radio" data-own="1" aria-checked="${mine}">${esc(own || t('set_own_hours', 'Other hours'))}</button></span>` : ''}
          <button type="button" class="cks-line" data-open aria-expanded="${open && mine}" ${mine ? '' : 'disabled'}><span>${esc(hoursLine(now()))}</span>${mine ? fa('fa-pen') : ''}</button>
          <div class="cks-fold${open && mine ? ' open' : ''}"><div><div class="cks-week">${week()}</div><div class="cks-week-foot"><button type="button" class="cks-line slim" data-zone>${fa('fa-globe')}<span>${esc(zoneName(now().timezone))}</span>${fa('fa-chevron-down')}</button><span class="cks-tags">${holidays ? `${closed()}<label class="cks-line slim cks-date">${fa('fa-calendar-xmark')}<span>${esc(t('set_closed_on', 'Closed on'))}</span><input type="date" data-picker-near data-holiday aria-label="${esc(t('set_closed_on', 'Closed on'))}"></label>` : ''}</span></div></div></div>`;
      };
      /* The week again, with the fold and the caret as they were. */
      const redraw = () => { const line = host.querySelector('.cks-line>span'); if (!line) return draw(); line.textContent = hoursLine(now()); host.querySelector('.cks-week').innerHTML = week(); const tags = host.querySelector('.cks-tags'); tags.querySelectorAll('.cks-tag').forEach((tag) => tag.remove()); if (holidays) tags.insertAdjacentHTML('afterbegin', closed()); host.querySelector('[data-zone] span').textContent = zoneName(now().timezone); };
      draw();
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        if (hit.dataset.own !== undefined) { const mine = hit.dataset.own === '1'; if (mine === !!at.get()) return; open = mine; at.set(mine ? { ...clone(object(at.shown?.() || fallback)), holidays:array(at.shown?.()?.holidays) } : null); draw(); return; }
        if (hit.dataset.open !== undefined) { open = !open; hit.setAttribute('aria-expanded', String(open)); hit.nextElementSibling.classList.toggle('open', open); return; }
        if (hit.dataset.zone !== undefined) { menu(hit, zoneItems(now().timezone), (item) => { if (save(null, { timezone:item.id })) redraw(); }, { search:true, label:t('set_time_zone', 'Time zone') }); return; }
        if (hit.dataset.spanAdd) { const day = Number(hit.dataset.spanAdd), last = of(day).at(-1), from = Math.min(22, Number(last.close.slice(0, 2)) + 1); if (Number(last.close.slice(0, 2)) >= 22) return; const two = (hour) => `${String(hour).padStart(2, '0')}:00`; if (save([...array(now().business_hours), { day, open:two(from), close:two(Math.min(23, from + 3)) }])) redraw(); return; }
        if (hit.dataset.spanOff) { const [day, index] = hit.dataset.spanOff.split(':').map(Number), gone = of(day)[index]; if (save(array(now().business_hours).filter((one) => !(one.day === day && one.open === gone.open)))) redraw(); return; }
        if (hit.dataset.holidayOff) { if (save(null, { holidays:array(now().holidays).filter((date) => date !== hit.dataset.holidayOff) })) redraw(); }
      });
      host.addEventListener('change', (event) => {
        const field = event.target;
        event.stopPropagation();
        if (field.dataset.dayOn !== undefined) { const day = Number(field.dataset.dayOn), rest = array(now().business_hours).filter((one) => one.day !== day), like = array(now().business_hours)[0]; if (save(field.checked ? [...rest, { day, open:like?.open || '08:00', close:like?.close || '17:00' }] : rest)) redraw(); return; }
        if (field.dataset.holiday !== undefined) { if (/^\d{4}-\d\d-\d\d$/.test(field.value) && save(null, { holidays:[...new Set([...array(now().holidays), field.value])].sort() })) redraw(); field.value = ''; return; }
        if (field.dataset.edge) { const day = Number(field.dataset.day), index = Number(field.dataset.index), old = of(day)[index]; if (!old) return; const next = { ...old, [field.dataset.edge]:field.dataset.edge === 'close' ? shut(field.value.slice(0, 5)) : field.value.slice(0, 5) }; if (save(array(now().business_hours).map((one) => one.day === day && one.open === old.open ? next : one))) host.querySelector('.cks-line>span').textContent = hoursLine(now()); }
      });
    },

    /* People and roles: chips, and a menu to add. options: { roles, ordered, everyone (what nobody chosen means), add } */
    people(host, at, ctx){
      const { roles = false, everyone = '', add = t('set_add_person', 'Add person'), rolePath = '' } = at.options;
      const chosenRoles = () => roles ? array(at.doc.get(rolePath)) : [];
      const inOrder = () => { const [path, value] = clean(at.options.ordered).split('='); return !!path && at.doc.get(path) === value && array(at.get()).length > 1; };
      const draw = () => {
        const ids = array(at.get()), named = [...chosenRoles().map((id) => ({ id, role:true, name:ctx.roleName(id) })), ...ids.map((id) => ({ id, name:ctx.personName(id) }))];
        host.innerHTML = `<span class="cks-people">${named.map((one, index) => `<span class="cks-tag person"${inOrder() ? ` draggable="true" data-order="${esc(one.id)}"` : ''}>${inOrder() ? `<em>${index + 1}</em>` : ''}${one.role ? `<span class="cks-avatar">${fa('fa-user-group')}</span>` : `<span class="cks-avatar">${esc(initials(one.name))}</span>`}${esc(one.name)}<button type="button" class="cks-x" data-off="${esc(one.id)}" ${one.role ? 'data-role' : ''} aria-label="${esc(t('set_remove_name', 'Remove {name}', { name:one.name }))}">${fa('fa-xmark')}</button></span>`).join('') || (everyone ? `<span class="cks-tag quiet">${fa('fa-users')}${esc(everyone)}</span>` : '')}<button type="button" class="cks-btn quiet" data-add>${fa('fa-plus')}${esc(add)}</button></span>`;
      };
      draw();
      at.redraw(draw);
      // In order: drag a name to where it belongs.
      let dragged = '';
      host.addEventListener('dragstart', (event) => { dragged = event.target.closest?.('[data-order]')?.dataset.order || ''; event.dataTransfer.effectAllowed = 'move'; });
      host.addEventListener('dragover', (event) => { if (dragged && event.target.closest?.('[data-order]')) event.preventDefault(); });
      host.addEventListener('drop', (event) => { const to = event.target.closest?.('[data-order]')?.dataset.order; if (!dragged || !to || to === dragged) return; event.preventDefault(); const list = array(at.get()), place = list.indexOf(to), rest = list.filter((id) => id !== dragged); rest.splice(place, 0, dragged); dragged = ''; at.set(rest); draw(); });
      host.addEventListener('click', (event) => {
        const off = event.target.closest('[data-off]'), more = event.target.closest('[data-add]');
        if (off) { if (off.dataset.role !== undefined) at.doc.set(rolePath, chosenRoles().filter((id) => id !== off.dataset.off)); else at.set(array(at.get()).filter((id) => id !== off.dataset.off)); draw(); return; }
        if (!more) return;
        const items = [...(roles ? [{ head:t('set_roles', 'Roles') }, ...ctx.roles().map((one) => ({ id:one.id, role:true, icon:'fa-user-group', label:one.name })), { head:t('set_people', 'People') }] : []), ...ctx.people().map((one) => ({ id:one.id, label:one.name, avatar:true }))];
        for (const item of items) item.on = item.role ? chosenRoles().includes(item.id) : array(at.get()).includes(item.id);
        menu(more, items, (item) => {
          const list = item.role ? chosenRoles() : array(at.get()), next = item.on ? list.filter((id) => id !== item.id) : [...list, item.id];
          if (item.role) at.doc.set(rolePath, next); else at.set(next);
          item.on = !item.on; draw();
          const again = host.querySelector('[data-add]'); if (openMenu && again) openMenu.anchor = again;
          return false;
        }, { search:items.length > 9, label:add });
      });
    },

    /* Where a call goes: options.kinds in order. The value is a routing target: { kind, id, number, message }. */
    target(host, at, ctx){
      const kinds = at.options.kinds || ['voicemail', 'forward', 'announcement', 'user', 'group'];
      const icons = { ring:'fa-bell', voicemail:'fa-voicemail', forward:'fa-share', announcement:'fa-bullhorn', user:'fa-user', group:'fa-users' };
      const name = (one) => one.kind === 'user' ? ctx.personName(one.id) : one.kind === 'group' ? ctx.teamName(one.id) : { ring:t('set_to_ring', 'Whoever answers this number'), voicemail:t('set_to_voicemail', 'Voicemail'), forward:t('set_to_number', 'Another number'), announcement:t('set_to_message', 'Say something and hang up') }[one.kind];
      let draft = null;
      const now = () => draft || { kind:'voicemail', id:'', number:'', message:'', ...object(at.get()) };
      const draw = () => {
        const one = now();
        host.innerHTML = `<button type="button" class="cks-pick" data-pick>${fa(icons[one.kind] || 'fa-voicemail')}<span>${esc(name(one))}</span>${fa('fa-chevron-down')}</button>${one.kind === 'forward' ? `<span class="cks-input" style="width:180px"><input type="tel" data-number value="${esc(one.number ? phoneText(one.number) : '')}" placeholder="(555) 555-0123" aria-label="${esc(t('set_to_number', 'Another number'))}"></span>` : ''}${one.kind === 'announcement' ? `<textarea class="cks-words" rows="2" data-message maxlength="1500" aria-label="${esc(t('set_what_we_say', 'What callers hear'))}" placeholder="${esc(t('set_what_we_say', 'What callers hear'))}">${esc(one.message)}</textarea>` : ''}`;
      };
      const give = (one) => { const ready = one.kind === 'forward' ? !!one.number : one.kind === 'announcement' ? !!clean(one.message) : true; draft = ready ? null : one; if (ready) at.set(one); };
      draw();
      at.redraw(() => { if (!host.contains(doc.activeElement)) draw(); });
      host.addEventListener('click', (event) => {
        const pick = event.target.closest('[data-pick]');
        if (!pick) return;
        const teams = ctx.teams().filter((team) => team.id !== at.options.not), items = kinds.filter((kind) => !['user', 'group'].includes(kind)).map((kind) => ({ id:kind, kind, label:name({ kind }), icon:icons[kind] }));
        if (kinds.includes('group') && teams.length) items.push({ head:t('set_teams', 'Teams') }, ...teams.map((team) => ({ id:team.id, kind:'group', label:team.label, icon:'fa-users' })));
        if (kinds.includes('user')) items.push({ head:t('set_people', 'People') }, ...ctx.people().map((one) => ({ id:one.id, kind:'user', label:one.name, avatar:true })));
        for (const item of items) item.on = item.kind === now().kind && (!['user', 'group'].includes(item.kind) || item.id === now().id);
        menu(pick, items, (item) => { give({ kind:item.kind, id:['user', 'group'].includes(item.kind) ? item.id : '', number:item.kind === 'forward' ? now().number : '', message:item.kind === 'announcement' ? now().message : '' }); draw(); requestAnimationFrame(() => host.querySelector('[data-number],[data-message]')?.focus()); });
      });
      host.addEventListener('change', (event) => {
        event.stopPropagation();
        if (event.target.dataset.number !== undefined) { const number = phoneValue(event.target.value); if (!number) { ctx.say('wait', t('set_number_wrong', 'Enter the whole phone number.')); return; } event.target.value = phoneText(number); give({ ...now(), kind:'forward', number }); }
        if (event.target.dataset.message !== undefined) give({ ...now(), kind:'announcement', message:clean(event.target.value) });
      });
    },

    /* What a caller hears before the tone: words we read out, or a recording. options: { media, only: 'recording' } */
    greeting(host, at, ctx){
      const { media, only = '', placeholder = '' } = at.options;
      let recording = null, kind = only || at.doc.get(media) ? 'recording' : 'words', busy = false, url = '', heard = '';
      const id = () => clean(at.doc.get(media));
      const draw = () => {
        const has = id();
        host.innerHTML = `${only ? '' : `<span class="cks-seg" role="radiogroup"><button type="button" role="radio" data-kind="words" aria-checked="${kind === 'words'}">${esc(t('set_read_out', 'Read out'))}</button><button type="button" role="radio" data-kind="recording" aria-checked="${kind === 'recording'}">${esc(t('set_recording', 'Recording'))}</button></span>`}
          ${kind === 'words' ? `<textarea class="cks-words" rows="2" data-words maxlength="1500" aria-label="${esc(t('set_what_we_say', 'What callers hear'))}" placeholder="${esc(placeholder)}">${esc(at.get() || '')}</textarea>` : `<div class="cks-record">${has ? '<span class="cks-player" data-player></span>' : ''}<button type="button" class="cks-btn ${recording ? 'live' : ''}" data-record ${busy ? 'disabled' : ''}>${fa(busy ? 'fa-circle-notch fa-spin' : recording ? 'fa-stop' : 'fa-microphone')}<span>${esc(recording ? t('set_stop', 'Stop') : has ? t('set_record_again', 'Record again') : t('set_record', 'Record'))}</span></button>${recording ? '' : `<label class="cks-btn">${fa('fa-arrow-up-from-bracket')}${esc(t('set_upload', 'Upload'))}<input type="file" accept="audio/mpeg,audio/wav,.mp3,.wav" data-upload hidden></label>`}</div>`}`;
        if (kind === 'recording' && has) void player(has);
      };
      async function player(greeting){
        try { if (heard !== greeting) { url = (await ctx.phone(`/greetings/${encodeURIComponent(greeting)}`)).url; heard = greeting; } } catch (_) { url = ''; }
        const place = host.querySelector('[data-player]');
        if (place && id() === greeting) { if (url && root.FirstMateAudioPlayer) place.innerHTML = root.FirstMateAudioPlayer.html({ url, label:t('set_recording', 'Recording') }); else place.remove(); }
      }
      async function keep(blob, name){
        busy = true; draw();
        try { const saved = await ctx.phone('/greetings', { name, file:await base64(blob) }); heard = ''; at.doc.set(media, saved.greeting.id); kind = 'recording'; }
        catch (error) { ctx.say('failed', error.message); }
        busy = false; if (host.isConnected) draw();
      }
      async function record(){
        if (recording) { recording.stop(); return; }
        if (!root.navigator.mediaDevices?.getUserMedia || !root.MediaRecorder) { ctx.say('failed', t('set_cannot_record', 'This browser cannot record. Upload an MP3 or WAV instead.')); return; }
        try {
          const stream = await (root.FirstMateMicAccess?.getStream({ audio:true }, { purpose:'record your greeting' }) ?? root.navigator.mediaDevices.getUserMedia({ audio:true }));
          const parts = [], recorder = new MediaRecorder(stream), timer = setTimeout(() => recorder.state === 'recording' && recorder.stop(), 60000);
          recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
          recorder.onstop = async () => { clearTimeout(timer); stream.getTracks().forEach((track) => track.stop()); recording = null; if (!host.isConnected) return; try { await keep(await wav(new Blob(parts, { type:recorder.mimeType })), 'Recorded greeting.wav'); } catch (error) { ctx.say('failed', error.message); draw(); } };
          recording = recorder; recorder.start(); draw();
        } catch (error) { ctx.say('failed', clean(error?.message) || t('set_no_microphone', 'The microphone could not be used.')); }
      }
      draw();
      host.addEventListener('click', (event) => {
        const hit = event.target.closest('button');
        if (!hit) return;
        if (hit.dataset.kind) { if (hit.dataset.kind === kind) return; kind = hit.dataset.kind; if (kind === 'words' && id()) at.doc.set(media, ''); draw(); return; }
        if (hit.dataset.record !== undefined) void record();
      });
      host.addEventListener('input', (event) => { event.stopPropagation(); if (event.target.dataset.words !== undefined) { grow(event.target); at.set(event.target.value, { soon:true }); } });
      host.addEventListener('change', (event) => { event.stopPropagation(); const file = event.target.dataset.upload !== undefined && event.target.files?.[0]; if (!file) return; if (file.size > 4 * 1024 * 1024) { ctx.say('failed', t('set_too_large', 'Choose a recording up to 4 MB.')); return; } void keep(file, file.name); });
      return () => { if (recording) { recording.onstop = null; recording.stream.getTracks().forEach((track) => track.stop()); recording = null; } };
    }
  };
  const base64 = (blob) => new Promise((resolve, reject) => { const reader = new FileReader(); reader.onerror = () => reject(new Error('The file could not be read.')); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.readAsDataURL(blob); });
  /** Phone lines play 16 kHz mono WAV. */
  async function wav(blob){
    const context = new AudioContext();
    let audio;
    try { audio = await context.decodeAudioData(await blob.arrayBuffer()); } finally { await context.close(); }
    const offline = new OfflineAudioContext(1, Math.ceil(Math.min(audio.duration, 60) * 16000), 16000), source = offline.createBufferSource();
    source.buffer = audio; source.connect(offline.destination); source.start();
    const samples = (await offline.startRendering()).getChannelData(0), buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer), ascii = (at, say) => [...say].forEach((ch, index) => view.setUint8(at + index, ch.charCodeAt(0)));
    ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true));
    return new Blob([buffer], { type:'audio/wav' });
  }
  const grow = (area) => { area.style.height = 'auto'; area.style.height = `${Math.min(320, area.scrollHeight + 2)}px`; };

  // ---- The frame ----------------------------------------------------------------------------------------------------------------
  function mount(host, options = {}){
    const org = clean(options.orgId || root.__APP?.userOrgId || root.__APP?.orgId), can = (key) => Portal.can?.(key) !== false;
    const reads = new Map(), docs = new Map();
    let shown = Promise.resolve(), gone = false, section = '', page = '', cleanups = [], ticket = 0, saidTimer = 0, last = null;
    const request = (path, body, method) => root.CommsAPI.customer(org, path, body, method);
    const ctx = {
      org, branch:clean(options.branchId || root.__APP?.userBranchId) || 'default', can, host, request, menu, still,
      phone:(path = '', body, method) => request(`phone${path}`, body, method),
      /** One read, shared by the pages; again() reads it anew. */
      read(name, load){ if (!reads.has(name)) reads.set(name, Promise.resolve().then(load).catch((error) => { reads.delete(name); throw error; })); return reads.get(name); },
      /** Read it anew next time. again() also draws its records from what comes back, so the page is drawn again after it. */
      fresh(...names){ for (const name of names) reads.delete(name); },
      again(...names){ ctx.fresh(...names); for (const name of names) for (const [key, one] of docs) if (key === name || key.startsWith(`${name}:`)) { void one.flush(); docs.delete(key); } },
      doc(name, make){ if (!docs.has(name)) docs.set(name, record({ id:name, ...make(), told })); return docs.get(name); },
      /** Reads or writes another part of the API: v1('chat/organizations/…'). */
      v1:(path, body, method) => root.PlatformAPI.request(`${root.CommsAPI.baseUrl().replace(/\/comms\/?$/, '')}/${path}`, { method:method || (body === undefined ? 'GET' : 'POST'), ...(body === undefined ? {} : { body }) }),
      /** Drops a record nobody needs saved, such as a new one that was left. */
      forget:(name) => docs.delete(name), docOf:(el) => docOf(el),
      data:{}, people:() => array(ctx.data.phone?.people).length ? ctx.data.phone.people : array(ctx.data.everyone), roles:() => array(ctx.data.roles), teams:() => array(ctx.data.phone?.groups),
      personName:(id) => [...array(ctx.data.phone?.people), ...array(ctx.data.everyone)].find((one) => one.id === id)?.name || t('set_gone_person', 'Former user'),
      roleName:(id) => ctx.roles().find((one) => one.id === id)?.name || clean(id).replace(/[_-]+/g, ' ').replace(/^./, (ch) => ch.toUpperCase()),
      teamName:(id) => ctx.teams().find((one) => one.id === id)?.label || t('set_gone_team', 'Deleted team'),
      say, go, refresh:() => show('none'), confirm:ask, close:options.close || null, project:clean(options.projectId)
    };
    host.innerHTML = `<div class="cks" data-size="large" data-at="list"${options.only ? ' data-alone' : ''}><nav class="cks-nav" aria-label="${esc(t('calls_settings', 'Communications settings'))}">${options.title === false ? '' : `<h2>${esc(t('set_title', 'Settings'))}</h2>`}<div data-nav></div></nav>
      <div class="cks-main"><header class="cks-head"><button type="button" class="cks-back" data-back aria-label="${esc(t('kit_back', 'Back'))}">${fa('fa-chevron-left')}</button><h2 data-title></h2><span class="cks-tools" data-tools></span><span class="cks-said" data-said role="status"></span></header><div class="cks-stage" data-stage></div></div></div>`;
    const frame = host.firstElementChild, stage = frame.querySelector('[data-stage]'), title = frame.querySelector('[data-title]'), said = frame.querySelector('[data-said]'), nav = frame.querySelector('[data-nav]');
    const only = clean(options.only), allowed = () => sections.filter((one) => (only ? one.id === only : !one.alone) && one.allowed?.(ctx) !== false);

    // Phone: the list of pages, then the page. Wider: both.
    const size = () => { const wide = frame.clientWidth; if (!wide) return; const next = wide < 640 ? 'small' : wide < 860 ? 'medium' : 'large'; if (frame.dataset.size !== next) { frame.dataset.size = next; if (next !== 'small' && !section) go(allowed()[0]?.id, '', { quiet:true }); } };
    const watch = new ResizeObserver(size); watch.observe(frame);

    function drawNav(){
      const line = (one) => `<button type="button" data-go="${esc(one.id)}" ${one.id === section ? 'aria-current="page"' : ''}>${fa(one.icon)}<span>${esc(one.title())}</span>${fa('fa-chevron-right')}</button>`;
      const mine = allowed().filter((one) => one.mine), ours = allowed().filter((one) => !one.mine);
      nav.innerHTML = `${mine.map(line).join('')}${mine.length && ours.length ? '<hr>' : ''}${ours.map(line).join('')}`;
    }

    // ---- Saying it is saved ----
    function told(which, state, words){ last = which; say(state, words); }
    function say(state, words = ''){
      if (gone) return;
      clearTimeout(saidTimer);
      const line = { saving:['fa-circle-notch fa-spin', t('set_saving', 'Saving')], saved:['fa-check', t('set_saved', 'Saved')], failed:['fa-triangle-exclamation', words || t('set_not_saved', 'Not saved')], wait:['fa-circle-info', words] }[state];
      said.className = `cks-said on ${state}`;
      said.innerHTML = `${fa(line[0])}<span>${esc(line[1])}</span>${state === 'failed' && last?.error ? `<button type="button" data-again>${esc(t('kit_try_again', 'Try again'))}</button>` : ''}`;
      if (state === 'saved' || state === 'wait') saidTimer = setTimeout(() => said.classList.remove('on'), state === 'saved' ? 1800 : 6000);
    }
    /** "Are you sure" in the button itself: the first press asks, the second does it. */
    function ask(hit, words, run){
      if (hit.dataset.sure !== undefined) { delete hit.dataset.sure; void run(); return; }
      const before = hit.innerHTML; hit.dataset.sure = ''; hit.classList.add('sure'); hit.textContent = words;
      const back = () => { if (hit.isConnected) { hit.innerHTML = before; delete hit.dataset.sure; hit.classList.remove('sure'); } doc.removeEventListener('pointerdown', away, true); };
      const away = (event) => { if (!hit.contains(event.target)) back(); };
      doc.addEventListener('pointerdown', away, true);
      setTimeout(back, 6000);
    }

    // ---- Controls and what they change ----
    const docOf = (el) => docs.get(el.closest('[data-doc]')?.dataset.doc);
    const convert = (field) => { const as = field.dataset.as, raw = field.type === 'checkbox' ? field.checked : field.value; return as === 'bool' ? !!raw : as === 'number' ? Number(raw) : as === 'phone' ? phoneValue(raw) : as === 'money' ? (Number(String(raw).replace(/[^\d.]/g, '')) || 0).toFixed(2) : raw; };
    const isOn = (which, when) => { const not = when.startsWith('!'), [path, value] = when.replace(/^!/, '').split('='), now = which.get(path); return (value === undefined ? !!now : value.split('|').includes(String(now ?? ''))) !== not; };
    function fill(scope){
      for (const field of scope.querySelectorAll('[data-path]')) { const which = docOf(field); if (!which || field === doc.activeElement) continue; const now = which.get(field.dataset.path); if (field.type === 'checkbox') field.checked = !!now; else field.value = field.dataset.as === 'phone' ? phoneText(now) : now ?? ''; if (field.tagName === 'TEXTAREA') grow(field); }
      for (const choice of scope.querySelectorAll('[data-seg]')) { const which = docOf(choice), now = String(which?.get(choice.dataset.seg) ?? ''); choice.querySelectorAll('[data-value]').forEach((one) => one.setAttribute('aria-checked', String(one.dataset.value.split('|').includes(now)))); }
      folds(scope);
    }
    function folds(scope){ for (const one of scope.querySelectorAll('[data-when]')) { const which = docOf(one); if (which) { const open = isOn(which, one.dataset.when); one.classList.toggle('open', open); one.inert = !open; } } }
    function parts(scope){
      for (const place of scope.querySelectorAll('[data-part]')) {
        if (place.dataset.done !== undefined) continue;
        place.dataset.done = '';
        const which = docOf(place), path = place.dataset.pathOf, settings = JSON.parse(place.dataset.options || '{}');
        const at = { doc:which, options:settings, get:() => which.get(path), set:(next, how) => which.set(path, next, how), shown:() => which.shown?.(path), redraw:(run) => { (which.redraws ||= new Set()).add(run); cleanups.push(() => which.redraws.delete(run)); } };
        const stop = PARTS[place.dataset.part]?.(place, at, ctx);
        if (typeof stop === 'function') cleanups.push(stop);
      }
    }
    /** Puts a page's controls to work; pages call it for parts they draw later. */
    ctx.wire = (scope) => { parts(scope); fill(scope); };
    ctx.fill = fill;

    const change = (event) => {
      const field = event.target;
      if (field.dataset?.path === undefined) return;
      const which = docOf(field), typing = event.type === 'input';
      if (!which || (typing && (field.type === 'checkbox' || field.dataset.as === 'phone' || field.tagName === 'SELECT'))) return;
      if (field.tagName === 'TEXTAREA') grow(field);
      const next = convert(field);
      if (field.type === 'number' && (field.value === '' || !field.checkValidity())) { if (!typing) { ctx.say('wait', field.validationMessage); fill(field.parentElement); } return; }
      if (field.dataset.as === 'phone' && field.value && !next) { ctx.say('wait', t('set_number_wrong', 'Enter the whole phone number.')); return; }
      if (field.dataset.needed !== undefined && !clean(next)) { if (!typing) { ctx.say('wait', t('set_needed', 'This cannot be empty.')); field.value = which.get(field.dataset.path) ?? ''; } return; }
      // A change event after typing has nothing new to say: what is waiting goes out now.
      if (!typing && JSON.stringify(which.get(field.dataset.path)) === JSON.stringify(next)) { void which.flush(); if (field.dataset.as === 'phone') field.value = phoneText(next); return; }
      which.set(field.dataset.path, next, { soon:typing });
      folds(stage);
      which.redraws?.forEach((run) => run());
      sections.find((one) => one.id === section)?.changed?.(ctx, which, field.dataset.path, stage.lastElementChild);
    };
    frame.addEventListener('input', change);
    frame.addEventListener('change', change);
    frame.addEventListener('click', (event) => {
      const hit = event.target.closest('button,[data-go]');
      if (!hit || !frame.contains(hit)) return;
      if (hit.dataset.again !== undefined) { void last?.flush(); return; }
      if (hit.dataset.back !== undefined) { if (page) go(section, ''); else { frame.dataset.at = 'list'; section = ''; drawNav(); options.onView?.('', ''); } return; }
      if (hit.dataset.go) { const [to, sub = ''] = hit.dataset.go.split('|'); if (to !== section || sub !== page) go(to, sub); return; }
      const choice = hit.closest('[data-seg]');
      if (choice && hit.dataset.value !== undefined) { const which = docOf(choice), next = hit.dataset.value.split('|')[0]; if (!which || hit.getAttribute('aria-checked') === 'true') return; which.set(choice.dataset.seg, next); fill(stage); which.redraws?.forEach((run) => run()); sections.find((one) => one.id === section)?.changed?.(ctx, which, choice.dataset.seg, stage.lastElementChild); return; }
      if (hit.dataset.act) void sections.find((one) => one.id === section)?.act?.(ctx, hit.dataset.act, hit, stage.lastElementChild);
    });
    frame.addEventListener('keydown', (event) => {
      const choice = ['ArrowLeft', 'ArrowRight'].includes(event.key) && event.target.closest?.('.cks-seg button');
      if (!choice) return;
      const all = [...choice.parentElement.children], next = all[(all.indexOf(choice) + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
      event.preventDefault(); next.focus(); next.click();
    });

    // ---- Going from page to page ----
    function go(id, sub = '', { quiet = false } = {}){
      const to = allowed().find((one) => one.id === (OLD[id] || id)) || allowed()[0];
      if (!to) { stage.innerHTML = empty('fa-lock', t('set_nothing', 'There is nothing here for you to set.')); return; }
      const order = allowed(), forward = to.id === section ? !!sub : order.indexOf(to) >= order.findIndex((one) => one.id === section);
      const first = !section;
      section = to.id; page = clean(sub);
      frame.dataset.at = 'page';
      drawNav();
      shown = show(first && frame.dataset.size !== 'small' ? 'none' : forward ? 'on' : 'back');
      if (!quiet) options.onView?.(section, page);
    }
    async function show(way){
      const mine = ++ticket, to = sections.find((one) => one.id === section);
      if (!to) return;
      openMenu?.close();
      const before = stage.lastElementChild, view = doc.createElement('div');
      view.className = 'cks-view'; view.dataset.page = section;
      title.textContent = to.title();
      frame.toggleAttribute('data-sub', !!page);
      const wait = setTimeout(() => { if (mine === ticket && !gone) { stage.replaceChildren(view); view.innerHTML = `<div class="cks-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`; } }, before ? 220 : 0);
      try {
        await to.load?.(ctx);
        if (mine !== ticket || gone) { clearTimeout(wait); return; }
        const drawn = await to.draw(ctx, page);
        if (mine !== ticket || gone) { clearTimeout(wait); return; }
        clearTimeout(wait);
        cleanups.splice(0).forEach((run) => { try { run(); } catch (error) { console.error(error); } });
        const made = typeof drawn === 'string' ? { html:drawn } : drawn;
        view.innerHTML = made.html || ''; view.classList.toggle('is-wide', !!made.wide);
        title.textContent = made.title || to.title();
        frame.querySelector('[data-tools]').innerHTML = made.tools || '';
        const at = way === 'none' ? before?.scrollTop || 0 : 0;
        stage.replaceChildren(view);
        view.scrollTop = at;
        parts(view); fill(view);
        const stop = made.ready?.(view);
        if (typeof stop === 'function') cleanups.push(stop); else if (stop?.destroy) cleanups.push(() => stop.destroy());
        if (way !== 'none' && !still()) { view.dataset.come = way; view.addEventListener('animationend', () => delete view.dataset.come, { once:true }); }
      } catch (error) {
        clearTimeout(wait);
        if (mine !== ticket || gone) return;
        console.error(error);
        stage.replaceChildren(view);
        view.innerHTML = empty('fa-triangle-exclamation', clean(error?.message) || t('set_not_loaded', 'This could not be loaded.'), button(t('kit_try_again', 'Try again'), 'data-reload'));
        view.querySelector('[data-reload]').onclick = () => void show('none');
      }
    }

    const start = () => { size(); drawNav(); const to = only || clean(options.section); if (to || frame.dataset.size !== 'small') go(to || allowed()[0]?.id, options.page, { quiet:true }); };
    start();
    // What the other pages need is read while the first one is looked at, one page after another, so they open at once.
    const ahead = setTimeout(async () => { await shown; for (const one of allowed()) { if (gone) return; await Promise.resolve(one.load?.(ctx)).catch(() => null); } }, 400);
    const handle = {
      go, get section(){ return section; }, get page(){ return page; },
      /** Escape: the page a page was opened from, or false. */
      back(){ if (openMenu) { openMenu.close(true); return true; } if (page) { go(section, ''); return true; } return !!sections.find((one) => one.id === section)?.back?.(ctx); },
      /** Presses a page's button once the page is there: a link that opens something in it. */
      press:(act) => shown.then(() => stage.querySelector(`[data-act="${act}"]`)?.click()),
      flush:() => Promise.all([...docs.values()].map((one) => one.flush())),
      destroy(){ if (gone) return; void handle.flush(); gone = true; ticket += 1; openMenu?.close(); watch.disconnect(); clearTimeout(saidTimer); clearTimeout(ahead); cleanups.splice(0).forEach((run) => { try { run(); } catch (error) { console.error(error); } }); host.replaceChildren(); }
    };
    return handle;
  }

  /** The window behind the gear. */
  function open(section = '', options = {}){
    let handle = null;
    return root.AppChrome.settingsModal({
      id:options.only ? `communications-${options.only}-settings` : 'communications-settings', title:options.title || t('calls_settings', 'Communications settings'), animated:true, frameless:true, ...(options.only ? { size:'small' } : {}), onClose:options.onClose,
      canClose:(reason) => !(reason === 'escape' && handle?.back()),
      render:(body, id, modal) => { handle = mount(body, { ...options, section, close:() => modal.close() }); return handle; }
    });
  }

  root.FirstMateCommsSettings = { mount, open, define, part:(name, make) => { PARTS[name] = make; }, sections:() => sections.filter((one) => !one.alone).map((one) => ({ id:one.id, title:one.title(), icon:one.icon })), resolve:(id) => OLD[id] || id,
    kit:{ t, esc, clean, object, array, clone, fa, row, group, sw, toggle, seg, input, words, fold, part, button, chip, empty, menu, phoneText, phoneValue, hoursLine, initials, locale, grow, record } };
})(window);
