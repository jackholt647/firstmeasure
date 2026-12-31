/* public/libraries/settings-kit/kit.js
 *
 * What every settings page is made of (docs/architecture/settings.md): one set of pages per app, drawn the same in the
 * window behind the app's gear and in the main Settings. An app calls
 *   const S = FirstMateSettingsKit.create({ id, title, icon, ... });   S.define({ id, title, icon, draw(ctx) })
 * and gets S.mount(host, options) and S.open(page, options). Here are the frame, saving, the controls and the rail.
 *
 * Everything saves itself. A record is a `doc`: what was typed is shown at once and stays on screen, one save goes out
 * at a time, and when somebody else saved first theirs is read and only what was changed here is put on top.
 * A page lays itself out by its own width (data-size), so it is the same in a window, beside the assistant and on a phone.
 */
(function(root){
  'use strict';
  if (root.FirstMateSettingsKit?.create) return;
  const STYLES = '/libraries/settings-kit/kit.css?v=20261231-gp775';
  const doc = root.document, Portal = root.Portal = root.Portal || {};
  const clean = (value) => String(value ?? '').trim();
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const t = (key, english, values) => { const out = root.PlatformLanguage?.text?.('settings-kit', key, english, values) ?? english; return values ? String(out).replace(/\{(\w+)\}/g, (all, name) => values[name] ?? all) : String(out); };
  /** An icon by its name; a brand's is named with its style ('fa-brands fa-google'). */
  const fa = (name, style = 'fa-solid') => `<i class="${String(name).includes(' ') ? '' : `${style} `}${name}" aria-hidden="true"></i>`;
  const still = () => { try { return root.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };
  const locale = () => root.PlatformLanguage?.locale?.() || doc.documentElement.lang || undefined;
  const phoneText = (value) => Portal.PhoneTray?.formatPhone?.(value) || clean(value).replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
  /** A phone number as it is stored, or '' when it is not one yet. */
  const phoneValue = (value) => { const compact = clean(value).replace(/[\s().-]/g, ''); return /^\+[1-9]\d{7,14}$/.test(compact) ? compact : /^\d{10}$/.test(compact) ? `+1${compact}` : /^1\d{10}$/.test(compact) ? `+${compact}` : ''; };
  const initials = (name) => { const words = clean(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean); return ((words[0]?.[0] || '') + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase(); };
  const dig = (value, path) => String(path).split('.').reduce((at, key) => at?.[key], value);
  const put = (value, path, next) => { const keys = String(path).split('.'), last = keys.pop(); let at = value; for (const key of keys) { if (!at[key] || typeof at[key] !== 'object') at[key] = {}; at = at[key]; } at[last] = next; };

  // ---- A record that saves itself ---------------------------------------------------------------------------------------
  function record({ id, value, view, before, valid, write, read, told }){
    const me = { id, value, error:'', busy:false, get, set, flush, changed:null, take, unsaved:() => edits.length > 0 || !!running };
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
            if (!read || !/revision|conflict|stale/i.test(`${error?.code} ${error?.data?.code} ${error?.data?.error?.code || error?.data?.error} ${error?.message}`)) throw error;
            take(await read());
            saved = await write(clone(me.value));
          }
          edits = edits.slice(sent);
          if (saved && typeof saved === 'object') take({ ...me.value, ...clone(saved) });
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
  /** More about a row, where its label cannot say it: a tooltip on the words. */
  const tipOn = (tip) => (tip ? ` data-fm-tooltip="${esc(tip)}"` : '');
  const row = ({ icon = '', label = '', note = '', control = '', attrs = '', tag = 'div', chevron = false, tip = '' }) => `<${tag} class="fmst-row" ${tag === 'button' ? 'type="button"' : ''} ${attrs}>${icon ? `<span class="fmst-row-icon">${icon.startsWith('<') ? icon : fa(icon)}</span>` : ''}<span class="fmst-row-text"${tipOn(tip)}><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span>${control}${chevron ? `<span class="fmst-go">${fa('fa-chevron-right')}</span>` : ''}</${tag}>`;
  const group = (title, inner, { tools = '', attrs = '', tip = '' } = {}) => `<section class="fmst-group" ${attrs}>${title || tools ? `<header><h3${tip ? ` title="${esc(tip)}"` : ''}>${esc(title)}</h3>${tools}</header>` : ''}<div class="fmst-card">${inner}</div></section>`;
  const sw = (path, label, attrs = '') => `<label class="fmst-switch"><input type="checkbox" role="switch" data-path="${esc(path)}" data-as="bool" aria-label="${esc(label)}" ${attrs}><span></span></label>`;
  const toggle = (path, label, { note = '', icon = '', attrs = '', tip = '' } = {}) => `<label class="fmst-row">${icon ? `<span class="fmst-row-icon">${fa(icon)}</span>` : ''}<span class="fmst-row-text"${tipOn(tip)}><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ''}</span><span class="fmst-switch"><input type="checkbox" role="switch" data-path="${esc(path)}" data-as="bool" ${attrs}><span></span></span></label>`;
  const seg = (path, options, label = '') => `<span class="fmst-seg" role="radiogroup" aria-label="${esc(label)}" data-seg="${esc(path)}">${options.map(([value, name]) => `<button type="button" role="radio" data-value="${esc(value)}">${esc(name)}</button>`).join('')}</span>`;
  const input = (path, { type = 'text', as = '', label = '', placeholder = '', after = '', before = '', width = '', attrs = '' } = {}) => `<span class="fmst-input"${width ? ` style="width:${width}"` : ''}>${before ? `<i>${esc(before)}</i>` : ''}<input type="${type}" data-path="${esc(path)}" data-as="${as || (type === 'number' ? 'number' : 'text')}" aria-label="${esc(label)}" placeholder="${esc(placeholder)}" autocomplete="off" ${attrs}>${after ? `<i>${esc(after)}</i>` : ''}</span>`;
  const words = (path, { label = '', placeholder = '', max = 1500 } = {}) => `<textarea class="fmst-words" rows="2" data-path="${esc(path)}" data-as="text" aria-label="${esc(label)}" placeholder="${esc(placeholder)}" maxlength="${max}"></textarea>`;
  const fold = (when, inner) => `<div class="fmst-fold" data-when="${esc(when)}"><div>${inner}</div></div>`;
  const part = (kind, path, options = {}) => `<div class="fmst-part" data-part="${kind}" data-path-of="${esc(path)}" data-options="${esc(JSON.stringify(options))}"></div>`;
  /** One of a list: [{ id, label, note?, icon? }]. */
  const pick = (path, items, { label = '', empty: none = '' } = {}) => `<span class="fmst-part" data-part="pick" data-path-of="${esc(path)}" data-options="${esc(JSON.stringify({ items, label, none }))}"></span>`;
  /** Several that can be on together: [[path, label]]. */
  const flips = (list, label = '') => `<span class="fmst-flips" role="group" aria-label="${esc(label)}">${list.map(([path, name]) => `<button type="button" class="fmst-choice" data-flip="${esc(path)}" aria-pressed="false">${esc(name)}</button>`).join('')}</span>`;
  const button = (label, attrs = '', { icon = '', tone = '' } = {}) => `<button type="button" class="fmst-btn ${tone}" ${attrs}>${icon ? fa(icon) : ''}${esc(label)}</button>`;
  const chip = (label, tone = '') => `<span class="fmst-chip ${tone}">${esc(label)}</span>`;
  const empty = (icon, label, action = '') => `<div class="fmst-empty">${fa(icon)}<b>${esc(label)}</b>${action}</div>`;

  // ---- A menu ---------------------------------------------------------------------------------------------------------------
  let openMenu = null;
  /**
   * items: [{ id, label, note?, icon?, on?, head?, depth? }]. pick(item) may return false to keep it open.
   * make(words) -> item: what was typed and is in no line can be picked as it is (null: not this).
   */
  function menu(anchor, items, pick, { search = items.length > 9, label = '', make = null } = {}){
    let typed = null;
    const again = openMenu?.anchor === anchor;
    openMenu?.close();
    if (again) return null;
    const box = doc.createElement('div');
    box.className = 'fmst-menu'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', label || anchor.getAttribute('aria-label') || clean(anchor.textContent));
    box.innerHTML = `${search ? `<label class="fmst-menu-find">${fa('fa-magnifying-glass')}<input type="search" placeholder="${esc(t('kit_search', 'Search'))}" aria-label="${esc(t('kit_search', 'Search'))}"></label>` : ''}<div class="fmst-menu-list" role="listbox"></div>`;
    const list = box.lastElementChild, find = box.querySelector('input');
    const draw = () => {
      const words = clean(find?.value), say = words.toLowerCase(), shown = items.filter((item) => item.head ? !say : !say || `${item.label} ${item.note || ''}`.toLowerCase().includes(say)).slice(0, 200);
      typed = make && words && !items.some((item) => !item.head && item.label.toLowerCase() === say) ? make(words) : null;
      const line = (item, at) => `<button type="button" role="option" aria-selected="${!!item.on}" data-item="${at}"${item.depth ? ` style="--depth:${item.depth}"` : ''}>${item.avatar ? `<span class="fmst-avatar">${esc(initials(item.label))}</span>` : item.icon ? `<span class="fmst-menu-icon">${fa(item.icon)}</span>` : ''}<span><b>${esc(item.label)}</b>${item.note ? `<small>${esc(item.note)}</small>` : ''}</span>${fa('fa-check')}</button>`;
      list.innerHTML = `${shown.map((item) => item.head ? `<p>${esc(item.head)}</p>` : line(item, items.indexOf(item))).join('')}${typed ? line({ icon:'fa-plus', ...typed }, 'typed') : ''}` || `<p>${esc(t('set_none_found', 'Nothing found'))}</p>`;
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
    // Only a scroll that carries its button away closes it: rows arriving elsewhere on the page scroll too.
    const moved = (event) => { if (!event.target.contains?.(anchor)) return; const now = anchor.getBoundingClientRect(); if (Math.abs(now.top - at.top) > 2 || Math.abs(now.left - at.left) > 2) close(); };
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
      const item = hit.dataset.item === 'typed' ? typed : items[Number(hit.dataset.item)];
      if (item === typed && make) { items.unshift(item); if (find) find.value = ''; }
      if (pick(item) === false) { draw(); return; }
      close(true);
    });
    find?.addEventListener('input', draw);
    find?.addEventListener('keydown', (event) => { if (event.key === 'Enter' && clean(find.value)) { event.preventDefault(); list.querySelector('button')?.click(); } });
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

  const SHARED = {
    /* One of a list, in a menu. */
    pick(host, at){
      const { items, label, none } = at.options, now = () => items.find((one) => String(one.id) === String(at.get() ?? ''));
      const draw = () => { const one = now(); host.innerHTML = `<button type="button" class="fmst-pick" aria-label="${esc(`${label}: ${one?.label || none}`)}">${one?.icon ? fa(one.icon) : ''}<span>${esc(one?.label || none)}</span>${fa('fa-chevron-down')}</button>`; };
      draw(); at.redraw(draw);
      host.addEventListener('click', (event) => { const hit = event.target.closest('button'); if (hit) menu(hit, items.map((one) => ({ ...one, on:one === now() })), (item) => { at.set(item.id, { told:true }); draw(); host.querySelector('button').focus({ preventScroll:true }); }, { label }); });
    },

    /* Hours: one line that opens into the week. options.inherit names what "no hours of its own" means. */
    hours(host, at, ctx){
      const { inherit = '', fallback = null, own = '', holidays = true } = at.options;
      let open = false;
      const now = () => object(at.get() || at.shown?.());
      const shut = (value) => value === '00:00' ? '24:00' : value;
      const span = (day, one, index) => `<span class="fmst-span"><input type="time" data-picker-near data-day="${day}" data-index="${index}" data-edge="open" value="${esc(one.open)}" aria-label="${esc(t('set_day_from', '{day} from', { day:dayName(day) }))}"><i>–</i><input type="time" data-picker-near data-day="${day}" data-index="${index}" data-edge="close" value="${esc(one.close === '24:00' ? '00:00' : one.close)}" aria-label="${esc(t('set_day_to', '{day} to', { day:dayName(day) }))}">${index ? `<button type="button" class="fmst-x" data-span-off="${day}:${index}" aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button>` : ''}</span>`;
      const of = (day) => array(now().business_hours).filter((one) => one.day === day).sort((a, b) => a.open < b.open ? -1 : 1);
      const week = () => [1, 2, 3, 4, 5, 6, 0].map((day) => { const list = of(day); return `<div class="fmst-day${list.length ? ' on' : ''}"><label class="fmst-switch small"><input type="checkbox" role="switch" data-day-on="${day}" ${list.length ? 'checked' : ''} aria-label="${esc(dayName(day))}"><span></span></label><b><span>${esc(dayName(day))}</span><span aria-hidden="true">${esc(dayName(day, 'short'))}</span></b><span class="fmst-spans">${list.length ? list.map((one, index) => span(day, one, index)).join('') : `<em>${esc(t('set_closed', 'Closed'))}</em>`}</span>${list.length && list.length < 3 ? `<button type="button" class="fmst-x" data-span-add="${day}" aria-label="${esc(t('set_more_hours', 'More hours'))}" title="${esc(t('set_more_hours', 'More hours'))}">${fa('fa-plus')}</button>` : ''}</div>`; }).join('');
      const closed = () => { const today = new Date().toISOString().slice(0, 10); return array(now().holidays).filter((date) => date >= today).sort().map((date) => `<span class="fmst-tag">${esc(new Date(`${date}T12:00`).toLocaleDateString(locale(), { weekday:'short', month:'short', day:'numeric' }))}<button type="button" class="fmst-x" data-holiday-off="${esc(date)}" aria-label="${esc(t('set_remove', 'Remove'))}">${fa('fa-xmark')}</button></span>`).join(''); };
      const save = (business_hours, more = {}) => {
        const next = { ...now(), ...more, business_hours:business_hours || array(now().business_hours) };
        for (const day of DAYS) { const list = next.business_hours.filter((one) => one.day === day).sort((a, b) => a.open < b.open ? -1 : 1); if (list.some((one, index) => !one.open || !one.close || one.close <= one.open || (index && one.open < list[index - 1].close))) { ctx.say('wait', t('set_hours_wrong', '{day}: the end has to be after the start.', { day:dayName(day) })); return false; } }
        at.set({ timezone:next.timezone, business_hours:next.business_hours, holidays:array(next.holidays) });
        return true;
      };
      const draw = () => {
        const mine = !inherit || !!at.get();
        host.innerHTML = `${inherit ? `<span class="fmst-seg" role="radiogroup"><button type="button" role="radio" data-own="0" aria-checked="${!mine}">${esc(inherit)}</button><button type="button" role="radio" data-own="1" aria-checked="${mine}">${esc(own || t('set_own_hours', 'Other hours'))}</button></span>` : ''}
          <button type="button" class="fmst-line" data-open aria-expanded="${open && mine}" ${mine ? '' : 'disabled'}><span>${esc(hoursLine(now()))}</span>${mine ? fa('fa-pen') : ''}</button>
          <div class="fmst-fold${open && mine ? ' open' : ''}"><div><div class="fmst-week">${week()}</div><div class="fmst-week-foot"><button type="button" class="fmst-line slim" data-zone>${fa('fa-globe')}<span>${esc(zoneName(now().timezone))}</span>${fa('fa-chevron-down')}</button><span class="fmst-tags">${holidays ? `${closed()}<label class="fmst-line slim fmst-date">${fa('fa-calendar-xmark')}<span>${esc(t('set_closed_on', 'Closed on'))}</span><input type="date" data-picker-near data-holiday aria-label="${esc(t('set_closed_on', 'Closed on'))}"></label>` : ''}</span></div></div></div>`;
      };
      /* The week again, with the fold and the caret as they were. */
      const redraw = () => { const line = host.querySelector('.fmst-line>span'); if (!line) return draw(); line.textContent = hoursLine(now()); host.querySelector('.fmst-week').innerHTML = week(); const tags = host.querySelector('.fmst-tags'); tags.querySelectorAll('.fmst-tag').forEach((tag) => tag.remove()); if (holidays) tags.insertAdjacentHTML('afterbegin', closed()); host.querySelector('[data-zone] span').textContent = zoneName(now().timezone); };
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
        if (field.dataset.edge) { const day = Number(field.dataset.day), index = Number(field.dataset.index), old = of(day)[index]; if (!old) return; const next = { ...old, [field.dataset.edge]:field.dataset.edge === 'close' ? shut(field.value.slice(0, 5)) : field.value.slice(0, 5) }; if (save(array(now().business_hours).map((one) => one.day === day && one.open === old.open ? next : one))) host.querySelector('.fmst-line>span').textContent = hoursLine(now()); }
      });
    },

    /* People and roles: chips, and a menu to add. options: { roles, ordered, everyone (what nobody chosen means), add } */
    people(host, at, ctx){
      const { roles = false, everyone = '', add = t('set_add_person', 'Add person'), rolePath = '' } = at.options;
      const chosenRoles = () => roles ? array(at.doc.get(rolePath)) : [];
      const inOrder = () => { const [path, value] = clean(at.options.ordered).split('='); return !!path && at.doc.get(path) === value && array(at.get()).length > 1; };
      const draw = () => {
        const ids = array(at.get()), named = [...chosenRoles().map((id) => ({ id, role:true, name:ctx.roleName(id) })), ...ids.map((id) => ({ id, name:ctx.personName(id) }))];
        host.innerHTML = `<span class="fmst-people">${named.map((one, index) => `<span class="fmst-tag person"${inOrder() ? ` draggable="true" data-order="${esc(one.id)}"` : ''}>${inOrder() ? `<em>${index + 1}</em>` : ''}${one.role ? `<span class="fmst-avatar">${fa('fa-user-group')}</span>` : `<span class="fmst-avatar">${esc(initials(one.name))}</span>`}${esc(one.name)}<button type="button" class="fmst-x" data-off="${esc(one.id)}" ${one.role ? 'data-role' : ''} aria-label="${esc(t('set_remove_name', 'Remove {name}', { name:one.name }))}">${fa('fa-xmark')}</button></span>`).join('') || (everyone ? `<span class="fmst-tag quiet">${fa('fa-users')}${esc(everyone)}</span>` : '')}<button type="button" class="fmst-btn quiet" data-add>${fa('fa-plus')}${esc(add)}</button></span>`;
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
    }
  };
  const grow = (area) => { area.style.height = 'auto'; area.style.height = `${Math.min(320, area.scrollHeight + 2)}px`; };

  // ---- An app's settings ------------------------------------------------------------------------------------------------
  const apps = new Map();
  /**
   * One app's settings: { id, title, icon, old?, kept?, context?(ctx, options), parts? }.
   *   title     words, or a function giving them
   *   old       what older links call its pages: { oldId: id }
   *   kept      the names in ctx.data its pages read once and then change themselves; they are read again after the
   *             person's assistant changed something
   *   context   adds what its pages share to ctx (reads, names)
   * define({ id, title, icon, mine?, alone?, allowed(ctx), load(ctx), draw(ctx, page), act(ctx, name, button, view), changed(ctx, doc, path, view), back(ctx), up(page) })
   *   draw returns html, or { html, title, tools, wide, ready(view) }. A page that draws itself has mount(view, ctx, page)
   *   instead, returning { destroy }; ctx.say('saving' | 'saved' | 'failed' | 'wait', words) is how it says it is saved.
   *   A page inside a page of a section names the one it was opened from with up(page) ('scope:a/todos' -> 'scope:a'):
   *   Back goes there. ctx.at(page) says what is open on the page, so a link leads to it, without drawing it again.
   *   Search in Settings finds a page by its title, or `search` where that says more, and the words in `find`
   *   (v1/scripts/settings-search-index.mjs). A page may be there for who may use it (`allowed`); `mine` is about the person.
   *   An `overlay` page opens what the second half of its address names in a window over it, so it has no Back; ctx.at(id) says which is open.
   *   An `alone` page is in no list: it is drawn by itself with mount({ only:id }), as a project's own settings are.
   */
  function create(app){
  const PARTS = { ...SHARED, ...app.parts }, OLD = object(app.old), sections = [], name = () => clean(typeof app.title === 'function' ? app.title() : app.title);
  const define = (section) => { const at = sections.findIndex((one) => one.id === section.id); if (at >= 0) sections[at] = section; else sections.push(section); };

  // ---- The frame ----------------------------------------------------------------------------------------------------------------
  function mount(host, options = {}){
    const org = clean(options.orgId || root.__APP?.userOrgId || root.__APP?.orgId), can = (key) => Portal.can?.(key) !== false;
    const reads = new Map(), docs = new Map();
    let shown = Promise.resolve(), gone = false, section = '', page = '', live = null, cleanups = [], ticket = 0, saidTimer = 0, last = null, shownHtml = '', late = 0, missed = false;
    const ctx = {
      org, branch:clean(options.branchId || root.__APP?.userBranchId) || 'default', can, host, menu, still,
      /** One read, shared by the pages; again() reads it anew. */
      read(name, load){ if (!reads.has(name)) reads.set(name, Promise.resolve().then(load).catch((error) => { reads.delete(name); throw error; })); return reads.get(name); },
      /** Read it anew next time. again() also draws its records from what comes back, so the page is drawn again after it. */
      fresh(...names){ for (const name of names) reads.delete(name); },
      again(...names){ ctx.fresh(...names); for (const name of names) for (const [key, one] of docs) if (key === name || key.startsWith(`${name}:`)) { void one.flush(); docs.delete(key); } },
      doc(name, make){ if (!docs.has(name)) docs.set(name, record({ id:name, ...make(), told })); return docs.get(name); },
      /** Drops a record nobody needs saved, such as a new one that was left. */
      forget:(name) => docs.delete(name), docOf:(el) => docOf(el),
      data:{}, people:() => array(ctx.data.everyone), roles:() => array(ctx.data.roles), teams:() => [],
      personName:(id) => ctx.people().find((one) => one.id === id)?.name || t('set_gone_person', 'Former user'),
      roleName:(id) => ctx.roles().find((one) => one.id === id)?.name || clean(id).replace(/[_-]+/g, ' ').replace(/^./, (ch) => ch.toUpperCase()),
      /** Everyone who can be chosen and their roles, read once: ctx.people() and ctx.roles() have them after it. */
      loadPeople:() => ctx.read('people', async () => {
        const api = root.PlatformAPI?.workforce, [users, roles] = await Promise.all([api?.users(ctx.org, ctx.branch).catch(() => ({})), api?.accessRoles(ctx.org).catch(() => ({}))]);
        const nameOf = (one) => clean(one.display_name || one.name || [one.first_name, one.last_name].filter(Boolean).join(' ') || object(one.profile).display_name) || clean(one.email);
        ctx.data.roles = array(roles?.roles).filter((one) => one.status !== 'archived').map((one) => ({ id:clean(one.id), name:clean(one.name) }));
        ctx.data.everyone = array(users?.users || users?.items).filter((one) => !['disabled', 'inactive', 'archived'].includes(clean(one.status)) && one.disabled !== true).map((one) => ({ id:clean(one.id || one.user_id), name:nameOf(one) })).filter((one) => one.id).sort((a, b) => a.name.localeCompare(b.name));
        return true;
      }),
      teamName:(id) => ctx.teams().find((one) => one.id === id)?.label || t('set_gone_team', 'Deleted team'),
      /** An `overlay` page says which window is open over it: that is the second half of the address, and nothing is drawn again. */
      at(sub){ if (page === clean(sub)) return; page = clean(sub); options.onView?.(section, page, { replace:true }); },
      /** The pages' names have changed: the list of pages and the title follow. */
      names(){ const to = sections.find((one) => one.id === section); drawNav(); if (to) title.textContent = to.title(); },
      say, told, go, refresh:() => show('none'), confirm:ask, close:options.close || null, project:clean(options.projectId), options
    };
    app.context?.(ctx, options);
    host.innerHTML = `<div class="fmst" data-size="large" data-at="list"${options.only ? ' data-alone' : ''}${options.rail === false ? ' data-rail="out"' : ''}><nav class="fmst-nav" aria-label="${esc(name())}"><h2>${esc(t('set_title', 'Settings'))}</h2><div data-nav></div></nav>
      <div class="fmst-main"><header class="fmst-head"><button type="button" class="fmst-back" data-back aria-label="${esc(t('kit_back', 'Back'))}">${fa('fa-chevron-left')}</button><h2 data-title></h2><span class="fmst-tools" data-tools></span><span class="fmst-said" data-said role="status"></span></header><div class="fmst-stage" data-stage></div></div></div>`;
    const frame = host.firstElementChild, stage = frame.querySelector('[data-stage]'), title = frame.querySelector('[data-title]'), said = frame.querySelector('[data-said]'), nav = frame.querySelector('[data-nav]');
    const only = clean(options.only), allowed = () => sections.filter((one) => (only ? one.id === only : !one.alone) && one.allowed?.(ctx) !== false);

    // Phone: the list of pages, then the page. Wider: both.
    // Everything here saves itself: the older autosave of the page around it, which presses Save buttons, keeps out.
    frame.dataset.settingsAutosave = 'off';
    const size = () => { const wide = frame.clientWidth; if (!wide) return; if (missed) follow(); const next = wide < 640 ? 'small' : wide < 860 ? 'medium' : 'large'; if (frame.dataset.size !== next) { frame.dataset.size = next; if ((next !== 'small' || options.rail === false) && !section) go(allowed()[0]?.id, '', { quiet:true }); } };
    const watch = new ResizeObserver(size); watch.observe(frame);

    function drawNav(){
      const line = (one) => `<button type="button" data-go="${esc(one.id)}" ${one.id === section ? 'aria-current="page"' : ''}>${fa(one.icon)}<span>${esc(one.title())}</span>${fa('fa-chevron-right')}</button>`;
      const mine = allowed().filter((one) => one.mine), ours = allowed().filter((one) => !one.mine);
      // One page needs no list of pages.
      frame.toggleAttribute('data-single', !only && allowed().length < 2);
      options.onPages?.(handle);
      nav.innerHTML = `${mine.map(line).join('')}${mine.length && ours.length ? '<hr>' : ''}${ours.map(line).join('')}`;
    }

    // ---- Saying it is saved ----
    // What the server made of it may be more than what was asked (one choice can end another): the page shows that.
    function told(which, state, words){ last = which; say(state, words); if (state === 'saved' && !gone) { fill(stage); which.redraws?.forEach((run) => run()); } }
    function say(state, words = ''){
      if (gone) return;
      clearTimeout(saidTimer);
      const line = { saving:['fa-circle-notch fa-spin', t('set_saving', 'Saving')], saved:['fa-check', t('set_saved', 'Saved')], failed:['fa-triangle-exclamation', words || t('set_not_saved', 'Not saved')], wait:['fa-circle-info', words] }[state];
      said.className = `fmst-said on ${state}`;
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
      for (const field of scope.querySelectorAll('[data-path]')) { const which = docOf(field); if (!which || (field === doc.activeElement && field.type !== 'checkbox')) continue; const now = which.get(field.dataset.path); if (field.type === 'checkbox') field.checked = !!now; else field.value = field.dataset.as === 'phone' ? phoneText(now) : now ?? ''; if (field.tagName === 'TEXTAREA') grow(field); }
      for (const choice of scope.querySelectorAll('[data-seg]')) { const which = docOf(choice), now = String(which?.get(choice.dataset.seg) ?? ''); choice.querySelectorAll('[data-value]').forEach((one) => one.setAttribute('aria-checked', String(one.dataset.value.split('|').includes(now)))); }
      for (const flip of scope.querySelectorAll('[data-flip]')) flip.setAttribute('aria-pressed', String(!!docOf(flip)?.get(flip.dataset.flip)));
      folds(scope);
    }
    function folds(scope){ for (const one of scope.querySelectorAll('[data-when]')) { const which = docOf(one); if (which) { const open = isOn(which, one.dataset.when); one.classList.toggle('open', open); one.inert = !open; } } }
    function parts(scope){
      for (const place of scope.querySelectorAll('[data-part]')) {
        if (place.dataset.done !== undefined) continue;
        place.dataset.done = '';
        const which = docOf(place), path = place.dataset.pathOf, settings = JSON.parse(place.dataset.options || '{}');
        const at = { doc:which, options:settings, get:() => which.get(path), set:(next, how) => { which.set(path, next, how); if (how?.told) { folds(stage); sections.find((one) => one.id === section)?.changed?.(ctx, which, path, stage.lastElementChild); } }, shown:() => which.shown?.(path), redraw:(run) => { (which.redraws ||= new Set()).add(run); cleanups.push(() => which.redraws.delete(run)); } };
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
      if (hit.dataset.back !== undefined) { if (page) go(section, parent()); else if (options.rail === false) options.onBack?.(); else { frame.dataset.at = 'list'; section = ''; drawNav(); options.onView?.('', ''); } return; }
      if (hit.dataset.go) { const [to, sub = ''] = hit.dataset.go.split('|'); if (to !== section || sub !== page) go(to, sub); return; }
      const choice = hit.closest('[data-seg]');
      if (choice && hit.dataset.value !== undefined) { const which = docOf(choice), next = hit.dataset.value.split('|')[0]; if (!which || hit.getAttribute('aria-checked') === 'true') return; which.set(choice.dataset.seg, next); fill(stage); which.redraws?.forEach((run) => run()); sections.find((one) => one.id === section)?.changed?.(ctx, which, choice.dataset.seg, stage.lastElementChild); return; }
      if (hit.dataset.flip) { const which = docOf(hit), path = hit.dataset.flip; if (!which) return; which.set(path, !which.get(path)); fill(stage); sections.find((one) => one.id === section)?.changed?.(ctx, which, path, stage.lastElementChild); return; }
      if (hit.dataset.act) void sections.find((one) => one.id === section)?.act?.(ctx, hit.dataset.act, hit, stage.lastElementChild);
    });
    frame.addEventListener('keydown', (event) => {
      const choice = ['ArrowLeft', 'ArrowRight'].includes(event.key) && event.target.closest?.('.fmst-seg button');
      if (!choice) return;
      const all = [...choice.parentElement.children], next = all[(all.indexOf(choice) + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
      event.preventDefault(); next.focus(); next.click();
    });

    // ---- Going from page to page ----
    const parent = () => clean(sections.find((one) => one.id === section)?.up?.(page));
    function go(id, sub = '', { quiet = false } = {}){
      const to = allowed().find((one) => one.id === (OLD[id] || id)) || allowed()[0];
      if (!to) { stage.innerHTML = empty('fa-lock', t('set_nothing', 'There is nothing here for you to set.')); return; }
      const order = allowed(), forward = to.id === section ? !!sub && !page.startsWith(`${sub}/`) : order.indexOf(to) >= order.findIndex((one) => one.id === section);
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
      view.className = 'fmst-view'; view.dataset.page = section;
      title.textContent = to.title();
      frame.toggleAttribute('data-sub', !!page && !to.overlay);
      const wait = setTimeout(() => { if (mine === ticket && !gone) { stage.replaceChildren(view); view.innerHTML = `<div class="fmst-wait" role="status">${fa('fa-circle-notch fa-spin')}</div>`; } }, before ? 220 : 0);
      try {
        await to.load?.(ctx);
        if (mine !== ticket || gone) { clearTimeout(wait); return; }
        const drawn = to.mount ? { wide:to.wide, ready:(view) => to.mount(view, ctx, page) } : await to.draw(ctx, page);
        if (mine !== ticket || gone) { clearTimeout(wait); return; }
        clearTimeout(wait);
        cleanups.splice(0).forEach((run) => { try { run(); } catch (error) { console.error(error); } });
        live = null;
        const made = typeof drawn === 'string' ? { html:drawn } : drawn;
        shownHtml = made.html || '';
        view.innerHTML = made.html || ''; view.classList.toggle('is-wide', !!made.wide);
        title.textContent = made.title || to.title();
        frame.querySelector('[data-tools]').innerHTML = made.tools || '';
        const at = way === 'none' ? before?.scrollTop || 0 : 0;
        stage.replaceChildren(view);
        view.scrollTop = at;
        parts(view); fill(view);
        const stop = await made.ready?.(view);
        if (typeof stop === 'function') cleanups.push(stop); else if (stop?.destroy) { live = stop; cleanups.push(() => stop.destroy()); }
        frame.dispatchEvent(new CustomEvent('fm:settings-page', { bubbles:true, detail:{ app:app.id, page:section } }));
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

    // ---- What the person's assistant changed ----
    /** What a page comes out as: its words and what its records hold. The same again means there is nothing to draw. */
    const shape = (html) => `${html}\n${JSON.stringify([...docs].filter(([key]) => html.includes(key)).sort().map(([key, one]) => [key, one.value]))}`;
    const typed = new Set(); frame.addEventListener('input', (event) => { if (!event.target.closest('[data-path]')) typed.add(event.target); }, true);
    const inUse = () => !!openMenu || [...typed].some((one) => one.isConnected && one.value && one.type !== 'checkbox' || !typed.delete(one)) || [...docs.values()].some((one) => one.unsaved() || one.error) || (frame.contains(doc.activeElement) && doc.activeElement.matches('textarea,select,[contenteditable="true"],input:not([type="checkbox"]):not([type="radio"])'));
    /** The open page is read again, and drawn only when something on it differs, never under someone's hands. An editor in a page keeps itself. */
    function follow(wait = 500){ clearTimeout(late); missed = false; late = setTimeout(() => void reread(), wait); }
    async function reread(){
      const to = sections.find((one) => one.id === section), mine = ticket, kept = array(app.kept);
      if (gone) return;
      if (!frame.clientWidth) { missed = true; return; }
      if (inUse()) { follow(1500); return; }
      reads.clear();
      if (!to || to.mount || stage.querySelector('.fmst-fill')) return;
      // Read beside what is shown, which stays as it is until all of it is here.
      const next = Object.create(ctx, { data:{ value:{ ...ctx.data }, enumerable:true } });
      for (const name of kept) delete next.data[name];
      try { await to.load?.(next); } catch (_) { return; }
      if (gone) return;
      if (mine !== ticket || inUse()) { follow(1500); return; }
      for (const name of kept) delete ctx.data[name];
      Object.assign(ctx.data, next.data);
      const was = shape(shownHtml), held = new Map(docs);
      docs.clear();
      let now = '';
      try { const drawn = await to.draw(ctx, page); now = shape((typeof drawn === 'string' ? drawn : object(drawn).html) || ''); } catch (_) { /* what was there stays */ }
      if (gone || mine !== ticket) return;
      if (!now || now === was) { for (const [name, one] of held) if (!now || docs.has(name)) docs.set(name, one); return; }
      const all = () => [...frame.querySelectorAll('button,input')], at = all().indexOf(doc.activeElement);
      docs.clear();
      await show('none');
      if (at >= 0 && !frame.contains(doc.activeElement)) all()[at]?.focus({ preventScroll:true });
    }
    const unheard = root.PlatformRealtime?.subscribe?.(org, 'published.', () => follow());

    const start = () => { size(); drawNav(); const to = only || clean(options.section); if (to || options.rail === false || frame.dataset.size !== 'small' || allowed().length === 1) go(to || allowed()[0]?.id, options.page, { quiet:true }); };
    let handle = null;
    handle = {
      /** The pages this person has here, for a list drawn elsewhere (the main Settings): [{ id, title, icon, mine }]. */
      pages:() => allowed().map((one) => ({ id:one.id, title:one.title(), icon:one.icon, mine:!!one.mine })),
      go, get section(){ return section; }, get page(){ return page; },
      /** Escape: the page a page was opened from, or false. */
      back(){ if (openMenu) { openMenu.close(true); return true; } const on = sections.find((one) => one.id === section); if (page && !on?.overlay) { go(section, parent()); return true; } return !!on?.back?.(ctx); },
      /** Come back to: a mounted page that keeps itself current is told (its seen()). */
      seen(){ live?.seen?.(); },
      /** Presses a page's button once the page is there: a link that opens something in it. */
      press:(act) => shown.then(() => stage.querySelector(`[data-act="${act}"]`)?.click()),
      flush:() => Promise.all([...docs.values()].map((one) => one.flush())),
      destroy(){ if (gone) return; void handle.flush(); gone = true; ticket += 1; openMenu?.close(); watch.disconnect(); if (typeof unheard === 'function') unheard(); clearTimeout(late); clearTimeout(saidTimer); clearTimeout(ahead); cleanups.splice(0).forEach((run) => { try { run(); } catch (error) { console.error(error); } }); host.replaceChildren(); }
    };
    start();
    // What the other pages need is read while the first one is looked at, one page after another, so they open at once.
    const ahead = setTimeout(async () => { await shown; for (const one of allowed()) { if (gone) return; await Promise.resolve(one.load?.(ctx)).catch(() => null); } }, 400);
    return handle;
  }
  /** The window behind the gear. */
  function open(section = '', options = {}){
    let handle = null;
    return root.AppChrome.settingsModal({
      id:options.only ? `${app.id}-${options.only}-settings` : `${app.id}-settings`, title:options.title || t('app_settings', '{app} settings', { app:name() }), animated:true, frameless:true, ...(options.only || app.small ? { size:'small' } : {}), onClose:options.onClose,
      canClose:(reason) => !(reason === 'escape' && handle?.back()),
      render:(body, id, modal) => { handle = mount(body, { ...options, section, close:() => modal.close() }); return handle; }
    });
  }

  const made = { id:app.id, get title(){ return name(); }, icon:app.icon, mount, open, define, part:(key, make) => { PARTS[key] = make; }, sections:() => sections.filter((one) => !one.alone).map((one) => ({ id:one.id, title:one.title(), icon:one.icon })), resolve:(id) => OLD[id] || id, kit };
  apps.set(app.id, made);
  return made;
  }

  // ---- The rail: every category, and the pages of the one that is open ----------------------------------------------------
  /**
   * The list on the left of the main Settings. show({ groups:[{ id, title, items:[{ id, title, icon, attrs? }] }], section, pages:[{ id, title, icon, badge? }], page }).
   * The open category's pages unfold under it. onSection(id), onPage(id) are what was pressed.
   */
  function rail(host, { onSection, onPage, label = '' } = {}){
    host.classList.add('fmst-rail');
    if (label) host.setAttribute('aria-label', label);
    let drawn = '', now = {};
    const itemHtml = (one) => `<div class="fmst-rail-item" data-item="${esc(one.id)}"><button type="button" ${one.attrs || ''}>${fa(clean(one.icon).replace(/^fa[a-z]?(-\w+)?\s+(?=fa-)/, ''))}<span ${one.labelAttrs || ''}>${esc(one.title)}</span>${fa('fa-chevron-right')}</button><div class="fmst-fold"><div><div class="fmst-rail-pages"></div></div></div></div>`;
    function show(next){
      now = { ...now, ...next };
      const key = JSON.stringify(array(now.groups));
      if (key !== drawn) { drawn = key; host.innerHTML = array(now.groups).filter((group) => group.items.length).map((group) => `<section class="fmst-rail-group">${group.title ? `<h3>${esc(group.title)}</h3>` : ''}${group.items.map(itemHtml).join('')}</section>`).join(''); }
      for (const item of host.querySelectorAll('[data-item]')) {
        const on = item.dataset.item === now.section, pages = on ? array(now.pages) : [], button = item.firstElementChild, fold = item.children[1], list = fold.querySelector('.fmst-rail-pages'), many = pages.length > 1;
        if (many) {
          const html = pages.map((one) => `<button type="button" data-page="${esc(one.id)}" data-settings-subtab-value="${esc(one.id)}" ${one.id === now.page ? 'aria-current="page"' : ''}>${one.icon ? fa(one.icon) : ''}<span>${esc(one.title)}</span>${one.badge ? `<em>${esc(one.badge)}</em>` : ''}${fa('fa-chevron-right')}</button>`).join('');
          if (list.dataset.html !== html) { const focus = list.contains(doc.activeElement) ? doc.activeElement.dataset.page : ''; list.dataset.html = html; list.innerHTML = html; if (focus) list.querySelector(`[data-page="${CSS.escape(focus)}"]`)?.focus({ preventScroll:true }); }
        }
        fold.classList.toggle('open', many); fold.inert = !many;
        // Folded away: its buttons go once it has closed, so nothing finds a page that is not on screen.
        clearTimeout(fold.emptying);
        if (!many && list.dataset.html) fold.emptying = setTimeout(() => { list.dataset.html = ''; list.replaceChildren(); }, still() ? 0 : 260);
        item.toggleAttribute('data-many', many);
        button.classList.toggle('active', on);
        if (on) button.setAttribute('aria-current', many ? 'true' : 'page'); else button.removeAttribute('aria-current');
        button.setAttribute('aria-expanded', String(many));
      }
    }
    host.addEventListener('click', (event) => {
      const hit = event.target.closest('button');
      if (!hit) return;
      if (hit.dataset.page !== undefined) onPage?.(hit.dataset.page); else onSection?.(hit.parentElement.dataset.item);
    });
    return { show, reveal(){ host.querySelector('.fmst-rail-item>button.active')?.scrollIntoView({ block:'nearest' }); } };
  }

  /** The kit's look: awaited by whatever draws with it, so nothing is drawn bare. */
  let look = null;
  const styled = () => (look ||= Promise.resolve(root.FirstMateEmbeddableApps?.stylesheet?.(STYLES, { id:'settings-kit-css' })).catch(() => null));

  const kit = { t, esc, clean, object, array, clone, fa, row, group, sw, toggle, seg, input, words, fold, part, pick, flips, button, chip, empty, menu, phoneText, phoneValue, hoursLine, initials, locale, grow, record };
  root.FirstMateSettingsKit = { create, rail, styled, app:(id) => apps.get(id) || null, ...kit };
})(window);
